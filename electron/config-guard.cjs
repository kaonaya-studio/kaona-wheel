// Validation of configuration data that comes from OUTSIDE this device
// (imported .kaonawheel.json / .kaonaprofile.json files, Kaona Cloud Sync).
//
// Two jobs:
//  1. Structure: closed list of action types and fields, typed and bounded.
//     Anything unknown or malformed is dropped before it reaches the config.
//  2. Fingerprints of the actions able to run a program, a command or typed
//     keystrokes. main.cjs keeps the fingerprints of incoming actions in a
//     local-only store and asks the user before the first execution.
//
// Pure module (no Electron import) so scripts/check.mts can test it.

const crypto = require("node:crypto");

const MAX_TEXT = 20000;
const MAX_TARGET = 2000;
const MAX_ICON_URL = 400000;
const MAX_SLICES = 24;
const MAX_SUB_ITEMS = 24;
const MAX_PROFILES = 64;
const MAX_MACROS = 80;
const MAX_STEPS = 600;
const MAX_SNIPPETS = 200;
const MAX_NESTING = 3;

const IDENT_RE = /^[A-Za-z0-9_.:\- ]{1,80}$/;
const ICON_DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|gif|x-icon|vnd\.microsoft\.icon);base64,[A-Za-z0-9+/=\s]+$/;

const isObj = (v) => !!v && typeof v === "object" && !Array.isArray(v);

function str(v, max) {
  return typeof v === "string" ? v.slice(0, max) : undefined;
}
function ident(v) {
  return typeof v === "string" && IDENT_RE.test(v) ? v : undefined;
}
function num(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : undefined;
}
/** Number kept between min and max (a file or the cloud may send anything). */
function numIn(min, max) {
  return (v) => {
    const n = num(v);
    return n === undefined ? undefined : Math.min(max, Math.max(min, n));
  };
}
function bool(v) {
  return typeof v === "boolean" ? v : undefined;
}
function strList(v, maxItems, maxLen) {
  if (!Array.isArray(v)) return undefined;
  return v
    .filter((x) => typeof x === "string")
    .slice(0, maxItems)
    .map((x) => x.slice(0, maxLen));
}
function iconDataUrl(v) {
  if (typeof v !== "string" || v.length > MAX_ICON_URL) return undefined;
  return ICON_DATA_URL_RE.test(v) ? v : undefined;
}

// Field readers per action type. A field absent from this table never survives.
const S = (max) => (v) => str(v, max);
const ACTION_FIELDS = {
  shortcut: { keys: (v) => strList(v, 16, 40) },
  text_snippet: { text: S(MAX_TEXT) },
  open_target: {
    targetKind: (v) =>
      ["app", "folder", "file", "url", "cli", "special_folder"].includes(v) ? v : undefined,
    target: S(MAX_TARGET),
    args: S(MAX_TARGET),
    showTerminal: bool,
    appIconDataUrl: iconDataUrl,
  },
  macro: { macroId: S(120) },
  window_snap: { snapMode: ident },
  system_action: { actionId: ident },
  kaona_speech: { mode: ident },
  kaona_capture: { mode: ident },
  ai_agent: { agent: ident, commandId: ident },
  creative_action: { app: ident, commandId: ident },
  audio_device: { operation: ident, flow: ident, deviceId: S(400), deviceName: S(200) },
  // filePath / rawText / filePaths / targetAppId only exist on slices the app
  // builds at runtime (selection ring, dropped files). A stored action never
  // carries them, so incoming data may not either: they would point
  // "open", "send to peer" or "share on LAN" at a path chosen by the file's author.
  selection_action: { operation: ident },
  drop_file_action: { operation: ident },
  scene: { sceneId: ident },
  file_quick_action: { operation: ident },
  app_audio: { operation: ident, pid: num, exeName: S(260), appName: S(200) },
  focus_window: { hwnd: num, title: S(400) },
  audio_mute_toggle: {},
  media: { mediaCmd: ident },
  color_picker: { format: ident },
  tool_open: { tool: ident },
  kaona_bridge: { appId: ident },
  open_studio: { tab: ident },
  mouse_dpi: {
    operation: ident,
    presetId: S(120),
    customDpi: num,
    customLabel: S(80),
    customWinSpeed: num,
  },
  bluetooth_device: {
    operation: ident,
    deviceId: S(400),
    deviceName: S(200),
    setAsOutput: bool,
  },
  sub_wheel: {},
  system_passthrough: {},
};

function sanitizeAction(action, depth = 0) {
  if (!isObj(action) || typeof action.type !== "string") return null;
  const fields = ACTION_FIELDS[action.type];
  if (!fields || !Object.prototype.hasOwnProperty.call(ACTION_FIELDS, action.type)) return null;
  const out = { type: action.type };
  for (const [key, read] of Object.entries(fields)) {
    if (action[key] === undefined) continue;
    const value = read(action[key]);
    if (value !== undefined) out[key] = value;
  }
  if (action.type === "sub_wheel") {
    out.slices =
      depth < MAX_NESTING && Array.isArray(action.slices)
        ? sanitizeSlices(action.slices, MAX_SUB_ITEMS, depth + 1)
        : [];
  }
  if (action.type === "open_target" && (!out.targetKind || typeof out.target !== "string")) {
    return null;
  }
  return out;
}

function sanitizePushPast(pp, depth) {
  if (!isObj(pp)) return undefined;
  if (pp.mode === "sub_fan") {
    return {
      mode: "sub_fan",
      items: Array.isArray(pp.items) ? sanitizeSlices(pp.items, MAX_SUB_ITEMS, depth + 1, true) : [],
    };
  }
  if (pp.mode === "dynamic_sub_fan") {
    const dynamicKind = ident(pp.dynamicKind);
    if (!dynamicKind) return undefined;
    const label = str(pp.label, 120);
    return { mode: "dynamic_sub_fan", dynamicKind, ...(label !== undefined ? { label } : {}) };
  }
  if (pp.mode === "arc_slider") {
    const sliderKind = ident(pp.sliderKind);
    if (!sliderKind) return undefined;
    return { mode: "arc_slider", sliderKind, label: str(pp.label, 120) || "" };
  }
  return undefined;
}

function sanitizeSlice(slice, depth = 0, isSubItem = false) {
  if (!isObj(slice)) return null;
  const action = sanitizeAction(slice.action, depth);
  if (!action) return null;
  const out = {
    id: str(slice.id, 120) || `sl_${crypto.randomBytes(5).toString("hex")}`,
    label: str(slice.label, 120) || "",
  };
  const subtitle = str(slice.subtitle, 200);
  if (subtitle !== undefined && !isSubItem) out.subtitle = subtitle;
  out.icon = str(slice.icon, 80) || "Sparkles";
  const customIconUrl = iconDataUrl(slice.customIconUrl);
  if (customIconUrl) out.customIconUrl = customIconUrl;
  out.action = action;
  if (!isSubItem && slice.pushPast !== undefined) {
    if (slice.pushPast === null) {
      out.pushPast = null;
    } else if (depth < MAX_NESTING) {
      const pp = sanitizePushPast(slice.pushPast, depth);
      if (pp) out.pushPast = pp;
    }
  }
  return out;
}

function sanitizeSlices(list, max = MAX_SLICES, depth = 0, isSubItem = false) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, max)) {
    const clean = sanitizeSlice(raw, depth, isSubItem);
    if (clean) out.push(clean);
  }
  return out;
}

function sanitizeMouseButtons(mb) {
  if (!isObj(mb)) return undefined;
  const out = {};
  for (const btn of ["Mouse4", "Mouse5", "MiddleClick"]) {
    if (mb[btn] === null) {
      out[btn] = null;
      continue;
    }
    const action = sanitizeAction(mb[btn]);
    if (action) out[btn] = action;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeProfile(profile) {
  if (!isObj(profile)) return null;
  const id = str(profile.id, 120);
  if (!id || !Array.isArray(profile.ring1)) return null;
  const out = {
    id,
    name: str(profile.name, 60) || "Profil",
    icon: str(profile.icon, 80) || "Sparkles",
  };
  if (typeof profile.isDefault === "boolean") out.isDefault = profile.isDefault;
  if (typeof profile.enabled === "boolean") out.enabled = profile.enabled;
  out.matchExes = strList(profile.matchExes, 48, 260) || [];
  out.matchTitles = strList(profile.matchTitles, 48, 260) || [];
  const childExes = strList(profile.matchChildExes, 48, 260);
  if (childExes) out.matchChildExes = childExes;
  out.ring1 = sanitizeSlices(profile.ring1);
  out.ring2 = sanitizeSlices(profile.ring2);
  if (Array.isArray(profile.stashedRing1)) out.stashedRing1 = sanitizeSlices(profile.stashedRing1);
  const mouseButtons = sanitizeMouseButtons(profile.mouseButtons);
  if (mouseButtons) out.mouseButtons = mouseButtons;
  return out;
}

const STEP_TYPES = new Set([
  "key_down",
  "key_up",
  "key_tap",
  "chord",
  "text",
  "mouse_click",
  "mouse_down",
  "mouse_up",
  "mouse_move",
  "wheel_v",
  "wheel_h",
  "delay",
  "launch",
  "window_snap",
  "system_action",
  "kaona_speech",
]);
const STEP_FIELDS = {
  key: S(40),
  vk: num,
  keys: (v) => strList(v, 16, 40),
  text: S(MAX_TEXT),
  button: (v) => (["left", "right", "middle", "x1", "x2"].includes(v) ? v : undefined),
  x: num,
  y: num,
  relCursorX: num,
  relCursorY: num,
  relWinX: num,
  relWinY: num,
  delta: num,
  ms: num,
  target: S(MAX_TARGET),
  targetKind: (v) => (["app", "folder", "file", "url", "cli"].includes(v) ? v : undefined),
  args: S(MAX_TARGET),
  showTerminal: bool,
  snapMode: ident,
  actionId: ident,
  speechMode: ident,
  delayMs: num,
};

function sanitizeMacroStep(step) {
  if (!isObj(step) || !STEP_TYPES.has(step.type)) return null;
  const out = { id: str(step.id, 120) || `st_${crypto.randomBytes(5).toString("hex")}`, type: step.type };
  for (const [key, read] of Object.entries(STEP_FIELDS)) {
    if (step[key] === undefined) continue;
    const value = read(step[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

function sanitizeMacro(macro) {
  if (!isObj(macro) || !Array.isArray(macro.steps)) return null;
  const id = str(macro.id, 120);
  if (!id) return null;
  const out = { id, name: str(macro.name, 120) || "Macro" };
  const description = str(macro.description, 400);
  if (description !== undefined) out.description = description;
  const macroType = ident(macro.macroType);
  if (macroType) out.macroType = macroType;
  out.playbackMode = ident(macro.playbackMode) || "once";
  out.repeatCount = Math.max(1, Math.min(10000, Math.round(num(macro.repeatCount) || 1)));
  out.coordMode = ident(macro.coordMode) || "relative_cursor";
  out.steps = macro.steps.slice(0, MAX_STEPS).map(sanitizeMacroStep).filter(Boolean);
  return out;
}

function sanitizeMacros(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_MACROS).map(sanitizeMacro).filter(Boolean);
}

function sanitizeSnippets(list) {
  if (!Array.isArray(list)) return [];
  const out = [];
  for (const raw of list.slice(0, MAX_SNIPPETS)) {
    if (!isObj(raw)) continue;
    const id = str(raw.id, 120);
    const body = str(raw.body, MAX_TEXT);
    if (!id || body === undefined) continue;
    out.push({ id, title: str(raw.title, 200) || "", body });
  }
  return out;
}

const SETTING_READERS = {
  onboardingCompleted: bool,
  language: ident,
  theme: ident,
  wheelSkin: ident,
  wheelRingMode: ident,
  albumCoverHubBg: bool,
  dropToWheelEnabled: bool,
  magicSelectionRingAuto: bool,
  livingCover: bool,
  livingCoverReset: bool,
  accentColor: (v) => (typeof v === "string" && (v === "" || /^#[0-9a-f]{6}$/i.test(v)) ? v : undefined),
  soundHaptics: bool,
  soundVolume: numIn(0, 1),
  startMinimized: bool,
  closeBehavior: (v) => (v === "tray" || v === "quit" ? v : undefined),
  hideDockWhenMinimized: bool,
  pauseInFullscreen: bool,
  excludedExes: (v) => strList(v, 64, 260),
  openAtCenterOfScreen: bool,
  osdEnabled: bool,
  appProfilesEnabled: bool,
  keepRing2Global: bool,
  manualProfileOverride: (v) => (v === null ? null : str(v, 120)),
  tapBehavior: ident,
  tapAction: (v) => sanitizeAction(v) || undefined,
  tapActionLabel: S(200),
  tapToLockEnabled: bool,
  thumbWheelMode: ident,
  thumbChordsEnabled: bool,
  thumbChordLeftAction: (v) => sanitizeAction(v) || undefined,
  thumbChordMiddleAction: (v) => sanitizeAction(v) || undefined,
  ring1DwellMs: num,
  visualDelayMs: num,
  flickEnabled: bool,
  flickMaxMs: num,
  flickMinPx: num,
  tapMaxMs: num,
  tapMaxMovePx: num,
  wheelScale: numIn(0.5, 2),
  defaultColorFormat: (v) => (["HEX", "RGB", "OKLCH"].includes(v) ? v : undefined),
  activeMouseDpiPresetId: S(120),
  mouseDpiPresets: (v) => {
    if (!Array.isArray(v)) return undefined;
    const out = [];
    for (const raw of v.slice(0, 16)) {
      if (!isObj(raw)) continue;
      const id = str(raw.id, 120);
      const dpi = num(raw.dpi);
      if (!id || dpi === undefined) continue;
      const winSpeed = num(raw.winSpeed);
      out.push({
        id,
        label: str(raw.label, 80) || "",
        dpi: Math.max(100, Math.min(16000, Math.round(dpi))),
        ...(winSpeed !== undefined ? { winSpeed: Math.max(1, Math.min(20, Math.round(winSpeed))) } : {}),
      });
    }
    return out;
  },
  trigger: sanitizeTrigger,
  secondaryTrigger: sanitizeTrigger,
};

function sanitizeTrigger(v) {
  if (!isObj(v)) return undefined;
  const out = {};
  if (typeof v.enabled === "boolean") out.enabled = v.enabled;
  out.kind = v.kind === "mouse" || v.kind === "mods" ? v.kind : "key";
  out.mouseButton = ["Mouse4", "Mouse5", "MiddleClick"].includes(v.mouseButton) ? v.mouseButton : "Mouse5";
  out.key = str(v.key, 40) || str(v.charName, 40) || "";
  if (num(v.vk) !== undefined) out.vk = v.vk;
  for (const mod of ["ctrl", "alt", "shift", "win"]) out[mod] = !!v[mod];
  out.label = str(v.label, 80) || "";
  return out;
}

// Settings a file may carry. Deliberately absent, so the local value always
// wins: paused, clipboardPaused, clipboardPrivacyGuard, kaonaCloudAutoSync,
// launchAtStartup, bugReportWebhookUrl.
function sanitizeImportedSettings(settings) {
  const out = {};
  if (!isObj(settings)) return out;
  for (const [key, read] of Object.entries(SETTING_READERS)) {
    if (settings[key] === undefined) continue;
    const value = read(settings[key]);
    if (value !== undefined) out[key] = value;
  }
  return out;
}

const LOCAL_ONLY_SETTINGS = [
  "paused",
  "clipboardPaused",
  "clipboardPausedUntil",
  "clipboardExcludedExes",
  "clipboardPrivacyGuard",
  "kaonaCloudAutoSync",
  "launchAtStartup",
  "bugReportWebhookUrl",
];

/**
 * Full .kaonawheel.json import. Returns a config object safe to hand to
 * deepMergeConfig, or throws when the file is not a Kaona Wheel configuration.
 * `localConfig` supplies the settings an imported file may not change.
 */
function sanitizeImportedConfig(raw, localConfig) {
  if (!isObj(raw) || !Array.isArray(raw.profiles)) {
    throw new Error("NOT_A_KAONA_WHEEL_CONFIG");
  }
  const profiles = raw.profiles.slice(0, MAX_PROFILES).map(sanitizeProfile).filter(Boolean);
  if (profiles.length === 0) throw new Error("NOT_A_KAONA_WHEEL_CONFIG");

  const localSettings = (isObj(localConfig) && isObj(localConfig.settings) && localConfig.settings) || {};
  const settings = sanitizeImportedSettings(raw.settings);
  for (const key of LOCAL_ONLY_SETTINGS) {
    if (localSettings[key] !== undefined) settings[key] = localSettings[key];
  }
  // An import may add window exclusions, never remove the local ones.
  const localExcluded = strList(localSettings.excludedExes, 64, 260) || [];
  settings.excludedExes = Array.from(new Set([...localExcluded, ...(settings.excludedExes || [])])).slice(0, 64);

  const out = {
    version: typeof raw.version === "string" && raw.version !== "1.0.0" ? raw.version.slice(0, 20) : "0.0.0",
    settings,
    profiles,
    deletedProfileIds: strList(raw.deletedProfileIds, 128, 120) || [],
    snippets: sanitizeSnippets(raw.snippets),
    macros: sanitizeMacros(raw.macros),
  };
  if (isObj(raw.scratchpad) && typeof raw.scratchpad.content === "string") {
    out.scratchpad = {
      content: raw.scratchpad.content.slice(0, 200000),
      updatedAt: str(raw.scratchpad.updatedAt, 40) || new Date().toISOString(),
    };
  }
  if (Array.isArray(raw.eyedropperHistory)) {
    out.eyedropperHistory = raw.eyedropperHistory
      .filter(isObj)
      .slice(0, 100)
      .map((e) => {
        const entry = {};
        for (const key of ["id", "hex", "rgb", "oklch", "copiedFormat", "copiedValue", "pickedAt"]) {
          const value = str(e[key], 120);
          if (value !== undefined) entry[key] = value;
        }
        return entry;
      });
  }
  return out;
}

/**
 * Removes customIconUrl / appIconDataUrl values that are not data:image URLs,
 * anywhere in a config (rings, sub-fans, sub-wheels, mouse buttons, settings).
 * An http(s), file: or UNC icon would make the app fetch it on display.
 * Returns the same object, modified in place.
 */
function stripUnsafeIconUrls(config) {
  const seen = new Set();
  const walk = (node, depth) => {
    if (!node || typeof node !== "object" || depth > 16 || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      for (const child of node) walk(child, depth + 1);
      return;
    }
    for (const key of ["customIconUrl", "appIconDataUrl"]) {
      if (typeof node[key] === "string" && !iconDataUrl(node[key])) delete node[key];
    }
    for (const [key, child] of Object.entries(node)) {
      // Clipboard / eyedropper / scratchpad never hold icons: skip big blobs.
      if (key === "scratchpad" || key === "eyedropperHistory") continue;
      if (child && typeof child === "object") walk(child, depth + 1);
    }
  };
  walk(config, 0);
  return config;
}

// ─── Secret-looking text (API keys, private keys, JWT) ───────────────────────
const SECRET_TOKEN_RE =
  /\b(sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{20,}|rk_live_[A-Za-z0-9]{20,}|gh[pousr]_[A-Za-z0-9]{24,}|github_pat_[A-Za-z0-9_]{24,}|glpat-[A-Za-z0-9_-]{20,}|xox[baprs]-[A-Za-z0-9-]{20,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{33,})\b/;
const PRIVATE_KEY_BLOCK_RE = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/;
const SINGLE_JWT_RE = /^(Bearer\s+)?eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}$/;
const EMBEDDED_JWT_RE = /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{16,}/;

function isLikelySecretText(rawText) {
  const s = String(rawText || "").trim();
  if (!s || s.length < 16) return false;
  if (PRIVATE_KEY_BLOCK_RE.test(s)) return true;
  if (SECRET_TOKEN_RE.test(s)) return true;
  if (!s.includes("\n") && s.length <= 2400 && SINGLE_JWT_RE.test(s)) return true;
  return false;
}

/** True when any string inside `value` (deep) looks like a secret, JWTs included. */
function containsSecretText(value, depth = 0) {
  if (depth > 12 || value === null || value === undefined) return false;
  if (typeof value === "string") return isLikelySecretText(value) || EMBEDDED_JWT_RE.test(value);
  if (Array.isArray(value)) return value.some((v) => containsSecretText(v, depth + 1));
  if (typeof value === "object") return Object.values(value).some((v) => containsSecretText(v, depth + 1));
  return false;
}

// ─── Sensitive actions: fingerprints ─────────────────────────────────────────

function sha(parts) {
  return crypto.createHash("sha256").update(JSON.stringify(parts)).digest("hex").slice(0, 40);
}

function resolvedUrlTarget(target) {
  const t = String(target || "").trim();
  // Same rule as launchTarget in main.cjs: no scheme (or host:port) → https.
  return /^[a-z][a-z0-9+.-]*:(?!\d)/i.test(t) ? t : "https://" + t;
}

/**
 * Describes what a single action can launch, or null when it is harmless.
 * Sensitive: anything that starts a program, a command line or a non-web URL,
 * opens an arbitrary file, or types text containing a line break or the {enter}
 * token (which runs a command when the focused window is a terminal).
 */
function describeSensitiveAction(action) {
  if (!isObj(action)) return null;
  if (action.type === "open_target") {
    const kind = action.targetKind || "app";
    const target = String(action.target || "").trim();
    if (!target || kind === "special_folder") return null;
    if (kind === "url" && /^(https?:\/\/|mailto:)/i.test(resolvedUrlTarget(target))) return null;
    const args = action.args ? String(action.args).trim() : "";
    return {
      fp: sha(["open_target", kind, target, args, !!action.showTerminal]),
      kind,
      detail: args ? `${target} ${args}` : target,
    };
  }
  if (action.type === "selection_action" && typeof action.filePath === "string" && action.filePath.trim()) {
    return {
      fp: sha(["selection_action", String(action.operation || ""), action.filePath]),
      kind: "file",
      detail: action.filePath,
    };
  }
  if (action.type === "text_snippet" && /[\r\n]|\{enter\}/i.test(String(action.text || ""))) {
    return { fp: sha(["text_snippet", String(action.text)]), kind: "text", detail: String(action.text) };
  }
  return null;
}

/** Every macro is sensitive: a key sequence can open a shell and type into it. */
function describeMacro(macro) {
  if (!isObj(macro) || !Array.isArray(macro.steps)) return null;
  const steps = macro.steps.map(sanitizeMacroStep).filter(Boolean).map(({ id, ...rest }) => rest);
  if (steps.length === 0) return null;
  const lines = [];
  for (const s of steps) {
    if (s.type === "launch") lines.push(`${s.targetKind || "file"}: ${s.target || ""}${s.args ? " " + s.args : ""}`);
    else if (s.type === "text") lines.push(`text: ${s.text || ""}`);
    else if (s.type === "chord") lines.push(`keys: ${(s.keys || []).join("+")}`);
    else if (s.type === "key_tap" || s.type === "key_down") lines.push(`key: ${s.key || s.vk || ""}`);
  }
  return {
    fp: sha(["macro", steps, String(macro.playbackMode || "once"), Number(macro.repeatCount) || 1]),
    kind: "macro",
    detail: `${String(macro.name || macro.id || "Macro")} — ${lines.slice(0, 40).join(" · ")}`,
  };
}

function walkActions(action, visit, depth = 0) {
  if (!isObj(action) || depth > MAX_NESTING + 2) return;
  visit(action);
  if (action.type === "sub_wheel" && Array.isArray(action.slices)) {
    for (const s of action.slices) walkSlice(s, visit, depth + 1);
  }
}
function walkSlice(slice, visit, depth = 0) {
  if (!isObj(slice) || depth > MAX_NESTING + 2) return;
  walkActions(slice.action, visit, depth);
  if (isObj(slice.pushPast) && Array.isArray(slice.pushPast.items)) {
    for (const item of slice.pushPast.items) walkSlice(item, visit, depth + 1);
  }
}

/** Lists every sensitive item of a config-like object: [{ fp, kind, detail }]. */
function collectSensitive(config) {
  const found = new Map();
  const add = (d) => {
    if (d && !found.has(d.fp)) found.set(d.fp, d);
  };
  const visit = (action) => add(describeSensitiveAction(action));
  if (!isObj(config)) return [];
  for (const prof of Array.isArray(config.profiles) ? config.profiles : []) {
    if (!isObj(prof)) continue;
    for (const ring of [prof.ring1, prof.ring2, prof.stashedRing1]) {
      if (Array.isArray(ring)) for (const s of ring) walkSlice(s, visit);
    }
    if (isObj(prof.mouseButtons)) {
      for (const a of Object.values(prof.mouseButtons)) walkActions(a, visit);
    }
  }
  if (isObj(config.settings)) {
    for (const key of ["tapAction", "thumbChordLeftAction", "thumbChordMiddleAction"]) {
      walkActions(config.settings[key], visit);
    }
  }
  for (const macro of Array.isArray(config.macros) ? config.macros : []) add(describeMacro(macro));
  // Snippets are typed with the same sink as a text_snippet slice (the Studio
  // sends { type: "text_snippet", text: body }), so the same fingerprint: a body
  // with a line break or {enter} that came from a file or the cloud is held.
  for (const sn of Array.isArray(config.snippets) ? config.snippets : []) {
    if (isObj(sn) && typeof sn.body === "string") visit({ type: "text_snippet", text: sn.body });
  }
  return Array.from(found.values());
}

module.exports = {
  MAX_PROFILES,
  sanitizeAction,
  sanitizeSlice,
  sanitizeSlices,
  sanitizeProfile,
  sanitizeMacro,
  sanitizeMacros,
  sanitizeSnippets,
  sanitizeImportedSettings,
  sanitizeImportedConfig,
  describeSensitiveAction,
  describeMacro,
  collectSensitive,
  isLikelySecretText,
  containsSecretText,
  stripUnsafeIconUrls,
};
