// IPC of the floating drop shelf (Dropover style) and of the file-drop wheel.
// The shelf window and its file list stay in main.cjs; this module reads and
// changes them through the injected functions.

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {() => object} deps.buildState
 * @param {(opts: { autoShow: boolean }) => object} deps.openOrUpdate
 * @param {() => void} deps.closeWindow
 * @param {(collapsed: boolean) => void} deps.setCollapsed
 * @param {(paths: string[]) => object} deps.addPaths
 * @param {() => string[]} deps.getFiles
 * @param {(files: string[]) => void} deps.setFiles
 * @param {() => boolean} deps.isWindowVisible
 * @param {(paths: string[]) => any} deps.buildDropSlices
 * @param {(p: string) => boolean} deps.fileExists
 * @param {(p: string) => any} deps.getDragIcon
 * @param {(msg: string, err: unknown) => void} [deps.logError]
 */
function registerShelfIpc(ipcMain, deps) {
  const refresh = () => deps.openOrUpdate({ autoShow: deps.isWindowVisible() });

  ipcMain.handle("drop:getSlices", (_e, filePaths) => deps.buildDropSlices(Array.isArray(filePaths) ? filePaths : []));

  ipcMain.handle("shelf:getState", () => deps.buildState());
  ipcMain.handle("shelf:open", () => {
    deps.setCollapsed(false);
    return deps.openOrUpdate({ autoShow: true });
  });
  ipcMain.handle("shelf:close", () => {
    deps.closeWindow();
    return { ok: true };
  });
  ipcMain.handle("shelf:setCollapsed", (_e, collapsed) => {
    deps.setCollapsed(!!collapsed);
    return deps.openOrUpdate({ autoShow: true });
  });
  ipcMain.handle("shelf:addFiles", (_e, filePaths) => deps.addPaths(Array.isArray(filePaths) ? filePaths : []));
  ipcMain.handle("shelf:removeFile", (_e, filePath) => {
    const files = deps.getFiles();
    if (Array.isArray(files)) deps.setFiles(files.filter((f) => f !== filePath));
    return refresh();
  });
  ipcMain.handle("shelf:clear", () => {
    deps.setFiles([]);
    return refresh();
  });

  // Drag files out of the shelf into another app: existing files only.
  ipcMain.on("shelf:startDrag", (event, rawPaths) => {
    try {
      const list = Array.isArray(rawPaths) ? rawPaths : [rawPaths];
      const valid = list.map((p) => String(p || "").trim()).filter((p) => p && deps.fileExists(p));
      if (valid.length === 0) return;
      event.sender.startDrag({ file: valid[0], files: valid, icon: deps.getDragIcon(valid[0]) });
    } catch (err) {
      (deps.logError || console.error)("[Kaona Wheel] shelf:startDrag error:", err);
    }
  });
}

module.exports = { registerShelfIpc };
