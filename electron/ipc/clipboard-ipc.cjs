// IPC of the clipboard history (list, paste back, pin, delete, clear).
// The history itself stays in main.cjs (clipboardItems); this module reads and
// replaces it through getItems / setItems.

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {() => any[]} deps.getItems
 * @param {(items: any[]) => void} deps.setItems
 * @param {() => void} deps.persist  write the (encrypted) history file
 * @param {() => void} deps.pruneImages  delete image files no entry points to
 * @param {(channel: string, payload: any) => void} deps.broadcast
 * @param {(imagePath: string) => Promise<any>} deps.readImageFile  full-size image (NativeImage) or null
 * @param {(dataUrl: string) => any} deps.imageFromDataUrl
 * @param {(p: string) => boolean} deps.fileExists
 * @param {{ writeText: Function, writeImage: Function }} deps.clip  async clipboard (clipboard-async.cjs)
 * @param {(untilMs: number) => void} deps.suppressWatchUntil  ignore our own write in the watcher
 * @param {() => void} deps.pasteToTarget  close the wheel and paste into the window that had focus
 */
function registerClipboardIpc(ipcMain, deps) {
  const { getItems, setItems, persist, pruneImages, broadcast } = deps;

  const commit = (items, { prune = false } = {}) => {
    setItems(items);
    persist();
    if (prune) pruneImages();
    broadcast("clipboard:updated", items);
    return items;
  };

  ipcMain.handle("clipboard:list", () => getItems());

  ipcMain.handle("clipboard:paste", async (_e, id) => {
    const item = getItems().find((i) => i.id === id);
    if (!item) return { ok: false };
    deps.suppressWatchUntil(Date.now() + 900);
    if (item.kind === "image") {
      let fullImg = null;
      if (item.imagePath && deps.fileExists(item.imagePath)) {
        fullImg = (await deps.readImageFile(item.imagePath)) || null;
      }
      if (!fullImg && item.imageDataUrl) {
        fullImg = deps.imageFromDataUrl(item.imageDataUrl);
      }
      if (fullImg && !fullImg.isEmpty()) {
        await deps.clip.writeImage(fullImg);
      }
    } else if (item.text) {
      await deps.clip.writeText(item.text);
    }
    deps.pasteToTarget();
    return { ok: true };
  });

  // Pinned entries first, in their previous order.
  ipcMain.handle("clipboard:togglePin", (_e, id) => {
    const toggled = getItems().map((it) => (it.id === id ? { ...it, pinned: !it.pinned } : it));
    return commit([...toggled.filter((i) => i.pinned), ...toggled.filter((i) => !i.pinned)]);
  });

  ipcMain.handle("clipboard:delete", (_e, id) => commit(getItems().filter((it) => it.id !== id), { prune: true }));

  // "Clear" keeps pinned entries.
  ipcMain.handle("clipboard:clear", () => commit(getItems().filter((it) => it.pinned), { prune: true }));
}

module.exports = { registerClipboardIpc };
