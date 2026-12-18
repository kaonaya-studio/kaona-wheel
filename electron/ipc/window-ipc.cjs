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

  // Resize by the page's own handles (the window is transparent on Windows, so it has no native
  // resize frame): begin keeps the bounds and the pointer position, move applies the pointer's
  // travel to the edges being dragged, end stops.
  let resize = null;
  ipcMain.on("win:resizeBegin", (_e, edge, screenX, screenY) => {
    const win = studio();
    if (!win || win.isMaximized()) return;
    if (typeof edge !== "string" || !/^(n|s|e|w|ne|nw|se|sw)$/.test(edge)) return;
    resize = { edge, x: Number(screenX) || 0, y: Number(screenY) || 0, bounds: win.getBounds() };
  });
  ipcMain.on("win:resizeMove", (_e, screenX, screenY) => {
    const win = studio();
    if (!resize || !win) return;
    const { edge, bounds: b } = resize;
    const dx = (Number(screenX) || 0) - resize.x;
    const dy = (Number(screenY) || 0) - resize.y;
    const [minW, minH] = win.getMinimumSize();
    let { x, y, width, height } = b;
    if (edge.includes("e")) width = Math.max(minW, b.width + dx);
    if (edge.includes("s")) height = Math.max(minH, b.height + dy);
    if (edge.includes("w")) {
      width = Math.max(minW, b.width - dx);
      x = b.x + (b.width - width);
    }
    if (edge.includes("n")) {
      height = Math.max(minH, b.height - dy);
      y = b.y + (b.height - height);
    }
    win.setBounds({ x, y, width, height });
  });
  ipcMain.on("win:resizeEnd", () => {
    resize = null;
  });

  ipcMain.handle("win:isMaximized", () => {
    const win = studio();
    return win ? win.isMaximized() : false;
  });
}

module.exports = { registerWindowIpc };
