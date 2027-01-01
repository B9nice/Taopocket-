// Web Push pop-up tests. In-memory dev store only; sender is mocked,
// no real push service or production state is touched.
process.env.TAOPOCKET_ALLOW_MEMORY_STORE = "1";
process.env.AGENT_SECRET = "test-agent-secret-push";
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;
delete process.env.VAPID_PUBLIC_KEY;
delete process.env.VAPID_PRIVATE_KEY;

import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

const { readCore, mutateCore } = await import("../api/_store.js");
const {
  validateSubscription, upsertSubscription, removeSubscription,
  pushPayloadFor, sendPushNotifications, setPushSubscription,
  notifyPushSubscribers,
} = await import("../api/_push.js");
const { notificationFor, stateFromDoc } = await import("../api/_miner.js");
const pushHandler = (await import("../api/_push.js")).handlePushRequest;

const b64u = (n) => crypto.randomBytes(n).toString("base64url");
const goodSub = (host = "push.example.com") => ({
  endpoint: `https://${host}/wpush/v2/abc123`,
  keys: { p256dh: b64u(65), auth: b64u(16) },
});
function mockRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

test("subscription validation rejects junk, accepts browser shape", () => {
  assert.equal(validateSubscription(goodSub()).ok, true);
  assert.equal(validateSubscription(null).ok, false);
  assert.equal(validateSubscription({ endpoint: "http://x.example/a", keys: goodSub().keys }).ok, false);
  assert.equal(validateSubscription({ endpoint: "not a url", keys: goodSub().keys }).ok, false);
  assert.equal(validateSubscription({ endpoint: "https://x.example/a", keys: { p256dh: b64u(10), auth: b64u(16) } }).ok, false);
  assert.equal(validateSubscription({ endpoint: "https://x.example/a", keys: { p256dh: b64u(65), auth: b64u(4) } }).ok, false);
  assert.equal(validateSubscription({ endpoint: "https://x.example/a", keys: { p256dh: "!!!", auth: b64u(16) } }).ok, false);
});

test("upsert dedupes by endpoint and caps; remove works", () => {
  const a = goodSub("a.example.com");
  const b = goodSub("b.example.com");
  let list = upsertSubscription([], a);
  list = upsertSubscription(list, b);
  list = upsertSubscription(list, a); // same endpoint again
  assert.equal(list.length, 2);
  list = removeSubscription(list, a.endpoint);
  assert.deepEqual(list.map((s) => s.endpoint), [b.endpoint]);
  let capped = [];
  for (let i = 0; i < 5; i++) capped = upsertSubscription(capped, goodSub(`h${i}.example.com`), 3);
  assert.equal(capped.length, 3);
});

test("payload carries title/body/icon/tag for the service worker", () => {
  const note = notificationFor("STOP", "telegram", 42, "2027-01-01T05:48:00.000Z");
  const payload = JSON.parse(pushPayloadFor(note));
  assert.match(payload.title, /Miner stopped via Telegram/);
  assert.match(payload.body, /NetUID 824/);
  assert.equal(payload.icon, "/assets/taopocket-logo.jpg");
  assert.equal(payload.tag, "cmd-42");
  assert.equal(payload.url, "/");
});

test("send counts and prunes only 404/410 endpoints", async () => {
  const subs = [goodSub("ok.example.com"), goodSub("gone.example.com"), goodSub("err.example.com")];
  const sender = async (sub) => {
    if (sub.endpoint.includes("gone")) { const e = new Error("gone"); e.statusCode = 410; throw e; }
    if (sub.endpoint.includes("err")) { const e = new Error("boom"); e.statusCode = 500; throw e; }
  };
  const out = await sendPushNotifications(subs, "{}", sender);
  assert.deepEqual(
    { attempted: out.attempted, sent: out.sent, failed: out.failed },
    { attempted: 3, sent: 1, failed: 2 });
  assert.deepEqual(out.prunedEndpoints, [subs[1].endpoint]);
});

test("subscribe stores server-side, dedupes, never leaks via state", async () => {
  await mutateCore((d) => { d.pushSubscriptions = []; d.pushRate = { global: [], actors: {} }; });
  const sub = goodSub("phone.example.com");
  const first = await setPushSubscription("subscribe", sub, "actor-1");
  assert.equal(first.subscribers, 1);
  const again = await setPushSubscription("subscribe", sub, "actor-1");
  assert.equal(again.subscribers, 1, "same endpoint deduped");
  const { doc } = await readCore();
  assert.equal(doc.pushSubscriptions.length, 1);
  const publicState = JSON.stringify(stateFromDoc(doc));
  assert.ok(!publicState.includes(sub.endpoint), "endpoint must not leak in public state");
  assert.ok(!publicState.includes(sub.keys.p256dh), "keys must not leak in public state");
  const off = await setPushSubscription("unsubscribe", { endpoint: sub.endpoint }, "actor-1");
  assert.equal(off.subscribers, 0);
  await assert.rejects(() => setPushSubscription("subscribe", { endpoint: "junk" }, "actor-1"),
    (e) => e.status === 400);
});

test("notify sends once per commandSeq, prunes dead, skips duplicates", async () => {
  const live = goodSub("live.example.com");
  const dead = goodSub("dead.example.com");
  await mutateCore((d) => {
    d.pushSubscriptions = [live, dead];
    d.pushLastSentSeq = 0;
  });
  let calls = 0;
  const sender = async (sub) => {
    calls += 1;
    if (sub.endpoint === dead.endpoint) { const e = new Error("gone"); e.statusCode = 404; throw e; }
  };
  const note = notificationFor("RESTART", "telegram", 7, new Date().toISOString());
  const first = await notifyPushSubscribers(note, { sender });
  assert.equal(first.attempted, 2);
  assert.equal(first.sent, 1);
  assert.equal(first.pruned, 1);
  const { doc } = await readCore();
  assert.deepEqual(doc.pushSubscriptions.map((s) => s.endpoint), [live.endpoint]);
  const dup = await notifyPushSubscribers(note, { sender });
  assert.equal(dup.skipped, "duplicate_command_seq");
  assert.equal(calls, 2, "no second send for same commandSeq");
  const older = await notifyPushSubscribers(
    notificationFor("STOP", "dashboard", 6, new Date().toISOString()), { sender });
  assert.equal(older.skipped, "duplicate_command_seq");
});

test("push endpoint: GET reports unconfigured honestly, POST needs session", async () => {
  const res1 = mockRes();
  await pushHandler({ method: "GET", headers: { host: "taopocket.vercel.app" } }, res1);
  assert.equal(res1.statusCode, 200);
  assert.equal(res1.body.configured, false);
  assert.equal(res1.body.publicKey, null);
  const res2 = mockRes();
  await pushHandler({
    method: "POST",
    headers: { host: "taopocket.vercel.app", origin: "https://taopocket.vercel.app" },
    body: { action: "subscribe", subscription: goodSub() },
  }, res2);
  assert.equal(res2.statusCode, 403, "custom header + session required");
});
