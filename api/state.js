// TaoPocket shared live testnet-miner state endpoint (Phase 1).
//
//   GET  /api/state  -> authoritative state + issues dashboard demo
//                       session cookie (HttpOnly, SameSite=Strict)
//   POST {command:"STATUS"|"HELP"}            -> public, read-only
//   POST {command:"STOP"|"RESTART"}           -> dashboard session +
//                       same-origin + custom header + rate limit
//
// Contract changes from Phase 1 (documented in README):
//   - state.status is the lifecycle (RUNNING/STARTING/STOPPING/
//     STOPPED/OFFLINE/UNKNOWN), not a RUNNING/STOPPED guess.
//   - state.score / state.uptime are null when unavailable.
//   - Public alertAction subscribe/unsubscribe was removed; use
//     Telegram /alerts so arbitrary chat IDs cannot be subscribed.
// Telegram/WhatsApp channels apply commands directly to the same
// authoritative store after provider webhook authentication.
import {
  COMMANDS, applyCommand, readAuthoritative,
  stateBackend, stateFromDoc, storeConsistency,
} from "./_miner.js";
import { authorizeDashboardControl, issueControlSession, controlAuthConfigured } from "./_auth.js";
import { ensureAgentTick } from "./_serverless-agent.js";
import { handlePushRequest } from "./_push.js";

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  let raw = "";
  if (Buffer.isBuffer(req.body)) raw = req.body.toString("utf8");
  else if (typeof req.body === "string") raw = req.body;
  else {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    raw = Buffer.concat(chunks).toString("utf8");
  }
  return raw ? JSON.parse(raw) : {};
}

function publicMetrics(metrics) {
  return metrics;
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  try {
    // /api/push rewrites here (12-function Hobby cap; see _push.js).
    if (new URL(req.url || "/", "http://localhost").searchParams.get("route") === "push") {
      return await handlePushRequest(req, res);
    }
    if (req.method === "GET") {
      issueControlSession(req, res);
      // Dashboard poll is real traffic: revive a dead VM agent with one
      // serverless tick (throttled; no-op while heartbeat is fresh).
      // Answer from the post-tick document directly: re-reading via the
      // 2s per-instance cache could resurrect the pre-tick OFFLINE doc.
      const { doc, metrics, ticked } = await ensureAgentTick({ source: "dashboard-poll" });
      const state = stateFromDoc(doc, metrics);
      return res.status(200).json({
        ok: true,
        route: "state",
        demo: false,
        agent: publicMetrics(metrics),
        backend: stateBackend(),
        consistency: storeConsistency(),
        revision: doc.revision,
        controlAuthConfigured: controlAuthConfigured(),
        alertSubscribers: doc.alertSubscribers.length,
        ticked,
        state,
      });
    }
    if (req.method !== "POST") {
      res.setHeader("Allow", "GET, POST");
      return res.status(405).json({ ok: false, error: "Method not allowed." });
    }
    let body;
    try {
      body = await readJsonBody(req);
    } catch {
      return res.status(400).json({ ok: false, error: "Invalid JSON body." });
    }
    if (body.alertAction) {
      return res.status(403).json({
        ok: false,
        code: "alert_action_removed",
        error: "Alert subscriptions are managed in Telegram with /alerts and /alertsoff.",
      });
    }
    const command = String(body.command || "").trim().toUpperCase();
    const source = String(body.source || "api").slice(0, 40);
    if (!COMMANDS.includes(command)) {
      const { state, metrics } = await readAuthoritative();
      return res.status(400).json({
        ok: false,
        error: "Unknown command. Use STATUS, RESTART, STOP or HELP.",
        state,
        agent: metrics,
      });
    }
    let actorKey = null;
    if (command === "STOP" || command === "RESTART") {
      // Only the dashboard may control through this endpoint. Channel
      // webhooks authenticate with provider secrets and call
      // applyCommand directly; a `source` string here proves nothing.
      if (source !== "dashboard") {
        return res.status(403).json({
          ok: false,
          code: "control_source_rejected",
          error: "STOP/RESTART via /api/state requires the authenticated dashboard session.",
        });
      }
      const auth = authorizeDashboardControl(req);
      if (!auth.ok) return res.status(auth.status).json({ ok: false, code: auth.code, error: auth.error });
      actorKey = auth.actorKey;
    }
    const out = await applyCommand(command, source, { actorKey, rateLimit: Boolean(actorKey) });
    const alerts = out.alerts || null; // applyCommand alerts subscribers for every source
    const push = out.push || null; // counts only; endpoints never leave the server
    return res.status(200).json({
      ok: true,
      route: "state",
      demo: false,
      backend: stateBackend(),
      consistency: storeConsistency(),
      revision: out.revision,
      command,
      source,
      changed: out.changed,
      alreadyDesired: Boolean(out.alreadyDesired),
      verification: out.verification || null,
      alerts,
      push,
      agent: out.metrics,
      state: out.state,
      reply: out.reply,
    });
  } catch (e) {
    const status = Number(e?.status) || 503;
    if (e?.retryAfterS) res.setHeader("Retry-After", String(e.retryAfterS));
    console.error("state endpoint failed:", e?.code || "", e?.message || e);
    return res.status(status).json({
      ok: false,
      code: e?.code || "state_unavailable",
      error: e?.message || "Miner state is unavailable right now. No command was reported as applied.",
      retryAfterS: e?.retryAfterS || null,
    });
  }
}
