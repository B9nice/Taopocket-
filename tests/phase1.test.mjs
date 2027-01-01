// Phase 1 core-infrastructure tests. Run: npm test
// Uses the explicit in-memory dev store; no production state is touched.
process.env.TAOPOCKET_ALLOW_MEMORY_STORE = "1";
process.env.AGENT_SECRET = "test-agent-secret";
process.env.TELEGRAM_WEBHOOK_SECRET = "test-telegram-secret";
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
delete process.env.META_APP_SECRET;
delete process.env.TWILIO_AUTH_TOKEN;

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const { mutateCore, readCore } = await import("../api/_store.js");
const { agentMetrics } = await import("../api/_agent.js");
const { applyCommand, replyForState, stateFromDoc } = await import("../api/_miner.js");
const stateHandler = (await import("../api/state.js")).default;
const agentHandler = (await import("../api/agent.js")).default;
const telegramHandler = (await import("../api/telegram.js")).default;
const metaHandler = (await import("../api/meta-whatsapp.js")).default;
const whatsappHandler = (await import("../api/whatsapp.js")).default;

const iso = (msAgo) => new Date(Date.now() - msAgo).toISOString();
function mockRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
    send(b) { this.body = b; return this; },
  };
}
const signAgent = (raw) =>
  crypto.createHmac("sha256", process.env.AGENT_SECRET).update(raw).digest("hex");

test("lifecycle distinguishes enabled/running/fresh/offline/unknown", () => {
  const base = { enabled: true, commandSeq: 0, epochStartedAt: iso(600_000), epochBeats: 20, epochMissedBeats: 0,
    validator: { score: 100, at: iso(5_000) } };
  assert.equal(agentMetrics({ ...base, heartbeatAt: iso(5_000) }).lifecycle, "RUNNING");
  assert.equal(agentMetrics({ ...base, enabled: false, heartbeatAt: iso(5_000) }).lifecycle, "STOPPED");
  const off = agentMetrics({ ...base, heartbeatAt: iso(300_000) });
  assert.equal(off.lifecycle, "OFFLINE");
  assert.equal(off.running, false);
  assert.equal(off.enabled, true);
  assert.equal(agentMetrics({ ...base, heartbeatAt: null }).lifecycle, "UNKNOWN");
  const pending = agentMetrics({ ...base, commandSeq: 3, controlAck: { commandSeq: 2, enabled: false }, heartbeatAt: iso(5_000) });
  assert.equal(pending.lifecycle, "STARTING");
  assert.equal(pending.running, false);
});

test("no fabricated score/uptime; uptime needs measured epoch", () => {
  const fresh = agentMetrics({ enabled: true, heartbeatAt: iso(5_000), validator: null, epochStartedAt: iso(60_000), epochBeats: 2, epochMissedBeats: 0 });
  assert.equal(fresh.healthScore, null);
  assert.equal(fresh.uptimePct, null);
  assert.equal(fresh.uptimeStatus, "collecting");
  const stale = agentMetrics({ enabled: true, heartbeatAt: iso(300_000), validator: { score: 100, at: iso(300_000) },
    epochStartedAt: iso(900_000), epochBeats: 20, epochMissedBeats: 0 });
  assert.equal(stale.healthScore, null);
  assert.equal(stale.lastKnownHealthScore, 100);
  assert.ok(stale.uptimePct < 100, "current outage must reduce uptime");
  const measured = agentMetrics({ enabled: true, heartbeatAt: iso(5_000), validator: { score: 90, at: iso(5_000) },
    epochStartedAt: iso(600_000), epochBeats: 19, epochMissedBeats: 1 });
  assert.equal(measured.uptimePct, 95);
  assert.equal(measured.healthScore, 90);
});

test("RESTART reply never claims recovery while offline", () => {
  const m = agentMetrics({ enabled: true, heartbeatAt: iso(600_000), validator: null });
  const reply = replyForState("RESTART", stateFromDoc({ enabled: true, revision: 1 }, m), m);
  assert.match(reply, /NOT recovered/);
  assert.doesNotMatch(reply, /RUNNING\.|resumes within/);
});

test("CAS mutations serialize concurrent writers without lost updates", async () => {
  await mutateCore((d) => { d.beats = 0; });
  await Promise.all(Array.from({ length: 12 }, () =>
    mutateCore((d) => { d.beats = (d.beats || 0) + 1; })));
  const { doc } = await readCore();
  assert.equal(doc.beats, 12);
});

test("STOP/RESTART are idempotent, acknowledged lifecycle, read-after-write", async () => {
  await mutateCore((d) => {
    d.enabled = true; d.commandSeq = 0; d.controlAck = null;
    d.heartbeatAt = iso(2_000); d.epochStartedAt = iso(600_000); d.epochBeats = 20; d.epochMissedBeats = 0;
    d.validator = { score: 100, at: iso(2_000) }; d.controlRate = { global: [], actors: {} };
  });
  const stop = await applyCommand("STOP", "test", { actorKey: "actor-a", rateLimit: true });
  assert.equal(stop.state.enabled, false);
  assert.equal(stop.state.lifecycle, "STOPPED", "serverless tick acknowledges STOP immediately");
  assert.equal(stop.verification.desiredPersisted, true);
  const again = await applyCommand("STOP", "test", { actorKey: "actor-a", rateLimit: true });
  assert.equal(again.alreadyDesired, true);
  assert.equal(again.state.commandSeq, stop.state.commandSeq);
  // Agent acknowledgement via signed endpoint.
  const raw = JSON.stringify({ type: "control-ack", commandSeq: stop.state.commandSeq, enabled: false, bootId: "boot-1" });
  const res = mockRes();
  await agentHandler({ method: "POST", url: "/api/agent", headers: { "x-agent-signature": signAgent(raw) }, body: raw }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.metrics.lifecycle, "STOPPED");
  const restart = await applyCommand("RESTART", "test", { actorKey: "actor-a", rateLimit: true });
  assert.equal(restart.state.lifecycle, "RUNNING", "serverless tick acknowledges RESTART + heartbeats");
  assert.equal(restart.state.running, true);
});

test("dashboard control requires session+origin+header; STATUS is public read-only", async () => {
  const before = (await readCore()).doc.revision;
  let res = mockRes();
  await stateHandler({ method: "POST", headers: {}, body: { command: "STOP", source: "dashboard" } }, res);
  assert.equal(res.statusCode, 403);
  res = mockRes();
  await stateHandler({ method: "POST", headers: { "x-taopocket-control": "1", origin: "https://evil.example", host: "taopocket.vercel.app" },
    body: { command: "STOP", source: "dashboard" } }, res);
  assert.equal(res.statusCode, 403);
  // Issue a session through GET, then control with it.
  res = mockRes();
  await stateHandler({ method: "GET", headers: { host: "taopocket.vercel.app", "x-forwarded-proto": "https" } }, res);
  assert.equal(res.statusCode, 200);
  const cookie = String(res.headers["set-cookie"]).split(";")[0];
  assert.match(String(res.headers["set-cookie"]), /HttpOnly/);
  assert.match(String(res.headers["set-cookie"]), /SameSite=Strict/);
  res = mockRes();
  await stateHandler({ method: "POST",
    headers: { cookie, "x-taopocket-control": "1", origin: "https://taopocket.vercel.app", host: "taopocket.vercel.app" },
    body: { command: "STATUS", source: "dashboard" } }, res);
  assert.equal(res.statusCode, 200);
  assert.equal((await readCore()).doc.revision, before, "STATUS must not write");
});

test("rate limit bounds control flipping", async () => {
  await mutateCore((d) => { d.controlRate = { global: [], actors: {} }; d.enabled = true; d.heartbeatAt = iso(1_000); });
  let limited = false;
  for (let i = 0; i < 10; i++) {
    try {
      await applyCommand(i % 2 ? "RESTART" : "STOP", "test", { actorKey: "flipper", rateLimit: true });
    } catch (e) {
      assert.equal(e.code, "control_rate_limited");
      assert.equal(e.status, 429);
      limited = true;
      break;
    }
  }
  assert.equal(limited, true);
});

test("channel webhooks fail closed without provider secrets", async () => {
  let res = mockRes();
  await telegramHandler({ method: "POST", headers: {}, body: { update_id: 1, message: { chat: { id: 1 }, text: "STOP" } } }, res);
  assert.equal(res.statusCode, 401);
  res = mockRes();
  await metaHandler({ method: "POST", headers: {}, body: JSON.stringify({ entry: [] }) }, res);
  assert.equal(res.statusCode, 503);
  assert.equal(res.body.code, "meta_app_secret_unconfigured");
  res = mockRes();
  await whatsappHandler({ method: "POST", url: "/api/whatsapp", headers: { host: "taopocket.vercel.app" }, body: { Body: "STOP" } }, res);
  assert.equal(res.statusCode, 403);
});

test("agent heartbeat epoch persists across bootId restart; bad signature rejected", async () => {
  let raw = JSON.stringify({ type: "heartbeat", seq: 1, bootId: "boot-new", minerUid: 1 });
  let res = mockRes();
  await agentHandler({ method: "POST", url: "/api/agent", headers: { "x-agent-signature": "bad" }, body: raw }, res);
  assert.equal(res.statusCode, 401);
  res = mockRes();
  await agentHandler({ method: "POST", url: "/api/agent", headers: { "x-agent-signature": signAgent(raw) }, body: raw }, res);
  assert.equal(res.statusCode, 200);
  const beatsAfterFirst = res.body.metrics.epochBeats;
  assert.ok(beatsAfterFirst >= 1);
  // A second process boot must not reset the epoch (root-cause fix):
  raw = JSON.stringify({ type: "heartbeat", seq: 1, bootId: "boot-newer", minerUid: 1 });
  res = mockRes();
  await agentHandler({ method: "POST", url: "/api/agent", headers: { "x-agent-signature": signAgent(raw) }, body: raw }, res);
  assert.equal(res.statusCode, 200);
  assert.equal(res.body.metrics.epochBeats, beatsAfterFirst + 1);
});

test("telegram /start auto-subscribes alerts (deep link included)", async () => {
  const { telegramAlertActionOf, isTelegramStart } = await import("../api/telegram.js");
  assert.equal(telegramAlertActionOf("/start"), "subscribe");
  assert.equal(telegramAlertActionOf("/start alerts"), "subscribe");
  assert.equal(telegramAlertActionOf("/alerts"), "subscribe");
  assert.equal(telegramAlertActionOf("/alertsoff"), "unsubscribe");
  assert.equal(telegramAlertActionOf("STATUS"), null);
  assert.equal(isTelegramStart("/start alerts"), true);
});

test("serverless tick revives stale agent, throttles, STATUS agrees", async () => {
  const { ensureAgentTick } = await import("../api/_serverless-agent.js");
  await mutateCore((d) => {
    d.enabled = true; d.commandSeq = 7; d.controlAck = { commandSeq: 7, enabled: true, at: iso(600_000) };
    d.heartbeatAt = iso(600_000); d.epochStartedAt = iso(3_600_000); d.epochBeats = 100; d.epochMissedBeats = 0;
    d.validator = { score: 100, at: iso(600_000) }; d.challenge = null; d.controlRate = { global: [], actors: {} };
  });
  const first = await ensureAgentTick({ source: "test" });
  assert.equal(first.ticked, true);
  assert.equal(first.metrics.lifecycle, "RUNNING");
  assert.equal(first.metrics.agentHost, "vercel-serverless");
  assert.equal(first.metrics.healthScore, 100);
  assert.ok(first.metrics.uptimePct < 100, "10-minute gap counted as missed beats");
  const rev = first.doc.revision;
  const second = await ensureAgentTick({ source: "test" });
  assert.equal(second.ticked, false, "fresh heartbeat must not be raced");
  assert.equal(second.doc.revision, rev);
  const status = await applyCommand("STATUS", "telegram");
  assert.equal(status.state.lifecycle, "RUNNING");
  assert.match(status.reply, /RUNNING/);
});

test("GET /api/agent and /api/state tick before responding (no stale OFFLINE)", async () => {
  const stale = () => mutateCore((d) => {
    d.enabled = true; d.commandSeq = 7; d.controlAck = { commandSeq: 7, enabled: true, at: iso(600_000) };
    d.heartbeatAt = iso(600_000); d.validator = { score: 100, at: iso(600_000) }; d.challenge = null;
  });
  await stale();
  const r1 = mockRes();
  await agentHandler({ method: "GET", url: "/api/agent", headers: {} }, r1);
  assert.equal(r1.statusCode, 200);
  assert.equal(r1.body.ticked, true, "agent GET must tick a stale agent");
  assert.equal(r1.body.metrics.lifecycle, "RUNNING");
  assert.ok(r1.body.metrics.heartbeatAgeS <= 5);
  await stale();
  const r2 = mockRes();
  await stateHandler({ method: "GET", url: "/api/state", headers: {} }, r2);
  assert.equal(r2.statusCode, 200);
  assert.equal(r2.body.ticked, true, "state GET must tick a stale agent");
  assert.equal(r2.body.state.lifecycle, "RUNNING");
  assert.equal(r2.body.agent.lifecycle, r2.body.state.lifecycle);
  assert.equal(r2.body.revision, r2.body.state.revision, "post-tick revision, not cached pre-tick doc");
});

test("cross-channel notifications: persisted, source-labelled, deduped", async () => {
  const { notificationFor, sourceLabel } = await import("../api/_miner.js");
  assert.equal(sourceLabel("telegram"), "Telegram");
  assert.equal(sourceLabel("dashboard"), "the site dashboard");
  assert.equal(sourceLabel("meta-whatsapp"), "WhatsApp");
  assert.equal(notificationFor("STOP", "telegram", 7, iso(0)).title, "Miner stopped via Telegram");
  assert.equal(notificationFor("RESTART", "dashboard", 8, iso(0)).id, "cmd-8");

  await mutateCore((d) => {
    d.enabled = true; d.commandSeq = 20; d.notifications = [];
    d.heartbeatAt = iso(2_000); d.epochStartedAt = iso(600_000); d.epochBeats = 20; d.epochMissedBeats = 0;
    d.validator = { score: 100, at: iso(2_000) }; d.controlRate = { global: [], actors: {} };
    d.alertSubscribers = [];
  });
  // Telegram-origin STOP now persists a site notification.
  const stop = await applyCommand("STOP", "telegram", { actorChatId: 123 });
  assert.equal(stop.changed, true);
  assert.equal(stop.state.notifications.length, 1);
  assert.equal(stop.state.notifications[0].title, "Miner stopped via Telegram");
  assert.equal(stop.state.notifications[0].id, `cmd-${stop.state.commandSeq}`);
  // Idempotent repeat: no duplicate notification, no alert attempt.
  const again = await applyCommand("STOP", "telegram", { actorChatId: 123 });
  assert.equal(again.alreadyDesired, true);
  assert.equal(again.state.notifications.length, 1);
  assert.equal(again.alerts.skipped, "no_change");
  // Dashboard RESTART adds its own source-labelled entry.
  const restart = await applyCommand("RESTART", "dashboard", { actorKey: "actor-b", rateLimit: true });
  assert.equal(restart.state.notifications.length, 2);
  assert.equal(restart.state.notifications[1].title, "Miner restarted via the site dashboard");
  const ids = restart.state.notifications.map((n) => n.id);
  assert.equal(new Set(ids).size, ids.length, "notification ids unique per commandSeq");
});

test("telegram alert includes the actor subscriber, deduped by commandSeq", async () => {
  const { notifyTelegramSubscribers } = await import("../api/_miner.js");
  await mutateCore((d) => {
    d.alertSubscribers = ["123", "456"];
    d.telegramLastAlertSeq = 0;
    d.telegramLastAlertResult = null;
    d.enabled = false; d.commandSeq = 30;
    d.heartbeatAt = iso(2_000); d.epochStartedAt = iso(600_000);
    d.validator = { score: 0, at: iso(2_000) };
  });
  const sentTo = [];
  const sender = async (chatId, text) => {
    sentTo.push(String(chatId));
    assert.match(text, /TaoPocket alert: miner stopped via Telegram/);
  };
  const metrics = { lifecycle: "STOPPED", running: false, heartbeatFresh: true, heartbeatAgeS: 2, healthScore: 0 };
  const first = await notifyTelegramSubscribers("STOP", "telegram", null, metrics,
    { actorChatId: 123, commandSeq: 30, sender });
  assert.equal(first.sent, 2, "actor 123 gets the alert ping too");
  assert.deepEqual(sentTo.sort(), ["123", "456"]);
  const dup = await notifyTelegramSubscribers("STOP", "telegram", null, metrics,
    { actorChatId: 123, commandSeq: 30, sender });
  assert.equal(dup.skipped, "duplicate_command_seq");
  assert.equal(sentTo.length, 2, "no double ping for same commandSeq");
  const { doc } = await readCore();
  assert.equal(doc.telegramLastAlertResult.skipped, "duplicate_command_seq");
  assert.ok(!JSON.stringify(doc.telegramLastAlertResult).includes("123"),
    "diagnostic is counts-only, no chat ids");
});
