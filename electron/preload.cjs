const { contextBridge, ipcRenderer, webUtils } = require("electron");

contextBridge.exposeInMainWorld("kaonaWheel", {
  isElectron: true,
  platform: process.platform,
  getPathsForDroppedFiles: (files) =>
    Array.isArray(files)
      ? files
          .map((f) => {
            try {
              return webUtils && typeof webUtils.getPathForFile === "function"
                ? webUtils.getPathForFile(f)
                : (f && f.path) || "";
            } catch {
              return (f && f.path) || "";
            }
          })
          .filter(Boolean)
      : [],

  // Window controls (Studio)
  minimizeWindow: () => ipcRenderer.invoke("win:minimize"),
  toggleMaximizeWindow: () => ipcRenderer.invoke("win:toggleMaximize"),
  closeWindow: () => ipcRenderer.invoke("win:close"),
  isWindowMaximized: () => ipcRenderer.invoke("win:isMaximized"),
  // Resize handles drawn by the page (the Windows Studio window is transparent).
  resizeWindowBegin: (edge, x, y) => ipcRenderer.send("win:resizeBegin", edge, x, y),
  resizeWindowMove: (x, y) => ipcRenderer.send("win:resizeMove", x, y),
  resizeWindowEnd: () => ipcRenderer.send("win:resizeEnd"),
  setGlobalShortcut: (id, accelerator) => ipcRenderer.invoke("shortcuts:setGlobal", id, accelerator),
  syncGlobalShortcuts: (entries) => ipcRenderer.invoke("shortcuts:syncGlobal", entries),
  openStudio: (tab) => ipcRenderer.invoke("studio:open", tab),
  openStudioAtSlice: (payload) => ipcRenderer.invoke("studio:openSliceEditor", payload),

  // State & Config
  getBootstrap: () => ipcRenderer.invoke("wheel:getBootstrap"),
  saveConfig: (nextConfig) => ipcRenderer.invoke("wheel:saveConfig", nextConfig),
  exportConfigFile: () => ipcRenderer.invoke("wheel:exportConfig"),
  importConfigFile: () => ipcRenderer.invoke("wheel:importConfig"),
  resetDefaultConfig: () => ipcRenderer.invoke("wheel:resetDefaults"),

  // Overlay lifecycle & interactivity
  setOverlayState: (payload) => ipcRenderer.send("overlay:setState", payload),
  setOverlayInteractive: (interactive, focusableInput) =>
    ipcRenderer.send("overlay:setInteractive", { interactive, focusableInput }),
  triggerTestOverlay: () => ipcRenderer.invoke("overlay:testOpen"),

  // Action Execution
  executeAction: (action, context) => ipcRenderer.invoke("wheel:executeAction", action, context),
  setSystemVolume: (volume) => ipcRenderer.send("audio:setVolume", volume),
  toggleSystemMute: () => ipcRenderer.invoke("audio:toggleMute"),
  toggleMicMute: () => ipcRenderer.invoke("audio:toggleMicMute"),
  listAudioDevices: () => ipcRenderer.invoke("audio:listDevices"),
  setAudioDevice: (deviceId, flow) => ipcRenderer.invoke("audio:setDevice", { deviceId, flow }),
  cycleAudioDevice: (flow) => ipcRenderer.invoke("audio:cycleDevice", flow),
  listBluetoothDevices: () => ipcRenderer.invoke("bluetooth:listDevices"),
  connectBluetoothDevice: (payload) => ipcRenderer.invoke("bluetooth:connectDevice", payload),
  listAudioSessions: () => ipcRenderer.invoke("audio:listSessions"),
  setAppVolume: (payload) => ipcRenderer.invoke("audio:setAppVolume", payload),
  jogStep: (kind, dir) => ipcRenderer.send("wheel:jogStep", { kind, dir }),
  setLogiLinuxDpi: (dpi) => ipcRenderer.invoke("logi:setLinuxDpi", dpi),
  setMouseDpiPreset: (presetId) => ipcRenderer.invoke("mouse:setDpiPreset", presetId),
  setCustomMouseDpi: (payload) => ipcRenderer.invoke("mouse:setCustomDpi", payload),
  cycleMouseDpiPreset: () => ipcRenderer.invoke("mouse:cycleDpiPreset"),
  setScreenBrightness: (brightness) => ipcRenderer.send("display:setBrightness", brightness),
  mediaControl: (cmd) => ipcRenderer.invoke("media:control", cmd),
  snapTargetWindow: (mode) => ipcRenderer.invoke("window:snap", mode),
  pickScreenColor: (format, coords) => ipcRenderer.invoke("color:pick", format, coords),

  // Logi Options+ & Kaona Speech Deep Integration
  inspectLogiOptions: () => ipcRenderer.invoke("logi:inspect"),
  applyLogiSync: () => ipcRenderer.invoke("logi:applySync"),
  emitLogiBindKey: (key, seconds) => ipcRenderer.invoke("logi:emitBindKey", { key, seconds }),

  // Trigger capture & Macro recording
  startTriggerCapture: () => ipcRenderer.invoke("trigger:captureStart"),
  stopTriggerCapture: () => ipcRenderer.invoke("trigger:captureStop"),
  startMacroRecording: (recordMoves) => ipcRenderer.invoke("macro:recordStart", recordMoves),
  stopMacroRecording: () => ipcRenderer.invoke("macro:recordStop"),
  runMacro: (macro) => ipcRenderer.invoke("macro:run", macro),
  stopMacro: () => ipcRenderer.invoke("macro:stop"),

  // Installed Apps, Dialogs & Kaona Ecosystem Bridge
  listInstalledApps: (forceRefresh) => ipcRenderer.invoke("apps:listInstalled", forceRefresh),
  pickFileOrFolder: (mode) => ipcRenderer.invoke("dialog:pickPath", mode),
  getKaonaEcosystemApps: () => ipcRenderer.invoke("kaona:listEcosystem"),
  launchKaonaApp: (appId) => ipcRenderer.invoke("kaona:launchApp", appId),

  // Clipboard & Scratchpad
  getClipboardHistory: () => ipcRenderer.invoke("clipboard:list"),
  pasteClipboardItem: (id) => ipcRenderer.invoke("clipboard:paste", id),
  togglePinClipboardItem: (id) => ipcRenderer.invoke("clipboard:togglePin", id),
  deleteClipboardItem: (id) => ipcRenderer.invoke("clipboard:delete", id),
  clearClipboardHistory: () => ipcRenderer.invoke("clipboard:clear"),
  saveScratchpad: (notes) => ipcRenderer.invoke("scratchpad:save", notes),

  // Startup & Application System Settings
  setLaunchAtLogin: (enabled) => ipcRenderer.invoke("system:setLaunchAtLogin", enabled),
  getAppInfo: () => ipcRenderer.invoke("system:getAppInfo"),
  checkForUpdates: () => ipcRenderer.invoke("system:checkUpdates"),
  downloadAndInstallUpdate: () => ipcRenderer.invoke("system:downloadAndInstallUpdate"),
  restartApp: () => ipcRenderer.invoke("system:restartApp"),
  relaunchAsAdmin: () => ipcRenderer.invoke("system:relaunchAdmin"),
  openSystemFolder: (target) => ipcRenderer.invoke("system:openFolder", target),
  toggleKeepAwake: (enabled) => ipcRenderer.invoke("system:toggleKeepAwake", enabled),
  listLocalPorts: () => ipcRenderer.invoke("system:listLocalPorts"),
  killPortProcess: (pid) => ipcRenderer.invoke("system:killPortProcess", pid),
  flushDns: () => ipcRenderer.invoke("system:flushDns"),
  getRoadmapSummary: (target) => ipcRenderer.invoke("roadmap:getSummary", target),
  addRoadmapNote: (payload) => ipcRenderer.invoke("roadmap:addNote", payload),
  triggerRoadmapDictation: () => ipcRenderer.invoke("roadmap:triggerDictation"),
  getLocalSendState: () => ipcRenderer.invoke("localsend:getState"),
  sendFileViaLocalSend: (payload) => ipcRenderer.invoke("localsend:sendFile", payload),
  shelfAction: (payload) => ipcRenderer.invoke("localsend:shelfAction", payload),
  getPomodoroState: () => ipcRenderer.invoke("pomodoro:getState"),
  controlPomodoro: (payload) => ipcRenderer.invoke("pomodoro:control", payload),
  submitBugReport: (payload) => ipcRenderer.invoke("bug:submit", payload),
  getDropSlicesForFiles: (filePaths) => ipcRenderer.invoke("drop:getSlices", filePaths),
  captureActiveSelection: () => ipcRenderer.invoke("selection:captureActive"),

  // Floating Drop Shelf (v2.4.0)
  getShelfState: () => ipcRenderer.invoke("shelf:getState"),
  openDropShelf: () => ipcRenderer.invoke("shelf:open"),
  closeDropShelf: () => ipcRenderer.invoke("shelf:close"),
  setShelfCollapsed: (collapsed) => ipcRenderer.invoke("shelf:setCollapsed", collapsed),
  addFilesToShelf: (filePaths) => ipcRenderer.invoke("shelf:addFiles", filePaths),
  removeShelfFile: (filePath) => ipcRenderer.invoke("shelf:removeFile", filePath),
  clearDropShelf: () => ipcRenderer.invoke("shelf:clear"),
  startShelfNativeDrag: (filePaths) => ipcRenderer.send("shelf:startDrag", filePaths),

  // OS Permissions, Open Windows Target Picker & Single-Profile Export/Import (v2.4.0)
  checkOsPermissions: () => ipcRenderer.invoke("system:checkPermissions"),
  requestOsPermission: (kind) => ipcRenderer.invoke("system:requestPermission", kind),
  listOpenWindows: () => ipcRenderer.invoke("window:listOpen"),
  exportSingleProfile: (profileId) => ipcRenderer.invoke("profile:exportSingle", profileId),
  importSingleProfile: () => ipcRenderer.invoke("profile:importSingle"),

  // Kaona ID Cloud Sync
  getKaonaAccountState: () => ipcRenderer.invoke("kaonaAccount:getState"),
  requestKaonaMagicLink: (email) => ipcRenderer.invoke("kaonaAccount:requestMagicLink", email),
  verifyKaonaMagicCode: (payload) => ipcRenderer.invoke("kaonaAccount:verifyCode", payload),
  startKaonaBrowserSignIn: (locale) => ipcRenderer.invoke("kaonaAccount:startBrowserSignIn", locale),
  cancelKaonaBrowserSignIn: () => ipcRenderer.invoke("kaonaAccount:cancelBrowserSignIn"),
  reopenKaonaBrowserSignIn: () => ipcRenderer.invoke("kaonaAccount:reopenBrowserSignIn"),
  signOutKaonaAccount: () => ipcRenderer.invoke("kaonaAccount:signOut"),
  syncKaonaCloudNow: () => ipcRenderer.invoke("kaonaAccount:syncNow"),
  grantKaonaSyncConsent: () => ipcRenderer.invoke("kaonaAccount:grantConsent"),
  refreshKaonaAccountRole: () => ipcRenderer.invoke("kaonaAccount:refreshRole"),

  // Event subscriptions (returning unsubscribe function)
  onEvent: (channel, listener) => {
    const allowed = new Set([
      "overlay:open",
      "overlay:openTool",
      "overlay:dragFilesDetected",
      "overlay:dragDropRelease",
      "overlay:selectionDetected",
      "overlay:triggerUp",
      "overlay:wheelClick",
      "overlay:mouseMove",
      "overlay:wheelV",
      "overlay:wheelH",
      "overlay:wheelKey",
      "overlay:cancel",
      "config:updated",
      "audio:updated",
      "audio:devicesUpdated",
      "audio:sessionsUpdated",
      "brightness:updated",
      "sunset:state",
      "media:updated",
      "macro:state",
      "macro:recordStep",
      "macro:recordStopped",
      "trigger:captured",
      "trigger:captureEnded",
      "shortcut:fired",
      "clipboard:updated",
      "color:picked",
      "logi:updated",
      "logi:bindCountdown",
      "studio:navigate",
      "studio:focusSlice",
      "win:maximizedChanged",
      "system:keepAwake",
      "selection:stats",
      "pomodoro:state",
      "kaonaAccount:updated",
      "shelf:updated",
      "toast:notify",
      "update:progress",
      "update:available",
    ]);
    if (!allowed.has(channel)) return () => {};
    const wrapped = (_event, payload) => listener(payload);
    ipcRenderer.on(channel, wrapped);
    return () => ipcRenderer.removeListener(channel, wrapped);
  },
});
