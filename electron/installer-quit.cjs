// Clean stop asked by the Windows installer / uninstaller.
// The setup never kills a process: it drops a "quit-request" file in the data
// folder, the running app sees it and quits by itself (pending writes flushed,
// wheel-hook stopped), then the setup waits until the executables are free.
const fs = require("node:fs");
const path = require("node:path");

const QUIT_REQUEST_FILE = "quit-request";

/**
 * Watches `dataDir` for the installer's quit request and calls `onQuit` once.
 * A request left over from an earlier setup run is removed first, so a fresh
 * launch never quits on a stale file. Returns the watcher (or null).
 */
function watchInstallerQuitRequest({ dataDir, onQuit, platform = process.platform }) {
  if (platform !== "win32" || !dataDir || typeof onQuit !== "function") return null;
  const requestPath = path.join(dataDir, QUIT_REQUEST_FILE);
  try {
    fs.rmSync(requestPath, { force: true });
  } catch {}
  let fired = false;
  try {
    const watcher = fs.watch(dataDir, (_eventType, filename) => {
      if (fired || String(filename || "") !== QUIT_REQUEST_FILE) return;
      if (!fs.existsSync(requestPath)) return;
      fired = true;
      onQuit();
    });
    // An unreadable folder must never surface as an error dialog.
    watcher.on("error", () => {
      try {
        watcher.close();
      } catch {}
    });
    return watcher;
  } catch {
    return null;
  }
}

module.exports = { watchInstallerQuitRequest, QUIT_REQUEST_FILE };
