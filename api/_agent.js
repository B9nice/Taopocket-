// TaoPocket real testnet miner/validator agent state.
// Miner agent (miner/agent.py) and validator agent (validator/agent.py)
// run as real processes, sign posts with HMAC-SHA256 using AGENT_SECRET,
// and communicate through /api/agent. State persists in KV or private
// Vercel Blob (same store as _miner.js). No wallet keys here.
import crypto from "node:crypto";

const BLOB_PATH = "taopocket/agent-state.json";
const KV_KEY = "taopocket:agent-state";
export const HEARTBEAT_INTERVAL_S = 30;
export const STALE_AFTER_S = 90;

function fresh() {
  return {
    enabled: true,
    firstSeenAt: null,
    heartbeatAt: null,
    seq: 0,
    beats: 0,
    missedBeats: 0,
    minerHotkey: null,
    minerUid: null,
    validatorHotkey: null,
    validatorUid: null,
    challenge: null, // {id, prompt, issuedAt, deadlineMs}
    lastTask: null, // {id, correct, latencyMs, at}
    validator: null, // {score, at, detail, weightsTx}
    history: [], // {at, score, uptimePct, latencyMs, correct, heartbeatAgeS, beats}
    updatedAt: null,
  };
}
const store = globalThis.__taopocketAgent || (globalThis.__taopocketAgent = fresh());

function kvConfig() {
  const url = String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").trim();
  const token = String(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}
const blobOn = () => Boolean(String(process.env.BLOB_READ_WRITE_TOKEN || "").trim());
let blobP = null;
const blobSdk = () => (blobP ||= import("@vercel/blob"));

async function blobRead() {
  const { get } = await blobSdk();
  let last;
  for (let i = 0; i < 3; i++) {
    try {
      const r = await get(BLOB_PATH, { access: "private", useCache: false });
      if (!r || r.statusCode !== 200 || !r.stream) return null;
      const t = await new Response(r.stream).text();
      return t ? JSON.parse(t) : null;
    } catch (e) { last = e; await new Promise((r) => setTimeout(r, 300 * (i + 1))); }
  }
  console.error("agent blobRead failed:", last?.message || last);
  throw last;
}
async function blobWrite(v) {
  const { put } = await blobSdk();
  await put(BLOB_PATH, JSON.stringify(v), {
    access: "private", addRandomSuffix: false, allowOverwrite: true,
    contentType: "application/json", cacheControlMaxAge: 0,
  });
}
async function kv(cmd) {
  const c = kvConfig();
  const r = await fetch(c.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${c.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(cmd),
  });
  const d = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error("KV " + r.status);
  return d.result;
}

export async function readAgent() {
  try {
    let raw = null;
    if (kvConfig()) { const v = await kv(["GET", KV_KEY]); raw = typeof v === "string" ? JSON.parse(v) : v; }
    else if (blobOn()) raw = await blobRead();
    if (raw && typeof raw === "object") Object.assign(store, fresh(), raw);
  } catch (e) { console.error("readAgent failed:", e?.message || e); }
  return store;
}
export async function writeAgent(mut) {
  await readAgent();
  const before = JSON.parse(JSON.stringify(store));
  mut(store);
  // Merge only changed keys onto freshest stored state: miner and
  // validator post concurrently and must not wipe each other's fields.
  const changed = {};
  for (const k of Object.keys(store)) {
    if (JSON.stringify(store[k]) !== JSON.stringify(before[k])) changed[k] = store[k];
  }
  const mine = { ...store };
  await readAgent();
  Object.assign(store, changed);
  // Blob reads can be stale under concurrent miner/validator posts:
  // never let a stale read wipe beats, history or latest timestamps.
  store.beats = Math.max(store.beats || 0, mine.beats || 0);
  store.missedBeats = Math.max(store.missedBeats || 0, mine.missedBeats || 0);
  if (mine.heartbeatAt && (!store.heartbeatAt || mine.heartbeatAt > store.heartbeatAt)) store.heartbeatAt = mine.heartbeatAt;
  if (mine.firstSeenAt && (!store.firstSeenAt || mine.firstSeenAt < store.firstSeenAt)) store.firstSeenAt = mine.firstSeenAt;
  if (mine.validator?.at && (!store.validator?.at || mine.validator.at > store.validator.at)) store.validator = mine.validator;
  const hist = new Map();
  for (const h of [...(store.history || []), ...(mine.history || [])]) if (h?.at) hist.set(h.at, h);
  store.history = [...hist.values()].sort((a, b) => a.at < b.at ? -1 : 1).slice(-500);
  store.updatedAt = new Date().toISOString();
  try {
    if (kvConfig()) await kv(["SET", KV_KEY, JSON.stringify(store)]);
    else if (blobOn()) await blobWrite(store);
  } catch (e) { console.error("writeAgent persist failed:", e?.message || e); }
  return store;
}

export function verifyAgentSignature(rawBody, signature) {
  const secret = String(process.env.AGENT_SECRET || "").trim();
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected), b = Buffer.from(String(signature).trim().toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Derived, honest metrics from actual heartbeats + validator scores.
export function agentMetrics(a, now = Date.now()) {
  const hbAgeS = a.heartbeatAt ? Math.max(0, Math.round((now - Date.parse(a.heartbeatAt)) / 1000)) : null;
  const fresh = hbAgeS != null && hbAgeS <= STALE_AFTER_S;
  const running = Boolean(a.enabled && fresh);
  let uptimePct = null;
  if (a.beats > 0 && typeof a.missedBeats === "number") {
    uptimePct = Math.round((a.beats / (a.beats + a.missedBeats)) * 1000) / 10;
  } else if (a.firstSeenAt && a.beats > 0) {
    const elapsedS = Math.max(HEARTBEAT_INTERVAL_S, (now - Date.parse(a.firstSeenAt)) / 1000);
    const expected = Math.floor(elapsedS / HEARTBEAT_INTERVAL_S) + 1;
    uptimePct = Math.min(100, Math.round((a.beats / expected) * 1000) / 10);
  }
  const vScore = a.validator && typeof a.validator.score === "number" ? a.validator.score : null;
  const health = !a.heartbeatAt ? null
    : !fresh ? (vScore ?? 0)
    : vScore != null ? Math.round(vScore)
    : 90;
  const rewardsRisk = !a.heartbeatAt ? "Unknown" : running ? "Low" : "HIGH";
  return {
    mode: running ? "LIVE" : "OFFLINE",
    running, enabled: Boolean(a.enabled), fresh,
    heartbeatAt: a.heartbeatAt, heartbeatAgeS: hbAgeS,
    seq: a.seq, beats: a.beats, firstSeenAt: a.firstSeenAt,
    uptimePct, healthScore: health,
    validatorScore: vScore,
    validatorAt: a.validator?.at || null,
    weightsTx: a.validator?.weightsTx || null,
    lastTask: a.lastTask,
    minerHotkey: a.minerHotkey, minerUid: a.minerUid,
    validatorHotkey: a.validatorHotkey, validatorUid: a.validatorUid,
    rewardsRisk,
    history: (a.history || []).slice(-240),
  };
}
