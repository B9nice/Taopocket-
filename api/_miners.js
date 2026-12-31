// TaoPocket multi-miner registry (new UIDs on NetUID 824).
// No key custody: miners pair with a one-time token (only its SHA-256
// hash is stored), heartbeat from their own server, answer validator
// challenges, and get scored server-side. Registration is verified
// against live testnet chain state before a token is issued.
import crypto from "node:crypto";
import { readCore, mutateCore, StoreError } from "./_store.js";
import { lookupWallet } from "./wallet.js";

export const MINER_STALE_S = 90;
export const CHALLENGE_TIMEOUT_S = 75;
export const SCORE_ROUND_S = 60;
const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const ageS = (iso, now = Date.now()) => iso ? Math.max(0, Math.round((now - Date.parse(iso)) / 1000)) : null;
export const validHotkey = (h) => /^5[1-9A-HJ-NP-Za-km-z]{46,47}$/.test(String(h || ""));

export function publicMiner(m, now = Date.now()) {
  if (!m) return null;
  const hb = ageS(m.heartbeatAt, now);
  const fresh = hb != null && hb <= MINER_STALE_S;
  const score = m.validator?.score ?? null;
  const scoreAge = ageS(m.validator?.at, now);
  return {
    hotkey: m.hotkey, uid: m.uid, name: m.name || `UID ${m.uid}`,
    netuid: 824, status: !m.heartbeatAt ? "WAITING_FOR_AGENT" : fresh ? "RUNNING" : "OFFLINE",
    running: fresh, heartbeatAt: m.heartbeatAt || null, heartbeatAgeS: hb,
    beats: m.beats || 0, firstSeenAt: m.firstSeenAt || null,
    score: fresh && scoreAge != null && scoreAge <= 240 ? score : null,
    lastKnownScore: score, scoreAt: m.validator?.at || null,
    scoreDetail: m.validator?.detail || null,
    lastTask: m.lastTask || null,
    history: (m.history || []).slice(-60),
    alertChats: (m.alertChats || []).length,
    pairedAt: m.pairedAt || null,
    weightsNote: "Off-chain validator score. On-chain weights for new UIDs are set by Validator UID 2 in batches; emission allocation is read live from chain in the Mine tab.",
  };
}

function newChallenge(nowIso) {
  const a = crypto.randomInt(11, 100), b = crypto.randomInt(3, 20), c = crypto.randomInt(2, 13);
  return { id: `ch-${Date.now()}-${crypto.randomInt(1000, 9999)}`,
    prompt: `What is ${a} + ${b} * ${c}? Reply with the number only.`,
    expectedHash: sha(String(a + b * c)), issuedAt: nowIso };
}

function scoreMiner(m, score, detail, nowIso) {
  m.validator = { score, at: nowIso, detail, source: "taopocket-validator" };
  m.history = [...(m.history || []), { at: nowIso, score,
    latencyMs: m.lastTask?.latencyMs ?? null, correct: m.lastTask?.correct ?? null }].slice(-120);
}

/** Pair a registered hotkey. lookup is injectable for tests. */
export async function pairMiner({ hotkey, coldkey, name } = {}, lookup = lookupWallet) {
  hotkey = String(hotkey || "").trim();
  if (!validHotkey(hotkey)) throw new StoreError("bad_hotkey", "Paste a valid public hotkey address (starts with 5). Never paste a phrase.", 400);
  if (coldkey && !validHotkey(coldkey)) throw new StoreError("bad_coldkey", "Coldkey must be a valid public address.", 400);
  // Chain verification: hotkey must already be registered on NetUID 824.
  // Coldkey is only used for the balance read; if absent, verify with
  // the hotkey as its own account key (registration lookup is by hotkey).
  const chain = await lookup(coldkey || hotkey, hotkey);
  if (!chain.registered) throw new StoreError("not_registered",
    "This hotkey is not registered on NetUID 824 yet. Claim test TAO and register first (Mine tab steps 2–3), then pair.", 409);
  const token = "tp_" + crypto.randomBytes(24).toString("hex");
  const linkCode = String(crypto.randomInt(100000, 1000000));
  const nowIso = new Date().toISOString();
  const { doc } = await mutateCore((d) => {
    d.miners = d.miners && typeof d.miners === "object" ? d.miners : {};
    const prev = d.miners[hotkey] || {};
    d.miners[hotkey] = { ...prev, hotkey, uid: chain.uid,
      name: String(name || prev.name || `UID ${chain.uid}`).slice(0, 40),
      tokenHash: sha(token), linkCodeHash: sha(linkCode),
      linkCodeExpiresAt: new Date(Date.now() + 30 * 60 * 1000).toISOString(),
      pairedAt: nowIso, alertChats: prev.alertChats || [],
      beats: prev.beats || 0, history: prev.history || [] };
    // Cap registry size (abuse guard); oldest unpaired-activity first.
    const keys = Object.keys(d.miners);
    if (keys.length > 200) for (const k of keys.slice(0, keys.length - 200)) delete d.miners[k];
  }, { verify: true });
  return { token, linkCode, miner: publicMiner(doc.miners[hotkey]),
    emissionTestTao: chain.emissionTestTao, currentBlock: chain.currentBlock };
}

function authMiner(doc, hotkey, token) {
  const m = doc.miners?.[String(hotkey || "")];
  if (!m || !token || m.tokenHash !== sha(token)) return null;
  return m;
}

/** Agent heartbeat (+ optional task answer). Returns challenge to solve. */
export async function minerHeartbeat({ hotkey, token, answer, challengeId, latencyMs } = {}) {
  const nowIso = new Date().toISOString();
  let out = null, alerts = [];
  const { doc } = await mutateCore((d) => {
    const m = authMiner(d, hotkey, token);
    if (!m) return false;
    const wasOffline = m.heartbeatAt && ageS(m.heartbeatAt) > MINER_STALE_S;
    m.heartbeatAt = nowIso; m.beats = (m.beats || 0) + 1;
    if (!m.firstSeenAt) m.firstSeenAt = nowIso;
    if (wasOffline && m.alertedOffline) {
      m.alertedOffline = false;
      alerts.push({ chats: m.alertChats || [], text: `✅ TaoPocket: your miner UID ${m.uid} is back online (heartbeat received).` });
    }
    // Score a submitted answer immediately.
    if (answer != null && m.challenge && m.challenge.id === String(challengeId)) {
      const correct = sha(answer) === m.challenge.expectedHash;
      const lat = Math.max(0, Math.min(600000, Number(latencyMs) || 0));
      m.lastTask = { id: m.challenge.id, correct, latencyMs: lat, at: nowIso };
      scoreMiner(m, correct ? (lat < 2000 ? 100 : lat < 10000 ? 92 : 80) : 20,
        correct ? `correct answer, latency ${lat}ms` : "wrong answer", nowIso);
      m.challenge = null;
    }
    // Issue next challenge when due.
    const scoreAge = ageS(m.validator?.at);
    if (!m.challenge && (scoreAge == null || scoreAge >= SCORE_ROUND_S)) m.challenge = newChallenge(nowIso);
    out = { miner: publicMiner(m),
      challenge: m.challenge ? { id: m.challenge.id, prompt: m.challenge.prompt, issuedAt: m.challenge.issuedAt } : null };
  });
  if (!out) throw new StoreError("bad_pairing_token", "Unknown hotkey or pairing token. Pair again in the Mine tab to get a fresh token.", 401);
  await sendAlerts(alerts);
  return out;
}

/** Validator sweep: timeouts + offline alerts. Called from tick/reads. */
export async function sweepMiners() {
  const nowIso = new Date().toISOString();
  const alerts = []; let changed = false;
  const { doc } = await mutateCore((d) => {
    for (const m of Object.values(d.miners || {})) {
      const hb = ageS(m.heartbeatAt);
      if (m.challenge && ageS(m.challenge.issuedAt) > CHALLENGE_TIMEOUT_S) {
        m.lastTask = { id: m.challenge.id, correct: false, latencyMs: null, at: nowIso };
        scoreMiner(m, hb != null && hb <= MINER_STALE_S ? 30 : 0,
          "no answer within 75s", nowIso);
        m.challenge = null; changed = true;
      }
      if (m.heartbeatAt && hb > MINER_STALE_S && !m.alertedOffline) {
        m.alertedOffline = true; changed = true;
        alerts.push({ chats: m.alertChats || [],
          text: `⚠️ TaoPocket: your miner UID ${m.uid} stopped sending heartbeats (last ${hb}s ago). Check your server/agent, then it will confirm recovery here.` });
      }
    }
    if (!changed) return false;
  });
  await sendAlerts(alerts);
  return { miners: Object.values(doc.miners || {}).map((m) => publicMiner(m)) };
}

async function sendAlerts(alerts) {
  const token = String(process.env.TELEGRAM_BOT_TOKEN || "").trim();
  if (!token) return;
  for (const a of alerts) for (const chatId of a.chats || []) {
    try {
      await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ chat_id: chatId, text: a.text, disable_web_page_preview: true }),
        signal: AbortSignal.timeout(5000) });
    } catch {}
  }
}

/** Telegram /link CODE -> bind chat to miner for alerts. */
export async function linkTelegramChat(code, chatId) {
  code = String(code || "").trim();
  if (!/^\d{6}$/.test(code) || !/^-?\d+$/.test(String(chatId))) return { ok: false, error: "Send /link followed by the 6-digit code from the Mine tab." };
  let linked = null;
  await mutateCore((d) => {
    for (const m of Object.values(d.miners || {})) {
      if (m.linkCodeHash === sha(code) && Date.parse(m.linkCodeExpiresAt || 0) > Date.now()) {
        m.alertChats = [...new Set([...(m.alertChats || []), String(chatId)])].slice(0, 20);
        m.linkCodeHash = null; linked = m; return;
      }
    }
    return false;
  });
  return linked ? { ok: true, uid: linked.uid }
    : { ok: false, error: "That code is wrong or expired (30 min). Pair again in the Mine tab for a fresh code." };
}

export async function minersForChat(chatId) {
  const { doc } = await readCore();
  return Object.values(doc.miners || {})
    .filter((m) => (m.alertChats || []).includes(String(chatId)))
    .map((m) => publicMiner(m));
}

export async function readMiner(hotkey) {
  const { doc } = await readCore();
  return publicMiner(doc.miners?.[String(hotkey || "")]);
}
export async function listMiners() {
  const { doc } = await readCore();
  return Object.values(doc.miners || {}).map((m) => publicMiner(m))
    .sort((a, b) => a.uid - b.uid);
}
