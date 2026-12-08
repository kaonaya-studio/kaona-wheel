// IPC of macro recording and playback, and of the trigger-button capture.
//
// While a macro is being recorded the daemon records every key, passwords
// included: recording is stopped automatically after maxRecordMs (60 s).
// A macro is only played once approved when it came from an import or sync
// (approval-store.cjs).

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {(cmd: object) => boolean} deps.sendToDaemon
 * @param {(channel: string, payload: any) => void} deps.broadcast
 * @param {(fr: string, en: string) => string} deps.msgLocale
 * @param {(macro: any) => Promise<boolean>} deps.ensureMacroApproved
 * @param {(macro: any) => Promise<void>} deps.runMacro
 * @param {() => void} deps.abortJsMacro  stops the JavaScript macro player
 * @param {number} [deps.maxRecordMs]
 * @param {{ setTimeout: Function, clearTimeout: Function }} [deps.timers]  for tests
 * @returns {{ clearRecordingLimit: () => void }}  called when the daemon ends the recording itself
 */
function registerMacroIpc(ipcMain, deps) {
  const { sendToDaemon, broadcast, msgLocale } = deps;
  const maxRecordMs = deps.maxRecordMs || 60 * 1000;
  const timers = deps.timers || { setTimeout, clearTimeout };
  let recordTimer = null;

  function clearRecordingLimit() {
    if (recordTimer) {
      timers.clearTimeout(recordTimer);
      recordTimer = null;
    }
  }

  // With deps.triggerCapture (trigger-capture.cjs): answers { ok: false, reason }
  // when the daemon cannot capture (permission missing, no hook), and times out.
  const triggerCapture = deps.triggerCapture || null;
  ipcMain.handle("trigger:captureStart", () => {
    if (triggerCapture) return triggerCapture.start();
    sendToDaemon({ cmd: "capture_trigger_start" });
    return { ok: true };
  });
  ipcMain.handle("trigger:captureStop", () => {
    if (triggerCapture) return triggerCapture.stop();
    sendToDaemon({ cmd: "capture_trigger_stop" });
    return { ok: true };
  });

  ipcMain.handle("macro:recordStart", (_e, recordMoves) => {
    sendToDaemon({ cmd: "record_start", recordMoves: !!recordMoves });
    clearRecordingLimit();
    recordTimer = timers.setTimeout(() => {
      recordTimer = null;
      sendToDaemon({ cmd: "record_stop" });
      broadcast("toast:notify", {
        label: msgLocale(
          "Enregistrement de macro arrêté automatiquement après 60 secondes.",
          "Macro recording stopped automatically after 60 seconds."
        ),
        icon: "Circle",
      });
    }, maxRecordMs);
    return { ok: true, maxMs: maxRecordMs };
  });

  ipcMain.handle("macro:recordStop", () => {
    clearRecordingLimit();
    sendToDaemon({ cmd: "record_stop" });
    return { ok: true };
  });

  ipcMain.handle("macro:run", async (_e, macro) => {
    if (!(await deps.ensureMacroApproved(macro))) {
      return { ok: false, blocked: true };
    }
    await deps.runMacro(macro);
    return { ok: true };
  });

  ipcMain.handle("macro:stop", () => {
    deps.abortJsMacro();
    sendToDaemon({ cmd: "stop_macro" });
    return { ok: true };
  });

  return { clearRecordingLimit };
}

module.exports = { registerMacroIpc };
