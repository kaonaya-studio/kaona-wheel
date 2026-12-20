// When the native module exits, decides whether and when to start it again.
//
// - Exit codes 70 (resource guard) and 71 (another module already runs for this
//   profile) are final: starting again would only repeat them.
// - Any other exit that follows a short run is a crash: restarts are spaced out
//   (1 s, 2 s, 4 s... up to 30 s) and given up after MAX_QUICK_EXITS in a row.
// - A run of at least STABLE_RUN_MS puts the count back to zero.

const EXIT_RESOURCE_GUARD = 70;
const EXIT_OTHER_INSTANCE = 71;
const STABLE_RUN_MS = 60 * 1000;
const MAX_QUICK_EXITS = 8;
const BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30 * 1000;

function createDaemonRestartPolicy() {
  let quickExits = 0;
  let blockedReason = "";
  let notBefore = 0;

  return {
    /** Records an exit; returns { restart, delayMs, reason }. */
    onExit(code, livedMs, now = Date.now()) {
      if (code === EXIT_RESOURCE_GUARD || code === EXIT_OTHER_INSTANCE) {
        blockedReason = code === EXIT_RESOURCE_GUARD ? "resource_guard" : "other_instance";
        return { restart: false, delayMs: 0, reason: blockedReason };
      }
      if (livedMs >= STABLE_RUN_MS) quickExits = 0;
      quickExits += 1;
      if (quickExits > MAX_QUICK_EXITS) {
        blockedReason = "too_many_exits";
        return { restart: false, delayMs: 0, reason: blockedReason };
      }
      const delayMs = Math.min(BASE_DELAY_MS * 2 ** (quickExits - 1), MAX_DELAY_MS);
      notBefore = now + delayMs;
      return { restart: true, delayMs, reason: "" };
    },
    /** True while a final exit blocks every start, or the spaced-out delay is not over. */
    isBlocked(now = Date.now()) {
      return Boolean(blockedReason) || now < notBefore;
    },
    blockedReason() {
      return blockedReason;
    },
    /** A deliberate start (wake from sleep, second launch) clears the block and the count. */
    reset() {
      quickExits = 0;
      blockedReason = "";
      notBefore = 0;
    },
  };
}

module.exports = { createDaemonRestartPolicy, EXIT_RESOURCE_GUARD, EXIT_OTHER_INSTANCE, STABLE_RUN_MS, MAX_QUICK_EXITS };
