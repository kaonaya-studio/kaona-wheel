// Window and IPC lock-down for an Electron app whose windows only ever show
// its own local pages. Written without any dependency on Kaona Wheel: Kaona
// Capture, Flow and Files can copy this single file as is (Node built-ins
// only, Electron objects passed in). Tested in kaona-wheel/scripts/check.mts
// (section 4i).
//
//  1. No window may leave the app's own pages, open another window or embed a
//     webview: the preload API must never be reachable from a foreign document.
//  2. Second line of defence: every IPC handler refuses a caller that is not
//     one of the app's own pages.
//  3. Every BrowserWindow gets the same locked webPreferences.
//
// Usage, in the main process, BEFORE any ipcMain.handle / ipcMain.on and before
// the first window:
//
//   const { app, ipcMain, BrowserWindow } = require("electron");
//   const sec = require("./window-security.cjs");
//   const isAppPageUrl = sec.createAppPageMatcher({
//     isDev,                                   // true only for a source checkout with the dev server
//     devOrigin: "http://127.0.0.1:5173",
//     indexHtmlPath: [path.join(__dirname, "../dist/index.html"), path.join(__dirname, "../dist/overlay.html")],
//   });
//   sec.installNavigationGuards(app, isAppPageUrl);
//   sec.installIpcSenderGuard(ipcMain, isAppPageUrl);
//   new BrowserWindow({ ..., webPreferences: sec.secureWebPreferences(path.join(__dirname, "preload.cjs")) });
//
// What it does not do: the Content-Security-Policy of the pages (set it in the
// HTML or with session.webRequest), Electron fuses, nor validating the
// arguments each handler receives.

const path = require("node:path");
const { fileURLToPath } = require("node:url");

const WINDOW_SECURITY_VERSION = "1.1.0";

/**
 * Returns isAppPageUrl(rawUrl): true when rawUrl is one of this application's
 * own pages: the dev server origin in development, else exactly one of the
 * built HTML files (query string and hash ignored).
 * @param {{ isDev: boolean, devOrigin?: string, indexHtmlPath: string | string[], platform?: string }} opts
 */
function createAppPageMatcher({ isDev, devOrigin, indexHtmlPath, platform = process.platform }) {
  const list = (Array.isArray(indexHtmlPath) ? indexHtmlPath : [indexHtmlPath]).filter(Boolean);
  if (list.length === 0) throw new Error("createAppPageMatcher: indexHtmlPath is required");
  const norm = (p) => (platform === "win32" ? path.resolve(p).toLowerCase() : path.resolve(p));
  const allowed = new Set(list.map(norm));
  return function isAppPageUrl(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || ""));
      if (isDev) return Boolean(devOrigin) && parsed.origin === devOrigin;
      if (parsed.protocol !== "file:") return false;
      return allowed.has(norm(fileURLToPath(parsed)));
    } catch {
      return false;
    }
  };
}

/** Blocks navigation, redirects, webviews and new windows away from the app's pages. */
function installNavigationGuards(app, isAppPageUrl) {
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
}

const GUARDED = Symbol.for("kaona.windowSecurity.ipcGuarded");

/**
 * Wraps ipcMain.handle / ipcMain.on in place, so every handler registered
 * afterwards (in any module) refuses an untrusted caller: handle() throws,
 * on() ignores the message. Calling it twice does not wrap twice. Returns the
 * sender check.
 */
function installIpcSenderGuard(ipcMain, isAppPageUrl) {
  function isTrustedIpcSender(event) {
    try {
      const frame = event.senderFrame;
      return isAppPageUrl(frame ? frame.url : event.sender.getURL());
    } catch {
      return false;
    }
  }
  if (ipcMain[GUARDED]) return isTrustedIpcSender;
  const rawHandle = ipcMain.handle.bind(ipcMain);
  const rawOn = ipcMain.on.bind(ipcMain);
  ipcMain.handle = (channel, listener) =>
    rawHandle(channel, (event, ...args) => {
      if (!isTrustedIpcSender(event)) throw new Error("Untrusted IPC sender");
      return listener(event, ...args);
    });
  ipcMain.on = (channel, listener) =>
    rawOn(channel, (event, ...args) => {
      if (!isTrustedIpcSender(event)) return;
      listener(event, ...args);
    });
  Object.defineProperty(ipcMain, GUARDED, { value: true });
  return isTrustedIpcSender;
}

/**
 * webPreferences for every window: preload with context isolation, renderer
 * sandbox, no Node.js and no webview tag. `extra` may add options (for
 * example backgroundThrottling) but cannot relax these four.
 */
function secureWebPreferences(preloadPath, extra = {}) {
  return {
    ...extra,
    preload: preloadPath,
    contextIsolation: true,
    nodeIntegration: false,
    sandbox: true,
    webviewTag: false,
  };
}

module.exports = {
  WINDOW_SECURITY_VERSION,
  createAppPageMatcher,
  installNavigationGuards,
  installIpcSenderGuard,
  secureWebPreferences,
};
