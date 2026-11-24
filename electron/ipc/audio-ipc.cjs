// IPC of the audio controls: system volume and mute, devices, per-app volume.
// Every value coming from the window is clamped or whitelisted before it
// reaches the native daemon.

/**
 * @param {object} ipcMain  the guarded ipcMain (see window-security.cjs)
 * @param {object} deps
 * @param {(cmd: object) => boolean} deps.sendToDaemon
 * @param {(cmd: object, timeoutMs: number) => Promise<any>} deps.requestFromDaemon
 * @param {object} deps.liveState  shared state (audio, audioDevices, audioSessions, lastForeground)
 */
function registerAudioIpc(ipcMain, { sendToDaemon, requestFromDaemon, liveState }) {
  const DAEMON_TIMEOUT_MS = 900;
  const clampPct = (v) => Math.max(0, Math.min(100, Math.round(v)));

  ipcMain.on("audio:setVolume", (_e, volume) => {
    const n = Number(volume);
    if (!Number.isFinite(n)) return;
    const v = clampPct(n);
    liveState.audio.volume = v;
    sendToDaemon({ cmd: "set_volume", volume: v });
  });

  ipcMain.handle("audio:toggleMute", () => {
    sendToDaemon({ cmd: "toggle_mute" });
    return { ok: true };
  });

  ipcMain.handle("audio:toggleMicMute", () => {
    sendToDaemon({ cmd: "toggle_mic_mute" });
    return { ok: true };
  });

  ipcMain.handle("audio:listDevices", async () => {
    const resp = await requestFromDaemon({ cmd: "list_audio_devices" }, DAEMON_TIMEOUT_MS);
    if (resp && (Array.isArray(resp.outputs) || Array.isArray(resp.inputs))) {
      liveState.audioDevices = {
        outputs: resp.outputs || [],
        inputs: resp.inputs || [],
      };
    }
    return liveState.audioDevices;
  });

  ipcMain.handle("audio:setDevice", async (_e, payload) => {
    const resp = await requestFromDaemon(
      {
        cmd: "set_audio_device",
        deviceId: String((payload && payload.deviceId) || "").slice(0, 400),
        flow: payload && payload.flow === "capture" ? "capture" : "render",
      },
      DAEMON_TIMEOUT_MS
    );
    return { ok: !!(resp && resp.ok !== false) };
  });

  ipcMain.handle("audio:cycleDevice", async (_e, flow) => {
    const resp = await requestFromDaemon(
      { cmd: "cycle_audio_device", flow: flow === "capture" ? "capture" : "render" },
      DAEMON_TIMEOUT_MS
    );
    const sw = resp && resp.switched;
    return { ok: !!(sw && sw.ok !== false), name: sw && sw.name };
  });

  ipcMain.handle("audio:listSessions", async () => {
    const resp = await requestFromDaemon({ cmd: "list_audio_sessions" }, DAEMON_TIMEOUT_MS);
    if (resp && Array.isArray(resp.sessions)) {
      liveState.audioSessions = resp.sessions;
    }
    return liveState.audioSessions;
  });

  // Volume of one app (by pid, else exe name); the foreground app by default.
  ipcMain.handle("audio:setAppVolume", async (_e, payload = {}) => {
    const p = payload && typeof payload === "object" ? payload : {};
    const fg = liveState.lastForeground || {};
    const pid = typeof p.pid === "number" && Number.isFinite(p.pid) ? p.pid : Number(fg.pid) || 0;
    const exeName = String(p.exeName || fg.exeName || "").slice(0, 260);
    const resp = await requestFromDaemon(
      {
        cmd: "set_app_volume",
        pid,
        exeName,
        ...(typeof p.volume === "number" && Number.isFinite(p.volume) ? { volume: clampPct(p.volume) } : {}),
        ...(p.toggleMute ? { toggleMute: true } : {}),
        ...(typeof p.delta === "number" && Number.isFinite(p.delta) ? { delta: Math.max(-100, Math.min(100, Math.round(p.delta))) } : {}),
      },
      DAEMON_TIMEOUT_MS
    );
    return {
      ok: !!(resp && resp.ok !== false),
      volume: resp ? resp.volume : undefined,
      muted: resp ? resp.muted : undefined,
    };
  });
}

module.exports = { registerAudioIpc };
