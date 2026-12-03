// Without a native hook daemon (macOS or Linux build without it), key triggers
// go through Electron's globalShortcut. They follow the saved configuration:
// apply() frees the previous shortcuts and registers the current ones, so a
// change made in Settings works at once, without restarting the app.

const NAMED_KEYS = {
  SPACE: "Space",
  TAB: "Tab",
  ENTER: "Return",
  RETURN: "Return",
  ESCAPE: "Escape",
  ESC: "Escape",
  BACKSPACE: "Backspace",
  DELETE: "Delete",
  INSERT: "Insert",
  HOME: "Home",
  END: "End",
  PAGEUP: "PageUp",
  PAGEDOWN: "PageDown",
  LEFT: "Left",
  ARROWLEFT: "Left",
  RIGHT: "Right",
  ARROWRIGHT: "Right",
  UP: "Up",
  ARROWUP: "Up",
  DOWN: "Down",
  ARROWDOWN: "Down",
  PLUS: "Plus",
};

/** Electron accelerator of a key trigger, or null (mouse trigger, unknown key). */
function toAccelerator(trigger) {
  if (!trigger || trigger.kind !== "key") return null;
  const raw = String(trigger.key || "");
  const upper = raw.toUpperCase();
  let key = NAMED_KEYS[upper] || null;
  if (!key && /^F([1-9]|1[0-9]|2[0-4])$/.test(upper)) key = upper;
  if (!key && /^[A-Z0-9`\-=[\]\\;',./]$/.test(upper)) key = upper;
  if (!key) return null;
  const parts = [];
  if (trigger.ctrl) parts.push("Control");
  if (trigger.alt) parts.push("Alt");
  if (trigger.shift) parts.push("Shift");
  if (trigger.win) parts.push("Super");
  parts.push(key);
  return parts.join("+");
}

// Kept when the configuration holds no usable key trigger.
const DEFAULT_ACCELERATOR = "Alt+Space";
// Like the three native daemons, F14 alone always opens the wheel (thumb button
// of Logitech mice, bound to F14 in Logi Options+).
const UNIVERSAL_ACCELERATOR = "F14";

/**
 * Accelerators to register (none while the wheel is paused). Mouse buttons need
 * the native daemon: with no usable key trigger, Alt+Space stays, so the
 * keyboard can always open the wheel. F14 is added in every case.
 */
function wantedAccelerators(settings) {
  if (!settings || settings.paused) return [];
  const secondary = settings.secondaryTrigger;
  const list = [toAccelerator(settings.trigger), secondary && secondary.enabled ? toAccelerator(secondary) : null];
  const configured = list.filter(Boolean);
  const wanted = configured.length ? configured : [DEFAULT_ACCELERATOR];
  return [...new Set([...wanted, UNIVERSAL_ACCELERATOR])];
}

/**
 * @param {object} deps
 * @param {{register: Function, unregister: Function}} deps.globalShortcut  Electron globalShortcut
 * @param {() => void} deps.onTrigger  opens the wheel
 */
function createFallbackShortcuts({ globalShortcut, onTrigger }) {
  let wantedKey = "";
  let registered = [];

  function release() {
    for (const acc of registered) {
      try {
        globalShortcut.unregister(acc);
      } catch {}
    }
    registered = [];
    wantedKey = "";
  }

  function apply(settings) {
    const wanted = wantedAccelerators(settings);
    // Unchanged: leave the shortcuts alone (apply runs on every config sync).
    if (wanted.join("\n") === wantedKey) return [...registered];
    release();
    for (const acc of wanted) {
      try {
        if (globalShortcut.register(acc, onTrigger) !== false) registered.push(acc);
      } catch {}
    }
    wantedKey = wanted.join("\n");
    return [...registered];
  }

  return { apply, release };
}

module.exports = { toAccelerator, wantedAccelerators, createFallbackShortcuts, DEFAULT_ACCELERATOR, UNIVERSAL_ACCELERATOR };
