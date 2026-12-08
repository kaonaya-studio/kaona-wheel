// Kaona Wheel — Default Configuration (v2.5.3)
// Cross-platform default profiles for Windows, macOS & Ubuntu:
// Logitech MX Master 3 / 3S gestures, Google Antigravity, Claude Code & Claude Desktop,
// Kaona Capture HTTP Loopback API (Photo, Video/GIF, AI Email Reply, OCR, Pin),
// DaVinci Resolve, Adobe Suite, Figma, Browsers, IDEs, and Audio Device Switching.

const DEFAULT_CONFIG = {
  version: "2.6.1",
  settings: {
    paused: false,
    onboardingCompleted: false,
    clipboardPrivacyGuard: true, // Exclude 1Password/Bitwarden/KeePass/Cloud-Ignored & API secrets
    clipboardPaused: false,
    language: "auto", // "auto" (installer / OS language, defaults to English "en") | "en" | "fr" | "es" | "de" | "it" | "pt" | "nl" | "pl" | "tr" | "ru" | "ar" | "sv" | "ja" | "ko" | "zh"
    theme: "glass", // "glass" | "amber" | "oled" | "violet" | "emerald" | "rose" | "cobalt" | "frost"
    wheelSkin: "kaona_glass", // "kaona_glass" | "floating_pills" | "minimal_orbit" | "tactical_hud" | "soft_aura" | "compact_zen"
    wheelRingMode: "paged_single", // "paged_single" (1 single button layer + scroll Page 2) | "single" | "dual"
    albumCoverHubBg: true, // Minimalist dimmed & translucent album artwork inside Hub circle when music plays
    dropToWheelEnabled: true, // Drop2Wheel contextual file ring when pressing shortcut while dragging a file
    magicSelectionRingAuto: false, // Show discreet bottom Magic Ring pill (Tab/Click to expand) without hijacking primary slices
    kaonaCloudAutoSync: true, // Auto-backup & sync profiles/skins/themes via Kaona ID
    livingCover: true,
    soundHaptics: true,
    soundVolume: 0.35,
    launchAtStartup: false,
    startMinimized: false,
    closeBehavior: "tray", // "tray" | "quit"
    hideDockWhenMinimized: false, // Studio minimized/closed: no Dock icon (macOS) / taskbar button (Windows)
    pauseInFullscreen: true,
    excludedExes: [], // Blacklisted executables/bundles where Kaona Wheel passes triggers through untouched
    openAtCenterOfScreen: false,
    osdEnabled: true,
    appProfilesEnabled: false, // Default = Same Global Wheel across ALL apps (muscle memory); user can opt-in to per-app profiles
    keepRing2Global: true, // Smart hybrid when per-app profiles are enabled: Ring 1 adapts per app, Ring 2 keeps global tools
    manualProfileOverride: null,

    // Accessible universal default demo shortcut (Alt + Space) for any setup out-of-the-box;
    // F14 (Logi Options+ Custom Thumb Button / HID++) also stays universally recognized, and users can bind any mouse/key in Slot #1 & Slot #2.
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
      key: "F14",
      vk: 125,
      ctrl: false,
      alt: false,
      shift: false,
      win: false,
      label: "Mouse 5 (Forward Thumb)",
    },

    // Thumb Button Single-Tap Action (Kaona Flow Hands-Free Dictation)
    tapBehavior: "custom_action", // "custom_action" | "lock_wheel" | "none"
    tapAction: {
      type: "kaona_speech",
      mode: "handsfree",
    },
    tapActionLabel: "Kaona Flow Dictation (Hands-Free)",
    tapToLockEnabled: false,

    // Thumb Horizontal Wheel Default Behavior inside Wheel
    thumbWheelMode: "volume", // "volume" | "app_volume" | "brightness" | "ring_switch" | "tabs" | "desktops" | "jog_context"
    thumbChordsEnabled: false,
    thumbChordLeftAction: { type: "media", mediaCmd: "play_pause" },
    thumbChordMiddleAction: { type: "kaona_capture", mode: "photo" },
    ring1DwellMs: 185,

    // MX Master 3 Interaction Timings
    visualDelayMs: 55,
    flickEnabled: true,
    flickMaxMs: 260,
    flickMinPx: 38,
    tapMaxMs: 380,
    tapMaxMovePx: 24,
    wheelScale: 1.0,
    defaultColorFormat: "HEX",
    activeMouseDpiPresetId: "dpi_personal",
    mouseDpiPresets: [
      { id: "dpi_precision", label: "Precision", dpi: 800, winSpeed: 7 },
      { id: "dpi_personal", label: "Personal", dpi: 1200, winSpeed: 10 },
      { id: "dpi_guest_fast", label: "Guest High", dpi: 2800, winSpeed: 16 },
      { id: "dpi_turbo", label: "Ultra Fast", dpi: 4800, winSpeed: 20 },
    ],
  },

  profiles: [
    // 1. GLOBAL DEFAULT PROFILE — Universal Cross-Platform Gestures + Kaona Capture + Live Audio Switcher
    {
      id: "global",
      name: "Global (Default)",
      icon: "Compass",
      isDefault: true,
      enabled: true,
      matchExes: [],
      matchTitles: [],
      matchChildExes: [],
      ring1: [
        // 0 — NORTH (0° = Task View / Mission Control / Activities + Open Windows Fan)
        {
          id: "g-r1-up",
          label: "Open Apps",
          subtitle: "Task View · Open Windows",
          icon: "Layers",
          action: { type: "system_action", actionId: "task_view" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "open_windows",
            label: "Open Windows Fan",
          },
        },
        // 1 — NORTH-EAST (45° = Kaona Flow Voice Suite)
        {
          id: "g-r1-ne",
          label: "Kaona Flow",
          subtitle: "Voice Dictation & AI",
          icon: "Mic",
          action: { type: "kaona_speech", mode: "handsfree" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "ks-hf",
                label: "Hands-Free",
                icon: "Mic",
                action: { type: "kaona_speech", mode: "handsfree" },
              },
              {
                id: "ks-vis",
                label: "Vision-Aware",
                icon: "Camera",
                action: { type: "kaona_speech", mode: "vision_aware" },
              },
              {
                id: "ks-pa",
                label: "Prompt Architect",
                icon: "Sparkles",
                action: { type: "kaona_speech", mode: "prompt_architect" },
              },
              {
                id: "ks-cmd",
                label: "Rewrite",
                icon: "Wand2",
                action: { type: "kaona_speech", mode: "command_rewrite" },
              },
              {
                id: "ks-paste",
                label: "Paste Last",
                icon: "ClipboardPaste",
                action: { type: "kaona_speech", mode: "paste_last" },
              },
            ],
          },
        },
        // 2 — EAST (90° = Bluetooth / Cast & Live Audio Output Switcher)
        {
          id: "g-r1-right",
          label: "Bluetooth Devices",
          subtitle: "Devices & Audio Outputs",
          icon: "Bluetooth",
          action: { type: "system_action", actionId: "cast_connect" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "audio_outputs",
            label: "Audio Outputs",
          },
        },
        // 3 — SOUTH-EAST (135° = Play/Pause + Push-Past Radial Volume Slider)
        {
          id: "g-r1-se",
          label: "Volume & Media",
          subtitle: "Play/Pause · Audio Arc",
          icon: "Volume2",
          action: { type: "media", mediaCmd: "play_pause" },
          pushPast: {
            mode: "arc_slider",
            sliderKind: "volume",
            label: "System Volume",
          },
        },
        // 4 — SOUTH (180° = Cross-Platform Private Browsing Window)
        {
          id: "g-r1-down",
          label: "Private Browsing",
          subtitle: "Primary+Shift+N",
          icon: "Globe",
          action: {
            type: "shortcut",
            keys: ["Primary", "Shift", "N"],
          },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "pp-pb-win",
                label: "Private Window",
                icon: "Shield",
                action: { type: "shortcut", keys: ["Primary", "Shift", "N"] },
              },
              {
                id: "pp-pb-ff",
                label: "Firefox Private",
                icon: "Globe",
                action: { type: "shortcut", keys: ["Primary", "Shift", "P"] },
              },
              {
                id: "pp-pb-reopen",
                label: "Reopen Tab",
                icon: "RotateCcw",
                action: { type: "shortcut", keys: ["Primary", "Shift", "T"] },
              },
            ],
          },
        },
        // 5 — SOUTH-WEST (225° = Kaona Capture Suite + Color Picker)
        {
          id: "g-r1-sw",
          label: "Kaona Capture",
          subtitle: "Region · Video · AI Email",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "photo" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "kc-photo",
                label: "Capture Region",
                icon: "Camera",
                action: { type: "kaona_capture", mode: "photo" },
              },
              {
                id: "kc-video",
                label: "Video / GIF 60fps",
                icon: "Film",
                action: { type: "kaona_capture", mode: "video" },
              },
              {
                id: "kc-email",
                label: "AI Email Reply",
                icon: "Send",
                action: { type: "kaona_capture", mode: "email" },
              },
              {
                id: "kc-ocr",
                label: "OCR Text Capture",
                icon: "FileText",
                action: { type: "kaona_capture", mode: "ocr" },
              },
              {
                id: "kc-pin",
                label: "Pin Capture",
                icon: "Focus",
                action: { type: "kaona_capture", mode: "pin-last" },
              },
              {
                id: "kc-full",
                label: "Fullscreen",
                icon: "Maximize2",
                action: { type: "kaona_capture", mode: "fullscreen" },
              },
              {
                id: "kc-oklch",
                label: "OKLCH Picker",
                icon: "Pipette",
                action: { type: "color_picker", format: "OKLCH" },
              },
            ],
          },
        },
        // 6 — WEST (270° = Edit Action Ring: Cut / Copy / Paste / Undo / Redo / Smart Selection)
        {
          id: "g-r1-left",
          label: "Action Ring",
          subtitle: "Copy · Paste · Undo",
          icon: "Scissors",
          action: { type: "shortcut", keys: ["Primary", "C"] },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "ar-cut",
                label: "Cut",
                icon: "Scissors",
                action: { type: "shortcut", keys: ["Primary", "X"] },
              },
              {
                id: "ar-copy",
                label: "Copy",
                icon: "Copy",
                action: { type: "shortcut", keys: ["Primary", "C"] },
              },
              {
                id: "ar-paste",
                label: "Paste",
                icon: "ClipboardPaste",
                action: { type: "shortcut", keys: ["Primary", "V"] },
              },
              {
                id: "ar-undo",
                label: "Undo",
                icon: "RotateCcw",
                action: { type: "shortcut", keys: ["Primary", "Z"] },
              },
              {
                id: "ar-redo",
                label: "Redo",
                icon: "RotateCw",
                action: { type: "shortcut", keys: ["Primary", "Shift", "Z"] },
              },
              {
                id: "ar-smart-sel",
                label: "Smart Selection",
                icon: "Sparkles",
                action: { type: "selection_action", operation: "smart_auto" },
              },
            ],
          },
        },
        // 7 — NORTH-WEST (315° = Smart Clipboard 60 Items + Window Snap)
        {
          id: "g-r1-nw",
          label: "Clipboard",
          subtitle: "60 items & Snap",
          icon: "ClipboardList",
          action: { type: "tool_open", tool: "clipboard" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "nw-left",
                label: "Left Half",
                icon: "PanelLeft",
                action: { type: "window_snap", snapMode: "left" },
              },
              {
                id: "nw-c75",
                label: "Center 75%",
                icon: "Focus",
                action: { type: "window_snap", snapMode: "center75" },
              },
              {
                id: "nw-right",
                label: "Right Half",
                icon: "PanelRight",
                action: { type: "window_snap", snapMode: "right" },
              },
              {
                id: "nw-mon",
                label: "Next Monitor",
                icon: "Monitor",
                action: { type: "window_snap", snapMode: "next_monitor" },
              },
            ],
          },
        },
      ],
      ring2: [
        {
          id: "g-r2-1",
          label: "Audio Output",
          subtitle: "Headphones ⇄ Speakers",
          icon: "Volume2",
          action: { type: "audio_device", operation: "cycle_output", flow: "render" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "audio_outputs",
            label: "Audio Outputs",
          },
        },
        {
          id: "g-r2-2",
          label: "Input Microphone",
          subtitle: "Switch / Mute Mic",
          icon: "Mic",
          action: { type: "audio_device", operation: "cycle_input", flow: "capture" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "audio_inputs",
            label: "Microphones",
          },
        },
        {
          id: "g-r2-3",
          label: "Recent Captures",
          subtitle: "Dropzone & Gallery",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "pin-last" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "recent_captures",
            label: "Recent Captures",
          },
        },
        {
          id: "g-r2-4",
          label: "Brightness",
          subtitle: "Arc 10–100%",
          icon: "Sun",
          action: { type: "system_action", actionId: "sunset_toggle" },
          pushPast: {
            mode: "arc_slider",
            sliderKind: "brightness",
            label: "Screen Brightness",
          },
        },
        {
          id: "g-r2-5",
          label: "Window Snap",
          subtitle: "Left · Right · 75%",
          icon: "LayoutPanelLeft",
          action: { type: "tool_open", tool: "snapper" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "r2-sn-l",
                label: "Left Half",
                icon: "PanelLeft",
                action: { type: "window_snap", snapMode: "left" },
              },
              {
                id: "r2-sn-r",
                label: "Right Half",
                icon: "PanelRight",
                action: { type: "window_snap", snapMode: "right" },
              },
              {
                id: "r2-sn-c",
                label: "Center 75%",
                icon: "Focus",
                action: { type: "window_snap", snapMode: "center75" },
              },
              {
                id: "r2-sn-m",
                label: "Next Monitor",
                icon: "Monitor",
                action: { type: "window_snap", snapMode: "next_monitor" },
              },
            ],
          },
        },
        {
          id: "g-r2-6",
          label: "Quick Notes",
          subtitle: "Scratchpad · Snippets · Share",
          icon: "StickyNote",
          action: { type: "tool_open", tool: "scratchpad" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "r2-note",
                label: "Scratchpad",
                icon: "StickyNote",
                action: { type: "tool_open", tool: "scratchpad" },
              },
              {
                id: "r2-snip",
                label: "Quick Snippets",
                icon: "FileText",
                action: { type: "tool_open", tool: "snippets" },
              },
              {
                id: "r2-ls",
                label: "LocalSend & Shelf",
                icon: "Send",
                action: { type: "tool_open", tool: "localsend" },
              },
              {
                id: "r2-qr",
                label: "Mobile QR Code",
                icon: "Grid2x2",
                action: { type: "tool_open", tool: "qrcode" },
              },
            ],
          },
        },
        {
          id: "g-r2-7",
          label: "Kaona Suite",
          subtitle: "Installed Apps",
          icon: "Sparkles",
          action: { type: "kaona_bridge", appId: "kaona-speech" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "kb-speech",
                label: "Kaona Flow",
                icon: "Mic",
                action: { type: "kaona_bridge", appId: "kaona-speech" },
              },
              {
                id: "kb-capture",
                label: "Kaona Capture",
                icon: "Camera",
                action: { type: "kaona_bridge", appId: "kaona-capture" },
              },
              {
                id: "kb-darkroom",
                label: "Kaona Frame",
                icon: "Palette",
                action: { type: "kaona_bridge", appId: "kaona-darkroom" },
              },
              {
                id: "kb-video",
                label: "Kaona Player (Video)",
                icon: "Film",
                action: { type: "kaona_bridge", appId: "kaona-video" },
              },
              {
                id: "kb-music",
                label: "Kaona Player (Music)",
                icon: "Music",
                action: { type: "kaona_bridge", appId: "kaona-music" },
              },
              {
                id: "kb-sun",
                label: "Kaona Sun",
                icon: "Sun",
                action: { type: "kaona_bridge", appId: "kaona-sun" },
              },
            ],
          },
        },
        {
          id: "g-r2-8",
          label: "Studio & System",
          subtitle: "Settings · Tools",
          icon: "Sliders",
          action: { type: "open_studio", tab: "wheel" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "st-open",
                label: "Open Studio",
                icon: "Sliders",
                action: { type: "open_studio", tab: "wheel" },
              },
              {
                id: "st-emoji",
                label: "Emoji Picker",
                icon: "Sparkles",
                action: { type: "system_action", actionId: "emoji_panel" },
              },
              {
                id: "st-micmute",
                label: "Mute Mic",
                icon: "MicOff",
                action: { type: "system_action", actionId: "mic_mute" },
              },
              {
                id: "st-lock",
                label: "Lock Screen",
                icon: "Shield",
                action: { type: "system_action", actionId: "lock_pc" },
              },
            ],
          },
        },
      ],
    },

    // 2. GOOGLE ANTIGRAVITY PROFILE (Antigravity 2.0 + Antigravity IDE + agy CLI)
    {
      id: "antigravity",
      name: "Google Antigravity",
      icon: "Sparkles",
      isDefault: false,
      enabled: false,
      matchExes: ["antigravity.exe", "antigravity", "agy.exe"],
      matchTitles: ["Antigravity"],
      matchChildExes: ["agy.exe", "agy"],
      ring1: [
        {
          id: "agy-1",
          label: "New Window Conv.",
          subtitle: "New AI Window",
          icon: "Plus",
          action: { type: "ai_agent", agent: "antigravity", commandId: "agy_new_conv_window" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "agy-nc-win",
                label: "New Window Conv.",
                icon: "Maximize2",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_new_conv_window" },
              },
              {
                id: "agy-nc-cur",
                label: "New Conv. (Primary+N)",
                icon: "Plus",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_new_conv" },
              },
              {
                id: "agy-nc-th",
                label: "New Thread",
                icon: "Layers",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_new_thread" },
              },
            ],
          },
        },
        {
          id: "agy-2",
          label: "Split Conversation",
          subtitle: "Side-by-Side",
          icon: "Columns2",
          action: { type: "ai_agent", agent: "antigravity", commandId: "agy_move_to_split" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "agy-sp-move",
                label: "Move to Right Split",
                icon: "ArrowRight",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_move_to_split" },
              },
              {
                id: "agy-sp-pane",
                label: "Split Pane (Primary+\\)",
                icon: "Columns2",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_split_pane" },
              },
              {
                id: "agy-sp-5050",
                label: "2 Windows 50 / 50",
                icon: "LayoutPanelLeft",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_split_windows_50_50" },
              },
            ],
          },
        },
        {
          id: "agy-3",
          label: "Voice Mode Live",
          subtitle: "Gemini Live · F6",
          icon: "Mic",
          action: { type: "ai_agent", agent: "antigravity", commandId: "agy_voice_live" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "agy-v-live",
                label: "Voice Live (F6)",
                icon: "Volume2",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_voice_live" },
              },
              {
                id: "agy-v-dict",
                label: "AGY Dictate (F5)",
                icon: "Mic",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_voice_dictate" },
              },
              {
                id: "agy-v-arch",
                label: "Kaona Architect",
                icon: "Sparkles",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_dictate_architect" },
              },
              {
                id: "agy-v-vis",
                label: "Kaona Vision-Aware",
                icon: "Camera",
                action: { type: "kaona_speech", mode: "vision_aware" },
              },
            ],
          },
        },
        {
          id: "agy-4",
          label: "Slash Workflows",
          subtitle: "/plan · /boost · /goal",
          icon: "Wand2",
          action: { type: "ai_agent", agent: "antigravity", commandId: "agy_slash_plan" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "agy-sl-plan",
                label: "/plan (Plan)",
                icon: "Layers",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_slash_plan" },
              },
              {
                id: "agy-sl-boost",
                label: "/boost (Deep Think)",
                icon: "Zap",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_slash_boost" },
              },
              {
                id: "agy-sl-goal",
                label: "/goal (Autonomous)",
                icon: "Compass",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_slash_goal" },
              },
              {
                id: "agy-sl-comp",
                label: "/compact (Context)",
                icon: "Minimize2",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_slash_compact" },
              },
              {
                id: "agy-sl-grill",
                label: "/grill-me (Design)",
                icon: "Sparkles",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_slash_grill" },
              },
              {
                id: "agy-sl-team",
                label: "/teamwork (Agents)",
                icon: "Cpu",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_slash_teamwork" },
              },
              {
                id: "agy-sl-learn",
                label: "/learn (Persist)",
                icon: "BookOpen",
                action: { type: "ai_agent", agent: "antigravity", commandId: "agy_slash_learn" },
              },
            ],
          },
        },
        {
          id: "agy-5",
          label: "Capture → Agent",
          subtitle: "Kaona Capture to Chat",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "capture_to_agent" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "agy-kc-chat",
                label: "Capture → AI Chat",
                icon: "Send",
                action: { type: "kaona_capture", mode: "capture_to_agent" },
              },
              {
                id: "agy-kc-vid",
                label: "Video / GIF 60fps",
                icon: "Film",
                action: { type: "kaona_capture", mode: "video" },
              },
              {
                id: "agy-kc-ocr",
                label: "OCR Text Capture",
                icon: "FileText",
                action: { type: "kaona_capture", mode: "ocr" },
              },
              {
                id: "agy-kc-pin",
                label: "Pin Capture",
                icon: "Focus",
                action: { type: "kaona_capture", mode: "pin-last" },
              },
            ],
          },
        },
        {
          id: "agy-6",
          label: "Inline AI Edit",
          subtitle: "Primary+I",
          icon: "Code2",
          action: { type: "ai_agent", agent: "antigravity", commandId: "agy_inline_edit" },
        },
        {
          id: "agy-7",
          label: "Terminal",
          subtitle: "Primary+`",
          icon: "Terminal",
          action: { type: "ai_agent", agent: "antigravity", commandId: "agy_toggle_terminal" },
        },
        {
          id: "agy-8",
          label: "Command Palette",
          subtitle: "Primary+Shift+P",
          icon: "Command",
          action: { type: "shortcut", keys: ["Primary", "Shift", "P"] },
        },
      ],
      ring2: [],
    },

    // 3. CLAUDE CODE & CLAUDE DESKTOP PROFILE (Auto-detects Claude app AND Terminal running `claude`)
    {
      id: "claude-code",
      name: "Claude Code & Desktop",
      icon: "Terminal",
      isDefault: false,
      enabled: false,
      matchExes: ["claude.exe", "claude"],
      matchTitles: ["Claude Code", "Claude"],
      matchChildExes: ["claude.exe", "claude"],
      ring1: [
        {
          id: "cl-1",
          label: "New Window Conv.",
          subtitle: "New Claude Window",
          icon: "Plus",
          action: { type: "ai_agent", agent: "claude", commandId: "claude_new_conv_window" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "cl-nc-win",
                label: "New Window Conv.",
                icon: "Maximize2",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_new_conv_window" },
              },
              {
                id: "cl-nc-cur",
                label: "New Conv. (/clear)",
                icon: "Plus",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_new_conv" },
              },
              {
                id: "cl-nc-wt",
                label: "Git Worktree",
                icon: "GitBranch",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_worktree" },
              },
            ],
          },
        },
        {
          id: "cl-2",
          label: "Split Screen 50/50",
          subtitle: "Side-by-Side Sessions",
          icon: "Columns2",
          action: { type: "ai_agent", agent: "claude", commandId: "claude_split_screen" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "cl-sp-5050",
                label: "Side-by-Side Split",
                icon: "Columns2",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_split_screen" },
              },
              {
                id: "cl-sp-mv",
                label: "Switch Split",
                icon: "ArrowRight",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_move_split" },
              },
              {
                id: "cl-sp-l",
                label: "Left Half",
                icon: "PanelLeft",
                action: { type: "window_snap", snapMode: "left" },
              },
              {
                id: "cl-sp-r",
                label: "Right Half",
                icon: "PanelRight",
                action: { type: "window_snap", snapMode: "right" },
              },
            ],
          },
        },
        {
          id: "cl-3",
          label: "Claude Voice Mode",
          subtitle: "/voice & AI Dictation",
          icon: "Mic",
          action: { type: "ai_agent", agent: "claude", commandId: "claude_voice_mode" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "cl-v-nat",
                label: "Claude /voice",
                icon: "Volume2",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_voice_mode" },
              },
              {
                id: "cl-v-arch",
                label: "Prompt Architect",
                icon: "Sparkles",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_dictate_architect" },
              },
              {
                id: "cl-v-hf",
                label: "Hands-Free Dictation",
                icon: "Mic",
                action: { type: "kaona_speech", mode: "handsfree" },
              },
            ],
          },
        },
        {
          id: "cl-4",
          label: "Plan / Auto-Edit",
          subtitle: "Shift+Tab Mode",
          icon: "Layers",
          action: { type: "ai_agent", agent: "claude", commandId: "claude_plan_toggle" },
        },
        {
          id: "cl-5",
          label: "Slash Commands",
          subtitle: "/compact · /review",
          icon: "Command",
          action: { type: "ai_agent", agent: "claude", commandId: "claude_compact" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "cl-s-comp",
                label: "/compact (Context)",
                icon: "Minimize2",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_compact" },
              },
              {
                id: "cl-s-rev",
                label: "/review (Code Review)",
                icon: "Check",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_review" },
              },
              {
                id: "cl-s-cost",
                label: "/cost (Tokens & Cost)",
                icon: "Calculator",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_cost" },
              },
              {
                id: "cl-s-clr",
                label: "/clear (Reset)",
                icon: "Trash2",
                action: { type: "ai_agent", agent: "claude", commandId: "claude_new_conv" },
              },
            ],
          },
        },
        {
          id: "cl-6",
          label: "Capture → Claude",
          subtitle: "Screenshot to Chat",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "capture_to_agent" },
        },
        {
          id: "cl-7",
          label: "Rewind (Esc×2)",
          subtitle: "Step Back",
          icon: "RotateCcw",
          action: { type: "ai_agent", agent: "claude", commandId: "claude_rewind" },
        },
        {
          id: "cl-8",
          label: "Code /review",
          subtitle: "Analyze Diff",
          icon: "FileCode",
          action: { type: "ai_agent", agent: "claude", commandId: "claude_review" },
        },
      ],
      ring2: [],
    },

    // 4. DAVINCI RESOLVE PROFILE (Resolve API + Jog Timeline + Cut/Edit/Color/Fairlight Pages)
    {
      id: "davinci-resolve",
      name: "DaVinci Resolve",
      icon: "Film",
      isDefault: false,
      enabled: false,
      matchExes: ["resolve.exe", "resolve"],
      matchTitles: ["DaVinci Resolve"],
      matchChildExes: [],
      ring1: [
        {
          id: "dr-1",
          label: "Blade Split",
          subtitle: "Primary+B",
          icon: "Scissors",
          action: { type: "creative_action", app: "resolve", commandId: "resolve_razor_split" },
        },
        {
          id: "dr-2",
          label: "Jog Timeline",
          subtitle: "Marker · Scrub Arc",
          icon: "Sliders",
          action: { type: "creative_action", app: "resolve", commandId: "resolve_marker_blue" },
          pushPast: {
            mode: "arc_slider",
            sliderKind: "jog_timeline",
            label: "Jog Timeline",
          },
        },
        {
          id: "dr-3",
          label: "Resolve Pages",
          subtitle: "Cut · Edit · Color",
          icon: "Layers",
          action: { type: "creative_action", app: "resolve", commandId: "resolve_page_color" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "dr-p-cut",
                label: "Cut Page",
                icon: "Scissors",
                action: { type: "creative_action", app: "resolve", commandId: "resolve_page_cut" },
              },
              {
                id: "dr-p-edit",
                label: "Edit Page",
                icon: "Film",
                action: { type: "creative_action", app: "resolve", commandId: "resolve_page_edit" },
              },
              {
                id: "dr-p-fus",
                label: "Fusion Page",
                icon: "Sparkles",
                action: { type: "creative_action", app: "resolve", commandId: "resolve_page_fusion" },
              },
              {
                id: "dr-p-col",
                label: "Color Page",
                icon: "Palette",
                action: { type: "creative_action", app: "resolve", commandId: "resolve_page_color" },
              },
              {
                id: "dr-p-fair",
                label: "Fairlight Page",
                icon: "Music",
                action: { type: "creative_action", app: "resolve", commandId: "resolve_page_fairlight" },
              },
              {
                id: "dr-p-del",
                label: "Deliver Page",
                icon: "Share",
                action: { type: "creative_action", app: "resolve", commandId: "resolve_page_deliver" },
              },
            ],
          },
        },
        {
          id: "dr-4",
          label: "Voice Marker",
          subtitle: "Dictated Timeline Note",
          icon: "Mic",
          action: { type: "creative_action", app: "resolve", commandId: "resolve_marker_voice" },
        },
        {
          id: "dr-5",
          label: "Grab Still",
          subtitle: "Grade Reference",
          icon: "Camera",
          action: { type: "creative_action", app: "resolve", commandId: "resolve_grab_still" },
        },
        {
          id: "dr-6",
          label: "Bypass Grade",
          subtitle: "Before / After (Shift+D)",
          icon: "Eye",
          action: { type: "creative_action", app: "resolve", commandId: "resolve_bypass_grade" },
        },
        {
          id: "dr-7",
          label: "Fullscreen",
          subtitle: "Viewer (Primary+F)",
          icon: "Maximize2",
          action: { type: "creative_action", app: "resolve", commandId: "resolve_fullscreen_viewer" },
        },
        {
          id: "dr-8",
          label: "Undo",
          subtitle: "Primary+Z",
          icon: "RotateCcw",
          action: { type: "shortcut", keys: ["Primary", "Z"] },
        },
      ],
      ring2: [],
    },

    // 5. ADOBE SUITE & KAONA FRAME PROFILE
    {
      id: "adobe-suite",
      name: "Adobe Suite & Kaona Frame",
      icon: "Palette",
      isDefault: false,
      enabled: false,
      matchExes: [
        "photoshop.exe",
        "adobe premiere pro.exe",
        "premiere.exe",
        "afterfx.exe",
        "illustrator.exe",
        "lightroom.exe",
        "blender.exe",
        "kaona-darkroom.exe",
        "kaona-video.exe",
        "kaona sample.exe",
        "kaona create.exe",
      ],
      matchTitles: ["Adobe Photoshop", "Adobe Premiere", "After Effects", "Lightroom", "Kaona Darkroom"],
      matchChildExes: [],
      ring1: [
        {
          id: "ad-1",
          label: "Brush Size",
          subtitle: "Brush Arc ([ / ])",
          icon: "Wand2",
          action: { type: "creative_action", app: "adobe", commandId: "adobe_ps_new_layer" },
          pushPast: {
            mode: "arc_slider",
            sliderKind: "jog_brush",
            label: "Brush Size ([ / ])",
          },
        },
        {
          id: "ad-2",
          label: "Adobe Actions",
          subtitle: "PS · Premiere · AE",
          icon: "Layers",
          action: { type: "creative_action", app: "adobe", commandId: "adobe_ps_merge_visible" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "ad-ps-lay",
                label: "New PS Layer",
                icon: "Plus",
                action: { type: "creative_action", app: "adobe", commandId: "adobe_ps_new_layer" },
              },
              {
                id: "ad-ps-mrg",
                label: "Merge Visible",
                icon: "Layers",
                action: { type: "creative_action", app: "adobe", commandId: "adobe_ps_merge_visible" },
              },
              {
                id: "ad-pr-cut",
                label: "Razor All PR",
                icon: "Scissors",
                action: { type: "creative_action", app: "adobe", commandId: "adobe_pr_razor_all" },
              },
              {
                id: "ad-pr-rip",
                label: "Ripple Delete PR",
                icon: "Trash2",
                action: { type: "creative_action", app: "adobe", commandId: "adobe_pr_ripple_delete" },
              },
              {
                id: "ad-ae-pre",
                label: "Precompose AE",
                icon: "FolderPlus",
                action: { type: "creative_action", app: "adobe", commandId: "adobe_ae_precompose" },
              },
              {
                id: "ad-lr-aut",
                label: "Auto Tone LR",
                icon: "Sun",
                action: { type: "creative_action", app: "adobe", commandId: "adobe_lr_auto_tone" },
              },
            ],
          },
        },
        {
          id: "ad-3",
          label: "Canvas Zoom",
          subtitle: "Zoom Arc (+ / −)",
          icon: "ZoomIn",
          action: { type: "shortcut", keys: ["PageUp"] },
          pushPast: {
            mode: "arc_slider",
            sliderKind: "jog_zoom",
            label: "Canvas Zoom (+ / −)",
          },
        },
        {
          id: "ad-4",
          label: "Export PNG",
          subtitle: "Quick Export",
          icon: "Share",
          action: { type: "creative_action", app: "adobe", commandId: "adobe_ps_export_png" },
        },
        {
          id: "ad-5",
          label: "OKLCH Picker",
          subtitle: "Screen Color",
          icon: "Pipette",
          action: { type: "color_picker", format: "OKLCH" },
        },
        {
          id: "ad-6",
          label: "Capture Region",
          subtitle: "Kaona Capture",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "photo" },
        },
        {
          id: "ad-7",
          label: "Redo",
          subtitle: "Primary+Shift+Z",
          icon: "RotateCw",
          action: { type: "shortcut", keys: ["Primary", "Shift", "Z"] },
        },
        {
          id: "ad-8",
          label: "Undo",
          subtitle: "Primary+Z",
          icon: "RotateCcw",
          action: { type: "shortcut", keys: ["Primary", "Z"] },
        },
      ],
      ring2: [],
    },

    // 6a. YOUTUBE & STREAMING CONTEXTUAL PROFILE (Windows, macOS & Ubuntu browsers)
    {
      id: "youtube-streaming",
      name: "YouTube & Streaming",
      icon: "Film",
      isDefault: false,
      enabled: false,
      matchExes: [],
      matchTitles: ["YouTube", "Twitch"],
      matchChildExes: [],
      ring1: [
        {
          id: "yt-1",
          label: "Play / Pause",
          subtitle: "Key K",
          icon: "Play",
          action: { type: "shortcut", keys: ["K"] },
        },
        {
          id: "yt-2",
          label: "Forward +10s",
          subtitle: "Key L",
          icon: "SkipForward",
          action: { type: "shortcut", keys: ["L"] },
        },
        {
          id: "yt-3",
          label: "Fullscreen",
          subtitle: "Key F",
          icon: "Maximize2",
          action: { type: "shortcut", keys: ["F"] },
        },
        {
          id: "yt-4",
          label: "Theater Mode",
          subtitle: "Key T",
          icon: "Monitor",
          action: { type: "shortcut", keys: ["T"] },
        },
        {
          id: "yt-5",
          label: "Capture Video",
          subtitle: "Kaona Capture",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "photo" },
        },
        {
          id: "yt-6",
          label: "Playback Speed",
          subtitle: "Faster / Slower",
          icon: "Gauge",
          action: { type: "shortcut", keys: ["Shift", "."] },
          pushPast: {
            mode: "sub_fan",
            items: [
              { id: "yt-sp-up", label: "Speed +", icon: "FastForward", action: { type: "shortcut", keys: ["Shift", "."] } },
              { id: "yt-sp-dn", label: "Speed −", icon: "Rewind", action: { type: "shortcut", keys: ["Shift", ","] } },
              { id: "yt-cc", label: "Subtitles (C)", icon: "Subtitles", action: { type: "shortcut", keys: ["C"] } },
              { id: "yt-mute", label: "Mute (M)", icon: "VolumeX", action: { type: "shortcut", keys: ["M"] } },
            ],
          },
        },
        {
          id: "yt-7",
          label: "Rewind −10s",
          subtitle: "Key J",
          icon: "SkipBack",
          action: { type: "shortcut", keys: ["J"] },
        },
        {
          id: "yt-8",
          label: "New Tab",
          subtitle: "Primary+T",
          icon: "Plus",
          action: { type: "shortcut", keys: ["Primary", "T"] },
        },
      ],
      ring2: [],
    },

    // 6b. FIGMA DESIGN PROFILE (Desktop & Web across Windows, macOS & Ubuntu)
    {
      id: "figma-design",
      name: "Figma Design",
      icon: "Palette",
      isDefault: false,
      enabled: false,
      matchExes: ["figma.exe", "figma"],
      matchTitles: ["Figma"],
      matchChildExes: [],
      ring1: [
        {
          id: "fg-1",
          label: "Figma Actions",
          subtitle: "Primary+/",
          icon: "Command",
          action: { type: "shortcut", keys: ["Primary", "/"] },
        },
        {
          id: "fg-2",
          label: "Auto Layout",
          subtitle: "Shift+A",
          icon: "LayoutPanelLeft",
          action: { type: "shortcut", keys: ["Shift", "A"] },
        },
        {
          id: "fg-3",
          label: "OKLCH Picker",
          subtitle: "Screen Color",
          icon: "Pipette",
          action: { type: "color_picker", format: "OKLCH" },
        },
        {
          id: "fg-4",
          label: "Create Component",
          subtitle: "Primary+Alt+K",
          icon: "Layers",
          action: { type: "shortcut", keys: ["Primary", "Alt", "K"] },
        },
        {
          id: "fg-5",
          label: "Duplicate",
          subtitle: "Primary+D",
          icon: "Copy",
          action: { type: "shortcut", keys: ["Primary", "D"] },
        },
        {
          id: "fg-6",
          label: "Capture → Agent",
          subtitle: "Kaona Capture",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "capture_to_agent" },
        },
        {
          id: "fg-7",
          label: "Toggle UI",
          subtitle: "Primary+\\",
          icon: "EyeOff",
          action: { type: "shortcut", keys: ["Primary", "\\"] },
        },
        {
          id: "fg-8",
          label: "Zoom 100%",
          subtitle: "Shift+0",
          icon: "ZoomIn",
          action: { type: "shortcut", keys: ["Shift", "0"] },
        },
      ],
      ring2: [],
    },

    // 6. WEB BROWSER PROFILE (Chrome, Edge, Brave, Firefox, LibreWolf, Arc, Zen, Safari)
    {
      id: "browser",
      name: "Web Browser",
      icon: "Globe",
      isDefault: false,
      enabled: false,
      matchExes: [
        "chrome.exe",
        "google-chrome",
        "google chrome",
        "chromium",
        "safari",
        "msedge.exe",
        "microsoft-edge",
        "brave.exe",
        "brave",
        "firefox.exe",
        "firefox",
        "librewolf.exe",
        "librewolf",
        "vivaldi.exe",
        "arc.exe",
        "arc",
        "zen.exe",
        "zen",
      ],
      matchTitles: [],
      matchChildExes: [],
      ring1: [
        {
          id: "b-1",
          label: "New Tab",
          subtitle: "Primary+T",
          icon: "Plus",
          action: { type: "shortcut", keys: ["Primary", "T"] },
        },
        {
          id: "b-2",
          label: "Next Tab",
          subtitle: "Ctrl+Tab",
          icon: "ArrowRight",
          action: { type: "shortcut", keys: ["Ctrl", "Tab"] },
        },
        {
          id: "b-3",
          label: "Close Tab",
          subtitle: "Primary+W",
          icon: "X",
          action: { type: "shortcut", keys: ["Primary", "W"] },
        },
        {
          id: "b-4",
          label: "Reopen Tab",
          subtitle: "Primary+Shift+T",
          icon: "RotateCcw",
          action: { type: "shortcut", keys: ["Primary", "Shift", "T"] },
        },
        {
          id: "b-5",
          label: "AI Email Reply",
          subtitle: "Kaona Capture Email",
          icon: "Send",
          action: { type: "kaona_capture", mode: "email" },
        },
        {
          id: "b-6",
          label: "DevTools",
          subtitle: "Primary+Shift+I",
          icon: "Code2",
          action: { type: "shortcut", keys: ["Primary", "Shift", "I"] },
        },
        {
          id: "b-7",
          label: "Previous Tab",
          subtitle: "Ctrl+Shift+Tab",
          icon: "ArrowLeft",
          action: { type: "shortcut", keys: ["Ctrl", "Shift", "Tab"] },
        },
        {
          id: "b-8",
          label: "Kaona Flow",
          subtitle: "Voice Dictation & AI",
          icon: "Mic",
          action: { type: "kaona_speech", mode: "handsfree" },
        },
      ],
      ring2: [],
    },

    // 7. CODE & IDE PROFILE (VS Code, Cursor, Windsurf, JetBrains)
    {
      id: "code",
      name: "VS Code & Cursor",
      icon: "Code2",
      isDefault: false,
      enabled: false,
      matchExes: ["code.exe", "cursor.exe", "windsurf.exe", "idea64.exe", "webstorm64.exe"],
      matchTitles: ["Visual Studio Code", "Cursor"],
      matchChildExes: [],
      ring1: [
        {
          id: "c-1",
          label: "Command Palette",
          subtitle: "Primary+Shift+P",
          icon: "Command",
          action: { type: "shortcut", keys: ["Primary", "Shift", "P"] },
        },
        {
          id: "c-2",
          label: "Prompt Architect",
          subtitle: "Alt+Shift+A",
          icon: "Sparkles",
          action: { type: "kaona_speech", mode: "prompt_architect" },
        },
        {
          id: "c-3",
          label: "Terminal",
          subtitle: "Primary+J",
          icon: "Terminal",
          action: { type: "shortcut", keys: ["Primary", "J"] },
        },
        {
          id: "c-4",
          label: "Global Search",
          subtitle: "Primary+Shift+F",
          icon: "Search",
          action: { type: "shortcut", keys: ["Primary", "Shift", "F"] },
        },
        {
          id: "c-5",
          label: "Go to File",
          subtitle: "Primary+P",
          icon: "FileCode",
          action: { type: "shortcut", keys: ["Primary", "P"] },
        },
        {
          id: "c-6",
          label: "Capture → Agent",
          subtitle: "Kaona Capture",
          icon: "Camera",
          action: { type: "kaona_capture", mode: "capture_to_agent" },
        },
        {
          id: "c-7",
          label: "Split Editor",
          subtitle: "Primary+\\",
          icon: "Columns2",
          action: { type: "shortcut", keys: ["Primary", "\\"] },
        },
        {
          id: "c-8",
          label: "Clipboard",
          subtitle: "Snippets & Code",
          icon: "ClipboardList",
          action: { type: "tool_open", tool: "clipboard" },
        },
      ],
      ring2: [],
    },

    // 8. FILE EXPLORER / FINDER / NAUTILUS PROFILE
    {
      id: "explorer",
      name: "File Explorer",
      icon: "FolderOpen",
      isDefault: false,
      enabled: false,
      matchExes: ["explorer.exe", "finder", "nautilus", "dolphin", "nemo"],
      matchTitles: [],
      matchChildExes: [],
      ring1: [
        {
          id: "e-1",
          label: "New Folder",
          subtitle: "Primary+Shift+N",
          icon: "FolderPlus",
          action: { type: "shortcut", keys: ["Primary", "Shift", "N"] },
        },
        {
          id: "e-2",
          label: "Rename",
          subtitle: "F2 / Return",
          icon: "Edit3",
          action: { type: "shortcut", keys: ["F2"] },
        },
        {
          id: "e-3",
          label: "Copy Path",
          subtitle: "Primary+Shift+C",
          icon: "Copy",
          action: { type: "shortcut", keys: ["Primary", "Shift", "C"] },
        },
        {
          id: "e-4",
          label: "Properties",
          subtitle: "Alt+Enter",
          icon: "Info",
          action: { type: "shortcut", keys: ["Alt", "Enter"] },
        },
        {
          id: "e-5",
          label: "Parent Folder",
          subtitle: "Alt+Up",
          icon: "ArrowUp",
          action: { type: "shortcut", keys: ["Alt", "Up"] },
        },
        {
          id: "e-6",
          label: "Downloads",
          subtitle: "Recent Downloads Fan",
          icon: "Download",
          action: { type: "open_target", targetKind: "special_folder", target: "downloads" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "recent_downloads",
            label: "Recent Downloads",
          },
        },
        {
          id: "e-7",
          label: "Smart File Actions",
          subtitle: "WebP · 50% · WAV · MP4",
          icon: "Image",
          action: { type: "file_quick_action", operation: "img_to_webp" },
          pushPast: {
            mode: "sub_fan",
            items: [
              { id: "ef-webp", label: "Image → WebP", icon: "Image", action: { type: "file_quick_action", operation: "img_to_webp" } },
              { id: "ef-50", label: "Resize Image 50%", icon: "Minimize2", action: { type: "file_quick_action", operation: "img_resize_50" } },
              { id: "ef-wav", label: "Extract WAV", icon: "FileAudio", action: { type: "file_quick_action", operation: "video_extract_wav" } },
              { id: "ef-mp4", label: "Compress MP4", icon: "Film", action: { type: "file_quick_action", operation: "video_compress_mp4" } },
            ],
          },
        },
        {
          id: "e-8",
          label: "LocalSend & Shelf",
          subtitle: "Share Selected File",
          icon: "Send",
          action: { type: "system_action", actionId: "localsend_selected_file" },
          pushPast: {
            mode: "sub_fan",
            items: [
              {
                id: "ef-ls",
                label: "LocalSend",
                icon: "Send",
                action: { type: "system_action", actionId: "localsend_selected_file" },
              },
              {
                id: "ef-shelf",
                label: "File Shelf",
                icon: "FolderPlus",
                action: { type: "tool_open", tool: "localsend" },
              },
            ],
          },
        },
      ],
      ring2: [],
    },
  ],

  deletedProfileIds: [],

  snippets: [
    {
      id: "sn_review",
      title: "Quality & Edge-Case Review Prompt",
      body: "Verify TypeScript types, edge cases, performance, and run the full test suite before concluding.",
    },
    {
      id: "sn_git_clean",
      title: "Git Short Status & Recent Commits",
      body: "git status -sb && git log -n 5 --oneline",
    },
    {
      id: "sn_md_table",
      title: "Markdown Summary Table",
      body: "| Item | Status | Notes |\n| :--- | :--- | :--- |\n|  | Done |  |",
    },
    {
      id: "sn_iso_note",
      title: "Timestamped Note",
      body: "[{date_iso}] {clipboard}",
    },
  ],

  macros: [
    {
      id: "smart-agy-split-dual",
      name: "Smart Action · Dual Window Split 50/50",
      description: "Snaps the active window to the left half (50%), opens a new window, and snaps it to the right half (50%).",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "agd1", type: "window_snap", snapMode: "left", delayMs: 60 },
        { id: "agd2", type: "chord", keys: ["Primary", "Shift", "N"], delayMs: 850 },
        { id: "agd3", type: "window_snap", snapMode: "right", delayMs: 80 },
      ],
    },
    {
      id: "smart-focus-dev",
      name: "Smart Action · IDE Left Split + Terminal",
      description: "Snaps the active IDE to the left half, waits 250 ms, and toggles the integrated terminal.",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "sf1", type: "window_snap", snapMode: "left", delayMs: 40 },
        { id: "sf2", type: "delay", ms: 250, delayMs: 0 },
        { id: "sf3", type: "chord", keys: ["Primary", "J"], delayMs: 25 },
      ],
    },
    {
      id: "smart-private-centered",
      name: "Smart Action · Private Window Centered 75%",
      description: "Opens a new private browser window (Primary+Shift+N) and centers it at 75% screen size.",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "sp1", type: "chord", keys: ["Primary", "Shift", "N"], delayMs: 40 },
        { id: "sp2", type: "delay", ms: 550, delayMs: 0 },
        { id: "sp3", type: "window_snap", snapMode: "center75", delayMs: 40 },
      ],
    },
    {
      id: "smart-dictation-architect",
      name: "Smart Action · Kaona Flow Prompt Architect",
      description: "Triggers Kaona Flow Prompt Architect mode directly (Alt+Shift+A).",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "sd1", type: "chord", keys: ["Alt", "Shift", "A"], delayMs: 21 },
      ],
    },
    {
      id: "macro-clipboard-quote",
      name: "Snippet · Paste as Markdown Code Block",
      description: "Wraps the current clipboard text inside triple backticks.",
      macroType: "no_delay",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "s4", type: "text", text: "```{enter}{clipboard}{enter}```{enter}", delayMs: 15 },
      ],
    },
    {
      id: "smart-capture-pin",
      name: "Smart Action · Capture Region & Pin Reference",
      description: "Triggers Kaona Capture region screenshot and pins the last capture on screen.",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "cp1", type: "kaona_speech", speechMode: "vision_aware", delayMs: 40 },
      ],
    },
    {
      id: "smart-focus-mute-lock",
      name: "Smart Action · End of Session (Mute + Desktop)",
      description: "Toggles microphone mute and minimizes windows to show a clean desktop.",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "em1", type: "system_action", actionId: "mic_mute", delayMs: 40 },
        { id: "em2", type: "delay", ms: 180, delayMs: 0 },
        { id: "em3", type: "system_action", actionId: "show_desktop", delayMs: 40 },
      ],
    },
    {
      id: "smart-ultrawide-center",
      name: "Smart Action · Ultrawide Center Focus",
      description: "Snaps the active window to the center third (33%) for ultrawide monitors.",
      macroType: "smart_action",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "uw1", type: "window_snap", snapMode: "third_center", delayMs: 40 },
      ],
    },
    {
      id: "macro-iso-date-stamp",
      name: "Snippet · Insert ISO Timestamp Header",
      description: "Types a clean Markdown heading with today's ISO date.",
      macroType: "no_delay",
      playbackMode: "once",
      repeatCount: 1,
      coordMode: "relative_cursor",
      steps: [
        { id: "dt1", type: "text", text: "## {date_iso}{enter}", delayMs: 15 },
      ],
    },
  ],

  scratchpad: {
    content:
      "# Kaona Wheel Quick Notes\n- Hold trigger (Alt+Space or Mouse Button) & flick toward any slice\n- Push past a slice rim to open sub-fans or radial sliders (Volume, Brightness, Open Windows)\n- Press Space or / while the wheel is open for Omni-Search\n- Right-click while holding to cancel without firing\n",
    updatedAt: new Date().toISOString(),
  },

  eyedropperHistory: [],
};

module.exports = { DEFAULT_CONFIG };
