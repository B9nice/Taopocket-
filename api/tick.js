// Public, throttled serverless agent tick.
// GET /api/tick -> runs one miner/validator tick ONLY if due
// (heartbeat stale >35s, control ack pending, or validator round
// due). Safe to call from a free external scheduler (GitHub Actions
// cron in .github/workflows/agent-tick.yml): repeated calls inside
// the throttle window are read-only no-ops, and no command/control
// state can be changed through this endpoint.
import { ensureAgentTick } from "./_serverless-agent.js";
import { sweepMiners } from "./_miners.js";

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");
  if (req.method !== "GET" && req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }
  try {
    const { ticked, metrics } = await ensureAgentTick({ source: "external-scheduler" });
    const sweep = await sweepMiners().catch(() => ({ miners: [] }));
    const { history, ...lite } = metrics;
    return res.status(200).json({ ok: true, route: "tick", ticked, agent: lite, pairedMiners: sweep.miners.length });
  } catch (e) {
    console.error("tick endpoint failed:", e?.code || "", e?.message || e);
    return res.status(Number(e?.status) || 503).json({
      ok: false,
      code: e?.code || "tick_unavailable",
      error: e?.message || "Agent tick is unavailable right now.",
    });
  }
}
