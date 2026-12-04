// IPC of the system tools (system:*): launch at login, restart, relaunch as
// administrator, folders, keep awake, local ports, DNS cache, OS permissions.
// Everything that touches the OS is injected, so the guards below (which PID may
// be killed, which folder may be opened) can be tested without side effects.

/**
 * A PID may be killed only if it is a regular process (not System/Idle, not this
 * app), was shown in the last ports list, and still listens on a port now.
 * @returns {string|null} a reason to refuse, or null when allowed
 */
function refusePortKill(numPid, { ownPid, listedPids, freshPorts, msgLocale }) {
  if (!Number.isInteger(numPid) || numPid <= 4 || numPid === ownPid) return "PID protégé";
  if (!listedPids.has(numPid)) {
    return msgLocale("Processus absent de la liste des ports.", "Process not in the ports list.");
  }
  if (freshPorts === undefined) return null;
  if (!(freshPorts || []).some((p) => Number(p.pid) === numPid)) {
    return msgLocale("Ce processus n'écoute plus sur aucun port.", "This process no longer listens on a port.");
  }
  return null;
}

const errText = (err) => String(err && err.message ? err.message : err);

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {string} deps.platform  process.platform
 * @param {number} deps.ownPid  process.pid
 * @param {(enabled: boolean) => void} deps.setLaunchAtStartup
 * @param {() => boolean} deps.getLaunchAtStartup
 * @param {() => void} deps.performCleanRelaunch
 * @param {() => boolean} deps.isAdmin
 * @param {() => Promise<string|null>} [deps.elevatedRelaunchRefusal]  why Administrator mode is refused (per-user install), or null
 * @param {() => Promise<void>} deps.relaunchElevated  UAC prompt; rejects when refused
 * @param {() => void} deps.exitForElevatedRelaunch  stops timers and daemon, then exits
 * @param {() => string} deps.getAppDir
 * @param {() => string} deps.getDataDir
 * @param {(dir: string) => Promise<any>} deps.openPath
 * @param {(explicit?: boolean) => boolean} deps.toggleKeepAwake
 * @param {() => Promise<{ ports?: Array<{ pid: number }> }>} deps.listLocalPorts
 * @param {(pid: number) => Promise<void>} deps.killProcess
 * @param {() => Promise<void>} deps.flushDns
 * @param {() => Promise<object>|object} deps.queryPermissions
 * @param {(kind: string) => Promise<void>} deps.requestMacPermission
 * @param {() => boolean} deps.isDaemonReady
 * @param {() => Promise<void>} deps.startDaemon  starts it and waits a little
 * @param {(fr: string, en: string) => string} deps.msgLocale
 */
function registerSystemIpc(ipcMain, deps) {
  const { msgLocale } = deps;
  // PIDs shown by the last system:listLocalPorts, the only ones that may be killed.
  let listedPids = new Set();

  ipcMain.handle("system:setLaunchAtLogin", (_e, enabled) => {
    deps.setLaunchAtStartup(!!enabled);
    return deps.getLaunchAtStartup();
  });

  ipcMain.handle("system:restartApp", () => {
    deps.performCleanRelaunch();
    return { ok: true };
  });

  ipcMain.handle("system:relaunchAdmin", async () => {
    if (deps.platform !== "win32") return { ok: false, error: "Windows only" };
    if (deps.isAdmin()) return { ok: true, alreadyAdmin: true };
    // Installed in a folder the standard account can modify: no UAC prompt at all.
    let refusal = null;
    try {
      refusal = deps.elevatedRelaunchRefusal ? await deps.elevatedRelaunchRefusal() : null;
    } catch {
      refusal = msgLocale("Mode Administrateur indisponible.", "Administrator mode unavailable.");
    }
    if (refusal) return { ok: false, blocked: true, error: refusal };
    try {
      await deps.relaunchElevated();
    } catch (err) {
      return { ok: false, canceled: true, error: errText(err) };
    }
    deps.exitForElevatedRelaunch();
    return { ok: true };
  });

  // Only two folders can be opened: the app folder or the data folder.
  ipcMain.handle("system:openFolder", (_e, target) => {
    const dir = target === "appPath" ? deps.getAppDir() : deps.getDataDir();
    Promise.resolve(deps.openPath(dir)).catch(() => {});
    return { ok: true };
  });

  ipcMain.handle("system:toggleKeepAwake", (_e, explicit) => ({ ok: true, keepAwake: deps.toggleKeepAwake(explicit) }));

  ipcMain.handle("system:listLocalPorts", async () => {
    const state = await deps.listLocalPorts();
    listedPids = new Set(((state && state.ports) || []).map((p) => Number(p.pid)).filter(Boolean));
    return state;
  });

  ipcMain.handle("system:killPortProcess", async (_e, pid) => {
    const numPid = Number(pid);
    const ctx = { ownPid: deps.ownPid, listedPids, msgLocale };
    let reason = refusePortKill(numPid, ctx);
    if (reason) return { ok: false, error: reason };
    const fresh = await deps.listLocalPorts();
    reason = refusePortKill(numPid, { ...ctx, freshPorts: (fresh && fresh.ports) || [] });
    if (reason) return { ok: false, error: reason };
    try {
      await deps.killProcess(numPid);
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  ipcMain.handle("system:flushDns", async () => {
    try {
      await deps.flushDns();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: errText(err) };
    }
  });

  ipcMain.handle("system:checkPermissions", () => deps.queryPermissions());

  ipcMain.handle("system:requestPermission", async (_e, kind) => {
    if (deps.platform === "darwin") {
      try {
        await deps.requestMacPermission(kind === "screen" ? "screen" : "accessibility");
      } catch {}
    } else if (deps.platform === "win32" && !deps.isDaemonReady()) {
      await deps.startDaemon();
    }
    return deps.queryPermissions();
  });
}

module.exports = { refusePortKill, registerSystemIpc };
