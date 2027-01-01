// TaoPocket authoritative core-state store (Phase 1).
//
// One document holds miner control, agent heartbeat/validator data and
// Telegram alert subscribers, so dashboard, Telegram and WhatsApp can
// never read different stores for the same miner. Writes are
// compare-and-swap: Vercel Blob ETag `ifMatch`, or a Redis Lua CAS when
// KV/Upstash REST is configured. Reads bypass CDN cache
// (`useCache:false`), which Vercel documents as origin/latest content.
// Warm-instance memory is only an explicit local-dev fallback; in a
// Vercel deployment with no durable store, mutations fail closed
// instead of pretending to be persistent.
//
// The production document intentionally reuses the legacy agent-state
// path/key and keeps legacy top-level fields (enabled, heartbeatAt,
// beats, validator, history, ...), so rollback to the previous
// deployment still reads a recognisable agent document. Legacy
// miner-state / alert-subscriber documents are read once as a seed and
// never deleted or overwritten by this module (non-destructive).

const LEGACY_STATE_BLOB = "taopocket/demo-miner-state.json";
const LEGACY_ALERTS_BLOB = "taopocket/telegram-alert-subscribers.json";
const LEGACY_STATE_KV = "taopocket:demo-miner-state";
const LEGACY_ALERTS_KV = "taopocket:telegram-alert-subscribers";

export function stateNamespace() {
  const raw = String(process.env.TAOPOCKET_STATE_NAMESPACE || "").trim().toLowerCase();
  if (/^[a-z0-9][a-z0-9-]{0,31}$/.test(raw)) return raw;
  const env = String(process.env.VERCEL_ENV || "").trim().toLowerCase();
  // Preview/development share the Blob token with production; never let
  // a preview deployment write production miner state by default.
  if (env === "preview" || env === "development") return env;
  return "production";
}

function blobPath() {
  const ns = stateNamespace();
  return ns === "production"
    ? "taopocket/agent-state.json"
    : `taopocket/${ns}/agent-state.json`;
}
function kvKey() {
  const ns = stateNamespace();
  return ns === "production" ? "taopocket:agent-state" : `taopocket:${ns}:agent-state`;
}

function kvConfig() {
  const url = String(process.env.KV_REST_API_URL || process.env.UPSTASH_REDIS_REST_URL || "").trim();
  const token = String(process.env.KV_REST_API_TOKEN || process.env.UPSTASH_REDIS_REST_TOKEN || "").trim();
  return url && token ? { url: url.replace(/\/$/, ""), token } : null;
}
const blobOn = () => Boolean(String(process.env.BLOB_READ_WRITE_TOKEN || "").trim());
const memoryAllowed = () =>
  process.env.TAOPOCKET_ALLOW_MEMORY_STORE === "1" || !process.env.VERCEL_ENV;

export function storeBackend() {
  if (kvConfig()) return "kv-cas";
  if (blobOn()) return "vercel-blob-private-cas";
  return memoryAllowed() ? "warm-instance-memory-dev-only" : "unavailable";
}
export function storeConsistency() {
  if (kvConfig()) return "redis-cas-read-after-write";
  if (blobOn()) return "blob-etag-cas-origin-read";
  return memoryAllowed() ? "single-process-dev-only" : "unavailable";
}

export class StoreError extends Error {
  constructor(code, message, status = 503) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export function freshCore() {
  return {
    schemaVersion: 2,
    revision: 0,
    updatedAt: null,
    // Control (desired state). `enabled` is the legacy field name.
    enabled: true,
    desiredState: "RUNNING",
    commandSeq: 0,
    lastCommand: null,
    lastSource: null,
    lastCommandAt: null,
    controlAck: null, // {commandSeq, enabled, at, bootId}
    // Agent heartbeat / validator.
    firstSeenAt: null,
    epochStartedAt: null,
    epochBeats: 0,
    epochMissedBeats: 0,
    bootId: null,
    heartbeatAt: null,
    seq: 0,
    beats: 0,
    missedBeats: 0,
    minerHotkey: null,
    minerUid: null,
    validatorHotkey: null,
    validatorUid: null,
    challenge: null,
    lastTask: null,
    validator: null,
    history: [],
    // Telegram /alerts subscribers.
    alertSubscribers: [],
    // Persisted cross-channel site notifications (control changes from
    // any source), newest last, deduped by commandSeq id.
    notifications: [],
    // Web Push pop-up subscriptions. Server-only: endpoints/keys must
    // never be returned by any public route (see api/_push.js).
    pushSubscriptions: [],
    pushLastSentSeq: 0,
    // Last push attempt summary (counts only, safe to expose).
    pushLastResult: null,
    // Last subscribe/unsubscribe/test attempt (result + error class
    // only, never endpoints/keys) so "allowed but no pop-up" can be
    // diagnosed from GET /api/push instead of guessed at.
    pushLastSubscribeResult: null,
    pushRate: { global: [], actors: {} },
    // Telegram alert dedupe + last alert summary (counts only).
    telegramLastAlertSeq: 0,
    telegramLastAlertResult: null,
    // Dashboard control rate-limit buckets (hashed actor keys only).
    controlRate: { global: [], actors: {} },
  };
}

function normalizeCore(raw) {
  const doc = { ...freshCore(), ...(raw && typeof raw === "object" ? raw : {}) };
  doc.schemaVersion = 2;
  doc.revision = Number.isInteger(doc.revision) && doc.revision >= 0 ? doc.revision : 0;
  doc.enabled = doc.enabled !== false;
  doc.desiredState = doc.enabled ? "RUNNING" : "STOPPED";
  doc.commandSeq = Number.isInteger(doc.commandSeq) && doc.commandSeq >= 0 ? doc.commandSeq : 0;
  doc.history = Array.isArray(doc.history) ? doc.history.slice(-500) : [];
  doc.alertSubscribers = Array.isArray(doc.alertSubscribers)
    ? [...new Set(doc.alertSubscribers.map(String).filter((id) => /^-?\d+$/.test(id)))].slice(0, 1000)
    : [];
  doc.notifications = Array.isArray(doc.notifications)
    ? doc.notifications.filter((n) => n && typeof n.id === "string" && typeof n.title === "string").slice(-50)
    : [];
  doc.pushSubscriptions = Array.isArray(doc.pushSubscriptions)
    ? doc.pushSubscriptions.filter((s) => s && typeof s.endpoint === "string" &&
        s.keys && typeof s.keys.p256dh === "string" && typeof s.keys.auth === "string").slice(0, 100)
    : [];
  doc.pushLastSentSeq = Number.isInteger(doc.pushLastSentSeq) && doc.pushLastSentSeq >= 0 ? doc.pushLastSentSeq : 0;
  doc.pushLastResult = doc.pushLastResult && typeof doc.pushLastResult === "object"
    ? { seq: Number(doc.pushLastResult.seq) || 0, at: String(doc.pushLastResult.at || ""),
        attempted: Number(doc.pushLastResult.attempted) || 0, sent: Number(doc.pushLastResult.sent) || 0,
        failed: Number(doc.pushLastResult.failed) || 0, subscribers: Number(doc.pushLastResult.subscribers) || 0,
        skipped: doc.pushLastResult.skipped ? String(doc.pushLastResult.skipped).slice(0, 60) : null }
    : null;
  doc.pushLastSubscribeResult = doc.pushLastSubscribeResult && typeof doc.pushLastSubscribeResult === "object"
    ? { action: String(doc.pushLastSubscribeResult.action || "").slice(0, 20),
        ok: Boolean(doc.pushLastSubscribeResult.ok),
        at: String(doc.pushLastSubscribeResult.at || ""),
        subscribers: Number(doc.pushLastSubscribeResult.subscribers) || 0,
        error: doc.pushLastSubscribeResult.error ? String(doc.pushLastSubscribeResult.error).slice(0, 60) : null }
    : null;
  doc.telegramLastAlertSeq = Number.isInteger(doc.telegramLastAlertSeq) && doc.telegramLastAlertSeq >= 0
    ? doc.telegramLastAlertSeq : 0;
  doc.telegramLastAlertResult = doc.telegramLastAlertResult && typeof doc.telegramLastAlertResult === "object"
    ? { seq: Number(doc.telegramLastAlertResult.seq) || 0,
        command: String(doc.telegramLastAlertResult.command || "").slice(0, 10),
        source: String(doc.telegramLastAlertResult.source || "").slice(0, 40),
        at: String(doc.telegramLastAlertResult.at || ""),
        attempted: Number(doc.telegramLastAlertResult.attempted) || 0,
        sent: Number(doc.telegramLastAlertResult.sent) || 0,
        failed: Number(doc.telegramLastAlertResult.failed) || 0,
        subscribers: Number(doc.telegramLastAlertResult.subscribers) || 0,
        skipped: doc.telegramLastAlertResult.skipped ? String(doc.telegramLastAlertResult.skipped).slice(0, 60) : null }
    : null;
  if (!doc.pushRate || typeof doc.pushRate !== "object") doc.pushRate = { global: [], actors: {} };
  if (!Array.isArray(doc.pushRate.global)) doc.pushRate.global = [];
  if (!doc.pushRate.actors || typeof doc.pushRate.actors !== "object") doc.pushRate.actors = {};
  if (!doc.controlRate || typeof doc.controlRate !== "object") doc.controlRate = { global: [], actors: {} };
  if (!Array.isArray(doc.controlRate.global)) doc.controlRate.global = [];
  if (!doc.controlRate.actors || typeof doc.controlRate.actors !== "object") doc.controlRate.actors = {};
  return doc;
}

const clone = (v) => JSON.parse(JSON.stringify(v));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---- KV / Upstash REST ----
async function kv(command) {
  const cfg = kvConfig();
  const res = await fetch(cfg.url, {
    method: "POST",
    headers: { Authorization: `Bearer ${cfg.token}`, "Content-Type": "application/json" },
    body: JSON.stringify(command),
    signal: AbortSignal.timeout(8000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new StoreError("kv_error", `KV request failed (${res.status}).`);
  return data.result;
}
const KV_CAS = `
local cur = redis.call('GET', KEYS[1])
local expected = tonumber(ARGV[1])
if cur then
  local ok, dec = pcall(cjson.decode, cur)
  local rev = 0
  if ok and type(dec) == 'table' and dec.revision then rev = tonumber(dec.revision) or 0 end
  if rev ~= expected then return {0, cur} end
elseif expected ~= 0 then
  return {0, ''}
end
redis.call('SET', KEYS[1], ARGV[2])
return {1, ARGV[2]}`;

// ---- Vercel Blob ----
let blobP = null;
const blobSdk = () => (blobP ||= import("@vercel/blob"));
async function blobGetJson(pathname) {
  const { get, head } = await blobSdk();
  try {
    const r = await get(pathname, { access: "private", useCache: false });
    if (!r || r.statusCode !== 200 || !r.stream) return null;
    const text = await new Response(r.stream).text();
    return { value: text ? JSON.parse(text) : null, etag: r.blob?.etag || null };
  } catch (e) {
    // A not-yet-created private blob can surface as a 403 fetch error
    // rather than null (observed on the preview namespace). Confirm
    // absence with head() before treating it as an empty document;
    // any other failure is a real storage error, never empty state.
    try {
      await head(pathname);
    } catch (headErr) {
      if (headErr?.name === "BlobNotFoundError" || /not found|does not exist|no such|404/i.test(String(headErr?.message || headErr))) {
        return null;
      }
      throw new StoreError("storage_read_failed", `State read failed: ${headErr?.message || headErr}`);
    }
    throw new StoreError("storage_read_failed", `State read failed: ${e?.message || e}`);
  }
}

// ---- warm-instance dev fallback ----
const memory = globalThis.__taopocketCore || (globalThis.__taopocketCore = { doc: null });

async function readRaw() {
  if (kvConfig()) {
    const raw = await kv(["GET", kvKey()]);
    return { value: typeof raw === "string" ? JSON.parse(raw) : raw, etag: null };
  }
  if (blobOn()) return (await blobGetJson(blobPath())) || { value: null, etag: null };
  if (memoryAllowed()) return { value: memory.doc ? clone(memory.doc) : null, etag: null };
  throw new StoreError(
    "storage_unavailable",
    "No durable state store is configured (set KV_REST_API_URL/KV_REST_API_TOKEN or connect a private Vercel Blob store)."
  );
}

// One-time, read-only seed from legacy documents (production only).
async function seedLegacy(doc, rawExisted) {
  if (stateNamespace() !== "production") return doc;
  const needsAlerts = !Array.isArray(doc.alertSubscribers) || doc.alertSubscribers.length === 0;
  const needsCommand = !doc.lastCommand;
  if (rawExisted && !needsAlerts && !needsCommand) return doc;
  try {
    let legacyState = null;
    let legacyAlerts = null;
    if (kvConfig()) {
      const [s, a] = await Promise.all([kv(["GET", LEGACY_STATE_KV]), kv(["GET", LEGACY_ALERTS_KV])]);
      legacyState = typeof s === "string" ? JSON.parse(s) : s;
      legacyAlerts = typeof a === "string" ? JSON.parse(a) : a;
    } else if (blobOn()) {
      const [s, a] = await Promise.all([blobGetJson(LEGACY_STATE_BLOB), blobGetJson(LEGACY_ALERTS_BLOB)]);
      legacyState = s?.value || null;
      legacyAlerts = a?.value || null;
    }
    if (needsAlerts && Array.isArray(legacyAlerts)) {
      doc.alertSubscribers = [...new Set(legacyAlerts.map(String).filter((id) => /^-?\d+$/.test(id)))];
    }
    if (needsCommand && legacyState && typeof legacyState === "object") {
      doc.lastCommand = legacyState.lastCommand || null;
      doc.lastSource = legacyState.lastSource || null;
      doc.lastCommandAt = legacyState.updatedAt || null;
    }
  } catch (e) {
    console.error("legacy state seed failed:", e?.message || e);
  }
  return doc;
}

const readCache = globalThis.__taopocketCoreCache || (globalThis.__taopocketCoreCache = { at: 0, ns: null, doc: null, etag: null });

export async function readCore({ maxAgeMs = 0 } = {}) {
  const ns = stateNamespace();
  if (maxAgeMs > 0 && readCache.doc && readCache.ns === ns && Date.now() - readCache.at <= maxAgeMs) {
    return { doc: clone(readCache.doc), etag: readCache.etag, backend: storeBackend(), consistency: storeConsistency(), namespace: ns, cached: true };
  }
  const { value, etag } = await readRaw();
  let doc = normalizeCore(value);
  doc = await seedLegacy(doc, Boolean(value));
  readCache.at = Date.now(); readCache.ns = ns; readCache.doc = clone(doc); readCache.etag = etag;
  return { doc, etag, backend: storeBackend(), consistency: storeConsistency(), namespace: ns, cached: false };
}

/**
 * CAS mutation. `mutator(doc)` mutates a draft; return `false` to abort
 * without writing. Throws StoreError on storage failure / contention
 * exhaustion — callers must not report success in that case.
 */
export async function mutateCore(mutator, { retries = 8, verify = false } = {}) {
  let lastConflict = null;
  for (let attempt = 0; attempt <= retries; attempt++) {
    const { value, etag } = await readRaw();
    let doc = normalizeCore(value);
    doc = await seedLegacy(doc, Boolean(value));
    const draft = clone(doc);
    const result = mutator(draft);
    if (result === false) return { doc, changed: false, backend: storeBackend() };
    draft.schemaVersion = 2;
    draft.revision = doc.revision + 1;
    draft.updatedAt = new Date().toISOString();
    draft.enabled = draft.enabled !== false;
    draft.desiredState = draft.enabled ? "RUNNING" : "STOPPED";
    draft.history = Array.isArray(draft.history) ? draft.history.slice(-500) : [];
    const payload = JSON.stringify(draft);
    try {
      if (kvConfig()) {
        const out = await kv(["EVAL", KV_CAS, 1, kvKey(), String(doc.revision), payload]);
        if (!Array.isArray(out) || Number(out[0]) !== 1) {
          lastConflict = new Error("kv revision conflict");
          await sleep(40 * (attempt + 1) + Math.random() * 60);
          continue;
        }
      } else if (blobOn()) {
        const { put } = await blobSdk();
        const opts = {
          access: "private",
          addRandomSuffix: false,
          contentType: "application/json",
          cacheControlMaxAge: 60,
        };
        if (value && etag) {
          await put(blobPath(), payload, { ...opts, allowOverwrite: true, ifMatch: etag });
        } else if (value && !etag) {
          // Existing document but no ETag from the SDK: refuse an
          // unconditional overwrite that could clobber a concurrent write.
          throw new StoreError("storage_etag_missing", "Blob read returned no ETag; refusing unconditional overwrite.");
        } else {
          await put(blobPath(), payload, { ...opts, allowOverwrite: false });
        }
      } else if (memoryAllowed()) {
        if ((memory.doc?.revision || 0) !== doc.revision) {
          lastConflict = new Error("memory revision conflict");
          await sleep(10 * (attempt + 1) + Math.random() * 30);
          continue;
        }
        memory.doc = clone(draft);
      } else {
        throw new StoreError("storage_unavailable", "No durable state store is configured.");
      }
    } catch (e) {
      const name = e?.name || "";
      const msg = String(e?.message || e);
      const conflict =
        name === "BlobPreconditionFailedError" ||
        /precondition|already exists|conflict/i.test(msg);
      if (conflict && attempt < retries) {
        lastConflict = e;
        await sleep(40 * (attempt + 1) + Math.random() * 80);
        continue;
      }
      if (e instanceof StoreError) throw e;
      throw new StoreError("storage_write_failed", `State write failed: ${msg}`);
    }
    readCache.at = Date.now(); readCache.ns = stateNamespace(); readCache.doc = clone(draft); readCache.etag = null;
    if (verify) {
      const check = await readCore();
      if (check.doc.revision < draft.revision) {
        throw new StoreError(
          "storage_read_after_write_failed",
          "State write was not visible on read-after-write verification."
        );
      }
      return { doc: check.doc, changed: true, backend: storeBackend(), verifiedRevision: check.doc.revision };
    }
    return { doc: draft, changed: true, backend: storeBackend() };
  }
  throw new StoreError(
    "storage_contention",
    `State update kept conflicting with concurrent writes${lastConflict ? `: ${lastConflict.message}` : ""}.`
  );
}
