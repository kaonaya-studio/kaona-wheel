// IPC of the Kaona ID account and Cloud sync (kaona-sync.cjs). Every call
// answers cleanly while sync is not initialized yet (it starts ~1 s after launch).

const NOT_READY = { ok: false, error: "Sync non initialisé" };

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {{ getSync: () => any }} deps  current kaona-sync instance, or null
 */
function registerAccountIpc(ipcMain, { getSync }) {
  const withSync = (fn, fallback = NOT_READY) => (...args) => {
    const sync = getSync();
    return sync ? fn(sync, ...args) : fallback;
  };

  ipcMain.handle(
    "kaonaAccount:getState",
    withSync((s) => s.getState(), { signedIn: false, user: null, autoSync: true, syncing: false, lastSyncAt: null })
  );
  ipcMain.handle("kaonaAccount:requestMagicLink", withSync((s, _e, email) => s.requestMagicLink(email)));
  ipcMain.handle(
    "kaonaAccount:verifyCode",
    withSync((s, _e, payload) => s.verifyMagicCode(payload && payload.email, payload && payload.code))
  );
  ipcMain.handle("kaonaAccount:startDevicePairing", withSync((s) => s.startDevicePairing()));
  ipcMain.handle("kaonaAccount:pollDevicePairing", withSync((s) => s.pollDevicePairing()));
  ipcMain.handle("kaonaAccount:signOut", withSync((s) => s.signOut(), { ok: true }));
  // The user agreed, in the app, to sync this device (see kaona-sync.cjs).
  ipcMain.handle("kaonaAccount:grantConsent", withSync((s) => s.grantConsent()));
  ipcMain.handle("kaonaAccount:syncNow", withSync((s) => s.syncNow("manual")));
}

module.exports = { registerAccountIpc };
