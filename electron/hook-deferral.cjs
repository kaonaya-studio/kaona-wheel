// On a first run, no global hook before
// the user does something. Until then the keyboard triggers go through
// Electron's globalShortcut (fallback-shortcuts.cjs: Alt+Space and F14 by
// default), and the native daemon starts on the first press, or as soon as the
// user finishes the welcome screen or picks something only the daemon can do.
//
// Only on Windows and macOS: on Linux, globalShortcut does not work under
// Wayland, so the daemon is still started at once there.

const { toAccelerator } = require("./fallback-shortcuts.cjs");
const { DEFAULT_CONFIG, DEFAULT_SECONDARY_TRIGGER } = require("./default-config.cjs");

const DEFERRABLE_PLATFORMS = new Set(["win32", "darwin"]);

function isKeyboardOnly(trigger) {
  return Boolean(trigger && trigger.kind === "key" && toAccelerator(trigger));
}

// A mouse-button trigger needs the daemon, while the default Alt+Space does not; until the
// welcome screen is done Electron's Alt+Space stands in, so the first run still starts without a hook.
function isUntouchedDefault(trigger, defaults) {
  return Boolean(
    trigger &&
      defaults &&
      trigger.kind === defaults.kind &&
      (trigger.mouseButton || "") === (defaults.mouseButton || "") &&
      (trigger.key || "") === (defaults.key || "") &&
      !!trigger.ctrl === !!defaults.ctrl &&
      !!trigger.alt === !!defaults.alt &&
      !!trigger.shift === !!defaults.shift &&
      !!trigger.win === !!defaults.win
  );
}

/**
 * True when these settings need the native daemon right away: the user has
 * already set the app up (welcome screen done), or a trigger or feature exists
 * that Electron's shortcuts cannot serve (mouse button, thumb chords).
 */
function needsNativeHook(settings) {
  if (!settings || typeof settings !== "object") return true;
  if (settings.onboardingCompleted !== false) return true;
  if (!isKeyboardOnly(settings.trigger) && !isUntouchedDefault(settings.trigger, DEFAULT_CONFIG.settings.trigger)) return true;
  const sec = settings.secondaryTrigger;
  if (sec && sec.enabled && !isKeyboardOnly(sec) && !isUntouchedDefault(sec, DEFAULT_SECONDARY_TRIGGER)) return true;
  if (settings.thumbChordsEnabled) return true;
  return false;
}

/**
 * @param {object} opts
 * @param {object} opts.settings  settings loaded at startup
 * @param {string} opts.platform  process.platform
 */
function createHookDeferral({ settings, platform }) {
  let deferred = DEFERRABLE_PLATFORMS.has(platform) && !needsNativeHook(settings);
  return {
    isDeferred: () => deferred,
    /** Ends the deferral. True only the first time (the caller then starts the daemon). */
    release() {
      if (!deferred) return false;
      deferred = false;
      return true;
    },
    /** The configuration changed: ends the deferral once the daemon is needed. Never defers again. */
    update(nextSettings) {
      if (!deferred || !needsNativeHook(nextSettings)) return false;
      deferred = false;
      return true;
    },
  };
}

module.exports = { needsNativeHook, createHookDeferral };
