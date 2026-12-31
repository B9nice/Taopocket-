// TaoPocket shared live testnet-miner state endpoint.
//
//   GET  /api/state                      -> current shared state
//   POST /api/state {command, source}    -> apply STATUS/RESTART/STOP/HELP
//                                           and return {state, reply}
//
// Telegram, Meta WhatsApp, Twilio poll/TwiML, and the dashboard all go
// through this endpoint, so STOP/RESTART on any surface is reflected on
// every other surface. Live testnet miner UID 1 — no keys, real TAO, or mainnet.
// Storage: KV REST if configured, otherwise warm-instance memory (see
// api/_miner.js for the honest limits).

import { COMMANDS, alertSubscriberCount, applyCommand, notifyTelegramSubscribers, readState, replyForState, setAlertSubscription, stateBackend } from "./_miner.js";

async function readJsonBody(req) {
  if (req.body && typeof req.body === "object" && !Buffer.isBuffer(req.body)) return req.body;
  let raw = "";
  if (Buffer.isBuffer(req.body)) raw = req.body.toString("utf8");
  else if (typeof req.body === "string") raw = req.body;
  else {
    const chunks = [];
    for await (const chunk of req) chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    raw = Buffer.concat(chunks).toString("utf8");
  }
  return raw ? JSON.parse(raw) : {};
}

export default async function handler(req, res) {
  res.setHeader("Cache-Control", "no-store");

  if (req.method === "GET") {
    const state = await readState();
    const { readAgent, agentMetrics } = await import("./_agent.js");
    let metrics = agentMetrics(await readAgent());
    if (!metrics.heartbeatAt) {
      // Blob read can fail in a cold instance while /api/agent is warm;
      // fall back to the agent endpoint so the dashboard stays truthful.
      try {
        const r = await fetch("https://taopocket.vercel.app/api/agent?lite=1", { cache: "no-store" });
        if (r.ok) { const d = await r.json(); if (d.metrics?.heartbeatAt) metrics = d.metrics; }
      } catch {}
    }
    // Shared state must never contradict the live agent heartbeat.
    const synced = { ...state, status: metrics.running ? "RUNNING" : "STOPPED",
      score: metrics.healthScore ?? state.score,
      uptime: metrics.uptimePct != null ? metrics.uptimePct + "%" : state.uptime };
    return res.status(200).json({
      ok: true,
      route: "state",
      demo: false,
      agent: metrics,
      backend: stateBackend(),
      alertSubscribers: await alertSubscriberCount(),
      state: synced,
    });
  }

  if (req.method !== "POST") {
    res.setHeader("Allow", "GET, POST");
    return res.status(405).json({ ok: false, error: "Method not allowed." });
  }

  let body;
  try {
    body = await readJsonBody(req);
  } catch {
    return res.status(400).json({ ok: false, error: "Invalid JSON body." });
  }

  // Telegram /alerts opt-in, routed here so subscribers live in the same
  // instance that applies dashboard commands and fires the alerts.
  if (body.alertAction === "subscribe" || body.alertAction === "unsubscribe") {
    const sub = await setAlertSubscription(body.chatId, body.alertAction === "subscribe");
    return res.status(sub.ok ? 200 : 400).json({ route: "state", demo: false, ...sub });
  }

  const command = String(body.command || "").trim().toUpperCase();
  const source = String(body.source || "api").slice(0, 40);
  if (!COMMANDS.includes(command)) {
    return res.status(400).json({
      ok: false,
      error: "Unknown command. Use STATUS, RESTART, STOP or HELP.",
      state: await readState(),
    });
  }

  const state = await applyCommand(command, source);
  // Dashboard/WhatsApp STOP or RESTART pings /alerts Telegram subscribers.
  // Telegram-origin commands skip this (sender already got a reply).
  const alerts = await notifyTelegramSubscribers(command, source, state);
  const { readAgent, agentMetrics } = await import("./_agent.js");
  const metrics = agentMetrics(await readAgent());
  return res.status(200).json({
    agent: metrics,
    ok: true,
    route: "state",
    demo: false,
    backend: stateBackend(),
    command,
    source,
    alerts,
    state,
    reply: replyForState(command, state),
  });
}
