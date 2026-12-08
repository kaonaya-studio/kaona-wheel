// IPC of the Studio window's own title bar buttons (frameless window).

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {() => any} deps.getStudioWindow
 * @param {() => boolean} deps.shouldQuitOnClose  settings.closeBehavior === "quit"
 * @param {() => void} deps.quitApp
 */
function registerWindowIpc(ipcMain, { getStudioWindow, shouldQuitOnClose, quitApp, minimizeStudio = () => false }) {
  const studio = () => {
    const win = getStudioWindow();
    return win && !win.isDestroyed() ? win : null;
  };

  // minimizeStudio (dock-visibility.cjs): true when "Hide from the Dock" hid the window instead.
  ipcMain.handle("win:minimize", () => {
    const win = studio();
    if (!win) return;
    if (minimizeStudio(win)) return;
    win.minimize();
  });

  ipcMain.handle("win:toggleMaximize", () => {
    const win = studio();
    if (!win) return false;
    if (win.isMaximized()) win.unmaximize();
    else win.maximize();
    return win.isMaximized();
  });

  // "Close" quits the app when the user chose so, else hides the Studio (tray stays).
  ipcMain.handle("win:close", () => {
    if (shouldQuitOnClose()) {
      quitApp();
      return;
    }
    const win = studio();
    if (win) win.close();
  });

  ipcMain.handle("win:isMaximized", () => {
    const win = studio();
    return win ? win.isMaximized() : false;
  });
}

module.exports = { registerWindowIpc };
