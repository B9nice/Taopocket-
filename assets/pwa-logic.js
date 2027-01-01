/* TaoPocket PWA pure logic: install-prompt timing/dismissal and
   context-aware blocked-notification instructions. Loaded as a
   classic script before app.js (window.TaoPWA); unit tests load
   this same file in a vm sandbox, so browser and tests share it. */
(function (root) {
  "use strict";
  var INSTALL_DELAY_MS = 60000; // show after ~1 minute on site
  var INSTALL_DISMISS_MS = 7 * 24 * 60 * 60 * 1000; // don't nag for 7 days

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

  function shouldShowInstall(opts) {
    opts = opts || {};
    if (installMode(opts) === "none") return false;
    if (Number(opts.elapsedMs || 0) < INSTALL_DELAY_MS) return false;
    var dismissedAt = Number(opts.dismissedAt || 0);
    if (dismissedAt > 0 && Number(opts.now || 0) - dismissedAt < INSTALL_DISMISS_MS) return false;
    return true;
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
    INSTALL_DELAY_MS: INSTALL_DELAY_MS,
    INSTALL_DISMISS_MS: INSTALL_DISMISS_MS,
    isStandaloneDisplay: isStandaloneDisplay,
    isIOS: isIOS,
    installMode: installMode,
    shouldShowInstall: shouldShowInstall,
    blockedInstructions: blockedInstructions,
  };
})(typeof window !== "undefined" ? window : globalThis);
