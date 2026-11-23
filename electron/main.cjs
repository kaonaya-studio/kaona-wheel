const {
  app,
  BrowserWindow,
  ipcMain,
  screen,
  Tray,
  Menu,
  nativeImage,
  shell,
  clipboard,
  dialog,
  globalShortcut,
  powerMonitor,
  safeStorage,
  ClipboardItem,
} = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");
const https = require("https");
const crypto = require("crypto");
const { promisify } = require("util");
const { spawn, execFile } = require("child_process");
const execFileAsync = promisify(execFile);
const { DEFAULT_CONFIG } = require("./default-config.cjs");
const configGuard = require("./config-guard.cjs");
const localSecrets = require("./local-secrets.cjs");
const { createClipboardApi } = require("./clipboard-async.cjs");
// Promise-based clipboard (Electron 44+ API, old API as fallback): see clipboard-async.cjs
const clip = createClipboardApi({ clipboard, nativeImage, ClipboardItem });

const KAONA_OS_ORIGIN = "https://os.lucasmoreau.fr";
const KAONA_BUG_REPORT_ENDPOINT = "https://os.lucasmoreau.fr/api/kaona-os/bug-report";
const KAONA_RELEASES_ENDPOINT = "https://os.lucasmoreau.fr/api/kaona-os/releases";
const KAONA_UPDATER_CHECK_ENDPOINT = "https://kaona-api.lucasmoreau.fr/v1/updates/wheel/check";
const { inspectLogiOptionsAndKaonaSpeech } = require("./logi-importer.cjs");
const { createKaonaCloudSync } = require("./kaona-sync.cjs");
const {
  setExtraCapturePaths,
  resolveDeepLTargetLang,
  triggerKaonaCapture,
  refreshRecentCapturesAsync,
  refreshRecentDownloadsAsync,
  hydrateDynamicSlices,
  buildDropFileSlices,
  detectSelectionContextHint,
  executeAiAgentCommand,
  executeCreativeCommand,
  executeSelectionAction,
  executeJogStep,
} = require("./integrations-engine.cjs");

app.setName("Kaona Wheel");
if (process.platform === "win32") {
  app.setAppUserModelId("fr.lucasmoreau.kaona.wheel");
}
// Memory savings that keep Chromium's process boundaries intact. The GPU,
// network and audio services stay in their own sandboxed processes and site
// isolation stays on: do not re-add in-process-gpu, NetworkServiceInProcess2,
// AudioServiceOutOfProcess or disable-site-isolation-trials here.
app.commandLine.appendSwitch("disable-features", "SpareRendererForSitePerProcess,WinUseBrowserSpellChecker");
// The three windows load the same local app, so one shared renderer loses no isolation.
app.commandLine.appendSwitch("renderer-process-limit", "1");

// The dev server is only ever loaded from a source checkout, never by an installed build.
const isDev = !app.isPackaged && process.argv.includes("--dev");
const ROOT_DIR = path.resolve(__dirname, "..");
const DEV_SERVER_ORIGIN = "http://127.0.0.1:5189";
const APP_INDEX_HTML = path.join(ROOT_DIR, "dist", "index.html");

/** True when `rawUrl` is this application's own page (dev server or dist/index.html). */
function isAppPageUrl(rawUrl) {
  try {
    const parsed = new URL(String(rawUrl || ""));
    if (isDev) return parsed.origin === DEV_SERVER_ORIGIN;
    if (parsed.protocol !== "file:") return false;
    const a = path.resolve(require("url").fileURLToPath(parsed));
    const b = path.resolve(APP_INDEX_HTML);
    return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

// No window may leave the app's own page, open another window or embed a
// webview: the preload API (executeAction, runMacro…) must never be reachable
// from a foreign document.
app.on("web-contents-created", (_event, contents) => {
  contents.on("will-navigate", (event, url) => {
    if (!isAppPageUrl(url)) event.preventDefault();
  });
  contents.on("will-redirect", (event, url) => {
    if (!isAppPageUrl(url)) event.preventDefault();
  });
  contents.on("will-attach-webview", (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: "deny" }));
});

// Second line of defence: every IPC handler refuses a caller that is not the
// app's own page.
function isTrustedIpcSender(event) {
  try {
    const frame = event.senderFrame;
    return isAppPageUrl(frame ? frame.url : event.sender.getURL());
  } catch {
    return false;
  }
}
const rawIpcHandle = ipcMain.handle.bind(ipcMain);
const rawIpcOn = ipcMain.on.bind(ipcMain);
ipcMain.handle = (channel, listener) =>
  rawIpcHandle(channel, (event, ...args) => {
    if (!isTrustedIpcSender(event)) throw new Error("Untrusted IPC sender");
    return listener(event, ...args);
  });
ipcMain.on = (channel, listener) =>
  rawIpcOn(channel, (event, ...args) => {
    if (!isTrustedIpcSender(event)) return;
    listener(event, ...args);
  });
const APP_STARTED_AT = new Date().toISOString();
const APP_STARTED_AT_MS = Date.now();
const APP_BOOT_VERSION = (() => {
  try {
    return JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version || "2.5.7";
  } catch {
    return "2.5.7";
  }
})();

let studioWindow = null;
let overlayWindow = null;
let shelfWindow = null;
let shelfCollapsed = false;
const shelfDragIconCache = new Map();
const shelfThumbCache = new Map();
let overlayHideTimer = null;
let tray = null;
let isQuitting = false;
let hookProc = null;
let daemonReady = false;
let hookStdoutBuffer = "";
let pendingRequests = new Map();
let daemonWatchdogTimer = null;

function performCleanRelaunch() {
  try {
    isQuitting = true;
    closeShelfWindow();
    if (clipboardTimer) clearInterval(clipboardTimer);
    if (mediaPollTimer) clearInterval(mediaPollTimer);
    if (daemonWatchdogTimer) clearInterval(daemonWatchdogTimer);
  if (lanShareServer) {
    try {
      lanShareServer.close();
    } catch {}
    lanShareServer = null;
  }
    if (hookProc && !hookProc.killed) {
      try {
        hookProc.kill();
      } catch {}
    }
    try {
      app.releaseSingleInstanceLock();
    } catch {}
    app.relaunch();
    setTimeout(() => app.exit(0), 60);
  } catch {}
}

function hasNewerDiskBuild() {
  try {
    const pkgPath = path.join(ROOT_DIR, "package.json");
    if (fs.existsSync(pkgPath)) {
      const diskVer = JSON.parse(fs.readFileSync(pkgPath, "utf8")).version;
      if (diskVer && diskVer !== APP_BOOT_VERSION) return true;
    }
    const asarPath = path.join(process.resourcesPath || "", "app.asar");
    const statTarget = app.isPackaged && fs.existsSync(asarPath) ? asarPath : __filename;
    const mainMtime = fs.statSync(statTarget).mtimeMs;
    if (mainMtime > APP_STARTED_AT_MS + 2000) return true;
  } catch {}
  return false;
}

// Live runtime states
let currentConfig = null;
let clipboardItems = [];
let lastClipFingerprint = "";
let clipboardTimer = null;
let mediaPollTimer = null;
let pomodoroTimer = null;
let cachedInstalledApps = null;
let suppressClipboardWatchUntil = 0;
let kaonaCloudSync = null;
let suppressCloudMark = false;
let lanShareServer = null;
let lanSharePort = 0;
const lanSharedFiles = new Map();
let lastUipiToastAt = 0;
const MACRO_RECORD_MAX_MS = 60 * 1000;
let macroRecordTimer = null;
let lastListedPortPids = new Set();

let liveState = {
  isAdmin: false,
  audio: { volume: 50, muted: false, micMuted: false },
  audioDevices: { outputs: [], inputs: [] },
  audioSessions: [],
  openWindows: [],
  brightness: 80,
  media: { hasSession: false, title: "", artist: "", isPlaying: false, sourceApp: "", thumbnailDataUrl: "" },
  macro: { running: false, macroId: "", mode: "", iteration: 0 },
  pomodoro: { running: false, remainingSec: 25 * 60, totalSec: 25 * 60, label: "Focus 25m" },
  lastForeground: { hwnd: 0, exeName: "", exePath: "", pid: 0, title: "", childExes: [], isElevated: false },
  overlayDisplayBounds: { x: 0, y: 0, width: 1920, height: 1080 },
  overlayScaleFactor: 1,
  overlayRawCursorX: 0,
  overlayRawCursorY: 0,
  overlayOpen: false,
  overlayLocked: false,
  draggedFiles: [],
  logiSync: null,
  keepAwake: false,
  caffeinateProc: null,
};

const exeIconCache = new Map();

// ─── Single Instance Lock ────────────────────────────────────────────────────
const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (hasNewerDiskBuild()) {
      performCleanRelaunch();
      return;
    }
    if (!hookProc || hookProc.killed || hookProc.exitCode !== null) {
      startNativeDaemon();
    } else {
      syncDaemonConfig();
    }
    openOrFocusStudio();
  });
}

// ─── Storage Helpers ─────────────────────────────────────────────────────────
function getDataDir() {
  try {
    const dir = path.join(app.getPath("userData"), "data");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  } catch {
    const dir = path.join(ROOT_DIR, "data");
    fs.mkdirSync(dir, { recursive: true });
    return dir;
  }
}

function getConfigPath() {
  return path.join(getDataDir(), "kaonawheel.config.json");
}

function getClipboardPath() {
  return path.join(getDataDir(), "clipboard-history.json");
}

function getClipboardImagesDir() {
  const dir = path.join(getDataDir(), "clipboard-images");
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch {}
  return dir;
}

let cachedPrivateIntegrations = null;
let cachedPrivateIntegrationsMtime = -1;

function loadPrivateIntegrations() {
  try {
    const p = path.join(getDataDir(), "private-integrations.json");
    if (!fs.existsSync(p)) {
      if (cachedPrivateIntegrations !== null) {
        cachedPrivateIntegrations = {};
        cachedPrivateIntegrationsMtime = 0;
        setExtraCapturePaths([]);
      }
      return cachedPrivateIntegrations || {};
    }
    const st = fs.statSync(p);
    if (cachedPrivateIntegrations && st.mtimeMs === cachedPrivateIntegrationsMtime) {
      return cachedPrivateIntegrations;
    }
    const parsed = JSON.parse(fs.readFileSync(p, "utf8"));
    cachedPrivateIntegrations = parsed && typeof parsed === "object" ? parsed : {};
    cachedPrivateIntegrationsMtime = st.mtimeMs;
    const capPaths =
      cachedPrivateIntegrations.extraAppPaths &&
      Array.isArray(cachedPrivateIntegrations.extraAppPaths["kaona-capture"])
        ? cachedPrivateIntegrations.extraAppPaths["kaona-capture"]
        : [];
    setExtraCapturePaths(capPaths);
    return cachedPrivateIntegrations;
  } catch {
    return cachedPrivateIntegrations || {};
  }
}

function resolveRemoteBoard(priv, rawTarget) {
  const rn = priv && priv.remoteNotes;
  if (!rn || !rn.sshHost || !rn.boards || typeof rn.boards !== "object") {
    return null;
  }
  const entries = Object.entries(rn.boards).map(([key, b]) => ({
    ...(b || {}),
    id: (b && b.id) || key,
  }));
  if (entries.length === 0) return null;
  const targetStr = String(rawTarget || "").trim().toLowerCase();
  if (targetStr) {
    const matched = entries.find(
      (b) =>
        String(b.id).toLowerCase() === targetStr ||
        (Array.isArray(b.legacyAliases) &&
          b.legacyAliases.some((al) => String(al).toLowerCase() === targetStr))
    );
    if (matched) return matched;
  }
  return entries[0];
}

function buildIntegrationsRuntimeOpts() {
  const priv = loadPrivateIntegrations();
  const locale = resolveEffectiveLocale(
    currentConfig && currentConfig.settings && currentConfig.settings.language
  );
  const scpPeer = priv && priv.scpPeer && priv.scpPeer.scpTarget ? priv.scpPeer : null;
  const rn = priv && priv.remoteNotes;
  const remoteBoards =
    rn && rn.sshHost && rn.boards && typeof rn.boards === "object"
      ? Object.entries(rn.boards)
          .slice(0, 2)
          .map(([key, b]) => ({
            id: (b && b.id) || key,
            shortLabel: (b && (b.shortLabel || b.title)) || key,
            title: (b && b.title) || key,
            url: (b && b.url) || "",
          }))
      : [];
  return {
    locale,
    hasScpPeer: !!scpPeer,
    scpPeerLabel: scpPeer ? scpPeer.shortLabel || scpPeer.alias || "SSH Peer" : "",
    remoteBoards,
  };
}

function msgLocale(frText, enText) {
  const loc = resolveEffectiveLocale(
    currentConfig && currentConfig.settings && currentConfig.settings.language
  );
  return loc === "fr" ? frText : enText;
}

// ─── Elevation (Windows) ─────────────────────────────────────────────────────
// Read once from the process token, independently of the native daemon, so a
// launch made before the daemon answers is not mistaken for a standard one.
const WINDOWS_SYSTEM32 = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
let processElevatedPromise = null;
let processElevatedSnapshot = false;
function isProcessElevated() {
  if (process.platform !== "win32") return Promise.resolve(false);
  if (!processElevatedPromise) {
    processElevatedPromise = execFileAsync(path.join(WINDOWS_SYSTEM32, "whoami.exe"), ["/groups"], {
      windowsHide: true,
      timeout: 8000,
    })
      .then(({ stdout }) => /S-1-16-12288|S-1-16-16384/.test(String(stdout)))
      .catch(() => !!liveState.isAdmin)
      .then((elevated) => {
        processElevatedSnapshot = elevated;
        return elevated;
      });
  }
  return processElevatedPromise;
}

function maybeWarnUipiBlockedInput() {
  if (
    process.platform === "win32" &&
    !liveState.isAdmin &&
    liveState.lastForeground &&
    liveState.lastForeground.isElevated
  ) {
    const now = Date.now();
    if (now - lastUipiToastAt > 8000) {
      lastUipiToastAt = now;
      broadcast("toast:notify", {
        label: msgLocale(
          "Fenêtre Administrateur active · Relancez Kaona Wheel en Admin (Paramètres)",
          "Administrator window active · Relaunch Kaona Wheel as Admin in Settings"
        ),
        icon: "Shield",
      });
    }
  }
}

function deepMergeConfig(saved, opts = {}) {
  if (!saved || typeof saved !== "object") {
    return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  }
  if (saved.version === "1.0.0") {
    const fresh = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    fresh.settings.theme = (saved.settings && saved.settings.theme) || fresh.settings.theme;
    fresh.settings.launchAtStartup = !!(saved.settings && saved.settings.launchAtStartup);
    fresh.eyedropperHistory = Array.isArray(saved.eyedropperHistory) ? saved.eyedropperHistory : [];
    return fresh;
  }
  const base = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
  const isRuntimeSave = !!opts.isRuntimeSave;

  const deletedSet = new Set(
    Array.isArray(saved.deletedProfileIds)
      ? saved.deletedProfileIds.filter((id) => id && id !== "global")
      : []
  );

  let mergedProfiles =
    Array.isArray(saved.profiles) && saved.profiles.length > 0
      ? JSON.parse(JSON.stringify(saved.profiles))
      : base.profiles;

  if (isRuntimeSave) {
    // When user saves config at runtime (e.g. after deleting a per-software profile!),
    // ALWAYS strip any profile marked in deletedSet, NEVER re-inject missing builtin profiles,
    // and record any removed builtin IDs in deletedSet!
    mergedProfiles = mergedProfiles.filter(
      (p) => p && (p.isDefault || p.id === "global" || !deletedSet.has(p.id))
    );
    const currentIds = new Set(mergedProfiles.map((p) => p && p.id));
    for (const bp of base.profiles) {
      if (bp && bp.id !== "global" && !bp.isDefault && !currentIds.has(bp.id)) {
        deletedSet.add(bp.id);
      }
    }
    // Guarantee the default Global profile always exists so the wheel always has a fallback
    if (!mergedProfiles.some((p) => p && (p.isDefault || p.id === "global"))) {
      mergedProfiles.unshift(base.profiles[0]);
    }
  } else {
    // On cold boot only: remove any profile explicitly marked deleted, and only inject genuinely new builtins
    mergedProfiles = mergedProfiles.filter((p) => p && (p.isDefault || p.id === "global" || !deletedSet.has(p.id)));
    const existingProfileIds = new Set(mergedProfiles.map((p) => p && p.id));
    const newBuiltins = base.profiles
      .filter((bp) => bp && !existingProfileIds.has(bp.id) && !deletedSet.has(bp.id))
      .map((bp) => ({
        ...bp,
        enabled: bp.isDefault || bp.id === "global" ? true : false,
      }));
    if (newBuiltins.length > 0) {
      const globalIdx = mergedProfiles.findIndex((p) => p && (p.isDefault || p.id === "global"));
      const insertAt = globalIdx >= 0 ? globalIdx + 1 : 0;
      mergedProfiles.splice(insertAt, 0, ...newBuiltins);
    }
  }

  // Upgrade v1.1.x / v1.2.0 Global profile with Bluetooth Swipe Right, Open Windows Fan & Ring 2 dynamic slices
  if (saved.version === "1.1.0" || saved.version === "1.1.1" || saved.version === "1.2.0") {
    const gSaved = mergedProfiles.find((p) => p && (p.isDefault || p.id === "global"));
    const gBase = base.profiles.find((p) => p && p.id === "global");
    if (gSaved && gBase) {
      if (Array.isArray(gSaved.ring1)) {
        const upIdx = gSaved.ring1.findIndex((s) => s && s.id === "g-r1-up");
        if (upIdx >= 0 && gBase.ring1[0]) {
          gSaved.ring1[upIdx] = gBase.ring1[0];
        }
        const rightIdx = gSaved.ring1.findIndex((s) => s && s.id === "g-r1-right");
        if (rightIdx >= 0 && gBase.ring1[2]) {
          gSaved.ring1[rightIdx] = gBase.ring1[2];
        }
        const swIdx = gSaved.ring1.findIndex((s) => s && s.id === "g-r1-sw");
        if (swIdx >= 0 && gBase.ring1[5]) {
          gSaved.ring1[swIdx] = gBase.ring1[5];
        }
      }
      gSaved.ring2 = gBase.ring2;
    }
    if (saved.settings && saved.settings.flickMaxMs === 140) {
      saved.settings.flickMaxMs = 260;
    }
  }

  // Upgrade v1.6.0 or earlier Global Ring 2 bottom slice (g-r2-4 Luminosité) to native SunsetScreen Toggle + Arc Slider
  for (const prof of mergedProfiles) {
    if (!prof || !Array.isArray(prof.ring2)) continue;
    for (const sl of prof.ring2) {
      if (
        sl &&
        (sl.id === "g-r2-4" || sl.label === "Luminosité") &&
        sl.action &&
        sl.action.type === "tool_open" &&
        sl.action.tool === "snapper"
      ) {
        sl.action = { type: "system_action", actionId: "sunset_toggle" };
        sl.subtitle = "SunsetScreen · Arc 10–100%";
        if (sl.pushPast && sl.pushPast.mode === "arc_slider") {
          sl.pushPast.label = "Luminosité SunsetScreen";
        }
      }
    }
  }

  // Upgrade Explorer Téléchargements slice (e-6) with Recent Downloads dynamic sub-fan when unset
  for (const prof of mergedProfiles) {
    if (!prof || prof.id !== "explorer" || !Array.isArray(prof.ring1)) continue;
    for (const sl of prof.ring1) {
      if (sl && sl.id === "e-6" && !sl.pushPast) {
        sl.pushPast = {
          mode: "dynamic_sub_fan",
          dynamicKind: "recent_downloads",
          label: "Derniers Téléchargements",
        };
      }
    }
  }

  let mergedMacros = Array.isArray(saved.macros) ? [...saved.macros] : [...base.macros];
  if (!isRuntimeSave) {
    const existingMacroIds = new Set(mergedMacros.map((m) => m && m.id));
    for (const bm of base.macros) {
      if (bm && !existingMacroIds.has(bm.id)) {
        mergedMacros.unshift(bm);
      }
    }
  }

  const finalProfileIds = new Set(mergedProfiles.map((p) => p && p.id));
  const rawOverride = saved.settings ? saved.settings.manualProfileOverride : null;
  const validOverride = rawOverride && finalProfileIds.has(rawOverride) ? rawOverride : null;

  const savedTrig = saved.settings && saved.settings.trigger;
  const mergedTrigger = savedTrig
    ? {
        kind: savedTrig.kind || "key",
        mouseButton: savedTrig.mouseButton || "Mouse5",
        key: savedTrig.key || "F14",
        vk: typeof savedTrig.vk === "number" ? savedTrig.vk : 125,
        ctrl: !!savedTrig.ctrl,
        alt: !!savedTrig.alt,
        shift: !!savedTrig.shift,
        win: !!savedTrig.win,
        label: savedTrig.label || savedTrig.key || "F14",
      }
    : { ...base.settings.trigger };

  const savedSec = saved.settings && saved.settings.secondaryTrigger;
  const mergedSecondary = savedSec
    ? {
        enabled: Boolean(savedSec.enabled),
        kind: savedSec.kind || "key",
        mouseButton: savedSec.mouseButton || "Mouse5",
        key: savedSec.key || "Space",
        vk: typeof savedSec.vk === "number" ? savedSec.vk : 32,
        ctrl: !!savedSec.ctrl,
        alt: !!savedSec.alt,
        shift: !!savedSec.shift,
        win: !!savedSec.win,
        label: savedSec.label || "Alt + Space",
      }
    : { ...base.settings.secondaryTrigger };

  const mergedSettings = {
    ...base.settings,
    ...(saved.settings || {}),
    appProfilesEnabled:
      typeof (saved.settings && saved.settings.appProfilesEnabled) === "boolean"
        ? saved.settings.appProfilesEnabled
        : false,
    manualProfileOverride: validOverride,
    excludedExes: Array.isArray(saved.settings && saved.settings.excludedExes)
      ? saved.settings.excludedExes.filter((x) => typeof x === "string" && x.trim())
      : [],
    trigger: mergedTrigger,
    secondaryTrigger: mergedSecondary,
    tapAction: (saved.settings && saved.settings.tapAction) || base.settings.tapAction,
    mouseDpiPresets:
      Array.isArray(saved.settings && saved.settings.mouseDpiPresets) &&
      saved.settings.mouseDpiPresets.length > 0
        ? saved.settings.mouseDpiPresets
        : base.settings.mouseDpiPresets,
    activeMouseDpiPresetId:
      (saved.settings && saved.settings.activeMouseDpiPresetId) || base.settings.activeMouseDpiPresetId,
  };
  if (!isRuntimeSave && saved.version !== DEFAULT_CONFIG.version) {
    if (!mergedSettings.tapMaxMs || mergedSettings.tapMaxMs <= 200) {
      mergedSettings.tapMaxMs = 380;
    }
    if (!mergedSettings.tapMaxMovePx || mergedSettings.tapMaxMovePx <= 20) {
      mergedSettings.tapMaxMovePx = 24;
    }
  }

  return {
    ...base,
    ...saved,
    version: DEFAULT_CONFIG.version,
    settings: mergedSettings,
    profiles: mergedProfiles,
    deletedProfileIds: Array.from(deletedSet),
    snippets:
      Array.isArray(saved.snippets) && saved.snippets.length > 0
        ? saved.snippets
        : base.snippets || [],
    macros: mergedMacros,
    scratchpad: saved.scratchpad || base.scratchpad,
    eyedropperHistory: Array.isArray(saved.eyedropperHistory)
      ? saved.eyedropperHistory
      : base.eyedropperHistory,
  };
}

const MAX_IMPORT_FILE_BYTES = 8 * 1024 * 1024;
function readImportedJsonFile(filePath) {
  const stat = fs.statSync(filePath);
  if (!stat.isFile() || stat.size > MAX_IMPORT_FILE_BYTES) {
    throw new Error(msgLocale("Fichier trop volumineux ou illisible.", "File too large or unreadable."));
  }
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function loadConfig() {
  try {
    const p = getConfigPath();
    if (fs.existsSync(p)) {
      const raw = JSON.parse(fs.readFileSync(p, "utf8"));
      return deepMergeConfig(raw);
    }
  } catch (err) {
    console.error("[Kaona Wheel] Failed to load config:", err);
  }
  return JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

function persistConfig() {
  try {
    fs.writeFileSync(getConfigPath(), JSON.stringify(currentConfig, null, 2), "utf8");
    if (kaonaCloudSync && !suppressCloudMark) {
      kaonaCloudSync.markLocalConfigChanged(currentConfig);
    }
  } catch (err) {
    console.error("[Kaona Wheel] Failed to save config:", err);
  }
}

// ─── Approval of actions that came from a file or from the cloud ─────────────
// Fingerprints of imported/synced actions able to run a program, a command or
// typed keystrokes. Stored on this device only (never exported nor synced);
// each one is confirmed by the user, command shown in clear, before its first
// execution.
let pendingApprovals = null;
const approvalPromptsInFlight = new Set();

function getPendingApprovalsPath() {
  return path.join(getDataDir(), "pending-approvals.json");
}

function getPendingApprovals() {
  if (pendingApprovals) return pendingApprovals;
  pendingApprovals = new Set();
  try {
    const parsed = JSON.parse(fs.readFileSync(getPendingApprovalsPath(), "utf8"));
    if (Array.isArray(parsed)) {
      for (const fp of parsed) if (typeof fp === "string") pendingApprovals.add(fp);
    }
  } catch {}
  return pendingApprovals;
}

function persistPendingApprovals() {
  try {
    fs.writeFileSync(getPendingApprovalsPath(), JSON.stringify(Array.from(getPendingApprovals())), "utf8");
  } catch (err) {
    console.error("[Kaona Wheel] Failed to save pending approvals:", err);
  }
}

/** Fingerprints the user already runs on this device (present locally and not pending). */
function getLocallyTrustedFingerprints() {
  const pending = getPendingApprovals();
  const trusted = new Set();
  for (const item of configGuard.collectSensitive(currentConfig)) {
    if (!pending.has(item.fp)) trusted.add(item.fp);
  }
  return trusted;
}

/** Sensitive items of `incoming` that this device has never run. */
function listUntrustedSensitive(incoming, trusted) {
  return configGuard.collectSensitive(incoming).filter((item) => !trusted.has(item.fp));
}

function quarantineSensitive(items) {
  if (!items || items.length === 0) return;
  const pending = getPendingApprovals();
  for (const item of items) pending.add(item.fp);
  persistPendingApprovals();
}

/** The user explicitly allowed these items (import of their own file). */
function releaseSensitive(items) {
  const pending = getPendingApprovals();
  let changed = false;
  for (const item of items || []) changed = pending.delete(item.fp) || changed;
  if (changed) persistPendingApprovals();
}

function sensitiveKindLabel(kind) {
  switch (kind) {
    case "cli":
      return msgLocale("Commande", "Command");
    case "app":
      return msgLocale("Programme", "Program");
    case "url":
      return msgLocale("Lien", "Link");
    case "text":
      return msgLocale("Texte tapé", "Typed text");
    case "macro":
      return "Macro";
    default:
      return msgLocale("Fichier", "File");
  }
}

/**
 * Gate placed in front of every sink. Resolves true when the item may run:
 * it is not pending, or the user approves it now. A second trigger while the
 * prompt is open is refused instead of being queued.
 */
async function ensureSensitiveApproved(descriptor) {
  if (!descriptor) return true;
  const pending = getPendingApprovals();
  if (!pending.has(descriptor.fp)) return true;
  if (approvalPromptsInFlight.has(descriptor.fp)) return false;
  approvalPromptsInFlight.add(descriptor.fp);
  try {
    const res = await dialog.showMessageBox({
      type: "warning",
      title: "Kaona Wheel",
      message: msgLocale(
        "Cette action vient d'un fichier importé ou de la synchronisation. L'autoriser sur cet appareil ?",
        "This action comes from an imported file or from sync. Allow it on this device?"
      ),
      detail: `${sensitiveKindLabel(descriptor.kind)} :\n\n${descriptor.detail}`,
      buttons: [
        msgLocale("Ne pas exécuter", "Do not run"),
        msgLocale("Autoriser et exécuter", "Allow and run"),
      ],
      defaultId: 0,
      cancelId: 0,
      noLink: true,
    });
    if (res.response !== 1) return false;
    pending.delete(descriptor.fp);
    persistPendingApprovals();
    return true;
  } catch {
    return false;
  } finally {
    approvalPromptsInFlight.delete(descriptor.fp);
  }
}

/**
 * Shown before an import is applied when the file carries actions this device
 * has never run. Returns "cancel" | "ask" | "trust".
 */
async function confirmImportOfSensitive(items, summaryLine) {
  const shown = items.slice(0, 12).map((item) => {
    const text = item.detail.replace(/\s+/g, " ");
    return `• ${sensitiveKindLabel(item.kind)} : ${text.length > 160 ? text.slice(0, 160) + "…" : text}`;
  });
  if (items.length > shown.length) {
    shown.push(msgLocale(`… et ${items.length - shown.length} autres`, `… and ${items.length - shown.length} more`));
  }
  const options = {
    type: "warning",
    title: "Kaona Wheel",
    message: summaryLine,
    detail:
      msgLocale(
        `Ce fichier contient ${items.length} action(s) qui lancent un programme, une commande ou une macro :`,
        `This file contains ${items.length} action(s) that launch a program, a command or a macro:`
      ) +
      "\n\n" +
      shown.join("\n") +
      "\n\n" +
      msgLocale(
        "N'autorisez tout que si ce fichier vient de vous.",
        "Only allow everything if this file is your own."
      ),
    buttons: [
      msgLocale("Annuler", "Cancel"),
      msgLocale("Importer, demander à la première utilisation", "Import, ask on first use"),
      msgLocale("Importer et tout autoriser", "Import and allow everything"),
    ],
    defaultId: 1,
    cancelId: 0,
    noLink: true,
  };
  const res =
    studioWindow && !studioWindow.isDestroyed()
      ? await dialog.showMessageBox(studioWindow, options)
      : await dialog.showMessageBox(options);
  return res.response === 2 ? "trust" : res.response === 1 ? "ask" : "cancel";
}

// Unpinned clipboard entries are forgotten after this long; pinned ones stay.
const CLIPBOARD_RETENTION_MS = 24 * 60 * 60 * 1000;

function dropExpiredClipboardItems(items) {
  const cutoff = Date.now() - CLIPBOARD_RETENTION_MS;
  return items.filter((it) => {
    if (!it || typeof it !== "object") return false;
    if (it.pinned) return true;
    const at = Date.parse(it.copiedAt || "");
    return Number.isFinite(at) && at >= cutoff;
  });
}

// The history is decrypted asynchronously at startup. Until it is loaded,
// nothing may be written to its file, or the saved history would be replaced
// by an empty or partial list.
let clipboardHistoryLoaded = false;

async function loadClipboardHistory() {
  // Encrypted with safeStorage when available (see local-secrets.cjs); a
  // legacy clear-text file is read once and rewritten encrypted.
  const read = await localSecrets.readSealedJsonFile(getClipboardPath(), safeStorage);
  if (!read || !Array.isArray(read.value)) return { items: [], rewrite: false };
  const items = dropExpiredClipboardItems(read.value.slice(0, 60));
  return { items, rewrite: read.needsRewrite || items.length !== read.value.length };
}

function persistClipboardHistory() {
  if (!clipboardHistoryLoaded) return;
  try {
    localSecrets.writeSealedJsonFile(getClipboardPath(), clipboardItems.slice(0, 60), safeStorage);
  } catch {}
}

/** Full-resolution clipboard images are stored encrypted too (sealed bytes, .png name kept). */
async function readClipboardImageFile(imagePath) {
  try {
    const bytes = await localSecrets.openBytes(fs.readFileSync(imagePath), safeStorage);
    if (!bytes) return null;
    const img = nativeImage.createFromBuffer(bytes);
    return img && !img.isEmpty() ? img : null;
  } catch {
    return null;
  }
}

async function sealLegacyClipboardImages() {
  if (!(await localSecrets.canEncrypt(safeStorage))) return;
  for (const it of clipboardItems) {
    if (!it || !it.imagePath) continue;
    try {
      const raw = fs.readFileSync(it.imagePath);
      if (!localSecrets.isSealedBytes(raw)) {
        fs.writeFileSync(it.imagePath, await localSecrets.sealBytes(raw, safeStorage), { mode: 0o600 });
      }
    } catch {}
  }
}

// ─── Perceptual sRGB -> Oklab -> OKLCH Color Math ────────────────────────────
function rgbToOklch(r, g, b) {
  const toLinear = (c) => {
    const v = c / 255;
    return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4);
  };
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);

  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);

  const L = 0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s;
  const a = 1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s;
  const bVal = 0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s;

  const C = Math.sqrt(a * a + bVal * bVal);
  let H = (Math.atan2(bVal, a) * 180) / Math.PI;
  if (H < 0) H += 360;

  const lPct = (L * 100).toFixed(1);
  const cStr = C.toFixed(3);
  const hStr = C < 0.0005 ? "0" : H.toFixed(1);
  return `oklch(${lPct}% ${cStr} ${hStr})`;
}

const terminalChildCache = new Map();

function normalizeExeToken(raw) {
  let s = String(raw || "").trim().toLowerCase();
  if (!s) return "";
  const slashIdx = Math.max(s.lastIndexOf("/"), s.lastIndexOf("\\"));
  if (slashIdx >= 0) s = s.slice(slashIdx + 1);
  if (s.endsWith(".exe")) s = s.slice(0, -4);
  if (s.endsWith(".app")) s = s.slice(0, -4);
  return s.trim();
}

function isTerminalForegroundExe(rawExe) {
  const tok = normalizeExeToken(rawExe);
  return /^(windowsterminal|openconsole|powershell|pwsh|cmd|wezterm|wezterm-gui|iterm2|terminal|ghostty|warp|gnome-terminal|gnome-terminal-server|kitty|alacritty|konsole|tilix)$/.test(
    tok
  );
}

const CROSS_PLATFORM_EXE_GROUPS = [
  ["explorer", "finder", "nautilus", "org.gnome.nautilus", "dolphin", "thunar", "nemo"],
  ["chrome", "google chrome", "google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "safari", "brave", "brave browser", "brave-browser"],
  ["code", "visual studio code", "code - oss", "codium"],
  ["resolve", "davinci resolve"],
  ["photoshop", "adobe photoshop", "adobe photoshop 2024", "adobe photoshop 2025", "adobe photoshop 2026"],
  ["premiere pro", "adobe premiere pro"],
  ["afterfx", "adobe after effects"],
  ["lightroom", "adobe lightroom classic"],
];

function exeTokensMatch(fgToken, patternRaw) {
  if (!fgToken) return false;
  const pat = normalizeExeToken(patternRaw);
  if (!pat) return false;
  if (fgToken === pat) return true;
  for (const grp of CROSS_PLATFORM_EXE_GROUPS) {
    if (grp.includes(pat) && grp.includes(fgToken)) return true;
  }
  return false;
}

// ─── Contextual Profile Resolution (Exe + Sub-Context Child Process + Window Title) ───
function resolveActiveProfile(fgInfo) {
  const profiles = currentConfig.profiles || [];
  const globalProf = profiles.find((p) => p.isDefault || p.id === "global") || profiles[0];

  // Universal Global Mode (default): keep identical wheel gestures across 100% of applications
  if (!currentConfig.settings.appProfilesEnabled) {
    return { active: globalProf, global: globalProf };
  }

  const manualId = currentConfig.settings.manualProfileOverride;
  if (manualId) {
    const manual = profiles.find((p) => p.id === manualId && p.enabled !== false);
    if (manual) return { active: manual, global: globalProf };
  }

  const exeTok = normalizeExeToken(fgInfo && fgInfo.exeName);
  const title = String((fgInfo && fgInfo.title) || "").toLowerCase();
  const childTokens = Array.isArray(fgInfo && fgInfo.childExes)
    ? fgInfo.childExes.map((c) => normalizeExeToken(c)).filter(Boolean)
    : [];

  // Pass 1: Match terminal child processes first (e.g. `claude` or `agy` inside WindowsTerminal / iTerm2 / GNOME Terminal!)
  if (childTokens.length > 0) {
    for (const prof of profiles) {
      if (prof.isDefault || prof.id === "global" || prof.enabled === false) continue;
      if (
        Array.isArray(prof.matchChildExes) &&
        prof.matchChildExes.some((mc) => {
          const mcTok = normalizeExeToken(mc);
          return mcTok && childTokens.includes(mcTok);
        })
      ) {
        return { active: prof, global: globalProf };
      }
    }
  }

  // Pass 2: On web browsers, check specific site/title profiles (e.g. YouTube, Twitch, Figma Web) BEFORE generic browser exe;
  // on native desktop apps, check exact executable matches BEFORE window-title fallbacks so file names never hijack an IDE!
  const isBrowserFg = /^(chrome|google chrome|google-chrome|google-chrome-stable|chromium|chromium-browser|safari|msedge|microsoft-edge|brave|brave browser|brave-browser|firefox|firefox-esr|librewolf|arc|vivaldi|zen|opera)$/.test(
    exeTok
  );

  if (isBrowserFg) {
    for (const prof of profiles) {
      if (prof.isDefault || prof.id === "global" || prof.enabled === false) continue;
      if (
        Array.isArray(prof.matchTitles) &&
        prof.matchTitles.some((t) => t && title.includes(String(t).trim().toLowerCase()))
      ) {
        return { active: prof, global: globalProf };
      }
    }
    for (const prof of profiles) {
      if (prof.isDefault || prof.id === "global" || prof.enabled === false) continue;
      if (Array.isArray(prof.matchExes) && prof.matchExes.some((m) => exeTokensMatch(exeTok, m))) {
        return { active: prof, global: globalProf };
      }
    }
  } else {
    for (const prof of profiles) {
      if (prof.isDefault || prof.id === "global" || prof.enabled === false) continue;
      if (Array.isArray(prof.matchExes) && prof.matchExes.some((m) => exeTokensMatch(exeTok, m))) {
        return { active: prof, global: globalProf };
      }
    }
    for (const prof of profiles) {
      if (prof.isDefault || prof.id === "global" || prof.enabled === false) continue;
      if (
        Array.isArray(prof.matchTitles) &&
        prof.matchTitles.some((t) => t && title.includes(String(t).trim().toLowerCase()))
      ) {
        return { active: prof, global: globalProf };
      }
    }
  }

  return { active: globalProf, global: globalProf };
}

// ─── Broadcast Helper ────────────────────────────────────────────────────────
function broadcast(channel, payload) {
  if (
    channel === "toast:notify" &&
    !liveState.overlayOpen &&
    overlayWindow &&
    !overlayWindow.isDestroyed() &&
    currentConfig?.settings?.osdEnabled !== false
  ) {
    overlayWindow.setIgnoreMouseEvents(true);
    if (!overlayWindow.isVisible()) {
      overlayWindow.showInactive();
    }
    if (overlayHideTimer) clearTimeout(overlayHideTimer);
    overlayHideTimer = setTimeout(() => {
      overlayHideTimer = null;
      if (!liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.hide();
      }
    }, 2100);
  }
  for (const win of [studioWindow, overlayWindow, shelfWindow]) {
    if (win && !win.isDestroyed()) {
      win.webContents.send(channel, payload);
    }
  }
}

// ─── Cross-Platform Native Daemon Bridge (Win32 C#, macOS Swift, Ubuntu Python HID++) ───
function resolveNativeDaemonCommand() {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const candidates = [
      path.join(process.resourcesPath || "", "app.asar.unpacked", "native", "wheel-hook.exe"),
      path.join(process.resourcesPath || "", "app", "native", "wheel-hook.exe"),
      path.join(ROOT_DIR, "native", "wheel-hook.exe"),
      path.join(
        localAppData,
        "Programs",
        "Kaona Wheel",
        "resources",
        "app.asar.unpacked",
        "native",
        "wheel-hook.exe"
      ),
      path.join(localAppData, "Programs", "Kaona Wheel", "resources", "app", "native", "wheel-hook.exe"),
    ];
    const exe = candidates.find((p) => p && fs.existsSync(p));
    return exe ? { bin: exe, args: ["--parent-pid", String(process.pid)] } : null;
  }

  if (process.platform === "darwin") {
    const candidates = [
      path.join(process.resourcesPath || "", "app.asar.unpacked", "native", "wheel-hook-macos"),
      path.join(process.resourcesPath || "", "app", "native", "wheel-hook-macos"),
      path.join(ROOT_DIR, "native", "wheel-hook-macos"),
    ];
    const bin = candidates.find((p) => p && fs.existsSync(p));
    return bin ? { bin, args: ["--parent-pid", String(process.pid)] } : null;
  }

  if (process.platform === "linux") {
    const candidates = [
      path.join(process.resourcesPath || "", "app.asar.unpacked", "native", "wheel-hook-linux.py"),
      path.join(process.resourcesPath || "", "app", "native", "wheel-hook-linux.py"),
      path.join(ROOT_DIR, "native", "wheel-hook-linux.py"),
    ];
    const pyScript = candidates.find((p) => p && fs.existsSync(p));
    return pyScript ? { bin: "python3", args: [pyScript, "--parent-pid", String(process.pid)] } : null;
  }

  return null;
}

function sendToDaemon(cmdObj) {
  if (hookProc && hookProc.stdin && !hookProc.killed) {
    try {
      hookProc.stdin.write(JSON.stringify(cmdObj) + "\n");
      return true;
    } catch (err) {
      console.error("[Kaona Wheel] Daemon write error:", err);
    }
  }
  return false;
}

// The daemons can read any SQLite file: only these fixed, read-only queries
// (Logi Options+, Kaona Speech, Kaona Music session) are ever sent to them.
const ALLOWED_SQLITE_QUERIES = new Set([
  "SELECT key, value FROM settings",
  "SELECT file FROM data LIMIT 1",
  "SELECT value FROM settings WHERE key='kaona:session' LIMIT 1",
]);

function requestFromDaemon(cmdObj, timeoutMs = 900) {
  if (cmdObj && cmdObj.cmd === "read_sqlite_query" && !ALLOWED_SQLITE_QUERIES.has(String(cmdObj.sql || ""))) {
    return Promise.resolve(null);
  }
  return new Promise((resolve) => {
    const reqId = `r_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const timer = setTimeout(() => {
      pendingRequests.delete(reqId);
      resolve(null);
    }, timeoutMs);
    pendingRequests.set(reqId, (data) => {
      clearTimeout(timer);
      resolve(data);
    });
    if (!sendToDaemon({ ...cmdObj, reqId })) {
      clearTimeout(timer);
      pendingRequests.delete(reqId);
      resolve(null);
    }
  });
}

function buildDaemonButtonRemaps(cfg) {
  const profiles = (cfg && cfg.profiles) || [];
  const appProfilesOn = Boolean(cfg && cfg.settings && cfg.settings.appProfilesEnabled);
  const manualId = appProfilesOn ? cfg && cfg.settings && cfg.settings.manualProfileOverride : null;
  const rules = [];
  for (const p of profiles) {
    if (!p || p.enabled === false) continue;
    const isGlobal = Boolean(p.isDefault || p.id === "global");
    if (!appProfilesOn && !isGlobal) continue;
    const mb = p.mouseButtons || {};
    const remapBtns = [];
    const passBtns = [];
    for (const b of ["Mouse4", "Mouse5", "MiddleClick"]) {
      const act = mb[b];
      if (act && typeof act === "object") {
        if (act.type === "system_passthrough") passBtns.push(b);
        else if (act.type) remapBtns.push(b);
      }
    }
    if (remapBtns.length === 0 && passBtns.length === 0 && !isGlobal) {
      continue;
    }
    const expandedExes = [];
    for (const rawM of p.matchExes || []) {
      const tok = normalizeExeToken(rawM);
      if (!tok) continue;
      if (!expandedExes.includes(tok)) expandedExes.push(tok);
      for (const grp of CROSS_PLATFORM_EXE_GROUPS) {
        if (grp.includes(tok)) {
          for (const alias of grp) {
            if (!expandedExes.includes(alias)) expandedExes.push(alias);
          }
        }
      }
    }
    const expandedChildExes = [];
    for (const rawC of p.matchChildExes || []) {
      const cTok = normalizeExeToken(rawC);
      if (cTok && !expandedChildExes.includes(cTok)) expandedChildExes.push(cTok);
    }
    rules.push({
      profileId: String(p.id || ""),
      isDefault: isGlobal,
      isManualOverride: Boolean(manualId && p.id === manualId),
      matchExes: expandedExes,
      matchChildExes: expandedChildExes,
      matchTitles: Array.isArray(p.matchTitles)
        ? p.matchTitles.map((tt) => String(tt || "").trim().toLowerCase()).filter(Boolean)
        : [],
      remapButtons: remapBtns,
      passthroughButtons: passBtns,
    });
  }
  return rules;
}

function resolveEffectiveMouseButtonAction(fgInfo, buttonName) {
  if (!buttonName) return null;
  const { active, global } = resolveActiveProfile(fgInfo || liveState.lastForeground);
  if (active && active.mouseButtons && active.mouseButtons[buttonName]) {
    const act = active.mouseButtons[buttonName];
    if (act.type === "system_passthrough") return null;
    if (act.type) return act;
  }
  if (global && global.mouseButtons && global.mouseButtons[buttonName]) {
    const gAct = global.mouseButtons[buttonName];
    if (gAct.type === "system_passthrough") return null;
    if (gAct.type) return gAct;
  }
  return null;
}

function syncDaemonConfig() {
  if (!currentConfig) return;
  const s = currentConfig.settings;
  const t = s.trigger || {};
  const st = s.secondaryTrigger || {};
  sendToDaemon({
    cmd: "config",
    paused: !!s.paused,
    pauseInFullscreen: s.pauseInFullscreen !== false,
    excludedExes: Array.isArray(s.excludedExes) ? s.excludedExes : [],
    thumbChordsEnabled: !!s.thumbChordsEnabled,
    buttonRemaps: buildDaemonButtonRemaps(currentConfig),
    triggerKind: t.kind || "key",
    mouseButton: t.mouseButton || "Mouse5",
    key: t.key || "Space",
    vk: typeof t.vk === "number" ? t.vk : 32,
    ctrl: !!t.ctrl,
    alt: !!t.alt,
    shift: !!t.shift,
    win: !!t.win,
    secondaryEnabled: !!st.enabled,
    secondaryKind: st.kind || "key",
    secondaryMouseButton: st.mouseButton || "Mouse5",
    secondaryKey: st.key || "F14",
    secondaryVk: typeof st.vk === "number" ? st.vk : 125,
    secondaryCtrl: !!st.ctrl,
    secondaryAlt: !!st.alt,
    secondaryShift: !!st.shift,
    secondaryWin: !!st.win,
  });
}

function startNativeDaemon() {
  if (isQuitting) return;
  if (hookProc && !hookProc.killed && hookProc.exitCode === null) {
    return;
  }

  const daemonSpec = resolveNativeDaemonCommand();
  if (!daemonSpec) {
    if (process.platform === "win32") {
      setTimeout(() => {
        if (!isQuitting) startNativeDaemon();
      }, 1500);
      return;
    }
    setupMacOsFallbackShortcuts();
    return;
  }

  try {
    hookStdoutBuffer = "";
    daemonReady = false;
    hookProc = spawn(daemonSpec.bin, daemonSpec.args, {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
  } catch (err) {
    console.error("[Kaona Wheel] Failed to spawn wheel-hook:", err);
    hookProc = null;
    setTimeout(() => {
      if (!isQuitting) startNativeDaemon();
    }, 1500);
    return;
  }

  hookProc.on("error", (err) => {
    console.error("[Kaona Wheel] wheel-hook error:", err);
  });

  hookProc.stdout.setEncoding("utf8");
  hookProc.stdout.on("data", (chunk) => {
    hookStdoutBuffer += chunk;
    let nlIndex;
    while ((nlIndex = hookStdoutBuffer.indexOf("\n")) >= 0) {
      const line = hookStdoutBuffer.slice(0, nlIndex).trim();
      hookStdoutBuffer = hookStdoutBuffer.slice(nlIndex + 1);
      if (!line) continue;
      try {
        const msg = JSON.parse(line);
        handleDaemonEvent(msg);
      } catch (e) {
        console.error("[Kaona Wheel] Bad JSON from wheel-hook:", line);
      }
    }
  });

  hookProc.stderr.setEncoding("utf8");
  hookProc.stderr.on("data", (errChunk) => {
    console.error("[wheel-hook stderr]", errChunk);
  });

  hookProc.on("exit", (code) => {
    hookProc = null;
    daemonReady = false;
    if (!isQuitting) {
      console.warn(`[Kaona Wheel] wheel-hook.exe exited (${code}), restarting in 1.0s...`);
      setTimeout(() => {
        if (!isQuitting) startNativeDaemon();
      }, 1000);
    }
  });
}

let logiInspectPromise = null;
let lastLogiInspectAt = 0;

async function safeInspectLogi(force = false) {
  const now = Date.now();
  if (!force && liveState.logiSync && now - lastLogiInspectAt < 10000) {
    return liveState.logiSync;
  }
  if (logiInspectPromise) {
    return logiInspectPromise;
  }
  const priv = loadPrivateIntegrations();
  const extraKaonaFlowDbPaths = Array.isArray(priv.extraKaonaFlowDbPaths) ? priv.extraKaonaFlowDbPaths : [];
  logiInspectPromise = inspectLogiOptionsAndKaonaSpeech(requestFromDaemon, { extraKaonaFlowDbPaths })
    .then((sync) => {
      lastLogiInspectAt = Date.now();
      liveState.logiSync = sync;
      broadcast("logi:updated", sync);
      return sync;
    })
    .finally(() => {
      logiInspectPromise = null;
    });
  return logiInspectPromise;
}

function handleDaemonEvent(msg) {
  if (msg.reqId && pendingRequests.has(msg.reqId)) {
    const resolver = pendingRequests.get(msg.reqId);
    pendingRequests.delete(msg.reqId);
    resolver(msg);
  }

  switch (msg.ev) {
    case "ready":
      daemonReady = true;
      if (typeof msg.isAdmin === "boolean") {
        liveState.isAdmin = msg.isAdmin;
      }
      loadPrivateIntegrations();
      syncDaemonConfig();
      sendToDaemon({ cmd: "get_audio" });
      sendToDaemon({ cmd: "list_audio_devices" });
      sendToDaemon({ cmd: "list_audio_sessions" });
      sendToDaemon({ cmd: "list_open_windows" });
      sendToDaemon({ cmd: "get_brightness" });
      sendToDaemon({ cmd: "get_media" });
      refreshRecentCapturesAsync();
      refreshRecentDownloadsAsync();
      // Delay passive Logi Options+ inspection by 2.5s so LogiOptionsPlus agent finishes
      // switching foreground app profiles before we read settings.db with FileShare.ReadWrite
      setTimeout(() => {
        if (!isQuitting) {
          safeInspectLogi(false).catch(() => {});
        }
      }, 2500);
      break;

    case "trigger_down": {
      const fg = msg.fg || msg.foreground;
      if (fg && (fg.hwnd || fg.exeName || fg.pid)) {
        const cachedChildren =
          fg.pid &&
          isTerminalForegroundExe(fg.exeName) &&
          (!Array.isArray(fg.childExes) || fg.childExes.length === 0)
            ? terminalChildCache.get(fg.pid) || []
            : Array.isArray(fg.childExes)
              ? fg.childExes
              : [];
        liveState.lastForeground = {
          ...fg,
          childExes: cachedChildren,
          isElevated: !!fg.isElevated,
        };
        if (Array.isArray(fg.childExes) && fg.childExes.length > 0 && fg.pid) {
          terminalChildCache.set(fg.pid, fg.childExes);
        }
      }
      const dragFiles = Array.isArray(msg.draggedFiles) ? msg.draggedFiles.filter(Boolean) : [];
      const isFileDrag = Boolean(msg.isFileDrag && dragFiles.length > 0);
      liveState.draggedFiles = dragFiles;
      const beforeProfId = resolveActiveProfile(liveState.lastForeground).active?.id;
      const openedAtMs = Date.now();
      const openDip = getLiveCursorDipPoint(msg.x, msg.y);
      openOverlayAtDipPoint(openDip.x, openDip.y, msg.ts, false, { isFileDrag });

      // Zero-lag async terminal child process refresh (detects `claude` / `agy` inside WT / iTerm2 / GNOME Terminal off the hook thread!)
      if (
        currentConfig.settings.appProfilesEnabled &&
        fg &&
        fg.pid &&
        isTerminalForegroundExe(fg.exeName) &&
        !isFileDrag
      ) {
        requestFromDaemon({ cmd: "get_foreground" }, 650)
          .then((resp) => {
            const freshFg = (resp && (resp.fg || resp.foreground)) || resp;
            const freshChildren = freshFg && Array.isArray(freshFg.childExes) ? freshFg.childExes : null;
            if (!freshChildren) return;
            if (terminalChildCache.size > 40) {
              const oldestKey = terminalChildCache.keys().next().value;
              terminalChildCache.delete(oldestKey);
            }
            terminalChildCache.set(fg.pid, freshChildren);
            if (liveState.lastForeground && liveState.lastForeground.pid === fg.pid) {
              liveState.lastForeground = { ...liveState.lastForeground, childExes: freshChildren };
              const afterProfId = resolveActiveProfile(liveState.lastForeground).active?.id;
              if (
                liveState.overlayOpen &&
                afterProfId &&
                afterProfId !== beforeProfId &&
                Date.now() - openedAtMs < 260
              ) {
                openOverlayAtDipPoint(openDip.x, openDip.y, msg.ts, liveState.overlayLocked, {
                  isFileDrag: false,
                });
              }
            }
          })
          .catch(() => {});
      }
      break;
    }

    case "drag_files_detected": {
      const files = Array.isArray(msg.files) ? msg.files.filter(Boolean) : [];
      liveState.draggedFiles = files;
      if (liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send("overlay:dragFilesDetected", {
          files,
          dropSlices: buildDropFileSlices(files, buildIntegrationsRuntimeOpts()),
        });
      }
      break;
    }

    case "drag_drop_release": {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        const dip = getLiveCursorDipPoint(msg.x, msg.y);
        const b = liveState.overlayDisplayBounds;
        const sf = liveState.overlayScaleFactor || 1;
        const localX = dip.x - b.x;
        const localY = dip.y - b.y;
        const dx =
          typeof msg.dx === "number"
            ? msg.dx / sf
            : localX - liveState.overlayRawCursorX;
        const dy =
          typeof msg.dy === "number"
            ? msg.dy / sf
            : localY - liveState.overlayRawCursorY;
        overlayWindow.webContents.send("overlay:dragDropRelease", {
          x: localX,
          y: localY,
          dx,
          dy,
        });
      }
      setOverlayClosedState();
      break;
    }

    case "clipboard_changed": {
      liveState.lastClipboardConfidential = !!msg.confidential;
      refreshClipboardTextCache(!!msg.confidential).catch(() => {});
      captureClipboardSnapshotOnce(!!msg.confidential, typeof msg.ownerExe === "string" ? msg.ownerExe : "").catch(
        () => {}
      );
      break;
    }

    case "selection_detected": {
      const selText = typeof msg.text === "string" ? msg.text.trim() : "";
      if (selText && liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
        const hint = detectSelectionContextHint(selText, {
          ...buildIntegrationsRuntimeOpts(),
          isActiveSelection: true,
        });
        if (hint) {
          overlayWindow.webContents.send("overlay:selectionDetected", hint);
        }
      }
      break;
    }

    case "trigger_up": {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        const dip = liveState.overlayLocked
          ? getLiveCursorDipPoint(msg.x, msg.y)
          : process.platform === "win32"
            ? screen.screenToDipPoint({ x: msg.x, y: msg.y })
            : { x: msg.x, y: msg.y };
        const b = liveState.overlayDisplayBounds;
        const sf = liveState.overlayScaleFactor || 1;
        const localX = dip.x - b.x;
        const localY = dip.y - b.y;
        const dx =
          typeof msg.dx === "number"
            ? msg.dx / sf
            : localX - liveState.overlayRawCursorX;
        const dy =
          typeof msg.dy === "number"
            ? msg.dy / sf
            : localY - liveState.overlayRawCursorY;
        overlayWindow.webContents.send("overlay:triggerUp", {
          x: localX,
          y: localY,
          dx,
          dy,
          ts: msg.ts,
        });
      }
      break;
    }

    case "mouse_move": {
      if (liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
        const dip = liveState.overlayLocked
          ? getLiveCursorDipPoint(msg.x, msg.y)
          : process.platform === "win32"
            ? screen.screenToDipPoint({ x: msg.x, y: msg.y })
            : { x: msg.x, y: msg.y };
        const b = liveState.overlayDisplayBounds;
        const sf = liveState.overlayScaleFactor || 1;
        const localX = dip.x - b.x;
        const localY = dip.y - b.y;
        const dx =
          typeof msg.dx === "number" && !liveState.overlayLocked
            ? msg.dx / sf
            : localX - liveState.overlayRawCursorX;
        const dy =
          typeof msg.dy === "number" && !liveState.overlayLocked
            ? msg.dy / sf
            : localY - liveState.overlayRawCursorY;
        overlayWindow.webContents.send("overlay:mouseMove", {
          x: localX,
          y: localY,
          dx,
          dy,
        });
      }
      break;
    }

    case "wheel_click": {
      if (liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
        const dip = getLiveCursorDipPoint(msg.x, msg.y);
        const b = liveState.overlayDisplayBounds;
        const sf = liveState.overlayScaleFactor || 1;
        const localX = dip.x - b.x;
        const localY = dip.y - b.y;
        const dx =
          typeof msg.dx === "number" && !liveState.overlayLocked
            ? msg.dx / sf
            : localX - liveState.overlayRawCursorX;
        const dy =
          typeof msg.dy === "number" && !liveState.overlayLocked
            ? msg.dy / sf
            : localY - liveState.overlayRawCursorY;
        overlayWindow.webContents.send("overlay:wheelClick", {
          x: localX,
          y: localY,
          dx,
          dy,
        });
      }
      break;
    }

    case "wheel_v": {
      if (liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send("overlay:wheelV", { delta: msg.delta });
      }
      break;
    }

    case "wheel_h": {
      if (liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send("overlay:wheelH", { delta: msg.delta });
      }
      break;
    }

    case "wheel_key": {
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send("overlay:wheelKey", { key: msg.key });
      }
      if (msg.key === "Escape") {
        jsMacroAbort = true;
        setOverlayClosedState();
      }
      break;
    }

    case "wheel_cancel": {
      setOverlayClosedState();
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send("overlay:cancel", {});
      }
      break;
    }

    case "audio_state": {
      liveState.audio = {
        volume: msg.volume,
        muted: !!msg.muted,
        micMuted: !!msg.micMuted,
      };
      broadcast("audio:updated", liveState.audio);
      break;
    }

    case "audio_devices": {
      liveState.audioDevices = {
        outputs: Array.isArray(msg.outputs) ? msg.outputs : [],
        inputs: Array.isArray(msg.inputs) ? msg.inputs : [],
      };
      broadcast("audio:devicesUpdated", liveState.audioDevices);
      break;
    }

    case "audio_sessions": {
      liveState.audioSessions = Array.isArray(msg.sessions) ? msg.sessions : [];
      broadcast("audio:sessionsUpdated", liveState.audioSessions);
      break;
    }

    case "app_audio_state": {
      sendToDaemon({ cmd: "list_audio_sessions" });
      break;
    }

    case "thumb_chord": {
      setOverlayClosedState();
      if (overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send("overlay:cancel", {});
      }
      const s = (currentConfig && currentConfig.settings) || {};
      const chordAction =
        msg.chord === "middle_click"
          ? s.thumbChordMiddleAction || { type: "kaona_capture", mode: "photo" }
          : s.thumbChordLeftAction || { type: "media", mediaCmd: "play_pause" };
      if (chordAction) {
        executeWheelAction(chordAction).catch(() => {});
      }
      break;
    }

    case "mouse_button_remap": {
      const fg = msg.fg || msg.foreground;
      if (fg && (fg.hwnd || fg.exeName || fg.pid)) {
        liveState.lastForeground = {
          hwnd: fg.hwnd || liveState.lastForeground.hwnd || 0,
          pid: fg.pid || liveState.lastForeground.pid || 0,
          exeName: fg.exeName || liveState.lastForeground.exeName || "",
          exePath: fg.exePath || liveState.lastForeground.exePath || "",
          title: fg.title || "",
          childExes: Array.isArray(fg.childExes) ? fg.childExes : [],
          isElevated: !!fg.isElevated,
        };
      }
      const btnName = String(msg.button || "");
      const remappedAction = resolveEffectiveMouseButtonAction(liveState.lastForeground, btnName);
      if (remappedAction) {
        executeWheelAction(remappedAction).catch(() => {});
      }
      break;
    }

    case "open_windows": {
      const rawWins = Array.isArray(msg.windows) ? msg.windows : [];
      (async () => {
        const enriched = [];
        for (const w of rawWins) {
          let iconDataUrl = "";
          if (w.exePath && fs.existsSync(w.exePath)) {
            if (exeIconCache.has(w.exePath)) {
              iconDataUrl = exeIconCache.get(w.exePath);
            } else {
              try {
                const nImg = await app.getFileIcon(w.exePath, { size: "normal" });
                if (nImg && !nImg.isEmpty()) {
                  iconDataUrl = nImg.toDataURL();
                  exeIconCache.set(w.exePath, iconDataUrl);
                }
              } catch {}
            }
          }
          enriched.push({ ...w, iconDataUrl });
        }
        liveState.openWindows = enriched;
      })();
      break;
    }

    case "brightness_state": {
      liveState.brightness = msg.brightness;
      broadcast("brightness:updated", liveState.brightness);
      break;
    }

    case "sunset_state": {
      if (typeof msg.brightness === "number") {
        liveState.brightness = msg.brightness;
        broadcast("brightness:updated", liveState.brightness);
      }
      broadcast("sunset:state", {
        action: msg.action || "toggle",
        running: !!msg.running,
        brightness: typeof msg.brightness === "number" ? msg.brightness : liveState.brightness,
      });
      break;
    }

    case "media_state": {
      liveState.media = {
        hasSession: !!msg.hasSession,
        title: msg.title || "",
        artist: msg.artist || "",
        isPlaying: !!msg.isPlaying,
        sourceApp: msg.sourceApp || "",
        thumbnailDataUrl: msg.thumbnailDataUrl || "",
      };
      broadcast("media:updated", liveState.media);
      break;
    }

    case "macro_state": {
      liveState.macro = {
        running: !!msg.running,
        macroId: msg.macroId || "",
        mode: msg.mode || "",
        iteration: msg.iteration || 0,
      };
      broadcast("macro:state", liveState.macro);
      break;
    }

    case "record_step": {
      if (studioWindow && !studioWindow.isDestroyed()) {
        studioWindow.webContents.send("macro:recordStep", msg);
      }
      break;
    }

    case "record_stopped": {
      if (macroRecordTimer) {
        clearTimeout(macroRecordTimer);
        macroRecordTimer = null;
      }
      if (studioWindow && !studioWindow.isDestroyed()) {
        studioWindow.webContents.send("macro:recordStopped", msg.steps || []);
      }
      break;
    }

    case "trigger_captured": {
      if (studioWindow && !studioWindow.isDestroyed()) {
        studioWindow.webContents.send("trigger:captured", msg);
      }
      break;
    }

    case "keep_awake_state": {
      liveState.keepAwake = !!msg.keepAwake;
      broadcast("system:keepAwake", liveState.keepAwake);
      break;
    }

    case "bind_key_countdown": {
      if (studioWindow && !studioWindow.isDestroyed()) {
        studioWindow.webContents.send("logi:bindCountdown", msg);
      }
      if (msg.secondsLeft === 0) {
        setTimeout(() => {
          safeInspectLogi(true).catch(() => {});
        }, 1200);
      }
      break;
    }
  }
}

function setupMacOsFallbackShortcuts() {
  try {
    globalShortcut.register("Alt+Space", () => {
      const dip = screen.getCursorScreenPoint();
      openOverlayAtDipPoint(dip.x, dip.y, performance.now(), true);
    });
  } catch {}
}

// ─── Overlay Positioning & State Transitions ─────────────────────────────────
function getLiveCursorDipPoint(fallbackPhysX, fallbackPhysY) {
  try {
    const live = screen.getCursorScreenPoint();
    if (live && typeof live.x === "number" && typeof live.y === "number") {
      return live;
    }
  } catch {}
  if (typeof fallbackPhysX === "number" && typeof fallbackPhysY === "number") {
    return process.platform === "win32"
      ? screen.screenToDipPoint({ x: fallbackPhysX, y: fallbackPhysY })
      : { x: fallbackPhysX, y: fallbackPhysY };
  }
  return { x: 0, y: 0 };
}

function ensureOverlayWindowOnDisplay(display) {
  if (!overlayWindow || overlayWindow.isDestroyed() || !display || !display.bounds) return;
  const b = display.bounds;
  const target = {
    x: Math.round(b.x),
    y: Math.round(b.y),
    width: Math.round(b.width),
    height: Math.round(b.height),
  };
  let cur = null;
  try {
    cur = overlayWindow.getBounds();
  } catch {}
  const movedMonitor =
    !cur || Math.abs(cur.x - target.x) > 2 || Math.abs(cur.y - target.y) > 2;
  const mismatch =
    movedMonitor ||
    Math.abs(cur.width - target.width) > 2 ||
    Math.abs(cur.height - target.height) > 2;

  if (mismatch) {
    try {
      // Never resize a live visible transparent WS_POPUP window mid-frame on Windows;
      // hide first if switching monitors, then openOverlayAtDipPoint re-shows cleanly via showInactive().
      if (overlayWindow.isVisible()) {
        overlayWindow.hide();
      }
      if (process.platform === "win32" && movedMonitor) {
        // Place a compact 400x400 box strictly centered inside target monitor first (100% area overlap)
        // so Win32 MonitorFromWindow transitions Per-Monitor-V2 DPI scale (e.g. 100% <-> 125%) cleanly
        // before expanding to the full monitor bounds.
        const boxW = Math.min(400, Math.max(200, Math.round(target.width * 0.4)));
        const boxH = Math.min(400, Math.max(200, Math.round(target.height * 0.4)));
        overlayWindow.setBounds(
          {
            x: Math.round(target.x + (target.width - boxW) / 2),
            y: Math.round(target.y + (target.height - boxH) / 2),
            width: boxW,
            height: boxH,
          },
          false
        );
      }
      overlayWindow.setBounds(target, false);
      const after = overlayWindow.getBounds();
      if (
        Math.abs(after.x - target.x) > 1 ||
        Math.abs(after.y - target.y) > 1 ||
        Math.abs(after.width - target.width) > 1 ||
        Math.abs(after.height - target.height) > 1
      ) {
        overlayWindow.setBounds(target, false);
      }
    } catch {}
  }
  liveState.overlayDisplayBounds = { ...target };
  liveState.overlayScaleFactor = display.scaleFactor || 1;
}

function openOverlayAtPhysicalPoint(physX, physY, ts, startLocked, extra = {}) {
  const dip = getLiveCursorDipPoint(physX, physY);
  openOverlayAtDipPoint(dip.x, dip.y, ts, startLocked, extra);
}

function openOverlayAtDipPoint(dipX, dipY, ts, startLocked, extra = {}) {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    createOverlayWindow();
  }
  if (!overlayWindow || overlayWindow.isDestroyed()) return;

  const display = screen.getDisplayNearestPoint({ x: dipX, y: dipY });
  ensureOverlayWindowOnDisplay(display);
  const b = liveState.overlayDisplayBounds;

  const rawCursorX = dipX - b.x;
  const rawCursorY = dipY - b.y;
  const targetCenterX = currentConfig.settings.openAtCenterOfScreen
    ? Math.round(b.width / 2)
    : rawCursorX;
  const targetCenterY = currentConfig.settings.openAtCenterOfScreen
    ? Math.round(b.height / 2)
    : rawCursorY;
  const scale = Number(currentConfig.settings.wheelScale || 1.0);
  const safeMargin = Math.round(270 * scale);

  const centerX = Math.max(safeMargin, Math.min(b.width - safeMargin, targetCenterX));
  const centerY = Math.max(safeMargin, Math.min(b.height - safeMargin, targetCenterY));

  liveState.overlayRawCursorX = rawCursorX;
  liveState.overlayRawCursorY = rawCursorY;

  const { active: matchedProfile, global: globalProfile } = resolveActiveProfile(
    liveState.lastForeground
  );

  const rawRing1 = matchedProfile.ring1 || [];
  const rawRing2 =
    currentConfig.settings.keepRing2Global || !matchedProfile.ring2 || matchedProfile.ring2.length === 0
      ? globalProfile.ring2 || []
      : matchedProfile.ring2;

  const ring1 = hydrateDynamicSlices(
    rawRing1,
    liveState.audioDevices,
    liveState.openWindows,
    liveState.audioSessions
  );
  const ring2 = hydrateDynamicSlices(
    rawRing2,
    liveState.audioDevices,
    liveState.openWindows,
    liveState.audioSessions
  );
  const runtimeOpts = buildIntegrationsRuntimeOpts();
  // Cached copy (see refreshClipboardTextCache): opening the wheel never waits on the clipboard.
  const selectionHint = detectSelectionContextHint(liveState.lastClipboardText || "", runtimeOpts);

  liveState.overlayOpen = true;
  liveState.overlayLocked = !!startLocked;
  if (overlayHideTimer) {
    clearTimeout(overlayHideTimer);
    overlayHideTimer = null;
  }

  if (process.platform === "darwin") {
    overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  }
  if (!overlayWindow.isVisible()) {
    overlayWindow.showInactive();
  }
  try {
    const shown = overlayWindow.getBounds();
    if (Math.abs(shown.x - b.x) > 2 || Math.abs(shown.y - b.y) > 2) {
      overlayWindow.setBounds(b, false);
    }
  } catch {}
  overlayWindow.setAlwaysOnTop(true, "screen-saver", 1);
  overlayWindow.moveTop();
  overlayWindow.setIgnoreMouseEvents(!startLocked);

  sendToDaemon({
    cmd: "wheel_state",
    open: true,
    locked: !!startLocked,
    typingInTool: false,
  });

  // Refresh live media, audio, sessions, open windows & endpoint list asynchronously
  sendToDaemon({ cmd: "get_media" });
  sendToDaemon({ cmd: "get_audio" });
  sendToDaemon({ cmd: "list_audio_devices" });
  sendToDaemon({ cmd: "list_audio_sessions" });
  sendToDaemon({ cmd: "list_open_windows" });

  const isFileDrag = Boolean(extra && extra.isFileDrag);
  overlayWindow.webContents.send("overlay:open", {
    rawCursorX,
    rawCursorY,
    centerX,
    centerY,
    ts: ts || performance.now(),
    startLocked: !!startLocked,
    profile: {
      id: matchedProfile.id,
      name: matchedProfile.name,
      icon: matchedProfile.icon,
      exeName: liveState.lastForeground.exeName || "",
      windowTitle: liveState.lastForeground.title || "",
    },
    ring1,
    ring2,
    audio: liveState.audio,
    brightness: liveState.brightness,
    media: liveState.media,
    macro: liveState.macro,
    pomodoro: liveState.pomodoro,
    selectionHint,
    isFileDrag,
    draggedFiles: isFileDrag ? liveState.draggedFiles || [] : undefined,
    dropSlices: isFileDrag ? buildDropFileSlices(liveState.draggedFiles || [], runtimeOpts) : undefined,
  });
}

function openOverlayTool(payload) {
  if (!overlayWindow || overlayWindow.isDestroyed()) {
    createOverlayWindow();
  }
  if (!overlayWindow || overlayWindow.isDestroyed()) return;
  if (!liveState.overlayOpen) {
    const dip = getLiveCursorDipPoint();
    const display = screen.getDisplayNearestPoint(dip);
    ensureOverlayWindowOnDisplay(display);
  }
  if (overlayHideTimer) {
    clearTimeout(overlayHideTimer);
    overlayHideTimer = null;
  }
  liveState.overlayOpen = true;
  liveState.overlayLocked = true;
  liveState.typingInTool = true;
  syncDaemonConfig();
  overlayWindow.setIgnoreMouseEvents(false);
  overlayWindow.setFocusable(true);
  overlayWindow.show();
  overlayWindow.focus();
  overlayWindow.webContents.send("overlay:openTool", payload);
}

function setOverlayClosedState(opts = {}) {
  const immediateHide = Boolean(opts && opts.immediateHide);
  liveState.overlayOpen = false;
  liveState.overlayLocked = false;
  liveState.typingInTool = false;
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    overlayWindow.setFocusable(false);
    overlayWindow.setIgnoreMouseEvents(true);
    if (overlayHideTimer) {
      clearTimeout(overlayHideTimer);
      overlayHideTimer = null;
    }
    if (immediateHide) {
      overlayWindow.hide();
    } else {
      overlayHideTimer = setTimeout(() => {
        overlayHideTimer = null;
        if (!liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
          overlayWindow.hide();
        }
      }, 180);
    }
  }
  sendToDaemon({
    cmd: "wheel_state",
    open: false,
    locked: false,
    typingInTool: false,
  });
}

function dpiToWinSpeed(dpi) {
  const safeDpi = Math.max(200, Math.min(8000, Number(dpi) || 1200));
  return Math.max(1, Math.min(20, Math.round(10 + Math.log2(safeDpi / 1200) * 5)));
}

function getMouseDpiPresets() {
  const list =
    currentConfig &&
    currentConfig.settings &&
    Array.isArray(currentConfig.settings.mouseDpiPresets) &&
    currentConfig.settings.mouseDpiPresets.length > 0
      ? currentConfig.settings.mouseDpiPresets
      : DEFAULT_CONFIG.settings.mouseDpiPresets;
  return list;
}

function applyMouseDpiPreset(preset, showToast = true) {
  if (!preset) return null;
  const dpi = Math.max(200, Math.min(8000, Math.round(Number(preset.dpi) || 1200)));
  const speed = Math.max(
    1,
    Math.min(20, Math.round(Number(preset.winSpeed) || dpiToWinSpeed(dpi)))
  );
  currentConfig.settings.activeMouseDpiPresetId = preset.id;
  persistConfig();
  sendToDaemon({ cmd: "set_mouse_speed", speed, dpi });
  broadcast("config:updated", currentConfig);
  if (showToast) {
    broadcast("toast:notify", {
      label: `${preset.label} · ${dpi} DPI (${speed}/20)`,
      icon: "Gauge",
    });
  }
  return { ...preset, dpi, winSpeed: speed };
}

function cycleMouseDpiPreset(dir = 1) {
  const list = getMouseDpiPresets();
  if (!list.length) return null;
  const curId = currentConfig && currentConfig.settings && currentConfig.settings.activeMouseDpiPresetId;
  const curIdx = list.findIndex((p) => p.id === curId);
  const nextIdx =
    curIdx < 0
      ? 0
      : (curIdx + (dir >= 0 ? 1 : -1) + list.length) % list.length;
  return applyMouseDpiPreset(list[nextIdx], true);
}

// ─── Action Executor (Shortcuts, Apps, CLI, Macros, Snapper, Tools, Bridge) ──
/**
 * One gesture: connect a paired Bluetooth audio device, then (unless
 * setAsOutput is false) make its stereo output the default one. The Windows
 * daemon asks the Bluetooth audio driver to reconnect and waits up to 12 s for
 * the output to come up, hence the long timeout.
 */
async function connectBluetoothAudio(payload) {
  const devName = String((payload && payload.deviceName) || "").slice(0, 200);
  const devId = String((payload && payload.deviceId) || "").slice(0, 400);
  const setAsOutput = !(payload && payload.setAsOutput === false);
  const shownName = devName || "Appareil Bluetooth";
  if (!devName && !devId) {
    broadcast("toast:notify", { label: "Aucun appareil Bluetooth choisi pour cette action", icon: "Bluetooth" });
    return { ok: false, status: "not_found" };
  }
  broadcast("toast:notify", { label: `Connexion à ${shownName}…`, icon: "Bluetooth" });
  const resp = await requestFromDaemon(
    { cmd: "connect_bluetooth_device", deviceId: devId, deviceName: devName, setAsOutput },
    20000
  );
  const ok = Boolean(resp && resp.ok);
  const status = (resp && resp.status) || (resp ? "error" : "timeout");
  const name = (resp && resp.deviceName) || shownName;
  const outputName = (resp && resp.outputName) || "";
  let label;
  if (ok) {
    label = setAsOutput
      ? `${name} · Connecté, sortie audio : ${outputName || name}`
      : `${name} · Connecté`;
  } else if (status === "no_audio_output") {
    label = `${name} : aucune sortie audio connue. Connectez-le une première fois depuis Windows.`;
  } else if (status === "not_found") {
    label = `${shownName} : appareil Bluetooth appairé introuvable`;
  } else if (status === "timeout") {
    label = `${name} : pas de réponse. Le casque est-il allumé et à portée ?`;
  } else {
    label = `Connexion à ${name} impossible`;
  }
  // The daemon also emits the refreshed audio device list after connecting.
  broadcast("toast:notify", { label, icon: ok ? "Headphones" : "Bluetooth" });
  return { ok, deviceName: name, outputName, status };
}

async function executeWheelAction(action, context = {}) {
  if (!action || typeof action !== "object") return { ok: false };

  switch (action.type) {
    case "shortcut": {
      const keys = Array.isArray(action.keys) ? action.keys : [];
      if (keys.length > 0) {
        setOverlayClosedState({ immediateHide: true });
        maybeWarnUipiBlockedInput();
        sendToDaemon({ cmd: "send_chord", keys, delayBeforeMs: 30 });
      }
      return { ok: true };
    }

    case "text_snippet": {
      setOverlayClosedState({ immediateHide: true });
      if (!(await ensureSensitiveApproved(configGuard.describeSensitiveAction(action)))) {
        return { ok: false, blocked: true };
      }
      const clipText = (await clip.readText()) || "";
      const rawText = String(action.text || "").replace(/\{clipboard\}/gi, clipText);
      maybeWarnUipiBlockedInput();
      sendToDaemon({ cmd: "type_text", text: rawText, delayBeforeMs: 35 });
      return { ok: true };
    }

    case "open_target": {
      setOverlayClosedState({ immediateHide: true });
      return await launchTarget(action);
    }

    case "macro": {
      const macro = (currentConfig.macros || []).find((m) => m.id === action.macroId);
      if (macro) {
        setOverlayClosedState({ immediateHide: true });
        if (!(await ensureSensitiveApproved(configGuard.describeMacro(macro)))) {
          return { ok: false, blocked: true };
        }
        maybeWarnUipiBlockedInput();
        await runMacroNative(macro);
      }
      return { ok: !!macro };
    }

    case "window_snap": {
      setOverlayClosedState({ immediateHide: true });
      sendToDaemon({
        cmd: "snap_window",
        hwnd: liveState.lastForeground.hwnd || 0,
        mode: action.snapMode || "left",
      });
      return { ok: true };
    }

    case "audio_mute_toggle": {
      sendToDaemon({ cmd: "toggle_mute" });
      return { ok: true };
    }

    case "focus_window": {
      setOverlayClosedState({ immediateHide: true });
      if (action.hwnd) {
        sendToDaemon({ cmd: "focus_window", hwnd: action.hwnd });
      }
      return { ok: true };
    }

    case "system_action": {
      const id = action.actionId || "task_view";
      if (id === "mic_mute") {
        sendToDaemon({ cmd: "toggle_mic_mute" });
        return { ok: true };
      }
      if (id === "lock_pc") {
        setOverlayClosedState({ immediateHide: true });
        sendToDaemon({ cmd: "lock_workstation" });
        return { ok: true };
      }
      if (id === "pin_window_topmost") {
        setOverlayClosedState({ immediateHide: true });
        sendToDaemon({ cmd: "toggle_topmost", hwnd: liveState.lastForeground.hwnd || 0 });
        return { ok: true };
      }
      if (id === "ghost_window_opacity") {
        setOverlayClosedState({ immediateHide: true });
        sendToDaemon({ cmd: "toggle_window_opacity", hwnd: liveState.lastForeground.hwnd || 0 });
        return { ok: true };
      }
      if (id === "keep_awake_toggle") {
        setOverlayClosedState({ immediateHide: true });
        toggleKeepAwakeState();
        return { ok: true, keepAwake: liveState.keepAwake };
      }
      if (
        id === "sunset_toggle" ||
        id === "sunset_brightness_up" ||
        id === "sunset_brightness_down" ||
        id === "cinema_focus_dimmer" ||
        id === "sunset_temp_warmer" ||
        id === "sunset_temp_cooler" ||
        id === "sunset_show_hide"
      ) {
        setOverlayClosedState({ immediateHide: true });
        const mapAction = {
          sunset_toggle: "toggle",
          sunset_brightness_up: "brightness_up",
          sunset_brightness_down: "brightness_down",
          cinema_focus_dimmer: "cinema_dimmer",
          sunset_temp_warmer: "temp_warmer",
          sunset_temp_cooler: "temp_cooler",
          sunset_show_hide: "show_hide",
        };
        sendToDaemon({ cmd: "sunset_action", action: mapAction[id] || "toggle" });
        return { ok: true };
      }
      if (
        id === "open_remote_dashboard" ||
        id === "open_remote_board_1" ||
        id === "open_remote_board_2" ||
        id.startsWith("open_h0me") ||
        id.startsWith("open_roadmap_")
      ) {
        setOverlayClosedState({ immediateHide: true });
        const priv = loadPrivateIntegrations();
        const rn = priv && priv.remoteNotes;
        let targetUrl = "";
        if (id === "open_remote_dashboard" || id.startsWith("open_h0me")) {
          targetUrl = (rn && rn.dashboardUrl) || "";
        } else {
          const boardKey =
            id === "open_remote_board_2"
              ? "board2"
              : id === "open_remote_board_1"
                ? "board1"
                : id.slice("open_roadmap_".length);
          const board = resolveRemoteBoard(priv, boardKey);
          targetUrl = (board && board.url) || (rn && rn.dashboardUrl) || "";
        }
        if (targetUrl) {
          shell.openExternal(targetUrl).catch(() => {});
        }
        return { ok: !!targetUrl };
      }
      if (
        id === "remote_quick_dictate_1" ||
        id === "remote_quick_dictate_2" ||
        id.startsWith("roadmap_quick_dictate_")
      ) {
        const priv = loadPrivateIntegrations();
        const boardKey =
          id === "remote_quick_dictate_2"
            ? "board2"
            : id === "remote_quick_dictate_1"
              ? "board1"
              : id.slice("roadmap_quick_dictate_".length);
        const board = resolveRemoteBoard(priv, boardKey);
        const roadmapTarget = board ? board.id : "board1";
        if (overlayWindow && !overlayWindow.isDestroyed()) {
          liveState.overlayOpen = true;
          liveState.overlayLocked = true;
          liveState.typingInTool = true;
          syncDaemonConfig();
          overlayWindow.setIgnoreMouseEvents(false);
          overlayWindow.setFocusable(true);
          overlayWindow.show();
          overlayWindow.focus();
          overlayWindow.webContents.send("overlay:openTool", {
            tool: "roadmaps",
            roadmapTarget,
            autoDictate: true,
          });
        }
        return { ok: true };
      }
      if (
        id === "localsend_selected_file" ||
        id === "send_selected_to_peer" ||
        id.startsWith("send_selected_to_")
      ) {
        setOverlayClosedState({ immediateHide: true });
        await handleQuickSendSelectedFile(id === "localsend_selected_file" ? "localsend" : "scp_peer");
        return { ok: true };
      }
      if (id === "move_window_next_monitor" || id === "move_window_prev_monitor") {
        setOverlayClosedState({ immediateHide: true });
        if (process.platform === "win32") {
          sendToDaemon({
            cmd: "send_chord",
            keys: ["Win", "Shift", id === "move_window_next_monitor" ? "Right" : "Left"],
            delayBeforeMs: 35,
          });
        } else {
          sendToDaemon({
            cmd: "snap_window",
            hwnd: (liveState.lastForeground && liveState.lastForeground.hwnd) || 0,
            mode: "next_monitor",
          });
        }
        return { ok: true };
      }
      if (id === "volume_mixer") {
        setOverlayClosedState({ immediateHide: true });
        if (process.platform === "win32") {
          shell.openExternal("ms-settings:apps-volume").catch(() => {
            try {
              spawn("sndvol.exe", [], { detached: true, stdio: "ignore" }).unref();
            } catch {}
          });
        } else if (process.platform === "darwin") {
          shell.openExternal("x-apple.systempreferences:com.apple.Sound-Settings.extension").catch(() => {});
        } else {
          spawnFirstAvailableLinuxCmd([
            ["pavucontrol", []],
            ["gnome-control-center", ["sound"]],
            ["systemsettings", ["kcm_pulseaudio"]],
          ]);
        }
        return { ok: true };
      }
      if (id === "night_light_settings") {
        setOverlayClosedState({ immediateHide: true });
        if (process.platform === "win32") {
          shell.openExternal("ms-settings:nightlight").catch(() => {});
        } else if (process.platform === "darwin") {
          shell.openExternal("x-apple.systempreferences:com.apple.Displays-Settings.extension").catch(() => {});
        } else {
          spawnFirstAvailableLinuxCmd([
            ["gnome-control-center", ["display"]],
            ["systemsettings", ["kcm_nightcolor"]],
          ]);
        }
        return { ok: true };
      }
      if (id === "web_search_selection" || id === "translate_selection") {
        setOverlayClosedState({ immediateHide: true });
        const sel = await probeSelectedTextPreservingClipboard();
        const deeplTarget = resolveDeepLTargetLang(
          resolveEffectiveLocale(currentConfig && currentConfig.settings && currentConfig.settings.language)
        );
        const url =
          id === "translate_selection"
            ? `https://www.deepl.com/translator#auto/${deeplTarget}/${encodeURIComponent(sel || "")}`
            : `https://www.google.com/search?q=${encodeURIComponent(sel || "")}`;
        shell.openExternal(url).catch(() => {});
        return { ok: true };
      }

      // Direct OS Settings deep-links
      const settingsUriMap = {
        settings_bluetooth: "ms-settings:bluetooth",
        settings_sound: "ms-settings:sound",
        settings_display: "ms-settings:display",
        settings_wifi: "ms-settings:network-wifi",
        settings_apps: "ms-settings:appsfeatures",
        settings_windows_update: "ms-settings:windowsupdate",
      };
      if (settingsUriMap[id]) {
        setOverlayClosedState({ immediateHide: true });
        if (process.platform === "win32") {
          shell.openExternal(settingsUriMap[id]).catch(() => {});
        } else if (process.platform === "darwin") {
          const macPrefMap = {
            settings_bluetooth: "x-apple.systempreferences:com.apple.BluetoothSettings",
            settings_sound: "x-apple.systempreferences:com.apple.Sound-Settings.extension",
            settings_display: "x-apple.systempreferences:com.apple.Displays-Settings.extension",
            settings_wifi: "x-apple.systempreferences:com.apple.wifi-settings-extension",
            settings_apps: "x-apple.systempreferences:com.apple.SystemProfiler.AboutExtension",
            settings_windows_update: "x-apple.systempreferences:com.apple.Software-Update-Settings.extension",
          };
          shell.openExternal(macPrefMap[id] || "x-apple.systempreferences:").catch(() => {});
        } else {
          const gnomePanelMap = {
            settings_bluetooth: "bluetooth",
            settings_sound: "sound",
            settings_display: "display",
            settings_wifi: "wifi",
            settings_apps: "applications",
            settings_windows_update: "info-overview",
          };
          const panel = gnomePanelMap[id] || "";
          spawnFirstAvailableLinuxCmd(
            id === "settings_windows_update"
              ? [
                  ["update-manager", []],
                  ["gnome-software", ["--mode=updates"]],
                  ["gnome-control-center", ["info-overview"]],
                ]
              : [
                  ["gnome-control-center", panel ? [panel] : []],
                  ["systemsettings", []],
                ]
          );
        }
        return { ok: true };
      }

      if (process.platform === "darwin") {
        setOverlayClosedState({ immediateHide: true });
        if (id === "cast_connect" || id === "project_display") {
          shell.openExternal("x-apple.systempreferences:com.apple.Displays-Settings.extension").catch(() => {});
          return { ok: true };
        }
        if (id === "windows_settings" || id === "action_center" || id === "power_user_menu") {
          shell.openExternal("x-apple.systempreferences:").catch(() => {});
          return { ok: true };
        }
        if (id === "audio_flyout_win11") {
          shell.openExternal("x-apple.systempreferences:com.apple.Sound-Settings.extension").catch(() => {});
          return { ok: true };
        }
        if (id === "file_explorer") {
          shell.openPath(os.homedir()).catch(() => {});
          return { ok: true };
        }
        if (id === "start_menu") {
          shell.openPath("/System/Applications/Launchpad.app").catch(() => {
            sendToDaemon({ cmd: "send_chord", keys: ["Cmd", "Space"], delayBeforeMs: 35 });
          });
          return { ok: true };
        }
        const macChords = {
          task_view: ["Ctrl", "Up"], // Mission Control
          switch_apps: ["Cmd", "Tab"],
          app_switcher_menu: ["Ctrl", "Down"], // App Exposé
          show_desktop: ["F11"],
          minimize_all: ["Cmd", "Alt", "M"],
          restore_minimized: ["Ctrl", "Up"],
          desktop_left: ["Ctrl", "Left"],
          desktop_right: ["Ctrl", "Right"],
          desktop_new: ["Ctrl", "Up"],
          desktop_close: ["Ctrl", "Up"],
          notification_center: ["Cmd", "Space"],
          windows_search: ["Cmd", "Space"],
          run_dialog: ["Cmd", "Space"],
          emoji_panel: ["Ctrl", "Cmd", "Space"],
          screen_snip: ["Cmd", "Shift", "4"],
          task_manager: ["Cmd", "Alt", "Escape"],
          zoom_in: ["Cmd", "="],
          zoom_out: ["Cmd", "-"],
          zoom_reset: ["Cmd", "0"],
          browser_back: ["Cmd", "["],
          browser_forward: ["Cmd", "]"],
          tab_new: ["Cmd", "T"],
          tab_close: ["Cmd", "W"],
          tab_reopen: ["Cmd", "Shift", "T"],
          tab_next: ["Ctrl", "Tab"],
          tab_prev: ["Ctrl", "Shift", "Tab"],
        };
        if (macChords[id]) {
          sendToDaemon({ cmd: "send_chord", keys: macChords[id], delayBeforeMs: 35 });
          return { ok: true };
        }
      }

      if (process.platform === "linux") {
        setOverlayClosedState({ immediateHide: true });
        if (id === "file_explorer") {
          shell.openPath(os.homedir()).catch(() => {});
          return { ok: true };
        }
        if (id === "windows_settings" || id === "action_center" || id === "power_user_menu") {
          spawnFirstAvailableLinuxCmd([
            ["gnome-control-center", []],
            ["systemsettings", []],
            ["xfce4-settings-manager", []],
          ]);
          return { ok: true };
        }
        if (id === "cast_connect" || id === "project_display") {
          spawnFirstAvailableLinuxCmd([
            ["gnome-network-displays", []],
            ["gnome-control-center", ["display"]],
            ["arandr", []],
          ]);
          return { ok: true };
        }
        if (id === "audio_flyout_win11") {
          spawnFirstAvailableLinuxCmd([
            ["pavucontrol", []],
            ["gnome-control-center", ["sound"]],
          ]);
          return { ok: true };
        }
        if (id === "task_manager") {
          spawnFirstAvailableLinuxCmd([
            ["gnome-system-monitor", []],
            ["missioncenter", []],
            ["plasma-systemmonitor", []],
            ["ksysguard", []],
            ["xfce4-taskmanager", []],
          ]);
          return { ok: true };
        }
        if (id === "screen_snip") {
          const launched = spawnFirstAvailableLinuxCmd([
            ["gnome-screenshot", ["-i"]],
            ["flameshot", ["gui"]],
            ["spectacle", ["-r"]],
          ]);
          if (!launched) {
            sendToDaemon({ cmd: "send_chord", keys: ["PrintScreen"], delayBeforeMs: 35 });
          }
          return { ok: true };
        }
        const linuxChords = {
          task_view: ["Win"],
          switch_apps: ["Alt", "Tab"],
          app_switcher_menu: ["Win"],
          show_desktop: ["Win", "D"],
          minimize_all: ["Win", "D"],
          restore_minimized: ["Win", "D"],
          desktop_left: ["Ctrl", "Alt", "Left"],
          desktop_right: ["Ctrl", "Alt", "Right"],
          desktop_new: ["Win"],
          desktop_close: ["Alt", "F4"],
          notification_center: ["Win", "V"],
          windows_search: ["Win"],
          run_dialog: ["Alt", "F2"],
          emoji_panel: ["Ctrl", "."],
          start_menu: ["Win"],
          zoom_in: ["Ctrl", "="],
          zoom_out: ["Ctrl", "-"],
          zoom_reset: ["Ctrl", "0"],
          browser_back: ["Alt", "Left"],
          browser_forward: ["Alt", "Right"],
          tab_new: ["Ctrl", "T"],
          tab_close: ["Ctrl", "W"],
          tab_reopen: ["Ctrl", "Shift", "T"],
          tab_next: ["Ctrl", "Tab"],
          tab_prev: ["Ctrl", "Shift", "Tab"],
        };
        if (linuxChords[id]) {
          sendToDaemon({ cmd: "send_chord", keys: linuxChords[id], delayBeforeMs: 35 });
          return { ok: true };
        }
      }

      const sysChords = {
        task_view: ["Win", "Tab"],
        switch_apps: ["Alt", "Tab"],
        app_switcher_menu: ["Ctrl", "Alt", "Tab"],
        show_desktop: ["Win", "D"],
        minimize_all: ["Win", "M"],
        restore_minimized: ["Win", "Shift", "M"],
        desktop_left: ["Ctrl", "Win", "Left"],
        desktop_right: ["Ctrl", "Win", "Right"],
        desktop_new: ["Ctrl", "Win", "D"],
        desktop_close: ["Ctrl", "Win", "F4"],
        cast_connect: ["Win", "K"],
        action_center: ["Win", "A"],
        audio_flyout_win11: ["Ctrl", "Win", "V"],
        notification_center: ["Win", "N"],
        project_display: ["Win", "P"],
        windows_settings: ["Win", "I"],
        task_manager: ["Ctrl", "Shift", "Escape"],
        power_user_menu: ["Win", "X"],
        file_explorer: ["Win", "E"],
        windows_search: ["Win", "S"],
        run_dialog: ["Win", "R"],
        clipboard_win: ["Win", "V"],
        emoji_panel: ["Win", ";"],
        screen_snip: ["Win", "Shift", "S"],
        start_menu: ["Win"],
        zoom_in: ["Ctrl", "="],
        zoom_out: ["Ctrl", "-"],
        zoom_reset: ["Ctrl", "0"],
        browser_back: ["Alt", "Left"],
        browser_forward: ["Alt", "Right"],
        tab_new: ["Ctrl", "T"],
        tab_close: ["Ctrl", "W"],
        tab_reopen: ["Ctrl", "Shift", "T"],
        tab_next: ["Ctrl", "Tab"],
        tab_prev: ["Ctrl", "Shift", "Tab"],
      };
      const keys = sysChords[id] || ["Win", "Tab"];
      setOverlayClosedState({ immediateHide: true });
      sendToDaemon({ cmd: "send_chord", keys, delayBeforeMs: 35 });
      return { ok: true };
    }

    case "kaona_speech": {
      const ks = (liveState.logiSync && liveState.logiSync.kaonaSpeechShortcuts) || {};
      const modeMap = {
        handsfree: ks.handsfree || "Ctrl+Shift+Alt",
        ptt: ks.ptt || "RightCtrl",
        vision_aware: ks.visionAware || "Alt+!",
        prompt_architect: ks.promptArchitect || "Alt+Shift+A",
        command_rewrite: ks.commandRewrite || "Alt+:",
        quick_rephrase: ks.quickRephrase || "Alt+;",
        paste_last: ks.pasteLast || "Shift+Alt+Z",
      };
      const rawChord = modeMap[action.mode || "handsfree"] || "Ctrl+Shift+Alt";
      const keys = String(rawChord)
        .split("+")
        .map((k) => k.trim())
        .filter(Boolean);
      setOverlayClosedState({ immediateHide: true });
      if (keys.length > 0) {
        sendToDaemon({ cmd: "send_chord", keys, delayBeforeMs: 35 });
      }
      return { ok: true };
    }

    case "media": {
      sendToDaemon({ cmd: "media_control", action: action.mediaCmd || "play_pause" });
      return { ok: true };
    }

    case "color_picker": {
      const fmt = action.format || currentConfig.settings.defaultColorFormat || "HEX";
      // Pick pixel right where the wheel was opened (before overlay drew over it!) or specified coords
      setOverlayClosedState({ immediateHide: true });
      await new Promise((r) => setTimeout(r, 45));
      return await performColorPick(fmt, context.coords || null);
    }

    case "kaona_capture": {
      setOverlayClosedState({ immediateHide: true });
      await sleepMs(35);
      return await triggerKaonaCapture(action.mode || "photo", {
        lastForeground: liveState.lastForeground,
        sendToDaemon,
      });
    }

    case "ai_agent": {
      setOverlayClosedState({ immediateHide: true });
      await sleepMs(30);
      return await executeAiAgentCommand(action, {
        lastForeground: liveState.lastForeground,
        sendToDaemon,
        executeWheelAction,
        rgbToOklch,
      });
    }

    case "creative_action": {
      setOverlayClosedState({ immediateHide: true });
      await sleepMs(25);
      return await executeCreativeCommand(action, {
        lastForeground: liveState.lastForeground,
        sendToDaemon,
        executeWheelAction,
      });
    }

    case "audio_device": {
      setOverlayClosedState({ immediateHide: true });
      const op = action.operation || "cycle_output";
      if (op === "set_device" && action.deviceId) {
        sendToDaemon({
          cmd: "set_audio_device",
          deviceId: action.deviceId,
          flow: action.flow || "render",
        });
      } else {
        sendToDaemon({
          cmd: "cycle_audio_device",
          flow: op === "cycle_input" || action.flow === "capture" ? "capture" : "render",
        });
      }
      return { ok: true };
    }

    case "selection_action": {
      setOverlayClosedState({ immediateHide: true });
      if (!(await ensureSensitiveApproved(configGuard.describeSensitiveAction(action)))) {
        return { ok: false, blocked: true };
      }
      await sleepMs(30);
      suppressClipboardWatchUntil = Date.now() + 900;
      return await executeSelectionAction(action, {
        lastForeground: liveState.lastForeground,
        sendToDaemon,
        rgbToOklch,
        broadcast,
        addRoadmapNote,
        openOverlayTool,
        launchKaonaEcosystemApp,
        locale: resolveEffectiveLocale(
          currentConfig && currentConfig.settings && currentConfig.settings.language
        ),
      });
    }

    case "drop_file_action": {
      if (action.operation !== "lan_qr_share") {
        setOverlayClosedState({ immediateHide: true });
      }
      return await executeDropFileAction(action);
    }

    case "scene": {
      setOverlayClosedState({ immediateHide: true });
      return await executeDesktopScene(action.sceneId);
    }

    case "file_quick_action": {
      setOverlayClosedState({ immediateHide: true });
      return await executeFileQuickAction(action.operation);
    }

    case "app_audio": {
      const op = action.operation || "mute_foreground";
      if (op === "toggle_session") {
        sendToDaemon({
          cmd: "set_app_volume",
          pid: Number(action.pid) || 0,
          exeName: String(action.exeName || ""),
          toggleMute: true,
        });
      } else {
        const fgPid = Number(liveState.lastForeground.pid) || 0;
        const fgExe = String(liveState.lastForeground.exeName || "");
        if (op === "mute_foreground") {
          sendToDaemon({ cmd: "set_app_volume", pid: fgPid, exeName: fgExe, toggleMute: true });
        } else if (op === "vol_up_foreground") {
          sendToDaemon({ cmd: "set_app_volume", pid: fgPid, exeName: fgExe, delta: 10 });
        } else if (op === "vol_down_foreground") {
          sendToDaemon({ cmd: "set_app_volume", pid: fgPid, exeName: fgExe, delta: -10 });
        }
      }
      return { ok: true };
    }

    case "kaona_bridge": {
      setOverlayClosedState({ immediateHide: true });
      return await launchKaonaEcosystemApp(action.appId);
    }

    case "open_studio": {
      setOverlayClosedState({ immediateHide: true });
      openOrFocusStudio(action.tab || "wheel");
      return { ok: true };
    }

    case "mouse_dpi": {
      setOverlayClosedState({ immediateHide: true });
      const op = action.operation || "cycle";
      if (op === "set_custom") {
        const dpi = Math.max(100, Math.min(16000, Math.round(Number(action.customDpi) || 1200)));
        const speed = Math.max(1, Math.min(20, Math.round(Number(action.customWinSpeed) || dpiToWinSpeed(dpi))));
        const label = action.customLabel || `${dpi} DPI`;
        const applied = applyMouseDpiPreset({ id: "custom_" + dpi, label, dpi, winSpeed: speed }, true);
        return { ok: !!applied, preset: applied };
      }
      if (op === "set_preset" && action.presetId) {
        const list = getMouseDpiPresets();
        const found = list.find((p) => p.id === action.presetId) || list[0];
        const applied = applyMouseDpiPreset(found, true);
        return { ok: !!applied, preset: applied };
      }
      if (op === "step_up" || op === "step_down") {
        const applied = cycleMouseDpiPreset(op === "step_up" ? 1 : -1);
        return { ok: !!applied, preset: applied };
      }
      const applied = cycleMouseDpiPreset(1);
      return { ok: !!applied, preset: applied };
    }

    case "bluetooth_device": {
      setOverlayClosedState({ immediateHide: true });
      const result = await connectBluetoothAudio(action);
      return { ok: result.ok };
    }

    default:
      return { ok: false };
  }
}

function findExecutableOnPath(cmdName) {
  if (!cmdName || typeof cmdName !== "string") return "";
  if (path.isAbsolute(cmdName)) return fs.existsSync(cmdName) ? cmdName : "";
  const extraDirs =
    process.platform === "darwin"
      ? ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
      : process.platform === "linux"
        ? [path.join(os.homedir(), ".local", "bin"), "/usr/local/bin", "/usr/bin", "/bin", "/snap/bin"]
        : [];
  const pathDirs = String(process.env.PATH || "")
    .split(path.delimiter)
    .filter(Boolean);
  for (const dir of [...pathDirs, ...extraDirs]) {
    const full = path.join(dir, cmdName);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isFile()) return full;
    } catch {}
  }
  return "";
}

function spawnFirstAvailableLinuxCmd(candidates) {
  for (const [bin, args] of candidates) {
    const resolved = findExecutableOnPath(bin);
    if (resolved) {
      try {
        spawn(resolved, args || [], { detached: true, stdio: "ignore" }).unref();
        return true;
      } catch {}
    }
  }
  return false;
}

function spawnCrossPlatformApp(targetPath, args = []) {
  const cleanTarget = String(targetPath || "").trim();
  if (!cleanTarget) return false;
  const cleanArgs = Array.isArray(args) ? args.filter((a) => a !== undefined && a !== null && String(a) !== "") : [];
  if (process.platform === "darwin" && cleanTarget.toLowerCase().endsWith(".app")) {
    const openArgs = ["-a", cleanTarget];
    if (cleanArgs.length > 0) {
      openArgs.push("--args", ...cleanArgs);
    }
    spawn("/usr/bin/open", openArgs, { detached: true, stdio: "ignore" }).unref();
    return true;
  }
  if (process.platform === "linux" && cleanTarget.toLowerCase().endsWith(".desktop")) {
    const gtkLaunch = findExecutableOnPath("gtk-launch");
    if (gtkLaunch) {
      spawn(gtkLaunch, [path.basename(cleanTarget), ...cleanArgs], { detached: true, stdio: "ignore" }).unref();
      return true;
    }
  }
  spawn(cleanTarget, cleanArgs, {
    detached: true,
    stdio: "ignore",
    windowsHide: false,
  }).unref();
  return true;
}

const BLOCKED_URL_SCHEMES = new Set([
  "file:",
  "smb:",
  "javascript:",
  "vbscript:",
  "data:",
  "jar:",
  "ms-msdt:",
  "search-ms:",
  "search:",
  "ms-officecmd:",
  "ms-appinstaller:",
  "ms-cxh:",
  "ms-cxh-full:",
  "shell:",
]);

async function launchTarget(action) {
  try {
    const kind = action.targetKind || "app";
    let target = String(action.target || "").trim();
    if (!target) return { ok: false };

    // Single sink for wheel slices, remapped buttons, tap action and macro
    // "launch" steps: imported or synced targets are confirmed on first use.
    const sensitive = configGuard.describeSensitiveAction({ ...action, type: "open_target" });
    if (!(await ensureSensitiveApproved(sensitive))) {
      return { ok: false, blocked: true };
    }

    // Elevated (Administrator mode): everything this process starts would run
    // as Administrator too. Only folders and web links stay allowed.
    if (!["folder", "special_folder", "url"].includes(kind) && (await isProcessElevated())) {
      broadcast("toast:notify", {
        label: msgLocale(
          "Mode Administrateur : les commandes et programmes ne sont pas lancés. Relancez Kaona Wheel normalement pour les utiliser.",
          "Administrator mode: commands and programs are not launched. Restart Kaona Wheel normally to use them."
        ),
        icon: "Shield",
      });
      return { ok: false, blocked: true, reason: "elevated" };
    }

    if (kind === "special_folder") {
      try {
        target = app.getPath(target);
      } catch {
        target = path.join(os.homedir(), "Downloads");
      }
      await shell.openPath(target);
      return { ok: true };
    }

    if (kind === "url") {
      // "example.com", "localhost:3000" → https://… ; "mailto:", "spotify:", "x://" keep their scheme.
      if (!/^[a-z][a-z0-9+.-]*:(?!\d)/i.test(target)) {
        target = "https://" + target;
      }
      let scheme = "";
      try {
        scheme = new URL(target).protocol.toLowerCase();
      } catch {
        return { ok: false, error: "INVALID_URL" };
      }
      // Local files, network shares and script handlers are never opened
      // through a "link" slice: use a file or folder slice for local paths.
      if (BLOCKED_URL_SCHEMES.has(scheme)) {
        broadcast("toast:notify", {
          label: msgLocale(`Lien refusé (schéma ${scheme})`, `Link refused (${scheme} scheme)`),
          icon: "AlertTriangle",
        });
        return { ok: false, blocked: true, reason: "scheme" };
      }
      await shell.openExternal(target);
      return { ok: true };
    }

    if (kind === "cli") {
      const showTerm = !!action.showTerminal;
      if (process.platform === "win32") {
        if (showTerm) {
          spawn("cmd.exe", ["/c", "start", "powershell.exe", "-NoExit", "-Command", target], {
            detached: true,
            stdio: "ignore",
          }).unref();
        } else {
          spawn("powershell.exe", ["-NoProfile", "-WindowStyle", "Hidden", "-Command", target], {
            detached: true,
            stdio: "ignore",
            windowsHide: true,
          }).unref();
        }
      } else if (process.platform === "darwin") {
        if (showTerm) {
          const escaped = String(target).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
          spawn("osascript", ["-e", `tell application "Terminal"\nactivate\ndo script "${escaped}"\nend tell`], {
            detached: true,
            stdio: "ignore",
          }).unref();
        } else {
          const shBin = process.env.SHELL || "/bin/zsh";
          spawn(shBin, ["-lc", target], { detached: true, stdio: "ignore" }).unref();
        }
      } else {
        const shBin = process.env.SHELL || "/bin/bash";
        if (showTerm) {
          const keepOpenCmd = `${target}; exec ${shBin}`;
          const launched = spawnFirstAvailableLinuxCmd([
            ["x-terminal-emulator", ["-e", shBin, "-lc", keepOpenCmd]],
            ["gnome-terminal", ["--", shBin, "-lc", keepOpenCmd]],
            ["ptyxis", ["--", shBin, "-lc", keepOpenCmd]],
            ["konsole", ["-e", shBin, "-lc", keepOpenCmd]],
            ["xfce4-terminal", ["-x", shBin, "-lc", keepOpenCmd]],
            ["kitty", [shBin, "-lc", keepOpenCmd]],
            ["alacritty", ["-e", shBin, "-lc", keepOpenCmd]],
          ]);
          if (!launched) {
            spawn(shBin, ["-lc", target], { detached: true, stdio: "ignore" }).unref();
          }
        } else {
          spawn(shBin, ["-lc", target], { detached: true, stdio: "ignore" }).unref();
        }
      }
      return { ok: true };
    }

    // .exe, .app, .desktop, .lnk, command on PATH, folder, or document
    const parsedArgs = action.args && String(action.args).trim() ? String(action.args).trim().split(/\s+/) : [];
    if (process.platform === "darwin" && target.toLowerCase().endsWith(".app")) {
      spawnCrossPlatformApp(target, parsedArgs);
      return { ok: true };
    }
    if (process.platform === "linux" && target.toLowerCase().endsWith(".desktop")) {
      spawnCrossPlatformApp(target, parsedArgs);
      return { ok: true };
    }
    if (parsedArgs.length > 0) {
      spawnCrossPlatformApp(target, parsedArgs);
    } else if (
      process.platform !== "win32" &&
      !path.isAbsolute(target) &&
      !target.includes("/") &&
      !fs.existsSync(target) &&
      findExecutableOnPath(target)
    ) {
      spawnCrossPlatformApp(findExecutableOnPath(target), []);
    } else {
      await shell.openPath(target);
    }
    return { ok: true };
  } catch (err) {
    console.error("[Kaona Wheel] launchTarget error:", err);
    return { ok: false, error: String(err) };
  }
}

let jsMacroAbort = false;
const sleepMs = (ms) => new Promise((r) => setTimeout(r, Math.max(0, ms)));

async function runSmartActionSequence(macro) {
  jsMacroAbort = false;
  const macroId = macro.id || "smart_action";
  const loops =
    macro.playbackMode === "repeat_n" ? Math.max(1, Number(macro.repeatCount) || 1) : 1;

  liveState.macro = {
    running: true,
    macroId,
    mode: macro.playbackMode || "once",
    iteration: 1,
  };
  broadcast("macro:state", liveState.macro);

  try {
    for (let iter = 1; iter <= loops; iter++) {
      if (jsMacroAbort) break;
      liveState.macro.iteration = iter;
      broadcast("macro:state", liveState.macro);

      for (const step of macro.steps || []) {
        if (jsMacroAbort) break;
        if (!step || typeof step !== "object") continue;

        if (step.type === "delay") {
          await sleepMs(step.ms ?? step.delayMs ?? 150);
          continue;
        }

        if (step.type === "launch") {
          await launchTarget({
            targetKind: step.targetKind || "file",
            target: step.target || "",
            args: step.args || "",
            showTerminal: !!step.showTerminal,
          });
        } else if (step.type === "window_snap") {
          sendToDaemon({
            cmd: "snap_window",
            hwnd: liveState.lastForeground.hwnd || 0,
            mode: step.snapMode || "left",
          });
        } else if (step.type === "system_action") {
          await executeWheelAction({
            type: "system_action",
            actionId: step.actionId || "task_view",
          });
        } else if (step.type === "kaona_speech") {
          await executeWheelAction({
            type: "kaona_speech",
            mode: step.speechMode || "handsfree",
          });
        } else if (step.type === "chord" && Array.isArray(step.keys)) {
          sendToDaemon({ cmd: "send_chord", keys: step.keys, delayBeforeMs: 10 });
        } else if (step.type === "text") {
          const clipText = (await clip.readText()) || "";
          const expanded = String(step.text || "").replace(/\{clipboard\}/gi, clipText);
          sendToDaemon({ cmd: "type_text", text: expanded, delayBeforeMs: 10 });
        } else {
          sendToDaemon({
            cmd: "run_macro",
            macroId: `${macroId}_step`,
            mode: "once",
            repeatCount: 1,
            coordMode: macro.coordMode || "relative_cursor",
            steps: [{ ...step, delayMs: 5 }],
          });
        }

        const waitAfter =
          macro.macroType === "no_delay"
            ? 15
            : macro.macroType === "fixed_delay"
            ? 21
            : typeof step.delayMs === "number"
            ? step.delayMs
            : 35;
        if (waitAfter > 0 && !jsMacroAbort) {
          await sleepMs(waitAfter);
        }
      }
    }
  } finally {
    liveState.macro = { running: false, macroId, mode: "idle", iteration: 0 };
    broadcast("macro:state", liveState.macro);
  }
}

async function runMacroNative(macro) {
  if (!macro || !Array.isArray(macro.steps)) return;

  const hasHighLevelStep = macro.steps.some((s) =>
    ["launch", "window_snap", "system_action", "kaona_speech"].includes(s.type)
  );
  if (hasHighLevelStep) {
    runSmartActionSequence(macro);
    return;
  }

  const clipText = (await clip.readText()) || "";
  const expandedSteps = macro.steps.map((s) => {
    let next = s;
    if (s.type === "text" && typeof s.text === "string") {
      next = { ...next, text: s.text.replace(/\{clipboard\}/gi, clipText) };
    }
    if (macro.macroType === "no_delay" && s.type !== "delay") {
      next = { ...next, delayMs: 12 };
    } else if (macro.macroType === "fixed_delay" && s.type !== "delay") {
      next = { ...next, delayMs: 21 };
    }
    return next;
  });
  sendToDaemon({
    cmd: "run_macro",
    macroId: macro.id || "ad_hoc",
    mode: macro.playbackMode || "once",
    repeatCount: macro.repeatCount || 1,
    coordMode: macro.coordMode || "relative_cursor",
    steps: expandedSteps,
  });
}

async function performColorPick(format = "HEX", coords = null) {
  const req = { cmd: "pick_color" };
  if (coords && typeof coords.x === "number" && typeof coords.y === "number") {
    req.x = coords.x;
    req.y = coords.y;
  }
  const picked = await requestFromDaemon(req, 800);
  if (!picked) return { ok: false };

  const hex = picked.hex || "#000000";
  const rgb = `rgb(${picked.r}, ${picked.g}, ${picked.b})`;
  const oklch = rgbToOklch(picked.r, picked.g, picked.b);

  const copiedValue = format === "RGB" ? rgb : format === "OKLCH" ? oklch : hex;
  await clip.writeText(copiedValue);

  const entry = {
    id: `col_${Date.now()}`,
    hex,
    rgb,
    oklch,
    copiedFormat: format,
    copiedValue,
    pickedAt: new Date().toISOString(),
  };

  currentConfig.eyedropperHistory = [
    entry,
    ...(currentConfig.eyedropperHistory || []).filter((c) => c.hex !== hex),
  ].slice(0, 24);
  persistConfig();
  broadcast("color:picked", entry);
  broadcast("config:updated", currentConfig);
  return { ok: true, entry };
}

// ─── Installed Start Menu / Applications & Kaona Ecosystem Bridge ────────────
async function listInstalledStartMenuApps(forceRefresh = false) {
  if (cachedInstalledApps && !forceRefresh) return cachedInstalledApps;

  if (process.platform === "darwin") {
    const appDirs = [
      "/Applications",
      "/System/Applications",
      "/System/Applications/Utilities",
      path.join(os.homedir(), "Applications"),
    ];
    const seen = new Set();
    const results = [];
    for (const dir of appDirs) {
      if (!fs.existsSync(dir)) continue;
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const ent of entries) {
        if (results.length >= 160) break;
        if (!ent.name.endsWith(".app")) continue;
        const full = path.join(dir, ent.name);
        const appName = ent.name.slice(0, -4);
        const key = appName.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        let iconDataUrl = "";
        try {
          const nImg = await app.getFileIcon(full, { size: "normal" });
          if (nImg && !nImg.isEmpty()) iconDataUrl = nImg.toDataURL();
        } catch {}
        results.push({
          name: appName,
          exeName: appName,
          targetPath: full,
          lnkPath: full,
          args: "",
          iconDataUrl,
        });
      }
    }
    results.sort((a, b) => a.name.localeCompare(b.name, "fr"));
    cachedInstalledApps = results;
    return results;
  }

  if (process.platform === "linux") {
    const resolveLinuxDesktopIcon = (iconRef) => {
      const ref = String(iconRef || "").trim();
      if (!ref) return "";
      const candidates = path.isAbsolute(ref)
        ? [ref]
        : [
            `/usr/share/icons/hicolor/128x128/apps/${ref}.png`,
            `/usr/share/icons/hicolor/64x64/apps/${ref}.png`,
            `/usr/share/icons/hicolor/256x256/apps/${ref}.png`,
            `/usr/share/icons/hicolor/48x48/apps/${ref}.png`,
            `/usr/share/pixmaps/${ref}.png`,
            path.join(os.homedir(), ".local", "share", "icons", "hicolor", "128x128", "apps", `${ref}.png`),
            path.join(os.homedir(), ".local", "share", "icons", `${ref}.png`),
          ];
      for (const p of candidates) {
        try {
          if (fs.existsSync(p)) {
            const img = nativeImage.createFromPath(p);
            if (img && !img.isEmpty()) {
              return img.resize({ width: 32, height: 32 }).toDataURL();
            }
          }
        } catch {}
      }
      return "";
    };
    const desktopDirs = [
      "/usr/share/applications",
      "/var/lib/flatpak/exports/share/applications",
      "/var/lib/snapd/desktop/applications",
      path.join(os.homedir(), ".local", "share", "applications"),
    ];
    const seen = new Set();
    const results = [];
    for (const dir of desktopDirs) {
      if (!fs.existsSync(dir)) continue;
      let files = [];
      try {
        files = fs.readdirSync(dir);
      } catch {
        continue;
      }
      for (const fn of files) {
        if (results.length >= 160) break;
        if (!fn.endsWith(".desktop")) continue;
        const full = path.join(dir, fn);
        try {
          const raw = fs.readFileSync(full, "utf8");
          if (/^NoDisplay\s*=\s*true/m.test(raw) || /^Hidden\s*=\s*true/m.test(raw)) continue;
          const nameM = raw.match(/^Name\s*=\s*(.+)$/m);
          const execM = raw.match(/^Exec\s*=\s*(.+)$/m);
          const iconM = raw.match(/^Icon\s*=\s*(.+)$/m);
          if (!nameM || !execM) continue;
          const appName = nameM[1].trim();
          const execClean = execM[1]
            .replace(/%[fFuUdDnNickvm]/g, "")
            .trim()
            .replace(/^"([^"]+)".*$/, "$1")
            .split(/\s+/)[0];
          if (!appName || !execClean) continue;
          const key = appName.toLowerCase();
          if (seen.has(key)) continue;
          seen.add(key);
          results.push({
            name: appName,
            exeName: path.basename(execClean),
            targetPath: execClean,
            lnkPath: full,
            args: "",
            iconDataUrl: iconM ? resolveLinuxDesktopIcon(iconM[1]) : "",
          });
        } catch {}
      }
    }
    results.sort((a, b) => a.name.localeCompare(b.name, "fr"));
    cachedInstalledApps = results;
    return results;
  }

  if (process.platform !== "win32") return [];

  const roots = [
    path.join(process.env.ProgramData || "C:\\ProgramData", "Microsoft\\Windows\\Start Menu\\Programs"),
    path.join(process.env.APPDATA || "", "Microsoft\\Windows\\Start Menu\\Programs"),
  ];

  const lnkFiles = [];
  function walk(dir, depth = 0) {
    if (depth > 4 || !fs.existsSync(dir)) return;
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.isFile() && ent.name.toLowerCase().endsWith(".lnk")) {
        if (!/uninstall|désinstaller|readme|help|aide/i.test(ent.name)) {
          lnkFiles.push(full);
        }
      }
    }
  }
  roots.forEach((r) => walk(r, 0));

  const seen = new Set();
  const results = [];

  for (const lnk of lnkFiles) {
    if (results.length >= 160) break;
    try {
      const parsed = shell.readShortcutLink(lnk);
      const target = parsed.target || "";
      if (!target || !target.toLowerCase().endsWith(".exe") || !fs.existsSync(target)) continue;
      const key = target.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);

      const appName = path.basename(lnk, ".lnk");
      let iconDataUrl = "";
      try {
        const nImg = await app.getFileIcon(target, { size: "normal" });
        if (nImg && !nImg.isEmpty()) {
          iconDataUrl = nImg.toDataURL();
        }
      } catch {}

      results.push({
        name: appName,
        exeName: path.basename(target),
        targetPath: target,
        lnkPath: lnk,
        args: parsed.args || "",
        iconDataUrl,
      });
    } catch {}
  }

  results.sort((a, b) => a.name.localeCompare(b.name, "fr"));
  cachedInstalledApps = results;
  return results;
}

function getKaonaEcosystemCatalog() {
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  const priv = loadPrivateIntegrations();
  const privExtraAppPaths = (priv && priv.extraAppPaths) || {};
  const isFr =
    resolveEffectiveLocale(currentConfig && currentConfig.settings && currentConfig.settings.language) === "fr";
  const candidates = [
    {
      id: "kaona-capture",
      name: "Kaona Capture",
      subtitle: isFr ? "Capture d'écran & Enregistreur vidéo" : "Screen Capture & Video Recorder",
      color: "#59ab4f",
      paths: [path.join(localAppData, "Programs", "Kaona Capture", "Kaona Capture.exe")],
      webUrl: "https://os.lucasmoreau.fr/kaona-capture",
    },
    {
      id: "kaona-speech",
      aliases: ["kaona-flow"],
      name: "Kaona Speech",
      subtitle: isFr ? "Dictée Vocale IA & Prompt Architect" : "AI Voice Dictation & Prompt Architect",
      color: "#d3d3d3",
      paths: [path.join(localAppData, "Programs", "Kaona Speech", "Kaona Speech.exe")],
      webUrl: "https://os.lucasmoreau.fr/kaona-speech",
    },
    {
      id: "kaona-darkroom",
      name: "Kaona Darkroom",
      subtitle: isFr ? "Chambre Noire Photo RAW & LUTs 33³" : "RAW Photo Darkroom & 3D LUTs",
      color: "#46675e",
      paths: [
        path.join(localAppData, "Kaona Darkroom", "kaona-darkroom.exe"),
        path.join(localAppData, "Programs", "Kaona Darkroom", "Kaona Darkroom.exe"),
      ],
      webUrl: "https://os.lucasmoreau.fr/kaona-darkroom",
    },
    {
      id: "kaona-video",
      name: "Kaona Video",
      subtitle: isFr ? "Salle de Projection 4K HDR & Direct Play" : "4K HDR Cinema Player & Direct Play",
      color: "#736cc3",
      paths: [
        path.join(localAppData, "Kaona Video", "kaona-video.exe"),
        path.join(localAppData, "Programs", "Kaona Video", "Kaona Video.exe"),
      ],
      webUrl: "https://os.lucasmoreau.fr/kaona-video",
    },
    {
      id: "kaona-music",
      name: "Kaona Music",
      subtitle: isFr ? "Lecteur Audio Hi-Res FLAC & DSP 10 bandes" : "Hi-Res FLAC Audio Player & 10-Band DSP",
      color: "#a14f6e",
      paths: [
        path.join(localAppData, "Kaona Music", "kaona-app.exe"),
        path.join(localAppData, "Programs", "Kaona", "Kaona.exe"),
        path.join(localAppData, "Kaona", "Kaona.exe"),
      ],
      webUrl: "https://os.lucasmoreau.fr/kaona-music",
    },
    {
      id: "kaona-sample",
      name: "Kaona Sample",
      subtitle: isFr ? "Bibliothèque de Samples & Sound Design" : "Sample Library & Sound Design",
      color: "#5fa89b",
      paths: [path.join(localAppData, "Programs", "Kaona Sample", "Kaona Sample.exe")],
      webUrl: "https://os.lucasmoreau.fr",
    },
    {
      id: "kaona-sun",
      name: "Kaona Sun",
      subtitle: isFr ? "Ambiance Lumineuse & Confort Écran" : "Display Warmth & Visual Comfort",
      color: "#e6a23c",
      paths: [
        path.join(localAppData, "Kaona Sun", "kaona-sun.exe"),
        path.join(localAppData, "Programs", "Kaona Sun", "Kaona Sun.exe"),
      ],
      webUrl: "https://os.lucasmoreau.fr",
    },
    {
      id: "kaona-os",
      name: "Kaona OS",
      subtitle: isFr ? "Environnement & Portail Unifié Kaona" : "Unified Kaona Workspace & Hub",
      color: "#8b7cf6",
      paths: [
        path.join(localAppData, "Kaona OS", "kaona-os.exe"),
        path.join(localAppData, "Programs", "Kaona OS", "Kaona OS.exe"),
      ],
      webUrl: "https://os.lucasmoreau.fr",
    },
    {
      id: "kaona-pdf",
      name: "Kaona PDF",
      subtitle: isFr ? "Studio PDF Vectoriel, Signatures & SHA-256" : "Vector PDF Studio, Signatures & SHA-256",
      color: "#a8ab4f",
      paths: [path.join(localAppData, "Programs", "Kaona PDF", "Kaona PDF.exe")],
      webUrl: "https://os.lucasmoreau.fr/kaona-pdf",
    },
    {
      id: "kaona-create",
      name: "Kaona Create",
      subtitle: isFr ? "Studio Graphique & Création Visuelle" : "Graphic Design & Visual Creation Studio",
      color: "#c88a55",
      paths: [path.join(localAppData, "Programs", "Kaona Create", "Kaona Create.exe")],
      webUrl: "https://os.lucasmoreau.fr",
    },
  ];

  return candidates.map((item) => {
    const customPaths = Array.isArray(privExtraAppPaths[item.id]) ? privExtraAppPaths[item.id] : [];
    const extraPaths =
      process.platform === "darwin"
        ? [
            `/Applications/${item.name}.app`,
            path.join(os.homedir(), "Applications", `${item.name}.app`),
          ]
        : process.platform === "linux"
          ? [
              `/usr/bin/${item.id}`,
              `/opt/${item.id}/${item.id}`,
              `/opt/${item.name}/${item.id}`,
              path.join(os.homedir(), ".local", "bin", item.id),
            ]
          : [];
    const installedPath =
      [...item.paths, ...customPaths, ...extraPaths].find((p) => p && fs.existsSync(p)) || null;
    return {
      id: item.id,
      aliases: item.aliases || [],
      name: item.name,
      subtitle: item.subtitle,
      color: item.color,
      installed: !!installedPath,
      installedPath,
      webUrl: item.webUrl,
    };
  });
}

async function launchKaonaEcosystemApp(appId) {
  if (appId === "kaona-video-veille-lg") {
    const catalog = getKaonaEcosystemCatalog();
    const vid = catalog.find((c) => c.id === "kaona-video");
    if (vid && vid.installedPath) {
      spawnCrossPlatformApp(vid.installedPath, ["--veille-lg"]);
      broadcast("toast:notify", {
        label: msgLocale("Kaona Video · Mode Cinéma activé", "Kaona Video · Cinema Mode enabled"),
        icon: "Tv",
      });
      return { ok: true, mode: "native_args" };
    }
    sendToDaemon({ cmd: "sunset_action", action: "cinema_dimmer" });
    return { ok: true, mode: "fallback_sunset" };
  }
  const catalog = getKaonaEcosystemCatalog();
  const entry = catalog.find((c) => c.id === appId || (c.aliases && c.aliases.includes(appId)));
  if (!entry) return { ok: false };
  if (entry.installedPath) {
    if (process.platform === "darwin" && entry.installedPath.toLowerCase().endsWith(".app")) {
      spawnCrossPlatformApp(entry.installedPath, []);
    } else {
      await shell.openPath(entry.installedPath);
    }
    return { ok: true, mode: "native" };
  }
  await shell.openExternal(entry.webUrl);
  return { ok: true, mode: "web" };
}

// ─── Clipboard Preservation, Desktop Scenes & Smart File/Media Actions ───────
/**
 * Snapshot of the clipboard taken before a selection probe (Ctrl+C) and the
 * matching restore. Only text or an image can be put back. Content a password
 * manager marked confidential is cleared instead of being written back in
 * clear text without its marker (the OS history would then record it).
 */
async function snapshotClipboardForRestore() {
  const snap = { text: "", image: null, confidential: false };
  try {
    const formats = (await clip.formats());
    snap.confidential =
      hasConfidentialElectronFormats(formats) || isConfidentialForegroundApp() || !!liveState.lastClipboardConfidential;
    if (formats.some((f) => f.startsWith("image/"))) {
      const img = await clip.readImage();
      if (img) snap.image = img;
    }
    snap.text = (await clip.readText()) || "";
  } catch {}
  return snap;
}

async function restoreClipboardSnapshot(snap) {
  try {
    if (!snap || snap.confidential) clip.clear();
    else if (snap.image) await clip.writeImage(snap.image);
    else await clip.writeText(snap.text);
  } catch {}
}

async function withPreservedClipboard(fn) {
  suppressClipboardWatchUntil = Date.now() + 1400;
  const snap = await snapshotClipboardForRestore();
  try {
    return await fn(snap.confidential ? "" : snap.text);
  } finally {
    await restoreClipboardSnapshot(snap);
  }
}

async function probeSelectedTextPreservingClipboard() {
  return withPreservedClipboard(async (fallbackText) => {
    try {
      await clip.writeText("");
    } catch {}
    sendToDaemon({
      cmd: "copy_from_target",
      hwnd: (liveState.lastForeground && liveState.lastForeground.hwnd) || 0,
    });
    await sleepMs(155);
    const copied = ((await clip.readText()) || "").trim();
    return copied || (fallbackText || "").trim();
  });
}

function findFfmpegBinary() {
  if (process.platform === "win32") {
    const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
    const wingetPkgRoot = path.join(localAppData, "Microsoft", "WinGet", "Packages");
    if (fs.existsSync(wingetPkgRoot)) {
      try {
        for (const pkg of fs.readdirSync(wingetPkgRoot)) {
          if (!/ffmpeg/i.test(pkg)) continue;
          const pkgDir = path.join(wingetPkgRoot, pkg);
          for (const sub of fs.readdirSync(pkgDir)) {
            const candidate = path.join(pkgDir, sub, "bin", "ffmpeg.exe");
            if (fs.existsSync(candidate)) return candidate;
          }
        }
      } catch {}
    }
    const fallbacks = [
      "C:\\ffmpeg\\bin\\ffmpeg.exe",
    ];
    for (const f of fallbacks) {
      if (fs.existsSync(f)) return f;
    }
  } else {
    const resolved = findExecutableOnPath("ffmpeg");
    if (resolved) return resolved;
  }
  return "ffmpeg";
}

async function executeDesktopScene(sceneId) {
  const outputs = (liveState.audioDevices && liveState.audioDevices.outputs) || [];

  if (sceneId === "scene_cinema_lg") {
    const tvOrSoundbar = outputs.find((d) => /\btv\b|hdmi|oled|soundbar|barre de son|television|téléviseur/i.test(d.name));
    if (tvOrSoundbar) {
      sendToDaemon({ cmd: "set_audio_device", deviceId: tvOrSoundbar.id, flow: "render" });
    }
    toggleKeepAwakeState(true);
    sendToDaemon({ cmd: "sunset_action", action: "cinema_dimmer" });
    await launchKaonaEcosystemApp("kaona-video");
    broadcast("toast:notify", {
      label: msgLocale("Scène Cinéma activée", "Cinema Scene enabled"),
      icon: "Tv",
    });
    return { ok: true };
  }

  if (sceneId === "scene_studio_audio") {
    const studioCard = outputs.find((d) => /m-audio|focusrite|scarlett|motu|audient|steinberg|asio|studio/i.test(d.name));
    if (studioCard) {
      sendToDaemon({ cmd: "set_audio_device", deviceId: studioCard.id, flow: "render" });
    }
    const cat = getKaonaEcosystemCatalog();
    const sampleApp = cat.find((c) => c.id === "kaona-sample" && c.installed);
    await launchKaonaEcosystemApp(sampleApp ? "kaona-sample" : "kaona-music");
    broadcast("toast:notify", {
      label: msgLocale("Scène Studio Audio activée", "Audio Studio Scene enabled"),
      icon: "Headphones",
    });
    return { ok: true };
  }

  if (sceneId === "scene_dual_agent") {
    toggleKeepAwakeState(true);
    controlPomodoroState({ op: "set_duration", durationSec: 45 * 60, label: "Focus 45m" });
    controlPomodoroState({ op: "start" });
    await executeAiAgentCommand(
      { commandId: "agy_split_windows_50_50" },
      { lastForeground: liveState.lastForeground, sendToDaemon, executeWheelAction, rgbToOklch }
    );
    broadcast("toast:notify", {
      label: msgLocale("Scène Dual-Agent · Split 50/50 + Focus 45m", "Dual-Agent Scene · 50/50 Split + 45m Focus"),
      icon: "Columns2",
    });
    return { ok: true };
  }

  if (sceneId === "scene_end_session") {
    if (liveState.media && liveState.media.isPlaying) {
      sendToDaemon({ cmd: "media_control", action: "play_pause" });
    }
    if (!liveState.audio.micMuted) {
      sendToDaemon({ cmd: "toggle_mic_mute" });
    }
    toggleKeepAwakeState(false);
    controlPomodoroState({ op: "pause" });
    sendToDaemon({ cmd: "set_brightness", brightness: 100 });
    await sleepMs(180);
    sendToDaemon({ cmd: "lock_workstation" });
    return { ok: true };
  }

  return { ok: false };
}

async function executeFileQuickAction(operation) {
  if (operation === "url_open_kaona_video") {
    const rawUrl = await probeSelectedTextPreservingClipboard();
    const catalog = getKaonaEcosystemCatalog();
    const vid = catalog.find((c) => c.id === "kaona-video");
    if (vid && vid.installedPath && /^https?:\/\//i.test(rawUrl)) {
      spawnCrossPlatformApp(vid.installedPath, [rawUrl]);
      broadcast("toast:notify", { label: "Flux ouvert dans Kaona Video", icon: "Play" });
      return { ok: true };
    }
    if (/^https?:\/\//i.test(rawUrl)) {
      await shell.openExternal(rawUrl);
      return { ok: true };
    }
    await launchKaonaEcosystemApp("kaona-video");
    return { ok: true };
  }

  if (operation === "git_copy_status") {
    try {
      const cwdCandidates = [
        liveState.lastForeground.exePath ? path.dirname(liveState.lastForeground.exePath) : "",
        ROOT_DIR,
      ].filter(Boolean);
      const cwd = cwdCandidates.find((d) => fs.existsSync(path.join(d, ".git"))) || ROOT_DIR;
      const { stdout: stOut } = await execFileAsync("git", ["status", "-sb"], {
        cwd,
        windowsHide: true,
        timeout: 3500,
      });
      const { stdout: diffOut } = await execFileAsync("git", ["diff", "--stat"], {
        cwd,
        windowsHide: true,
        timeout: 3500,
      });
      const summary = `# Repo: ${path.basename(cwd)}\n${stOut.trim()}\n${diffOut.trim()}`.trim();
      await clip.writeText(summary);
      broadcast("toast:notify", { label: `Git Status copié (${path.basename(cwd)})`, icon: "GitBranch" });
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  }

  const inputPath = await captureSelectedExplorerFilePath();
  if (!inputPath || !fs.existsSync(inputPath)) {
    broadcast("toast:notify", {
      label: msgLocale(
        "Sélectionnez d’abord un fichier dans l’Explorateur",
        "Select a file in File Explorer / Finder first"
      ),
      icon: "AlertTriangle",
    });
    return { ok: false, error: msgLocale("Aucun fichier sélectionné", "No file selected") };
  }

  const dir = path.dirname(inputPath);
  const ext = path.extname(inputPath);
  const base = path.basename(inputPath, ext);
  const ffmpeg = findFfmpegBinary();

  try {
    if (operation === "img_resize_50" && /^\.(png|jpe?g)$/i.test(ext)) {
      const nImg = nativeImage.createFromPath(inputPath);
      if (nImg && !nImg.isEmpty()) {
        const sz = nImg.getSize();
        const resized = nImg.resize({
          width: Math.max(1, Math.round(sz.width / 2)),
          height: Math.max(1, Math.round(sz.height / 2)),
          quality: "best",
        });
        const outPath = path.join(dir, `${base}_50pct${ext}`);
        const buf = /^\.png$/i.test(ext) ? resized.toPNG() : resized.toJPEG(88);
        fs.writeFileSync(outPath, buf);
        broadcast("toast:notify", { label: `Créé : ${path.basename(outPath)}`, icon: "CheckCircle2" });
        return { ok: true, outPath };
      }
    }

    let outPath = "";
    let ffArgs = [];
    if (operation === "img_to_webp") {
      outPath = path.join(dir, `${base}.webp`);
      ffArgs = ["-y", "-i", inputPath, "-quality", "86", outPath];
    } else if (operation === "img_resize_50") {
      outPath = path.join(dir, `${base}_50pct${ext}`);
      ffArgs = ["-y", "-i", inputPath, "-vf", "scale=iw/2:ih/2", outPath];
    } else if (operation === "video_extract_wav") {
      outPath = path.join(dir, `${base}.wav`);
      ffArgs = ["-y", "-i", inputPath, "-vn", "-acodec", "pcm_s16le", "-ar", "48000", outPath];
    } else if (operation === "video_compress_mp4") {
      outPath = path.join(dir, `${base}_compact.mp4`);
      ffArgs = [
        "-y",
        "-i",
        inputPath,
        "-vcodec",
        "libx264",
        "-crf",
        "26",
        "-preset",
        "veryfast",
        "-acodec",
        "aac",
        "-b:a",
        "128k",
        outPath,
      ];
    }

    if (outPath && ffArgs.length > 0) {
      broadcast("toast:notify", { label: `Traitement de ${path.basename(inputPath)}…`, icon: "RefreshCw" });
      await execFileAsync(ffmpeg, ffArgs, { windowsHide: true, timeout: 120000 });
      broadcast("toast:notify", { label: `Prêt : ${path.basename(outPath)}`, icon: "CheckCircle2" });
      return { ok: true, outPath };
    }
  } catch (err) {
    broadcast("toast:notify", { label: "Échec de la conversion média", icon: "AlertTriangle" });
    return { ok: false, error: String(err) };
  }
  return { ok: false };
}

function formatBytesHuman(bytes) {
  if (!Number.isFinite(bytes) || bytes < 1024) return `${bytes || 0} o`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} Ko`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} Mo`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} Go`;
}

function computeFileSha256(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

// LAN share: one HTTP server bound to the LAN address only (not 0.0.0.0, so
// not on a VPN or other interfaces), links valid 25 minutes and for a few
// completed downloads, server closed as soon as no link is left.
const LAN_SHARE_TTL_MS = 25 * 60 * 1000;
const LAN_SHARE_MAX_DOWNLOADS = 3;
let lanShareHost = "";
let lanShareSweepTimer = null;

function closeLanShareServerIfIdle() {
  const now = Date.now();
  for (const [token, entry] of lanSharedFiles) {
    if (entry.expiresAt < now || entry.downloads >= LAN_SHARE_MAX_DOWNLOADS) lanSharedFiles.delete(token);
  }
  if (lanSharedFiles.size > 0 || !lanShareServer) return;
  try {
    lanShareServer.close();
  } catch {}
  lanShareServer = null;
  lanSharePort = 0;
  lanShareHost = "";
  if (lanShareSweepTimer) {
    clearInterval(lanShareSweepTimer);
    lanShareSweepTimer = null;
  }
}

function handleLanShareRequest(req, res) {
  const fail = (code, text) => {
    if (!res.headersSent) res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8" });
    res.end(text);
  };
  try {
    if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Method Not Allowed");
    const u = new URL(req.url || "/", "http://127.0.0.1");
    const parts = u.pathname.split("/").filter(Boolean);
    if (parts[0] !== "dl" || !parts[1]) return fail(404, "Not Found");
    const entry = lanSharedFiles.get(parts[1]);
    let stat = null;
    try {
      stat = entry ? fs.statSync(entry.filePath) : null;
    } catch {}
    if (!entry || entry.expiresAt < Date.now() || entry.downloads >= LAN_SHARE_MAX_DOWNLOADS || !stat || !stat.isFile()) {
      lanSharedFiles.delete(parts[1]);
      setImmediate(closeLanShareServerIfIdle);
      return fail(410, "Link expired");
    }
    res.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": stat.size,
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(entry.filePath))}`,
      "Cache-Control": "no-store",
    });
    if (req.method === "HEAD") return res.end();
    const stream = fs.createReadStream(entry.filePath);
    stream.on("error", () => res.destroy());
    res.on("finish", () => {
      // Only a download sent in full counts (phones often probe or resume first).
      entry.downloads += 1;
      setImmediate(closeLanShareServerIfIdle);
    });
    stream.pipe(res);
  } catch {
    fail(500, "Error");
  }
}

async function ensureLanShareServer(host) {
  if (lanShareServer && lanSharePort > 0 && lanShareHost === host) return lanSharePort;
  if (lanShareServer) {
    try {
      lanShareServer.close();
    } catch {}
    lanShareServer = null;
  }
  return new Promise((resolve, reject) => {
    const srv = http.createServer(handleLanShareRequest);
    srv.on("error", reject);
    srv.on("clientError", (_err, socket) => socket.destroy());
    srv.listen(0, host, () => {
      const addr = srv.address();
      lanSharePort = addr && typeof addr === "object" ? addr.port : 0;
      lanShareServer = srv;
      lanShareHost = host;
      if (!lanShareSweepTimer) {
        lanShareSweepTimer = setInterval(closeLanShareServerIfIdle, 60 * 1000);
        lanShareSweepTimer.unref();
      }
      resolve(lanSharePort);
    });
  });
}

async function startEphemeralLanFileShare(filePath) {
  let stat = null;
  try {
    stat = fs.statSync(filePath);
  } catch {}
  if (!stat || !stat.isFile()) {
    broadcast("toast:notify", {
      label: msgLocale(
        "Partage LAN : seuls les fichiers peuvent être partagés (compressez un dossier en ZIP d'abord).",
        "LAN share: only files can be shared (zip a folder first)."
      ),
      icon: "AlertTriangle",
    });
    return { ok: false, error: "NOT_A_FILE" };
  }
  const lanIp = getLocalLanIp();
  if (lanIp === "127.0.0.1") {
    broadcast("toast:notify", {
      label: msgLocale("Partage LAN : aucun réseau local détecté.", "LAN share: no local network found."),
      icon: "AlertTriangle",
    });
    return { ok: false, error: "NO_LAN" };
  }
  const port = await ensureLanShareServer(lanIp);
  const token = crypto.randomBytes(16).toString("hex");
  lanSharedFiles.set(token, {
    filePath,
    expiresAt: Date.now() + LAN_SHARE_TTL_MS,
    downloads: 0,
  });
  const url = `http://${lanIp}:${port}/dl/${token}/${encodeURIComponent(path.basename(filePath))}`;
  openOverlayTool({
    tool: "qrcode",
    qrText: url,
    qrSubtitle: `${path.basename(filePath)} · Wi-Fi LAN (25 min)`,
  });
  return { ok: true, url };
}

const WINDOWS_ELEVATED_RELAUNCH_COMMAND =
  "$a = ConvertFrom-Json -InputObject $env:KW_RELAUNCH_ARGS; " +
  "if ($a.args.Count -gt 0) { Start-Process -FilePath $a.exe -ArgumentList $a.args -Verb RunAs } " +
  "else { Start-Process -FilePath $a.exe -Verb RunAs }";

const WINDOWS_ZIP_COMMAND =
  "$a = ConvertFrom-Json -InputObject $env:KW_ZIP_ARGS; " +
  "Compress-Archive -LiteralPath @($a.files) -DestinationPath $a.dest -Force";

async function executeDropFileAction(action) {
  const op = action.operation || "drop_shelf";
  let files = Array.isArray(action.filePaths)
    ? action.filePaths.filter((p) => p && fs.existsSync(p))
    : [];
  if (files.length === 0 && Array.isArray(liveState.draggedFiles) && liveState.draggedFiles.length > 0) {
    files = liveState.draggedFiles.filter((p) => p && fs.existsSync(p));
  }
  if (files.length === 0) {
    const captured = await captureSelectedExplorerFilePath();
    if (captured && fs.existsSync(captured)) files = [captured];
  }
  if (files.length === 0) {
    broadcast("toast:notify", {
      label: msgLocale("Aucun fichier détecté pour Drop2Wheel", "No file detected for Drop2Wheel"),
      icon: "AlertTriangle",
    });
    return { ok: false, error: msgLocale("Aucun fichier", "No file") };
  }

  const firstFile = files[0];
  const baseName = path.basename(firstFile);

  if (op === "scp_peer" || op.startsWith("scp_")) {
    const res = await sendFileViaLocalSendOrMac({ filePath: firstFile, mode: "scp_peer" });
    if (res && res.ok) {
      broadcast("toast:notify", {
        label: res.message || msgLocale(`Envoyé : ${baseName}`, `Sent: ${baseName}`),
        icon: "Laptop",
      });
    }
    return res;
  }

  switch (op) {
    case "localsend":
      return await sendFileViaLocalSendOrMac({ filePath: firstFile, mode: "localsend" });

    case "drop_shelf": {
      addPathsToDropShelf(files, { autoOpenWindow: true });
      broadcast("toast:notify", {
        label:
          files.length > 1
            ? msgLocale(
                `${files.length} fichiers ajoutés au Tiroir Flottant`,
                `${files.length} files added to Drop Shelf`
              )
            : msgLocale(`Tiroir Flottant : ${baseName}`, `Drop Shelf: ${baseName}`),
        icon: "FolderPlus",
      });
      return { ok: true, shelfFiles: liveState.shelfFiles };
    }

    case "lan_qr_share":
      return await startEphemeralLanFileShare(firstFile);

    case "copy_path":
      await clip.writeText(files.join("\n"));
      broadcast("toast:notify", {
        label: msgLocale(`Chemin copié : ${baseName}`, `Path copied: ${baseName}`),
        icon: "CheckCircle2",
      });
      return { ok: true };

    case "copy_image": {
      const img = nativeImage.createFromPath(firstFile);
      if (img && !img.isEmpty()) {
        await clip.writeImage(img);
        broadcast("toast:notify", {
          label: msgLocale(`Image copiée : ${baseName}`, `Image copied: ${baseName}`),
          icon: "Copy",
        });
        return { ok: true };
      }
      await clip.writeText(firstFile);
      return { ok: true };
    }

    case "reveal_explorer":
      shell.showItemInFolder(firstFile);
      return { ok: true };

    case "open_kaona_app": {
      const targetKey = action.targetAppId ? `kaona-${action.targetAppId}` : "kaona-darkroom";
      const catalog = getKaonaEcosystemCatalog();
      const entry = catalog.find(
        (c) => c.id === targetKey || c.id === action.targetAppId || (c.aliases && c.aliases.includes(action.targetAppId))
      );
      if (entry && entry.installedPath) {
        spawnCrossPlatformApp(entry.installedPath, [firstFile]);
        broadcast("toast:notify", { label: `Ouvert dans ${entry.name}`, icon: "Sparkles" });
        return { ok: true };
      }
      await shell.openPath(firstFile);
      return { ok: true };
    }

    case "sha256_info": {
      try {
        const st = fs.statSync(firstFile);
        if (st.isDirectory()) {
          await clip.writeText(`${baseName} (Dossier) — ${firstFile}`);
          broadcast("toast:notify", { label: `Infos dossier copiées : ${baseName}`, icon: "Shield" });
          return { ok: true };
        }
        const sha = await computeFileSha256(firstFile);
        const human = formatBytesHuman(st.size);
        await clip.writeText(`${sha}  ${baseName} (${human})`);
        broadcast("toast:notify", { label: `SHA-256 copié (${human}) · ${sha.slice(0, 12)}…`, icon: "Shield" });
        return { ok: true, sha256: sha };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    }

    case "zip_archive": {
      try {
        const dir = path.dirname(firstFile);
        const stem = path.basename(firstFile, path.extname(firstFile));
        const zipOut = path.join(dir, `${files.length > 1 ? `${stem}_et_${files.length - 1}_autres` : stem}.zip`);
        if (process.platform === "win32") {
          // File names never enter the command text: they travel as data in an
          // environment variable, so no quoting trick in a name can run code.
          const zipArgs = JSON.stringify({ files, dest: zipOut });
          if (zipArgs.length > 30000) throw new Error("Too many files for one archive");
          await execFileAsync(
            path.join(process.env.SystemRoot || "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
            ["-NoProfile", "-NonInteractive", "-Command", WINDOWS_ZIP_COMMAND],
            { windowsHide: true, timeout: 60000, env: { ...process.env, KW_ZIP_ARGS: zipArgs } }
          );
        } else if (process.platform === "darwin" && files.length === 1 && fs.existsSync("/usr/bin/ditto")) {
          await execFileAsync("/usr/bin/ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", firstFile, zipOut], {
            timeout: 60000,
          });
        } else {
          const zipBin = findExecutableOnPath("zip");
          if (zipBin) {
            await execFileAsync(zipBin, ["-r", zipOut, ...files], { timeout: 60000 });
          } else {
            const pyBin = findExecutableOnPath("python3") || "python3";
            await execFileAsync(pyBin, ["-m", "zipfile", "-c", zipOut, ...files], { timeout: 60000 });
          }
        }
        broadcast("toast:notify", { label: `Archive créée : ${path.basename(zipOut)}`, icon: "Archive" });
        return { ok: true, outPath: zipOut };
      } catch (err) {
        broadcast("toast:notify", { label: "Échec de la compression ZIP", icon: "AlertTriangle" });
        return { ok: false, error: String(err) };
      }
    }

    case "img_to_png":
    case "img_to_webp":
    case "img_resize_50":
    case "video_compress_mp4":
    case "video_extract_wav": {
      const dir = path.dirname(firstFile);
      const ext = path.extname(firstFile);
      const stem = path.basename(firstFile, ext);
      try {
        if (op === "img_to_png") {
          const nImg = nativeImage.createFromPath(firstFile);
          if (nImg && !nImg.isEmpty()) {
            const outPath = path.join(dir, `${stem}.png`);
            fs.writeFileSync(outPath, nImg.toPNG());
            broadcast("toast:notify", { label: `Créé : ${path.basename(outPath)}`, icon: "CheckCircle2" });
            return { ok: true, outPath };
          }
        }
        if (op === "img_resize_50" && /^\.(png|jpe?g)$/i.test(ext)) {
          const nImg = nativeImage.createFromPath(firstFile);
          if (nImg && !nImg.isEmpty()) {
            const sz = nImg.getSize();
            const resized = nImg.resize({
              width: Math.max(1, Math.round(sz.width / 2)),
              height: Math.max(1, Math.round(sz.height / 2)),
              quality: "best",
            });
            const outPath = path.join(dir, `${stem}_50pct${ext}`);
            fs.writeFileSync(outPath, /^\.png$/i.test(ext) ? resized.toPNG() : resized.toJPEG(88));
            broadcast("toast:notify", { label: `Créé : ${path.basename(outPath)}`, icon: "CheckCircle2" });
            return { ok: true, outPath };
          }
        }
        const ffmpeg = findFfmpegBinary();
        let outPath = "";
        let ffArgs = [];
        if (op === "img_to_webp") {
          outPath = path.join(dir, `${stem}.webp`);
          ffArgs = ["-y", "-i", firstFile, "-quality", "86", outPath];
        } else if (op === "img_to_png") {
          outPath = path.join(dir, `${stem}.png`);
          ffArgs = ["-y", "-i", firstFile, outPath];
        } else if (op === "img_resize_50") {
          outPath = path.join(dir, `${stem}_50pct${ext}`);
          ffArgs = ["-y", "-i", firstFile, "-vf", "scale=iw/2:ih/2", outPath];
        } else if (op === "video_extract_wav") {
          outPath = path.join(dir, `${stem}.wav`);
          ffArgs = ["-y", "-i", firstFile, "-vn", "-acodec", "pcm_s16le", "-ar", "48000", outPath];
        } else if (op === "video_compress_mp4") {
          outPath = path.join(dir, `${stem}_compact.mp4`);
          ffArgs = [
            "-y",
            "-i",
            firstFile,
            "-vcodec",
            "libx264",
            "-crf",
            "26",
            "-preset",
            "veryfast",
            "-acodec",
            "aac",
            "-b:a",
            "128k",
            outPath,
          ];
        }
        if (outPath && ffArgs.length > 0) {
          broadcast("toast:notify", { label: `Conversion de ${baseName}…`, icon: "RefreshCw" });
          await execFileAsync(ffmpeg, ffArgs, { windowsHide: true, timeout: 120000 });
          broadcast("toast:notify", { label: `Prêt : ${path.basename(outPath)}`, icon: "CheckCircle2" });
          return { ok: true, outPath };
        }
      } catch (err) {
        broadcast("toast:notify", { label: "Échec de la conversion du fichier déposé", icon: "AlertTriangle" });
        return { ok: false, error: String(err) };
      }
      return { ok: false };
    }

    default:
      return { ok: false };
  }
}

// ─── Persistent Background Pomodoro Timer ────────────────────────────────────
function ensurePomodoroTicker() {
  if (pomodoroTimer) return;
  pomodoroTimer = setInterval(() => {
    if (!liveState.pomodoro.running) return;
    if (liveState.pomodoro.remainingSec > 0) {
      liveState.pomodoro.remainingSec -= 1;
      broadcast("pomodoro:state", { ...liveState.pomodoro });
      if (liveState.pomodoro.remainingSec === 0) {
        liveState.pomodoro.running = false;
        broadcast("pomodoro:state", { ...liveState.pomodoro });
        broadcast("toast:notify", {
          label: `Session ${liveState.pomodoro.label} terminée !`,
          icon: "Timer",
        });
      }
    }
  }, 1000);
}

function controlPomodoroState(payload = {}) {
  ensurePomodoroTicker();
  const op = payload.op || "toggle";
  if (op === "set_duration") {
    const sec = Math.max(60, Math.min(4 * 3600, Number(payload.durationSec) || 25 * 60));
    liveState.pomodoro = {
      running: false,
      remainingSec: sec,
      totalSec: sec,
      label: payload.label || `Focus ${Math.round(sec / 60)}m`,
    };
  } else if (op === "start") {
    if (liveState.pomodoro.remainingSec <= 0) {
      liveState.pomodoro.remainingSec = liveState.pomodoro.totalSec || 25 * 60;
    }
    liveState.pomodoro.running = true;
  } else if (op === "pause") {
    liveState.pomodoro.running = false;
  } else if (op === "toggle") {
    if (!liveState.pomodoro.running && liveState.pomodoro.remainingSec <= 0) {
      liveState.pomodoro.remainingSec = liveState.pomodoro.totalSec || 25 * 60;
    }
    liveState.pomodoro.running = !liveState.pomodoro.running;
  } else if (op === "reset") {
    liveState.pomodoro.running = false;
    liveState.pomodoro.remainingSec = liveState.pomodoro.totalSec || 25 * 60;
  }
  broadcast("pomodoro:state", { ...liveState.pomodoro });
  return { ...liveState.pomodoro };
}

// ─── Kaona Centralized Bug Report Relay (Kaonaia #Alert via os.lucasmoreau.fr) ─
async function submitDiscordBugReport(payload = {}) {
  const validCategories = ["bug", "crash", "ui", "performance", "other"];
  const rawCat = String(payload.category || "bug").toLowerCase();
  const category = validCategories.includes(rawCat) ? rawCat : "bug";
  const message = String(payload.message || payload.description || payload.title || "")
    .trim()
    .slice(0, 2000);
  const contact = String(payload.contact || "")
    .trim()
    .slice(0, 200);

  if (message.length < 8) {
    return { ok: false, error: "Message too short (min 8 characters)." };
  }

  const s = (currentConfig && currentConfig.settings) || {};
  const effLocale = resolveEffectiveLocale(s.language);
  let diagnostics = undefined;
  if (payload.includeDiagnostics !== false) {
    const { active } = resolveActiveProfile(liveState.lastForeground);
    diagnostics = {
      daemonReady: Boolean(daemonReady && hookProc),
      daemonPid: hookProc ? hookProc.pid : null,
      activeProfile: active ? active.id : "global",
      theme: s.theme || "glass",
      wheelSkin: s.wheelSkin || "kaona_glass",
      wheelRingMode: s.wheelRingMode || "paged_single",
      trigger: (s.trigger && s.trigger.label) || "F14",
    };
  }

  const reqBody = {
    app: "Kaona Wheel",
    version: APP_BOOT_VERSION,
    platform: `${process.platform}-${process.arch}`,
    locale: effLocale,
    category,
    message,
    ...(contact ? { contact } : {}),
    ...(diagnostics ? { diagnostics } : {}),
  };

  try {
    const res = await fetch(KAONA_BUG_REPORT_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(reqBody),
    });
    if (!res.ok) {
      const errTxt = await res.text().catch(() => "");
      return { ok: false, error: `HTTP ${res.status}: ${errTxt.slice(0, 140)}` };
    }
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String(err && err.message ? err.message : err) };
  }
}

// ─── Event-Driven Clipboard Watcher (60 items, Lossless Full-Res Images, Privacy Guard, 0% Idle Lock) ───
const PASSWORD_MANAGER_EXE_RE =
  /^(1password|bitwarden|keepass|keepassxc|proton\s*pass|protonpass|dashlane|enpass|lastpass|keychain\s*access)/i;


function normalizeExeForMatch(name) {
  return String(name || "")
    .trim()
    .toLowerCase()
    .replace(/\.(exe|app)$/i, "");
}

/**
 * Password managers and the apps the user excluded. `ownerExe` is the app that
 * filled the clipboard (Windows daemon); otherwise the last known foreground app.
 */
function isConfidentialForegroundApp(ownerExe = "") {
  const rawExe = normalizeExeForMatch(ownerExe || (liveState.lastForeground && liveState.lastForeground.exeName));
  if (!rawExe) return false;
  if (PASSWORD_MANAGER_EXE_RE.test(rawExe)) return true;
  const excluded = (currentConfig && currentConfig.settings && currentConfig.settings.clipboardExcludedExes) || [];
  return Array.isArray(excluded) && excluded.some((x) => normalizeExeForMatch(x) === rawExe);
}

function hasConfidentialElectronFormats(formats) {
  if (!Array.isArray(formats)) return false;
  return formats.some((f) =>
    /concealed|transient|password|viewer\s*ignore|excludeclipboardcontent/i.test(String(f || ""))
  );
}

const isLikelySecretText = configGuard.isLikelySecretText;

function pruneOrphanClipboardImages() {
  // Before the history is loaded every image would look orphaned.
  if (!clipboardHistoryLoaded) return;
  try {
    const dir = getClipboardImagesDir();
    if (!fs.existsSync(dir)) return;
    const referenced = new Set(
      (clipboardItems || [])
        .map((it) => (it && it.imagePath ? path.resolve(it.imagePath) : ""))
        .filter(Boolean)
    );
    for (const fileName of fs.readdirSync(dir)) {
      if (!fileName.endsWith(".png")) continue;
      const full = path.resolve(path.join(dir, fileName));
      if (!referenced.has(full)) {
        try {
          fs.unlinkSync(full);
        } catch {}
      }
    }
  } catch {}
}

/** Plain text of the clipboard for the selection hint, never when confidential. */
async function refreshClipboardTextCache(confidential = false) {
  if (confidential || (await clip.formats().then(hasConfidentialElectronFormats))) {
    liveState.lastClipboardText = "";
    return;
  }
  liveState.lastClipboardText = (await clip.readText()).slice(0, 12000);
}

// Captures run one after the other: with an async clipboard, two change events
// close together would otherwise both pass the de-duplication check.
let clipboardCaptureChain = Promise.resolve();
function captureClipboardSnapshotOnce(daemonConfidential = false, ownerExe = "") {
  clipboardCaptureChain = clipboardCaptureChain
    .then(() => captureClipboardSnapshotNow(daemonConfidential, ownerExe))
    .catch(() => {});
  return clipboardCaptureChain;
}

async function captureClipboardSnapshotNow(daemonConfidential = false, ownerExe = "") {
  if (Date.now() < suppressClipboardWatchUntil) return;
  const s = (currentConfig && currentConfig.settings) || {};
  if (s.clipboardPaused) return;
  const pausedUntil = Date.parse(s.clipboardPausedUntil || "");
  if (Number.isFinite(pausedUntil) && Date.now() < pausedUntil) return;
  const privacyGuard = s.clipboardPrivacyGuard !== false;

  try {
    const formats = (await clip.formats());
    if (privacyGuard) {
      if (daemonConfidential || hasConfidentialElectronFormats(formats) || isConfidentialForegroundApp(ownerExe)) {
        return;
      }
    }

    const hasImage = formats.some((f) => f.startsWith("image/"));
    if (hasImage) {
      const img = await clip.readImage();
      if (img) {
        const size = img.getSize();
        const thumb = size.width > 420 ? img.resize({ width: 420, quality: "good" }) : img;
        const dataUrl = thumb.toDataURL();
        const fp = `img:${size.width}x${size.height}:${dataUrl.slice(-48)}`;
        if (fp !== lastClipFingerprint) {
          lastClipFingerprint = fp;
          const clipId = `clip_${Date.now()}`;
          let fullImgPath = "";
          try {
            fullImgPath = path.join(getClipboardImagesDir(), `${clipId}.png`);
            fs.writeFileSync(fullImgPath, await localSecrets.sealBytes(img.toPNG(), safeStorage), { mode: 0o600 });
          } catch {
            fullImgPath = "";
          }
          pushClipboardEntry({
            id: clipId,
            kind: "image",
            preview: `Image ${size.width}×${size.height} px`,
            imageDataUrl: dataUrl,
            ...(fullImgPath ? { imagePath: fullImgPath } : {}),
            width: size.width,
            height: size.height,
            pinned: false,
            copiedAt: new Date().toISOString(),
          });
        }
        return;
      }
    }

    const txt = (await clip.readText());
    if (txt && txt.trim().length > 0) {
      const trimmed = txt.slice(0, 12000);
      const fp = `txt:${trimmed.length}:${trimmed.slice(0, 80)}:${trimmed.slice(-40)}`;
      if (fp !== lastClipFingerprint) {
        lastClipFingerprint = fp;
        if (privacyGuard && isLikelySecretText(trimmed)) {
          return;
        }
        if (clipboardItems[0] && clipboardItems[0].kind === "text" && clipboardItems[0].text === trimmed) {
          return;
        }
        pushClipboardEntry({
          id: `clip_${Date.now()}`,
          kind: "text",
          text: trimmed,
          preview: trimmed.replace(/\s+/g, " ").trim().slice(0, 140),
          pinned: false,
          copiedAt: new Date().toISOString(),
        });
      }
    }
  } catch {}
}

function startClipboardWatcher() {
  // Every clipboard capture is chained after this load, so a copy made during
  // startup is added to the saved history instead of replacing it. Orphan
  // images are pruned only once the history is known.
  clipboardCaptureChain = clipboardCaptureChain
    .then(async () => {
      const { items, rewrite } = await loadClipboardHistory();
      clipboardItems = items;
      clipboardHistoryLoaded = true;
      if (rewrite) persistClipboardHistory();
      pruneOrphanClipboardImages();
      broadcast("clipboard:updated", clipboardItems);
      await sealLegacyClipboardImages();
    })
    .catch(() => {});
  refreshClipboardTextCache(false).catch(() => {});
  // Retention sweep for long-running sessions.
  setInterval(() => {
    const kept = dropExpiredClipboardItems(clipboardItems);
    if (kept.length !== clipboardItems.length) {
      clipboardItems = kept;
      persistClipboardHistory();
      pruneOrphanClipboardImages();
      broadcast("clipboard:updated", clipboardItems);
    }
  }, 60 * 60 * 1000).unref();
  captureClipboardSnapshotOnce();
  // Native daemons (Win32 C#, macOS Swift NSPasteboard.changeCount, Ubuntu Python xclip/wl-paste)
  // emit "clipboard_changed" directly; fallback timer only polls if daemon is not running yet.
  if (process.platform !== "win32") {
    clipboardTimer = setInterval(() => {
      if (!daemonReady) {
        refreshClipboardTextCache(false).catch(() => {});
        captureClipboardSnapshotOnce();
      }
    }, 2000);
  }
}

function pushClipboardEntry(entry) {
  const existingIdx = clipboardItems.findIndex(
    (it) =>
      (entry.kind === "text" && it.kind === "text" && it.text === entry.text) ||
      (entry.kind === "image" && it.kind === "image" && it.imageDataUrl === entry.imageDataUrl)
  );
  let wasPinned = false;
  if (existingIdx >= 0) {
    wasPinned = !!clipboardItems[existingIdx].pinned;
    clipboardItems.splice(existingIdx, 1);
  }
  entry.pinned = wasPinned;

  const pinned = clipboardItems.filter((i) => i.pinned);
  const unpinned = clipboardItems.filter((i) => !i.pinned);
  if (entry.pinned) {
    clipboardItems = [entry, ...pinned, ...unpinned].slice(0, 60);
  } else {
    clipboardItems = [...pinned, entry, ...unpinned].slice(0, 60);
  }
  persistClipboardHistory();
  pruneOrphanClipboardImages();
  broadcast("clipboard:updated", clipboardItems);
}

// ─── Window Creation (Overlay + Studio + System Tray) ────────────────────────
function getWindowIconPath() {
  const unpackedBuild = path.join(process.resourcesPath || "", "app.asar.unpacked", "build");
  const icoCandidates = [
    path.join(unpackedBuild, "icon.ico"),
    path.join(ROOT_DIR, "build", "icon.ico"),
  ];
  const pngCandidates = [
    path.join(unpackedBuild, "icon.png"),
    path.join(ROOT_DIR, "build", "icon.png"),
    path.join(__dirname, "icon.png"),
  ];
  if (process.platform === "win32") {
    const foundIco = icoCandidates.find((p) => p && fs.existsSync(p));
    if (foundIco) return foundIco;
  }
  const foundPng = pngCandidates.find((p) => p && fs.existsSync(p));
  return foundPng || path.join(__dirname, "icon.png");
}

function loadWindowView(win, winMode) {
  if (isDev) {
    win.loadURL(`${DEV_SERVER_ORIGIN}/?window=${winMode}`);
    return;
  }
  win.loadFile(APP_INDEX_HTML, { query: { window: winMode } });
}

function createOverlayWindow() {
  const primary = screen.getPrimaryDisplay();
  liveState.overlayDisplayBounds = { ...primary.bounds };

  overlayWindow = new BrowserWindow({
    x: primary.bounds.x,
    y: primary.bounds.y,
    width: primary.bounds.width,
    height: primary.bounds.height,
    transparent: true,
    frame: false,
    resizable: false,
    movable: false,
    enableLargerThanScreen: true,
    minimizable: false,
    maximizable: false,
    closable: false,
    hasShadow: false,
    skipTaskbar: true,
    focusable: false,
    alwaysOnTop: true,
    show: false,
    backgroundColor: "#00000000",
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
    },
  });

  overlayWindow.setAlwaysOnTop(true, "screen-saver", 1);
  overlayWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  overlayWindow.setIgnoreMouseEvents(true);
  overlayWindow.webContents.on("render-process-gone", () => {
    setOverlayClosedState();
    overlayWindow = null;
    if (!isQuitting) {
      setTimeout(() => {
        if (!isQuitting && (!overlayWindow || overlayWindow.isDestroyed())) {
          createOverlayWindow();
        }
      }, 350);
    }
  });
  loadWindowView(overlayWindow, "overlay");
}

function createStudioWindow(initialTab = "wheel") {
  if (studioWindow && !studioWindow.isDestroyed()) {
    openOrFocusStudio(initialTab);
    return;
  }

  studioWindow = new BrowserWindow({
    width: 1300,
    height: 840,
    minWidth: 1060,
    minHeight: 680,
    ...(process.platform === "darwin"
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 14 } }
      : { frame: false }),
    minimizable: true,
    maximizable: true,
    backgroundColor: "#0b0c10",
    icon: getWindowIconPath(),
    show: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  loadWindowView(studioWindow, "studio");

  studioWindow.webContents.once("did-finish-load", () => {
    if (studioWindow && !studioWindow.isDestroyed()) {
      studioWindow.show();
      studioWindow.focus();
      if (initialTab && initialTab !== "wheel") {
        studioWindow.webContents.send("studio:navigate", initialTab);
      }
    }
  });

  studioWindow.on("maximize", () => {
    studioWindow.webContents.send("win:maximizedChanged", true);
  });
  studioWindow.on("unmaximize", () => {
    studioWindow.webContents.send("win:maximizedChanged", false);
  });

  studioWindow.on("close", () => {
    if (
      !isQuitting &&
      currentConfig &&
      currentConfig.settings &&
      currentConfig.settings.closeBehavior === "quit"
    ) {
      isQuitting = true;
      app.quit();
    }
  });
  studioWindow.on("closed", () => {
    studioWindow = null;
  });
}

function openOrFocusStudio(tab = null) {
  if (!studioWindow || studioWindow.isDestroyed()) {
    createStudioWindow(tab || "wheel");
  } else {
    if (studioWindow.isMinimized()) studioWindow.restore();
    studioWindow.show();
    studioWindow.setAlwaysOnTop(true);
    studioWindow.focus();
    studioWindow.setAlwaysOnTop(false);
    if (tab) studioWindow.webContents.send("studio:navigate", tab);
  }
}

// ─── Floating Drop Shelf Window (Dropover / Yoink Style + Native OS Outbound Drag) ───
function prewarmShelfFileIcons(filePaths) {
  for (const fp of filePaths) {
    if (!fp || !fs.existsSync(fp)) continue;
    const ext = path.extname(fp).toLowerCase();
    if (/^\.(png|jpe?g|webp|gif|bmp|ico)$/i.test(ext)) {
      if (!shelfThumbCache.has(fp)) {
        try {
          const img = nativeImage.createFromPath(fp);
          if (img && !img.isEmpty()) {
            const thumb = img.resize({ width: 72, quality: "good" });
            shelfThumbCache.set(fp, thumb.toDataURL());
            shelfDragIconCache.set(fp, img.resize({ width: 48, height: 48, quality: "good" }));
          }
        } catch {}
      }
      continue;
    }
    if (!shelfDragIconCache.has(fp)) {
      app
        .getFileIcon(fp, { size: "normal" })
        .then((iconImg) => {
          if (iconImg && !iconImg.isEmpty()) {
            shelfDragIconCache.set(fp, iconImg.resize({ width: 48, height: 48 }));
            if (!shelfThumbCache.has(fp)) {
              shelfThumbCache.set(fp, iconImg.toDataURL());
              broadcast("shelf:updated", buildShelfStatePayload());
            }
          }
        })
        .catch(() => {});
    }
  }
}

function getDragIconForShelfFile(fp) {
  if (fp && shelfDragIconCache.has(fp)) {
    const cached = shelfDragIconCache.get(fp);
    if (cached && !cached.isEmpty()) return cached;
  }
  if (fp && fs.existsSync(fp)) {
    try {
      const direct = nativeImage.createFromPath(fp);
      if (direct && !direct.isEmpty()) {
        const resized = direct.resize({ width: 48, height: 48 });
        shelfDragIconCache.set(fp, resized);
        return resized;
      }
    } catch {}
  }
  const appIconCandidates = [
    path.join(process.resourcesPath || "", "app.asar.unpacked", "build", "icon.png"),
    path.join(ROOT_DIR, "build", "icon.png"),
    path.join(__dirname, "icon.png"),
  ];
  for (const c of appIconCandidates) {
    try {
      if (fs.existsSync(c)) {
        const fallback = nativeImage.createFromPath(c);
        if (fallback && !fallback.isEmpty()) {
          return fallback.resize({ width: 48, height: 48 });
        }
      }
    } catch {}
  }
  return nativeImage.createFromDataURL(
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAYAAABzenr0AAAALUlEQVRYR+3QQREAAAgCQfq3tsRcwAE9d7pnAgIECBAgQIAAAQIECBAgQIBAKwF1AAf/7+uJAAAAAElFTkSuQmCC"
  );
}

function buildShelfStatePayload() {
  if (!Array.isArray(liveState.shelfFiles)) liveState.shelfFiles = [];
  liveState.shelfFiles = liveState.shelfFiles.filter((fp) => fp && fs.existsSync(fp)).slice(0, 16);
  const files = liveState.shelfFiles.map((fp) => {
    let size = 0;
    let isDirectory = false;
    try {
      const st = fs.statSync(fp);
      size = st.size || 0;
      isDirectory = st.isDirectory();
    } catch {}
    return {
      path: fp,
      name: path.basename(fp),
      ext: path.extname(fp).toLowerCase(),
      size,
      isDirectory,
      thumbDataUrl: shelfThumbCache.get(fp) || "",
    };
  });
  return {
    files,
    collapsed: !!shelfCollapsed,
  };
}

function computeShelfBounds(collapsed, itemCount) {
  let pt = { x: 960, y: 540 };
  try {
    pt = screen.getCursorScreenPoint();
  } catch {}
  const disp = screen.getDisplayNearestPoint(pt) || screen.getPrimaryDisplay();
  const wa = disp.workArea || disp.bounds;
  if (collapsed) {
    const w = 172;
    const h = 52;
    return {
      x: wa.x + wa.width - w - 14,
      y: wa.y + Math.round(wa.height * 0.42),
      width: w,
      height: h,
    };
  }
  const w = 316;
  const rows = Math.max(1, Math.min(5, itemCount || 1));
  const h = Math.min(436, Math.max(212, 134 + rows * 56));
  return {
    x: wa.x + wa.width - w - 16,
    y: wa.y + Math.max(20, Math.round((wa.height - h) / 2)),
    width: w,
    height: h,
  };
}

function openOrUpdateShelfWindow({ autoShow = true } = {}) {
  const payload = buildShelfStatePayload();
  const targetBounds = computeShelfBounds(shelfCollapsed, payload.files.length);

  if (!shelfWindow || shelfWindow.isDestroyed()) {
    if (!autoShow) {
      broadcast("shelf:updated", payload);
      return payload;
    }
    shelfWindow = new BrowserWindow({
      ...targetBounds,
      transparent: true,
      frame: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      hasShadow: false,
      show: false,
      backgroundColor: "#00000000",
      webPreferences: {
        preload: path.join(__dirname, "preload.cjs"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    shelfWindow.setAlwaysOnTop(true, "floating", 1);
    shelfWindow.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    shelfWindow.on("closed", () => {
      shelfWindow = null;
    });
    loadWindowView(shelfWindow, "shelf");
    shelfWindow.webContents.once("did-finish-load", () => {
      if (shelfWindow && !shelfWindow.isDestroyed()) {
        shelfWindow.showInactive();
        shelfWindow.webContents.send("shelf:updated", buildShelfStatePayload());
      }
    });
  } else {
    try {
      const cur = shelfWindow.getBounds();
      shelfWindow.setBounds({
        x: shelfCollapsed ? targetBounds.x : cur.x,
        y: cur.y,
        width: targetBounds.width,
        height: targetBounds.height,
      });
    } catch {}
    if (autoShow && !shelfWindow.isVisible()) {
      shelfWindow.showInactive();
    }
  }

  broadcast("shelf:updated", payload);
  return payload;
}

function closeShelfWindow() {
  if (shelfWindow && !shelfWindow.isDestroyed()) {
    try {
      shelfWindow.close();
    } catch {}
  }
  shelfWindow = null;
}

function addPathsToDropShelf(rawPaths, { autoOpenWindow = true } = {}) {
  if (!Array.isArray(liveState.shelfFiles)) liveState.shelfFiles = [];
  const valid = (Array.isArray(rawPaths) ? rawPaths : [])
    .map((p) => String(p || "").trim())
    .filter((p) => p && fs.existsSync(p));
  if (valid.length > 0) {
    prewarmShelfFileIcons(valid);
    for (const fp of valid) {
      liveState.shelfFiles = [fp, ...liveState.shelfFiles.filter((x) => x !== fp)];
    }
    liveState.shelfFiles = liveState.shelfFiles.slice(0, 16);
    if (autoOpenWindow) {
      shelfCollapsed = false;
    }
  }
  return openOrUpdateShelfWindow({
    autoShow: autoOpenWindow || Boolean(shelfWindow && !shelfWindow.isDestroyed() && shelfWindow.isVisible()),
  });
}

const SUPPORTED_LOCALES = [
  "en",
  "fr",
  "es",
  "de",
  "it",
  "pt",
  "nl",
  "pl",
  "tr",
  "ru",
  "ar",
  "sv",
  "ja",
  "ko",
  "zh",
];

function normalizeLocaleTag(rawTag) {
  const clean = String(rawTag || "")
    .trim()
    .toLowerCase()
    .split(/[-_]/)[0];
  return SUPPORTED_LOCALES.includes(clean) ? clean : null;
}

function detectInstallerOrSystemLocale() {
  // 1. Check NSIS / installer-recorded language first if present
  const installerPaths = [
    path.join(process.resourcesPath || "", "install-locale.json"),
    path.join(process.resourcesPath || "", "app.asar.unpacked", "install-locale.json"),
    path.join(process.resourcesPath || "", "app", "install-locale.json"),
    path.join(ROOT_DIR, "install-locale.json"),
    path.join(getDataDir(), "install-locale.json"),
  ];
  for (const ip of installerPaths) {
    try {
      if (ip && fs.existsSync(ip)) {
        const parsed = JSON.parse(fs.readFileSync(ip, "utf8"));
        const norm = normalizeLocaleTag(parsed && parsed.locale);
        if (norm) return norm;
      }
    } catch {}
  }

  // 2. Check OS / Electron locale
  try {
    const sysLoc =
      (typeof app.getPreferredSystemLanguages === "function" && app.getPreferredSystemLanguages()[0]) ||
      (typeof app.getLocale === "function" && app.getLocale()) ||
      Intl.DateTimeFormat().resolvedOptions().locale ||
      "";
    const norm = normalizeLocaleTag(sysLoc);
    if (norm) return norm;
  } catch {}

  // 3. Default to English when OS language is unknown or unsupported
  return "en";
}

function resolveEffectiveLocale(langSetting) {
  if (!langSetting || langSetting === "auto") {
    return detectInstallerOrSystemLocale();
  }
  return normalizeLocaleTag(langSetting) || "en";
}

const TRAY_STRINGS = {
  en: {
    ready: "Kaona Wheel — Ready",
    pausedTip: "Kaona Wheel (Paused)",
    activeTip: "Kaona Wheel — Active",
    autoProfile: "Automatic (by active window)",
    openStudio: "Open Studio",
    testWheel: "Test Wheel now",
    pauseWheel: "Pause Kaona Wheel",
    activeProfile: "Active profile",
    launchStartup: "Launch at system startup",
    quit: "Quit Kaona Wheel",
  },
  fr: {
    ready: "Kaona Wheel — Prêt",
    pausedTip: "Kaona Wheel (En pause)",
    activeTip: "Kaona Wheel — Actif",
    autoProfile: "Automatique (selon fenêtre active)",
    openStudio: "Ouvrir le Studio",
    testWheel: "Tester la Roue maintenant",
    pauseWheel: "Mettre en pause Kaona Wheel",
    activeProfile: "Profil actif",
    launchStartup: "Lancer au démarrage du système",
    quit: "Quitter Kaona Wheel",
  },
  es: {
    ready: "Kaona Wheel — Listo",
    pausedTip: "Kaona Wheel (En pausa)",
    activeTip: "Kaona Wheel — Activo",
    autoProfile: "Automático (según ventana activa)",
    openStudio: "Abrir Studio",
    testWheel: "Probar la Rueda ahora",
    pauseWheel: "Pausar Kaona Wheel",
    activeProfile: "Perfil activo",
    launchStartup: "Iniciar con el sistema",
    quit: "Salir de Kaona Wheel",
  },
  de: {
    ready: "Kaona Wheel — Bereit",
    pausedTip: "Kaona Wheel (Pausiert)",
    activeTip: "Kaona Wheel — Aktiv",
    autoProfile: "Automatisch (nach aktivem Fenster)",
    openStudio: "Studio öffnen",
    testWheel: "Rad jetzt testen",
    pauseWheel: "Kaona Wheel pausieren",
    activeProfile: "Aktives Profil",
    launchStartup: "Beim Systemstart öffnen",
    quit: "Kaona Wheel beenden",
  },
  it: {
    ready: "Kaona Wheel — Pronto",
    pausedTip: "Kaona Wheel (In pausa)",
    activeTip: "Kaona Wheel — Attivo",
    autoProfile: "Automatico (finestra attiva)",
    openStudio: "Apri Studio",
    testWheel: "Prova la Ruota ora",
    pauseWheel: "Metti in pausa Kaona Wheel",
    activeProfile: "Profilo attivo",
    launchStartup: "Avvia con il sistema",
    quit: "Esci da Kaona Wheel",
  },
  pt: {
    ready: "Kaona Wheel — Pronto",
    pausedTip: "Kaona Wheel (Pausado)",
    activeTip: "Kaona Wheel — Ativo",
    autoProfile: "Automático (janela ativa)",
    openStudio: "Abrir Studio",
    testWheel: "Testar a Roda agora",
    pauseWheel: "Pausar Kaona Wheel",
    activeProfile: "Perfil ativo",
    launchStartup: "Iniciar com o sistema",
    quit: "Sair do Kaona Wheel",
  },
  nl: {
    ready: "Kaona Wheel — Gereed",
    pausedTip: "Kaona Wheel (Gepauzeerd)",
    activeTip: "Kaona Wheel — Actief",
    autoProfile: "Automatisch (actief venster)",
    openStudio: "Studio openen",
    testWheel: "Wiel nu testen",
    pauseWheel: "Kaona Wheel pauzeren",
    activeProfile: "Actief profiel",
    launchStartup: "Starten bij opstarten",
    quit: "Kaona Wheel afsluiten",
  },
  pl: {
    ready: "Kaona Wheel — Gotowe",
    pausedTip: "Kaona Wheel (Wstrzymano)",
    activeTip: "Kaona Wheel — Aktywne",
    autoProfile: "Automatycznie (aktywne okno)",
    openStudio: "Otwórz Studio",
    testWheel: "Przetestuj koło teraz",
    pauseWheel: "Wstrzymaj Kaona Wheel",
    activeProfile: "Aktywny profil",
    launchStartup: "Uruchamiaj ze startem systemu",
    quit: "Zamknij Kaona Wheel",
  },
  ru: {
    ready: "Kaona Wheel — Готово",
    pausedTip: "Kaona Wheel (Пауза)",
    activeTip: "Kaona Wheel — Активно",
    autoProfile: "Автоматически (по активному окну)",
    openStudio: "Открыть Studio",
    testWheel: "Проверить колесо",
    pauseWheel: "Приостановить Kaona Wheel",
    activeProfile: "Активный профиль",
    launchStartup: "Запускать вместе с системой",
    quit: "Выйти из Kaona Wheel",
  },
  ja: {
    ready: "Kaona Wheel — 準備完了",
    pausedTip: "Kaona Wheel (一時停止中)",
    activeTip: "Kaona Wheel — 有効",
    autoProfile: "自動 (アクティブウィンドウ)",
    openStudio: "Studio を開く",
    testWheel: "ホイールをテスト",
    pauseWheel: "Kaona Wheel を一時停止",
    activeProfile: "アクティブプロファイル",
    launchStartup: "システム起動時に開始",
    quit: "Kaona Wheel を終了",
  },
  zh: {
    ready: "Kaona Wheel — 就绪",
    pausedTip: "Kaona Wheel (已暂停)",
    activeTip: "Kaona Wheel — 运行中",
    autoProfile: "自动 (按当前窗口)",
    openStudio: "打开 Studio",
    testWheel: "立即测试轮盘",
    pauseWheel: "暂停 Kaona Wheel",
    activeProfile: "当前配置",
    launchStartup: "开机自动启动",
    quit: "退出 Kaona Wheel",
  },
  ko: {
    ready: "Kaona Wheel — 준비됨",
    pausedTip: "Kaona Wheel (일시 중지됨)",
    activeTip: "Kaona Wheel — 활성",
    autoProfile: "자동 (활성 창 기준)",
    openStudio: "Studio 열기",
    testWheel: "지금 휠 테스트",
    pauseWheel: "Kaona Wheel 일시 중지",
    activeProfile: "활성 프로필",
    launchStartup: "시스템 시작 시 실행",
    quit: "Kaona Wheel 종료",
  },
  tr: {
    ready: "Kaona Wheel — Hazır",
    pausedTip: "Kaona Wheel (Duraklatıldı)",
    activeTip: "Kaona Wheel — Etkin",
    autoProfile: "Otomatik (etkin pencereye göre)",
    openStudio: "Studio'yu Aç",
    testWheel: "Çarkı Şimdi Test Et",
    pauseWheel: "Kaona Wheel'i Duraklat",
    activeProfile: "Etkin profil",
    launchStartup: "Sistem başlangıcında çalıştır",
    quit: "Kaona Wheel'den Çık",
  },
  ar: {
    ready: "Kaona Wheel — جاهز",
    pausedTip: "Kaona Wheel (متوقف مؤقتًا)",
    activeTip: "Kaona Wheel — نشط",
    autoProfile: "تلقائي (حسب النافذة النشطة)",
    openStudio: "فتح Studio",
    testWheel: "تجربة العجلة الآن",
    pauseWheel: "إيقاف Kaona Wheel مؤقتًا",
    activeProfile: "الملف النشط",
    launchStartup: "التشغيل عند بدء النظام",
    quit: "إنهاء Kaona Wheel",
  },
  sv: {
    ready: "Kaona Wheel — Redo",
    pausedTip: "Kaona Wheel (Pausad)",
    activeTip: "Kaona Wheel — Aktiv",
    autoProfile: "Automatisk (aktivt fönster)",
    openStudio: "Öppna Studio",
    testWheel: "Testa hjulet nu",
    pauseWheel: "Pausa Kaona Wheel",
    activeProfile: "Aktiv profil",
    launchStartup: "Starta med systemet",
    quit: "Avsluta Kaona Wheel",
  },
};

function rebuildTrayMenu() {
  if (!tray) return;
  const s = currentConfig.settings;
  const profiles = (currentConfig.profiles || []).filter((p) => p.enabled !== false);
  const loc = resolveEffectiveLocale(s.language);
  const tr = TRAY_STRINGS[loc] || TRAY_STRINGS.en;

  const profileSubmenu = [
    {
      label:
        loc === "fr"
          ? "Même roue partout (Profil Global)"
          : "Same wheel everywhere (Global Profile)",
      type: "radio",
      checked: !s.appProfilesEnabled,
      click: () => {
        currentConfig.settings.appProfilesEnabled = false;
        currentConfig.settings.manualProfileOverride = null;
        persistConfig();
        syncDaemonConfig();
        broadcast("config:updated", currentConfig);
        rebuildTrayMenu();
      },
    },
    {
      label: tr.autoProfile,
      type: "radio",
      checked: !!s.appProfilesEnabled && !s.manualProfileOverride,
      click: () => {
        currentConfig.settings.appProfilesEnabled = true;
        currentConfig.settings.manualProfileOverride = null;
        persistConfig();
        syncDaemonConfig();
        broadcast("config:updated", currentConfig);
        rebuildTrayMenu();
      },
    },
    { type: "separator" },
    ...profiles.map((p) => ({
      label: p.name,
      type: "radio",
      checked: !!s.appProfilesEnabled && s.manualProfileOverride === p.id,
      click: () => {
        currentConfig.settings.appProfilesEnabled = true;
        currentConfig.settings.manualProfileOverride = p.id;
        persistConfig();
        syncDaemonConfig();
        broadcast("config:updated", currentConfig);
        rebuildTrayMenu();
      },
    })),
  ];

  const menu = Menu.buildFromTemplate([
    {
      label: tr.ready,
      enabled: false,
    },
    { type: "separator" },
    {
      label: tr.openStudio,
      click: () => openOrFocusStudio("wheel"),
    },
    {
      label: tr.testWheel,
      click: () => {
        const pt = screen.getCursorScreenPoint();
        openOverlayAtDipPoint(pt.x, pt.y, performance.now(), true);
      },
    },
    {
      label: tr.pauseWheel,
      type: "checkbox",
      checked: !!s.paused,
      click: (item) => {
        currentConfig.settings.paused = item.checked;
        persistConfig();
        syncDaemonConfig();
        broadcast("config:updated", currentConfig);
        rebuildTrayMenu();
      },
    },
    {
      label: tr.activeProfile,
      submenu: profileSubmenu,
    },
    { type: "separator" },
    {
      label: tr.launchStartup,
      type: "checkbox",
      checked: !!s.launchAtStartup,
      click: (item) => {
        setLaunchAtStartup(item.checked);
      },
    },
    { type: "separator" },
    {
      label: tr.quit,
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setToolTip(
    s.paused
      ? tr.pausedTip
      : `${tr.activeTip} (${(s.trigger && s.trigger.label) || "Alt + Space"})`
  );
  tray.setContextMenu(menu);
}

function createSystemTray() {
  try {
    const unpackedPng = path.join(process.resourcesPath || "", "app.asar.unpacked", "build", "icon.png");
    const rootPng = path.join(ROOT_DIR, "build", "icon.png");
    const iconPath = fs.existsSync(unpackedPng)
      ? unpackedPng
      : fs.existsSync(rootPng)
        ? rootPng
        : getWindowIconPath();
    let img = nativeImage.createFromPath(iconPath);
    if (!img.isEmpty()) {
      const traySize = process.platform === "win32" ? 16 : process.platform === "darwin" ? 18 : 22;
      img = img.resize({ width: traySize, height: traySize });
    }
    tray = new Tray(img);
    tray.on("click", () => openOrFocusStudio());
    tray.on("double-click", () => openOrFocusStudio());
    rebuildTrayMenu();
  } catch (err) {
    console.warn("[Kaona Wheel] System tray unavailable:", err);
  }
}

function setLaunchAtStartup(enabled) {
  currentConfig.settings.launchAtStartup = !!enabled;
  persistConfig();
  if (process.platform === "linux") {
    try {
      const autostartDir = path.join(os.homedir(), ".config", "autostart");
      const desktopFile = path.join(autostartDir, "kaona-wheel.desktop");
      if (enabled) {
        fs.mkdirSync(autostartDir, { recursive: true });
        const execBin = fs.existsSync("/usr/bin/kaona-wheel") ? "/usr/bin/kaona-wheel" : `"${process.execPath}"`;
        const desktopContent = [
          "[Desktop Entry]",
          "Type=Application",
          "Name=Kaona Wheel",
          "Comment=Kaona Wheel Radial Launcher & MX Master 3 Driver",
          `Exec=${execBin} --minimized`,
          "Icon=kaona-wheel",
          "Terminal=false",
          "X-GNOME-Autostart-enabled=true",
          "",
        ].join("\n");
        fs.writeFileSync(desktopFile, desktopContent, "utf8");
      } else if (fs.existsSync(desktopFile)) {
        fs.unlinkSync(desktopFile);
      }
    } catch {}
  } else {
    try {
      app.setLoginItemSettings({
        openAtLogin: !!enabled,
        path: process.execPath,
        args: ["--minimized"],
      });
    } catch {}
  }
  broadcast("config:updated", currentConfig);
  rebuildTrayMenu();
}

// ─── IPC Handlers ────────────────────────────────────────────────────────────
function registerIpcHandlers() {
  ipcMain.handle("win:minimize", () => {
    if (studioWindow && !studioWindow.isDestroyed()) studioWindow.minimize();
  });
  ipcMain.handle("win:toggleMaximize", () => {
    if (!studioWindow || studioWindow.isDestroyed()) return false;
    if (studioWindow.isMaximized()) studioWindow.unmaximize();
    else studioWindow.maximize();
    return studioWindow.isMaximized();
  });
  ipcMain.handle("win:close", () => {
    if (currentConfig && currentConfig.settings && currentConfig.settings.closeBehavior === "quit") {
      isQuitting = true;
      app.quit();
      return;
    }
    if (studioWindow && !studioWindow.isDestroyed()) studioWindow.close();
  });
  ipcMain.handle("win:isMaximized", () => {
    return studioWindow && !studioWindow.isDestroyed() ? studioWindow.isMaximized() : false;
  });
  ipcMain.handle("studio:open", (_e, tab) => {
    setOverlayClosedState({ immediateHide: true });
    openOrFocusStudio(tab || "wheel");
  });
  ipcMain.handle("studio:openSliceEditor", (_e, payload) => {
    setOverlayClosedState({ immediateHide: true });
    openOrFocusStudio("wheel");
    if (studioWindow && !studioWindow.isDestroyed() && payload) {
      const emitFocus = () => {
        if (studioWindow && !studioWindow.isDestroyed()) {
          studioWindow.webContents.send("studio:focusSlice", payload);
        }
      };
      if (studioWindow.webContents.isLoading()) {
        studioWindow.webContents.once("did-finish-load", emitFocus);
      } else {
        setTimeout(emitFocus, 60);
      }
    }
    return { ok: true };
  });

  ipcMain.handle("wheel:getBootstrap", () => ({
    config: currentConfig,
    clipboard: clipboardItems,
    audio: liveState.audio,
    audioDevices: liveState.audioDevices,
    audioSessions: liveState.audioSessions,
    brightness: liveState.brightness,
    media: liveState.media,
    macro: liveState.macro,
    pomodoro: liveState.pomodoro,
    kaonaApps: getKaonaEcosystemCatalog(),
    kaonaAccount: kaonaCloudSync ? kaonaCloudSync.getState() : undefined,
    logiSync: liveState.logiSync,
    platform: process.platform,
    systemLocale: detectInstallerOrSystemLocale(),
  }));

  ipcMain.handle("wheel:saveConfig", (_e, nextConfig) => {
    currentConfig = configGuard.stripUnsafeIconUrls(deepMergeConfig(nextConfig, { isRuntimeSave: true }));
    persistConfig();
    syncDaemonConfig();
    rebuildTrayMenu();
    broadcast("config:updated", currentConfig);
    return currentConfig;
  });

  ipcMain.handle("wheel:resetDefaults", () => {
    currentConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));
    persistConfig();
    syncDaemonConfig();
    rebuildTrayMenu();
    broadcast("config:updated", currentConfig);
    return currentConfig;
  });

  ipcMain.handle("wheel:exportConfig", async () => {
    const kind = await dialog.showMessageBox(studioWindow, {
      type: "question",
      title: "Kaona Wheel",
      message: msgLocale("Que voulez-vous exporter ?", "What do you want to export?"),
      detail: msgLocale(
        "Export à partager : profils, macros, thème et réglages de la roue. Sans bloc-notes, extraits, historique de la pipette ni réglages propres à cet appareil ; les éléments qui contiennent une clé d'API ou un jeton sont retirés.\n\nSauvegarde complète : tout, y compris le bloc-notes et les extraits. À garder pour vous.",
        "Shareable export: profiles, macros, theme and wheel settings. No scratchpad, snippets, eyedropper history or device-specific settings; items containing an API key or token are removed.\n\nFull backup: everything, including the scratchpad and snippets. Keep it to yourself."
      ),
      buttons: [
        msgLocale("Annuler", "Cancel"),
        msgLocale("Export à partager", "Shareable export"),
        msgLocale("Sauvegarde complète", "Full backup"),
      ],
      defaultId: 1,
      cancelId: 0,
      noLink: true,
    });
    if (kind.response === 0) return { ok: false };
    const shareable = kind.response === 1;
    const res = await dialog.showSaveDialog(studioWindow, {
      title: msgLocale(
        "Exporter la configuration Kaona Wheel",
        "Export Kaona Wheel configuration"
      ),
      defaultPath: path.join(
        app.getPath("documents"),
        msgLocale("ma-configuration.kaonawheel.json", "kaona-wheel-config.kaonawheel.json")
      ),
      filters: [
        {
          name: msgLocale("Configuration Kaona Wheel", "Kaona Wheel Configuration"),
          extensions: ["kaonawheel.json", "json"],
        },
      ],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    let outPath = res.filePath;
    if (!outPath.endsWith(".kaonawheel.json") && outPath.endsWith(".json")) {
      // Keep user chosen .json or .kaonawheel.json cleanly
    } else if (!outPath.endsWith(".json")) {
      outPath += ".kaonawheel.json";
    }
    let payload = currentConfig;
    let removed = 0;
    if (shareable) {
      const profiles = (currentConfig.profiles || []).filter((p) => !configGuard.containsSecretText(p));
      const macros = (currentConfig.macros || []).filter((mc) => !configGuard.containsSecretText(mc));
      removed =
        (currentConfig.profiles || []).length - profiles.length + (currentConfig.macros || []).length - macros.length;
      const settings = { ...currentConfig.settings };
      for (const key of [
        "paused",
        "clipboardPaused",
        "clipboardPrivacyGuard",
        "kaonaCloudAutoSync",
        "launchAtStartup",
        "startMinimized",
        "closeBehavior",
        "excludedExes",
        "manualProfileOverride",
        "bugReportWebhookUrl",
        "onboardingCompleted",
      ]) {
        delete settings[key];
      }
      if (configGuard.containsSecretText(settings.tapAction)) delete settings.tapAction;
      payload = { version: currentConfig.version, settings, profiles, macros };
    }
    fs.writeFileSync(outPath, JSON.stringify(payload, null, 2), "utf8");
    return { ok: true, filePath: outPath, shareable, removed };
  });

  ipcMain.handle("wheel:importConfig", async () => {
    const res = await dialog.showOpenDialog(studioWindow, {
      title: msgLocale(
        "Importer une configuration Kaona Wheel (.kaonawheel.json)",
        "Import Kaona Wheel configuration (.kaonawheel.json)"
      ),
      properties: ["openFile"],
      filters: [
        {
          name: msgLocale("Configuration Kaona Wheel", "Kaona Wheel Configuration"),
          extensions: ["json"],
        },
      ],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false };
    try {
      const raw = readImportedJsonFile(res.filePaths[0]);
      let incoming;
      try {
        incoming = configGuard.sanitizeImportedConfig(raw, currentConfig);
      } catch {
        return {
          ok: false,
          error: msgLocale(
            "Ce fichier JSON n'est pas une configuration Kaona Wheel valide.",
            "This JSON file is not a valid Kaona Wheel configuration."
          ),
        };
      }
      const untrusted = listUntrustedSensitive(incoming, getLocallyTrustedFingerprints());
      const summaryLine = msgLocale(
        `Remplacer votre configuration par ce fichier ? Vos profils, macros, extraits, notes et réglages (déclencheur compris) seront remplacés par ${incoming.profiles.length} profil(s) importé(s).`,
        `Replace your configuration with this file? Your profiles, macros, snippets, notes and settings (trigger included) will be replaced by ${incoming.profiles.length} imported profile(s).`
      );
      if (untrusted.length > 0) {
        const choice = await confirmImportOfSensitive(untrusted, summaryLine);
        if (choice === "cancel") return { ok: false };
        if (choice === "ask") quarantineSensitive(untrusted);
        else releaseSensitive(untrusted);
      } else {
        const confirm = await dialog.showMessageBox(studioWindow, {
          type: "question",
          title: "Kaona Wheel",
          message: summaryLine,
          buttons: [msgLocale("Annuler", "Cancel"), msgLocale("Importer", "Import")],
          defaultId: 1,
          cancelId: 0,
          noLink: true,
        });
        if (confirm.response !== 1) return { ok: false };
      }
      currentConfig = deepMergeConfig(incoming);
      persistConfig();
      syncDaemonConfig();
      rebuildTrayMenu();
      broadcast("config:updated", currentConfig);
      return { ok: true, config: currentConfig };
    } catch (err) {
      return { ok: false, error: String(err) };
    }
  });

  ipcMain.on("overlay:setState", (_e, payload) => {
    if (!payload) return;
    if (!payload.open) {
      setOverlayClosedState();
    } else {
      liveState.overlayOpen = true;
      liveState.overlayLocked = !!payload.locked;
      sendToDaemon({
        cmd: "wheel_state",
        open: true,
        locked: !!payload.locked,
        typingInTool: !!payload.typingInTool,
      });
    }
  });

  ipcMain.on("overlay:setInteractive", (_e, payload) => {
    const { interactive, focusableInput } = payload && typeof payload === "object" ? payload : {};
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    overlayWindow.setIgnoreMouseEvents(!interactive);
    if (focusableInput) {
      overlayWindow.setFocusable(true);
      overlayWindow.focus();
    } else {
      overlayWindow.setFocusable(false);
    }
    sendToDaemon({
      cmd: "wheel_state",
      open: liveState.overlayOpen,
      locked: liveState.overlayLocked || !!interactive,
      typingInTool: !!focusableInput,
    });
  });

  ipcMain.handle("overlay:testOpen", () => {
    const pt = screen.getCursorScreenPoint();
    openOverlayAtDipPoint(pt.x, pt.y, performance.now(), true);
    return { ok: true };
  });

  ipcMain.handle("wheel:executeAction", (_e, action, context) => executeWheelAction(action, context));

  ipcMain.on("audio:setVolume", (_e, volume) => {
    const v = Math.max(0, Math.min(100, Math.round(volume)));
    liveState.audio.volume = v;
    sendToDaemon({ cmd: "set_volume", volume: v });
  });

  ipcMain.handle("audio:toggleMute", () => {
    sendToDaemon({ cmd: "toggle_mute" });
    return { ok: true };
  });

  ipcMain.handle("audio:toggleMicMute", () => {
    sendToDaemon({ cmd: "toggle_mic_mute" });
    return { ok: true };
  });

  ipcMain.handle("audio:listDevices", async () => {
    const resp = await requestFromDaemon({ cmd: "list_audio_devices" }, 900);
    if (resp && (Array.isArray(resp.outputs) || Array.isArray(resp.inputs))) {
      liveState.audioDevices = {
        outputs: resp.outputs || [],
        inputs: resp.inputs || [],
      };
    }
    return liveState.audioDevices;
  });

  ipcMain.handle("audio:setDevice", async (_e, payload) => {
    const resp = await requestFromDaemon(
      {
        cmd: "set_audio_device",
        deviceId: (payload && payload.deviceId) || "",
        flow: (payload && payload.flow) || "render",
      },
      900
    );
    return { ok: !!(resp && resp.ok !== false) };
  });

  ipcMain.handle("audio:cycleDevice", async (_e, flow) => {
    const resp = await requestFromDaemon(
      {
        cmd: "cycle_audio_device",
        flow: flow === "capture" ? "capture" : "render",
      },
      900
    );
    const sw = resp && resp.switched;
    return { ok: !!(sw && sw.ok !== false), name: sw && sw.name };
  });

  ipcMain.handle("audio:listSessions", async () => {
    const resp = await requestFromDaemon({ cmd: "list_audio_sessions" }, 900);
    if (resp && Array.isArray(resp.sessions)) {
      liveState.audioSessions = resp.sessions;
    }
    return liveState.audioSessions;
  });

  ipcMain.handle("audio:setAppVolume", async (_e, payload = {}) => {
    const pid = typeof payload.pid === "number" ? payload.pid : Number(liveState.lastForeground.pid) || 0;
    const exeName = payload.exeName || String(liveState.lastForeground.exeName || "");
    const resp = await requestFromDaemon(
      {
        cmd: "set_app_volume",
        pid,
        exeName,
        ...(typeof payload.volume === "number" ? { volume: payload.volume } : {}),
        ...(payload.toggleMute ? { toggleMute: true } : {}),
        ...(typeof payload.delta === "number" ? { delta: payload.delta } : {}),
      },
      900
    );
    return {
      ok: !!(resp && resp.ok !== false),
      volume: resp ? resp.volume : undefined,
      muted: resp ? resp.muted : undefined,
    };
  });

  ipcMain.on("wheel:jogStep", (_e, payload) => {
    if (!payload) return;
    if (payload.kind === "app_volume") {
      sendToDaemon({
        cmd: "set_app_volume",
        pid: Number(liveState.lastForeground.pid) || 0,
        exeName: String(liveState.lastForeground.exeName || ""),
        delta: payload.dir >= 0 ? 5 : -5,
      });
      return;
    }
    executeJogStep(payload.kind || "jog_timeline", payload.dir >= 0 ? 1 : -1, sendToDaemon);
  });

  ipcMain.handle("logi:setLinuxDpi", async (_e, dpi) => {
    const resp = await requestFromDaemon({ cmd: "set_logi_dpi", dpi: Number(dpi) || 1600 }, 900);
    return { ok: !!(resp && resp.ok), dpi: (resp && resp.dpi) || dpi };
  });

  ipcMain.handle("mouse:setDpiPreset", (_e, presetId) => {
    const list = getMouseDpiPresets();
    const found = list.find((p) => p.id === presetId) || list[0];
    const applied = applyMouseDpiPreset(found, true);
    return { ok: !!applied, preset: applied };
  });

  ipcMain.handle("mouse:cycleDpiPreset", () => {
    const applied = cycleMouseDpiPreset(1);
    return { ok: !!applied, preset: applied };
  });

  ipcMain.handle("mouse:setCustomDpi", (_e, payload) => {
    const dpi = Math.max(100, Math.min(16000, Math.round(Number(payload && payload.dpi) || 1200)));
    const speed = Math.max(1, Math.min(20, Math.round(Number(payload && payload.winSpeed) || dpiToWinSpeed(dpi))));
    const label = (payload && payload.label) || `${dpi} DPI`;
    const applied = applyMouseDpiPreset({ id: "custom_" + dpi, label, dpi, winSpeed: speed }, true);
    return { ok: !!applied, preset: applied };
  });

  ipcMain.handle("bluetooth:listDevices", async () => {
    const resp = await requestFromDaemon({ cmd: "list_bluetooth_devices" }, 2500);
    return resp && Array.isArray(resp.devices) ? resp.devices : [];
  });

  ipcMain.handle("bluetooth:connectDevice", (_e, payload) => connectBluetoothAudio(payload || {}));

  ipcMain.on("display:setBrightness", (_e, brightness) => {
    const b = Math.max(5, Math.min(100, Math.round(brightness)));
    liveState.brightness = b;
    sendToDaemon({ cmd: "set_brightness", brightness: b });
  });

  ipcMain.handle("media:control", (_e, cmd) => {
    sendToDaemon({ cmd: "media_control", action: cmd });
    return { ok: true };
  });

  ipcMain.handle("window:snap", (_e, mode) => {
    setOverlayClosedState({ immediateHide: true });
    sendToDaemon({
      cmd: "snap_window",
      hwnd: liveState.lastForeground.hwnd || 0,
      mode,
    });
    return { ok: true };
  });

  ipcMain.handle("color:pick", (_e, format, coords) => performColorPick(format, coords));

  ipcMain.handle("trigger:captureStart", () => {
    sendToDaemon({ cmd: "capture_trigger_start" });
    return { ok: true };
  });
  ipcMain.handle("trigger:captureStop", () => {
    sendToDaemon({ cmd: "capture_trigger_stop" });
    return { ok: true };
  });

  ipcMain.handle("macro:recordStart", (_e, recordMoves) => {
    sendToDaemon({ cmd: "record_start", recordMoves: !!recordMoves });
    // Every key is recorded while this runs (passwords included): hard stop.
    if (macroRecordTimer) clearTimeout(macroRecordTimer);
    macroRecordTimer = setTimeout(() => {
      macroRecordTimer = null;
      sendToDaemon({ cmd: "record_stop" });
      broadcast("toast:notify", {
        label: msgLocale(
          "Enregistrement de macro arrêté automatiquement après 60 secondes.",
          "Macro recording stopped automatically after 60 seconds."
        ),
        icon: "Circle",
      });
    }, MACRO_RECORD_MAX_MS);
    return { ok: true, maxMs: MACRO_RECORD_MAX_MS };
  });
  ipcMain.handle("macro:recordStop", () => {
    if (macroRecordTimer) {
      clearTimeout(macroRecordTimer);
      macroRecordTimer = null;
    }
    sendToDaemon({ cmd: "record_stop" });
    return { ok: true };
  });
  ipcMain.handle("macro:run", async (_e, macro) => {
    if (!(await ensureSensitiveApproved(configGuard.describeMacro(macro)))) {
      return { ok: false, blocked: true };
    }
    await runMacroNative(macro);
    return { ok: true };
  });
  ipcMain.handle("macro:stop", () => {
    jsMacroAbort = true;
    sendToDaemon({ cmd: "stop_macro" });
    return { ok: true };
  });

  ipcMain.handle("logi:inspect", async (_e, force) => {
    return safeInspectLogi(!!force);
  });

  ipcMain.handle("logi:emitBindKey", (_e, payload) => {
    const key = (payload && payload.key) || "F14";
    const seconds = (payload && payload.seconds) || 3;
    sendToDaemon({ cmd: "emit_bind_key", key, seconds });
    return { ok: true, key, seconds };
  });

  ipcMain.handle("logi:applySync", async () => {
    const sync = await safeInspectLogi(true);

    const globalProf =
      (currentConfig.profiles || []).find((p) => p.isDefault || p.id === "global") ||
      (currentConfig.profiles || [])[0];

    if (globalProf && Array.isArray(globalProf.ring1) && globalProf.ring1.length >= 8) {
      const tg = sync.thumbGestures;
      if (tg) {
        if (tg.click && tg.click.action) {
          currentConfig.settings.tapBehavior = "custom_action";
          currentConfig.settings.tapAction = tg.click.action;
          currentConfig.settings.tapActionLabel = `${tg.click.label} (${tg.click.summary})`;
        }
        const applyCardinal = (idx, gItem, dirTag) => {
          if (!gItem || !gItem.action) return;
          const prev = globalProf.ring1[idx] || {};
          globalProf.ring1[idx] = {
            ...prev,
            id: prev.id || `g-r1-${idx}`,
            label: gItem.label.slice(0, 18),
            subtitle: `${dirTag} · ${gItem.summary}`.slice(0, 26),
            icon: gItem.icon || prev.icon || "Zap",
            action: gItem.action,
          };
        };
        applyCardinal(0, tg.up, "Haut");
        applyCardinal(2, tg.right, "Droite");
        applyCardinal(4, tg.down, "Bas");
        applyCardinal(6, tg.left, "Gauche");
      }

      if (Array.isArray(sync.actionRing) && sync.actionRing.length > 0 && globalProf.ring1[6]) {
        globalProf.ring1[6].pushPast = {
          mode: "sub_fan",
          items: sync.actionRing.slice(0, 7).map((ar, idx) => ({
            id: `ar_sync_${idx}`,
            label: ar.label.slice(0, 18),
            icon: ar.icon || "Command",
            action: ar.action,
          })),
        };
      }

      if (sync.otherButtons && typeof sync.otherButtons === "object") {
        const mb = { ...(globalProf.mouseButtons || {}) };
        const usedTrigBtn =
          currentConfig.settings.trigger?.kind === "mouse"
            ? currentConfig.settings.trigger.mouseButton
            : null;
        if (sync.otherButtons.back?.action && usedTrigBtn !== "Mouse4" && !mb.Mouse4) {
          mb.Mouse4 = sync.otherButtons.back.action;
        }
        if (sync.otherButtons.forward?.action && usedTrigBtn !== "Mouse5" && !mb.Mouse5) {
          mb.Mouse5 = sync.otherButtons.forward.action;
        }
        if (sync.otherButtons.middle?.action && usedTrigBtn !== "MiddleClick" && !mb.MiddleClick) {
          mb.MiddleClick = sync.otherButtons.middle.action;
        }
        if (Object.keys(mb).length > 0) {
          globalProf.mouseButtons = mb;
        }
      }
    }

    if (Array.isArray(sync.importedMacros) && sync.importedMacros.length > 0) {
      const existingNames = new Set(
        (currentConfig.macros || []).map((m) => String(m.name || "").toLowerCase())
      );
      const existingIds = new Set((currentConfig.macros || []).map((m) => m.id));
      for (const imp of sync.importedMacros) {
        if (!existingIds.has(imp.id) && !existingNames.has(String(imp.name || "").toLowerCase())) {
          currentConfig.macros.push(imp);
        }
      }
    }

    persistConfig();
    syncDaemonConfig();
    rebuildTrayMenu();
    broadcast("config:updated", currentConfig);
    return { ok: true, config: currentConfig, logiSync: sync };
  });

  ipcMain.handle("apps:listInstalled", (_e, forceRefresh) => listInstalledStartMenuApps(!!forceRefresh));

  ipcMain.handle("dialog:pickPath", async (_e, mode) => {
    const props = mode === "folder" ? ["openDirectory"] : ["openFile"];
    const filters =
      mode === "exe"
        ? process.platform === "win32"
          ? [{ name: "Applications & Scripts", extensions: ["exe", "lnk", "bat", "cmd", "ps1"] }]
          : process.platform === "darwin"
            ? [{ name: "Applications & Scripts", extensions: ["app", "sh", "command"] }]
            : [{ name: "Applications & Scripts", extensions: ["desktop", "AppImage", "sh", "py"] }]
        : undefined;
    const res = await dialog.showOpenDialog(studioWindow, {
      properties: props,
      filters,
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return null;
    return res.filePaths[0];
  });

  // On-Demand Active Selection Capture (Magic Selection Ring via Tab or Sparkles pill)
  ipcMain.handle("selection:captureActive", async () => {
    suppressClipboardWatchUntil = Date.now() + 1400;
    const snap = await snapshotClipboardForRestore();
    const prevText = snap.confidential ? "" : snap.text;

    try {
      await clip.writeText("");
      await requestFromDaemon(
        {
          cmd: "copy_from_target",
          hwnd: liveState.lastForeground.hwnd || 0,
        },
        450
      );
      let captured = "";
      for (let i = 0; i < 8; i++) {
        await new Promise((r) => setTimeout(r, 22));
        const cur = ((await clip.readText()) || "").trim();
        if (cur) {
          captured = cur;
          break;
        }
      }
      // Restore user's previous clipboard (cleared if it was confidential)
      await restoreClipboardSnapshot(snap);

      const effective = captured || prevText.trim();
      if (!effective) return null;
      const hint = detectSelectionContextHint(effective, {
        ...buildIntegrationsRuntimeOpts(),
        isActiveSelection: true,
      });
      if (hint && liveState.overlayOpen && overlayWindow && !overlayWindow.isDestroyed()) {
        overlayWindow.webContents.send("overlay:selectionDetected", hint);
      }
      return hint;
    } catch {
      await restoreClipboardSnapshot(snap);
      return null;
    } finally {
      suppressClipboardWatchUntil = Date.now() + 350;
    }
  });

  ipcMain.handle("kaona:listEcosystem", () => getKaonaEcosystemCatalog());
  ipcMain.handle("kaona:launchApp", (_e, appId) => launchKaonaEcosystemApp(appId));

  ipcMain.handle("clipboard:list", () => clipboardItems);
  ipcMain.handle("clipboard:paste", async (_e, id) => {
    const item = clipboardItems.find((i) => i.id === id);
    if (!item) return { ok: false };
    suppressClipboardWatchUntil = Date.now() + 900;
    if (item.kind === "image") {
      let fullImg = null;
      if (item.imagePath && fs.existsSync(item.imagePath)) {
        const diskImg = await readClipboardImageFile(item.imagePath);
        if (diskImg) fullImg = diskImg;
      }
      if (!fullImg && item.imageDataUrl) {
        fullImg = nativeImage.createFromDataURL(item.imageDataUrl);
      }
      if (fullImg && !fullImg.isEmpty()) {
        await clip.writeImage(fullImg);
      }
    } else if (item.text) {
      await clip.writeText(item.text);
    }
    setOverlayClosedState();
    maybeWarnUipiBlockedInput();
    sendToDaemon({
      cmd: "paste_to_target",
      hwnd: liveState.lastForeground.hwnd || 0,
    });
    return { ok: true };
  });

  ipcMain.handle("clipboard:togglePin", (_e, id) => {
    clipboardItems = clipboardItems.map((it) =>
      it.id === id ? { ...it, pinned: !it.pinned } : it
    );
    const pinned = clipboardItems.filter((i) => i.pinned);
    const unpinned = clipboardItems.filter((i) => !i.pinned);
    clipboardItems = [...pinned, ...unpinned];
    persistClipboardHistory();
    broadcast("clipboard:updated", clipboardItems);
    return clipboardItems;
  });

  ipcMain.handle("clipboard:delete", (_e, id) => {
    clipboardItems = clipboardItems.filter((it) => it.id !== id);
    persistClipboardHistory();
    pruneOrphanClipboardImages();
    broadcast("clipboard:updated", clipboardItems);
    return clipboardItems;
  });

  ipcMain.handle("clipboard:clear", () => {
    clipboardItems = clipboardItems.filter((it) => it.pinned);
    persistClipboardHistory();
    pruneOrphanClipboardImages();
    broadcast("clipboard:updated", clipboardItems);
    return clipboardItems;
  });

  ipcMain.handle("scratchpad:save", (_e, content) => {
    currentConfig.scratchpad = {
      content: String(content || ""),
      updatedAt: new Date().toISOString(),
    };
    persistConfig();
    broadcast("config:updated", currentConfig);
    return currentConfig.scratchpad;
  });

  ipcMain.handle("system:setLaunchAtLogin", (_e, enabled) => {
    setLaunchAtStartup(!!enabled);
    return currentConfig.settings.launchAtStartup;
  });

  function compareSemver(a, b) {
    const parse = (raw) => {
      const clean = String(raw || "")
        .trim()
        .replace(/^v/i, "")
        .split("+")[0];
      const [coreStr, preStr] = clean.split("-", 2);
      const core = (coreStr || "0.0.0")
        .split(".")
        .map((n) => {
          const parsed = parseInt(n, 10);
          return Number.isFinite(parsed) ? parsed : 0;
        });
      while (core.length < 3) core.push(0);
      return { core, pre: preStr ? preStr.split(".") : [] };
    };
    const va = parse(a);
    const vb = parse(b);
    for (let i = 0; i < Math.max(va.core.length, vb.core.length); i++) {
      const na = va.core[i] || 0;
      const nb = vb.core[i] || 0;
      if (na > nb) return 1;
      if (na < nb) return -1;
    }
    if (va.pre.length === 0 && vb.pre.length > 0) return 1;
    if (va.pre.length > 0 && vb.pre.length === 0) return -1;
    for (let i = 0; i < Math.max(va.pre.length, vb.pre.length); i++) {
      const pa = va.pre[i];
      const pb = vb.pre[i];
      if (pa === undefined) return -1;
      if (pb === undefined) return 1;
      const numA = /^\d+$/.test(pa) ? parseInt(pa, 10) : null;
      const numB = /^\d+$/.test(pb) ? parseInt(pb, 10) : null;
      if (numA !== null && numB !== null) {
        if (numA !== numB) return numA > numB ? 1 : -1;
      } else if (pa !== pb) {
        return pa > pb ? 1 : -1;
      }
    }
    return 0;
  }

  function isTrustedUpdateHost(parsedUrl) {
    if (!parsedUrl || parsedUrl.protocol !== "https:") return false;
    const host = parsedUrl.hostname.toLowerCase();
    return (
      host === "lucasmoreau.fr" ||
      host.endsWith(".lucasmoreau.fr") ||
      host === "github.com" ||
      host.endsWith(".githubusercontent.com")
    );
  }

  // The release manifest (version, URL, SHA-256) is the root of trust of an
  // update: it is only ever read from these two exact hosts.
  function isTrustedUpdateApiHost(parsedUrl) {
    if (!parsedUrl || parsedUrl.protocol !== "https:") return false;
    const host = parsedUrl.hostname.toLowerCase();
    return host === "kaona-api.lucasmoreau.fr" || host === "os.lucasmoreau.fr";
  }

  function resolveUpdateAssetUrl(rawUrl) {
    const clean = String(rawUrl || "").trim();
    if (!clean) return "";
    if (clean.startsWith("/")) {
      try {
        return new URL(clean, KAONA_OS_ORIGIN).toString();
      } catch {
        return "";
      }
    }
    return clean;
  }

  function formatReleaseChangelog(entry) {
    if (!entry || typeof entry !== "object") return "";
    if (typeof entry.releaseNotes === "string" && entry.releaseNotes.trim()) {
      return entry.releaseNotes.trim();
    }
    if (typeof entry.changelog === "string" && entry.changelog.trim()) {
      return entry.changelog.trim();
    }
    if (Array.isArray(entry.changelog) && entry.changelog.length > 0) {
      const blocks = [];
      for (const ch of entry.changelog.slice(0, 3)) {
        if (!ch || typeof ch !== "object") continue;
        const headParts = [];
        if (ch.version) headParts.push(`v${String(ch.version).replace(/^v/i, "")}`);
        if (ch.title) headParts.push(String(ch.title).trim());
        if (ch.date) headParts.push(`(${String(ch.date).trim()})`);
        const header = headParts.join(" — ");
        const lines = Array.isArray(ch.notes)
          ? ch.notes.map((n) => `• ${String(n || "").trim()}`).filter((l) => l.length > 2)
          : typeof ch.notes === "string" && ch.notes.trim()
            ? [ch.notes.trim()]
            : [];
        const section = [header, ...lines].filter(Boolean).join("\n");
        if (section) blocks.push(section);
      }
      return blocks.join("\n\n").trim();
    }
    return "";
  }

  function readLatestAvailableVersion() {
    let best = APP_BOOT_VERSION;
    try {
      const pkgPath = path.join(ROOT_DIR, "package.json");
      if (fs.existsSync(pkgPath)) {
        const v = JSON.parse(fs.readFileSync(pkgPath, "utf8")).version;
        if (v && compareSemver(v, best) > 0) {
          best = v;
        }
      }
    } catch {}
    return best;
  }

  let cachedRemoteRelease = {
    latestVersion: "",
    downloadUrl: "",
    releaseNotes: "",
    sha256: "",
    size: 0,
  };

  function httpsJsonGet(urlStr, timeoutMs = 2800, hopsLeft = 2) {
    return new Promise((resolve) => {
      try {
        const parsedTarget = new URL(urlStr);
        if (!isTrustedUpdateApiHost(parsedTarget)) {
          resolve(null);
          return;
        }
        const req = https.get(
          parsedTarget.toString(),
          {
            timeout: timeoutMs,
            headers: {
              "User-Agent": `KaonaWheel/${APP_BOOT_VERSION} (${process.platform}; ${process.arch})`,
              Accept: "application/json",
            },
          },
          (res) => {
            if (
              res.statusCode &&
              res.statusCode >= 300 &&
              res.statusCode < 400 &&
              res.headers.location &&
              hopsLeft > 0
            ) {
              res.resume();
              try {
                const nextUrl = new URL(res.headers.location, parsedTarget.toString()).toString();
                httpsJsonGet(nextUrl, timeoutMs, hopsLeft - 1).then(resolve);
              } catch {
                resolve(null);
              }
              return;
            }
            if (res.statusCode !== 200) {
              res.resume();
              resolve(null);
              return;
            }
            let raw = "";
            res.setEncoding("utf8");
            res.on("data", (c) => {
              if (raw.length < 262144) raw += c;
            });
            res.on("end", () => {
              try {
                resolve(JSON.parse(raw));
              } catch {
                resolve(null);
              }
            });
          }
        );
        req.on("timeout", () => {
          req.destroy();
          resolve(null);
        });
        req.on("error", () => resolve(null));
      } catch {
        resolve(null);
      }
    });
  }

  async function fetchRemoteReleaseInfo() {
    const platKey =
      process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
    const data =
      (await httpsJsonGet(
        `${KAONA_UPDATER_CHECK_ENDPOINT}?current=${encodeURIComponent(APP_BOOT_VERSION)}&os=${platKey}&arch=${process.arch}`,
        1600
      )) ||
      (await httpsJsonGet(
        `${KAONA_RELEASES_ENDPOINT}?app=kaona-wheel&platform=${platKey}&arch=${process.arch}`,
        2800
      )) ||
      (await httpsJsonGet("https://os.lucasmoreau.fr/api/kaona-os/apps", 2400));

    if (!data || typeof data !== "object") return cachedRemoteRelease;

    let entry = data;
    if (Array.isArray(data.apps)) {
      entry =
        data.apps.find((a) => a && (a.id === "kaona-wheel" || a.slug === "kaona-wheel" || a.id === "wheel")) ||
        {};
    } else if (data["kaona-wheel"]) {
      entry = data["kaona-wheel"];
    }

    const matchPlatItem = (list) => {
      if (!Array.isArray(list)) return null;
      return (
        list.find((it) => {
          if (!it || typeof it !== "object") return false;
          const p = String(it.id || it.platform || it.os || "").toLowerCase();
          return p === platKey || p === process.platform;
        }) || null
      );
    };

    const platFromList = matchPlatItem(entry.platformsList);
    const platFromFiles = matchPlatItem(entry.files);
    const platEntry = platFromList || platFromFiles || null;

    const ver = String(
      (platEntry && platEntry.version) || entry.latestVersion || entry.version || ""
    ).trim();
    const downloads = entry.downloads || entry.assets || {};
    const rawDlUrl = String(
      (platEntry && (platEntry.url || platEntry.downloadUrl)) ||
        entry.downloadUrl ||
        downloads[process.platform] ||
        downloads[platKey] ||
        (process.platform === "win32"
          ? entry.windowsUrl
          : process.platform === "darwin"
            ? entry.macosUrl
            : entry.linuxUrl) ||
        ""
    ).trim();
    const dlUrl = resolveUpdateAssetUrl(rawDlUrl);
    const sha256 = String((platEntry && platEntry.sha256) || entry.sha256 || "")
      .trim()
      .toLowerCase();
    const size = Number((platEntry && platEntry.size) || entry.size || 0) || 0;
    const notes = formatReleaseChangelog(entry);

    if (ver) {
      cachedRemoteRelease = {
        latestVersion: ver,
        downloadUrl: dlUrl,
        releaseNotes: notes,
        sha256,
        size,
      };
    }
    return cachedRemoteRelease;
  }

  function buildAppInfoPayload(checkedNow = false) {
    let latestVersion = readLatestAvailableVersion();
    if (
      cachedRemoteRelease.latestVersion &&
      compareSemver(cachedRemoteRelease.latestVersion, latestVersion) > 0
    ) {
      latestVersion = cachedRemoteRelease.latestVersion;
    }
    let diskVersion = APP_BOOT_VERSION;
    try {
      diskVersion =
        JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version ||
        APP_BOOT_VERSION;
    } catch {}
    const upToDate = compareSemver(diskVersion, latestVersion) >= 0;
    return {
      version: diskVersion,
      latestVersion,
      upToDate,
      buildDate: "2026-11-13",
      platform: process.platform,
      arch: process.arch,
      exePath: process.execPath,
      appPath: app.isPackaged ? path.dirname(process.execPath) : ROOT_DIR,
      userDataPath: getDataDir(),
      startedAt: APP_STARTED_AT,
      daemonPid: hookProc && hookProc.pid ? hookProc.pid : null,
      daemonReady: !!daemonReady,
      isAdmin: !!liveState.isAdmin || processElevatedSnapshot,
      ...(cachedRemoteRelease.downloadUrl ? { downloadUrl: cachedRemoteRelease.downloadUrl } : {}),
      ...(cachedRemoteRelease.releaseNotes ? { releaseNotes: cachedRemoteRelease.releaseNotes } : {}),
      ...(cachedRemoteRelease.sha256 ? { sha256: cachedRemoteRelease.sha256 } : {}),
      ...(checkedNow ? { checkedAt: new Date().toISOString() } : {}),
    };
  }

  ipcMain.handle("system:getAppInfo", () => buildAppInfoPayload(false));

  ipcMain.handle("system:checkUpdates", async () => {
    await fetchRemoteReleaseInfo();
    return buildAppInfoPayload(true);
  });

  setTimeout(async () => {
    if (isQuitting) return;
    try {
      const rel = await fetchRemoteReleaseInfo();
      if (rel && rel.latestVersion && compareSemver(rel.latestVersion, APP_BOOT_VERSION) > 0) {
        broadcast("update:available", buildAppInfoPayload(true));
      }
    } catch {}
  }, 12000);

  ipcMain.handle("system:downloadAndInstallUpdate", async () => {
    // The URL and the expected SHA-256 both come from the manifest this process
    // fetched itself; the window cannot supply either.
    const resolvedUrl = resolveUpdateAssetUrl(cachedRemoteRelease.downloadUrl || "");
    const expectedSha256 = String(cachedRemoteRelease.sha256 || "");
    if (!resolvedUrl) {
      return {
        ok: false,
        error: msgLocale(
          "Aucune URL d’installeur disponible pour cette plateforme.",
          "No installer download URL available for this platform."
        ),
      };
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(resolvedUrl);
    } catch {
      return {
        ok: false,
        error: msgLocale("URL de mise à jour invalide.", "Invalid update URL."),
      };
    }
    if (!isTrustedUpdateHost(parsedUrl)) {
      return {
        ok: false,
        error: msgLocale("Hôte de téléchargement non autorisé.", "Untrusted update download host."),
      };
    }

    if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
      return {
        ok: false,
        error: msgLocale(
          "Mise à jour refusée : le serveur n’a pas fourni d’empreinte SHA-256 valide pour cet installeur.",
          "Update refused: the server did not provide a valid SHA-256 for this installer."
        ),
      };
    }

    const defaultExt =
      process.platform === "win32" ? ".exe" : process.platform === "darwin" ? ".dmg" : ".deb";
    const baseName = path.basename(parsedUrl.pathname) || `Kaona-Wheel-Update${defaultExt}`;
    const safeName = baseName.replace(/[^a-zA-Z0-9._-]/g, "_");
    // Fresh, unpredictable folder so nothing can be planted at the path we launch.
    let destPath;
    try {
      destPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kaona-wheel-update-")), safeName);
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }

    const downloadFileWithRedirects = (targetUrl, hopsLeft = 3) =>
      new Promise((resolve, reject) => {
        let targetParsed;
        try {
          targetParsed = new URL(targetUrl);
        } catch {
          reject(new Error("Invalid redirect URL"));
          return;
        }
        if (!isTrustedUpdateHost(targetParsed)) {
          reject(new Error("Untrusted redirect host"));
          return;
        }
        https
          .get(
            targetParsed.toString(),
            {
              timeout: 90000,
              headers: { "User-Agent": `KaonaWheel/${APP_BOOT_VERSION}` },
            },
            (res) => {
              if (
                res.statusCode &&
                res.statusCode >= 300 &&
                res.statusCode < 400 &&
                res.headers.location &&
                hopsLeft > 0
              ) {
                const nextUrl = new URL(res.headers.location, targetUrl).toString();
                res.resume();
                downloadFileWithRedirects(nextUrl, hopsLeft - 1).then(resolve, reject);
                return;
              }
              if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`HTTP ${res.statusCode}`));
                return;
              }
              const totalBytes =
                Number(res.headers["content-length"] || 0) || cachedRemoteRelease.size || 0;
              let transferredBytes = 0;
              let lastProgressSentAt = 0;
              const hash = crypto.createHash("sha256");
              const fileStream = fs.createWriteStream(destPath);

              broadcast("update:progress", {
                phase: "downloading",
                percent: 0,
                transferredBytes: 0,
                totalBytes,
              });

              res.on("data", (chunk) => {
                transferredBytes += chunk.length;
                hash.update(chunk);
                const now = Date.now();
                if (now - lastProgressSentAt >= 80) {
                  lastProgressSentAt = now;
                  const percent =
                    totalBytes > 0
                      ? Math.min(99, Math.round((transferredBytes / totalBytes) * 100))
                      : 0;
                  broadcast("update:progress", {
                    phase: "downloading",
                    percent,
                    transferredBytes,
                    totalBytes,
                  });
                }
              });

              res.pipe(fileStream);
              fileStream.on("finish", () =>
                fileStream.close(() =>
                  resolve({
                    destPath,
                    sha256: hash.digest("hex").toLowerCase(),
                    size: transferredBytes,
                  })
                )
              );
              fileStream.on("error", (err) => {
                try {
                  fs.unlinkSync(destPath);
                } catch {}
                reject(err);
              });
            }
          )
          .on("error", reject);
      });

    try {
      const dlResult = await downloadFileWithRedirects(parsedUrl.toString(), 3);
      const st = fs.statSync(destPath);
      if (!st.size || st.size < 1024) {
        return {
          ok: false,
          error: msgLocale("Fichier téléchargé incomplet.", "Downloaded installer file is incomplete."),
        };
      }
      broadcast("update:progress", {
        phase: "verifying",
        percent: 100,
        transferredBytes: st.size,
        totalBytes: st.size,
      });
      if (dlResult.sha256 !== expectedSha256) {
        try {
          fs.unlinkSync(destPath);
        } catch {}
        return {
          ok: false,
          error: msgLocale(
            "Échec de vérification d’intégrité SHA-256 de la mise à jour.",
            "Update SHA-256 integrity verification failed."
          ),
        };
      }
      broadcast("update:progress", {
        phase: "launching",
        percent: 100,
        transferredBytes: st.size,
        totalBytes: st.size,
      });
      await shell.openPath(destPath);
      return { ok: true, filePath: destPath, sha256: dlResult.sha256 };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  });

  ipcMain.handle("system:restartApp", () => {
    performCleanRelaunch();
    return { ok: true };
  });

  ipcMain.handle("system:relaunchAdmin", async () => {
    if (process.platform !== "win32") {
      return { ok: false, error: "Windows only" };
    }
    if (liveState.isAdmin) {
      return { ok: true, alreadyAdmin: true };
    }
    const relaunchArgs = JSON.stringify({
      exe: process.execPath,
      args: app.isPackaged ? [] : [`"${ROOT_DIR}"`],
    });
    try {
      await execFileAsync(
        path.join(WINDOWS_SYSTEM32, "WindowsPowerShell", "v1.0", "powershell.exe"),
        ["-NoProfile", "-NonInteractive", "-WindowStyle", "Hidden", "-Command", WINDOWS_ELEVATED_RELAUNCH_COMMAND],
        { windowsHide: true, timeout: 25000, env: { ...process.env, KW_RELAUNCH_ARGS: relaunchArgs } }
      );
      isQuitting = true;
      closeShelfWindow();
      if (clipboardTimer) clearInterval(clipboardTimer);
      if (mediaPollTimer) clearInterval(mediaPollTimer);
      if (daemonWatchdogTimer) clearInterval(daemonWatchdogTimer);
      if (hookProc && !hookProc.killed) {
        try {
          hookProc.kill();
        } catch {}
      }
      try {
        app.releaseSingleInstanceLock();
      } catch {}
      setTimeout(() => app.exit(0), 80);
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        canceled: true,
        error: String(err && err.message ? err.message : err),
      };
    }
  });

  ipcMain.handle("system:openFolder", (_e, target) => {
    const appDir = app.isPackaged ? path.dirname(process.execPath) : ROOT_DIR;
    const dir = target === "appPath" ? appDir : getDataDir();
    shell.openPath(dir).catch(() => {});
    return { ok: true };
  });

  ipcMain.handle("system:toggleKeepAwake", (_e, explicit) => {
    const next = toggleKeepAwakeState(explicit);
    return { ok: true, keepAwake: next };
  });

  ipcMain.handle("system:listLocalPorts", async () => {
    const state = await listLocalPortsAndNetwork();
    lastListedPortPids = new Set(((state && state.ports) || []).map((p) => Number(p.pid)).filter(Boolean));
    return state;
  });

  ipcMain.handle("system:killPortProcess", async (_e, pid) => {
    const numPid = Number(pid);
    if (!Number.isInteger(numPid) || numPid <= 4 || numPid === process.pid) {
      return { ok: false, error: "PID protégé" };
    }
    // The PID must still be listening on a port right now, and must have been
    // shown in the ports list: no arbitrary process can be killed.
    if (!lastListedPortPids.has(numPid)) {
      return { ok: false, error: msgLocale("Processus absent de la liste des ports.", "Process not in the ports list.") };
    }
    const fresh = await listLocalPortsAndNetwork();
    if (!((fresh && fresh.ports) || []).some((p) => Number(p.pid) === numPid)) {
      return { ok: false, error: msgLocale("Ce processus n'écoute plus sur aucun port.", "This process no longer listens on a port.") };
    }
    try {
      if (process.platform === "win32") {
        await execFileAsync(path.join(WINDOWS_SYSTEM32, "taskkill.exe"), ["/PID", String(numPid), "/F"], {
          windowsHide: true,
        });
      } else {
        process.kill(numPid, "SIGTERM");
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  });

  ipcMain.handle("system:flushDns", async () => {
    try {
      if (process.platform === "win32") {
        await execFileAsync("ipconfig.exe", ["/flushdns"], { windowsHide: true });
      } else if (process.platform === "darwin") {
        await execFileAsync("dscacheutil", ["-flushcache"]);
      } else {
        const resolvectl = findExecutableOnPath("resolvectl");
        if (resolvectl) {
          await execFileAsync(resolvectl, ["flush-caches"]);
        } else {
          await execFileAsync("systemd-resolve", ["--flush-caches"]);
        }
      }
      return { ok: true };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  });

  ipcMain.handle("roadmap:getSummary", async (_e, target) => {
    return getRoadmapSummary(target || "board1");
  });

  ipcMain.handle("roadmap:addNote", async (_e, payload) => {
    return addRoadmapNote(payload || {});
  });

  ipcMain.handle("roadmap:triggerDictation", async () => {
    const rawChord =
      (liveState.logiSync && liveState.logiSync.kaonaSpeechShortcuts && liveState.logiSync.kaonaSpeechShortcuts.handsfree) ||
      "Ctrl+Shift+Alt";
    const keys = String(rawChord)
      .split("+")
      .map((k) => k.trim())
      .filter(Boolean);
    sendToDaemon({
      cmd: "send_chord",
      keys: keys.length > 0 ? keys : ["Ctrl", "Shift", "Alt"],
      delayBeforeMs: 40,
    });
    return { ok: true };
  });

  ipcMain.handle("localsend:getState", async () => {
    return getLocalSendState();
  });

  ipcMain.handle("localsend:sendFile", async (_e, payload) => {
    return sendFileViaLocalSendOrMac(payload || {});
  });

  ipcMain.handle("localsend:shelfAction", async (_e, payload) => {
    return handleShelfAction(payload || {});
  });

  ipcMain.handle("pomodoro:getState", () => ({ ...liveState.pomodoro }));

  ipcMain.handle("pomodoro:control", (_e, payload) => controlPomodoroState(payload || {}));

  ipcMain.handle("bug:submit", async (_e, payload) => submitDiscordBugReport(payload || {}));

  ipcMain.handle("drop:getSlices", (_e, filePaths) =>
    buildDropFileSlices(filePaths || [], buildIntegrationsRuntimeOpts())
  );

  // ─── Floating Drop Shelf IPC (v2.4.0) ──────────────────────────────────────
  ipcMain.handle("shelf:getState", () => buildShelfStatePayload());
  ipcMain.handle("shelf:open", () => {
    shelfCollapsed = false;
    return openOrUpdateShelfWindow({ autoShow: true });
  });
  ipcMain.handle("shelf:close", () => {
    closeShelfWindow();
    return { ok: true };
  });
  ipcMain.handle("shelf:setCollapsed", (_e, collapsed) => {
    shelfCollapsed = !!collapsed;
    return openOrUpdateShelfWindow({ autoShow: true });
  });
  ipcMain.handle("shelf:addFiles", (_e, filePaths) => {
    return addPathsToDropShelf(Array.isArray(filePaths) ? filePaths : [], { autoOpenWindow: true });
  });
  ipcMain.handle("shelf:removeFile", (_e, filePath) => {
    if (Array.isArray(liveState.shelfFiles)) {
      liveState.shelfFiles = liveState.shelfFiles.filter((f) => f !== filePath);
    }
    return openOrUpdateShelfWindow({
      autoShow: Boolean(shelfWindow && !shelfWindow.isDestroyed() && shelfWindow.isVisible()),
    });
  });
  ipcMain.handle("shelf:clear", () => {
    liveState.shelfFiles = [];
    return openOrUpdateShelfWindow({
      autoShow: Boolean(shelfWindow && !shelfWindow.isDestroyed() && shelfWindow.isVisible()),
    });
  });
  ipcMain.on("shelf:startDrag", (event, rawPaths) => {
    try {
      const list = Array.isArray(rawPaths) ? rawPaths : [rawPaths];
      const valid = list
        .map((p) => String(p || "").trim())
        .filter((p) => p && fs.existsSync(p));
      if (valid.length === 0) return;
      const icon = getDragIconForShelfFile(valid[0]);
      event.sender.startDrag({
        file: valid[0],
        files: valid,
        icon,
      });
    } catch (err) {
      console.error("[Kaona Wheel] shelf:startDrag error:", err);
    }
  });

  // ─── OS Permissions Assistant, Open Windows Picker & Single-Profile Export/Import (v2.4.0) ───
  async function queryOsPermissionsStatus() {
    const resp = daemonReady ? await requestFromDaemon({ cmd: "check_permissions" }, 700) : null;
    if (resp && typeof resp.isAdmin === "boolean") {
      liveState.isAdmin = resp.isAdmin;
    }
    if (process.platform === "darwin") {
      let axTrusted = !!(resp && resp.accessibilityGranted);
      try {
        const { systemPreferences } = require("electron");
        if (systemPreferences && typeof systemPreferences.isTrustedAccessibilityClient === "function") {
          axTrusted = axTrusted || systemPreferences.isTrustedAccessibilityClient(false);
        }
      } catch {}
      return {
        platform: "darwin",
        daemonReady: Boolean(daemonReady && hookProc),
        isAdmin: false,
        accessibilityGranted: axTrusted,
        screenCaptureGranted: resp ? resp.screenCaptureGranted !== false : true,
        inputGroupGranted: true,
        uinputWritable: true,
        hasXdotool: true,
        hasWlClipboard: true,
        hasPactl: true,
      };
    }
    if (process.platform === "linux") {
      return {
        platform: "linux",
        daemonReady: Boolean(daemonReady && hookProc),
        isAdmin: false,
        accessibilityGranted: true,
        screenCaptureGranted: true,
        inputGroupGranted: resp ? !!resp.inputGroupGranted : false,
        uinputWritable: resp ? !!resp.uinputWritable : false,
        hasXdotool: resp ? !!resp.hasXdotool : false,
        hasWlClipboard: resp ? !!resp.hasWlClipboard : false,
        hasPactl: resp ? !!resp.hasPactl : false,
      };
    }
    return {
      platform: "win32",
      daemonReady: Boolean(daemonReady && hookProc),
      isAdmin: !!liveState.isAdmin,
      accessibilityGranted: Boolean(daemonReady && (!resp || resp.mouseHook !== false)),
      screenCaptureGranted: true,
      inputGroupGranted: true,
      uinputWritable: true,
      hasXdotool: true,
      hasWlClipboard: true,
      hasPactl: true,
    };
  }

  ipcMain.handle("system:checkPermissions", () => queryOsPermissionsStatus());

  ipcMain.handle("system:requestPermission", async (_e, kind) => {
    if (process.platform === "darwin") {
      try {
        if (kind === "screen") {
          await requestFromDaemon({ cmd: "request_permission", kind: "screen" }, 800);
          shell
            .openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture")
            .catch(() => {});
        } else {
          const { systemPreferences } = require("electron");
          if (systemPreferences && typeof systemPreferences.isTrustedAccessibilityClient === "function") {
            systemPreferences.isTrustedAccessibilityClient(true);
          }
          await requestFromDaemon({ cmd: "request_permission", kind: "accessibility" }, 800);
          shell
            .openExternal("x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility")
            .catch(() => {});
        }
      } catch {}
    } else if (process.platform === "win32" && !daemonReady) {
      startNativeDaemon();
      await sleepMs(350);
    }
    return queryOsPermissionsStatus();
  });

  ipcMain.handle("window:listOpen", async () => {
    const resp = await requestFromDaemon({ cmd: "list_open_windows", maxCount: 24 }, 900);
    const rawWins =
      resp && Array.isArray(resp.windows)
        ? resp.windows
        : Array.isArray(liveState.openWindows)
          ? liveState.openWindows
          : [];
    const seenExe = new Set();
    const out = [];
    for (const w of rawWins) {
      const exeName = String(w.exeName || w.appLabel || "").trim();
      const title = String(w.title || w.appLabel || "").trim();
      if (!exeName && !title) continue;
      const dedup = (exeName || title).toLowerCase();
      if (seenExe.has(dedup)) continue;
      seenExe.add(dedup);
      let iconDataUrl = w.iconDataUrl || "";
      if (!iconDataUrl && w.exePath && fs.existsSync(w.exePath)) {
        if (exeIconCache.has(w.exePath)) {
          iconDataUrl = exeIconCache.get(w.exePath);
        } else {
          try {
            const nImg = await app.getFileIcon(w.exePath, { size: "normal" });
            if (nImg && !nImg.isEmpty()) {
              iconDataUrl = nImg.toDataURL();
              exeIconCache.set(w.exePath, iconDataUrl);
            }
          } catch {}
        }
      }
      out.push({
        hwnd: Number(w.hwnd) || 0,
        pid: Number(w.pid) || 0,
        title: title || exeName,
        exeName: exeName || title,
        exePath: w.exePath || "",
        iconDataUrl,
      });
    }
    return out;
  });

  ipcMain.handle("profile:exportSingle", async (_e, profileId) => {
    const prof = (currentConfig.profiles || []).find((p) => p && p.id === profileId);
    if (!prof) return { ok: false, error: msgLocale("Profil introuvable.", "Profile not found.") };
    const safeSlug =
      String(prof.name || prof.id || "profile")
        .toLowerCase()
        .replace(/[^a-z0-9_-]+/g, "-")
        .replace(/^-+|-+$/g, "") || "profile";
    const res = await dialog.showSaveDialog(studioWindow, {
      title: msgLocale(
        `Exporter le profil « ${prof.name} »`,
        `Export profile "${prof.name}"`
      ),
      defaultPath: path.join(app.getPath("documents"), `${safeSlug}.kaonaprofile.json`),
      filters: [
        {
          name: msgLocale("Profil Kaona Wheel", "Kaona Wheel Profile"),
          extensions: ["kaonaprofile.json", "json"],
        },
      ],
    });
    if (res.canceled || !res.filePath) return { ok: false };
    let outPath = res.filePath;
    if (!outPath.endsWith(".json")) {
      outPath += ".kaonaprofile.json";
    }
    const envelope = {
      schema: "kaona-wheel-profile-v1",
      version: DEFAULT_CONFIG.version,
      exportedAt: new Date().toISOString(),
      profile: prof,
    };
    fs.writeFileSync(outPath, JSON.stringify(envelope, null, 2), "utf8");
    return { ok: true, filePath: outPath };
  });

  ipcMain.handle("profile:importSingle", async () => {
    const res = await dialog.showOpenDialog(studioWindow, {
      title: msgLocale(
        "Importer un profil Kaona Wheel (.kaonaprofile.json)",
        "Import Kaona Wheel profile (.kaonaprofile.json)"
      ),
      properties: ["openFile"],
      filters: [
        {
          name: msgLocale("Profil Kaona Wheel", "Kaona Wheel Profile"),
          extensions: ["json"],
        },
      ],
    });
    if (res.canceled || !res.filePaths || !res.filePaths[0]) return { ok: false };
    try {
      const raw = readImportedJsonFile(res.filePaths[0]);
      const rawCandidate =
        raw && raw.profile && typeof raw.profile === "object"
          ? raw.profile
          : raw && typeof raw === "object" && Array.isArray(raw.ring1)
            ? raw
            : null;
      const cleanId =
        rawCandidate && typeof rawCandidate.id === "string" && rawCandidate.id && rawCandidate.id !== "global"
          ? rawCandidate.id.slice(0, 120)
          : `prof_${Date.now()}`;
      // Closed list of action types and fields: see config-guard.cjs
      const candidate = rawCandidate ? configGuard.sanitizeProfile({ ...rawCandidate, id: cleanId }) : null;
      if (!candidate || !Array.isArray(candidate.ring1)) {
        return {
          ok: false,
          error: msgLocale(
            "Ce fichier JSON n'est pas un profil Kaona Wheel valide.",
            "This JSON file is not a valid Kaona Wheel profile."
          ),
        };
      }
      const importedProf = {
        id: cleanId,
        name: String(
          candidate.name || msgLocale("Profil Importé", "Imported Profile")
        ).slice(0, 60),
        icon: String(candidate.icon || "Sparkles"),
        isDefault: false,
        enabled: candidate.enabled !== false,
        matchExes: Array.isArray(candidate.matchExes) ? candidate.matchExes.map(String) : [],
        matchTitles: Array.isArray(candidate.matchTitles) ? candidate.matchTitles.map(String) : [],
        matchChildExes: Array.isArray(candidate.matchChildExes) ? candidate.matchChildExes.map(String) : [],
        ring1: Array.isArray(candidate.ring1) ? candidate.ring1 : [],
        ring2: Array.isArray(candidate.ring2) ? candidate.ring2 : [],
        ...(Array.isArray(candidate.stashedRing1) ? { stashedRing1: candidate.stashedRing1 } : {}),
        ...(candidate.mouseButtons && typeof candidate.mouseButtons === "object"
          ? { mouseButtons: candidate.mouseButtons }
          : {}),
      };
      const untrusted = listUntrustedSensitive({ profiles: [importedProf] }, getLocallyTrustedFingerprints());
      if (untrusted.length > 0) {
        const choice = await confirmImportOfSensitive(
          untrusted,
          msgLocale(`Importer le profil « ${importedProf.name} » ?`, `Import profile "${importedProf.name}"?`)
        );
        if (choice === "cancel") return { ok: false };
        if (choice === "ask") quarantineSensitive(untrusted);
        else releaseSensitive(untrusted);
      }
      const existingIdx = (currentConfig.profiles || []).findIndex(
        (p) => p && p.id === importedProf.id && !p.isDefault
      );
      if (existingIdx >= 0) {
        currentConfig.profiles[existingIdx] = importedProf;
      } else {
        currentConfig.profiles.push(importedProf);
      }
      if (Array.isArray(currentConfig.deletedProfileIds)) {
        currentConfig.deletedProfileIds = currentConfig.deletedProfileIds.filter(
          (id) => id !== importedProf.id
        );
      }
      persistConfig();
      syncDaemonConfig();
      rebuildTrayMenu();
      broadcast("config:updated", currentConfig);
      return { ok: true, config: currentConfig, profile: importedProf };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  });

  ipcMain.handle("kaonaAccount:getState", () =>
    kaonaCloudSync
      ? kaonaCloudSync.getState()
      : { signedIn: false, user: null, autoSync: true, syncing: false, lastSyncAt: null }
  );
  ipcMain.handle("kaonaAccount:requestMagicLink", (_e, email) =>
    kaonaCloudSync ? kaonaCloudSync.requestMagicLink(email) : { ok: false, error: "Sync non initialisé" }
  );
  ipcMain.handle("kaonaAccount:verifyCode", (_e, payload) =>
    kaonaCloudSync
      ? kaonaCloudSync.verifyMagicCode(payload && payload.email, payload && payload.code)
      : { ok: false, error: "Sync non initialisé" }
  );
  ipcMain.handle("kaonaAccount:startDevicePairing", () =>
    kaonaCloudSync ? kaonaCloudSync.startDevicePairing() : { ok: false, error: "Sync non initialisé" }
  );
  ipcMain.handle("kaonaAccount:pollDevicePairing", () =>
    kaonaCloudSync ? kaonaCloudSync.pollDevicePairing() : { ok: false, error: "Sync non initialisé" }
  );
  ipcMain.handle("kaonaAccount:signOut", () =>
    kaonaCloudSync ? kaonaCloudSync.signOut() : { ok: true }
  );
  ipcMain.handle("kaonaAccount:grantConsent", () =>
    kaonaCloudSync ? kaonaCloudSync.grantConsent() : { ok: false, error: "Sync non initialisé" }
  );
  ipcMain.handle("kaonaAccount:syncNow", () =>
    kaonaCloudSync ? kaonaCloudSync.syncNow("manual") : { ok: false, error: "Sync non initialisé" }
  );
}

function toggleKeepAwakeState(explicit) {
  const next = typeof explicit === "boolean" ? explicit : !liveState.keepAwake;
  liveState.keepAwake = next;
  if (daemonReady) {
    sendToDaemon({ cmd: "toggle_keep_awake", enabled: next });
  } else if (process.platform === "darwin") {
    if (next && !liveState.caffeinateProc) {
      try {
        liveState.caffeinateProc = spawn("caffeinate", ["-di"], { stdio: "ignore" });
      } catch {}
    } else if (!next && liveState.caffeinateProc) {
      try {
        liveState.caffeinateProc.kill();
      } catch {}
      liveState.caffeinateProc = null;
    }
  }
  broadcast("system:keepAwake", liveState.keepAwake);
  return liveState.keepAwake;
}

function getLocalLanIp() {
  try {
    const nets = os.networkInterfaces();
    for (const name of Object.keys(nets)) {
      for (const net of nets[name] || []) {
        if (net.family === "IPv4" && !net.internal && !net.address.startsWith("169.254.")) {
          return net.address;
        }
      }
    }
  } catch {}
  return "127.0.0.1";
}

async function listLocalPortsAndNetwork() {
  const localIp = getLocalLanIp();
  const hostname = os.hostname();
  const ports = [];
  const seenPorts = new Set();

  if (process.platform === "win32") {
    try {
      const [{ stdout: taskOut }, { stdout: netOut }] = await Promise.all([
        execFileAsync("tasklist.exe", ["/FO", "CSV", "/NH"], {
          encoding: "utf8",
          windowsHide: true,
          timeout: 3000,
        }),
        execFileAsync("netstat.exe", ["-ano", "-p", "TCP"], {
          encoding: "utf8",
          windowsHide: true,
          timeout: 3000,
        }),
      ]);
      const pidMap = new Map();
      for (const line of taskOut.split(/\r?\n/)) {
        const m = line.match(/^"([^"]+)","(\d+)"/);
        if (m) {
          pidMap.set(Number(m[2]), m[1]);
        }
      }

      for (const line of netOut.split(/\r?\n/)) {
        if (!line.includes("LISTENING")) continue;
        const parts = line.trim().split(/\s+/);
        if (parts.length < 5) continue;
        const localAddr = parts[1];
        const pid = Number(parts[4]);
        const colonIdx = localAddr.lastIndexOf(":");
        if (colonIdx < 0) continue;
        const port = Number(localAddr.slice(colonIdx + 1));
        const addr = localAddr.slice(0, colonIdx);
        if (!port || port < 80 || seenPorts.has(port)) continue;
        const procName = pidMap.get(pid) || `PID ${pid}`;
        const isDevProc = /node|python|bun|deno|vite|next|ruby|php|go|rust|cargo|java|docker|caddy|nginx|kaona|electron/i.test(
          procName
        );
        if (port >= 49152 && !isDevProc) continue;
        if ([135, 139, 445, 5040].includes(port)) continue;
        seenPorts.add(port);
        ports.push({
          port,
          pid,
          processName: procName,
          address: addr === "0.0.0.0" || addr === "[::]" ? "0.0.0.0 (LAN)" : "127.0.0.1",
        });
      }
    } catch {}
  } else {
    const lsofBin = findExecutableOnPath("lsof") || (fs.existsSync("/usr/sbin/lsof") ? "/usr/sbin/lsof" : "");
    if (lsofBin) {
      try {
        const { stdout: lsofOut } = await execFileAsync(lsofBin, ["-iTCP", "-sTCP:LISTEN", "-P", "-n"], {
          encoding: "utf8",
          timeout: 3000,
        });
        for (const line of lsofOut.split(/\r?\n/).slice(1)) {
          const parts = line.trim().split(/\s+/);
          if (parts.length < 9) continue;
          const procName = parts[0];
          const pid = Number(parts[1]);
          const addrField = parts[8];
          const colonIdx = addrField.lastIndexOf(":");
          if (colonIdx < 0) continue;
          const port = Number(addrField.slice(colonIdx + 1));
          if (!port || seenPorts.has(port)) continue;
          seenPorts.add(port);
          ports.push({
            port,
            pid,
            processName: procName,
            address: addrField.slice(0, colonIdx),
          });
        }
      } catch {}
    } else if (process.platform === "linux") {
      const ssBin = findExecutableOnPath("ss");
      if (ssBin) {
        try {
          const { stdout: ssOut } = await execFileAsync(ssBin, ["-tlnp"], { encoding: "utf8", timeout: 3000 });
          for (const line of ssOut.split(/\r?\n/).slice(1)) {
            const parts = line.trim().split(/\s+/);
            if (parts.length < 5) continue;
            const localAddr = parts[3] || "";
            const colonIdx = localAddr.lastIndexOf(":");
            if (colonIdx < 0) continue;
            const port = Number(localAddr.slice(colonIdx + 1));
            if (!port || seenPorts.has(port)) continue;
            seenPorts.add(port);
            const procM = line.match(/users:\(\("([^"]+)",pid=(\d+)/);
            ports.push({
              port,
              pid: procM ? Number(procM[2]) : 0,
              processName: procM ? procM[1] : "linux-listen",
              address: localAddr.slice(0, colonIdx),
            });
          }
        } catch {}
      }
    }
  }

  ports.sort((a, b) => a.port - b.port);
  return {
    localIp,
    hostname,
    keepAwake: !!liveState.keepAwake,
    ports,
  };
}

// ─── Optional External SSH Remote Notes Integration (100% Opt-In via private-integrations.json) ──
async function getRoadmapSummary(target) {
  const priv = loadPrivateIntegrations();
  const rn = priv && priv.remoteNotes;
  const board = resolveRemoteBoard(priv, target);
  if (!rn || !rn.sshHost || !board || !board.readCmd) {
    return {
      configured: false,
      target: "board1",
      boards: [],
      title: msgLocale("Notes distantes", "Remote Notes"),
      url: "",
      folders: [msgLocale("Général", "General"), msgLocale("Idées", "Ideas")],
      notes: [],
      online: false,
    };
  }

  const boardsMeta = Object.entries(rn.boards || {}).map(([key, b]) => ({
    id: (b && b.id) || key,
    title: (b && b.title) || key,
    shortLabel: (b && (b.shortLabel || b.title)) || key,
    url: (b && b.url) || "",
  }));
  const defaultFolders = Array.isArray(board.defaultFolders)
    ? board.defaultFolders
    : [board.defaultFolder || "General"];

  try {
    const { stdout: raw } = await execFileAsync(
      "ssh",
      ["-o", "ConnectTimeout=4", String(rn.sshHost), String(board.readCmd)],
      {
        encoding: "utf8",
        windowsHide: true,
        timeout: 6500,
      }
    );
    const parsed = JSON.parse(raw);
    const notesSection = (parsed.sections || []).find((s) => s.id === "notes") || {
      folders: [],
      items: [],
    };
    const folderSet = new Set([...(notesSection.folders || []), ...defaultFolders]);
    const notes = (notesSection.items || []).map((item) => ({
      id: item.id || String(Math.random()),
      text: item.text || "",
      folder: item.folder || board.defaultFolder || defaultFolders[0] || "General",
      priority: item.priority || undefined,
    }));
    return {
      configured: true,
      target: board.id,
      boards: boardsMeta,
      dashboardUrl: rn.dashboardUrl || "",
      hostLabel: rn.hostLabel || rn.sshHost,
      title: board.title || board.id,
      url: board.url || "",
      folders: Array.from(folderSet),
      notes,
      online: true,
    };
  } catch (err) {
    return {
      configured: true,
      target: board.id,
      boards: boardsMeta,
      dashboardUrl: rn.dashboardUrl || "",
      hostLabel: rn.hostLabel || rn.sshHost,
      title: board.title || board.id,
      url: board.url || "",
      folders: defaultFolders,
      notes: [],
      online: false,
      error: String(err && err.message ? err.message : err),
    };
  }
}

function spawnAsyncWithInput(bin, args, inputText, timeoutMs = 7500) {
  return new Promise((resolve, reject) => {
    const proc = spawn(bin, args, { windowsHide: true, stdio: ["pipe", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      try {
        proc.kill();
      } catch {}
      reject(new Error("SSH timeout"));
    }, timeoutMs);
    proc.stdout.on("data", (c) => (out += c.toString("utf8")));
    proc.stderr.on("data", (c) => (err += c.toString("utf8")));
    proc.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    proc.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(err || `Exit code ${code}`));
    });
    proc.stdin.end(inputText, "utf8");
  });
}

async function addRoadmapNote({ target, folder, text, priority }) {
  const cleanText = String(text || "").trim();
  if (!cleanText) {
    return { ok: false, error: msgLocale("Le texte de la note est vide.", "Note text cannot be empty.") };
  }
  const priv = loadPrivateIntegrations();
  const rn = priv && priv.remoteNotes;
  const board = resolveRemoteBoard(priv, target);
  if (!rn || !rn.sshHost || !board || !board.writeCmdTemplate) {
    return {
      ok: false,
      error: msgLocale(
        "L'intégration de notes distantes n'est pas configurée.",
        "Remote notes integration is not configured."
      ),
    };
  }
  // The folder ends up inside a command run over SSH: letters (any script),
  // digits, spaces, hyphens and underscores only.
  const cleanFolder = String(folder || board.defaultFolder || "General")
    .replace(/[^\p{L}\p{N} _-]/gu, "")
    .trim()
    .slice(0, 60) || "General";
  const cleanPrio = String(priority || "").replace(/[^a-z]/gi, "");

  try {
    let remoteCmd = String(board.writeCmdTemplate).replace(/\{folder\}/g, cleanFolder);
    if (cleanPrio) {
      remoteCmd += ` --priority ${cleanPrio}`;
    }

    await spawnAsyncWithInput(
      "ssh",
      ["-o", "ConnectTimeout=4", String(rn.sshHost), remoteCmd],
      cleanText,
      7500
    );

    return {
      ok: true,
      summary: await getRoadmapSummary(board.id),
    };
  } catch (err) {
    return {
      ok: false,
      error: String(err && err.message ? err.message : err),
    };
  }
}

// ─── LocalSend & Drop Shelf Integration ──────────────────────────────────────
function findLocalSendExe() {
  const priv = loadPrivateIntegrations();
  const extraPaths = Array.isArray(priv && priv.extraLocalSendPaths) ? priv.extraLocalSendPaths : [];
  const candidates =
    process.platform === "win32"
      ? [
          ...extraPaths,
          "C:\\Program Files\\LocalSend\\localsend_app.exe",
          path.join(process.env.LOCALAPPDATA || "", "Programs", "LocalSend", "localsend_app.exe"),
        ]
      : process.platform === "darwin"
        ? [
            ...extraPaths,
            "/Applications/LocalSend.app",
            path.join(os.homedir(), "Applications", "LocalSend.app"),
            "/Applications/LocalSend.app/Contents/MacOS/LocalSend",
            path.join(os.homedir(), "Applications", "LocalSend.app", "Contents", "MacOS", "LocalSend"),
          ]
        : [
            ...extraPaths,
            "/usr/bin/localsend",
            "/usr/bin/localsend_app",
            "/snap/bin/localsend",
            "/opt/localsend/localsend_app",
            path.join(os.homedir(), ".local", "bin", "localsend"),
          ];
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return "";
}

function getLocalSendState() {
  const exePath = findLocalSendExe();
  const priv = loadPrivateIntegrations();
  const scpPeer = priv && priv.scpPeer && priv.scpPeer.scpTarget ? priv.scpPeer : null;
  const devices = [];
  const seenIps = new Set();

  // Read LocalSend settings.json if present
  try {
    const settingsPath = path.join(app.getPath("appData"), "LocalSend", "settings.json");
    if (fs.existsSync(settingsPath)) {
      const raw = JSON.parse(fs.readFileSync(settingsPath, "utf8"));
      const favsRaw = raw["flutter.ls_favorites"];
      if (typeof favsRaw === "string") {
        const favs = JSON.parse(favsRaw);
        if (Array.isArray(favs)) {
          for (const f of favs) {
            if (f && f.ip) {
              seenIps.add(f.ip);
              devices.push({
                id: f.deviceFingerprint || f.ip,
                alias: f.alias || "LocalSend Device",
                ip: f.ip,
                port: f.port || 53317,
                deviceModel: f.deviceModel || "LocalSend",
                canDirectScp: Boolean(scpPeer && scpPeer.ip && f.ip === scpPeer.ip),
              });
            }
          }
        }
      }
      const histRaw = raw["flutter.ls_receive_history"];
      if (typeof histRaw === "string") {
        const hist = JSON.parse(histRaw);
        if (Array.isArray(hist)) {
          const seenAliases = new Set(devices.map((d) => d.alias));
          for (const h of hist) {
            if (h && h.senderAlias && !seenAliases.has(h.senderAlias)) {
              seenAliases.add(h.senderAlias);
              devices.push({
                id: h.senderAlias,
                alias: h.senderAlias,
                ip: "LAN Auto",
                port: 53317,
                deviceModel: "Mobile / LAN",
                canDirectScp: false,
              });
            }
          }
        }
      }
    }
  } catch {}

  if (scpPeer && (!scpPeer.ip || !seenIps.has(scpPeer.ip))) {
    devices.unshift({
      id: scpPeer.id || "scp-peer",
      alias: scpPeer.alias || scpPeer.shortLabel || "SSH Peer",
      ip: scpPeer.ip || "SSH",
      port: scpPeer.port || 22,
      deviceModel: scpPeer.deviceModel || "SSH / SCP",
      canDirectScp: true,
    });
  }

  if (!Array.isArray(liveState.shelfFiles)) {
    liveState.shelfFiles = [];
  }

  return {
    installed: !!exePath,
    exePath,
    scpConfigured: !!scpPeer,
    scpPeerLabel: scpPeer ? scpPeer.alias || scpPeer.shortLabel || "SSH Peer" : "",
    devices,
    recentFiles: (liveState.recentCaptures || []).slice(0, 8),
    shelfFiles: liveState.shelfFiles,
  };
}

async function captureSelectedExplorerFilePath() {
  // On macOS, query Finder's current selection directly before touching the clipboard
  if (process.platform === "darwin") {
    try {
      const { stdout: finderOut } = await execFileAsync(
        "/usr/bin/osascript",
        [
          "-e",
          'tell application "Finder" to if (count of (selection as alias list)) > 0 then return POSIX path of (item 1 of (selection as alias list))',
        ],
        { encoding: "utf8", timeout: 1600 }
      );
      const fp = String(finderOut || "").trim();
      if (fp && fs.existsSync(fp)) return fp;
    } catch {}
  }

  return withPreservedClipboard(async (fallbackText) => {
    sendToDaemon({
      cmd: "copy_from_target",
      hwnd: (liveState.lastForeground && liveState.lastForeground.hwnd) || 0,
    });
    await sleepMs(175);

    if (process.platform === "win32") {
      try {
        const { stdout: psOut } = await execFileAsync(
          "powershell.exe",
          [
            "-NoProfile",
            "-Command",
            "[Console]::OutputEncoding = [System.Text.Encoding]::UTF8; Get-Clipboard -Format FileDropList | Select-Object -ExpandProperty FullName",
          ],
          { encoding: "utf8", windowsHide: true, timeout: 2500 }
        );
        const lines = psOut
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter((l) => l && fs.existsSync(l));
        if (lines.length > 0) return lines[0];
      } catch {}
    } else if (process.platform === "darwin") {
      try {
        const { stdout: osaOut } = await execFileAsync(
          "/usr/bin/osascript",
          ["-e", "POSIX path of (the clipboard as alias)"],
          { encoding: "utf8", timeout: 1800 }
        );
        const p = osaOut.trim();
        if (p && fs.existsSync(p)) return p;
      } catch {}
    } else if (process.platform === "linux") {
      for (const mime of ["text/uri-list", "x-special/gnome-copied-files"]) {
        try {
          const buf = (await clip.readBuffer(mime));
          if (buf && buf.length > 0) {
            const rawUris = buf.toString("utf8");
            for (const line of rawUris.split(/\r?\n/)) {
              const s = line.trim();
              if (!s || s === "copy" || s === "cut" || s.startsWith("#")) continue;
              if (s.startsWith("file://")) {
                const decoded = decodeURIComponent(new URL(s).pathname);
                if (decoded && fs.existsSync(decoded)) return decoded;
              } else if (path.isAbsolute(s) && fs.existsSync(s)) {
                return s;
              }
            }
          }
        } catch {}
      }
    }

    const rawClip = ((await clip.readText()) || fallbackText || "").trim();
    for (const line of rawClip.split(/\r?\n/)) {
      let candidate = line.trim().replace(/^"|"$/g, "");
      if (candidate.startsWith("file://")) {
        try {
          candidate = decodeURIComponent(new URL(candidate).pathname);
          if (process.platform === "win32" && /^\/[a-zA-Z]:/.test(candidate)) {
            candidate = candidate.slice(1);
          }
        } catch {}
      }
      if (candidate && fs.existsSync(candidate)) {
        return candidate;
      }
    }

    if (Array.isArray(liveState.recentCaptures) && liveState.recentCaptures.length > 0) {
      const latest = liveState.recentCaptures[0].path;
      if (latest && fs.existsSync(latest)) return latest;
    }
    return "";
  });
}

async function handleQuickSendSelectedFile(mode) {
  const filePath = await captureSelectedExplorerFilePath();
  return sendFileViaLocalSendOrMac({ filePath, mode });
}

async function sendFileViaLocalSendOrMac({ filePath, mode }) {
  let targetFile = String(filePath || "").trim();

  if (mode === "pick_file") {
    const res = await dialog.showOpenDialog({
      title: msgLocale("Choisir un fichier à envoyer", "Choose a file to send"),
      properties: ["openFile"],
    });
    if (res.canceled || !res.filePaths || res.filePaths.length === 0) {
      return { ok: false, canceled: true };
    }
    targetFile = res.filePaths[0];
  } else if (mode === "capture_explorer" || !targetFile) {
    targetFile = await captureSelectedExplorerFilePath();
  }

  if (targetFile && fs.existsSync(targetFile)) {
    if (!Array.isArray(liveState.shelfFiles)) liveState.shelfFiles = [];
    if (!liveState.shelfFiles.includes(targetFile)) {
      liveState.shelfFiles.unshift(targetFile);
      liveState.shelfFiles = liveState.shelfFiles.slice(0, 12);
    }
  }

  const isScpMode = mode === "scp_peer" || (typeof mode === "string" && mode.startsWith("scp_"));
  if (isScpMode && targetFile && fs.existsSync(targetFile)) {
    const priv = loadPrivateIntegrations();
    const scpPeer = priv && priv.scpPeer && priv.scpPeer.scpTarget ? priv.scpPeer : null;
    if (scpPeer) {
      try {
        await execFileAsync(
          "scp",
          ["-o", "ConnectTimeout=4", targetFile, String(scpPeer.scpTarget)],
          {
            windowsHide: true,
            timeout: 15000,
          }
        );
        const peerName = scpPeer.alias || scpPeer.shortLabel || "SSH Peer";
        return {
          ok: true,
          filePath: targetFile,
          message: msgLocale(
            `Envoyé sur ${peerName} (${path.basename(targetFile)})`,
            `Sent to ${peerName} (${path.basename(targetFile)})`
          ),
          state: getLocalSendState(),
        };
      } catch {}
    }
  }

  const exePath = findLocalSendExe();
  if (exePath) {
    try {
      const args = targetFile && fs.existsSync(targetFile) ? [targetFile] : [];
      spawnCrossPlatformApp(exePath, args);
      return {
        ok: true,
        filePath: targetFile,
        message: targetFile
          ? msgLocale(
              `Ouvert dans LocalSend avec ${path.basename(targetFile)}`,
              `Opened in LocalSend with ${path.basename(targetFile)}`
            )
          : msgLocale("LocalSend ouvert", "LocalSend opened"),
        state: getLocalSendState(),
      };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  return {
    ok: false,
    error: msgLocale("LocalSend introuvable sur cet appareil.", "LocalSend is not installed on this device."),
  };
}

async function handleShelfAction({ op, filePath }) {
  if (!Array.isArray(liveState.shelfFiles)) liveState.shelfFiles = [];
  if (op === "add_selected") {
    const captured = await captureSelectedExplorerFilePath();
    if (captured && fs.existsSync(captured)) {
      addPathsToDropShelf([captured], { autoOpenWindow: true });
    }
  } else if (op === "pick_add") {
    const res = await dialog.showOpenDialog({
      title: msgLocale("Ajouter au Drop Shelf", "Add to Drop Shelf"),
      properties: ["openFile", "multiSelections"],
    });
    if (!res.canceled && Array.isArray(res.filePaths) && res.filePaths.length > 0) {
      addPathsToDropShelf(res.filePaths, { autoOpenWindow: true });
    }
  } else if (op === "remove" && filePath) {
    liveState.shelfFiles = liveState.shelfFiles.filter((f) => f !== filePath);
    openOrUpdateShelfWindow({
      autoShow: Boolean(shelfWindow && !shelfWindow.isDestroyed() && shelfWindow.isVisible()),
    });
  } else if (op === "clear") {
    liveState.shelfFiles = [];
    openOrUpdateShelfWindow({
      autoShow: Boolean(shelfWindow && !shelfWindow.isDestroyed() && shelfWindow.isVisible()),
    });
  } else if (op === "copy_path" && filePath) {
    suppressClipboardWatchUntil = Date.now() + 300;
    await clip.writeText(filePath);
  }
  liveState.shelfFiles = liveState.shelfFiles.slice(0, 16);
  return getLocalSendState();
}

function startHotReloadWatcher() {
  if (isDev || app.isPackaged) return;
  const distIndex = path.join(ROOT_DIR, "dist", "index.html");
  let reloadDebounce = null;
  try {
    if (fs.existsSync(path.dirname(distIndex))) {
      fs.watch(path.dirname(distIndex), (_eventType, filename) => {
        if (!filename || !/\.(html|js|css)$/i.test(filename)) return;
        if (reloadDebounce) clearTimeout(reloadDebounce);
        reloadDebounce = setTimeout(() => {
          try {
            currentConfig = loadConfig();
            if (studioWindow && !studioWindow.isDestroyed()) {
              studioWindow.webContents.reloadIgnoringCache();
            }
            if (overlayWindow && !overlayWindow.isDestroyed()) {
              overlayWindow.webContents.reloadIgnoringCache();
            }
            if (shelfWindow && !shelfWindow.isDestroyed()) {
              shelfWindow.webContents.reloadIgnoringCache();
            }
          } catch {}
        }, 700);
      });
    }
  } catch {}
}

// ─── App Lifecycle ───────────────────────────────────────────────────────────
app.whenReady().then(() => {
  loadPrivateIntegrations();
  currentConfig = loadConfig();

  kaonaCloudSync = createKaonaCloudSync({
    app,
    getConfig: () => currentConfig,
    applyMergedConfig: (mergedFromCloud) => {
      suppressCloudMark = true;
      try {
        // Anything able to run a program that this device has never run is
        // held until the user approves it here. The decision is computed
        // locally: nothing the cloud sends can mark an action as approved.
        quarantineSensitive(listUntrustedSensitive(mergedFromCloud, getLocallyTrustedFingerprints()));
        currentConfig = deepMergeConfig(mergedFromCloud, { isRuntimeSave: true });
        persistConfig();
        syncDaemonConfig();
        rebuildTrayMenu();
        broadcast("config:updated", currentConfig);
      } finally {
        suppressCloudMark = false;
      }
    },
    onStateChanged: (accountState) => {
      broadcast("kaonaAccount:updated", accountState);
    },
    safeStorage,
    querySqlite: async (dbPath, sql) => {
      const resp = await requestFromDaemon({ cmd: "read_sqlite_query", dbPath, sql }, 2000);
      return resp && Array.isArray(resp.rows) ? resp.rows : [];
    },
  });

  registerIpcHandlers();
  createOverlayWindow();
  const startHidden =
    Boolean(currentConfig.settings.startMinimized) ||
    process.argv.includes("--minimized") ||
    process.argv.includes("--hidden");
  if (!startHidden) {
    createStudioWindow("wheel");
  }
  createSystemTray();
  startNativeDaemon();
  startClipboardWatcher();
  startHotReloadWatcher();

  // Initialize Kaona ID SSO & Cloud Sync once native daemon is spinning up
  setTimeout(() => {
    if (!isQuitting && kaonaCloudSync) {
      kaonaCloudSync.init().catch(() => {});
    }
  }, 900);

  // Only poll SMTC media when the radial wheel or Studio is actively visible (0% idle CPU!)
  mediaPollTimer = setInterval(() => {
    const studioVisible = studioWindow && !studioWindow.isDestroyed() && studioWindow.isVisible();
    if (liveState.overlayOpen || studioVisible) {
      sendToDaemon({ cmd: "get_media" });
    }
  }, 4500);

  // Self-healing watchdog + OS Sleep/Resume recovery for native hook daemon (Windows, macOS & Ubuntu)
  let lastDaemonPingAt = Date.now();
  let consecutivePingFailures = 0;

  const recoverDaemonAfterWake = () => {
    if (isQuitting) return;
    setOverlayClosedState();
    setTimeout(async () => {
      if (isQuitting) return;
      if (!hookProc || hookProc.killed || hookProc.exitCode !== null) {
        startNativeDaemon();
        return;
      }
      sendToDaemon({ cmd: "rehook" });
      syncDaemonConfig();
      const pong = await requestFromDaemon({ cmd: "ping" }, 1600);
      if (!pong && !isQuitting && hookProc && !hookProc.killed) {
        console.warn("[Kaona Wheel] Daemon unresponsive after OS wake, restarting...");
        try {
          hookProc.kill();
        } catch {}
      } else {
        consecutivePingFailures = 0;
        lastDaemonPingAt = Date.now();
      }
    }, 450);
  };

  try {
    if (screen && typeof screen.on === "function") {
      const onDisplayTopologyChanged = () => {
        if (!overlayWindow || overlayWindow.isDestroyed() || liveState.overlayOpen) return;
        try {
          const curDip = screen.getCursorScreenPoint();
          const disp = screen.getDisplayNearestPoint(curDip);
          ensureOverlayWindowOnDisplay(disp);
        } catch {}
      };
      screen.on("display-metrics-changed", onDisplayTopologyChanged);
      screen.on("display-added", onDisplayTopologyChanged);
      screen.on("display-removed", onDisplayTopologyChanged);
    }
    if (powerMonitor && typeof powerMonitor.on === "function") {
      powerMonitor.on("suspend", () => {
        setOverlayClosedState();
      });
      powerMonitor.on("lock-screen", () => {
        setOverlayClosedState();
      });
      powerMonitor.on("resume", recoverDaemonAfterWake);
      powerMonitor.on("unlock-screen", recoverDaemonAfterWake);
    }
  } catch {}

  if (resolveNativeDaemonCommand()) {
    daemonWatchdogTimer = setInterval(() => {
      if (isQuitting) return;
      if (!hookProc || hookProc.killed || hookProc.exitCode !== null) {
        consecutivePingFailures = 0;
        startNativeDaemon();
        return;
      }
      const now = Date.now();
      if (daemonReady && now - lastDaemonPingAt >= 45000) {
        lastDaemonPingAt = now;
        requestFromDaemon({ cmd: "ping" }, 2000).then((pong) => {
          if (isQuitting) return;
          if (pong) {
            consecutivePingFailures = 0;
          } else {
            consecutivePingFailures += 1;
            if (consecutivePingFailures >= 2 && hookProc && !hookProc.killed) {
              consecutivePingFailures = 0;
              console.warn("[Kaona Wheel] Daemon missed 2 heartbeats, restarting...");
              try {
                hookProc.kill();
              } catch {}
            } else {
              sendToDaemon({ cmd: "rehook" });
            }
          }
        });
      }
    }, 3000);
  }
});

// Encrypted writes are asynchronous: quitting waits (at most 3 s) for the
// session and clipboard history still being written.
let pendingWritesFlushed = false;

app.on("before-quit", (event) => {
  if (!pendingWritesFlushed && localSecrets.hasPendingWrites()) {
    event.preventDefault();
    pendingWritesFlushed = true;
    isQuitting = true;
    Promise.race([localSecrets.flushPendingWrites(), new Promise((r) => setTimeout(r, 3000))]).finally(() => app.quit());
    return;
  }
  pendingWritesFlushed = true;
  isQuitting = true;
  closeShelfWindow();
  if (clipboardTimer) clearInterval(clipboardTimer);
  if (mediaPollTimer) clearInterval(mediaPollTimer);
  if (pomodoroTimer) clearInterval(pomodoroTimer);
  if (daemonWatchdogTimer) clearInterval(daemonWatchdogTimer);
  if (lanShareServer) {
    try {
      lanShareServer.close();
    } catch {}
    lanShareServer = null;
  }
  try {
    globalShortcut.unregisterAll();
  } catch {}
  if (hookProc && !hookProc.killed) {
    try {
      hookProc.kill();
    } catch {}
  }
});

app.on("window-all-closed", () => {
  // Keep alive in System Tray unless explicitly quitting
  if (isQuitting && process.platform !== "darwin") {
    app.quit();
  }
});

app.on("activate", () => {
  openOrFocusStudio();
});
