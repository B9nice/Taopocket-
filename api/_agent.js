// TaoPocket real testnet miner/validator agent metrics (Phase 1).
//
// Lifecycle is explicit and never inferred from one flag:
//   enabled        operator desired state (STOP/RESTART)
//   heartbeatFresh agent process heartbeat within STALE_AFTER_S
//   running        enabled AND heartbeatFresh AND (for commands issued
//                  after Phase 1) acknowledged by the agent process
//   lifecycle      RUNNING | STARTING | STOPPING | STOPPED | OFFLINE | UNKNOWN
// Scores/uptime are measured values or null — never defaults.
import crypto from "node:crypto";
import { readCore, mutateCore, storeBackend } from "./_store.js";

export const HEARTBEAT_INTERVAL_S = 20;
export const STALE_AFTER_S = 90;
export const VALIDATOR_FRESH_S = 240;
// Uptime is only reported after enough heartbeat intervals in the
// current agent epoch; before that it is honestly "collecting".
export const UPTIME_MIN_INTERVALS = 10;

export async function readAgent({ maxAgeMs = 0 } = {}) {
  const { doc } = await readCore({ maxAgeMs });
  return doc;
}

export async function writeAgent(mutator, opts) {
  const { doc } = await mutateCore(mutator, opts);
  return doc;
}

export function verifyAgentSignature(rawBody, signature) {
  const secret = String(process.env.AGENT_SECRET || "").trim();
  if (!secret || !signature) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest("hex");
  const a = Buffer.from(expected);
  const b = Buffer.from(String(signature).trim().toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function ageS(iso, now) {
  if (!iso) return null;
  const t = Date.parse(iso);
  return Number.isFinite(t) ? Math.max(0, Math.round((now - t) / 1000)) : null;
}

export function agentMetrics(a, now = Date.now()) {
  const enabled = a.enabled !== false;
  const heartbeatAgeS = ageS(a.heartbeatAt, now);
  const heartbeatFresh = heartbeatAgeS != null && heartbeatAgeS <= STALE_AFTER_S;
  const commandSeq = Number.isInteger(a.commandSeq) ? a.commandSeq : 0;
  const ack = a.controlAck && typeof a.controlAck === "object" ? a.controlAck : null;
  // commandSeq 0 predates acknowledgements (legacy agent); do not
  // fabricate an ack, but also do not declare a fresh legacy agent
  // stopped. Every STOP/RESTART from now on requires a real ack.
  const acknowledged =
    commandSeq === 0 ? null : Boolean(ack && ack.commandSeq === commandSeq && ack.enabled === enabled);
  const controlPending = commandSeq > 0 && !acknowledged;
  const running = Boolean(enabled && heartbeatFresh && !controlPending);

  let lifecycle;
  if (!a.heartbeatAt) lifecycle = "UNKNOWN";
  else if (!heartbeatFresh) lifecycle = "OFFLINE";
  else if (controlPending) lifecycle = enabled ? "STARTING" : "STOPPING";
  else lifecycle = enabled ? "RUNNING" : "STOPPED";

  // Heartbeat uptime for the current agent epoch only. A process
  // restart starts a new epoch; missing/reset history therefore yields
  // "collecting"/null instead of a misleading 100%.
  const epochBeats = Number.isFinite(a.epochBeats) ? a.epochBeats : 0;
  const epochMissed = Number.isFinite(a.epochMissedBeats) ? a.epochMissedBeats : 0;
  const provisionalMissed =
    heartbeatAgeS != null && heartbeatAgeS > STALE_AFTER_S
      ? Math.max(0, Math.floor((heartbeatAgeS - 1) / HEARTBEAT_INTERVAL_S))
      : 0;
  const missed = epochMissed + provisionalMissed;
  const intervals = Math.max(0, epochBeats - 1) + missed;
  let uptimePct = null;
  let uptimeStatus = "unavailable";
  if (a.epochStartedAt && intervals >= UPTIME_MIN_INTERVALS && epochBeats > 0) {
    uptimePct = Math.round((epochBeats / (epochBeats + missed)) * 1000) / 10;
    uptimeStatus = heartbeatFresh ? "measured" : "measured-including-current-outage";
  } else if (a.epochStartedAt) {
    uptimeStatus = "collecting";
  }

  const validatorScore =
    a.validator && typeof a.validator.score === "number" && Number.isFinite(a.validator.score)
      ? a.validator.score
      : null;
  const validatorAgeS = ageS(a.validator?.at, now);
  const validatorFresh = validatorScore != null && validatorAgeS != null && validatorAgeS <= VALIDATOR_FRESH_S;
  // Health is a live reading only when both heartbeat and validator
  // score are fresh. Otherwise expose it strictly as last-known.
  const healthScore = heartbeatFresh && validatorFresh ? Math.round(validatorScore) : null;

  let rewardsRisk = "Unknown";
  if (lifecycle === "OFFLINE" || lifecycle === "STOPPED" || lifecycle === "STOPPING") rewardsRisk = "HIGH";
  else if (running && healthScore != null) rewardsRisk = healthScore >= 80 ? "Low" : healthScore >= 50 ? "Medium" : "HIGH";
  else if (running) rewardsRisk = "Unknown";

  const epochStartMs = a.epochStartedAt ? Date.parse(a.epochStartedAt) : null;
  const history = (Array.isArray(a.history) ? a.history : []).slice(-240).map((h) => ({
    ...h,
    // Pre-epoch uptime figures came from reset-prone counters; do not
    // present them as measured. Score/latency points are retained.
    uptimePct:
      epochStartMs && h?.at && Date.parse(h.at) >= epochStartMs && typeof h.uptimePct === "number"
        ? h.uptimePct
        : null,
  }));

  return {
    mode: running ? "LIVE" : lifecycle === "STOPPED" || lifecycle === "STOPPING" ? "STOPPED" : "OFFLINE",
    lifecycle,
    status: lifecycle,
    desiredState: enabled ? "RUNNING" : "STOPPED",
    enabled,
    running,
    fresh: heartbeatFresh,
    heartbeatFresh,
    offline: lifecycle === "OFFLINE" || lifecycle === "UNKNOWN",
    controlPending,
    controlAcknowledged: acknowledged,
    commandSeq,
    controlAckAt: ack?.at || null,
    lastCommand: a.lastCommand || null,
    lastSource: a.lastSource || null,
    lastCommandAt: a.lastCommandAt || null,
    heartbeatAt: a.heartbeatAt || null,
    heartbeatAgeS,
    seq: a.seq ?? null,
    beats: a.beats ?? null,
    epochStartedAt: a.epochStartedAt || null,
    epochBeats,
    epochMissedBeats: missed,
    firstSeenAt: a.firstSeenAt || null,
    uptimePct,
    uptimeStatus,
    uptimeSampleIntervals: intervals,
    uptimeMinIntervals: UPTIME_MIN_INTERVALS,
    healthScore,
    lastKnownHealthScore: validatorScore,
    validatorScore,
    validatorAt: a.validator?.at || null,
    validatorAgeS,
    validatorFresh,
    weightsTx: a.validator?.weightsTx || null,
    lastTask: a.lastTask || null,
    minerHotkey: a.minerHotkey || null,
    minerUid: a.minerUid ?? null,
    validatorHotkey: a.validatorHotkey || null,
    validatorUid: a.validatorUid ?? null,
    rewardsRisk,
    agentHost: a.agentHost || (a.heartbeatAt ? "vm-process" : null),
    lastTickAt: a.lastTickAt || null,
    lastTickSource: a.lastTickSource || null,
    validatorSource: a.validator?.source || (a.validator ? "vm-process" : null),
    revision: Number.isInteger(a.revision) ? a.revision : 0,
    backend: storeBackend(),
    history,
  };
}
