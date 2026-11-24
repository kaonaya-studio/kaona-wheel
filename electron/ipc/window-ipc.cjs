// IPC of the Studio window's own title bar buttons (frameless window).

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {() => any} deps.getStudioWindow
 * @param {() => boolean} deps.shouldQuitOnClose  settings.closeBehavior === "quit"
 * @param {() => void} deps.quitApp
 */
function registerWindowIpc(ipcMain, { getStudioWindow, shouldQuitOnClose, quitApp }) {
  const studio = () => {
    const win = getStudioWindow();
    return win && !win.isDestroyed() ? win : null;
  };

  ipcMain.handle("win:minimize", () => {
    const win = studio();
    if (win) win.minimize();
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
