// Automatic network work (account, sync, update check) starts once the app has opened, each task
// after its own short delay, never later than STARTUP_SETTLE_MAX_MS. What the user triggers
// (button, sign-in, opening the settings) goes out at once and does not use this helper.
"use strict";

const STARTUP_SETTLE_MAX_MS = 30 * 1000;
// Account role and cloud sync.
const ACCOUNT_SYNC_AFTER_MS = 20 * 1000;
// First update check.
const UPDATE_CHECK_AFTER_MS = 10 * 1000;

/** Runs `task` once, `delayMs` from now (capped at STARTUP_SETTLE_MAX_MS). Returns a cancel function. */
function afterStartup(task, delayMs, setTimer = (fn, ms) => setTimeout(fn, ms), clearTimer = (id) => clearTimeout(id)) {
  const ms = Math.min(Math.max(0, Number(delayMs) || 0), STARTUP_SETTLE_MAX_MS);
  const id = setTimer(task, ms);
  if (id && typeof id.unref === "function") id.unref();
  return () => clearTimer(id);
}

module.exports = { afterStartup, STARTUP_SETTLE_MAX_MS, ACCOUNT_SYNC_AFTER_MS, UPDATE_CHECK_AFTER_MS };
