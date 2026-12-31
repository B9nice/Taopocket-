// Multi-miner registry tests. In-memory store only; chain lookup injected.
process.env.TAOPOCKET_ALLOW_MEMORY_STORE = "1";
delete process.env.BLOB_READ_WRITE_TOKEN;
delete process.env.KV_REST_API_URL;
delete process.env.KV_REST_API_TOKEN;

import test from "node:test";
import assert from "node:assert/strict";

const { pairMiner, minerHeartbeat, linkTelegramChat, minersForChat, readMiner, sweepMiners } =
  await import("../api/_miners.js");
const { mutateCore } = await import("../api/_store.js");

const HOT = "5Ei3HPEdv9AsQ6s91dt9ry6ra3CoaVorxXEShpCuR12F7eVC";
const registered = async () => ({ registered: true, uid: 7, emissionTestTao: 0, currentBlock: 1 });
const unregistered = async () => ({ registered: false, uid: null });

test("pairing requires on-chain registration; token shown once, hash only stored", async () => {
  await assert.rejects(() => pairMiner({ hotkey: HOT }, unregistered), /not registered/);
  await assert.rejects(() => pairMiner({ hotkey: "not-an-address" }, registered), /valid public hotkey/);
  const out = await pairMiner({ hotkey: HOT }, registered);
  assert.match(out.token, /^tp_[0-9a-f]{48}$/);
  assert.match(out.linkCode, /^\d{6}$/);
  assert.equal(out.miner.uid, 7);
  assert.equal(out.miner.status, "WAITING_FOR_AGENT");
  const pub = await readMiner(HOT);
  assert.equal(pub.tokenHash, undefined);
  globalThis.__pair = out;
});

test("heartbeat auth, challenge issue, answer scoring", async () => {
  const { token } = globalThis.__pair;
  await assert.rejects(() => minerHeartbeat({ hotkey: HOT, token: "tp_wrong" }), /pairing token/);
  const first = await minerHeartbeat({ hotkey: HOT, token });
  assert.equal(first.miner.status, "RUNNING");
  assert.ok(first.challenge?.prompt);
  const m = first.challenge.prompt.match(/What is (\d+) \+ (\d+) \* (\d+)/);
  const answer = String(Number(m[1]) + Number(m[2]) * Number(m[3]));
  const second = await minerHeartbeat({ hotkey: HOT, token, answer, challengeId: first.challenge.id, latencyMs: 5 });
  assert.equal(second.miner.score, 100);
  assert.equal(second.miner.lastTask.correct, true);
});

test("telegram link code binds chat; /myminer lookup", async () => {
  const { linkCode } = globalThis.__pair;
  assert.equal((await linkTelegramChat("000000", "12345")).ok, false);
  const ok = await linkTelegramChat(linkCode, "12345");
  assert.equal(ok.ok, true); assert.equal(ok.uid, 7);
  // Code is single-use.
  assert.equal((await linkTelegramChat(linkCode, "999")).ok, false);
  const mine = await minersForChat("12345");
  assert.equal(mine.length, 1); assert.equal(mine[0].alertChats, 1);
});

test("sweep times out stale challenge and flags offline once", async () => {
  await mutateCore((d) => {
    const m = d.miners[HOT];
    m.heartbeatAt = new Date(Date.now() - 300_000).toISOString();
    m.challenge = { id: "ch-old", prompt: "What is 1 + 2 * 3?", expectedHash: "x",
      issuedAt: new Date(Date.now() - 300_000).toISOString() };
  });
  const { miners } = await sweepMiners();
  const m = miners.find((x) => x.hotkey === HOT);
  assert.equal(m.status, "OFFLINE");
  assert.equal(m.lastKnownScore, 0);
  assert.equal(m.score, null); // never present stale score as live
});
