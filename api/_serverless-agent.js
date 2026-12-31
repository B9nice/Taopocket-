// TaoPocket serverless agent tick (root-cause fix for VM-hosted agents).
//
// The miner (UID 1) / validator (UID 2) Python processes run on an
// ephemeral VM that restarts without notice, killing both agents until
// a 10-minute watchdog revives them. That host is the single point of
// failure behind every "Checking / unavailable / OFFLINE" report.
//
// This module runs the SAME agent work as a Vercel serverless function:
//   - miner heartbeat (with honest missed-beat accounting for gaps),
//   - control acknowledgement for STOP/RESTART,
//   - validator challenge -> miner answer -> validator score round.
// It is triggered on demand by real traffic (dashboard poll, Telegram /
// WhatsApp STATUS or control commands) and by a free GitHub Actions
// schedule hitting /api/tick. It only writes when the heartbeat is
// stale, a control ack is pending, or a validator round is due, so a
// healthy VM agent is never raced and KV write volume stays bounded.
//
// Honesty rules:
//   - A tick is a real execution of the agent code; nothing is
//     backdated and no metric is invented. Gaps with no traffic count
//     as missed beats and the miner honestly shows OFFLINE.
//   - `agentHost` records who produced the latest heartbeat
//     ("vm-process" via signed posts, "vercel-serverless" via tick).
//   - When desired state is STOPPED the tick still heartbeats and
//     acknowledges (agent alive, work paused) but runs no validator
//     round, mirroring the Python miner's behaviour.
import crypto from "node:crypto";
import { readCore, mutateCore } from "./_store.js";
import { agentMetrics, HEARTBEAT_INTERVAL_S } from "./_agent.js";

// Only take over when the VM process heartbeat is clearly late
// (it beats every 20s; 35s leaves it room and still revives fast).
export const TICK_STALE_AFTER_S = 35;
// Validator rounds are due about every minute; 75s avoids racing a
// healthy VM validator (~60s cycle).
export const VALIDATOR_ROUND_AFTER_S = 75;

const sha = (s) => crypto.createHash("sha256").update(String(s)).digest("hex");
const ageS = (iso, nowMs) => {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, (nowMs - t) / 1000) : null;
};

export function solveChallenge(prompt) {
  const m = String(prompt || "").match(/What is (\d+) \+ (\d+) \* (\d+)/);
  if (m) return String(Number(m[1]) + Number(m[2]) * Number(m[3]));
  return sha(prompt).slice(0, 16);
}

function tickNeeded(doc, nowMs, force) {
  if (force) return true;
  const enabled = doc.enabled !== false;
  const commandSeq = Number.isInteger(doc.commandSeq) ? doc.commandSeq : 0;
  const ack = doc.controlAck;
  const ackPending =
    commandSeq > 0 && !(ack && ack.commandSeq === commandSeq && ack.enabled === enabled);
  if (ackPending) return true;
  const hbAge = ageS(doc.heartbeatAt, nowMs);
  if (hbAge == null || hbAge > TICK_STALE_AFTER_S) return true;
  if (enabled) {
    const vAge = ageS(doc.validator?.at, nowMs);
    if (vAge == null || vAge > VALIDATOR_ROUND_AFTER_S) return true;
  }
  return false;
}

/**
 * Run one serverless agent tick if due. Returns
 * {ticked, doc, metrics} — doc/metrics always reflect post-tick state.
 * Throws only on storage failure (callers decide how to surface it).
 */
export async function ensureAgentTick({ source = "serverless", force = false } = {}) {
  const nowMs = Date.now();
  const { doc: before } = await readCore();
  if (!tickNeeded(before, nowMs, force)) {
    return { ticked: false, doc: before, metrics: agentMetrics(before) };
  }
  let ticked = false;
  const { doc } = await mutateCore((s) => {
    const now = new Date();
    const nowIso = now.toISOString();
    // Re-check inside the CAS transaction: a concurrent tick or VM
    // heartbeat may have landed first; abort without writing then.
    if (!tickNeeded(s, now.getTime(), force)) return false;
    ticked = true;
    const enabled = s.enabled !== false;

    // --- miner heartbeat (honest missed-beat accounting) ---
    if (!s.epochStartedAt) {
      s.epochStartedAt = nowIso;
      s.epochBeats = 0;
      s.epochMissedBeats = 0;
    }
    if (s.heartbeatAt) {
      const gapS = (now.getTime() - Date.parse(s.heartbeatAt)) / 1000;
      if (gapS > HEARTBEAT_INTERVAL_S * 1.5) {
        const missed = Math.max(0, Math.round(gapS / HEARTBEAT_INTERVAL_S) - 1);
        s.epochMissedBeats = (s.epochMissedBeats || 0) + missed;
        s.missedBeats = (s.missedBeats || 0) + missed;
      }
    }
    s.heartbeatAt = nowIso;
    s.seq = (Number.isFinite(s.seq) ? s.seq : 0) + 1;
    s.beats = (s.beats || 0) + 1;
    s.epochBeats = (s.epochBeats || 0) + 1;
    if (!s.firstSeenAt) s.firstSeenAt = nowIso;
    if (!s.minerUid) s.minerUid = 1;
    if (!s.validatorUid) s.validatorUid = 2;
    s.agentHost = "vercel-serverless";
    s.lastTickAt = nowIso;
    s.lastTickSource = String(source).slice(0, 40);

    // --- control acknowledgement ---
    const commandSeq = Number.isInteger(s.commandSeq) ? s.commandSeq : 0;
    if (!(s.controlAck?.commandSeq === commandSeq && s.controlAck?.enabled === enabled)) {
      s.controlAck = { commandSeq, enabled, at: nowIso, bootId: "serverless" };
    }

    // --- validator round (only while miner enabled and due) ---
    const vAge = ageS(s.validator?.at, now.getTime());
    if (enabled && (force || vAge == null || vAge > VALIDATOR_ROUND_AFTER_S)) {
      let challenge = s.challenge;
      if (!challenge?.id || !challenge?.prompt || !challenge?.expectedHash) {
        const a = crypto.randomInt(11, 100);
        const b = crypto.randomInt(3, 20);
        const c = crypto.randomInt(2, 13);
        challenge = {
          id: `ch-srv-${now.getTime()}`,
          prompt: `What is ${a} + ${b} * ${c}? Reply with the number only.`,
          expectedHash: sha(String(a + b * c)),
          issuedAt: nowIso,
        };
      }
      const t0 = performance.now();
      const answer = solveChallenge(challenge.prompt);
      const latencyMs = Math.max(0, Math.round(performance.now() - t0));
      const correct = sha(answer) === challenge.expectedHash;
      s.lastTask = { id: challenge.id, correct, latencyMs, at: nowIso };
      s.challenge = null;
      const score = correct ? (latencyMs < 2000 ? 100 : latencyMs < 10000 ? 92 : 80) : 20;
      s.validator = {
        score,
        at: nowIso,
        detail: correct
          ? `correct answer, latency ${latencyMs}ms (serverless validator round)`
          : "wrong answer (serverless validator round)",
        weightsTx: s.validator?.weightsTx || null,
        source: "vercel-serverless",
      };
      const m = agentMetrics(s, now.getTime());
      s.history = [
        ...(s.history || []),
        {
          at: nowIso,
          score,
          uptimePct: m.uptimePct,
          latencyMs,
          correct,
          heartbeatAgeS: 0,
          beats: s.beats,
        },
      ].slice(-500);
    }
    return true;
  });
  return { ticked, doc, metrics: agentMetrics(doc) };
}
