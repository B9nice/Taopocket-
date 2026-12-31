// Real miner/validator agent channel.
// GET  /api/agent -> public status + pending challenge (miner polls this)
// POST /api/agent -> HMAC-signed agent posts:
//   {type:"heartbeat", seq, minerHotkey, minerUid}
//   {type:"task-result", id, answer, latencyMs}
//   {type:"challenge", id, prompt, expectedHash, validatorHotkey, validatorUid}
//   {type:"validator-score", score, detail, weightsTx}
// Challenge expected answer is stored only as SHA-256 hash.
import crypto from "node:crypto";
import { readAgent, writeAgent, verifyAgentSignature, agentMetrics } from "./_agent.js";

async function rawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  const chunks = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks).toString("utf8");
}
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const lite = new URL(req.url, "https://taopocket.vercel.app").searchParams.get("lite") === "1";
  const metrics = (a) => { const m = agentMetrics(a); if (lite) delete m.history; return m; };
  if (req.method === "GET") {
    const a = await readAgent();
    return res.status(200).json({
      ok: true, route: "agent", network: "Bittensor testnet", netuid: 824,
      enabled: Boolean(a.enabled),
      challenge: a.challenge
        ? { id: a.challenge.id, prompt: a.challenge.prompt, issuedAt: a.challenge.issuedAt }
        : null,
      metrics: metrics(a),
    });
  }
  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  const raw = await rawBody(req);
  if (!verifyAgentSignature(raw, req.headers["x-agent-signature"])) {
    return res.status(401).json({ ok: false, error: "Bad agent signature." });
  }
  let body;
  try { body = JSON.parse(raw || "{}"); } catch {
    return res.status(400).json({ ok: false, error: "Invalid JSON." });
  }
  const now = new Date().toISOString();
  const a = await writeAgent((s) => {
    if (body.type === "heartbeat") {
      if (s.heartbeatAt && s.enabled) {
        const gapS = (Date.parse(now) - Date.parse(s.heartbeatAt)) / 1000;
        if (gapS > 45) s.missedBeats = (s.missedBeats || 0) + Math.max(0, Math.round(gapS / 30) - 1);
      }
      s.heartbeatAt = now;
      s.seq = Number(body.seq) || s.seq + 1;
      s.beats = (s.beats || 0) + 1;
      if (!s.firstSeenAt) s.firstSeenAt = now;
      if (body.minerHotkey) s.minerHotkey = String(body.minerHotkey).slice(0, 64);
      if (body.minerUid != null) s.minerUid = Number(body.minerUid);
    } else if (body.type === "challenge") {
      s.challenge = {
        id: String(body.id).slice(0, 64),
        prompt: String(body.prompt).slice(0, 500),
        expectedHash: String(body.expectedHash).slice(0, 64),
        issuedAt: now,
      };
      if (body.validatorHotkey) s.validatorHotkey = String(body.validatorHotkey).slice(0, 64);
      if (body.validatorUid != null) s.validatorUid = Number(body.validatorUid);
    } else if (body.type === "task-result") {
      const ch = s.challenge;
      const correct = Boolean(ch && ch.id === String(body.id) && sha(body.answer) === ch.expectedHash);
      s.lastTask = {
        id: String(body.id).slice(0, 64), correct,
        latencyMs: Math.max(0, Math.min(600000, Number(body.latencyMs) || 0)),
        at: now,
      };
      if (correct) s.challenge = null;
    } else if (body.type === "validator-score") {
      const score = Math.max(0, Math.min(100, Number(body.score) || 0));
      s.validator = {
        score, at: now,
        detail: String(body.detail || "").slice(0, 300),
        weightsTx: body.weightsTx ? String(body.weightsTx).slice(0, 200) : (s.validator?.weightsTx || null),
      };
      const m = agentMetrics(s);
      s.history = [...(s.history || []), {
        at: now, score, uptimePct: m.uptimePct,
        latencyMs: s.lastTask?.latencyMs ?? null,
        correct: s.lastTask?.correct ?? null,
        heartbeatAgeS: m.heartbeatAgeS, beats: s.beats,
      }].slice(-500);
    }
  });
  return res.status(200).json({ ok: true, enabled: Boolean(a.enabled), metrics: metrics(a) });
}
