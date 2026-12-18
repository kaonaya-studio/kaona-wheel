export type KaonaThemeId =
  | "glass"
  | "amber"
  | "oled"
  | "violet"
  | "emerald"
  | "rose"
  | "cobalt"
  | "frost";

export type WheelSkinId =
  | "kaona_glass"
  | "floating_pills"
  | "minimal_orbit"
  | "tactical_hud"
  | "soft_aura"
  | "compact_zen";

export type WheelRingMode = "single" | "paged_single" | "dual";

export type SupportedLocale =
  | "en"
  | "fr"
  | "es"
  | "de"
  | "it"
  | "pt"
  | "nl"
  | "pl"
  | "tr"
  | "ru"
  | "ar"
  | "sv"
  | "ja"
  | "ko"
  | "zh";

export type KaonaLanguageSetting = "auto" | SupportedLocale;

export type ScenePresetId =
  | "scene_cinema_lg"
  | "scene_studio_audio"
  | "scene_dual_agent"
  | "scene_end_session";

export type FileQuickActionId =
  | "img_to_webp"
  | "img_resize_50"
  | "video_extract_wav"
  | "video_compress_mp4"
  | "url_open_kaona_video"
  | "git_copy_status";

export type DropFileActionId =
  | "localsend"
  | "scp_peer"
  | "drop_shelf"
  | "lan_qr_share"
  | "copy_path"
  | "copy_image"
  | "img_to_webp"
  | "img_to_png"
  | "img_resize_50"
  | "video_compress_mp4"
  | "video_extract_wav"
  | "zip_archive"
  | "sha256_info"
  | "open_kaona_app"
  | "reveal_explorer";

export type SnapMode =
  | "left"
  | "right"
  | "top"
  | "bottom"
  | "tl"
  | "tr"
  | "bl"
  | "br"
  | "third_left"
  | "third_center"
  | "third_right"
  | "center75"
  | "maximize"
  | "minimize"
  | "next_monitor";

export type BuiltinToolId =
  | "clipboard"
  | "snapper"
  | "scratchpad"
  | "timer"
  | "calculator"
  | "converter"
  | "snippets"
  | "ports"
  | "qrcode"
  | "roadmaps"
  | "localsend";

export type SystemActionId =
  | "task_view"
  | "switch_apps"
  | "app_switcher_menu"
  | "show_desktop"
  | "minimize_all"
  | "restore_minimized"
  | "desktop_left"
  | "desktop_right"
  | "desktop_new"
  | "desktop_close"
  | "cast_connect"
  | "settings_bluetooth"
  | "action_center"
  | "audio_flyout_win11"
  | "notification_center"
  | "project_display"
  | "settings_wifi"
  | "windows_settings"
  | "settings_sound"
  | "settings_display"
  | "settings_apps"
  | "settings_windows_update"
  | "task_manager"
  | "power_user_menu"
  | "file_explorer"
  | "windows_search"
  | "run_dialog"
  | "clipboard_win"
  | "emoji_panel"
  | "screen_snip"
  | "mic_mute"
  | "lock_pc"
  | "pin_window_topmost"
  | "ghost_window_opacity"
  | "start_menu"
  | "zoom_in"
  | "zoom_out"
  | "zoom_reset"
  | "browser_back"
  | "browser_forward"
  | "tab_new"
  | "tab_close"
  | "tab_reopen"
  | "tab_next"
  | "tab_prev"
  | "web_search_selection"
  | "translate_selection"
  | "keep_awake_toggle"
  | "move_window_next_monitor"
  | "move_window_prev_monitor"
  | "volume_mixer"
  | "night_light_settings"
  | "sunset_toggle"
  | "sunset_brightness_up"
  | "sunset_brightness_down"
  | "cinema_focus_dimmer"
  | "sunset_temp_warmer"
  | "sunset_temp_cooler"
  | "sunset_show_hide"
  | "open_remote_dashboard"
  | "open_remote_board_1"
  | "open_remote_board_2"
  | "remote_quick_dictate_1"
  | "remote_quick_dictate_2"
  | "localsend_selected_file"
  | "send_selected_to_peer";

export type KaonaSpeechMode =
  | "handsfree"
  | "ptt"
  | "vision_aware"
  | "command_rewrite"
  | "quick_rephrase"
  | "paste_last";

export type KaonaCaptureMode =
  | "photo"
  | "fullscreen"
  | "video"
  | "email"
  | "ocr"
  | "pin-last"
  | "pause"
  | "stop"
  | "capture_to_agent"
  | "studio";

export type AiAgentCommandId =
  | "agy_new_conv"
  | "agy_new_conv_window"
  | "agy_split_pane"
  | "agy_move_to_split"
  | "agy_split_windows_50_50"
  | "agy_voice_live"
  | "agy_voice_dictate"
  | "agy_new_thread"
  | "agy_inline_edit"
  | "agy_toggle_terminal"
  | "agy_slash_plan"
  | "agy_slash_boost"
  | "agy_slash_goal"
  | "agy_slash_compact"
  | "agy_slash_grill"
  | "agy_slash_teamwork"
  | "agy_slash_browser"
  | "agy_slash_learn"
  | "claude_new_conv"
  | "claude_new_conv_window"
  | "claude_split_screen"
  | "claude_move_split"
  | "claude_voice_mode"
  | "claude_plan_toggle"
  | "claude_compact"
  | "claude_review"
  | "claude_rewind"
  | "claude_cost"
  | "claude_worktree";

export type CreativeCommandId =
  | "resolve_page_cut"
  | "resolve_page_edit"
  | "resolve_page_fusion"
  | "resolve_page_color"
  | "resolve_page_fairlight"
  | "resolve_page_deliver"
  | "resolve_razor_split"
  | "resolve_marker_blue"
  | "resolve_marker_voice"
  | "resolve_grab_still"
  | "resolve_bypass_grade"
  | "resolve_fullscreen_viewer"
  | "adobe_ps_new_layer"
  | "adobe_ps_export_png"
  | "adobe_ps_merge_visible"
  | "adobe_pr_razor_all"
  | "adobe_pr_ripple_delete"
  | "adobe_ae_precompose"
  | "adobe_lr_auto_tone";

export type AudioDeviceOperation = "cycle_output" | "cycle_input" | "set_device";

export type SelectionActionOperation =
  | "smart_auto"
  | "open_url_or_path"
  | "format_json"
  | "minify_json"
  | "convert_color"
  | "copy_color_hex"
  | "copy_color_rgb"
  | "copy_color_oklch"
  | "send_to_antigravity"
  | "send_to_claude"
  | "copy_recent_file"
  | "case_cycle"
  | "clean_text"
  | "encode_decode"
  | "count_stats"
  | "slugify"
  | "web_search"
  | "translate_deepl"
  | "remote_note_1"
  | "remote_note_2"
  | "strip_url_trackers"
  | "open_kaona_video"
  | "qr_from_text";

export type DynamicSubFanKind =
  | "open_windows"
  | "audio_outputs"
  | "audio_inputs"
  | "recent_captures"
  | "recent_downloads"
  | "audio_sessions";

export type ArcSliderKind =
  | "volume"
  | "app_volume"
  | "brightness"
  | "media_scrub"
  | "jog_timeline"
  | "jog_brush"
  | "jog_zoom";

export type WheelAction =
  | { type: "shortcut"; keys: string[] }
  | { type: "text_snippet"; text: string }
  | {
      type: "open_target";
      targetKind: "app" | "folder" | "file" | "url" | "cli" | "special_folder";
      target: string;
      args?: string;
      showTerminal?: boolean;
      appIconDataUrl?: string;
    }
  | { type: "macro"; macroId: string }
  | { type: "window_snap"; snapMode: SnapMode }
  | { type: "system_action"; actionId: SystemActionId }
  | { type: "kaona_speech"; mode: KaonaSpeechMode }
  | { type: "kaona_capture"; mode: KaonaCaptureMode }
  | { type: "ai_agent"; agent: "antigravity" | "claude"; commandId: AiAgentCommandId }
  | { type: "creative_action"; app: "resolve" | "adobe"; commandId: CreativeCommandId }
  | {
      type: "audio_device";
      operation: AudioDeviceOperation;
      flow?: "render" | "capture";
      deviceId?: string;
      deviceName?: string;
    }
  | {
      type: "selection_action";
      operation: SelectionActionOperation;
      filePath?: string;
      rawText?: string;
    }
  | {
      type: "drop_file_action";
      operation: DropFileActionId;
      filePaths?: string[];
      targetAppId?: string;
    }
  | { type: "scene"; sceneId: ScenePresetId }
  | { type: "file_quick_action"; operation: FileQuickActionId }
  | {
      type: "app_audio";
      operation: "mute_foreground" | "vol_up_foreground" | "vol_down_foreground" | "toggle_session";
      pid?: number;
      exeName?: string;
      appName?: string;
    }
  | { type: "focus_window"; hwnd: number; title?: string }
  | { type: "audio_mute_toggle" }
  | { type: "media"; mediaCmd: "play_pause" | "next" | "prev" }
  | { type: "color_picker"; format: "HEX" | "RGB" | "OKLCH" }
  | { type: "tool_open"; tool: BuiltinToolId }
  | { type: "kaona_bridge"; appId: string }
  | { type: "open_studio"; tab?: string }
  | {
      type: "mouse_dpi";
      operation: "cycle" | "set_preset" | "set_custom" | "step_up" | "step_down";
      presetId?: string;
      customDpi?: number;
      customLabel?: string;
      customWinSpeed?: number;
    }
  | {
      type: "bluetooth_device";
      operation?: "connect" | "disconnect" | "toggle";
      deviceId?: string;
      deviceName?: string;
      /** After connecting, make the device's stereo output the default one (default: true). */
      setAsOutput?: boolean;
    }
  | { type: "sub_wheel"; slices: WheelSlice[] }
  | { type: "system_passthrough" };

export interface BluetoothDeviceInfo {
  id: string;
  name: string;
  address?: string;
  connected?: boolean;
  isAudio?: boolean;
}

export interface MouseDpiPreset {
  id: string;
  label: string;
  dpi: number;
  winSpeed?: number;
}

export type RemappableMouseButton = "Mouse4" | "Mouse5" | "MiddleClick";

export interface MouseButtonBindings {
  Mouse4?: WheelAction | null;
  Mouse5?: WheelAction | null;
  MiddleClick?: WheelAction | null;
}

export interface StudioFocusSlicePayload {
  profileId: string;
  ring: 1 | 2;
  sliceIndex: number;
  subWheelSliceId?: string;
}

export interface SubSliceItem {
  id: string;
  label: string;
  icon: string;
  customIconUrl?: string;
  action: WheelAction;
}

export type PushPastConfig =
  | {
      mode: "sub_fan";
      items: SubSliceItem[];
    }
  | {
      mode: "dynamic_sub_fan";
      dynamicKind: DynamicSubFanKind;
      label?: string;
    }
  | {
      mode: "arc_slider";
      sliderKind: ArcSliderKind;
      label: string;
    };

export interface WheelSlice {
  id: string;
  label: string;
  subtitle?: string;
  icon: string;
  customIconUrl?: string;
  action: WheelAction;
  pushPast?: PushPastConfig | null;
}

export interface WheelProfile {
  id: string;
  name: string;
  icon: string;
  isDefault?: boolean;
  enabled?: boolean;
  matchExes: string[];
  matchTitles: string[];
  matchChildExes?: string[];
  ring1: WheelSlice[];
  ring2: WheelSlice[];
  stashedRing1?: WheelSlice[];
  mouseButtons?: MouseButtonBindings;
}

export type MacroPlaybackMode = "once" | "repeat_n" | "while_held" | "toggle_loop";
export type MacroCoordMode = "relative_cursor" | "relative_window" | "absolute";
export type MacroCreationMode = "no_delay" | "recorded" | "fixed_delay" | "smart_action";

export interface MacroStep {
  id: string;
  type:
    | "key_down"
    | "key_up"
    | "key_tap"
    | "chord"
    | "text"
    | "mouse_click"
    | "mouse_down"
    | "mouse_up"
    | "mouse_move"
    | "wheel_v"
    | "wheel_h"
    | "delay"
    | "launch"
    | "window_snap"
    | "system_action"
    | "kaona_speech";
  key?: string;
  vk?: number;
  keys?: string[];
  text?: string;
  button?: "left" | "right" | "middle" | "x1" | "x2";
  x?: number;
  y?: number;
  relCursorX?: number;
  relCursorY?: number;
  relWinX?: number;
  relWinY?: number;
  delta?: number;
  ms?: number;
  target?: string;
  targetKind?: "app" | "folder" | "file" | "url" | "cli";
  args?: string;
  showTerminal?: boolean;
  snapMode?: SnapMode;
  actionId?: SystemActionId;
  speechMode?: KaonaSpeechMode;
  delayMs: number;
}

export interface MacroDefinition {
  id: string;
  name: string;
  description?: string;
  macroType?: MacroCreationMode;
  playbackMode: MacroPlaybackMode;
  repeatCount: number;
  coordMode: MacroCoordMode;
  steps: MacroStep[];
}

export interface TriggerBinding {
  kind: "mouse" | "key" | "mods";
  mouseButton: "Mouse5" | "Mouse4" | "MiddleClick";
  key: string;
  vk: number;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
  win: boolean;
  label: string;
}

export type TapBehaviorMode = "custom_action" | "lock_wheel" | "none";
export type ThumbWheelMode =
  | "volume"
  | "app_volume"
  | "brightness"
  | "ring_switch"
  | "tabs"
  | "desktops"
  | "jog_context";

export interface AppRuntimeInfo {
  version: string;
  latestVersion: string;
  upToDate: boolean;
  buildDate: string;
  platform: string;
  arch: string;
  exePath: string;
  appPath: string;
  userDataPath: string;
  startedAt: string;
  daemonPid: number | null;
  daemonReady: boolean;
  isAdmin?: boolean;
  /** False on Windows when installed in a per-user folder: Administrator mode is refused there. */
  adminModeAvailable?: boolean;
  checkedAt?: string;
  downloadUrl?: string;
  sha256?: string;
  releaseNotes?: string;
  /** Microsoft Store (MSIX) build: the Store installs updates, the built-in updater is off. */
  storeManaged?: boolean;
}

export interface UpdateProgressState {
  phase: "downloading" | "verifying" | "launching" | "done" | "error";
  percent: number;
  transferredBytes?: number;
  totalBytes?: number;
  error?: string;
}

export interface WheelSettings {
  paused: boolean;
  onboardingCompleted?: boolean;
  clipboardPrivacyGuard?: boolean;
  clipboardPaused?: boolean;
  /** Clipboard history paused until this ISO date (the "5 minutes" button). */
  clipboardPausedUntil?: string;
  /** Apps whose copies never enter the clipboard history (e.g. "keepass.exe"). */
  clipboardExcludedExes?: string[];
  language?: KaonaLanguageSetting;
  theme: KaonaThemeId;
  wheelSkin?: WheelSkinId;
  wheelRingMode?: WheelRingMode;
  albumCoverHubBg?: boolean;
  dropToWheelEnabled?: boolean;
  magicSelectionRingAuto?: boolean;
  kaonaCloudAutoSync?: boolean;
  livingCover: boolean;
  livingCoverReset?: boolean;
  /** Accent colour (#rrggbb) chosen by the user; empty keeps the theme's own accent. */
  accentColor?: string;
  soundHaptics: boolean;
  soundVolume: number;
  launchAtStartup: boolean;
  startMinimized?: boolean;
  closeBehavior?: "tray" | "quit";
  /** Studio minimized or closed: no Dock icon (macOS) / no taskbar button (Windows). */
  hideDockWhenMinimized?: boolean;
  pauseInFullscreen?: boolean;
  excludedExes?: string[];
  openAtCenterOfScreen?: boolean;
  osdEnabled?: boolean;
  appProfilesEnabled?: boolean;
  keepRing2Global: boolean;
  manualProfileOverride: string | null;
  trigger: TriggerBinding;
  secondaryTrigger: {
    enabled: boolean;
    kind?: "mouse" | "key" | "mods";
    mouseButton?: "Mouse5" | "Mouse4" | "MiddleClick";
    vk?: number;
    key: string;
    ctrl: boolean;
    alt: boolean;
    shift: boolean;
    win: boolean;
    label: string;
  };
  tapBehavior?: TapBehaviorMode;
  tapAction?: WheelAction;
  tapActionLabel?: string;
  thumbWheelMode?: ThumbWheelMode;
  thumbChordsEnabled?: boolean;
  thumbChordLeftAction?: WheelAction;
  thumbChordMiddleAction?: WheelAction;
  ring1DwellMs?: number;
  bugReportWebhookUrl?: string;
  visualDelayMs?: number;
  flickEnabled: boolean;
  flickMaxMs: number;
  flickMinPx: number;
  tapToLockEnabled: boolean;
  tapMaxMs: number;
  tapMaxMovePx: number;
  wheelScale: number;
  defaultColorFormat: "HEX" | "RGB" | "OKLCH";
  mouseDpiPresets?: MouseDpiPreset[];
  activeMouseDpiPresetId?: string;
}

export interface EyedropperEntry {
  id: string;
  hex: string;
  rgb: string;
  oklch: string;
  copiedFormat?: string;
  copiedValue?: string;
  pickedAt: string;
}

export interface QuickSnippetItem {
  id: string;
  title: string;
  body: string;
}

export interface KaonaWheelConfig {
  version: string;
  settings: WheelSettings;
  profiles: WheelProfile[];
  deletedProfileIds?: string[];
  snippets?: QuickSnippetItem[];
  macros: MacroDefinition[];
  scratchpad: {
    content: string;
    updatedAt: string;
  };
  eyedropperHistory: EyedropperEntry[];
}

export interface ClipboardItem {
  id: string;
  kind: "text" | "image";
  text?: string;
  preview: string;
  imageDataUrl?: string;
  imagePath?: string;
  width?: number;
  height?: number;
  pinned: boolean;
  copiedAt: string;
}

export interface OsPermissionsStatus {
  platform: string;
  daemonReady: boolean;
  isAdmin?: boolean;
  accessibilityGranted: boolean;
  screenCaptureGranted: boolean;
  inputGroupGranted: boolean;
  uinputWritable: boolean;
  hasXdotool: boolean;
  hasWlClipboard: boolean;
  hasPactl: boolean;
  details?: string;
}

export interface OpenWindowTarget {
  hwnd: number;
  title: string;
  exeName: string;
  exePath?: string;
  pid?: number;
  iconDataUrl?: string;
}

export interface DropShelfFileEntry {
  path: string;
  name: string;
  ext: string;
  size: number;
  isDirectory?: boolean;
  thumbDataUrl?: string;
}

export interface DropShelfState {
  files: DropShelfFileEntry[];
  collapsed: boolean;
}

export interface AudioState {
  volume: number;
  muted: boolean;
  micMuted?: boolean;
}

export interface LogiParsedItem {
  label: string;
  summary: string;
  icon: string;
  isKaonaSpeechDictation?: boolean;
  keys?: string[];
  action: WheelAction;
}

export interface LogiSyncSummary {
  foundLogiOptions: boolean;
  foundKaonaSpeech: boolean;
  deviceModel: string;
  thumbMode: string;
  thumbBoundToKey: string | null;
  thumbGestures: {
    click: LogiParsedItem;
    up: LogiParsedItem;
    right: LogiParsedItem;
    down: LogiParsedItem;
    left: LogiParsedItem;
  } | null;
  otherButtons: {
    forward?: LogiParsedItem;
    back?: LogiParsedItem;
    topShift?: LogiParsedItem;
    middle?: LogiParsedItem;
  };
  actionRing: LogiParsedItem[];
  importedMacros: MacroDefinition[];
  kaonaSpeechShortcuts: {
    ptt: string;
    pttAlt: string;
    handsfree: string;
    visionAware: string;
    commandRewrite: string;
    quickRephrase: string;
    pasteLast: string;
  };
}

export interface MediaState {
  hasSession: boolean;
  title: string;
  artist: string;
  isPlaying: boolean;
  sourceApp: string;
  thumbnailDataUrl?: string;
}

export interface MacroLiveState {
  running: boolean;
  macroId: string;
  mode: string;
  iteration: number;
}

export interface InstalledAppEntry {
  name: string;
  exeName: string;
  targetPath: string;
  lnkPath: string;
  args: string;
  iconDataUrl: string;
}

export interface KaonaEcosystemApp {
  id: string;
  name: string;
  subtitle: string;
  color: string;
  installed: boolean;
  installedPath: string | null;
  webUrl: string;
}

export interface AudioEndpointItem {
  id: string;
  name: string;
  flow: "render" | "capture";
  isDefault: boolean;
}

export interface AudioDevicesState {
  outputs: AudioEndpointItem[];
  inputs: AudioEndpointItem[];
}

export interface SelectionContextHint {
  kind: "color" | "url" | "json" | "path" | "code" | "text";
  label: string;
  preview: string;
  rawText?: string;
  isActiveSelection?: boolean;
  colorSwatch?: string;
  action: WheelAction;
  slices?: WheelSlice[];
}

/** Why the Studio cannot listen for a trigger (electron/trigger-capture.cjs). */
export type TriggerCaptureFailure = "permission" | "input_group" | "hook" | "daemon";

export interface KaonaAccountUser {
  id: string;
  email: string;
  handle?: string;
  /** Kaona ID administrator, from GET /v1/auth/me (true only when the API says so). */
  isAdmin?: boolean;
}

export interface KaonaAccountState {
  signedIn: boolean;
  user: KaonaAccountUser | null;
  autoSync: boolean;
  syncing: boolean;
  lastSyncAt: string | null;
  lastError?: string | null;
  /** Signed in, but the user has not yet agreed to sync this device. */
  needsConsent?: boolean;
  /** Synced items held back because they contain an API key, private key or token. */
  withheldCount?: number;
  cloudDisabled?: boolean;
  /** "Sign in with your browser" under way: what to show while waiting for the approval. */
  browserSignIn?: {
    code: string;
    /** Approval page, to type by hand when no browser opened. */
    page: string;
    /** null while opening. */
    browserOpened: boolean | null;
  } | null;
  browserSignInError?: "unavailable" | "rate_limited" | "expired" | "failed" | null;
}

export interface LocalPortEntry {
  port: number;
  pid: number;
  processName: string;
  address: string;
}

export interface NetworkPortsState {
  localIp: string;
  hostname: string;
  keepAwake: boolean;
  ports: LocalPortEntry[];
}

export interface RoadmapNoteEntry {
  id: string;
  text: string;
  folder: string;
  priority?: string;
}

export interface RoadmapSummaryState {
  target: string;
  configured?: boolean;
  hostLabel?: string;
  dashboardUrl?: string;
  boards?: Array<{
    id: string;
    title: string;
    shortLabel: string;
    url: string;
  }>;
  title: string;
  url: string;
  folders: string[];
  notes: RoadmapNoteEntry[];
  online: boolean;
  error?: string;
}

export interface LocalSendDevice {
  id: string;
  alias: string;
  ip: string;
  port: number;
  deviceModel: string;
  canDirectScp?: boolean;
}

export interface LocalSendState {
  installed: boolean;
  exePath: string;
  scpConfigured?: boolean;
  scpPeerLabel?: string;
  devices: LocalSendDevice[];
  recentFiles: { name: string; path: string; size?: number }[];
  shelfFiles: string[];
}

export interface AppAudioSession {
  pid: number;
  exeName: string;
  name: string;
  volume: number;
  muted: boolean;
  active: boolean;
}

export interface PomodoroState {
  running: boolean;
  remainingSec: number;
  totalSec: number;
  label: string;
}

export type BugReportCategory = "bug" | "crash" | "ui" | "performance" | "other";

export interface BugReportPayload {
  category: BugReportCategory;
  message: string;
  contact?: string;
  includeDiagnostics?: boolean;
}

export interface BugReportResult {
  ok: boolean;
  error?: string;
}

export interface OverlayOpenPayload {
  rawCursorX: number;
  rawCursorY: number;
  centerX: number;
  centerY: number;
  ts: number;
  startLocked: boolean;
  profile: {
    id: string;
    name: string;
    icon: string;
    exeName: string;
    windowTitle: string;
  };
  ring1: WheelSlice[];
  ring2: WheelSlice[];
  audio: AudioState;
  brightness: number;
  media: MediaState;
  macro: MacroLiveState;
  pomodoro?: PomodoroState;
  selectionHint?: SelectionContextHint | null;
  isFileDrag?: boolean;
  draggedFiles?: string[];
  dropSlices?: WheelSlice[];
}
