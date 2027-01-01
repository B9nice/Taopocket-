import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), "utf8");

test("tick loop: 60s cadence, backoff, log cap, flag check, no secrets", () => {
  assert.ok(existsSync(new URL("../tick-loop.sh", import.meta.url)));
  const loop = read("tick-loop.sh");
  assert.match(loop, /INTERVAL.*:-60/);
  assert.match(loop, /\/api\/tick/);
  assert.match(loop, /backing off/);
  assert.match(loop, /524288/, "log size cap");
  assert.match(loop, /\.tick-ping-enabled/, "on/off flag honoured");
  assert.doesNotMatch(loop, /AGENT_SECRET|TELEGRAM_BOT_TOKEN|VAPID_PRIVATE/);
});

test("tick-ping switch: on/off/status, default on", () => {
  const sw = read("tick-ping.sh");
  assert.match(sw, /on\)/);
  assert.match(sw, /off\)/);
  assert.match(sw, /status\)/);
});

test("watchdog ensures tick loop alongside agents", () => {
  const ensure = read("ensure-agents.sh");
  assert.match(ensure, /tick-loop\.sh/);
  assert.match(ensure, /tick loop restarted/);
});

test("serverless tick respects STOP: validator round only when enabled", () => {
  const agent = read("api/_serverless-agent.js");
  assert.match(agent, /if \(enabled && \(force \|\| vAge/);
  assert.match(agent, /TICK_STALE_AFTER_S = 35/, "write throttle unchanged");
});
