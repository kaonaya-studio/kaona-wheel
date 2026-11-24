// Options of Kaona Wheel's three windows (overlay, Studio, drop shelf), their
// icon and how they load the app page. Pure functions: main.cjs keeps the
// window objects themselves, this module only says how they are built, so the
// security-relevant parts can be tested without Electron.

const path = require("node:path");
const nodeFs = require("node:fs");
const { secureWebPreferences } = require("./window-security.cjs");

/** .ico on Windows when present, else the PNG; packaged copy first, then the source checkout. */
function getWindowIconPath({ resourcesPath = "", rootDir, moduleDir, platform = process.platform, fs = nodeFs }) {
  const unpackedBuild = path.join(resourcesPath || "", "app.asar.unpacked", "build");
  const icoCandidates = [path.join(unpackedBuild, "icon.ico"), path.join(rootDir, "build", "icon.ico")];
  const pngCandidates = [
    path.join(unpackedBuild, "icon.png"),
    path.join(rootDir, "build", "icon.png"),
    path.join(moduleDir, "icon.png"),
  ];
  if (platform === "win32") {
    const foundIco = icoCandidates.find((p) => p && fs.existsSync(p));
    if (foundIco) return foundIco;
  }
  const foundPng = pngCandidates.find((p) => p && fs.existsSync(p));
  return foundPng || path.join(moduleDir, "icon.png");
}

/** Dev server in development, else the built index.html; `?window=` picks the view. */
function loadWindowView(win, winMode, { isDev, devOrigin, indexHtmlPath }) {
  if (isDev) {
    return win.loadURL(`${devOrigin}/?window=${encodeURIComponent(winMode)}`);
  }
  return win.loadFile(indexHtmlPath, { query: { window: winMode } });
}

/** Full-screen, click-through, always-on-top transparent overlay that draws the wheel. */
function overlayWindowOptions(bounds, preloadPath) {
  return {
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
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
    // The overlay must answer instantly even when hidden.
    webPreferences: secureWebPreferences(preloadPath, { backgroundThrottling: false }),
  };
}

/** Studio (settings) window: native traffic lights on macOS, frameless elsewhere. */
function studioWindowOptions({ platform = process.platform, iconPath, preloadPath }) {
  return {
    width: 1300,
    height: 840,
    minWidth: 1060,
    minHeight: 680,
    ...(platform === "darwin"
      ? { titleBarStyle: "hiddenInset", trafficLightPosition: { x: 14, y: 14 } }
      : { frame: false }),
    minimizable: true,
    maximizable: true,
    backgroundColor: "#0b0c10",
    icon: iconPath,
    show: true,
    webPreferences: secureWebPreferences(preloadPath),
  };
}

/** Floating drop shelf (Dropover style), positioned by the caller. */
function shelfWindowOptions(bounds, preloadPath) {
  return {
    ...bounds,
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
    webPreferences: secureWebPreferences(preloadPath),
  };
}

module.exports = {
  getWindowIconPath,
  loadWindowView,
  overlayWindowOptions,
  studioWindowOptions,
  shelfWindowOptions,
};
