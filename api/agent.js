// Real miner/validator agent channel (Phase 1).
// GET  /api/agent -> public status, desired control + pending challenge
// POST /api/agent -> HMAC-signed agent posts:
//   {type:"heartbeat", seq, bootId, minerHotkey, minerUid}
//   {type:"control-ack", commandSeq, enabled, bootId}
//   {type:"task-result", id, answer, latencyMs}
//   {type:"challenge", id, prompt, expectedHash, validatorHotkey, validatorUid}
//   {type:"validator-score", score, detail, weightsTx}
// Challenge expected answer is stored only as SHA-256 hash. All writes
// go through the authoritative CAS document in _store.js.
import crypto from "node:crypto";
import { writeAgent, verifyAgentSignature, agentMetrics, HEARTBEAT_INTERVAL_S } from "./_agent.js";
import { ensureAgentTick } from "./_serverless-agent.js";

async function rawBody(req) {
  if (Buffer.isBuffer(req.body)) return req.body.toString("utf8");
  if (typeof req.body === "string") return req.body;
  if (req.body && typeof req.body === "object") return JSON.stringify(req.body);
  const chunks = [];
  for await (const c of req) chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c));
  return Buffer.concat(chunks).toString("utf8");
}
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const controlOf = (a) => ({
  enabled: a.enabled !== false,
  desiredState: a.enabled !== false ? "RUNNING" : "STOPPED",
  commandSeq: Number.isInteger(a.commandSeq) ? a.commandSeq : 0,
});

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  const lite = new URL(req.url, "https://taopocket.vercel.app").searchParams.get("lite") === "1";
  const metrics = (a) => { const m = agentMetrics(a); if (lite) delete m.history; return m; };
  try {
    if (req.method === "GET") {
      // Tick BEFORE responding and answer from the post-tick document.
      // Previously this endpoint never ticked and read a 2s per-instance
      // cache, so it could report OFFLINE/stale revision even right
      // after /api/tick revived the agent on another instance.
      const { doc: a, ticked } = await ensureAgentTick({ source: "agent-poll" });
      return res.status(200).json({
        ok: true, route: "agent", network: "Bittensor testnet", netuid: 824,
        enabled: Boolean(a.enabled !== false),
        control: controlOf(a),
        revision: a.revision,
        challenge: a.challenge
          ? { id: a.challenge.id, prompt: a.challenge.prompt, issuedAt: a.challenge.issuedAt }
          : null,
        ticked,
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
    const known = ["heartbeat", "control-ack", "challenge", "task-result", "validator-score"];
    if (!known.includes(body.type)) {
      return res.status(400).json({ ok: false, error: "Unknown agent message type." });
    }
    if (body.type === "validator-score" && !Number.isFinite(Number(body.score))) {
      return res.status(400).json({ ok: false, error: "validator-score requires a numeric score." });
    }
    const now = new Date().toISOString();
    let rejected = null;
    const a = await writeAgent((s) => {
      if (body.type === "heartbeat") {
        const bootId = body.bootId ? String(body.bootId).slice(0, 64) : null;
        const seq = Number(body.seq);
        const restarted =
          (bootId && bootId !== s.bootId) ||
          (!bootId && Number.isFinite(seq) && Number.isFinite(s.seq) && seq < s.seq);
        if (!s.epochStartedAt) {
          s.epochStartedAt = now;
          s.epochBeats = 0;
          s.epochMissedBeats = 0;
        }
        // Root-cause fix: a process restart (new bootId) must NOT reset
        // the uptime epoch. The VM hosting the agents restarts often;
        // resetting made uptime permanently "collecting". Instead the
        // epoch persists and the downtime gap is counted as missed
        // beats below, so uptime drops honestly during outages.
        if (s.heartbeatAt) {
          const gapS = (Date.parse(now) - Date.parse(s.heartbeatAt)) / 1000;
          if (gapS > HEARTBEAT_INTERVAL_S * 1.5) {
            s.epochMissedBeats =
              (s.epochMissedBeats || 0) + Math.max(0, Math.round(gapS / HEARTBEAT_INTERVAL_S) - 1);
            s.missedBeats = (s.missedBeats || 0) + Math.max(0, Math.round(gapS / HEARTBEAT_INTERVAL_S) - 1);
          }
        }
        if (bootId) s.bootId = bootId;
        s.agentHost = "vm-process";
        s.heartbeatAt = now;
        s.seq = Number.isFinite(seq) ? seq : (s.seq || 0) + 1;
        s.beats = (s.beats || 0) + 1;
        s.epochBeats = (s.epochBeats || 0) + 1;
        if (!s.firstSeenAt) s.firstSeenAt = now;
        if (body.minerHotkey) s.minerHotkey = String(body.minerHotkey).slice(0, 64);
        if (body.minerUid != null) s.minerUid = Number(body.minerUid);
      } else if (body.type === "control-ack") {
        const commandSeq = Number(body.commandSeq);
        const enabled = body.enabled === true;
        if (!Number.isInteger(commandSeq) || commandSeq < 0 || commandSeq > (s.commandSeq || 0)) {
          rejected = "control-ack commandSeq is not current";
          return false;
        }
        if (commandSeq === (s.commandSeq || 0) && enabled !== (s.enabled !== false)) {
          rejected = "control-ack enabled does not match desired state";
          return false;
        }
        if (s.controlAck?.commandSeq === commandSeq && s.controlAck?.enabled === enabled) return false;
        s.controlAck = {
          commandSeq,
          enabled,
          at: now,
          bootId: body.bootId ? String(body.bootId).slice(0, 64) : null,
        };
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
        const score = Math.max(0, Math.min(100, Number(body.score)));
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
    if (rejected) return res.status(409).json({ ok: false, error: rejected, control: controlOf(a), metrics: metrics(a) });
    return res.status(200).json({
      ok: true,
      enabled: Boolean(a.enabled !== false),
      control: controlOf(a),
      revision: a.revision,
      metrics: metrics(a),
    });
  } catch (e) {
    console.error("agent endpoint failed:", e?.code || "", e?.message || e);
    return res.status(Number(e?.status) || 503).json({
      ok: false,
      code: e?.code || "agent_state_unavailable",
      error: e?.message || "Agent state is unavailable right now.",
    });
  }
}
