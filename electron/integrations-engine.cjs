const fs = require("fs");
const path = require("path");
const os = require("os");
const { spawn } = require("child_process");
const electronMod = require("electron");
const { createClipboardApi } = require("./clipboard-async.cjs");
const { clipboard, nativeImage, shell } =
  typeof electronMod === "object" && electronMod ? electronMod : {};

// Created on first use: this module is also loaded outside Electron by the tests.
let cachedClipboardApi = null;
function clipboardApi() {
  if (!cachedClipboardApi) {
    cachedClipboardApi = createClipboardApi({ clipboard, nativeImage, ClipboardItem: electronMod.ClipboardItem });
  }
  return cachedClipboardApi;
}

// Kaona Capture's local bridge, with the token Capture requires since 1.7.5
// (see capture-bridge.cjs). KAONA_CAPTURE_PORT still overrides the port.
const { createCaptureBridgeClient } = require("./capture-bridge.cjs");
const captureBridge = createCaptureBridgeClient({ portOverride: Number(process.env.KAONA_CAPTURE_PORT) || 0 });
const fileOpenGuard = require("./file-open-guard.cjs");

// Administrator mode: main.cjs injects its guard; it resolves true (and tells
// the user) when this process is elevated, so nothing it would start runs as
// Administrator. Fails closed if the guard itself fails.
let launchGuard = async () => false;
function setLaunchGuard(fn) {
  launchGuard = typeof fn === "function" ? fn : async () => false;
}
async function launchRefusedWhenElevated() {
  try {
    return !!(await launchGuard());
  } catch {
    return true;
  }
}

/** Folders recent-file slices may point into (see file-open-guard.cjs). */
function getRecentFileRoots() {
  const knownDirs = {};
  const app = typeof electronMod === "object" && electronMod ? electronMod.app : null;
  for (const key of ["pictures", "videos", "desktop", "downloads"]) {
    try {
      if (app && typeof app.getPath === "function") knownDirs[key] = app.getPath(key);
    } catch {}
  }
  return fileOpenGuard.recentFileRoots({ knownDirs });
}

let cachedRecentCaptures = [];
let lastRecentRefreshAt = 0;
let recentRefreshInFlight = false;

let cachedRecentDownloads = [];
let lastDownloadsRefreshAt = 0;
let downloadsRefreshInFlight = false;

function spawnPlatformBinary(binPath, args = [], newInstance = false) {
  const cleanBin = String(binPath || "").trim();
  if (!cleanBin) return false;
  const cleanArgs = Array.isArray(args) ? args.filter((a) => a !== undefined && a !== null && String(a) !== "") : [];
  if (process.platform === "darwin" && cleanBin.toLowerCase().endsWith(".app")) {
    const openArgs = newInstance ? ["-n", "-a", cleanBin] : ["-a", cleanBin];
    if (cleanArgs.length > 0) openArgs.push("--args", ...cleanArgs);
    spawn("/usr/bin/open", openArgs, { detached: true, stdio: "ignore" }).unref();
    return true;
  }
  spawn(cleanBin, cleanArgs, { detached: true, stdio: "ignore", windowsHide: false }).unref();
  return true;
}

let extraCaptureBinaryPaths = [];

function setExtraCapturePaths(paths) {
  extraCaptureBinaryPaths = Array.isArray(paths)
    ? paths.filter((p) => typeof p === "string" && p.trim())
    : [];
}

function findKaonaCaptureBinary() {
  for (const custom of extraCaptureBinaryPaths) {
    if (fs.existsSync(custom)) return custom;
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  if (process.platform === "win32") {
    const candidates = [
      path.join(localAppData, "Programs", "Kaona Capture", "Kaona Capture.exe"),
      path.join(localAppData, "Kaona Capture", "Kaona Capture.exe"),
    ];
    return candidates.find((p) => fs.existsSync(p)) || null;
  }
  if (process.platform === "darwin") {
    for (const p of [
      "/Applications/Kaona Capture.app/Contents/MacOS/Kaona Capture",
      path.join(os.homedir(), "Applications", "Kaona Capture.app", "Contents", "MacOS", "Kaona Capture"),
      "/Applications/Kaona Capture.app",
      path.join(os.homedir(), "Applications", "Kaona Capture.app"),
    ]) {
      if (fs.existsSync(p)) return p;
    }
  }
  if (process.platform === "linux") {
    for (const p of [
      "/usr/bin/kaona-capture",
      "/opt/kaona-capture/kaona-capture",
      path.join(os.homedir(), ".local", "bin", "kaona-capture"),
    ]) {
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function findAntigravityBinary(lastForeground) {
  if (
    lastForeground &&
    lastForeground.exePath &&
    /antigravity/i.test(lastForeground.exePath) &&
    fs.existsSync(lastForeground.exePath)
  ) {
    return lastForeground.exePath;
  }
  const localAppData = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  if (process.platform === "win32") {
    const p = path.join(localAppData, "Programs", "Antigravity", "Antigravity.exe");
    if (fs.existsSync(p)) return p;
  } else if (process.platform === "darwin") {
    for (const p of [
      "/Applications/Antigravity.app/Contents/MacOS/Antigravity",
      path.join(os.homedir(), "Applications", "Antigravity.app", "Contents", "MacOS", "Antigravity"),
      "/Applications/Antigravity.app",
      path.join(os.homedir(), "Applications", "Antigravity.app"),
    ]) {
      if (fs.existsSync(p)) return p;
    }
  } else if (process.platform === "linux") {
    for (const p of [
      "/usr/bin/antigravity",
      "/opt/antigravity/antigravity",
      path.join(os.homedir(), ".local", "bin", "antigravity"),
    ]) {
      if (fs.existsSync(p)) return p;
    }
  }
  return null;
}

function httpJsonRequest(method, urlPath, bodyObj = null, timeoutMs = 450) {
  return captureBridge.request(method, urlPath, bodyObj, timeoutMs);
}

async function triggerKaonaCapture(mode, helpers) {
  const { lastForeground, sendToDaemon } = helpers;

  if (mode === "capture_to_agent") {
    const targetHwnd = (lastForeground && lastForeground.hwnd) || 0;
    const beforeImg = await clipboardApi().readImage();
    const beforeSize = beforeImg ? beforeImg.toDataURL().slice(-64) : "";

    await triggerKaonaCapture("photo", helpers);

    // Watch clipboard for up to 18s; as soon as user finishes region capture, auto-paste into target AI chat!
    let checks = 0;
    let busy = false;
    const timer = setInterval(async () => {
      if (busy) return;
      checks++;
      if (checks > 60) {
        clearInterval(timer);
        return;
      }
      busy = true;
      try {
        const curImg = await clipboardApi().readImage();
        if (curImg) {
          const sig = curImg.toDataURL().slice(-64);
          if (sig && sig !== beforeSize) {
            clearInterval(timer);
            sendToDaemon({ cmd: "paste_to_target", hwnd: targetHwnd });
          }
        }
      } catch {}
      busy = false;
    }, 300);
    return { ok: true, mode: "capture_to_agent" };
  }

  // 1. Try instant local HTTP Loopback Bridge (`http://127.0.0.1:18769/api/capture`)
  const apiRes = await httpJsonRequest("POST", "/api/capture", { mode }, 420);
  if (apiRes && apiRes.ok) {
    return { ok: true, via: "http_bridge", mode };
  }

  // Bridge unavailable: what follows starts Kaona Capture (its program or its
  // protocol handler), which an elevated Wheel would start as Administrator.
  if (await launchRefusedWhenElevated()) {
    return { ok: false, blocked: true, reason: "elevated", mode };
  }

  // 2. Fallback: Spawn Kaona Capture binary with matching CLI flag
  const flagMap = {
    photo: "--capture",
    fullscreen: "--fullscreen",
    video: "--record",
    email: "--email",
    ocr: "--ocr",
    "pin-last": "--pin-last",
    pause: "--toggle-pause",
    stop: "--stop-recording",
    studio: "--studio",
  };
  const flag = flagMap[mode] || "--capture";
  const bin = findKaonaCaptureBinary();
  if (bin) {
    const args = mode === "studio" ? [flag] : ["--silent", flag];
    spawnPlatformBinary(bin, args, false);
    return { ok: true, via: "cli_spawn", mode };
  }

  // 3. Protocol URL fallback
  try {
    await shell.openExternal(`kaona-capture://${mode}`);
    return { ok: true, via: "protocol", mode };
  } catch {
    return { ok: false, error: "Kaona Capture non détecté" };
  }
}

function refreshRecentCapturesAsync() {
  const now = Date.now();
  if (recentRefreshInFlight || now - lastRecentRefreshAt < 3500) return;
  recentRefreshInFlight = true;

  (async () => {
    try {
      const results = [];
      const seenPaths = new Set();

      // 1. Query live Kaona Capture library first. Its paths are only kept for
      // a media file inside Capture's folders (file-open-guard.cjs).
      const captureRoots = getRecentFileRoots().captures;
      const lib = await httpJsonRequest("GET", "/api/library?limit=6", null, 280);
      if (lib && Array.isArray(lib.items)) {
        for (const it of lib.items.slice(0, 12)) {
          if (!it || typeof it !== "object") continue;
          const fp = fileOpenGuard.vetCaptureLibraryPath(it.filePath || it.path, captureRoots);
          if (fp && !seenPaths.has(fp)) {
            seenPaths.add(fp);
            results.push({
              path: fp,
              name: path.basename(fp),
              kind: it.type === "video" ? "video" : "image",
              mtimeMs: Date.now(),
            });
          }
        }
      }

      // 2. Scan Kaona Capture folders & Desktop/Screenshots for recent media
      const home = os.homedir();
      const dirs = [
        path.join(home, "Pictures", "Kaona Capture"),
        path.join(home, "Videos", "Kaona Capture"),
        path.join(home, "Pictures", "Screenshots"),
        path.join(home, "Desktop"),
      ];

      const diskFiles = [];
      for (const dir of dirs) {
        if (!fs.existsSync(dir)) continue;
        try {
          const names = fs.readdirSync(dir);
          for (const n of names) {
            if (!/\.(png|jpe?g|webp|gif|mp4|mov|pdf)$/i.test(n)) continue;
            const full = path.join(dir, n);
            if (seenPaths.has(full)) continue;
            const st = fs.statSync(full);
            if (st.isFile()) {
              diskFiles.push({
                path: full,
                name: n,
                kind: /\.(mp4|mov)$/i.test(n) ? "video" : /\.pdf$/i.test(n) ? "pdf" : "image",
                mtimeMs: st.mtimeMs,
              });
            }
          }
        } catch {}
      }

      diskFiles.sort((a, b) => b.mtimeMs - a.mtimeMs);
      for (const df of diskFiles) {
        if (results.length >= 6) break;
        results.push(df);
      }

      cachedRecentCaptures = results.slice(0, 6);
      lastRecentRefreshAt = Date.now();
    } catch {} finally {
      recentRefreshInFlight = false;
    }
  })();
}

function classifyDownloadIcon(fileName) {
  const ext = path.extname(fileName || "").toLowerCase();
  if ([".png", ".jpg", ".jpeg", ".webp", ".gif", ".svg", ".heic", ".avif"].includes(ext)) return "Image";
  if ([".mp4", ".mov", ".mkv", ".webm", ".avi"].includes(ext)) return "Film";
  if ([".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac"].includes(ext)) return "Music";
  if ([".zip", ".7z", ".rar", ".tar", ".gz", ".dmg", ".deb", ".exe", ".msi"].includes(ext)) return "Archive";
  if ([".pdf", ".doc", ".docx", ".md", ".txt", ".csv", ".xlsx", ".json"].includes(ext)) return "FileText";
  return "File";
}

function refreshRecentDownloadsAsync() {
  const now = Date.now();
  if (downloadsRefreshInFlight || now - lastDownloadsRefreshAt < 3500) return;
  downloadsRefreshInFlight = true;

  (async () => {
    try {
      const dlDir = path.join(os.homedir(), "Downloads");
      if (!fs.existsSync(dlDir)) {
        lastDownloadsRefreshAt = Date.now();
        return;
      }
      const names = await fs.promises.readdir(dlDir);
      const entries = [];
      for (const n of names) {
        if (!n || n.startsWith(".")) continue;
        if (/\.(crdownload|part|tmp|opdownload|download)$/i.test(n)) continue;
        if (/^(desktop\.ini|thumbs\.db)$/i.test(n)) continue;
        const full = path.join(dlDir, n);
        try {
          const st = await fs.promises.stat(full);
          if (st.isFile()) {
            entries.push({
              path: full,
              name: n,
              icon: classifyDownloadIcon(n),
              mtimeMs: st.mtimeMs,
            });
          }
        } catch {}
      }
      entries.sort((a, b) => b.mtimeMs - a.mtimeMs);
      cachedRecentDownloads = entries.slice(0, 6);
      lastDownloadsRefreshAt = Date.now();
    } catch {} finally {
      downloadsRefreshInFlight = false;
    }
  })();
}

function cleanAudioDeviceLabel(rawName, isDefault) {
  let s = String(rawName || "Audio").trim();
  // Clean verbose Windows endpoint prefixes like "Speakers (3- M-Audio AIR 192 4)" -> "M-Audio AIR 192 4"
  const parenMatch = s.match(/^([^(]+)\((?:\d+-\s*)?([^)]+)\)$/);
  if (parenMatch) {
    const prefix = parenMatch[1].trim();
    const hw = parenMatch[2].trim();
    if (/speakers|haut-parleurs|headphones|casque|line|microphone/i.test(prefix)) {
      s = `${hw}`;
    }
  }
  const maxLen = 18;
  return s.length > maxLen ? s.slice(0, maxLen - 1) + "…" : s;
}

function hydrateDynamicSlices(slices, audioDevices, openWindows = [], audioSessions = []) {
  refreshRecentCapturesAsync();
  refreshRecentDownloadsAsync();
  if (!Array.isArray(slices)) return [];

  return slices.map((sl) => {
    if (sl && sl.action && sl.action.type === "sub_wheel" && Array.isArray(sl.action.slices)) {
      sl = {
        ...sl,
        action: {
          ...sl.action,
          slices: hydrateDynamicSlices(sl.action.slices, audioDevices, openWindows, audioSessions),
        },
      };
    }
    if (!sl || !sl.pushPast || sl.pushPast.mode !== "dynamic_sub_fan") {
      return sl;
    }
    const kind = sl.pushPast.dynamicKind;

    if (kind === "audio_sessions") {
      const sessions = Array.isArray(audioSessions) ? audioSessions : [];
      const items = [
        {
          id: "dyn_asess_fg",
          label: "Mute App Active",
          icon: "VolumeX",
          action: { type: "app_audio", operation: "mute_foreground" },
        },
        ...sessions.slice(0, 5).map((sess, i) => {
          const clean = String(sess.name || sess.exeName || "App").replace(/\.exe$/i, "");
          const pct = typeof sess.volume === "number" ? `${sess.volume}%` : "";
          const rawLbl = sess.muted ? `${clean} (Muet)` : `${clean} ${pct}`.trim();
          return {
            id: `dyn_asess_${sess.pid || i}`,
            label: rawLbl.length > 18 ? rawLbl.slice(0, 17) + "…" : rawLbl,
            icon: sess.muted ? "VolumeX" : sess.active ? "Volume2" : "Volume1",
            action: {
              type: "app_audio",
              operation: "toggle_session",
              pid: Number(sess.pid) || 0,
              exeName: String(sess.exeName || ""),
              appName: clean,
            },
          };
        }),
      ];
      items.push({
        id: "dyn_asess_mixer",
        label: process.platform === "win32" ? "Mélangeur Win11" : "Mélangeur Audio",
        icon: "SlidersHorizontal",
        action: { type: "system_action", actionId: "volume_mixer" },
      });
      return {
        ...sl,
        pushPast: { mode: "sub_fan", items: items.slice(0, 7) },
      };
    }

    if (kind === "open_windows") {
      const items = (Array.isArray(openWindows) ? openWindows : []).slice(0, 7).map((w, i) => {
        const cleanName = String(w.appLabel || w.title || "Fenêtre").trim();
        return {
          id: `dyn_win_${w.hwnd || i}`,
          label: cleanName.length > 16 ? cleanName.slice(0, 15) + "…" : cleanName,
          icon: "AppWindow",
          customIconUrl: w.iconDataUrl || undefined,
          action: {
            type: "focus_window",
            hwnd: Number(w.hwnd) || 0,
            title: cleanName,
          },
        };
      });
      if (items.length === 0) {
        items.push({
          id: "dyn_win_tv",
          label: "Vue Tâches",
          icon: "Layers",
          action: { type: "system_action", actionId: "task_view" },
        });
      }
      if (items.length < 8) {
        items.push({
          id: "dyn_win_desk",
          label: "Afficher Bureau",
          icon: "Monitor",
          action: { type: "system_action", actionId: "show_desktop" },
        });
      }
      return {
        ...sl,
        pushPast: { mode: "sub_fan", items },
      };
    }

    if (kind === "audio_outputs") {
      const outputs = [...((audioDevices && audioDevices.outputs) || [])];
      outputs.sort((a, b) => {
        const defDiff = (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0);
        if (defDiff !== 0) return defDiff;
        return String(a.name || "").localeCompare(String(b.name || ""));
      });

      const items = [
        {
          id: "dyn_bt_quick",
          label: process.platform === "win32" ? "Bluetooth (Win+K)" : "Bluetooth",
          icon: "Bluetooth",
          action: { type: "system_action", actionId: "cast_connect" },
        },
        ...outputs.slice(0, 5).map((dev, i) => ({
          id: `dyn_out_${i}`,
          label: cleanAudioDeviceLabel(dev.name, dev.isDefault),
          icon: dev.isDefault
            ? "Check"
            : /headphone|casque|airpods|buds|headset/i.test(dev.name)
              ? "Headphones"
              : "Volume2",
          action: {
            type: "audio_device",
            operation: "set_device",
            flow: "render",
            deviceId: dev.id,
            deviceName: dev.name,
          },
        })),
        {
          id: "dyn_bt_set",
          label: "Réglages BT",
          icon: "Settings",
          action: { type: "system_action", actionId: "settings_bluetooth" },
        },
      ];
      return {
        ...sl,
        pushPast: { mode: "sub_fan", items },
      };
    }

    if (kind === "audio_inputs") {
      const inputs = [...((audioDevices && audioDevices.inputs) || [])];
      inputs.sort((a, b) => {
        const aVirt = /vb-audio|virtual|cable/i.test(a.name) ? 1 : 0;
        const bVirt = /vb-audio|virtual|cable/i.test(b.name) ? 1 : 0;
        if (aVirt !== bVirt) return aVirt - bVirt;
        return (b.isDefault ? 1 : 0) - (a.isDefault ? 1 : 0);
      });
      const items = inputs.slice(0, 6).map((dev, i) => ({
        id: `dyn_in_${i}`,
        label: cleanAudioDeviceLabel(dev.name, dev.isDefault),
        icon: dev.isDefault ? "Check" : "Mic",
        action: {
          type: "audio_device",
          operation: "set_device",
          flow: "capture",
          deviceId: dev.id,
          deviceName: dev.name,
        },
      }));
      items.push({
        id: "dyn_in_mute",
        label: "Couper Micro",
        icon: "MicOff",
        action: { type: "system_action", actionId: "mic_mute" },
      });
      return {
        ...sl,
        pushPast: { mode: "sub_fan", items },
      };
    }

    if (kind === "recent_captures") {
      const items = cachedRecentCaptures.slice(0, 6).map((f, i) => ({
        id: `dyn_rec_${i}`,
        label: f.name.length > 18 ? f.name.slice(0, 17) + "…" : f.name,
        icon: f.kind === "video" ? "Film" : f.kind === "pdf" ? "FileText" : "Camera",
        action: {
          type: "selection_action",
          operation: "copy_recent_file",
          filePath: f.path,
        },
      }));
      if (items.length === 0) {
        items.push({
          id: "dyn_rec_new",
          label: "Nouvelle Capture",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "photo" },
        });
      }
      items.push({
        id: "dyn_rec_studio",
        label: "Galerie Capture",
        icon: "FolderOpen",
        action: { type: "kaona_capture", mode: "studio" },
      });
      return {
        ...sl,
        pushPast: { mode: "sub_fan", items },
      };
    }

    if (kind === "recent_downloads") {
      const items = cachedRecentDownloads.slice(0, 6).map((f, i) => ({
        id: `dyn_dl_${i}`,
        label: f.name.length > 18 ? f.name.slice(0, 17) + "…" : f.name,
        icon: f.icon || "File",
        action: {
          type: "selection_action",
          operation: "copy_recent_file",
          filePath: f.path,
        },
      }));
      items.push({
        id: "dyn_dl_open_folder",
        label: "Téléchargements",
        icon: "Download",
        action: {
          type: "open_target",
          targetKind: "special_folder",
          target: "downloads",
        },
      });
      return {
        ...sl,
        pushPast: { mode: "sub_fan", items },
      };
    }

    return sl;
  });
}

function parseColorToRgb(raw) {
  const s = String(raw || "").trim();
  if (/^#[0-9a-fA-F]{3}$/.test(s)) {
    return {
      r: parseInt(s[1] + s[1], 16),
      g: parseInt(s[2] + s[2], 16),
      b: parseInt(s[3] + s[3], 16),
    };
  }
  if (/^#([0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(s)) {
    return {
      r: parseInt(s.slice(1, 3), 16),
      g: parseInt(s.slice(3, 5), 16),
      b: parseInt(s.slice(5, 7), 16),
    };
  }
  const rgbMatch = s.match(/^rgba?\(\s*(\d{1,3})\s*[, ]\s*(\d{1,3})\s*[, ]\s*(\d{1,3})/i);
  if (rgbMatch) {
    return {
      r: Math.min(255, Number(rgbMatch[1])),
      g: Math.min(255, Number(rgbMatch[2])),
      b: Math.min(255, Number(rgbMatch[3])),
    };
  }
  const oklchMatch = s.match(/^oklch\(\s*([\d.]+)%?\s+([\d.]+)\s+([\d.]+)/i);
  if (oklchMatch) {
    let L = Number(oklchMatch[1]);
    if (s.includes("%") || L > 1) L = L / 100;
    const C = Number(oklchMatch[2]);
    const H = (Number(oklchMatch[3]) * Math.PI) / 180;
    const a = C * Math.cos(H);
    const bVal = C * Math.sin(H);
    const l_ = L + 0.3963377774 * a + 0.2158037573 * bVal;
    const m_ = L - 0.1055613458 * a - 0.0638541728 * bVal;
    const s_ = L - 0.0894841775 * a - 1.291485548 * bVal;
    const l = l_ * l_ * l_;
    const m = m_ * m_ * m_;
    const sc = s_ * s_ * s_;
    const toSrgb = (x) => {
      const v = x <= 0.0031308 ? 12.92 * x : 1.055 * Math.pow(Math.max(0, x), 1 / 2.4) - 0.055;
      return Math.max(0, Math.min(255, Math.round(v * 255)));
    };
    return {
      r: toSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * sc),
      g: toSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * sc),
      b: toSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * sc),
    };
  }
  return null;
}

function rgbToHex({ r, g, b }) {
  const h = (n) => Math.max(0, Math.min(255, Math.round(n))).toString(16).padStart(2, "0").toUpperCase();
  return `#${h(r)}${h(g)}${h(b)}`;
}

function stripTrackingParamsFromUrl(rawUrl) {
  try {
    const u = new URL(rawUrl);
    const dropPrefixes = ["utm_", "mtm_", "pk_"];
    const dropExact = new Set([
      "fbclid",
      "gclid",
      "dclid",
      "msclkid",
      "twclid",
      "igshid",
      "mc_cid",
      "mc_eid",
      "si",
      "spm",
      "ref_src",
      "ref_url",
    ]);
    for (const key of Array.from(u.searchParams.keys())) {
      const low = key.toLowerCase();
      if (dropExact.has(low) || dropPrefixes.some((p) => low.startsWith(p))) {
        u.searchParams.delete(key);
      }
    }
    return u.toString();
  } catch {
    return rawUrl;
  }
}

const DEEPL_TARGET_BY_LOCALE = {
  en: "en-US",
  fr: "fr",
  es: "es",
  de: "de",
  it: "it",
  pt: "pt-PT",
  nl: "nl",
  pl: "pl",
  tr: "tr",
  ru: "ru",
  ar: "ar",
  sv: "sv",
  ja: "ja",
  ko: "ko",
  zh: "zh",
};

function resolveDeepLTargetLang(locale) {
  const norm = String(locale || "en").trim().toLowerCase().slice(0, 2);
  return DEEPL_TARGET_BY_LOCALE[norm] || "en-US";
}

function buildDropFileSlices(filePaths = [], opts = {}) {
  const files = Array.isArray(filePaths) ? filePaths.filter(Boolean) : [];
  const first = files[0] || "";
  const ext = path.extname(first).toLowerCase();
  const isImage = [".png", ".jpg", ".jpeg", ".webp", ".bmp", ".gif", ".tiff", ".avif", ".heic"].includes(ext);
  const isVideo = [".mp4", ".mov", ".mkv", ".webm", ".avi", ".m4v"].includes(ext);
  const isAudio = [".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac", ".opus"].includes(ext);
  const hasScpPeer = Boolean(opts && opts.hasScpPeer);
  const scpLabel = String((opts && opts.scpPeerLabel) || "Direct SCP");

  const mk = (id, label, subtitle, icon, operation, targetAppId) => ({
    id: `drop_${id}`,
    label,
    subtitle,
    icon,
    action: {
      type: "drop_file_action",
      operation,
      filePaths: files,
      ...(targetAppId ? { targetAppId } : {}),
    },
  });

  if (isImage) {
    return [
      mk("ls", "LocalSend", "LAN Share", "Send", "localsend"),
      hasScpPeer
        ? mk("scp", scpLabel, "Direct SCP", "Laptop", "scp_peer")
        : mk("copypath", "Copy Path", "Full File Path", "Clipboard", "copy_path"),
      ext === ".webp"
        ? mk("png", "Convert to PNG", "Lossless PNG", "Image", "img_to_png")
        : mk("webp", "Convert to WebP", "Lightweight WebP", "Image", "img_to_webp"),
      mk("half", "Resize 50%", "Scale ×0.5", "Minimize2", "img_resize_50"),
      mk("copyimg", "Copy Image", "Clipboard Image", "Copy", "copy_image"),
      mk("darkroom", "Kaona Frame", "Edit Photo", "Aperture", "open_kaona_app", "darkroom"),
      mk("qr", "Wi-Fi QR Code", "Mobile Download", "QrCode", "lan_qr_share"),
      mk("shelf", "File Shelf", "Pin to Drop Shelf", "FolderPlus", "drop_shelf"),
    ];
  }

  if (isVideo || isAudio) {
    return [
      mk("ls", "LocalSend", "LAN Share", "Send", "localsend"),
      hasScpPeer
        ? mk("scp", scpLabel, "Direct SCP", "Laptop", "scp_peer")
        : mk("reveal", "Reveal in Folder", "Show on Disk", "FolderOpen", "reveal_explorer"),
      mk("mp4", "Compress MP4", "Lightweight H.264", "Film", "video_compress_mp4"),
      mk("wav", "Extract WAV", "48 kHz PCM Audio", "Music", "video_extract_wav"),
      isAudio
        ? mk("kmusic", "Kaona Player", "Play Track", "Play", "open_kaona_app", "music")
        : mk("kvideo", "Kaona Player", "Open in Studio", "Film", "open_kaona_app", "video"),
      mk("qr", "Wi-Fi QR Code", "Mobile Download", "QrCode", "lan_qr_share"),
      mk("copypath", "Copy Path", "Full File Path", "Clipboard", "copy_path"),
      mk("shelf", "File Shelf", "Pin to Drop Shelf", "FolderPlus", "drop_shelf"),
    ];
  }

  return [
    mk("ls", "LocalSend", "LAN Share", "Send", "localsend"),
    hasScpPeer
      ? mk("scp", scpLabel, "Direct SCP", "Laptop", "scp_peer")
      : mk("kpdf", "Kaona Files", "Open Document", "FileText", "open_kaona_app", "pdf"),
    mk("zip", "ZIP Archive", "Compress File", "Archive", "zip_archive"),
    mk("copypath", "Copy Path", "Full File Path", "Clipboard", "copy_path"),
    mk("sha", "SHA-256 & Size", "Copy Checksum", "Shield", "sha256_info"),
    mk("reveal", "Reveal in Folder", "Show on Disk", "FolderOpen", "reveal_explorer"),
    mk("shelf", "File Shelf", "Pin to Drop Shelf", "FolderPlus", "drop_shelf"),
    mk("qr", "Wi-Fi QR Code", "Mobile Download", "QrCode", "lan_qr_share"),
  ];
}

function buildMagicSelectionSlices(kind, rawText, opts = {}) {
  const hasScpPeer = Boolean(opts && opts.hasScpPeer);
  const scpLabel = String((opts && opts.scpPeerLabel) || "Direct SCP");
  const remoteBoards = Array.isArray(opts && opts.remoteBoards) ? opts.remoteBoards : [];

  const sel = (id, label, subtitle, icon, operation) => ({
    id: `msel_${id}`,
    label,
    subtitle,
    icon,
    action: { type: "selection_action", operation, rawText },
  });

  if (kind === "color") {
    return [
      sel("hex", "Copy HEX", "#RRGGBB Format", "Pipette", "copy_color_hex"),
      sel("rgb", "Copy RGB", "rgb(r, g, b)", "Palette", "copy_color_rgb"),
      sel("oklch", "Copy OKLCH", "Modern CSS OKLCH", "Sparkles", "copy_color_oklch"),
      sel("conv", "HEX ⇄ OKLCH", "Convert Format", "Wand2", "convert_color"),
      sel("search", "Web Search", "Color Info", "Globe", "web_search"),
      sel("agy", "Send to Antigravity", "Paste in Agent", "Bot", "send_to_antigravity"),
    ];
  }

  const remoteNoteSlices =
    remoteBoards.length > 0
      ? remoteBoards.slice(0, 2).map((b, idx) =>
          sel(
            `rm_${idx + 1}`,
            `Note → ${b.shortLabel || b.title || `Board ${idx + 1}`}`,
            "Remote Notes",
            idx === 0 ? "Compass" : "Layers",
            idx === 0 ? "remote_note_1" : "remote_note_2"
          )
        )
      : [
          {
            id: "msel_scratchpad",
            label: "Quick Notes",
            subtitle: "Open Scratchpad",
            icon: "StickyNote",
            action: { type: "tool_open", tool: "scratchpad" },
          },
        ];

  if (kind === "url") {
    return [
      sel("open", "Open Link", "Default Browser", "ExternalLink", "open_url_or_path"),
      sel("cleanurl", "Clean Tracking URL", "Strip UTM Trackers", "Shield", "strip_url_trackers"),
      sel("qr", "Mobile QR Code", "Scan on Phone", "QrCode", "qr_from_text"),
      sel("kvid", "Kaona Player", "Open Stream", "Film", "open_kaona_video"),
      ...remoteNoteSlices,
      sel("tr", "Translate (DeepL)", "Translate Page/Text", "Languages", "translate_deepl"),
      sel("agy", "Send to Antigravity", "Analyze URL", "Bot", "send_to_antigravity"),
    ].slice(0, 8);
  }

  if (kind === "json") {
    return [
      sel("fmt", "Format JSON", "Pretty Print (2 spaces)", "Code", "format_json"),
      sel("min", "Minify JSON", "Compact Single Line", "Minimize2", "minify_json"),
      sel("agy", "Send to Antigravity", "Explain / Type", "Bot", "send_to_antigravity"),
      sel("claude", "Send to Claude", "Inspect Structure", "Terminal", "send_to_claude"),
      sel("b64", "Base64 / URL", "Encode ⇄ Decode", "Lock", "encode_decode"),
      sel("stats", "Stats & Tokens", "Size & AI Tokens", "Hash", "count_stats"),
    ];
  }

  if (kind === "code") {
    return [
      sel("agy", "Send to Antigravity", "Explain / Refactor", "Bot", "send_to_antigravity"),
      sel("claude", "Send to Claude", "Code Review", "Terminal", "send_to_claude"),
      {
        id: "msel_rewrite",
        label: "Rewrite",
        subtitle: "Kaona Flow AI",
        icon: "Wand2",
        action: { type: "kaona_speech", mode: "command_rewrite" },
      },
      sel("case", "camel ⇄ snake", "Cycle Identifier Case", "Type", "case_cycle"),
      sel("b64", "Base64 / URL", "Encode ⇄ Decode", "Lock", "encode_decode"),
      sel("stats", "Stats & Tokens", "Lines & AI Tokens", "Hash", "count_stats"),
    ];
  }

  if (kind === "path") {
    return [
      sel("openpath", "Reveal in Folder", "Show on Disk", "FolderOpen", "open_url_or_path"),
      {
        id: "msel_ls",
        label: "LocalSend",
        subtitle: "Share File on LAN",
        icon: "Send",
        action: { type: "drop_file_action", operation: "localsend", filePaths: [rawText] },
      },
      ...(hasScpPeer
        ? [
            {
              id: "msel_scp",
              label: scpLabel,
              subtitle: "Direct SCP",
              icon: "Laptop",
              action: { type: "drop_file_action", operation: "scp_peer", filePaths: [rawText] },
            },
          ]
        : []),
      {
        id: "msel_qr",
        label: "Wi-Fi QR Code",
        subtitle: "Share over LAN",
        icon: "QrCode",
        action: { type: "drop_file_action", operation: "lan_qr_share", filePaths: [rawText] },
      },
      {
        id: "msel_shelf",
        label: "File Shelf",
        subtitle: "Pin to Drop Shelf",
        icon: "FolderPlus",
        action: { type: "drop_file_action", operation: "drop_shelf", filePaths: [rawText] },
      },
      sel("slug", "Slugify", "Clean Web Name", "Type", "slugify"),
    ];
  }

  // Plain text selection
  return [
    sel("deepl", "Translate (DeepL)", "Instant Translation", "Languages", "translate_deepl"),
    sel("google", "Web Search", "Search Engine", "Search", "web_search"),
    {
      id: "msel_rephrase",
      label: "Rephrase",
      subtitle: "Kaona Flow AI",
      icon: "Sparkles",
      action: { type: "kaona_speech", mode: "quick_rephrase" },
    },
    ...remoteNoteSlices,
    sel("case", "UPPER / lower", "Cycle Case", "Type", "case_cycle"),
    sel("qrtxt", "Mobile QR Code", "Send to Phone", "QrCode", "qr_from_text"),
    sel("stats", "Stats & Tokens", "Words & AI Tokens", "Hash", "count_stats"),
    sel("clean", "Clean Text", "Normalize Whitespace", "AlignLeft", "clean_text"),
  ].slice(0, 8);
}

function detectSelectionContextHint(rawInputText, opts = {}) {
  const txt = String(rawInputText || "").trim();
  if (!txt || txt.length > 8000) return null;
  const isActiveSelection = Boolean(opts && opts.isActiveSelection);

  // 1. HEX / RGB / OKLCH Color
  if (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/.test(txt) || /^(rgba?|oklch)\(/i.test(txt)) {
    const parsed = parseColorToRgb(txt);
    const swatch = parsed ? rgbToHex(parsed) : txt.startsWith("#") || txt.startsWith("rgb") ? txt : undefined;
    return {
      kind: "color",
      label: "Color · HEX / RGB / OKLCH",
      preview: txt.slice(0, 36),
      rawText: txt,
      isActiveSelection,
      colorSwatch: swatch,
      action: { type: "selection_action", operation: "convert_color", rawText: txt },
      slices: buildMagicSelectionSlices("color", txt, opts),
    };
  }

  // 2. HTTP / HTTPS URL
  if (/^https?:\/\/\S+$/i.test(txt)) {
    return {
      kind: "url",
      label: "Web Link · Quick Actions",
      preview: txt.replace(/^https?:\/\//i, "").slice(0, 42),
      rawText: txt,
      isActiveSelection,
      action: { type: "selection_action", operation: "open_url_or_path", rawText: txt },
      slices: buildMagicSelectionSlices("url", txt, opts),
    };
  }

  // 3. Local File or Folder Path
  const unquoted = txt.replace(/^"|"$/g, "");
  const expandedPath = unquoted.startsWith("~/") ? path.join(os.homedir(), unquoted.slice(2)) : unquoted;
  if (
    (/^[a-zA-Z]:\\[^\n\r]+$/.test(expandedPath) ||
      /^\/(Users|Volumes|Applications|home|media|mnt|opt|srv|tmp)\/[^\n\r]+$/.test(expandedPath)) &&
    expandedPath.length < 260
  ) {
    return {
      kind: "path",
      label: "Local Path · File / Folder",
      preview: path.basename(expandedPath) || expandedPath.slice(0, 38),
      rawText: expandedPath,
      isActiveSelection,
      action: { type: "selection_action", operation: "open_url_or_path", rawText: expandedPath },
      slices: buildMagicSelectionSlices("path", expandedPath, opts),
    };
  }

  // 4. JSON Object or Array
  if (
    txt.length >= 6 &&
    ((txt.startsWith("{") && txt.endsWith("}")) || (txt.startsWith("[") && txt.endsWith("]")))
  ) {
    try {
      JSON.parse(txt);
      return {
        kind: "json",
        label: "JSON · Format / Minify / AI",
        preview: txt.replace(/\s+/g, " ").slice(0, 40),
        rawText: txt,
        isActiveSelection,
        action: { type: "selection_action", operation: "format_json", rawText: txt },
        slices: buildMagicSelectionSlices("json", txt, opts),
      };
    } catch {}
  }

  // 5. Code snippet or Live Selected Text (active UIA selection)
  if (isActiveSelection && txt.length >= 2) {
    const looksLikeCode =
      /[{};()=>]/.test(txt) &&
      (/\b(const|let|var|function|return|import|export|interface|type|class|def|async|await|SELECT|FROM)\b/.test(txt) ||
        txt.includes("=>") ||
        txt.includes("</"));
    const kind = looksLikeCode ? "code" : "text";
    return {
      kind,
      label: looksLikeCode ? "Selected Code · AI Actions" : "Selected Text · Magic Ring",
      preview: txt.replace(/\s+/g, " ").slice(0, 42),
      rawText: txt,
      isActiveSelection: true,
      action: {
        type: "selection_action",
        operation: looksLikeCode ? "send_to_antigravity" : "translate_deepl",
        rawText: txt,
      },
      slices: buildMagicSelectionSlices(kind, txt, opts),
    };
  }

  return null;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function executeAiAgentCommand(action, helpers) {
  const { lastForeground, sendToDaemon, executeWheelAction, rgbToOklch } = helpers;
  const cmdId = action.commandId;
  const fgExe = String((lastForeground && lastForeground.exeName) || "").toLowerCase();
  const isClaudeDesktop = fgExe === "claude.exe" || (fgExe === "claude" && process.platform === "darwin");
  const isTerminal = /windowsterminal|openconsole|pwsh|powershell|cmd|wezterm|alacritty|terminal|iterm|ghostty|gnome-terminal/i.test(
    fgExe
  );

  // ─── GOOGLE ANTIGRAVITY COMMANDS ───
  switch (cmdId) {
    case "agy_new_conv":
      sendToDaemon({ cmd: "send_chord", keys: ["Primary", "N"], delayBeforeMs: 25 });
      return { ok: true };

    case "agy_new_thread":
      sendToDaemon({ cmd: "send_chord", keys: ["Primary", "Shift", "L"], delayBeforeMs: 25 });
      return { ok: true };

    case "agy_new_conv_window": {
      const agyBin = findAntigravityBinary(lastForeground);
      if (agyBin) {
        spawnPlatformBinary(agyBin, ["--new-window"], true);
      } else {
        sendToDaemon({ cmd: "send_chord", keys: ["Primary", "Shift", "N"], delayBeforeMs: 25 });
      }
      await sleep(700);
      sendToDaemon({ cmd: "send_chord", keys: ["Primary", "N"], delayBeforeMs: 20 });
      return { ok: true };
    }

    case "agy_split_pane":
      sendToDaemon({ cmd: "send_chord", keys: ["Primary", "\\"], delayBeforeMs: 25 });
      return { ok: true };

    case "agy_move_to_split":
      // VS Code / Antigravity IDE: Move Editor / Chat into Next Group (creates right split if single group!)
      sendToDaemon({ cmd: "send_chord", keys: ["Ctrl", "Alt", "Right"], delayBeforeMs: 25 });
      return { ok: true };

    case "agy_split_windows_50_50": {
      // Snap current Antigravity window to Left 50%, open a second Antigravity window and snap it Right 50%
      sendToDaemon({
        cmd: "snap_window",
        hwnd: (lastForeground && lastForeground.hwnd) || 0,
        mode: "left",
      });
      await sleep(120);
      const agyBin = findAntigravityBinary(lastForeground);
      if (agyBin) {
        spawnPlatformBinary(agyBin, ["--new-window"], true);
      } else {
        sendToDaemon({ cmd: "send_chord", keys: ["Primary", "Shift", "N"], delayBeforeMs: 20 });
      }
      await sleep(950);
      sendToDaemon({ cmd: "snap_window", hwnd: 0, mode: "right" });
      return { ok: true };
    }

    case "agy_voice_live":
      if (isTerminal) {
        sendToDaemon({ cmd: "type_text", text: "/voice live\n", delayBeforeMs: 25 });
      } else {
        sendToDaemon({ cmd: "send_chord", keys: ["F6"], delayBeforeMs: 25 });
      }
      return { ok: true };

    case "agy_voice_dictate":
      if (isTerminal) {
        sendToDaemon({ cmd: "type_text", text: "/voice dictate\n", delayBeforeMs: 25 });
      } else {
        sendToDaemon({ cmd: "send_chord", keys: ["F5"], delayBeforeMs: 25 });
      }
      return { ok: true };

    case "agy_inline_edit":
      sendToDaemon({ cmd: "send_chord", keys: ["Primary", "I"], delayBeforeMs: 25 });
      return { ok: true };

    case "agy_toggle_terminal":
      sendToDaemon({ cmd: "send_chord", keys: ["Ctrl", "`"], delayBeforeMs: 25 });
      return { ok: true };

    case "agy_dictate_architect":
      return await executeWheelAction({ type: "kaona_speech", mode: "prompt_architect" });

    case "agy_slash_plan":
    case "agy_slash_boost":
    case "agy_slash_goal":
    case "agy_slash_compact":
    case "agy_slash_grill":
    case "agy_slash_teamwork":
    case "agy_slash_browser":
    case "agy_slash_learn": {
      const slashMap = {
        agy_slash_plan: "/plan ",
        agy_slash_boost: "/boost ",
        agy_slash_goal: "/goal ",
        agy_slash_compact: "/compact\n",
        agy_slash_grill: "/grill-me ",
        agy_slash_teamwork: "/teamwork ",
        agy_slash_browser: "/browser ",
        agy_slash_learn: "/learn ",
      };
      sendToDaemon({ cmd: "type_text", text: slashMap[cmdId] || "/plan ", delayBeforeMs: 30 });
      return { ok: true };
    }

    // ─── CLAUDE CODE & CLAUDE DESKTOP COMMANDS ───
    case "claude_new_conv":
      if (isClaudeDesktop) {
        sendToDaemon({ cmd: "send_chord", keys: ["Primary", "Shift", "O"], delayBeforeMs: 25 });
      } else {
        sendToDaemon({ cmd: "type_text", text: "/clear\n", delayBeforeMs: 25 });
      }
      return { ok: true };

    case "claude_new_conv_window":
      if (isClaudeDesktop) {
        sendToDaemon({ cmd: "send_chord", keys: ["Primary", "Shift", "N"], delayBeforeMs: 25 });
      } else if (process.platform === "win32") {
        spawn("wt.exe", ["new-tab", "powershell.exe", "-NoExit", "-Command", "claude"], {
          detached: true,
          stdio: "ignore",
        }).unref();
      } else if (process.platform === "darwin") {
        spawn("/usr/bin/osascript", ["-e", 'tell application "Terminal" to do script "claude"'], {
          detached: true,
          stdio: "ignore",
        }).unref();
      } else {
        spawn("x-terminal-emulator", ["-e", "claude"], { detached: true, stdio: "ignore" }).unref();
      }
      return { ok: true };

    case "claude_split_screen":
      if (isTerminal && fgExe.includes("windowsterminal")) {
        // Native Windows Terminal Split Pane + boot `claude` in the right split!
        sendToDaemon({ cmd: "send_chord", keys: ["Alt", "Shift", "D"], delayBeforeMs: 25 });
        await sleep(550);
        sendToDaemon({ cmd: "type_text", text: "claude\n", delayBeforeMs: 20 });
      } else if (isTerminal && process.platform === "darwin" && (fgExe.includes("iterm") || fgExe.includes("ghostty") || fgExe.includes("warp"))) {
        sendToDaemon({ cmd: "send_chord", keys: ["Cmd", "D"], delayBeforeMs: 25 });
        await sleep(450);
        sendToDaemon({ cmd: "type_text", text: "claude\n", delayBeforeMs: 20 });
      } else {
        // Snap current Claude window Left 50% + spawn/open new Claude window Right 50%
        sendToDaemon({
          cmd: "snap_window",
          hwnd: (lastForeground && lastForeground.hwnd) || 0,
          mode: "left",
        });
        await sleep(120);
        if (isClaudeDesktop) {
          sendToDaemon({ cmd: "send_chord", keys: ["Primary", "Shift", "N"], delayBeforeMs: 20 });
        } else if (process.platform === "win32") {
          spawn("wt.exe", ["powershell.exe", "-NoExit", "-Command", "claude"], {
            detached: true,
            stdio: "ignore",
          }).unref();
        } else if (process.platform === "darwin") {
          spawn("/usr/bin/osascript", ["-e", 'tell application "Terminal"\nactivate\ndo script "claude"\nend tell'], {
            detached: true,
            stdio: "ignore",
          }).unref();
        } else {
          spawn("x-terminal-emulator", ["-e", "claude"], { detached: true, stdio: "ignore" }).unref();
        }
        await sleep(850);
        sendToDaemon({ cmd: "snap_window", hwnd: 0, mode: "right" });
      }
      return { ok: true };

    case "claude_move_split":
      if (isTerminal) {
        sendToDaemon({ cmd: "send_chord", keys: ["Alt", "Right"], delayBeforeMs: 20 });
      } else {
        sendToDaemon({ cmd: "snap_window", hwnd: (lastForeground && lastForeground.hwnd) || 0, mode: "right" });
      }
      return { ok: true };

    case "claude_voice_mode":
      if (isClaudeDesktop) {
        return await executeWheelAction({ type: "kaona_speech", mode: "handsfree" });
      }
      sendToDaemon({ cmd: "type_text", text: "/voice\n", delayBeforeMs: 25 });
      return { ok: true };

    case "claude_plan_toggle":
      sendToDaemon({ cmd: "send_chord", keys: ["Shift", "Tab"], delayBeforeMs: 25 });
      return { ok: true };

    case "claude_compact":
      sendToDaemon({ cmd: "type_text", text: "/compact\n", delayBeforeMs: 25 });
      return { ok: true };

    case "claude_review":
      sendToDaemon({ cmd: "type_text", text: "/review\n", delayBeforeMs: 25 });
      return { ok: true };

    case "claude_cost":
      sendToDaemon({ cmd: "type_text", text: "/cost\n", delayBeforeMs: 25 });
      return { ok: true };

    case "claude_rewind":
      sendToDaemon({ cmd: "send_chord", keys: ["Escape"], delayBeforeMs: 20 });
      await sleep(75);
      sendToDaemon({ cmd: "send_chord", keys: ["Escape"], delayBeforeMs: 10 });
      return { ok: true };

    case "claude_worktree":
      if (isTerminal && fgExe.includes("windowsterminal")) {
        sendToDaemon({ cmd: "send_chord", keys: ["Alt", "Shift", "D"], delayBeforeMs: 25 });
        await sleep(550);
        sendToDaemon({ cmd: "type_text", text: "claude --worktree\n", delayBeforeMs: 20 });
      } else {
        sendToDaemon({ cmd: "type_text", text: "claude --worktree ", delayBeforeMs: 25 });
      }
      return { ok: true };

    case "claude_dictate_architect":
      return await executeWheelAction({ type: "kaona_speech", mode: "prompt_architect" });

    default:
      void rgbToOklch;
      return { ok: false };
  }
}

async function executeCreativeCommand(action, helpers) {
  const { sendToDaemon, executeWheelAction } = helpers;
  const cmdId = action.commandId;

  const chordTable = {
    resolve_page_cut: ["Shift", "3"],
    resolve_page_edit: ["Shift", "4"],
    resolve_page_fusion: ["Shift", "5"],
    resolve_page_color: ["Shift", "6"],
    resolve_page_fairlight: ["Shift", "7"],
    resolve_page_deliver: ["Shift", "8"],
    resolve_razor_split: ["Primary", "B"],
    resolve_marker_blue: ["M"],
    resolve_grab_still: ["Primary", "Alt", "G"],
    resolve_bypass_grade: ["Shift", "D"],
    resolve_fullscreen_viewer: ["Primary", "F"],
    adobe_ps_new_layer: ["Primary", "Shift", "N"],
    adobe_ps_export_png: ["Primary", "Alt", "Shift", "W"],
    adobe_ps_merge_visible: ["Primary", "Alt", "Shift", "E"],
    adobe_pr_razor_all: ["Primary", "Shift", "K"],
    adobe_pr_ripple_delete: ["Shift", "Delete"],
    adobe_ae_precompose: ["Primary", "Shift", "C"],
    adobe_lr_auto_tone: ["Primary", "U"],
  };

  if (cmdId === "resolve_marker_voice") {
    // Place marker & open Resolve marker dialog (M twice), then start Kaona Speech handsfree dictation!
    sendToDaemon({ cmd: "send_chord", keys: ["M"], delayBeforeMs: 25 });
    await sleep(90);
    sendToDaemon({ cmd: "send_chord", keys: ["M"], delayBeforeMs: 15 });
    await sleep(140);
    return await executeWheelAction({ type: "kaona_speech", mode: "handsfree" });
  }

  const keys = chordTable[cmdId];
  if (keys) {
    sendToDaemon({ cmd: "send_chord", keys, delayBeforeMs: 25 });
    return { ok: true };
  }
  return { ok: false };
}

function transformSelectionText(rawText, op) {
  const txt = String(rawText || "");
  if (!txt.trim()) return { text: txt, changed: false };

  if (op === "case_cycle") {
    const trimmed = txt.trim();
    let next = trimmed;
    if (trimmed === trimmed.toUpperCase() && trimmed !== trimmed.toLowerCase()) {
      next = trimmed.toLowerCase();
    } else if (trimmed === trimmed.toLowerCase() && /\s/.test(trimmed)) {
      next = trimmed.replace(/\b\p{L}/gu, (m) => m.toUpperCase());
    } else if (/\s/.test(trimmed)) {
      const words = trimmed
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .split(/[^a-zA-Z0-9]+/)
        .filter(Boolean);
      next = words
        .map((w, i) => (i === 0 ? w.toLowerCase() : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase()))
        .join("");
    } else if (/[a-z][A-Z]/.test(trimmed)) {
      next = trimmed.replace(/([a-z0-9])([A-Z])/g, "$1_$2").toLowerCase();
    } else if (trimmed.includes("_")) {
      next = trimmed.replace(/_/g, "-").toLowerCase();
    } else {
      next = trimmed.toUpperCase();
    }
    return { text: next, changed: true };
  }

  if (op === "clean_text") {
    const cleaned = txt
      .replace(/\r\n/g, "\n")
      .replace(/([^\n])\n(?=[^\n])/g, "$1 ")
      .replace(/[ \t]{2,}/g, " ")
      .trim();
    return { text: cleaned, changed: true };
  }

  if (op === "slugify") {
    const slug = txt
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "");
    return { text: slug, changed: Boolean(slug) };
  }

  if (op === "encode_decode") {
    const trimmed = txt.trim();
    if (/%[0-9A-Fa-f]{2}/.test(trimmed)) {
      try {
        return { text: decodeURIComponent(trimmed), changed: true };
      } catch {}
    }
    if (/^[A-Za-z0-9+/]+={0,2}$/.test(trimmed) && trimmed.length >= 8 && trimmed.length % 4 === 0) {
      try {
        const decoded = Buffer.from(trimmed, "base64").toString("utf8");
        if (/^[\x09\x0A\x0D\x20-\x7E\u00A0-\uFFFF]+$/.test(decoded)) {
          return { text: decoded, changed: true };
        }
      } catch {}
    }
    return { text: Buffer.from(trimmed, "utf8").toString("base64"), changed: true };
  }

  if (op === "count_stats") {
    const trimmed = txt.trim();
    const words = trimmed ? trimmed.split(/\s+/).length : 0;
    const chars = txt.length;
    const lines = txt.split(/\r?\n/).length;
    const tokensEst = Math.max(1, Math.ceil(chars / 3.8));
    return {
      text: txt,
      changed: false,
      stats: {
        words,
        chars,
        lines,
        tokensEst,
        summary: `${words} mots · ${chars} car. · ${lines} l. · ~${tokensEst} tokens IA`,
      },
    };
  }

  return { text: txt, changed: false };
}

async function executeSelectionAction(action, helpers) {
  const {
    lastForeground,
    sendToDaemon,
    rgbToOklch,
    broadcast,
    addRoadmapNote,
    openOverlayTool,
    launchKaonaEcosystemApp,
    locale,
  } = helpers;
  const isFr = String(locale || "en").toLowerCase().startsWith("fr");
  const op = action.operation || "smart_auto";
  const isRemoteNoteOp =
    op === "remote_note_1" || op === "remote_note_2" || String(op).startsWith("roadmap_note_");

  if (op === "copy_recent_file") {
    // The path may come from the window: checked again here, before any disk
    // access (no network path, only the recent-captures and downloads folders).
    const fileShell = helpers.shell || shell;
    const roots = Array.isArray(helpers.recentFileRoots)
      ? helpers.recentFileRoots
      : (() => {
          const r = getRecentFileRoots();
          return [...r.captures, ...r.downloads];
        })();
    const realPath = fileOpenGuard.resolveAllowedFile(action.filePath, roots);
    if (!realPath) return { ok: false, error: "file_not_allowed" };
    const plan = fileOpenGuard.planRecentFileClick(realPath);
    if (plan === "copy_image") {
      const img = nativeImage.createFromPath(realPath);
      if (img && !img.isEmpty()) {
        await clipboardApi().writeImage(img);
        sendToDaemon({ cmd: "paste_to_target", hwnd: (lastForeground && lastForeground.hwnd) || 0 });
        return { ok: true };
      }
    }
    if (plan === "copy_image" || plan === "open") {
      if (await launchRefusedWhenElevated()) return { ok: false, blocked: true, reason: "elevated" };
      await fileShell.openPath(realPath);
      return { ok: true };
    }
    // Programs, scripts, shortcuts, archives...: shown in their folder, never run.
    fileShell.showItemInFolder(realPath);
    return { ok: true, revealed: true };
  }

  let txt = typeof action.rawText === "string" && action.rawText.trim() ? action.rawText.trim() : "";

  // Copy highlighted selection if triggered from a standard wheel slice without pre-captured rawText
  if (!txt) {
    if (
      isRemoteNoteOp ||
      [
        "smart_auto",
        "case_cycle",
        "clean_text",
        "encode_decode",
        "count_stats",
        "slugify",
        "web_search",
        "translate_deepl",
        "qr_from_text",
        "send_to_antigravity",
        "send_to_claude",
      ].includes(op)
    ) {
      sendToDaemon({ cmd: "send_chord", keys: ["Primary", "C"], delayBeforeMs: 20 });
      await sleep(110);
    }
    txt = String((await clipboardApi().readText()) || "").trim();
  }

  if (!txt) return { ok: false };

  const notify = (message, icon = "CheckCircle2") => {
    if (typeof broadcast === "function" && message) {
      broadcast("toast:notify", { label: message, message, icon });
    }
  };

  if (["case_cycle", "clean_text", "encode_decode", "slugify"].includes(op)) {
    const res = transformSelectionText(txt, op);
    if (res.changed && res.text) {
      await clipboardApi().writeText(res.text);
      sendToDaemon({ cmd: "paste_to_target", hwnd: (lastForeground && lastForeground.hwnd) || 0 });
      notify(`${isFr ? "Copié" : "Copied"}: ${res.text.slice(0, 42)}`);
      return { ok: true, transformed: res.text };
    }
    return { ok: false };
  }

  if (op === "count_stats") {
    const res = transformSelectionText(txt, "count_stats");
    if (res.stats && typeof broadcast === "function") {
      broadcast("selection:stats", res.stats);
      notify(res.stats.summary);
    }
    return { ok: true, stats: res.stats };
  }

  if (op === "copy_color_hex" || op === "copy_color_rgb" || op === "copy_color_oklch") {
    const rgb = parseColorToRgb(txt);
    if (!rgb) return { ok: false };
    const out =
      op === "copy_color_hex"
        ? rgbToHex(rgb)
        : op === "copy_color_rgb"
        ? `rgb(${rgb.r}, ${rgb.g}, ${rgb.b})`
        : rgbToOklch(rgb.r, rgb.g, rgb.b);
    await clipboardApi().writeText(out);
    notify(`${isFr ? "Couleur copiée" : "Color copied"}: ${out}`);
    return { ok: true, converted: out };
  }

  if (op === "convert_color" || (op === "smart_auto" && (/^#([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(txt) || /^oklch\(/i.test(txt)))) {
    const rgb = parseColorToRgb(txt);
    if (rgb) {
      const converted = /^oklch\(/i.test(txt) ? rgbToHex(rgb) : rgbToOklch(rgb.r, rgb.g, rgb.b);
      await clipboardApi().writeText(converted);
      notify(`${isFr ? "Converti" : "Converted"}: ${converted}`);
      return { ok: true, converted };
    }
  }

  if (op === "minify_json") {
    try {
      const mini = JSON.stringify(JSON.parse(txt));
      await clipboardApi().writeText(mini);
      notify(
        isFr
          ? `JSON minifié (${mini.length} car.) copié`
          : `Minified JSON (${mini.length} chars) copied`
      );
      return { ok: true, transformed: mini };
    } catch {
      return { ok: false };
    }
  }

  if (op === "format_json" || (op === "smart_auto" && (txt.startsWith("{") || txt.startsWith("[")))) {
    try {
      const pretty = JSON.stringify(JSON.parse(txt), null, 2);
      await clipboardApi().writeText(pretty);
      if (op === "smart_auto") {
        sendToDaemon({ cmd: "paste_to_target", hwnd: (lastForeground && lastForeground.hwnd) || 0 });
      }
      notify(isFr ? "JSON formaté copié" : "Formatted JSON copied");
      return { ok: true };
    } catch {}
  }

  if (op === "strip_url_trackers") {
    const cleanUrl = stripTrackingParamsFromUrl(txt);
    await clipboardApi().writeText(cleanUrl);
    notify(isFr ? "URL nettoyée copiée" : "Clean URL copied");
    return { ok: true, transformed: cleanUrl };
  }

  if (op === "web_search") {
    await shell.openExternal(`https://www.google.com/search?q=${encodeURIComponent(txt)}`);
    return { ok: true };
  }

  if (op === "translate_deepl") {
    const targetLang = resolveDeepLTargetLang(locale);
    await shell.openExternal(
      `https://www.deepl.com/translator#auto/${targetLang}/${encodeURIComponent(txt)}`
    );
    return { ok: true };
  }

  if (isRemoteNoteOp) {
    const target =
      op === "remote_note_2"
        ? "board2"
        : op === "remote_note_1"
          ? "board1"
          : String(op).replace(/^roadmap_note_/, "") || "board1";
    if (typeof addRoadmapNote === "function") {
      const r = await addRoadmapNote({
        target,
        text: txt,
      });
      if (r && r.ok) {
        const boardLabel = (r.summary && r.summary.title) || "Remote Notes";
        notify(isFr ? `Note ajoutée : ${boardLabel}` : `Note added: ${boardLabel}`);
        return { ok: true };
      }
    }
    if (typeof openOverlayTool === "function") {
      openOverlayTool({ tool: "roadmaps", roadmapTarget: target, initialText: txt });
      return { ok: true };
    }
    return { ok: false };
  }

  if (op === "qr_from_text") {
    if (typeof openOverlayTool === "function") {
      openOverlayTool({ tool: "qrcode", qrText: txt });
      return { ok: true };
    }
    return { ok: false };
  }

  if (op === "open_kaona_video") {
    await clipboardApi().writeText(txt);
    if (typeof launchKaonaEcosystemApp === "function") {
      await launchKaonaEcosystemApp("video");
      return { ok: true };
    }
    return { ok: false };
  }

  if (op === "send_to_antigravity") {
    await clipboardApi().writeText(txt);
    const agyBin = findAntigravityBinary(lastForeground);
    if (agyBin) {
      spawnPlatformBinary(agyBin, [], false);
      await sleep(320);
      sendToDaemon({ cmd: "send_chord", keys: ["Primary", "V"], delayBeforeMs: 30 });
    }
    notify(isFr ? "Copié pour Antigravity" : "Copied for Antigravity");
    return { ok: true };
  }

  if (op === "send_to_claude") {
    await clipboardApi().writeText(txt);
    notify(isFr ? "Copié pour Claude" : "Copied for Claude");
    return { ok: true };
  }

  if (op === "open_url_or_path" || op === "smart_auto") {
    if (/^https?:\/\/\S+$/i.test(txt)) {
      await shell.openExternal(txt);
      return { ok: true };
    }
    const cleanPath = txt.replace(/^"|"$/g, "");
    if (fs.existsSync(cleanPath)) {
      shell.showItemInFolder(cleanPath);
      return { ok: true };
    }
  }

  return { ok: false };
}

function executeJogStep(kind, dir, sendToDaemon) {
  const stepDir = dir >= 0 ? 1 : -1;
  if (kind === "jog_timeline") {
    sendToDaemon({
      cmd: "send_chord",
      keys: [stepDir > 0 ? "Right" : "Left"],
      delayBeforeMs: 0,
    });
  } else if (kind === "jog_brush") {
    sendToDaemon({
      cmd: "send_chord",
      keys: [stepDir > 0 ? "]" : "["],
      delayBeforeMs: 0,
    });
  } else if (kind === "jog_zoom") {
    sendToDaemon({
      cmd: "send_chord",
      keys: ["Primary", stepDir > 0 ? "=" : "-"],
      delayBeforeMs: 0,
    });
  }
}

module.exports = {
  setExtraCapturePaths,
  setLaunchGuard,
  resolveDeepLTargetLang,
  triggerKaonaCapture,
  refreshRecentCapturesAsync,
  refreshRecentDownloadsAsync,
  hydrateDynamicSlices,
  buildDropFileSlices,
  buildMagicSelectionSlices,
  detectSelectionContextHint,
  stripTrackingParamsFromUrl,
  parseColorToRgb,
  executeAiAgentCommand,
  executeCreativeCommand,
  executeSelectionAction,
  transformSelectionText,
  executeJogStep,
};
