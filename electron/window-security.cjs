// Window and IPC lock-down for an Electron app whose windows only ever show
// its own local page. Written without any dependency on Kaona Wheel, so other
// Kaona apps can reuse it, and loadable from scripts/check.mts.
//
//  1. No window may leave the app's own page, open another window or embed a
//     webview: the preload API must never be reachable from a foreign document.
//  2. Second line of defence: every IPC handler refuses a caller that is not
//     the app's own page.
//  3. Every BrowserWindow gets the same locked webPreferences.

const path = require("node:path");
const { fileURLToPath } = require("node:url");

/**
 * Returns isAppPageUrl(rawUrl): true when rawUrl is this application's own page,
 * the dev server origin in development, else exactly the built index.html.
 */
function createAppPageMatcher({ isDev, devOrigin, indexHtmlPath, platform = process.platform }) {
  const expected = path.resolve(indexHtmlPath);
  return function isAppPageUrl(rawUrl) {
    try {
      const parsed = new URL(String(rawUrl || ""));
      if (isDev) return parsed.origin === devOrigin;
      if (parsed.protocol !== "file:") return false;
      const actual = path.resolve(fileURLToPath(parsed));
      return platform === "win32" ? actual.toLowerCase() === expected.toLowerCase() : actual === expected;
    } catch {
      return false;
    }
  };
}

/** Blocks navigation, redirects, webviews and new windows away from the app's page. */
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

/**
 * Wraps ipcMain.handle / ipcMain.on in place, so every handler registered
 * afterwards (in any module) refuses an untrusted caller: handle() throws,
 * on() ignores the message. Returns the sender check.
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
  createAppPageMatcher,
  installNavigationGuards,
  installIpcSenderGuard,
  secureWebPreferences,
};
