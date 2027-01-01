/* TaoPocket PWA pure logic: smart install-prompt decisions and
   context-aware blocked-notification instructions. Loaded as a
   classic script before app.js (window.TaoPWA); unit tests load
   this same file in a vm sandbox, so browser and tests share it. */
(function (root) {
  "use strict";
  var INSTALL_DISMISS_MS = 7 * 24 * 60 * 60 * 1000; // snooze 7 days
  var INSTALL_MAX_PROMPTS = 3; // hard cap: stop asking after 3 ever
  // Smart timing (visible time on site, tab-hidden time excluded):
  var ENGAGED_MIN_MS = 40000; // engaged visitor: benefit is obvious
  var RETURNING_MIN_MS = 25000; // returning visitor: sooner
  var UNENGAGED_MIN_MS = 90000; // first visit, no engagement: late or never

  function isStandaloneDisplay(displayModeStandalone, navigatorStandalone) {
    return displayModeStandalone === true || navigatorStandalone === true;
  }

  function isIOS(userAgent) {
    return /iphone|ipad|ipod/i.test(String(userAgent || ""));
  }

  /* How the install banner can work in this context:
     'prompt' = native beforeinstallprompt available (Android/desktop Chrome)
     'ios'    = manual Share -> Add to Home Screen instructions
     'none'   = already installed, or no install route here */
  function installMode(opts) {
    opts = opts || {};
    if (opts.standalone) return "none";
    if (opts.hasPrompt) return "prompt";
    if (opts.ios) return "ios";
    return "none";
  }

  function installCopy(key) {
    switch (key) {
      case "alerts":
        return "Get pop-ups like Telegram — install the app.";
      case "installed-alerts":
        return "Installed app = alerts even when the browser is closed.";
      case "ios":
        return "Tap Share → Add to Home Screen. Miner alerts + control from your home screen.";
      default:
        return "Miner alerts + control from your home screen.";
    }
  }

  /* Smart install decision. opts:
     standalone, hasPrompt, ios          — install route
     elapsedMs                           — VISIBLE time on site
     visitCount                          — localStorage visit count
     engaged                             — Get Started / core surface used
     alertsInterest                      — tapped Turn on alerts / Enable pop-ups
     pushEnabled                         — pop-ups already on in browser
     dismissedAt, now                    — snooze
     promptCount                         — prompts shown ever (this browser)
     shownThisVisit                      — max 1 per visit
     blockedUi                           — modal/drawer open, typing in form
     judgeActive                         — Judge View / quick test running
     Returns {show, reason, copy, mode}. */
  function installDecision(opts) {
    opts = opts || {};
    var mode = installMode(opts);
    function no(reason) { return { show: false, reason: reason, copy: null, mode: mode }; }
    if (mode === "none") return no(opts.standalone ? "already-installed" : "no-install-route");
    if (opts.shownThisVisit) return no("already-shown-this-visit");
    if (Number(opts.promptCount || 0) >= INSTALL_MAX_PROMPTS) return no("prompt-cap-reached");
    var dismissedAt = Number(opts.dismissedAt || 0);
    if (dismissedAt > 0 && Number(opts.now || 0) - dismissedAt < INSTALL_DISMISS_MS) return no("snoozed");
    if (opts.judgeActive) return no("defer-judge-test");
    if (opts.blockedUi) return no("defer-ui-busy");

    var threshold = UNENGAGED_MIN_MS;
    var reason = "unengaged-wait";
    if (opts.engaged) { threshold = ENGAGED_MIN_MS; reason = "engaged"; }
    if (Number(opts.visitCount || 1) >= 2 && RETURNING_MIN_MS < threshold) {
      threshold = RETURNING_MIN_MS; reason = "returning-visitor";
    }
    if (Number(opts.elapsedMs || 0) < threshold) return no("too-soon-" + reason);

    var copy = "default";
    if (opts.pushEnabled) copy = "installed-alerts";
    else if (opts.alertsInterest) copy = "alerts";
    else if (mode === "ios") copy = "ios";
    return { show: true, reason: reason, copy: copy, mode: mode };
  }

  function shouldShowInstall(opts) {
    return installDecision(opts).show;
  }

  /* Blocked-notification instructions that match where the user is.
     Installed app has no address bar, so browser steps are useless
     there; point at Android app settings instead. */
  function blockedInstructions(opts) {
    opts = opts || {};
    if (opts.standalone) {
      return "Notifications are blocked. Long-press the TaoPocket app icon → App info → Notifications → Allow. Or Android Settings → Apps → TaoPocket (or Chrome) → Notifications → Allow. Then reopen the app and tap Check again.";
    }
    if (opts.ios) {
      return "Notifications are blocked. On iPhone: Settings → Notifications → TaoPocket → Allow Notifications. Then reopen the app and tap Check again.";
    }
    return "Notifications are blocked for this site. On Android Chrome: tap the lock/tune icon in the address bar → Permissions → Notifications → Allow, then tap Check again.";
  }

  root.TaoPWA = {
    INSTALL_DISMISS_MS: INSTALL_DISMISS_MS,
    INSTALL_MAX_PROMPTS: INSTALL_MAX_PROMPTS,
    ENGAGED_MIN_MS: ENGAGED_MIN_MS,
    RETURNING_MIN_MS: RETURNING_MIN_MS,
    UNENGAGED_MIN_MS: UNENGAGED_MIN_MS,
    isStandaloneDisplay: isStandaloneDisplay,
    isIOS: isIOS,
    installMode: installMode,
    installCopy: installCopy,
    installDecision: installDecision,
    shouldShowInstall: shouldShowInstall,
    blockedInstructions: blockedInstructions,
  };
})(typeof window !== "undefined" ? window : globalThis);
