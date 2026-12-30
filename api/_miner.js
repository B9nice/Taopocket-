// TaoPocket shared demo-miner state.
//
// One demo miner, many control surfaces: Telegram judge fallback, Meta
// WhatsApp webhook, Twilio poll/TwiML routes, and the dashboard. All of
// them apply commands through the central /api/state endpoint so a STOP
// sent on Telegram is what STATUS reports on WhatsApp and what the
// dashboard shows.
//
// Honest limits: without a KV store configured (KV_REST_API_URL +
// KV_REST_API_TOKEN, or the UPSTASH_REDIS_REST_* equivalents), state
// lives in the warm serverless instance serving /api/state. It resets
// to RUNNING on cold start / redeploy and, under heavy concurrency,
// separate instances could briefly disagree. That is acceptable for a
// labelled demo miner; production would use a database-backed state +
// audit log. No wallet keys, real TAO, or mainnet are touched.

const STATE_KEY = "taopocket:demo-miner-state";
const ALERTS_KEY = "taopocket:telegram-alert-subscribers";
const DEFAULT_STATE_URL =
  "https://taopocket-be-nice-hackathon-and-project.vercel.app/api/state";

export const COMMANDS = ["STATUS", "RESTART", "STOP", "HELP"];

export function commandOf(body) {
  const t = String(body || "").trim().toUpperCase();
  if (/^JOIN\b/.test(t)) return null; // Twilio sandbox join phrase
  const words = t.match(/[A-Z]+/g) || [];
  return words.find((w) => COMMANDS.includes(w)) || null;
}

function freshState() {
  return {
    status: "RUNNING",
    score: 92,
    uptime: "99.1%",
    updatedAt: new Date().toISOString(),
    lastCommand: null,
    lastSource: null,
  };
}

// Warm-instance store, shared by every import inside one instance.
const store = globalThis.__taopocketMinerState || (globalThis.__taopocketMinerState = freshState());

function normalize(raw) {
  if (!raw || typeof raw !== "object") return null;
  const status = raw.status === "STOPPED" ? "STOPPED" : "RUNNING";
  return {
    status,
    score: typeof raw.score === "number" ? raw.score : status === "RUNNING" ? 92 : 41,
    uptime: typeof raw.uptime === "string" ? raw.uptime : "99.1%",
    updatedAt: raw.updatedAt || new Date().toISOString(),
    lastCommand: raw.lastCommand || null,
    lastSource: raw.lastSource || null,
  };
}

function kvConfig() {
  const url = String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").trim();
  const token = String(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}

export function stateBackend() {
  return kvConfig() ? "kv" : "warm-instance-memory";
}

async function kv(command) {
  const cfg = kvConfig();
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`KV ${res.status}`);
  return data.result;
}

export async function readState() {
  if (kvConfig()) {
    try {
      const raw = await kv(["GET", STATE_KEY]);
      const parsed = normalize(typeof raw === "string" ? JSON.parse(raw) : raw);
      if (parsed) Object.assign(store, parsed);
    } catch {
      // Fall through to warm-instance copy; demo state must not hard-fail.
    }
  }
  return { ...store };
}

async function writeState(next) {
  Object.assign(store, next);
  if (kvConfig()) {
    try {
      await kv(["SET", STATE_KEY, JSON.stringify(next)]);
    } catch {
      // Warm-instance copy already updated.
    }
  }
  return { ...store };
}

// Apply one allowlisted command to the shared state (used by /api/state).
export async function applyCommand(command, source) {
  const current = await readState();
  const now = new Date().toISOString();
  let next = { ...current };
  if (command === "STOP") {
    next = { ...next, status: "STOPPED", score: 41, lastCommand: "STOP", lastSource: source || null, updatedAt: now };
  } else if (command === "RESTART") {
    next = { ...next, status: "RUNNING", score: 92, uptime: "99.1%", lastCommand: "RESTART", lastSource: source || null, updatedAt: now };
  } else if (command === "STATUS" || command === "HELP") {
    next = { ...next, lastCommand: command, lastSource: source || null, updatedAt: now };
  }
  return writeState(next);
}

export function replyForState(command, state) {
  const s = normalize(state) || freshState();
  if (command === "RESTART")
    return `✅ TaoPocket: Miner restarted. Status: RUNNING. Score ${s.score}. (Demo miner, testnet simulation)`;
  if (command === "STOP")
    return "⚠️ TaoPocket: Miner stopped (simulated). Send RESTART to restart it.";
  if (command === "HELP")
    return "TaoPocket commands: STATUS = check miner, RESTART = restart miner, STOP = simulate stop, /alerts = Telegram ping when miner stops/restarts from dashboard, /alertsoff = stop alerts, HELP = this message.";
  if (s.status === "STOPPED")
    return `⛏️ TaoPocket miner: STOPPED. Score ${s.score}. Uptime ${s.uptime}. Send RESTART to restart it. (Demo miner)`;
  return `⛏️ TaoPocket miner: RUNNING. Score ${s.score}. Uptime ${s.uptime}. Send RESTART or HELP. (Demo miner)`;
}


// ---- Telegram alert subscribers (opt-in via /alerts) ----
// Chat IDs that asked for a Telegram ping when the demo miner is stopped
// or restarted from a non-Telegram surface (dashboard / WhatsApp). Same
// storage story as miner state: KV if configured, else warm-instance
// memory in the instance serving /api/state (subscriptions are routed
// through /api/state for exactly that reason). Resets on cold start
// without KV — users can simply send /alerts again.
const alertSubscribers =
  globalThis.__taopocketAlertSubscribers ||
  (globalThis.__taopocketAlertSubscribers = new Set());

async function loadSubscribers() {
  if (kvConfig()) {
    try {
      const raw = await kv(["GET", ALERTS_KEY]);
      const list = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (Array.isArray(list)) for (const id of list) alertSubscribers.add(String(id));
    } catch { /* warm copy stands */ }
  }
  return alertSubscribers;
}

async function persistSubscribers() {
  if (!kvConfig()) return;
  try { await kv(["SET", ALERTS_KEY, JSON.stringify([...alertSubscribers])]); } catch {}
}

export async function setAlertSubscription(chatId, subscribed) {
  const id = String(chatId || "").trim();
  if (!/^-?\d+$/.test(id)) return { ok: false, error: "invalid_chat_id", subscribers: alertSubscribers.size };
  await loadSubscribers();
  if (subscribed) alertSubscribers.add(id); else alertSubscribers.delete(id);
  await persistSubscribers();
  return { ok: true, subscribed: alertSubscribers.has(id), subscribers: alertSubscribers.size, backend: stateBackend() };
}

export async function alertSubscriberCount() {
  await loadSubscribers();
  return alertSubscribers.size;
}

// Send a Telegram alert to every /alerts subscriber. Only for STOP /
// RESTART that did NOT come from Telegram (the Telegram sender already
// gets a direct reply confirmation, so alerting again would duplicate).
export async function notifyTelegramSubscribers(command, source, state) {
  const result = { attempted: 0, sent: 0, failed: 0, skipped: null };
  if (command !== "STOP" && command !== "RESTART") { result.skipped = "not_alert_command"; return result; }
  if (String(source || "").toLowerCase().includes("telegram")) { result.skipped = "telegram_origin"; return result; }
  const token = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token) { result.skipped = "bot_token_not_configured"; return result; }
  await loadSubscribers();
  if (!alertSubscribers.size) { result.skipped = "no_subscribers"; return result; }
  const from = source === "dashboard" ? "the dashboard" : String(source || "another surface");
  const text = command === "STOP"
    ? `\u26a0\ufe0f TaoPocket alert: demo miner STOPPED from ${from}. Score ${(state && state.score) ?? 41}. Send RESTART here to restart it. Send /alertsoff to stop alerts.`
    : `\u2705 TaoPocket alert: demo miner RESTARTED from ${from}. Status RUNNING, score ${(state && state.score) ?? 92}. Send /alertsoff to stop alerts.`;
  for (const chatId of [...alertSubscribers]) {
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
        if (res.status === 403) { alertSubscribers.delete(chatId); await persistSubscribers(); }
      }
    } catch { result.failed += 1; }
  }
  return result;
}

// Telegram route routes (un)subscription through central /api/state so
// the subscriber list lives in the same instance that applies dashboard
// commands and fires alerts. Local fallback keeps the reply honest.
export async function sharedAlertSubscription(chatId, subscribed) {
  const url = String(process.env.TAOPOCKET_STATE_URL || DEFAULT_STATE_URL).trim();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ alertAction: subscribed ? "subscribe" : "unsubscribe", chatId: String(chatId), source: "telegram" }),
      signal: AbortSignal.timeout(4000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok) return { ...data, shared: true };
    throw new Error(`state endpoint ${res.status}`);
  } catch {
    const local = await setAlertSubscription(chatId, subscribed);
    return { ...local, shared: false };
  }
}

// Channel routes call this: POST the command to the central /api/state
// endpoint so every surface shares one state, with a local fallback if
// the internal call fails (reply still sent, state best-effort).
export async function sharedCommand(command, source) {
  const url = String(process.env.TAOPOCKET_STATE_URL || DEFAULT_STATE_URL).trim();
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ command, source }),
      signal: AbortSignal.timeout(4000),
    });
    const data = await res.json().catch(() => ({}));
    if (res.ok && data.ok && data.state) {
      return { state: normalize(data.state), reply: data.reply || replyForState(command, data.state), shared: true };
    }
    throw new Error(`state endpoint ${res.status}`);
  } catch {
    const state = await applyCommand(command, source);
    return { state, reply: replyForState(command, state), shared: false };
  }
}
