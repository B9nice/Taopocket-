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
import { notifyPushSubscribers } from "./_push.js";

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
    lastCommandAt: doc.lastCommandAt || null,
    notifications: Array.isArray(doc.notifications) ? doc.notifications.slice(-20) : [],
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

export function sourceLabel(source) {
  const src = String(source || "api").toLowerCase();
  if (src.includes("telegram")) return "Telegram";
  if (src.includes("whatsapp")) return "WhatsApp";
  if (src === "dashboard") return "the site dashboard";
  return String(source || "another surface");
}

/** One persisted site notification per real control change. */
export function notificationFor(command, source, commandSeq, at) {
  const via = sourceLabel(source);
  return {
    id: `cmd-${commandSeq}`,
    command,
    source: String(source || "api").slice(0, 40),
    title: command === "STOP" ? `Miner stopped via ${via}` : `Miner restarted via ${via}`,
    detail: command === "STOP"
      ? "Testnet miner UID 1 (NetUID 824) was stopped. Send RESTART in Telegram or tap Restart on the site to enable it."
      : "Testnet miner UID 1 (NetUID 824) was restarted. Recovery is only confirmed by a fresh heartbeat.",
    at,
  };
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
      const note = notificationFor(command, source, draft.commandSeq, draft.lastCommandAt);
      draft.notifications = [...(Array.isArray(draft.notifications) ? draft.notifications : [])
        .filter((n) => n.id !== note.id), note].slice(-50);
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
  // Cross-channel: every real control change alerts ALL Telegram
  // subscribers, including the chat that sent the command — the
  // owner expects a notification ping, not only a command reply
  // (2027-01-01 complaint: "both tg and notification pop up is not
  // working"). Deduped by commandSeq inside the notifier; the site
  // notification is persisted above.
  const alerts = changed
    ? await notifyTelegramSubscribers(command, source, state, metrics,
        { actorChatId: opts.actorChatId, commandSeq: state.commandSeq, sender: opts.telegramSender })
    : { attempted: 0, sent: 0, failed: 0, skipped: "no_change", subscribers: 0 };
  // Same real change also pops up on subscribed phones (Web Push),
  // deduped by commandSeq inside notifyPushSubscribers.
  const push = changed
    ? await notifyPushSubscribers(
        notificationFor(command, source, state.commandSeq, doc.lastCommandAt),
        { sender: opts.pushSender })
    : { attempted: 0, sent: 0, failed: 0, pruned: 0, skipped: "no_change", subscribers: 0 };
  return {
    state,
    alerts,
    push,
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

export async function notifyTelegramSubscribers(command, source, state, metrics, opts = {}) {
  const result = { attempted: 0, sent: 0, failed: 0, skipped: null, subscribers: 0 };
  const seq = Number.isInteger(opts.commandSeq) ? opts.commandSeq : 0;
  const finish = async () => {
    // Counts-only summary for diagnosis (never chat ids).
    try {
      await mutateCore((draft) => {
        draft.telegramLastAlertResult = {
          seq, command, source: String(source || "").slice(0, 40),
          at: new Date().toISOString(), attempted: result.attempted,
          sent: result.sent, failed: result.failed,
          subscribers: result.subscribers, skipped: result.skipped,
        };
      });
    } catch { /* diagnosis must never break alerts */ }
    console.log("telegram alerts notify", command, source, JSON.stringify(result));
    return result;
  };
  if (command !== "STOP" && command !== "RESTART") { result.skipped = "not_alert_command"; return finish(); }
  const token = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token && !opts.sender) { result.skipped = "bot_token_not_configured"; return finish(); }
  const { doc } = await readCore();
  // Actor included: a subscriber who sends STOP/RESTART gets the
  // alert ping as well as the direct command reply.
  const subscribers = [...new Set((doc.alertSubscribers || []).map(String))];
  result.subscribers = subscribers.length;
  if (!subscribers.length) { result.skipped = "no_subscribers"; return finish(); }
  if (seq >= 1) {
    // Claim the seq before sending so retries/duplicates of the
    // same control change can never double-ping.
    let claimed = false;
    await mutateCore((draft) => {
      if ((draft.telegramLastAlertSeq || 0) >= seq) return false;
      draft.telegramLastAlertSeq = seq;
      claimed = true;
    });
    if (!claimed) { result.skipped = "duplicate_command_seq"; return finish(); }
  }
  const from = sourceLabel(source);
  const m = metrics || agentMetrics(doc);
  const text = command === "STOP"
    ? `⚠️ TaoPocket alert: miner stopped via ${from}. Miner lifecycle ${m.lifecycle}; ${heartbeatText(m).toLowerCase()}. Send RESTART here to enable it. Send /alertsoff to stop alerts.`
    : m.running
      ? `✅ TaoPocket alert: miner RUNNING after RESTART via ${from}. ${scoreText(m)}. Send /alertsoff to stop alerts.`
      : `⏳ TaoPocket alert: RESTART saved via ${from}, but miner is ${m.lifecycle} and has not recovered yet. ${heartbeatText(m)}. Send /alertsoff to stop alerts.`;
  for (const chatId of subscribers) {
    result.attempted += 1;
    try {
      if (opts.sender) { // tests only; production uses Bot API below
        await opts.sender(chatId, text);
        result.sent += 1;
        continue;
      }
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
  return finish();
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
