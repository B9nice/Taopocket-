// PWA logic tests: smart install triggers/suppression/copy,
// standalone detection, context-aware blocked instructions.
// Loads the exact browser file (assets/pwa-logic.js) in a vm.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const code = fs.readFileSync(new URL("../assets/pwa-logic.js", import.meta.url), "utf8");
const sandbox = {};
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const P = sandbox.TaoPWA;
const NOW = 1_800_000_000_000;
const base = { hasPrompt: true, now: NOW, dismissedAt: 0, visitCount: 1, promptCount: 0 };

test("standalone detection", () => {
  assert.equal(P.isStandaloneDisplay(true, undefined), true);
  assert.equal(P.isStandaloneDisplay(false, true), true); // iOS navigator.standalone
  assert.equal(P.isStandaloneDisplay(false, false), false);
  assert.equal(P.isStandaloneDisplay(undefined, undefined), false);
});

test("install mode: prompt / ios / none", () => {
  assert.equal(P.installMode({ hasPrompt: true }), "prompt");
  assert.equal(P.installMode({ ios: true }), "ios");
  assert.equal(P.installMode({ hasPrompt: true, standalone: true }), "none");
  assert.equal(P.installMode({ ios: true, standalone: true }), "none");
  assert.equal(P.installMode({}), "none"); // desktop without prompt event
});

test("smart triggers: engaged 40s, returning 25s, unengaged 90s", () => {
  // Engaged first-timer: not before 40s visible, yes at 40s.
  assert.equal(P.installDecision({ ...base, engaged: true, elapsedMs: 39_999 }).show, false);
  const eng = P.installDecision({ ...base, engaged: true, elapsedMs: 40_000 });
  assert.equal(eng.show, true); assert.equal(eng.reason, "engaged");
  // Returning visitor: sooner, even unengaged.
  assert.equal(P.installDecision({ ...base, visitCount: 2, elapsedMs: 24_999 }).show, false);
  const ret = P.installDecision({ ...base, visitCount: 3, elapsedMs: 25_000 });
  assert.equal(ret.show, true); assert.equal(ret.reason, "returning-visitor");
  // First-time unengaged: full 90s.
  assert.equal(P.installDecision({ ...base, elapsedMs: 60_000 }).show, false);
  assert.equal(P.installDecision({ ...base, elapsedMs: 89_999 }).show, false);
  assert.equal(P.installDecision({ ...base, elapsedMs: 90_000 }).show, true);
  // iOS instructions variant follows same timing.
  assert.equal(P.installDecision({ ...base, hasPrompt: false, ios: true, engaged: true, elapsedMs: 45_000 }).mode, "ios");
});

test("smart suppression: installed, snooze, caps, judge, busy UI", () => {
  const ready = { ...base, engaged: true, elapsedMs: 120_000 };
  assert.equal(P.installDecision({ ...ready, standalone: true }).reason, "already-installed");
  assert.equal(P.installDecision({ ...ready, hasPrompt: false }).reason, "no-install-route");
  assert.equal(P.installDecision({ ...ready, shownThisVisit: true }).reason, "already-shown-this-visit");
  assert.equal(P.installDecision({ ...ready, promptCount: 3 }).reason, "prompt-cap-reached");
  assert.equal(P.installDecision({ ...ready, promptCount: 2 }).show, true);
  assert.equal(P.installDecision({ ...ready, dismissedAt: NOW - 6 * 86400_000 }).reason, "snoozed");
  assert.equal(P.installDecision({ ...ready, dismissedAt: NOW - 8 * 86400_000 }).show, true);
  assert.equal(P.installDecision({ ...ready, judgeActive: true }).reason, "defer-judge-test");
  assert.equal(P.installDecision({ ...ready, blockedUi: true }).reason, "defer-ui-busy");
});

test("smart copy by context", () => {
  const ready = { ...base, engaged: true, elapsedMs: 120_000 };
  assert.equal(P.installDecision(ready).copy, "default");
  assert.equal(P.installDecision({ ...ready, alertsInterest: true }).copy, "alerts");
  assert.equal(P.installDecision({ ...ready, alertsInterest: true, pushEnabled: true }).copy, "installed-alerts");
  assert.equal(P.installDecision({ ...ready, hasPrompt: false, ios: true }).copy, "ios");
  assert.match(P.installCopy("alerts"), /pop-ups like Telegram/);
  assert.match(P.installCopy("installed-alerts"), /browser is closed/);
  assert.match(P.installCopy("ios"), /Add to Home Screen/);
});

test("blocked instructions match context (installed app has no address bar)", () => {
  const app = P.blockedInstructions({ standalone: true });
  assert.match(app, /Long-press the TaoPocket app icon/);
  assert.match(app, /App info → Notifications → Allow/);
  assert.match(app, /Settings → Apps → TaoPocket \(or Chrome\)/);
  assert.doesNotMatch(app, /address bar/);

  const tab = P.blockedInstructions({ standalone: false });
  assert.match(tab, /address bar/);
  assert.match(tab, /Check again/);

  const ios = P.blockedInstructions({ standalone: true, ios: true });
  assert.match(ios, /Long-press|Settings/);
  assert.doesNotMatch(ios, /address bar/);
});

test("offline fallback: cached page, API never cached, honest copy", () => {
  const sw = fs.readFileSync(new URL("../sw.js", import.meta.url), "utf8");
  const offline = fs.readFileSync(new URL("../offline.html", import.meta.url), "utf8");
  assert.match(sw, /taopocket-offline-v2/);
  assert.match(sw, /mode === "navigate"/);
  assert.match(offline, /You're offline/);
  assert.match(offline, /needs a connection for live miner data/);
  assert.doesNotMatch(sw, /cache\.put|cache\.add\(.*api/);
});

test("settings honesty: no dead toggles, control buttons sync", () => {
  const html = fs.readFileSync(new URL("../index.html", import.meta.url), "utf8");
  const app = fs.readFileSync(new URL("../assets/app.js", import.meta.url), "utf8");
  assert.doesNotMatch(html, /data-pref="autoRestart"|data-pref="dailySummary"/);
  assert.match(html, /In-site alert notes/);
  assert.match(html, /Agent watchdog/);
  assert.match(html, /Daily summary[\s\S]{0,120}ROADMAP/);
  assert.match(app, /function syncControlButtons\(\)/);
  assert.match(app, /data-control=\\"STOP\\"|data-control="STOP"/);
  assert.match(app, /data-control=\\"RESTART\\"|data-control="RESTART"/);
});
