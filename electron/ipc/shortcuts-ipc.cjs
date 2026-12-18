// Global shortcuts the user adds from the Studio (right-click > Add a shortcut). The renderer owns the
// list; this registers each accelerator and says when the system or another app already holds it.

const ID_PATTERN = /^[a-z0-9_.-]{1,64}$/i;
const ACCEL_PATTERN = /^[A-Za-z0-9+]{1,60}$/;

/**
 * @param {object} ipcMain  the guarded ipcMain
 * @param {object} deps
 * @param {{register: Function, unregister: Function, isRegistered: Function}} deps.globalShortcut
 * @param {(id: string) => void} deps.onFired  tells the Studio which shortcut was pressed
 */
function registerShortcutsIpc(ipcMain, { globalShortcut, onFired }) {
  /** id -> accelerator currently registered */
  const registered = new Map();

  function drop(id) {
    const acc = registered.get(id);
    if (acc) {
      try {
        globalShortcut.unregister(acc);
      } catch {
        /* already gone */
      }
      registered.delete(id);
    }
  }

  function set(id, accelerator) {
    if (typeof id !== "string" || !ID_PATTERN.test(id)) return { ok: false, reason: "invalid" };
    drop(id);
    if (!accelerator) return { ok: true };
    if (typeof accelerator !== "string" || !ACCEL_PATTERN.test(accelerator)) return { ok: false, reason: "invalid" };
    for (const [otherId, acc] of registered) {
      if (acc.toLowerCase() === accelerator.toLowerCase() && otherId !== id) return { ok: false, reason: "taken" };
    }
    let ok = false;
    try {
      ok = globalShortcut.register(accelerator, () => onFired(id)) !== false && globalShortcut.isRegistered(accelerator);
    } catch {
      ok = false;
    }
    if (!ok) return { ok: false, reason: "taken" };
    registered.set(id, accelerator);
    return { ok: true };
  }

  ipcMain.handle("shortcuts:setGlobal", (_e, id, accelerator) => set(id, accelerator));

  // At startup the renderer sends its whole list: ids it no longer has are released, the others report.
  ipcMain.handle("shortcuts:syncGlobal", (_e, entries) => {
    const list = Array.isArray(entries) ? entries.slice(0, 64) : [];
    const keep = new Set(list.map((x) => x && x.id));
    for (const id of [...registered.keys()]) if (!keep.has(id)) drop(id);
    const results = {};
    for (const x of list) {
      if (x && typeof x.id === "string") results[x.id] = set(x.id, x.accelerator);
    }
    return results;
  });
}

module.exports = { registerShortcutsIpc };
