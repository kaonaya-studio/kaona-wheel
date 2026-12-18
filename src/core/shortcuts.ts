// User shortcuts of the Studio: added from the right-click menu of a tab, the Test Wheel button or
// the pause button, listed in Settings. A shortcut works inside the Studio, or everywhere when it is
// marked global (registered by the main process, which reports when the system refuses it).

export interface UserShortcut {
  /** Display tokens, one per key ("Ctrl", "Shift", "K"). */
  keys: string[];
  /** Electron accelerator ("Control+Shift+K"). */
  accel: string;
  global: boolean;
}

export type ShortcutMap = Record<string, UserShortcut>;

export const SHORTCUTS_STORAGE_KEY = "kaona:shortcuts";

/** Global defaults of the other Kaona apps and of Wheel itself: a Studio shortcut must not shadow them. */
export const KAONA_DEFAULT_CHORDS: Array<{ app: string; accel: string }> = [
  { app: "Kaona Flow", accel: "Control+Super" },
  { app: "Kaona Flow", accel: "Control+Super+Space" },
  { app: "Kaona Wheel", accel: "Alt+Super" },
  { app: "Kaona Wheel", accel: "Alt+Space" },
  { app: "Kaona Capture", accel: "PrintScreen" },
  { app: "Kaona Capture", accel: "Shift+PrintScreen" },
  { app: "Kaona Capture", accel: "Control+PrintScreen" },
  { app: "Kaona Capture", accel: "Command+Shift+2" },
  { app: "Kaona Capture", accel: "Command+Shift+7" },
  { app: "Kaona Capture", accel: "Command+Shift+8" },
];

export type ShortcutProblem =
  | { kind: "none" }
  | { kind: "needMod" }
  | { kind: "altGr" }
  | { kind: "option" }
  | { kind: "app"; actionId: string }
  | { kind: "kaona"; app: string };

const MODIFIER_CODES = new Set(["ControlLeft", "ControlRight", "AltLeft", "AltRight", "ShiftLeft", "ShiftRight", "MetaLeft", "MetaRight"]);

const KEY_NAMES: Record<string, string> = {
  " ": "Space",
  ArrowUp: "Up",
  ArrowDown: "Down",
  ArrowLeft: "Left",
  ArrowRight: "Right",
  Escape: "Esc",
  Enter: "Enter",
  Tab: "Tab",
  Backspace: "Backspace",
  Delete: "Delete",
  Home: "Home",
  End: "End",
  PageUp: "PageUp",
  PageDown: "PageDown",
  PrintScreen: "PrintScreen",
};

export interface CapturedChord {
  keys: string[];
  accel: string;
  /** A main key (not only modifiers) is down. */
  complete: boolean;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  meta: boolean;
  main: string;
}

/** Reads a keydown into display tokens and an Electron accelerator. */
export function chordFromEvent(e: KeyboardEvent, isMac: boolean): CapturedChord {
  const ctrl = e.ctrlKey;
  const alt = e.altKey;
  const shift = e.shiftKey;
  const meta = e.metaKey;
  let main = "";
  if (!MODIFIER_CODES.has(e.code)) {
    if (/^Key[A-Z]$/.test(e.code)) main = e.code.slice(3);
    else if (/^Digit[0-9]$/.test(e.code)) main = e.code.slice(5);
    else if (/^F([1-9]|1[0-9]|2[0-4])$/.test(e.code)) main = e.code;
    else if (KEY_NAMES[e.key]) main = KEY_NAMES[e.key];
    else if (KEY_NAMES[e.code]) main = KEY_NAMES[e.code];
    else if (e.key.length === 1) main = e.key.toUpperCase();
  }
  const keys: string[] = [];
  const parts: string[] = [];
  if (ctrl) {
    keys.push("Ctrl");
    parts.push("Control");
  }
  if (alt) {
    keys.push(isMac ? "Option" : "Alt");
    parts.push("Alt");
  }
  if (shift) {
    keys.push("Shift");
    parts.push("Shift");
  }
  if (meta) {
    keys.push(isMac ? "Cmd" : "Win");
    parts.push(isMac ? "Command" : "Super");
  }
  if (main) {
    keys.push(main);
    parts.push(main);
  }
  return { keys, accel: parts.join("+"), complete: Boolean(main), ctrl, alt, shift, meta, main };
}

function sameAccel(a: string, b: string): boolean {
  const norm = (s: string) => s.toLowerCase().split("+").sort().join("+");
  return norm(a) === norm(b);
}

/** Why a chord cannot be used, or { kind: "none" }. `existing` holds the other actions' shortcuts. */
export function checkChord(chord: CapturedChord, isMac: boolean, actionId: string, existing: ShortcutMap): ShortcutProblem {
  const isFunctionKey = /^F([1-9]|1[0-9]|2[0-4])$/.test(chord.main);
  const hasMod = chord.ctrl || chord.alt || chord.meta || chord.shift;
  if (!hasMod && !isFunctionKey) return { kind: "needMod" };
  const isLetterOrDigit = /^[A-Z0-9]$/.test(chord.main);
  // AltGr on AZERTY and similar layouts is Ctrl+Alt: it types @, # or an euro sign.
  if (!isMac && chord.ctrl && chord.alt && isLetterOrDigit) return { kind: "altGr" };
  // Option types a character on Mac.
  if (isMac && chord.alt && !chord.ctrl && !chord.meta && isLetterOrDigit) return { kind: "option" };
  for (const [id, sc] of Object.entries(existing)) {
    if (id !== actionId && sameAccel(sc.accel, chord.accel)) return { kind: "app", actionId: id };
  }
  for (const d of KAONA_DEFAULT_CHORDS) {
    if (sameAccel(d.accel, chord.accel)) return { kind: "kaona", app: d.app };
  }
  return { kind: "none" };
}

export function loadShortcuts(): ShortcutMap {
  try {
    const raw = JSON.parse(localStorage.getItem(SHORTCUTS_STORAGE_KEY) || "{}");
    if (!raw || typeof raw !== "object") return {};
    const out: ShortcutMap = {};
    for (const [id, v] of Object.entries(raw as Record<string, Partial<UserShortcut>>)) {
      if (v && Array.isArray(v.keys) && typeof v.accel === "string") {
        out[id] = { keys: v.keys.filter((k): k is string => typeof k === "string"), accel: v.accel, global: v.global === true };
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveShortcuts(map: ShortcutMap): void {
  try {
    localStorage.setItem(SHORTCUTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    /* storage unavailable: shortcuts last for this session */
  }
}

/** True when a keydown matches a saved in-app shortcut. */
export function eventMatches(e: KeyboardEvent, sc: UserShortcut, isMac: boolean): boolean {
  const c = chordFromEvent(e, isMac);
  return c.complete && sameAccel(c.accel, sc.accel);
}
