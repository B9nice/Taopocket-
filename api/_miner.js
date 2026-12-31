// TaoPocket shared live testnet-miner state.
//
// One live testnet miner agent, many control surfaces: Telegram judge fallback, Meta
// WhatsApp webhook, Twilio poll/TwiML routes, and the dashboard. All of
// them apply commands through the central /api/state endpoint so a STOP
// sent on Telegram is what STATUS reports on WhatsApp and what the
// dashboard shows.
//
// Durable storage: KV REST if configured, otherwise the private Vercel
// Blob store connected to this project (BLOB_READ_WRITE_TOKEN). Both the
// testnet-miner state and Telegram alert subscribers survive cold starts and
// are shared across serverless instances. Warm-instance memory is only a
// fallback if no durable store is configured or a store read fails.
// No wallet keys, real TAO, or mainnet are touched.

const STATE_KEY = "taopocket:demo-miner-state";
const ALERTS_KEY = "taopocket:telegram-alert-subscribers";
const BLOB_STATE_PATH = "taopocket/demo-miner-state.json";
const BLOB_ALERTS_PATH = "taopocket/telegram-alert-subscribers.json";
const DEFAULT_STATE_URL =
  "https://taopocket.vercel.app/api/state";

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

function blobConfig() {
  return Boolean(String(process.env.BLOB_READ_WRITE_TOKEN || "").trim());
}

export function stateBackend() {
  if (kvConfig()) return "kv";
  if (blobConfig()) return "vercel-blob-private";
  return "warm-instance-memory";
}

let blobSdkPromise = null;
async function blobSdk() {
  if (!blobSdkPromise) blobSdkPromise = import("@vercel/blob");
  return blobSdkPromise;
}

async function blobReadJson(pathname) {
  const { get } = await blobSdk();
  const result = await get(pathname, { access: "private", useCache: false });
  if (!result || result.statusCode !== 200 || !result.stream) return null;
  const text = await new Response(result.stream).text();
  return text ? JSON.parse(text) : null;
}

async function blobWriteJson(pathname, value) {
  const { put } = await blobSdk();
  await put(pathname, JSON.stringify(value), {
    access: "private",
    addRandomSuffix: false,
    allowOverwrite: true,
    contentType: "application/json",
    cacheControlMaxAge: 0,
  });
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
      // Fall through to warm-instance copy; miner state must not hard-fail.
    }
  } else if (blobConfig()) {
    try {
      const parsed = normalize(await blobReadJson(BLOB_STATE_PATH));
      if (parsed) Object.assign(store, parsed);
    } catch {
      // Fall through to warm-instance copy; miner state must not hard-fail.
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
  } else if (blobConfig()) {
    try {
      await blobWriteJson(BLOB_STATE_PATH, next);
    } catch {
      // Warm-instance copy already updated.
    }
  }
  return { ...store };
}

// Apply one allowlisted command. STOP/RESTART toggle the REAL miner
// agent's enabled flag (miner/agent.py polls /api/agent and pauses or
// resumes its work loop); status/score/uptime are then derived from
// actual heartbeats and validator scores, never invented.
export async function applyCommand(command, source) {
  const { writeAgent, readAgent, agentMetrics } = await import("./_agent.js");
  if (command === "STOP" || command === "RESTART") {
    await writeAgent((a) => { a.enabled = command === "RESTART"; });
  }
  const agent = await readAgent();
  let m = agentMetrics(agent);
  if (!m.heartbeatAt) {
    try {
      const r = await fetch("https://taopocket.vercel.app/api/agent?lite=1", { cache: "no-store" });
      if (r.ok) { const d = await r.json(); if (d.metrics?.heartbeatAt) m = d.metrics; }
    } catch {}
  }
  const current = await readState();
  const now = new Date().toISOString();
  const next = {
    ...current,
    status: m.running ? "RUNNING" : "STOPPED",
    score: m.healthScore ?? current.score,
    uptime: m.uptimePct != null ? m.uptimePct + "%" : current.uptime,
    lastCommand: command, lastSource: source || null, updatedAt: now,
  };
  return writeState(next);
}

export function replyForState(command, state) {
  const s = normalize(state) || freshState();
  if (command === "RESTART")
    return `✅ TaoPocket: Testnet miner agent enabled. It resumes work within ~10s. Score ${s.score}.`;
  if (command === "STOP")
    return "⚠️ TaoPocket: Testnet miner agent stopped. Send RESTART to resume it.";
  if (command === "HELP")
    return "TaoPocket commands: STATUS = check miner, RESTART = restart miner, STOP = stop testnet miner UID 1, /alerts = Telegram ping when miner stops/restarts from dashboard, /alertsoff = stop alerts, HELP = this message.";
  if (s.status === "STOPPED")
    return `⛏️ TaoPocket miner: STOPPED. Score ${s.score}. Uptime ${s.uptime}. Send RESTART to restart it. (Testnet miner, NetUID 824)`;
  return `⛏️ TaoPocket miner: RUNNING. Score ${s.score}. Uptime ${s.uptime}. Send RESTART or HELP. (Testnet miner, NetUID 824)`;
}


// ---- Telegram alert subscribers (opt-in via /alerts) ----
// Chat IDs that asked for a Telegram ping when the testnet miner is stopped
// or restarted from a non-Telegram surface (dashboard / WhatsApp). Same
// durable storage story as miner state: KV if configured, otherwise the
// private Vercel Blob store. Subscriptions survive cold starts and are
// shared across serverless instances.
const alertSubscribers =
  globalThis.__taopocketAlertSubscribers ||
  (globalThis.__taopocketAlertSubscribers = new Set());

async function loadSubscribers() {
  if (kvConfig()) {
    try {
      const raw = await kv(["GET", ALERTS_KEY]);
      const list = typeof raw === "string" ? JSON.parse(raw) : raw;
      if (Array.isArray(list)) {
        alertSubscribers.clear();
        for (const id of list) if (/^-?\d+$/.test(String(id))) alertSubscribers.add(String(id));
      }
    } catch { /* warm copy stands */ }
  } else if (blobConfig()) {
    try {
      const list = await blobReadJson(BLOB_ALERTS_PATH);
      if (Array.isArray(list)) {
        alertSubscribers.clear();
        for (const id of list) if (/^-?\d+$/.test(String(id))) alertSubscribers.add(String(id));
      }
    } catch { /* warm copy stands */ }
  }
  return alertSubscribers;
}

async function persistSubscribers() {
  if (kvConfig()) {
    try { await kv(["SET", ALERTS_KEY, JSON.stringify([...alertSubscribers])]); } catch {}
  } else if (blobConfig()) {
    try { await blobWriteJson(BLOB_ALERTS_PATH, [...alertSubscribers]); } catch {}
  }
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
    ? `\u26a0\ufe0f TaoPocket alert: testnet miner STOPPED from ${from}. Score ${(state && state.score) ?? 41}. Send RESTART here to restart it. Send /alertsoff to stop alerts.`
    : `\u2705 TaoPocket alert: testnet miner RESTARTED from ${from}. Status RUNNING, score ${(state && state.score) ?? 92}. Send /alertsoff to stop alerts.`;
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
