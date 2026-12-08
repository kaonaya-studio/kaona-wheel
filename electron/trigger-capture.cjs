// "Press your button or shortcut" (trigger capture) in the Studio.
//
// The native daemon reads the next mouse button or key chord through its
// global hook. Before this module, the Studio sent capture_trigger_start and
// waited with no answer when that hook did not exist. On macOS that happens
// when Accessibility is not granted: the event tap is created once, at daemon
// start, so granting the permission afterwards changed nothing until a
// restart. The field pulsed forever and the next key typed anywhere was
// swallowed later.
//
// Now start() answers { ok: false, reason } when the capture cannot work:
// - "daemon": the daemon did not start;
// - "permission" (macOS): Accessibility / Input Monitoring is missing;
// - "input_group" (Linux): the user is not in the input group;
// - "hook" (Windows): the global hook could not be installed.
// When macOS reports the permission as granted but the running daemon started
// without its tap, the daemon is restarted once so the tap is created.
// A capture that receives nothing stops after timeoutMs (onEnded "timeout").

const CAPTURE_TIMEOUT_MS = 15000;

const HOOK_MISSING_REASON = { darwin: "permission", linux: "input_group", win32: "hook" };

/**
 * @param {object} deps
 * @param {string} [deps.platform]
 * @param {(cmd: object) => boolean} deps.sendToDaemon
 * @param {() => Promise<boolean>} deps.ensureDaemonReady  starts the daemon if needed, true once ready
 * @param {() => ({ mouseHook?: boolean, keyboardHook?: boolean } | null)} deps.getHookState  from the last "ready"
 * @param {() => boolean} [deps.isAccessibilityTrusted]  macOS only
 * @param {() => Promise<boolean>} [deps.restartDaemon]  true once the new daemon is ready
 * @param {(info: { reason: string }) => void} [deps.onEnded]
 * @param {{ setTimeout: Function, clearTimeout: Function }} [deps.timers]
 * @param {number} [deps.timeoutMs]
 */
function createTriggerCapture(deps) {
  const {
    platform = process.platform,
    sendToDaemon,
    ensureDaemonReady,
    getHookState,
    isAccessibilityTrusted = () => true,
    restartDaemon = async () => false,
    onEnded = () => {},
    timers = { setTimeout, clearTimeout },
    timeoutMs = CAPTURE_TIMEOUT_MS,
  } = deps;

  let active = false;
  let timer = null;

  function clearTimer() {
    if (timer) {
      timers.clearTimeout(timer);
      timer = null;
    }
  }

  // No hook at all (macOS and Linux have a single listener for both). With one
  // of the two Windows hooks, the other kind of trigger can still be captured.
  const hooksMissing = () => {
    const hooks = getHookState();
    return Boolean(hooks && hooks.mouseHook === false && hooks.keyboardHook === false);
  };

  async function start() {
    clearTimer();
    active = false;
    const ready = await ensureDaemonReady();
    if (!ready) return { ok: false, reason: "daemon" };

    if (hooksMissing()) {
      if (platform !== "darwin") return { ok: false, reason: HOOK_MISSING_REASON[platform] || "hook" };
      if (!isAccessibilityTrusted()) return { ok: false, reason: "permission" };
      // Granted after the daemon started: its event tap only exists after a restart.
      const back = await restartDaemon();
      if (!back || hooksMissing()) return { ok: false, reason: "permission" };
    }

    if (!sendToDaemon({ cmd: "capture_trigger_start" })) return { ok: false, reason: "daemon" };
    active = true;
    timer = timers.setTimeout(() => {
      timer = null;
      if (!active) return;
      active = false;
      sendToDaemon({ cmd: "capture_trigger_stop" });
      onEnded({ reason: "timeout" });
    }, timeoutMs);
    return { ok: true, timeoutMs };
  }

  function stop() {
    clearTimer();
    const wasActive = active;
    active = false;
    sendToDaemon({ cmd: "capture_trigger_stop" });
    return { ok: true, wasActive };
  }

  /** The daemon sent trigger_captured. */
  function captured() {
    clearTimer();
    active = false;
  }

  return { start, stop, captured, isActive: () => active };
}

module.exports = { createTriggerCapture, CAPTURE_TIMEOUT_MS };
