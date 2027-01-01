// PWA logic tests: install-prompt timing/dismissal, standalone
// detection, context-aware blocked-notification instructions.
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

test("install banner waits ~1 minute, respects 7-day dismissal", () => {
  const now = 1_800_000_000_000;
  const base = { hasPrompt: true, now, dismissedAt: 0 };
  assert.equal(P.shouldShowInstall({ ...base, elapsedMs: 5_000 }), false);
  assert.equal(P.shouldShowInstall({ ...base, elapsedMs: 59_999 }), false);
  assert.equal(P.shouldShowInstall({ ...base, elapsedMs: 60_000 }), true);
  assert.equal(P.shouldShowInstall({ ...base, elapsedMs: 120_000, dismissedAt: now - 60_000 }), false);
  assert.equal(P.shouldShowInstall({ ...base, elapsedMs: 120_000, dismissedAt: now - 6 * 86400_000 }), false);
  assert.equal(P.shouldShowInstall({ ...base, elapsedMs: 120_000, dismissedAt: now - 8 * 86400_000 }), true);
  assert.equal(P.shouldShowInstall({ ...base, elapsedMs: 120_000, standalone: true }), false);
  assert.equal(P.shouldShowInstall({ ios: true, now, dismissedAt: 0, elapsedMs: 61_000 }), true);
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
