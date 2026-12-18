import type {
  AppAudioSession,
  AppRuntimeInfo,
  ArcSliderKind,
  AudioDevicesState,
  AudioState,
  BluetoothDeviceInfo,
  BugReportPayload,
  BugReportResult,
  ClipboardItem,
  DropShelfState,
  EyedropperEntry,
  InstalledAppEntry,
  KaonaAccountState,
  KaonaEcosystemApp,
  KaonaWheelConfig,
  LocalSendState,
  LogiSyncSummary,
  MacroDefinition,
  MacroLiveState,
  MediaState,
  NetworkPortsState,
  OpenWindowTarget,
  OsPermissionsStatus,
  PomodoroState,
  RoadmapSummaryState,
  SelectionContextHint,
  SnapMode,
  StudioFocusSlicePayload,
  TriggerCaptureFailure,
  WheelAction,
  WheelProfile,
  WheelSlice,
} from "../types/wheel";
// Démo web (Kaona Studio) : enveloppe window.kaonaWheel avant sa lecture ci-dessous
import "../web/webDemo";

export interface BootstrapPayload {
  config: KaonaWheelConfig;
  clipboard: ClipboardItem[];
  audio: AudioState;
  audioDevices?: AudioDevicesState;
  audioSessions?: AppAudioSession[];
  brightness: number;
  media: MediaState;
  macro: MacroLiveState;
  pomodoro?: PomodoroState;
  kaonaApps: KaonaEcosystemApp[];
  kaonaAccount?: KaonaAccountState;
  logiSync?: LogiSyncSummary | null;
  platform: string;
  systemLocale?: string;
}

interface KaonaWheelAPI {
  isElectron: boolean;
  platform: string;
  getPathsForDroppedFiles: (files: File[]) => string[];
  minimizeWindow: () => Promise<void>;
  toggleMaximizeWindow: () => Promise<boolean>;
  closeWindow: () => Promise<void>;
  isWindowMaximized: () => Promise<boolean>;
  resizeWindowBegin?: (edge: string, x: number, y: number) => void;
  resizeWindowMove?: (x: number, y: number) => void;
  resizeWindowEnd?: () => void;
  setGlobalShortcut?: (id: string, accelerator: string | null) => Promise<{ ok: boolean; reason?: string }>;
  syncGlobalShortcuts?: (entries: Array<{ id: string; accelerator: string }>) => Promise<Record<string, { ok: boolean; reason?: string }>>;
  openStudio: (tab?: string) => Promise<void>;
  openStudioAtSlice: (payload: StudioFocusSlicePayload) => Promise<{ ok: boolean }>;
  getBootstrap: () => Promise<BootstrapPayload>;
  saveConfig: (cfg: KaonaWheelConfig) => Promise<KaonaWheelConfig>;
  exportConfigFile: () => Promise<{ ok: boolean; filePath?: string }>;
  importConfigFile: () => Promise<{ ok: boolean; config?: KaonaWheelConfig; error?: string }>;
  resetDefaultConfig: () => Promise<KaonaWheelConfig>;
  setOverlayState: (payload: { open: boolean; locked?: boolean; typingInTool?: boolean }) => void;
  setOverlayInteractive: (interactive: boolean, focusableInput?: boolean) => void;
  triggerTestOverlay: () => Promise<{ ok: boolean }>;
  executeAction: (
    action: WheelAction,
    context?: { coords?: { x: number; y: number } }
  ) => Promise<{ ok: boolean; entry?: EyedropperEntry }>;
  setSystemVolume: (volume: number) => void;
  toggleSystemMute: () => Promise<{ ok: boolean }> | void;
  toggleMicMute: () => Promise<{ ok: boolean }>;
  listAudioDevices: () => Promise<AudioDevicesState>;
  setAudioDevice: (deviceId: string, flow: "render" | "capture") => Promise<{ ok: boolean }>;
  cycleAudioDevice: (flow: "render" | "capture") => Promise<{ ok: boolean; name?: string }>;
  listAudioSessions: () => Promise<AppAudioSession[]>;
  setAppVolume: (payload: {
    pid?: number;
    exeName?: string;
    volume?: number;
    toggleMute?: boolean;
    delta?: number;
  }) => Promise<{ ok: boolean; volume?: number; muted?: boolean }>;
  jogStep: (kind: ArcSliderKind, dir: 1 | -1) => void;
  setLogiLinuxDpi: (dpi: number) => Promise<{ ok: boolean; dpi?: number }>;
  setMouseDpiPreset: (
    presetId: string
  ) => Promise<{ ok: boolean; preset?: { id: string; label: string; dpi: number; winSpeed?: number } }>;
  setCustomMouseDpi: (payload: {
    dpi: number;
    label?: string;
    winSpeed?: number;
  }) => Promise<{ ok: boolean; dpi?: number; winSpeed?: number; label?: string }>;
  cycleMouseDpiPreset: () => Promise<{
    ok: boolean;
    preset?: { id: string; label: string; dpi: number; winSpeed?: number };
  }>;
  setScreenBrightness: (brightness: number) => void;
  mediaControl: (cmd: "play_pause" | "next" | "prev") => Promise<{ ok: boolean }>;
  snapTargetWindow: (mode: SnapMode) => Promise<{ ok: boolean }>;
  pickScreenColor: (
    format: "HEX" | "RGB" | "OKLCH",
    coords?: { x: number; y: number }
  ) => Promise<{ ok: boolean; entry?: EyedropperEntry }>;
  inspectLogiOptions: () => Promise<LogiSyncSummary>;
  applyLogiSync: () => Promise<{ ok: boolean; config: KaonaWheelConfig; logiSync: LogiSyncSummary }>;
  emitLogiBindKey: (key?: string, seconds?: number) => Promise<{ ok: boolean; key: string; seconds: number }>;
  /** ok false: reason "permission" (macOS), "input_group" (Linux), "hook" or "daemon". */
  startTriggerCapture: () => Promise<{ ok: boolean; reason?: TriggerCaptureFailure; timeoutMs?: number }>;
  stopTriggerCapture: () => Promise<{ ok: boolean }>;
  startMacroRecording: (recordMoves: boolean) => Promise<{ ok: boolean }>;
  stopMacroRecording: () => Promise<{ ok: boolean }>;
  runMacro: (macro: MacroDefinition) => Promise<{ ok: boolean }>;
  stopMacro: () => Promise<{ ok: boolean }>;
  listInstalledApps: (forceRefresh?: boolean) => Promise<InstalledAppEntry[]>;
  pickFileOrFolder: (mode: "exe" | "file" | "folder") => Promise<string | null>;
  getKaonaEcosystemApps: () => Promise<KaonaEcosystemApp[]>;
  launchKaonaApp: (appId: string) => Promise<{ ok: boolean; mode?: string }>;
  getClipboardHistory: () => Promise<ClipboardItem[]>;
  pasteClipboardItem: (id: string) => Promise<{ ok: boolean }>;
  togglePinClipboardItem: (id: string) => Promise<ClipboardItem[]>;
  deleteClipboardItem: (id: string) => Promise<ClipboardItem[]>;
  clearClipboardHistory: () => Promise<ClipboardItem[]>;
  saveScratchpad: (content: string) => Promise<{ content: string; updatedAt: string }>;
  setLaunchAtLogin: (enabled: boolean) => Promise<boolean>;
  getAppInfo: () => Promise<AppRuntimeInfo>;
  checkForUpdates: () => Promise<AppRuntimeInfo>;
  downloadAndInstallUpdate: () => Promise<{ ok: boolean; filePath?: string; openedExternal?: boolean; error?: string }>;
  restartApp: () => Promise<{ ok: boolean }>;
  relaunchAsAdmin: () => Promise<{ ok: boolean; error?: string }>;
  openSystemFolder: (target: "userData" | "appPath") => Promise<{ ok: boolean }>;
  toggleKeepAwake: (enabled?: boolean) => Promise<{ ok: boolean; keepAwake: boolean }>;
  listLocalPorts: () => Promise<NetworkPortsState>;
  killPortProcess: (pid: number) => Promise<{ ok: boolean; error?: string }>;
  flushDns: () => Promise<{ ok: boolean; error?: string }>;
  getRoadmapSummary: (target: string) => Promise<RoadmapSummaryState>;
  addRoadmapNote: (payload: {
    target: string;
    folder: string;
    text: string;
    priority?: string;
  }) => Promise<{ ok: boolean; summary?: RoadmapSummaryState; error?: string }>;
  triggerRoadmapDictation: () => Promise<{ ok: boolean }>;
  getLocalSendState: () => Promise<LocalSendState>;
  sendFileViaLocalSend: (payload: {
    filePath?: string;
    mode: "localsend" | "scp_peer" | "pick_file" | "capture_explorer";
  }) => Promise<{ ok: boolean; filePath?: string; message?: string; error?: string; state?: LocalSendState }>;
  shelfAction: (payload: {
    op: "add_selected" | "pick_add" | "remove" | "clear" | "copy_path";
    filePath?: string;
  }) => Promise<LocalSendState>;
  getPomodoroState: () => Promise<PomodoroState>;
  controlPomodoro: (payload: {
    op: "start" | "pause" | "toggle" | "reset" | "set_duration";
    durationSec?: number;
    label?: string;
  }) => Promise<PomodoroState>;
  submitBugReport: (payload: BugReportPayload) => Promise<BugReportResult>;
  getDropSlicesForFiles: (filePaths: string[]) => Promise<WheelSlice[]>;
  captureActiveSelection: () => Promise<SelectionContextHint | null>;
  getShelfState: () => Promise<DropShelfState>;
  openDropShelf: () => Promise<DropShelfState>;
  closeDropShelf: () => Promise<{ ok: boolean }>;
  setShelfCollapsed: (collapsed: boolean) => Promise<DropShelfState>;
  addFilesToShelf: (filePaths: string[]) => Promise<DropShelfState>;
  removeShelfFile: (filePath: string) => Promise<DropShelfState>;
  clearDropShelf: () => Promise<DropShelfState>;
  startShelfNativeDrag: (filePaths: string[]) => void;
  checkOsPermissions: () => Promise<OsPermissionsStatus>;
  requestOsPermission: (kind: "accessibility" | "screen" | "input") => Promise<OsPermissionsStatus>;
  listOpenWindows: () => Promise<OpenWindowTarget[]>;
  exportSingleProfile: (profileId: string) => Promise<{ ok: boolean; filePath?: string; error?: string }>;
  importSingleProfile: () => Promise<{
    ok: boolean;
    config?: KaonaWheelConfig;
    profile?: WheelProfile;
    error?: string;
  }>;
  getKaonaAccountState: () => Promise<KaonaAccountState>;
  requestKaonaMagicLink: (email: string) => Promise<{ ok: boolean; error?: string }>;
  verifyKaonaMagicCode: (payload: {
    email: string;
    code: string;
  }) => Promise<{ ok: boolean; error?: string; state?: KaonaAccountState }>;
  startKaonaBrowserSignIn: (locale: string) => Promise<{ ok: boolean; error?: string }>;
  cancelKaonaBrowserSignIn: () => Promise<{ ok: boolean }>;
  reopenKaonaBrowserSignIn: () => Promise<{ ok: boolean }>;
  /** revoked: false when the server could not be reached to close the session. */
  signOutKaonaAccount: () => Promise<{ ok: boolean; revoked?: boolean; state?: KaonaAccountState }>;
  syncKaonaCloudNow: () => Promise<{ ok: boolean; error?: string; state?: KaonaAccountState }>;
  grantKaonaSyncConsent: () => Promise<{ ok: boolean; error?: string; state?: KaonaAccountState }>;
  /** Settings opened: asks GET /v1/auth/me for the Kaona ID role if not known yet. */
  refreshKaonaAccountRole?: () => Promise<KaonaAccountState | { ok: false; error?: string }>;
  listBluetoothDevices: () => Promise<BluetoothDeviceInfo[]>;
  connectBluetoothDevice: (payload: { deviceId?: string; deviceName?: string; setAsOutput?: boolean }) => Promise<{
    ok: boolean;
    deviceName?: string;
    outputName?: string;
    status?: string;
  }>;
  onEvent: <T = unknown>(channel: string, listener: (payload: T) => void) => () => void;
}

declare global {
  interface Window {
    kaonaWheel?: KaonaWheelAPI;
  }
}

const FALLBACK_CONFIG: KaonaWheelConfig = {
  version: "2.5.1",
  settings: {
    paused: false,
    onboardingCompleted: true,
    clipboardPrivacyGuard: true,
    clipboardPaused: false,
    language: "auto",
    theme: "glass",
    wheelSkin: "kaona_glass",
    wheelRingMode: "paged_single",
    livingCover: false,
    livingCoverReset: true,
    accentColor: "",
    soundHaptics: true,
    soundVolume: 0.35,
    launchAtStartup: false,
    keepRing2Global: true,
    manualProfileOverride: null,
    trigger: {
      kind: "key",
      mouseButton: "Mouse5",
      key: "Space",
      vk: 32,
      ctrl: false,
      alt: true,
      shift: false,
      win: false,
      label: "Alt + Space",
    },
    secondaryTrigger: {
      enabled: false,
      kind: "mouse",
      mouseButton: "Mouse5",
      vk: 125,
      key: "F14",
      ctrl: false,
      alt: false,
      shift: false,
      win: false,
      label: "Mouse 5 (Forward Thumb)",
    },
    flickEnabled: true,
    flickMaxMs: 110,
    flickMinPx: 38,
    tapToLockEnabled: true,
    tapMaxMs: 180,
    tapMaxMovePx: 20,
    wheelScale: 1.0,
    defaultColorFormat: "HEX",
  },
  profiles: [
    {
      id: "global",
      name: "Global (Par défaut)",
      icon: "Compass",
      isDefault: true,
      matchExes: [],
      matchTitles: [],
      ring1: [
        {
          id: "w1",
          label: "Volume & Audio",
          subtitle: "Arc Audio",
          icon: "Volume2",
          action: { type: "audio_mute_toggle" },
          pushPast: { mode: "arc_slider", sliderKind: "volume", label: "Volume Système" },
        },
        {
          id: "w2",
          label: "Ancrer Fenêtre",
          subtitle: "Dispositions",
          icon: "LayoutPanelLeft",
          action: { type: "window_snap", snapMode: "left" },
        },
        {
          id: "w3",
          label: "Presse-papiers",
          subtitle: "60 éléments",
          icon: "ClipboardList",
          action: { type: "tool_open", tool: "clipboard" },
        },
        {
          id: "w4",
          label: "Pipette Couleur",
          subtitle: "HEX / OKLCH",
          icon: "Pipette",
          action: { type: "color_picker", format: "HEX" },
        },
      ],
      ring2: [],
    },
  ],
  macros: [],
  scratchpad: { content: "", updatedAt: new Date().toISOString() },
  eyedropperHistory: [],
};

export const wheelBridge: KaonaWheelAPI =
  typeof window !== "undefined" && window.kaonaWheel
    ? window.kaonaWheel
    : {
        isElectron: false,
        platform: "win32",
        getPathsForDroppedFiles: () => [],
        minimizeWindow: async () => {},
        toggleMaximizeWindow: async () => false,
        closeWindow: async () => {},
        isWindowMaximized: async () => false,
        openStudio: async () => {},
        openStudioAtSlice: async () => ({ ok: true }),
        getBootstrap: async () => ({
          config: FALLBACK_CONFIG,
          clipboard: [],
          audio: { volume: 55, muted: false },
          brightness: 80,
          media: { hasSession: false, title: "", artist: "", isPlaying: false, sourceApp: "" },
          macro: { running: false, macroId: "", mode: "", iteration: 0 },
          kaonaApps: [],
          platform: "web",
          systemLocale: typeof navigator !== "undefined" ? navigator.language : "en",
        }),
        saveConfig: async (cfg) => cfg,
        exportConfigFile: async () => ({ ok: false }),
        importConfigFile: async () => ({ ok: false }),
        resetDefaultConfig: async () => FALLBACK_CONFIG,
        setOverlayState: () => {},
        setOverlayInteractive: () => {},
        triggerTestOverlay: async () => ({ ok: true }),
        executeAction: async () => ({ ok: true }),
        setSystemVolume: () => {},
        toggleSystemMute: async () => ({ ok: true }),
        toggleMicMute: async () => ({ ok: true }),
        listAudioDevices: async () => ({ outputs: [], inputs: [] }),
        setAudioDevice: async () => ({ ok: true }),
        cycleAudioDevice: async () => ({ ok: true }),
        listAudioSessions: async () => [],
        setAppVolume: async () => ({ ok: true, volume: 75, muted: false }),
        jogStep: () => {},
        setLogiLinuxDpi: async () => ({ ok: true, dpi: 1600 }),
        setMouseDpiPreset: async () => ({ ok: true }),
        setCustomMouseDpi: async (payload) => ({ ok: true, dpi: payload.dpi, label: payload.label }),
        cycleMouseDpiPreset: async () => ({ ok: true }),
        setScreenBrightness: () => {},
        mediaControl: async () => ({ ok: true }),
        snapTargetWindow: async () => ({ ok: true }),
        pickScreenColor: async () => ({ ok: false }),
        inspectLogiOptions: async () => ({
          foundLogiOptions: false,
          foundKaonaSpeech: false,
          deviceModel: "Logitech MX Master 3",
          thumbMode: "unknown",
          thumbBoundToKey: null,
          thumbGestures: null,
          otherButtons: {},
          actionRing: [],
          importedMacros: [],
          kaonaSpeechShortcuts: {
            ptt: "RightCtrl",
            pttAlt: "Ctrl+Win",
            handsfree: "Ctrl+Win+Space",
            visionAware: "Alt+!",
            commandRewrite: "Alt+:",
            quickRephrase: "Alt+;",
            pasteLast: "Shift+Alt+Z",
          },
        }),
        applyLogiSync: async () => ({
          ok: true,
          config: FALLBACK_CONFIG,
          logiSync: {
            foundLogiOptions: false,
            foundKaonaSpeech: false,
            deviceModel: "Logitech MX Master 3",
            thumbMode: "unknown",
            thumbBoundToKey: null,
            thumbGestures: null,
            otherButtons: {},
            actionRing: [],
            importedMacros: [],
            kaonaSpeechShortcuts: {
              ptt: "RightCtrl",
              pttAlt: "Ctrl+Win",
              handsfree: "Ctrl+Win+Space",
              visionAware: "Alt+!",
              commandRewrite: "Alt+:",
              quickRephrase: "Alt+;",
              pasteLast: "Shift+Alt+Z",
            },
          },
        }),
        emitLogiBindKey: async (key = "F14", seconds = 3) => ({ ok: true, key, seconds }),
        startTriggerCapture: async () => ({ ok: true }),
        stopTriggerCapture: async () => ({ ok: true }),
        startMacroRecording: async () => ({ ok: true }),
        stopMacroRecording: async () => ({ ok: true }),
        runMacro: async () => ({ ok: true }),
        stopMacro: async () => ({ ok: true }),
        listInstalledApps: async () => [],
        pickFileOrFolder: async () => null,
        getKaonaEcosystemApps: async () => [],
        launchKaonaApp: async () => ({ ok: true }),
        getClipboardHistory: async () => [],
        pasteClipboardItem: async () => ({ ok: true }),
        togglePinClipboardItem: async () => [],
        deleteClipboardItem: async () => [],
        clearClipboardHistory: async () => [],
        saveScratchpad: async (content) => ({ content, updatedAt: new Date().toISOString() }),
        setLaunchAtLogin: async (v) => v,
        getAppInfo: async () => ({
          version: "2.5.1",
          latestVersion: "2.5.1",
          upToDate: true,
          buildDate: "2026-11-13",
          platform: "win32",
          arch: "x64",
          exePath: "Kaona Wheel.exe",
          appPath: "C:\\Program Files\\Kaona Wheel",
          userDataPath: "%APPDATA%\\Kaona Wheel",
          startedAt: new Date().toISOString(),
          daemonPid: null,
          daemonReady: true,
          isAdmin: false,
        }),
        checkForUpdates: async () => ({
          version: "2.5.1",
          latestVersion: "2.5.1",
          upToDate: true,
          buildDate: "2026-11-13",
          platform: "win32",
          arch: "x64",
          exePath: "Kaona Wheel.exe",
          appPath: "C:\\Program Files\\Kaona Wheel",
          userDataPath: "%APPDATA%\\Kaona Wheel",
          startedAt: new Date().toISOString(),
          daemonPid: null,
          daemonReady: true,
          isAdmin: false,
          checkedAt: new Date().toISOString(),
        }),
        downloadAndInstallUpdate: async () => ({ ok: false, error: "Preview mode" }),
        restartApp: async () => ({ ok: true }),
        relaunchAsAdmin: async () => ({ ok: true }),
        openSystemFolder: async () => ({ ok: true }),
        toggleKeepAwake: async (enabled) => ({ ok: true, keepAwake: !!enabled }),
        listLocalPorts: async () => ({
          localIp: "127.0.0.1",
          hostname: "kaona-host",
          keepAwake: false,
          ports: [
            { port: 5189, pid: 1234, processName: "node.exe", address: "127.0.0.1" },
            { port: 18769, pid: 5678, processName: "Kaona Capture.exe", address: "127.0.0.1" },
          ],
        }),
        killPortProcess: async () => ({ ok: true }),
        flushDns: async () => ({ ok: true }),
        getRoadmapSummary: async (target) => ({
          target,
          configured: false,
          hostLabel: "",
          dashboardUrl: "",
          boards: [],
          title: "Remote Notes",
          url: "",
          folders: ["Ideas", "Backlog"],
          notes: [],
          online: false,
        }),
        addRoadmapNote: async () => ({ ok: false, error: "Not configured" }),
        triggerRoadmapDictation: async () => ({ ok: true }),
        getLocalSendState: async () => ({
          installed: false,
          exePath: "",
          scpConfigured: false,
          scpPeerLabel: "",
          devices: [],
          recentFiles: [],
          shelfFiles: [],
        }),
        sendFileViaLocalSend: async () => ({ ok: true, message: "Envoyé" }),
        shelfAction: async () => ({
          installed: true,
          exePath: "",
          devices: [],
          recentFiles: [],
          shelfFiles: [],
        }),
        getPomodoroState: async () => ({
          running: false,
          remainingSec: 25 * 60,
          totalSec: 25 * 60,
          label: "Focus 25m",
        }),
        controlPomodoro: async () => ({
          running: false,
          remainingSec: 25 * 60,
          totalSec: 25 * 60,
          label: "Focus 25m",
        }),
        submitBugReport: async () => ({ ok: true }),
        getDropSlicesForFiles: async () => [],
        captureActiveSelection: async () => null,
        getShelfState: async () => ({ files: [], collapsed: false }),
        openDropShelf: async () => ({ files: [], collapsed: false }),
        closeDropShelf: async () => ({ ok: true }),
        setShelfCollapsed: async (collapsed) => ({ files: [], collapsed }),
        addFilesToShelf: async () => ({ files: [], collapsed: false }),
        removeShelfFile: async () => ({ files: [], collapsed: false }),
        clearDropShelf: async () => ({ files: [], collapsed: false }),
        startShelfNativeDrag: () => {},
        checkOsPermissions: async () => ({
          platform: "win32",
          daemonReady: true,
          accessibilityGranted: true,
          screenCaptureGranted: true,
          inputGroupGranted: true,
          uinputWritable: true,
          hasXdotool: true,
          hasWlClipboard: true,
          hasPactl: true,
        }),
        requestOsPermission: async () => ({
          platform: "win32",
          daemonReady: true,
          accessibilityGranted: true,
          screenCaptureGranted: true,
          inputGroupGranted: true,
          uinputWritable: true,
          hasXdotool: true,
          hasWlClipboard: true,
          hasPactl: true,
        }),
        listOpenWindows: async () => [],
        exportSingleProfile: async () => ({ ok: false }),
        importSingleProfile: async () => ({ ok: false }),
        getKaonaAccountState: async () => ({
          signedIn: false,
          user: null,
          autoSync: true,
          syncing: false,
          lastSyncAt: null,
        }),
        requestKaonaMagicLink: async () => ({ ok: true }),
        verifyKaonaMagicCode: async () => ({ ok: false, error: "Mode aperçu" }),
        startKaonaBrowserSignIn: async () => ({ ok: false }),
        cancelKaonaBrowserSignIn: async () => ({ ok: true }),
        reopenKaonaBrowserSignIn: async () => ({ ok: false }),
        signOutKaonaAccount: async () => ({ ok: true }),
        syncKaonaCloudNow: async () => ({ ok: false }),
        grantKaonaSyncConsent: async () => ({ ok: false }),
        listBluetoothDevices: async () => [],
        connectBluetoothDevice: async () => ({ ok: false }),
        onEvent: () => () => {},
      };
