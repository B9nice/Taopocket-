// TaoPocket shared live testnet-miner commands (Phase 1).
//
// Dashboard, Telegram, Meta WhatsApp and Twilio all call applyCommand
// directly against the one authoritative CAS document in _store.js.
// There is no HTTP hop to a "central" instance and no local fallback
// that could contradict it: if storage fails, the command fails and
// the caller must say so. STATUS/HELP are read-only and never write.
import { readCore, mutateCore, storeBackend, storeConsistency, StoreError } from "./_store.js";
import { agentMetrics } from "./_agent.js";
import { ensureAgentTick } from "./_serverless-agent.js";

export const COMMANDS = ["STATUS", "RESTART", "STOP", "HELP"];
export { storeBackend as stateBackend, storeConsistency };

export function commandOf(body) {
  const t = String(body || "").trim().toUpperCase();
  if (/^JOIN\b/.test(t)) return null; // Twilio sandbox join phrase
  const words = t.match(/[A-Z]+/g) || [];
  return words.find((w) => COMMANDS.includes(w)) || null;
}

export function stateFromDoc(doc, metrics = agentMetrics(doc)) {
  return {
    // Legacy fields, now honest/nullable instead of fabricated.
    status: metrics.lifecycle,
    score: metrics.healthScore,
    uptime: metrics.uptimePct != null ? `${metrics.uptimePct}%` : null,
    updatedAt: doc.updatedAt || null,
    lastCommand: doc.lastCommand || null,
    lastSource: doc.lastSource || null,
    // Explicit lifecycle.
    lifecycle: metrics.lifecycle,
    desiredState: metrics.desiredState,
    enabled: metrics.enabled,
    running: metrics.running,
    heartbeatFresh: metrics.heartbeatFresh,
    heartbeatAt: metrics.heartbeatAt,
    heartbeatAgeS: metrics.heartbeatAgeS,
    controlPending: metrics.controlPending,
    controlAcknowledged: metrics.controlAcknowledged,
    commandSeq: metrics.commandSeq,
    lastKnownScore: metrics.lastKnownHealthScore,
    uptimePct: metrics.uptimePct,
    uptimeStatus: metrics.uptimeStatus,
    revision: doc.revision,
  };
}

export async function readState() {
  const { doc } = await readCore();
  return stateFromDoc(doc);
}

export async function readAuthoritative({ maxAgeMs = 0 } = {}) {
  const core = await readCore({ maxAgeMs });
  const metrics = agentMetrics(core.doc);
  return { ...core, metrics, state: stateFromDoc(core.doc, metrics) };
}

const RATE_WINDOW_MS = 10 * 60 * 1000;
const RATE_ACTOR_MAX = 6;
const RATE_GLOBAL_MAX = 30;

function checkRate(doc, actorKey, nowMs) {
  const rate = doc.controlRate;
  rate.global = rate.global.filter((t) => nowMs - t < RATE_WINDOW_MS);
  for (const key of Object.keys(rate.actors)) {
    rate.actors[key] = (rate.actors[key] || []).filter((t) => nowMs - t < RATE_WINDOW_MS);
    if (!rate.actors[key].length) delete rate.actors[key];
  }
  const actor = actorKey ? rate.actors[actorKey] || [] : [];
  const limited = (actorKey && actor.length >= RATE_ACTOR_MAX) || rate.global.length >= RATE_GLOBAL_MAX;
  if (limited) {
    const oldest = Math.min(...(actorKey && actor.length >= RATE_ACTOR_MAX ? actor : rate.global));
    const err = new StoreError(
      "control_rate_limited",
      "Too many miner control changes in a short period. Wait a few minutes and try again.",
      429
    );
    err.retryAfterS = Math.max(1, Math.ceil((oldest + RATE_WINDOW_MS - nowMs) / 1000));
    throw err;
  }
  rate.global.push(nowMs);
  if (actorKey) rate.actors[actorKey] = [...actor, nowMs];
}

/**
 * Apply one allowlisted command.
 * opts.actorKey: hashed dashboard actor for rate limiting (channel
 * webhooks are authenticated by their provider secrets instead).
 * Returns {state, metrics, reply, changed, alreadyDesired, revision}.
 */
export async function applyCommand(command, source, opts = {}) {
  if (!COMMANDS.includes(command)) {
    throw new StoreError("unknown_command", "Unknown command. Use STATUS, RESTART, STOP or HELP.", 400);
  }
  if (command === "STATUS" || command === "HELP") {
    // A STATUS check is real traffic: if the VM agent died, run one
    // serverless tick first so the reply shows the actual recovered
    // state instead of a stale OFFLINE. HELP stays read-only.
    if (command === "STATUS") {
      const { doc, metrics } = await ensureAgentTick({ source: `${source}-status` });
      const state = stateFromDoc(doc, metrics);
      return { state, metrics, reply: replyForState(command, state, metrics), changed: false, revision: doc.revision };
    }
    const { doc, metrics, state } = await readAuthoritative();
    return { state, metrics, reply: replyForState(command, state, metrics), changed: false, revision: doc.revision };
  }
  const targetEnabled = command === "RESTART";
  let alreadyDesired = false;
  const { doc, changed } = await mutateCore(
    (draft) => {
      if ((draft.enabled !== false) === targetEnabled) {
        alreadyDesired = true;
        return false; // idempotent: no new commandSeq, no rate charge
      }
      if (opts.actorKey || opts.rateLimit) checkRate(draft, opts.actorKey || null, Date.now());
      draft.enabled = targetEnabled;
      draft.desiredState = targetEnabled ? "RUNNING" : "STOPPED";
      draft.commandSeq = (Number.isInteger(draft.commandSeq) ? draft.commandSeq : 0) + 1;
      draft.lastCommand = command;
      draft.lastSource = String(source || "api").slice(0, 40);
      draft.lastCommandAt = new Date().toISOString();
      return true;
    },
    { verify: true }
  );
  // Serverless agent acknowledges + heartbeats immediately, so the
  // reply reflects the real post-command lifecycle (RUNNING/STOPPED)
  // instead of waiting on a possibly-dead VM process.
  const ticked = await ensureAgentTick({ source: `${source}-${command.toLowerCase()}`, force: changed });
  const finalDoc = ticked.doc;
  const metrics = ticked.metrics;
  if (metrics.enabled !== targetEnabled) {
    throw new StoreError(
      "storage_read_after_write_failed",
      "Miner control change was not visible on verification; it has not been reported as applied."
    );
  }
  const state = stateFromDoc(finalDoc, metrics);
  return {
    state,
    metrics,
    reply: replyForState(command, state, metrics, { alreadyDesired }),
    changed,
    alreadyDesired,
    revision: finalDoc.revision,
    verification: {
      desiredPersisted: changed,
      alreadyDesired,
      revision: finalDoc.revision,
      acknowledged: metrics.controlAcknowledged,
      heartbeatFresh: metrics.heartbeatFresh,
      running: metrics.running,
      lifecycle: metrics.lifecycle,
    },
  };
}

function scoreText(metrics) {
  if (metrics.healthScore != null) return `Health ${metrics.healthScore}/100`;
  if (metrics.lastKnownHealthScore != null) return `Last known health ${metrics.lastKnownHealthScore}/100 (not live)`;
  return "Health unavailable yet";
}
function uptimeText(metrics) {
  if (metrics.uptimePct != null) return `Heartbeat uptime ${metrics.uptimePct}%`;
  return metrics.uptimeStatus === "collecting"
    ? `Heartbeat uptime collecting (${metrics.uptimeSampleIntervals}/${metrics.uptimeMinIntervals} intervals)`
    : "Heartbeat uptime unavailable";
}
function heartbeatText(metrics) {
  if (metrics.heartbeatAgeS == null) return "No heartbeat recorded yet";
  return metrics.heartbeatFresh
    ? `Heartbeat ${metrics.heartbeatAgeS}s ago`
    : `Last heartbeat ${metrics.heartbeatAgeS}s ago (stale)`;
}

export function replyForState(command, state, metrics, opts = {}) {
  const m = metrics || {
    lifecycle: state?.lifecycle || state?.status || "UNKNOWN",
    enabled: state?.enabled !== false,
    running: Boolean(state?.running),
    heartbeatFresh: Boolean(state?.heartbeatFresh),
    heartbeatAgeS: state?.heartbeatAgeS ?? null,
    healthScore: typeof state?.score === "number" ? state.score : null,
    lastKnownHealthScore: state?.lastKnownScore ?? null,
    uptimePct: state?.uptimePct ?? null,
    uptimeStatus: state?.uptimeStatus || "unavailable",
    uptimeSampleIntervals: 0,
    uptimeMinIntervals: 10,
    controlPending: Boolean(state?.controlPending),
  };
  if (command === "HELP") {
    return "TaoPocket commands: STATUS = check miner, RESTART = enable miner, STOP = stop testnet miner UID 1, alerts turn ON automatically when you tap Start in Telegram (ping when miner stops/restarts from dashboard), /alertsoff = stop alerts, HELP = this message.";
  }
  if (command === "STOP") {
    if (opts.alreadyDesired) return `⚠️ TaoPocket: Testnet miner is already disabled (${m.lifecycle}). ${heartbeatText(m)}. Send RESTART to enable it.`;
    return m.controlPending
      ? `⚠️ TaoPocket: STOP saved. Waiting for the miner agent to acknowledge it. ${heartbeatText(m)}.`
      : `⚠️ TaoPocket: Testnet miner stopped and acknowledged. ${heartbeatText(m)}. Send RESTART to enable it.`;
  }
  if (command === "RESTART") {
    if (m.running) return `✅ TaoPocket: Testnet miner is RUNNING. ${scoreText(m)}. ${heartbeatText(m)}.`;
    if (!m.heartbeatFresh) {
      return `⏳ TaoPocket: RESTART saved — miner is enabled, but the agent is OFFLINE (${heartbeatText(m).toLowerCase()}). It has NOT recovered yet.`;
    }
    return `⏳ TaoPocket: RESTART saved. Waiting for the miner agent to acknowledge and resume work. ${heartbeatText(m)}.`;
  }
  // STATUS
  const next = m.enabled ? "Send STOP or HELP." : "Send RESTART to enable it.";
  return `⛏️ TaoPocket miner: ${m.lifecycle} (desired ${m.enabled ? "RUNNING" : "STOPPED"}). ${scoreText(m)}. ${uptimeText(m)}. ${heartbeatText(m)}. ${next} (Testnet miner, NetUID 824)`;
}

// ---- Telegram alert subscribers (same authoritative document) ----
export async function setAlertSubscription(chatId, subscribed) {
  const id = String(chatId || "").trim();
  if (!/^-?\d+$/.test(id)) return { ok: false, error: "invalid_chat_id", subscribers: 0 };
  const { doc } = await mutateCore((draft) => {
    const set = new Set(draft.alertSubscribers || []);
    if (subscribed) set.add(id); else set.delete(id);
    draft.alertSubscribers = [...set].slice(0, 1000);
  }, { verify: true });
  return {
    ok: true,
    subscribed: doc.alertSubscribers.includes(id),
    subscribers: doc.alertSubscribers.length,
    backend: storeBackend(),
  };
}

export async function alertSubscriberCount() {
  const { doc } = await readCore();
  return doc.alertSubscribers.length;
}

export async function notifyTelegramSubscribers(command, source, state, metrics) {
  const result = { attempted: 0, sent: 0, failed: 0, skipped: null, subscribers: 0 };
  if (command !== "STOP" && command !== "RESTART") { result.skipped = "not_alert_command"; return result; }
  if (String(source || "").toLowerCase().includes("telegram")) { result.skipped = "telegram_origin"; return result; }
  const token = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token) { result.skipped = "bot_token_not_configured"; return result; }
  const { doc } = await readCore();
  const subscribers = doc.alertSubscribers || [];
  result.subscribers = subscribers.length;
  if (!subscribers.length) { result.skipped = "no_subscribers"; return result; }
  const from = source === "dashboard" ? "the dashboard" : String(source || "another surface");
  const m = metrics || agentMetrics(doc);
  const text = command === "STOP"
    ? `⚠️ TaoPocket alert: STOP saved from ${from}. Miner lifecycle ${m.lifecycle}; ${heartbeatText(m).toLowerCase()}. Send RESTART here to enable it. Send /alertsoff to stop alerts.`
    : m.running
      ? `✅ TaoPocket alert: miner RUNNING after RESTART from ${from}. ${scoreText(m)}. Send /alertsoff to stop alerts.`
      : `⏳ TaoPocket alert: RESTART saved from ${from}, but miner is ${m.lifecycle} and has not recovered yet. ${heartbeatText(m)}. Send /alertsoff to stop alerts.`;
  for (const chatId of subscribers) {
    result.attempted += 1;
    try {
      const res = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(5000),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok !== false) result.sent += 1;
      else {
        result.failed += 1;
        if (res.status === 403) await setAlertSubscription(chatId, false).catch(() => {});
      }
    } catch { result.failed += 1; }
  }
  console.log("telegram alerts notify", command, source, JSON.stringify(result));
  return result;
}

export async function sharedAlertSubscription(chatId, subscribed) {
  const local = await setAlertSubscription(chatId, subscribed);
  return { ...local, shared: true };
}

/** Channel routes: direct authoritative command, no HTTP hop/fallback. */
export async function sharedCommand(command, source, opts = {}) {
  const out = await applyCommand(command, source, opts);
  return { ...out, shared: true };
}
