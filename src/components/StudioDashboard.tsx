import React, { useEffect, useMemo, useRef, useState } from "react";
import type {
  AppRuntimeInfo,
  AudioDevicesState,
  AudioState,
  BugReportPayload,
  BuiltinToolId,
  ClipboardItem,
  KaonaAccountState,
  KaonaEcosystemApp,
  KaonaLanguageSetting,
  KaonaThemeId,
  KaonaWheelConfig,
  LogiSyncSummary,
  MacroLiveState,
  MediaState,
  MouseButtonBindings,
  MouseDpiPreset,
  OpenWindowTarget,
  RemappableMouseButton,
  StudioFocusSlicePayload,
  ThumbWheelMode,
  TriggerBinding,
  TriggerCaptureFailure,
  UpdateProgressState,
  WheelAction,
  WheelProfile,
  WheelRingMode,
  WheelSkinId,
  WheelSlice,
} from "../types/wheel";
import {
  PREVIEW_NON_ADMIN_STORAGE_KEY,
  personalFeaturesVisible,
  ts,
} from "../core/i18nShell";
import { wheelBridge } from "../bridge/wheelBridge";
import { ACTION_CATALOG, inferSliceMetadata } from "../core/actionCatalog";
import { haptics } from "../core/haptics";
import {
  bridgeOutcome,
  confirmWork,
  dissolveThen,
  offerUndo,
  playKaonaSound,
  rippleTheme,
} from "../core/kaonaKit";
import { releaseNoteBullets } from "../core/releaseNotes";
import { ta, type AccountTextKey } from "../core/i18nAccount";
import { KaonaIcon } from "../core/icons";
import {
  applyDocumentLocale,
  getLocaleNativeName,
  LANGUAGE_OPTIONS,
  persistKaonaLocaleKey,
  resolveLocale,
  t,
  trText,
} from "../core/i18n";
import {
  getDpiModeText,
  getProfileModeText,
  getRingModeLabel,
  getSkinLabel,
  tp,
} from "../core/i18nPanels";
import { getRadii, polarToCartesian } from "../core/wheelGeometry";
import {
  renderStyledWheelRing,
  resizeProfileRing1NonDestructive,
  shortProfileLabel,
  TILE_COUNT_PRESETS,
  WHEEL_RING_MODES,
  WHEEL_SKINS,
} from "../core/wheelSkins";
import { SliceActionEditor } from "./SliceActionEditor";
import { MacroStudioTab } from "./MacroStudioTab";
import { MiniToolsModal } from "./MiniToolsModal";
import { OnboardingModal } from "./OnboardingModal";
import GlassSelect from "./GlassSelect";
import { KaonaToggle } from "./KaonaToggle";
import { KaonaSoundSettings } from "./KaonaSoundSettings";
import { useKaonaPill } from "../core/useKaonaKit";

const BROWSER_SIGNIN_ERRORS: Record<NonNullable<KaonaAccountState["browserSignInError"]>, AccountTextKey> = {
  unavailable: "errUnavailable",
  rate_limited: "errRateLimited",
  expired: "errExpired",
  failed: "errFailed",
};

type StudioTabId = "wheel" | "macros" | "profiles" | "tools" | "settings";
type SettingsSubTabId =
  | "appearance"
  | "kaona_cloud"
  | "mouse_audio"
  | "general"
  | "updates"
  | "bug_report";

const THEMES: Array<{
  id: KaonaThemeId;
  name: string;
  nameEn: string;
  desc: string;
  descEn: string;
  swatch: string;
  bgPreview: string;
}> = [
  {
    id: "glass",
    name: "Verre Kaona",
    nameEn: "Kaona Glass",
    desc: "Turquoise boréal & verre dépoli",
    descEn: "Boreal teal & frosted dark glass",
    swatch: "#2aa6a0",
    bgPreview: "#0b1517",
  },
  {
    id: "amber",
    name: "Or Ambré",
    nameEn: "Amber Gold",
    desc: "Lueur chaude Kodak Gold",
    descEn: "Warm analog amber glow",
    swatch: "#f5b971",
    bgPreview: "#14100c",
  },
  {
    id: "oled",
    name: "OLED Noir Absolu",
    nameEn: "Pure OLED Black",
    desc: "Contraste pur #000000",
    descEn: "True #000000 contrast",
    swatch: "#5eead4",
    bgPreview: "#000000",
  },
  {
    id: "violet",
    name: "Violet Améthyste",
    nameEn: "Amethyst Violet",
    desc: "Aura profonde améthyste",
    descEn: "Deep amethyst studio aura",
    swatch: "#c4a8ff",
    bgPreview: "#110d1a",
  },
  {
    id: "emerald",
    name: "Émeraude Boréale",
    nameEn: "Boreal Emerald",
    desc: "Vert forêt minéral & menthe",
    descEn: "Mineral forest green & mint",
    swatch: "#34d399",
    bgPreview: "#091410",
  },
  {
    id: "rose",
    name: "Rose Quartz",
    nameEn: "Rose Quartz",
    desc: "Velours carmin & quartz doux",
    descEn: "Soft quartz & crimson velvet",
    swatch: "#fb7185",
    bgPreview: "#160c11",
  },
  {
    id: "cobalt",
    name: "Cobalt Nuit",
    nameEn: "Midnight Cobalt",
    desc: "Bleu saphir profond & acier",
    descEn: "Deep sapphire & steel blue",
    swatch: "#60a5fa",
    bgPreview: "#0a101d",
  },
  {
    id: "frost",
    name: "Clair Givré",
    nameEn: "Frosted Light",
    desc: "Verre minéral lumineux",
    descEn: "Bright mineral frosted glass",
    swatch: "#0f766e",
    bgPreview: "#edf2f7",
  },
];

export const StudioDashboard: React.FC = () => {
  const [activeTab, setActiveTab] = useState<StudioTabId>("wheel");
  const [config, setConfig] = useState<KaonaWheelConfig | null>(null);
  const [systemLocale, setSystemLocale] = useState<string>("en");
  const [clipboard, setClipboard] = useState<ClipboardItem[]>([]);
  const [kaonaApps, setKaonaApps] = useState<KaonaEcosystemApp[]>([]);
  const [logiSync, setLogiSync] = useState<LogiSyncSummary | null>(null);
  const [syncingLogi, setSyncingLogi] = useState(false);
  const [bindCountdown, setBindCountdown] = useState<number | null>(null);

  const [, setAudio] = useState<AudioState>({ volume: 50, muted: false, micMuted: false });
  const [audioDevices, setAudioDevices] = useState<AudioDevicesState>({ outputs: [], inputs: [] });
  const [linuxDpi, setLinuxDpi] = useState<number>(1600);
  const [media, setMedia] = useState<MediaState>({
    hasSession: false,
    title: "",
    artist: "",
    isPlaying: false,
    sourceApp: "",
  });
  const [macroLive, setMacroLive] = useState<MacroLiveState>({
    running: false,
    macroId: "",
    mode: "",
    iteration: 0,
  });

  // Wheel editor local selections & nested Sub-Wheel path
  const [selectedProfileId, setSelectedProfileId] = useState<string>("global");
  const [editingRing, setEditingRing] = useState<1 | 2>(1);
  const [subWheelPath, setSubWheelPath] = useState<string[]>([]);
  const [selectedSliceIdx, setSelectedSliceIdx] = useState<number>(0);
  const [copiedSlice, setCopiedSlice] = useState<WheelSlice | null>(null);
  const [dragSliceIdx, setDragSliceIdx] = useState<number | null>(null);
  const [dragOverSliceIdx, setDragOverSliceIdx] = useState<number | null>(null);
  const [svgDragSource, setSvgDragSource] = useState<{ ring: 1 | 2; idx: number } | null>(null);
  const [svgDragTargetIdx, setSvgDragTargetIdx] = useState<number | null>(null);
  const [recordingMouseBtn, setRecordingMouseBtn] = useState<{
    profileId: string;
    button: RemappableMouseButton;
  } | null>(null);

  // Undo / Redo history stack for Studio config edits
  const configRef = useRef<KaonaWheelConfig | null>(null);
  const undoStackRef = useRef<KaonaWheelConfig[]>([]);
  const redoStackRef = useRef<KaonaWheelConfig[]>([]);
  const [historyCounts, setHistoryCounts] = useState<{ undo: number; redo: number }>({
    undo: 0,
    redo: 0,
  });

  // Tools tab active sub-tool
  const [activeTool, setActiveTool] = useState<BuiltinToolId>("clipboard");

  // Trigger capture (Dual-Trigger Slot #1 & Slot #2), Onboarding & Open-Window Picker state
  const [capturingSlot, setCapturingSlot] = useState<1 | 2 | null>(null);
  const capturingSlotRef = useRef<1 | 2 | null>(null);
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const [windowPickerMode, setWindowPickerMode] = useState<
    null | { mode: "create" } | { mode: "append"; profileId: string }
  >(null);
  const [openWindows, setOpenWindows] = useState<OpenWindowTarget[]>([]);
  const [loadingOpenWindows, setLoadingOpenWindows] = useState(false);
  const [isMaximized, setIsMaximized] = useState(false);
  const [statusToast, setStatusToast] = useState<string | null>(null);
  const [appInfo, setAppInfo] = useState<AppRuntimeInfo | null>(null);
  // Microsoft Store (MSIX) build: no update check or install here, the Store does it.
  const isStoreBuild = appInfo?.storeManaged === true;
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [downloadingUpdate, setDownloadingUpdate] = useState(false);
  const [updateProgress, setUpdateProgress] = useState<UpdateProgressState | null>(null);
  const [excludedInput, setExcludedInput] = useState("");
  const [settingsCategory, setSettingsCategory] = useState<SettingsSubTabId>("appearance");
  // Kaona Kit 1.2.0 pill (s3·a3): the highlight slides between tabs and settings categories.
  const navPillRef = useRef<HTMLElement | null>(null);
  const settingsPillRef = useRef<HTMLDivElement | null>(null);
  useKaonaPill(navPillRef, activeTab);
  useKaonaPill(settingsPillRef, activeTab === "settings" ? settingsCategory : null);
  const profilesPillRef = useRef<HTMLDivElement | null>(null);
  useKaonaPill(profilesPillRef, activeTab === "profiles" ? (config?.settings?.appProfilesEnabled ? "apps" : "global") : null);

  // Centralized Kaonaia #Alert Bug Reporter Modal & Form state (via os.lucasmoreau.fr)
  const [bugModalOpen, setBugModalOpen] = useState(false);
  const [bugCategory, setBugCategory] = useState<BugReportPayload["category"]>("bug");
  const [bugMessage, setBugMessage] = useState("");
  const [bugContact, setBugContact] = useState("");
  const [bugIncludeDiag, setBugIncludeDiag] = useState(true);
  const [bugSubmitting, setBugSubmitting] = useState(false);
  const [bugFeedback, setBugFeedback] = useState<{ ok: boolean; msg: string } | null>(null);

  // Kaona ID Cloud Account & Automatic Profile/Skin Sync state
  const [kaonaAccount, setKaonaAccount] = useState<KaonaAccountState>({
    signedIn: false,
    user: null,
    autoSync: true,
    syncing: false,
    lastSyncAt: null,
  });
  const [kaonaEmail, setKaonaEmail] = useState("");
  const [kaonaMagicCode, setKaonaMagicCode] = useState("");
  const [kaonaCodeSent, setKaonaCodeSent] = useState(false);
  const [kaonaAuthBusy, setKaonaAuthBusy] = useState(false);
  const [kaonaBrowserBusy, setKaonaBrowserBusy] = useState(false);
  const [kaonaAuthFeedback, setKaonaAuthFeedback] = useState<{ ok: boolean; msg: string } | null>(
    null
  );

  const locale = useMemo(
    () => resolveLocale(config?.settings.language, systemLocale),
    [config?.settings.language, systemLocale]
  );

  // Kaona ID administrator (GET /v1/auth/me, read by the main process): the raw
  // flag decides whether the preview toggle exists; the effective one, whether
  // the personal features (F14 preset, Logi Options+ / MX Master 3) are shown.
  const accountIsAdmin = Boolean(kaonaAccount.signedIn && kaonaAccount.user?.isAdmin === true);
  const [previewNonAdmin, setPreviewNonAdmin] = useState<boolean>(() => {
    try {
      return localStorage.getItem(PREVIEW_NON_ADMIN_STORAGE_KEY) === "1";
    } catch {
      return false;
    }
  });
  const updatePreviewNonAdmin = (on: boolean) => {
    setPreviewNonAdmin(on);
    try {
      if (on) localStorage.setItem(PREVIEW_NON_ADMIN_STORAGE_KEY, "1");
      else localStorage.removeItem(PREVIEW_NON_ADMIN_STORAGE_KEY);
    } catch {}
  };
  const showPersonal = personalFeaturesVisible(accountIsAdmin, previewNonAdmin);
  const isMac = wheelBridge.platform === "darwin";
  // Why the last trigger capture could not start (null: none).
  const [captureIssue, setCaptureIssue] = useState<TriggerCaptureFailure | "timeout" | null>(null);

  const localeRef = useRef(locale);
  useEffect(() => {
    localeRef.current = locale;
  }, [locale]);

  // Opening Settings is a user action: the Kaona ID role is read now rather than
  // after the quiet minutes that follow the launch (one request per session).
  useEffect(() => {
    if (activeTab !== "settings" || !kaonaAccount.signedIn || !wheelBridge.refreshKaonaAccountRole) return;
    wheelBridge
      .refreshKaonaAccountRole()
      .then((st) => {
        if (st && "signedIn" in st) setKaonaAccount(st);
      })
      .catch(() => {});
  }, [activeTab, kaonaAccount.signedIn]);

  useEffect(() => {
    configRef.current = config;
  }, [config]);

  useEffect(() => {
    capturingSlotRef.current = capturingSlot;
  }, [capturingSlot]);

  useEffect(() => {
    applyDocumentLocale(locale);
  }, [locale]);

  /** "Press your button or shortcut": says why when the daemon cannot listen. */
  const beginTriggerCapture = async (slot: 1 | 2) => {
    setCaptureIssue(null);
    setCapturingSlot(slot);
    try {
      const res = await wheelBridge.startTriggerCapture();
      if (res && res.ok === false) {
        setCapturingSlot((cur) => (cur === slot ? null : cur));
        setCaptureIssue(res.reason || "daemon");
      }
    } catch {
      setCapturingSlot((cur) => (cur === slot ? null : cur));
      setCaptureIssue("daemon");
    }
  };

  const showToast = (msg: string) => {
    setStatusToast(msg);
    setTimeout(() => setStatusToast(null), 2800);
  };

  const persistNextConfig = (next: KaonaWheelConfig, skipHistory = false) => {
    if (!skipHistory && configRef.current) {
      undoStackRef.current = [
        ...undoStackRef.current.slice(-29),
        structuredClone(configRef.current),
      ];
      redoStackRef.current = [];
      setHistoryCounts({
        undo: undoStackRef.current.length,
        redo: 0,
      });
    }
    configRef.current = next;
    setConfig(next);
    persistKaonaLocaleKey(next.settings.language || "auto");
    document.documentElement.dataset.theme = next.settings.theme || "glass";
    haptics.enabled = next.settings.soundHaptics !== false;
    haptics.volume = next.settings.soundVolume ?? 0.35;
    wheelBridge.saveConfig(next);
  };

  const undoConfigChange = () => {
    const prevSnap = undoStackRef.current.pop();
    if (!prevSnap || !configRef.current) return;
    redoStackRef.current.push(structuredClone(configRef.current));
    setHistoryCounts({
      undo: undoStackRef.current.length,
      redo: redoStackRef.current.length,
    });
    persistNextConfig(prevSnap, true);
    showToast(locale === "fr" ? "Modification annulée" : "Change undone");
  };

  const redoConfigChange = () => {
    const nextSnap = redoStackRef.current.pop();
    if (!nextSnap || !configRef.current) return;
    undoStackRef.current.push(structuredClone(configRef.current));
    setHistoryCounts({
      undo: undoStackRef.current.length,
      redo: redoStackRef.current.length,
    });
    persistNextConfig(nextSnap, true);
    showToast(locale === "fr" ? "Modification rétablie" : "Change redone");
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      const mod = e.ctrlKey || e.metaKey;
      if (!mod) return;
      const k = e.key.toLowerCase();
      if (k === "z" && !e.shiftKey) {
        if (undoStackRef.current.length > 0) {
          e.preventDefault();
          undoConfigChange();
        }
      } else if (k === "y" || (k === "z" && e.shiftKey)) {
        if (redoStackRef.current.length > 0) {
          e.preventDefault();
          redoConfigChange();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [locale]);

  useEffect(() => {
    if (!svgDragSource) return;
    const clearSvgDrag = () => {
      setSvgDragSource(null);
      setSvgDragTargetIdx(null);
    };
    window.addEventListener("pointerup", clearSvgDrag);
    window.addEventListener("pointercancel", clearSvgDrag);
    return () => {
      window.removeEventListener("pointerup", clearSvgDrag);
      window.removeEventListener("pointercancel", clearSvgDrag);
    };
  }, [svgDragSource]);

  useEffect(() => {
    if (!recordingMouseBtn) return;
    const onCaptureKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setRecordingMouseBtn(null);
        return;
      }
      if (["Control", "Shift", "Alt", "Meta"].includes(e.key)) return;
      const keys: string[] = [];
      if (e.ctrlKey) keys.push("Ctrl");
      if (e.altKey) keys.push("Alt");
      if (e.shiftKey) keys.push("Shift");
      if (e.metaKey) keys.push("Win");
      let mainKey = e.key;
      if (mainKey === " ") mainKey = "Space";
      else if (mainKey.startsWith("Arrow")) mainKey = mainKey.replace("Arrow", "");
      else if (mainKey.length === 1) mainKey = mainKey.toUpperCase();
      keys.push(mainKey);

      const snap = configRef.current;
      if (snap) {
        const nextProfiles = snap.profiles.map((p) => {
          if (p.id !== recordingMouseBtn.profileId) return p;
          const prevButtons: MouseButtonBindings = { ...(p.mouseButtons || {}) };
          prevButtons[recordingMouseBtn.button] = { type: "shortcut", keys };
          return { ...p, mouseButtons: prevButtons };
        });
        persistNextConfig({ ...snap, profiles: nextProfiles });
        showToast(`${recordingMouseBtn.button} → ${keys.join("+")}`);
      }
      setRecordingMouseBtn(null);
    };
    window.addEventListener("keydown", onCaptureKey, true);
    return () => window.removeEventListener("keydown", onCaptureKey, true);
  }, [recordingMouseBtn]);

  useEffect(() => {
    wheelBridge.getBootstrap().then((boot) => {
      setConfig(boot.config);
      if (boot.config.settings.onboardingCompleted === false) {
        setOnboardingOpen(true);
      }
      persistKaonaLocaleKey(boot.config.settings.language || "auto");
      if (boot.systemLocale) setSystemLocale(boot.systemLocale);
      setClipboard(boot.clipboard || []);
      setAudio(boot.audio);
      if (boot.audioDevices) {
        setAudioDevices(boot.audioDevices);
      } else {
        wheelBridge.listAudioDevices().then((d) => setAudioDevices(d || { outputs: [], inputs: [] }));
      }
      setMedia(boot.media);
      setMacroLive(boot.macro);
      setKaonaApps(boot.kaonaApps || []);
      if (boot.kaonaAccount) {
        setKaonaAccount(boot.kaonaAccount);
      } else {
        wheelBridge
          .getKaonaAccountState()
          .then((st) => st && setKaonaAccount(st))
          .catch(() => {});
      }
      if (boot.logiSync) {
        setLogiSync(boot.logiSync);
      } else {
        wheelBridge
          .inspectLogiOptions()
          .then((s) => setLogiSync(s))
          .catch(() => {});
      }
      document.documentElement.dataset.theme = boot.config.settings.theme || "glass";
      haptics.syncFromSettings(boot.config.settings.soundHaptics, boot.config.settings.soundVolume);
    });

    wheelBridge.isWindowMaximized().then(setIsMaximized);
    wheelBridge
      .getAppInfo()
      .then((info) => setAppInfo(info))
      .catch(() => {});

    const unsubs = [
      wheelBridge.onEvent<KaonaWheelConfig>("config:updated", (cfg) => {
        configRef.current = cfg;
        setConfig(cfg);
        document.documentElement.dataset.theme = cfg.settings.theme || "glass";
      }),
      wheelBridge.onEvent<ClipboardItem[]>("clipboard:updated", setClipboard),
      wheelBridge.onEvent<AudioState>("audio:updated", setAudio),
      wheelBridge.onEvent<AudioDevicesState>("audio:devicesUpdated", setAudioDevices),
      wheelBridge.onEvent<MediaState>("media:updated", setMedia),
      wheelBridge.onEvent<MacroLiveState>("macro:state", setMacroLive),
      wheelBridge.onEvent<KaonaAccountState>("kaonaAccount:updated", (st) => {
        if (st) {
          setKaonaAccount(st);
          if (st.signedIn) {
            setKaonaAuthFeedback(null);
            setKaonaCodeSent(false);
            setKaonaMagicCode("");
          }
        }
      }),
      wheelBridge.onEvent<LogiSyncSummary>("logi:updated", (sync) => {
        if (sync) setLogiSync(sync);
      }),
      wheelBridge.onEvent<{ key: string; secondsLeft: number }>("logi:bindCountdown", (msg) => {
        if (msg.secondsLeft > 0) {
          setBindCountdown(msg.secondsLeft);
        } else {
          setBindCountdown(null);
          showToast(`Touche ${msg.key} envoyée vers Logi Options+`);
        }
      }),
      wheelBridge.onEvent<string>("studio:navigate", (tab) => {
        if (["wheel", "macros", "profiles", "tools", "settings"].includes(tab)) {
          setActiveTab(tab as StudioTabId);
        }
      }),
      wheelBridge.onEvent<StudioFocusSlicePayload>("studio:focusSlice", (payload) => {
        if (!payload) return;
        setActiveTab("wheel");
        if (payload.profileId) setSelectedProfileId(payload.profileId);
        if (payload.ring === 1 || payload.ring === 2) setEditingRing(payload.ring);
        setSubWheelPath(payload.subWheelSliceId ? [payload.subWheelSliceId] : []);
        setSelectedSliceIdx(Math.max(0, payload.sliceIndex || 0));
      }),
      wheelBridge.onEvent<boolean>("win:maximizedChanged", setIsMaximized),
      wheelBridge.onEvent<boolean>("system:keepAwake", (awake) => {
        showToast(awake ? "Keep-Awake ON" : "Keep-Awake OFF");
      }),
      wheelBridge.onEvent<{ label: string }>("toast:notify", (toast) => {
        if (toast?.label) showToast(toast.label);
      }),
      wheelBridge.onEvent<{ summary: string }>("selection:stats", (stats) => {
        if (stats?.summary) showToast(stats.summary);
      }),
      wheelBridge.onEvent<UpdateProgressState>("update:progress", (prog) => {
        setUpdateProgress(prog);
      }),
      wheelBridge.onEvent<AppRuntimeInfo>("update:available", (info) => {
        if (info) setAppInfo(info);
      }),
      wheelBridge.onEvent<{ reason: string }>("trigger:captureEnded", () => {
        if (!capturingSlotRef.current) return;
        setCapturingSlot(null);
        setCaptureIssue("timeout");
      }),
      wheelBridge.onEvent<
        Partial<TriggerBinding> & { kind: "mouse" | "key"; label: string }
      >("trigger:captured", (rawCap) => {
        const slot = capturingSlotRef.current;
        if (!slot) return;
        // The daemons name mouse buttons in one language: label them in the Studio's.
        const mouseKey =
          rawCap.mouseButton === "Mouse5"
            ? "capture.mouse5"
            : rawCap.mouseButton === "Mouse4"
              ? "capture.mouse4"
              : "capture.middle";
        const cap =
          rawCap.kind === "mouse" ? { ...rawCap, label: ts(localeRef.current, mouseKey) } : rawCap;
        setCaptureIssue(null);
        setCapturingSlot(null);
        setConfig((prev) => {
          if (!prev) return prev;
          if (slot === 1) {
            const nextTrigger: TriggerBinding = {
              ...prev.settings.trigger,
              kind: cap.kind,
              mouseButton:
                (cap.mouseButton as TriggerBinding["mouseButton"]) ||
                prev.settings.trigger.mouseButton,
              key: cap.key || prev.settings.trigger.key,
              vk: cap.vk || prev.settings.trigger.vk,
              ctrl: !!cap.ctrl,
              alt: !!cap.alt,
              shift: !!cap.shift,
              win: !!cap.win,
              label: cap.label,
            };
            const updated: KaonaWheelConfig = {
              ...prev,
              settings: { ...prev.settings, trigger: nextTrigger },
            };
            wheelBridge.saveConfig(updated);
            showToast(`#1 → ${cap.label}`);
            return updated;
          }

          const prevSec = prev.settings.secondaryTrigger || {
            enabled: true,
            kind: "mouse" as const,
            mouseButton: "Mouse5" as const,
            key: "F14",
            vk: 125,
            ctrl: false,
            alt: false,
            shift: false,
            win: false,
            label: "Mouse 5 (Forward Thumb)",
          };
          const updated: KaonaWheelConfig = {
            ...prev,
            settings: {
              ...prev.settings,
              secondaryTrigger: {
                ...prevSec,
                enabled: true,
                kind: cap.kind,
                mouseButton:
                  (cap.mouseButton as TriggerBinding["mouseButton"]) ||
                  prevSec.mouseButton ||
                  "Mouse5",
                key: cap.key || prevSec.key || "F14",
                vk: cap.vk || prevSec.vk || 125,
                ctrl: !!cap.ctrl,
                alt: !!cap.alt,
                shift: !!cap.shift,
                win: !!cap.win,
                label: cap.label,
              },
            },
          };
          wheelBridge.saveConfig(updated);
          showToast(`#2 → ${cap.label}`);
          return updated;
        });
      }),
    ];

    return () => unsubs.forEach((u) => u());
  }, []);

  // Approved in the browser: say so here, the person is coming back from another window.
  const browserWaitRef = useRef(false);
  useEffect(() => {
    if (kaonaAccount.signedIn && browserWaitRef.current) showToast(ta(locale, "signedInToast"));
    browserWaitRef.current = Boolean(kaonaAccount.browserSignIn) && !kaonaAccount.signedIn;
  }, [kaonaAccount.signedIn, kaonaAccount.browserSignIn, locale]);

  if (!config) {
    return <div className="h-screen w-screen bg-[var(--k-bg)]" />;
  }

  const globalProfile: WheelProfile =
    config.profiles.find((p) => p.isDefault || p.id === "global") || config.profiles[0];

  const appProfilesEnabled = Boolean(config.settings.appProfilesEnabled);

  const activeProfile: WheelProfile = appProfilesEnabled
    ? config.profiles.find((p) => p.id === selectedProfileId) || globalProfile
    : globalProfile;

  // Permanent & Glitch-Free Per-Software Profile Deletion Helper
  const deleteProfileById = (profId: string) => {
    const cur = configRef.current || config;
    if (!cur) return;
    const target = cur.profiles.find((p) => p.id === profId);
    if (!target || target.isDefault || target.id === "global") return;

    const nextProfiles = cur.profiles.filter((p) => p.id !== profId);
    const nextDeletedIds = Array.from(new Set([...(cur.deletedProfileIds || []), profId]));
    const nextManualOverride =
      cur.settings.manualProfileOverride === profId
        ? null
        : cur.settings.manualProfileOverride;
    const onlyGlobalLeft = nextProfiles.every((p) => p.isDefault || p.id === "global");

    if (selectedProfileId === profId || onlyGlobalLeft) {
      setSelectedProfileId(globalProfile.id);
      setSubWheelPath([]);
      setSelectedSliceIdx(0);
    }

    persistNextConfig({
      ...cur,
      profiles: nextProfiles,
      deletedProfileIds: nextDeletedIds,
      settings: {
        ...cur.settings,
        ...(onlyGlobalLeft ? { appProfilesEnabled: false } : {}),
        manualProfileOverride: nextManualOverride,
      },
    });

    // Kaona Kit 1.2.0 undoBar (s6·a8): "Undo" for 5 s puts the profile back where it was.
    const prevIndex = cur.profiles.findIndex((p) => p.id === profId);
    const prevAppProfiles = cur.settings.appProfilesEnabled;
    const prevOverride = cur.settings.manualProfileOverride;
    const undoOffered = offerUndo({
      text: t(locale, "kit.profileDeleted").replace("{name}", trText(locale, target.name)),
      actionLabel: t(locale, "kit.undo"),
      onUndo: () => {
        const now = configRef.current;
        if (!now || now.profiles.some((p) => p.id === profId)) return;
        const profiles = [...now.profiles];
        profiles.splice(Math.min(Math.max(prevIndex, 0), profiles.length), 0, target);
        persistNextConfig({
          ...now,
          profiles,
          deletedProfileIds: (now.deletedProfileIds || []).filter((id) => id !== profId),
          settings: {
            ...now.settings,
            appProfilesEnabled: onlyGlobalLeft ? prevAppProfiles : now.settings.appProfilesEnabled,
            manualProfileOverride: prevOverride === profId ? profId : now.settings.manualProfileOverride,
          },
        });
      },
    });
    if (!undoOffered) showToast(`« ${target.name} » ${locale === "fr" ? "supprimé" : "deleted"}`);
  };

  const deleteAllNonGlobalProfiles = () => {
    const cur = configRef.current || config;
    if (!cur) return;
    const toRemove = cur.profiles.filter((p) => !p.isDefault && p.id !== "global");
    if (toRemove.length === 0) return;

    const nextProfiles = cur.profiles.filter((p) => p.isDefault || p.id === "global");
    const nextDeletedIds = Array.from(
      new Set([...(cur.deletedProfileIds || []), ...toRemove.map((p) => p.id)])
    );

    setSelectedProfileId(globalProfile.id);
    setSubWheelPath([]);
    setSelectedSliceIdx(0);

    persistNextConfig({
      ...cur,
      profiles: nextProfiles,
      deletedProfileIds: nextDeletedIds,
      settings: {
        ...cur.settings,
        appProfilesEnabled: false,
        manualProfileOverride: null,
      },
    });
    showToast(
      locale === "fr"
        ? `${toRemove.length} profil(s) supprimé(s) — Profil Global uniquement`
        : `${toRemove.length} profile(s) deleted — Global profile only`
    );
  };

  const handleSubmitBugReport = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    const trimmed = bugMessage.trim();
    if (trimmed.length < 8) {
      playKaonaSound("error");
      return;
    }
    setBugSubmitting(true);
    setBugFeedback(null);
    try {
      const res = await wheelBridge.submitBugReport({
        category: bugCategory,
        message: trimmed.slice(0, 2000),
        contact: bugContact.trim() || undefined,
        includeDiagnostics: bugIncludeDiag,
      });
      if (res.ok) {
        playKaonaSound("done");
        setBugFeedback({ ok: true, msg: t(locale, "bug.sentOk") });
        setBugMessage("");
        showToast(t(locale, "bug.sentOk"));
      } else {
        playKaonaSound("error");
        setBugFeedback({
          ok: false,
          msg: `${t(locale, "bug.sentErr")}: ${res.error || "Relay"}`,
        });
      }
    } finally {
      setBugSubmitting(false);
    }
  };

  const currentSkin: WheelSkinId = config.settings.wheelSkin || "kaona_glass";
  const currentRingMode: WheelRingMode = config.settings.wheelRingMode || "paged_single";
  const effectiveEditingRing: 1 | 2 = currentRingMode === "single" ? 1 : editingRing;

  const baseRingSlices: WheelSlice[] =
    effectiveEditingRing === 1
      ? activeProfile.ring1
      : config.settings.keepRing2Global && activeProfile.id !== globalProfile.id
      ? globalProfile.ring2
      : activeProfile.ring2;

  const resolvedSubWheel = (() => {
    const trail: Array<{ id: string; label: string }> = [];
    let slices = baseRingSlices;
    for (const folderId of subWheelPath) {
      const found = slices.find(
        (s) => s.id === folderId && s.action.type === "sub_wheel"
      );
      if (!found || found.action.type !== "sub_wheel") break;
      trail.push({ id: found.id, label: found.label });
      slices = found.action.slices;
    }
    return { slices, trail, validIds: trail.map((b) => b.id) };
  })();

  const isInsideSubWheel = resolvedSubWheel.trail.length > 0;
  const effectiveRingSlices: WheelSlice[] = resolvedSubWheel.slices;

  const safeSliceIdx = Math.min(
    Math.max(0, selectedSliceIdx),
    Math.max(0, effectiveRingSlices.length - 1)
  );
  const currentSlice = effectiveRingSlices[safeSliceIdx] || null;

  const replaceNestedSubWheelSlices = (
    rootSlices: WheelSlice[],
    pathIds: string[],
    leafSlices: WheelSlice[]
  ): WheelSlice[] => {
    if (pathIds.length === 0) return leafSlices;
    const [head, ...rest] = pathIds;
    return rootSlices.map((s) => {
      if (s.id !== head || s.action.type !== "sub_wheel") return s;
      return {
        ...s,
        action: {
          ...s.action,
          slices: replaceNestedSubWheelSlices(s.action.slices, rest, leafSlices),
        },
      };
    });
  };

  const updateRingSlicesExplicit = (
    ring: 1 | 2,
    nextSlices: WheelSlice[],
    pathIds: string[] = []
  ) => {
    const editingGlobalRing2 =
      ring === 2 &&
      config.settings.keepRing2Global &&
      activeProfile.id !== globalProfile.id;

    const targetProfileId = editingGlobalRing2 ? globalProfile.id : activeProfile.id;
    const nextProfiles = config.profiles.map((p) => {
      if (p.id !== targetProfileId) return p;
      if (ring === 1) {
        const updatedRing1 =
          pathIds.length > 0
            ? replaceNestedSubWheelSlices(p.ring1, pathIds, nextSlices)
            : nextSlices;
        return { ...p, ring1: updatedRing1 };
      }
      const updatedRing2 =
        pathIds.length > 0
          ? replaceNestedSubWheelSlices(p.ring2, pathIds, nextSlices)
          : nextSlices;
      return { ...p, ring2: updatedRing2 };
    });
    persistNextConfig({ ...config, profiles: nextProfiles });
  };

  const updateActiveRingSlices = (nextSlices: WheelSlice[]) => {
    updateRingSlicesExplicit(effectiveEditingRing, nextSlices, resolvedSubWheel.validIds);
  };

  const swapSvgRingSlices = (ring: 1 | 2, fromIdx: number, toIdx: number) => {
    if (fromIdx === toIdx) return;
    if (isInsideSubWheel) {
      const copy = [...effectiveRingSlices];
      if (!copy[fromIdx] || !copy[toIdx]) return;
      const tmp = copy[fromIdx];
      copy[fromIdx] = copy[toIdx];
      copy[toIdx] = tmp;
      updateActiveRingSlices(copy);
      setSelectedSliceIdx(toIdx);
      haptics.sliceTick(toIdx, 1);
      return;
    }
    const sourceSlices =
      ring === 1
        ? activeProfile.ring1
        : config.settings.keepRing2Global && activeProfile.id !== globalProfile.id
        ? globalProfile.ring2
        : activeProfile.ring2;
    const copy = [...sourceSlices];
    if (!copy[fromIdx] || !copy[toIdx]) return;
    const tmp = copy[fromIdx];
    copy[fromIdx] = copy[toIdx];
    copy[toIdx] = tmp;
    updateRingSlicesExplicit(ring, copy, []);
    if (currentRingMode === "dual") setEditingRing(ring);
    setSelectedSliceIdx(toIdx);
    haptics.sliceTick(toIdx, ring);
  };

  const applyTileCountPreset = (targetCount: number) => {
    const clamped = Math.max(4, Math.min(12, Math.round(targetCount)));
    if (effectiveEditingRing === 1 && !isInsideSubWheel) {
      const nextProfiles = config.profiles.map((p) =>
        p.id === activeProfile.id ? resizeProfileRing1NonDestructive(p, clamped) : p
      );
      persistNextConfig({ ...config, profiles: nextProfiles });
      setSelectedSliceIdx((prev) => Math.min(prev, clamped - 1));
      return;
    }

    const curCount = effectiveRingSlices.length;
    if (clamped === curCount) return;
    if (clamped < curCount) {
      updateActiveRingSlices(effectiveRingSlices.slice(0, clamped));
      setSelectedSliceIdx((prev) => Math.min(prev, clamped - 1));
    } else {
      const copy = [...effectiveRingSlices];
      while (copy.length < clamped) {
        copy.push({
          id: `sl_${Date.now()}_${copy.length}`,
          label: `Action ${copy.length + 1}`,
          subtitle: "Ctrl+C",
          icon: "Sparkles",
          action: { type: "shortcut", keys: ["Ctrl", "C"] },
        });
      }
      updateActiveRingSlices(copy);
      setSelectedSliceIdx(clamped - 1);
    }
  };

  const changeSliceCount = (delta: number) => {
    applyTileCountPreset(effectiveRingSlices.length + delta);
  };

  const currentTapPresetValue = (() => {
    const tb =
      config.settings.tapBehavior || (config.settings.tapToLockEnabled ? "lock_wheel" : "none");
    if (tb === "lock_wheel") return "lock_wheel";
    if (tb === "none") return "none";
    const act = config.settings.tapAction;
    if (act?.type === "kaona_speech") {
      if (act.mode === "ptt") return "kaona_ptt";
      if (act.mode === "vision_aware") return "kaona_vision";
      if (act.mode === "prompt_architect") return "kaona_architect";
      return "kaona_handsfree";
    }
    if (act?.type === "media" && act.mediaCmd === "play_pause") return "media_play";
    return "kaona_handsfree";
  })();

  const handleTapPresetChange = (val: string) => {
    let tapBehavior: "custom_action" | "lock_wheel" | "none" = "custom_action";
    let tapAction: WheelAction | undefined = config.settings.tapAction;
    let tapActionLabel = config.settings.tapActionLabel || "";
    let tapToLockEnabled = false;

    switch (val) {
      case "kaona_handsfree":
        tapAction = { type: "kaona_speech", mode: "handsfree" };
        tapActionLabel = "Dictée Kaona Flow (Mains Libres · Ctrl+Shift+Alt)";
        break;
      case "kaona_ptt":
        tapAction = { type: "kaona_speech", mode: "ptt" };
        tapActionLabel = "Dictée Kaona Flow (PTT · RightCtrl)";
        break;
      case "kaona_vision":
        tapAction = { type: "kaona_speech", mode: "vision_aware" };
        tapActionLabel = "Dictée Vision-Aware (Alt+!)";
        break;
      case "kaona_architect":
        tapAction = { type: "kaona_speech", mode: "prompt_architect" };
        tapActionLabel = "Prompt Architect IA (Alt+Shift+A)";
        break;
      case "media_play":
        tapAction = { type: "media", mediaCmd: "play_pause" };
        tapActionLabel = "Lecture / Pause Média";
        break;
      case "lock_wheel":
        tapBehavior = "lock_wheel";
        tapToLockEnabled = true;
        tapActionLabel = "Tap-to-Lock";
        break;
      case "none":
        tapBehavior = "none";
        tapActionLabel = "None";
        break;
    }

    persistNextConfig({
      ...config,
      settings: {
        ...config.settings,
        tapBehavior,
        tapAction,
        tapActionLabel,
        tapToLockEnabled,
      },
    });
    showToast(tapActionLabel);
  };

  const applyMxMasterPreset = (
    preset: "alt_space" | "f14_gesture" | "middle" | "ctrl_alt_tab" | "mouse5" | "mouse4",
    slot: 1 | 2 = 1
  ) => {
    let trigger: TriggerBinding;
    switch (preset) {
      case "alt_space":
        trigger = {
          kind: "key",
          mouseButton: "Mouse5",
          key: "Space",
          vk: 32,
          ctrl: false,
          alt: true,
          shift: false,
          win: false,
          label: "Alt + Space",
        };
        break;
      case "f14_gesture":
        trigger = {
          kind: "key",
          mouseButton: "MiddleClick",
          key: "F14",
          vk: 125,
          ctrl: false,
          alt: false,
          shift: false,
          win: false,
          label: "MX Master 3 Thumb Gesture Button (F14)",
        };
        break;
      case "middle":
        trigger = {
          kind: "mouse",
          mouseButton: "MiddleClick",
          key: "F14",
          vk: 125,
          ctrl: false,
          alt: false,
          shift: false,
          win: false,
          label: "Middle Click (MB3)",
        };
        break;
      case "ctrl_alt_tab":
        trigger = {
          kind: "key",
          mouseButton: "MiddleClick",
          key: "Tab",
          vk: 9,
          ctrl: true,
          alt: true,
          shift: false,
          win: false,
          label: "Ctrl+Alt+Tab",
        };
        break;
      case "mouse5":
        trigger = {
          kind: "mouse",
          mouseButton: "Mouse5",
          key: "F14",
          vk: 125,
          ctrl: false,
          alt: false,
          shift: false,
          win: false,
          label: "Mouse 5 (Forward Thumb)",
        };
        break;
      case "mouse4":
        trigger = {
          kind: "mouse",
          mouseButton: "Mouse4",
          key: "F14",
          vk: 125,
          ctrl: false,
          alt: false,
          shift: false,
          win: false,
          label: "Mouse 4 (Back Thumb)",
        };
        break;
    }

    if (slot === 2) {
      persistNextConfig({
        ...config,
        settings: {
          ...config.settings,
          secondaryTrigger: {
            enabled: true,
            kind: trigger.kind,
            mouseButton: trigger.mouseButton,
            key: trigger.key,
            vk: trigger.vk,
            ctrl: trigger.ctrl,
            alt: trigger.alt,
            shift: trigger.shift,
            win: trigger.win,
            label: trigger.label,
          },
        },
      });
      showToast(`#2 → ${trigger.label}`);
      return;
    }

    persistNextConfig({
      ...config,
      settings: { ...config.settings, trigger },
    });
    showToast(trigger.label);
  };

  const openVisualWindowPicker = async (
    target: { mode: "create" } | { mode: "append"; profileId: string }
  ) => {
    setWindowPickerMode(target);
    setLoadingOpenWindows(true);
    try {
      const wins = await wheelBridge.listOpenWindows();
      setOpenWindows(wins || []);
    } finally {
      setLoadingOpenWindows(false);
    }
  };

  const handleSelectOpenWindow = (win: OpenWindowTarget) => {
    if (!windowPickerMode) return;
    const cleanExe = (win.exeName || "").trim();
    if (!cleanExe) return;

    if (windowPickerMode.mode === "append") {
      const nextProfiles = config.profiles.map((p) => {
        if (p.id !== windowPickerMode.profileId) return p;
        const nextExes = Array.from(new Set([...p.matchExes, cleanExe]));
        return { ...p, matchExes: nextExes };
      });
      persistNextConfig({ ...config, profiles: nextProfiles });
      setWindowPickerMode(null);
      showToast(`+ ${cleanExe}`);
      return;
    }

    // Create mode: if a profile already matches this exe, select it; otherwise create a clean one
    const existing = config.profiles.find(
      (p) =>
        !p.isDefault &&
        p.matchExes.some((e) => e.toLowerCase() === cleanExe.toLowerCase())
    );
    if (existing) {
      const nextProfiles = config.profiles.map((p) =>
        p.id === existing.id ? { ...p, enabled: true } : p
      );
      persistNextConfig({
        ...config,
        profiles: nextProfiles,
        settings: { ...config.settings, appProfilesEnabled: true },
      });
      setSelectedProfileId(existing.id);
      setWindowPickerMode(null);
      setActiveTab("wheel");
      showToast(existing.name);
      return;
    }

    const baseAppName = cleanExe
      .replace(/\.exe$/i, "")
      .replace(/[-_]+/g, " ")
      .replace(/\b\w/g, (c) => c.toUpperCase());
    const id = `prof_${Date.now()}`;
    const fresh: WheelProfile = {
      id,
      name: baseAppName || win.title.slice(0, 32) || "App",
      icon: "AppWindow",
      isDefault: false,
      enabled: true,
      matchExes: [cleanExe],
      matchTitles: [],
      ring1: globalProfile.ring1.slice(0, 8).map((s, i) => ({
        ...s,
        id: `${id}_r1_${i}`,
      })),
      ring2: [],
    };
    persistNextConfig({
      ...config,
      profiles: [...config.profiles, fresh],
      settings: { ...config.settings, appProfilesEnabled: true },
    });
    setSelectedProfileId(id);
    setWindowPickerMode(null);
    showToast(`+ ${fresh.name}`);
  };

  const applyThumbGesturePreset = async (
    preset:
      | "sync_logi"
      | "bluetooth_default"
      | "virtual_desktops"
      | "open_apps_fan"
      | "window_management"
      | "media_control"
      | "logi_window_nav"
      | "logi_pan_zoom"
      | "windows_tools"
  ) => {
    if (preset === "sync_logi") {
      setSyncingLogi(true);
      try {
        const res = await wheelBridge.applyLogiSync();
        if (res.ok) {
          setConfig(res.config);
          setLogiSync(res.logiSync);
          showToast("Logi Options+ & Kaona Flow synced!");
        }
      } finally {
        setSyncingLogi(false);
      }
      return;
    }

    const targetProfId = activeProfile.id;
    const nextProfiles = config.profiles.map((p) => {
      if (p.id !== targetProfId) return p;
      const r1 = [...p.ring1];
      while (r1.length < 8) {
        r1.push({
          id: `g_pad_${r1.length}`,
          label: "Action",
          icon: "Sparkles",
          action: { type: "shortcut", keys: ["Ctrl", "C"] },
        });
      }

      if (preset === "bluetooth_default") {
        r1[0] = {
          ...r1[0],
          label: "Apps Ouvertes",
          subtitle: "Haut · Win+Tab",
          icon: "Layers",
          action: { type: "system_action", actionId: "task_view" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "open_windows",
            label: "Apps Ouvertes en Éventail",
          },
        };
        r1[2] = {
          ...r1[2],
          label: "Appareils Bluetooth",
          subtitle: "Droite · Win+K",
          icon: "Bluetooth",
          action: { type: "system_action", actionId: "cast_connect" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "audio_outputs",
            label: "Bluetooth & Sorties Audio",
          },
        };
        r1[4] = {
          ...r1[4],
          label: "Afficher Bureau",
          subtitle: "Bas · Win+D",
          icon: "Monitor",
          action: { type: "system_action", actionId: "show_desktop" },
          pushPast: null,
        };
        r1[6] = {
          ...r1[6],
          label: "Mixeur Apps",
          subtitle: "Gauche · Audio par App",
          icon: "Volume1",
          action: { type: "app_audio", operation: "mute_foreground" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "audio_sessions",
            label: "Mixeur Audio par Application",
          },
        };
      } else if (preset === "virtual_desktops") {
        r1[0] = {
          ...r1[0],
          label: "Apps Ouvertes",
          subtitle: "Haut · Win+Tab",
          icon: "Layers",
          action: { type: "system_action", actionId: "task_view" },
        };
        r1[2] = {
          ...r1[2],
          label: "Bureau Droite",
          subtitle: "Droite · Ctrl+Win+Droite",
          icon: "ArrowRight",
          action: { type: "system_action", actionId: "desktop_right" },
        };
        r1[4] = {
          ...r1[4],
          label: "Afficher Bureau",
          subtitle: "Bas · Win+D",
          icon: "Monitor",
          action: { type: "system_action", actionId: "show_desktop" },
        };
        r1[6] = {
          ...r1[6],
          label: "Bureau Gauche",
          subtitle: "Gauche · Ctrl+Win+Gauche",
          icon: "ArrowLeft",
          action: { type: "system_action", actionId: "desktop_left" },
        };
      } else if (preset === "open_apps_fan") {
        r1[0] = {
          ...r1[0],
          label: "Apps Ouvertes",
          subtitle: "Haut · Fenêtres actives",
          icon: "LayoutGrid",
          action: { type: "system_action", actionId: "task_view" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "open_windows",
            label: "Applications Ouvertes",
          },
        };
        r1[2] = {
          ...r1[2],
          label: "Appareils Bluetooth",
          subtitle: "Droite · Win+K",
          icon: "Bluetooth",
          action: { type: "system_action", actionId: "cast_connect" },
        };
        r1[4] = {
          ...r1[4],
          label: "Scènes & Focus",
          subtitle: "Bas · Cinéma / Studio",
          icon: "Clapperboard",
          action: { type: "scene", sceneId: "scene_cinema_lg" },
        };
        r1[6] = {
          ...r1[6],
          label: "Basculer App",
          subtitle: "Gauche · Alt+Tab",
          icon: "AppWindow",
          action: { type: "system_action", actionId: "switch_apps" },
        };
      } else if (preset === "window_management") {
        r1[0] = {
          ...r1[0],
          label: "Maximiser",
          subtitle: "Haut · Plein écran",
          icon: "Maximize2",
          action: { type: "window_snap", snapMode: "maximize" },
        };
        r1[2] = {
          ...r1[2],
          label: "Moitié Droite",
          subtitle: "Droite · 50 %",
          icon: "PanelRight",
          action: { type: "window_snap", snapMode: "right" },
        };
        r1[4] = {
          ...r1[4],
          label: "Centrer 75%",
          subtitle: "Bas · Focus",
          icon: "Focus",
          action: { type: "window_snap", snapMode: "center75" },
        };
        r1[6] = {
          ...r1[6],
          label: "Moitié Gauche",
          subtitle: "Gauche · 50 %",
          icon: "PanelLeft",
          action: { type: "window_snap", snapMode: "left" },
        };
      } else if (preset === "media_control") {
        r1[0] = {
          ...r1[0],
          label: "Lecture / Pause",
          subtitle: "Haut · Média",
          icon: "Play",
          action: { type: "media", mediaCmd: "play_pause" },
        };
        r1[2] = {
          ...r1[2],
          label: "Sortie Audio",
          subtitle: "Droite · Casque ⇄ Enc.",
          icon: "Headphones",
          action: { type: "audio_device", operation: "cycle_output", flow: "render" },
        };
        r1[4] = {
          ...r1[4],
          label: "Couper Micro",
          subtitle: "Bas · Mute Micro",
          icon: "MicOff",
          action: { type: "system_action", actionId: "mic_mute" },
        };
        r1[6] = {
          ...r1[6],
          label: "Mixeur Apps",
          subtitle: "Gauche · Volume Apps",
          icon: "Volume1",
          action: { type: "app_audio", operation: "mute_foreground" },
          pushPast: {
            mode: "dynamic_sub_fan",
            dynamicKind: "audio_sessions",
            label: "Mixeur Audio par Application",
          },
        };
      } else if (preset === "logi_window_nav") {
        r1[0] = {
          ...r1[0],
          label: "Afficher Bureau",
          subtitle: "Haut · Win+D",
          icon: "Monitor",
          action: { type: "system_action", actionId: "show_desktop" },
        };
        r1[2] = {
          ...r1[2],
          label: "Grille des Apps",
          subtitle: "Droite · Ctrl+Alt+Tab",
          icon: "LayoutGrid",
          action: { type: "system_action", actionId: "app_switcher_menu" },
        };
        r1[4] = {
          ...r1[4],
          label: "Menu Démarrer",
          subtitle: "Bas · Touche Win",
          icon: "Layers",
          action: { type: "system_action", actionId: "start_menu" },
        };
        r1[6] = {
          ...r1[6],
          label: "Basculer App",
          subtitle: "Gauche · Alt+Tab",
          icon: "AppWindow",
          action: { type: "system_action", actionId: "switch_apps" },
        };
      } else if (preset === "logi_pan_zoom") {
        r1[0] = {
          ...r1[0],
          label: "Zoom Avant",
          subtitle: "Haut · Ctrl++",
          icon: "ZoomIn",
          action: { type: "system_action", actionId: "zoom_in" },
        };
        r1[2] = {
          ...r1[2],
          label: "Page Suivante",
          subtitle: "Droite · Alt+Droite",
          icon: "ArrowRight",
          action: { type: "system_action", actionId: "browser_forward" },
        };
        r1[4] = {
          ...r1[4],
          label: "Zoom Arrière",
          subtitle: "Bas · Ctrl+-",
          icon: "ZoomOut",
          action: { type: "system_action", actionId: "zoom_out" },
        };
        r1[6] = {
          ...r1[6],
          label: "Page Précédente",
          subtitle: "Gauche · Alt+Gauche",
          icon: "ArrowLeft",
          action: { type: "system_action", actionId: "browser_back" },
        };
      } else if (preset === "windows_tools") {
        r1[0] = {
          ...r1[0],
          label: "Épingler Au-Dessus",
          subtitle: "Haut · Toujours au 1er plan",
          icon: "Pin",
          action: { type: "system_action", actionId: "pin_window_topmost" },
        };
        r1[2] = {
          ...r1[2],
          label: "Actions Fichier",
          subtitle: "Droite · WebP / WAV / MP4",
          icon: "Image",
          action: { type: "file_quick_action", operation: "img_to_webp" },
        };
        r1[4] = {
          ...r1[4],
          label: "Fenêtre Fantôme",
          subtitle: "Bas · Opacité 75%",
          icon: "Eye",
          action: { type: "system_action", actionId: "ghost_window_opacity" },
        };
        r1[6] = {
          ...r1[6],
          label: "Convertisseur",
          subtitle: "Gauche · Mini-outil",
          icon: "Sliders",
          action: { type: "tool_open", tool: "converter" },
        };
      }

      return { ...p, ring1: r1 };
    });

    persistNextConfig({ ...config, profiles: nextProfiles });
    showToast(`« ${activeProfile.name} » mis à jour`);
  };

  const navItems: Array<{ id: StudioTabId; label: string; icon: string }> = [
    { id: "wheel", label: t(locale, "tab.wheel"), icon: "Compass" },
    { id: "profiles", label: t(locale, "tab.profiles"), icon: "Layers" },
    { id: "macros", label: t(locale, "tab.macros"), icon: "Zap" },
    { id: "tools", label: t(locale, "tab.tools"), icon: "Wrench" },
  ];

  const previewRing2 =
    config.settings.keepRing2Global && activeProfile.id !== globalProfile.id
      ? globalProfile.ring2
      : activeProfile.ring2;
  const hasPreviewOuterRing =
    !isInsideSubWheel && currentRingMode === "dual" && previewRing2.length > 0;
  const previewPrimarySlices = isInsideSubWheel
    ? effectiveRingSlices
    : currentRingMode === "paged_single" && effectiveEditingRing === 2 && previewRing2.length > 0
    ? previewRing2
    : activeProfile.ring1;
  const previewRadii = getRadii(0.78, hasPreviewOuterRing, currentSkin);
  const previewOuterR = hasPreviewOuterRing ? previewRadii.ring2Outer : previewRadii.ring1Outer;
  const previewSize = 468;
  const previewHalf = previewSize / 2;

  const cardinalBadges =
    locale === "fr"
      ? [
          { label: "HAUT", deg: 0 },
          { label: "DROITE", deg: 90 },
          { label: "BAS", deg: 180 },
          { label: "GAUCHE", deg: 270 },
        ]
      : [
          { label: "UP", deg: 0 },
          { label: "RIGHT", deg: 90 },
          { label: "DOWN", deg: 180 },
          { label: "LEFT", deg: 270 },
        ];

  const isMouseButtonUsedAsTrigger = (btn: RemappableMouseButton): boolean => {
    const t1 = config.settings.trigger;
    if (t1.kind === "mouse" && t1.mouseButton === btn) return true;
    const t2 = config.settings.secondaryTrigger;
    if (t2?.enabled && t2.kind === "mouse" && t2.mouseButton === btn) return true;
    return false;
  };

  const setProfileMouseButtonAction = (
    profId: string,
    btn: RemappableMouseButton,
    nextAct: WheelAction | undefined
  ) => {
    const nextProfiles = config.profiles.map((p) => {
      if (p.id !== profId) return p;
      const copy: MouseButtonBindings = { ...(p.mouseButtons || {}) };
      if (!nextAct) {
        delete copy[btn];
      } else {
        copy[btn] = nextAct;
      }
      const hasAny = Boolean(copy.Mouse4 || copy.Mouse5 || copy.MiddleClick);
      return { ...p, mouseButtons: hasAny ? copy : undefined };
    });
    persistNextConfig({ ...config, profiles: nextProfiles });
  };

  const renderMouseButtonsRemapper = (prof: WheelProfile, compact = false) => {
    const isGlobal = !!prof.isDefault || prof.id === "global";
    const buttons: Array<{ id: RemappableMouseButton; labelKey: "mouseRemap.btnBack" | "mouseRemap.btnForward" | "mouseRemap.btnMiddle"; icon: string }> = [
      { id: "Mouse4", labelKey: "mouseRemap.btnBack", icon: "ArrowLeft" },
      { id: "Mouse5", labelKey: "mouseRemap.btnForward", icon: "ArrowRight" },
      { id: "MiddleClick", labelKey: "mouseRemap.btnMiddle", icon: "Mouse" },
    ];

    return (
      <div
        className={
          compact
            ? "pt-2.5 border-t border-[var(--k-line)] space-y-2"
            : "k-card p-5 space-y-3.5"
        }
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-1.5">
              <KaonaIcon name="Mouse" size={13.5} className="text-[var(--k-accent)] shrink-0" />
              <span>{tp(locale, "mouseRemap.title")}</span>
            </div>
            {!compact && (
              <p className="text-[11px] text-[var(--k-dim)] mt-0.5">
                {isGlobal
                  ? tp(locale, "mouseRemap.globalSubtitle")
                  : tp(locale, "mouseRemap.subtitle")}
              </p>
            )}
          </div>

          {!compact && isGlobal && showPersonal && logiSync?.foundLogiOptions && (
            <button
              type="button"
              disabled={syncingLogi}
              onClick={async () => {
                setSyncingLogi(true);
                try {
                  const res = await wheelBridge.applyLogiSync();
                  if (res.ok && res.config) {
                    setConfig(res.config);
                    showToast("Logi Options+ Sync OK");
                  }
                } finally {
                  setSyncingLogi(false);
                }
              }}
              className="px-3 py-1.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-[11px] font-medium text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer"
            >
              <KaonaIcon name="Download" size={12.5} className="text-[var(--k-accent)]" />
              <span>{tp(locale, "mouseRemap.importFromLogi")}</span>
            </button>
          )}
        </div>

        <div className="space-y-1.5">
          {buttons.map((b) => {
            const usedAsTrigger = isMouseButtonUsedAsTrigger(b.id);
            const curAct = prof.mouseButtons?.[b.id];
            const globalAct = !isGlobal ? globalProfile.mouseButtons?.[b.id] : undefined;
            const isRecording =
              recordingMouseBtn?.profileId === prof.id && recordingMouseBtn?.button === b.id;

            let selectValue = "";
            let customDisplay = "";
            if (curAct) {
              if (curAct.type === "system_passthrough") {
                selectValue = "__passthrough__";
              } else if (curAct.type === "macro") {
                selectValue = `macro:${curAct.macroId}`;
              } else {
                const matchedCat = ACTION_CATALOG.find(
                  (it) => JSON.stringify(it.action) === JSON.stringify(curAct)
                );
                if (matchedCat) {
                  selectValue = `cat:${matchedCat.id}`;
                } else {
                  selectValue = "__custom__";
                  const meta = inferSliceMetadata(curAct);
                  customDisplay =
                    curAct.type === "shortcut"
                      ? curAct.keys.join(" + ")
                      : `${trText(locale, meta.label)} (${meta.subtitle})`;
                }
              }
            }

            const defaultOptionLabel = isGlobal
              ? tp(locale, "mouseRemap.osDefault")
              : globalAct
              ? `${tp(locale, "mouseRemap.InheritedGlobal")} (${trText(
                  locale,
                  inferSliceMetadata(globalAct).label
                )})`
              : tp(locale, "mouseRemap.osDefault");

            return (
              <div
                key={b.id}
                className="p-2 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex flex-wrap items-center justify-between gap-2"
              >
                <div className="flex items-center gap-2 min-w-[140px]">
                  <KaonaIcon
                    name={b.icon}
                    size={12.5}
                    className="text-[var(--k-accent)] shrink-0"
                  />
                  <span className="text-[11.5px] font-medium text-[var(--k-fg)] truncate">
                    {tp(locale, b.labelKey)}
                  </span>
                </div>

                {usedAsTrigger ? (
                  <span className="px-2 py-1 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-accent)]/40 text-[10.5px] font-mono text-[var(--k-accent)]">
                    {tp(locale, "mouseRemap.usedAsTrigger")}
                  </span>
                ) : (
                  <div className="flex items-center gap-1.5 flex-1 justify-end min-w-[200px]">
                    <GlassSelect
                      value={selectValue}
                      onChange={(e) => {
                        const v = e.target.value;
                        if (!v) {
                          setProfileMouseButtonAction(prof.id, b.id, undefined);
                          return;
                        }
                        if (v === "__passthrough__") {
                          setProfileMouseButtonAction(prof.id, b.id, {
                            type: "system_passthrough",
                          });
                          return;
                        }
                        if (v.startsWith("macro:")) {
                          const macroId = v.slice(6);
                          setProfileMouseButtonAction(prof.id, b.id, {
                            type: "macro",
                            macroId,
                          });
                          return;
                        }
                        if (v.startsWith("cat:")) {
                          const catId = v.slice(4);
                          const found = ACTION_CATALOG.find((it) => it.id === catId);
                          if (found) {
                            setProfileMouseButtonAction(
                              prof.id,
                              b.id,
                              structuredClone(found.action)
                            );
                          }
                        }
                      }}
                      className="max-w-[215px] flex-1 min-w-0"
                    >
                      <option value="">{defaultOptionLabel}</option>
                      {!isGlobal && (
                        <option value="__passthrough__">
                          {tp(locale, "mouseRemap.forceOsPassthrough")}
                        </option>
                      )}
                      {selectValue === "__custom__" && (
                        <option value="__custom__">{customDisplay}</option>
                      )}
                      {config.macros.length > 0 && (
                        <optgroup label="Macros">
                          {config.macros.map((m) => (
                            <option key={m.id} value={`macro:${m.id}`}>
                              {trText(locale, m.name)}
                            </option>
                          ))}
                        </optgroup>
                      )}
                      <optgroup label={tp(locale, "mouseRemap.assignAction")}>
                        {ACTION_CATALOG.filter((it) => it.action.type !== "sub_wheel").map(
                          (it) => (
                            <option key={it.id} value={`cat:${it.id}`}>
                              {trText(locale, it.label)} — {it.subtitle}
                            </option>
                          )
                        )}
                      </optgroup>
                    </GlassSelect>

                    <button
                      type="button"
                      onClick={() =>
                        setRecordingMouseBtn(
                          isRecording ? null : { profileId: prof.id, button: b.id }
                        )
                      }
                      className={`h-7 px-2 rounded-lg border text-[10.5px] font-medium flex items-center gap-1 cursor-pointer shrink-0 transition ${
                        isRecording
                          ? "bg-amber-500/20 border-amber-400 text-amber-200 animate-pulse"
                          : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)] hover:text-[var(--k-fg)]"
                      }`}
                      title={tp(locale, "mouseRemap.assignShortcut")}
                    >
                      <KaonaIcon name="Keyboard" size={11.5} className="text-[var(--k-accent)]" />
                      <span className="hidden sm:inline">
                        {isRecording
                          ? tp(locale, "mouseRemap.pressKeys")
                          : tp(locale, "mouseRemap.assignShortcut")}
                      </span>
                    </button>

                    {curAct && (
                      <button
                        type="button"
                        onClick={() => setProfileMouseButtonAction(prof.id, b.id, undefined)}
                        className="w-7 h-7 rounded-lg bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[var(--k-dim)] hover:text-rose-400 flex items-center justify-center cursor-pointer shrink-0"
                        title={tp(locale, "mouseRemap.resetBtn")}
                      >
                        <KaonaIcon name="RotateCcw" size={11} />
                      </button>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  };

  const renderBugReportForm = (isModal: boolean) => (
    <form onSubmit={handleSubmitBugReport} className="space-y-3.5">
      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2">
        {(
          [
            { id: "bug", label: t(locale, "bug.catBug"), icon: "Bug" },
            { id: "crash", label: t(locale, "bug.catCrash"), icon: "AlertTriangle" },
            { id: "ui", label: t(locale, "bug.catUi"), icon: "Palette" },
            { id: "performance", label: t(locale, "bug.catPerf"), icon: "Zap" },
            { id: "other", label: t(locale, "bug.catOther"), icon: "Sparkles" },
          ] as const
        ).map((cat) => {
          const active = bugCategory === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              onClick={() => setBugCategory(cat.id)}
              className={`p-2.5 rounded-xl border text-left text-xs flex items-center gap-2 cursor-pointer transition ${
                active
                  ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                  : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
              }`}
            >
              <KaonaIcon
                name={cat.icon}
                size={13}
                className={active ? "text-[var(--k-accent)] shrink-0" : "text-[var(--k-dim)] shrink-0"}
              />
              <span className="truncate font-medium">{cat.label}</span>
            </button>
          );
        })}
      </div>

      <div>
        <div className="flex items-center justify-between mb-1">
          <label className="block text-[11px] text-[var(--k-dim)]">
            {t(locale, "bug.details")}
          </label>
          <span className="text-[10px] font-mono text-[var(--k-dim)]">
            {bugMessage.trim().length} / 2000
          </span>
        </div>
        <textarea
          rows={4}
          maxLength={2000}
          value={bugMessage}
          onChange={(e) => setBugMessage(e.target.value)}
          placeholder={t(locale, "bug.detailsPlaceholder")}
          className="w-full p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] resize-none focus:outline-none focus:border-[var(--k-accent)]"
        />
      </div>

      <div>
        <label className="block text-[11px] text-[var(--k-dim)] mb-1">
          {t(locale, "bug.contact")}
        </label>
        <input
          type="text"
          maxLength={200}
          value={bugContact}
          onChange={(e) => setBugContact(e.target.value)}
          placeholder={t(locale, "bug.contactPlaceholder")}
          className="w-full h-9 px-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none focus:border-[var(--k-accent)]"
        />
      </div>

      <div className="flex flex-col sm:flex-row sm:items-center gap-3 text-xs text-[var(--k-muted)]">
        <label className="flex items-center gap-2 cursor-pointer">
          <KaonaToggle
            checked={bugIncludeDiag}
            onChange={(on) => setBugIncludeDiag(on)}
          />
          <span>{t(locale, "bug.includeDiag")}</span>
        </label>
      </div>

      {bugFeedback && (
        <div
          className={`px-3 py-2 rounded-xl border text-xs flex items-center gap-2 ${
            bugFeedback.ok
              ? "bg-emerald-500/10 border-emerald-400/40 text-emerald-300"
              : "bg-rose-500/10 border-rose-400/40 text-rose-300"
          }`}
        >
          <KaonaIcon name={bugFeedback.ok ? "CheckCircle2" : "AlertTriangle"} size={14} />
          <span>{bugFeedback.msg}</span>
        </div>
      )}

      <div className="flex items-center justify-end gap-2 pt-1">
        {isModal && (
          <button
            type="button"
            onClick={() => setBugModalOpen(false)}
            className="px-3.5 py-2 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] cursor-pointer"
          >
            {t(locale, "bug.cancel")}
          </button>
        )}
        <button
          type="submit"
          disabled={bugSubmitting || bugMessage.trim().length < 8}
          className="k-btn-accent px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-2 disabled:opacity-50 cursor-pointer"
        >
          <KaonaIcon name="Send" size={13} />
          <span>{bugSubmitting ? t(locale, "bug.sending") : t(locale, "bug.send")}</span>
        </button>
      </div>
    </form>
  );

  return (
    <div className="kaona-shell">
      {/* Zero-Banding Living Cover */}
      {config.settings.livingCover && (
        <div className="living-cover" aria-hidden="true">
          <div className="living-cover__blob living-cover__blob--0" />
          <div className="living-cover__blob living-cover__blob--1" />
          <div className="living-cover__blob living-cover__blob--2" />
          <div className="living-cover__dither" />
        </div>
      )}

      {/* ─── LEFT SIDEBAR (Orb Soft Transparent PNG + Clean Kaona Header) ─── */}
      <aside className="kaona__side">
        {/* Suite header (as in Kaona Capture): the Kaona Wheel logo at 28 px, 10 px gap, wordmark. */}
        <div className="flex items-center gap-2.5 px-2.5 pt-0.5 pb-3.5 app-drag-region">
          <img
            src="./kaona-wheel-icon.png"
            alt=""
            className="kaona-side-logo w-7 h-7 object-contain shrink-0 select-none pointer-events-none"
          />
          <div className="min-w-0 flex-1">
            <div className="kaona-brand-wordmark truncate">
              Kaona <span className="brand__light">Wheel</span>
            </div>
            {config.settings.paused && (
              <div className="flex items-center gap-1.5 text-[11px] text-amber-400 mt-0.5">
                <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                <span className="truncate">{t(locale, "topbar.paused")}</span>
              </div>
            )}
          </div>
        </div>

        <nav ref={navPillRef} className="flex-1 space-y-1">
          {navItems.map((item) => {
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                data-kpill-key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium transition cursor-pointer ${
                  active
                    ? "k-btn-accent"
                    : "text-[var(--k-muted)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel)]"
                }`}
              >
                <KaonaIcon name={item.icon} size={16} className="shrink-0" />
                <span className="whitespace-nowrap">{item.label}</span>
                {item.id === "settings" && appInfo?.upToDate === false && (
                  <span className="ml-auto w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                )}
              </button>
            );
          })}
        </nav>

        {/* Bottom Quick Controls */}
        <div className="pt-3 border-t border-[var(--k-line)] space-y-2">
          <button
            type="button"
            onClick={() => {
              setActiveTab("settings");
              setSettingsCategory("kaona_cloud");
            }}
            className="w-full py-2 px-3 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs flex items-center justify-between gap-2 cursor-pointer transition"
            title="Kaona ID Cloud Sync"
          >
            <div className="flex items-center gap-2 min-w-0">
              <KaonaIcon
                name="Cloud"
                size={13.5}
                className={kaonaAccount.signedIn ? "text-emerald-400 shrink-0" : "text-[var(--k-accent)] shrink-0"}
              />
              <span className="truncate text-[var(--k-fg)] font-medium">
                {kaonaAccount.signedIn
                  ? `@${kaonaAccount.user?.handle || kaonaAccount.user?.email?.split("@")[0] || "kaona"}`
                  : "Kaona ID Cloud"}
              </span>
            </div>
            <span
              className={`w-2 h-2 rounded-full shrink-0 ${
                kaonaAccount.syncing
                  ? "bg-amber-400 animate-pulse"
                  : kaonaAccount.signedIn
                  ? "bg-emerald-400"
                  : "bg-[var(--k-dim)]"
              }`}
            />
          </button>

          <div className="flex flex-wrap gap-1.5">
            <button
              type="button"
              onClick={() => wheelBridge.openDropShelf()}
              className="flex-1 min-w-fit py-2 px-2.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] font-medium text-[var(--k-muted)] hover:text-[var(--k-fg)] flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition"
              title={tp(locale, "shelf.title")}
            >
              <KaonaIcon name="Layers" size={12.5} className="text-[var(--k-accent)] shrink-0" />
              <span>{tp(locale, "shelf.title")}</span>
            </button>

            <button
              type="button"
              onClick={() => setOnboardingOpen(true)}
              className="flex-1 min-w-fit py-2 px-2.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] font-medium text-[var(--k-muted)] hover:text-[var(--k-fg)] flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition"
              title={tp(locale, "onb.wizardBtn")}
            >
              <KaonaIcon name="Shield" size={12.5} className="text-[var(--k-accent)] shrink-0" />
              <span>{tp(locale, "onb.wizardBtn")}</span>
            </button>
          </div>

          <button
            type="button"
            onClick={() => wheelBridge.triggerTestOverlay()}
            className="w-full k-btn-accent py-2.5 px-3 rounded-xl text-xs font-medium flex items-center justify-center gap-2 cursor-pointer"
          >
            <KaonaIcon name="Sparkles" size={14} />
            <span>{t(locale, "topbar.testWheel")}</span>
          </button>

          <button
            type="button"
            onClick={() =>
              persistNextConfig({
                ...config,
                settings: { ...config.settings, paused: !config.settings.paused },
              })
            }
            className="w-full py-2 px-3 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] flex items-center justify-center gap-2 cursor-pointer"
          >
            <KaonaIcon name={config.settings.paused ? "Play" : "Pause"} size={13} />
            <span>
              {config.settings.paused ? t(locale, "topbar.paused") : t(locale, "topbar.pause")}
            </span>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("settings");
              if (appInfo?.upToDate === false) {
                setSettingsCategory("updates");
              }
              wheelBridge
                .checkForUpdates()
                .then((info) => setAppInfo(info))
                .catch(() => {});
            }}
            className={`w-full flex items-center gap-2.5 px-3 py-2.5 rounded-xl text-xs font-medium transition cursor-pointer ${
              activeTab === "settings"
                ? "k-btn-accent"
                : "text-[var(--k-muted)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel)] border border-transparent hover:border-[var(--k-line)]"
            }`}
          >
            <KaonaIcon name="Settings" size={15} />
            <span>{t(locale, "tab.settings")}</span>
            {appInfo?.upToDate === false && (
              <span className="ml-auto w-2 h-2 rounded-full bg-amber-400 shrink-0" />
            )}
          </button>
        </div>
      </aside>

      {/* ─── MAIN WORKSPACE ─── */}
      <main className="kaona__main">
        <header className="kaona__topbar">
          <div className="kaona__topbar-drag">
            <span className="text-xs font-medium text-[var(--k-muted)] truncate">
              {activeTab === "settings"
                ? t(locale, "tab.settings")
                : navItems.find((n) => n.id === activeTab)?.label}
            </span>
            {accountIsAdmin && previewNonAdmin && (
              <span className="px-2 py-0.5 rounded-md border border-[var(--k-line-strong)] text-[10.5px] text-[var(--k-muted)] whitespace-nowrap">
                {ts(locale, "preview.badge")}
              </span>
            )}
          </div>

          {statusToast && (
            <div className="flex items-center gap-2.5 app-no-drag">
              <span className="px-2.5 py-1 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-accent)] text-[11px] text-[var(--k-accent)]">
                {statusToast}
              </span>
            </div>
          )}
        </header>

        <div className="kaona__content">
          {/* ═══════════ TAB 1: ROUE & GESTES ═══════════ */}
          {activeTab === "wheel" && (
            <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
              <div className="xl:col-span-5 space-y-4">
                <div className="k-card p-4 space-y-3">
                  {/* Profile Mode Badge / Selector + Instant Profile Delete + Ring 1 / Ring 2 Switcher */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {!appProfilesEnabled ? (
                        <button
                          type="button"
                          onClick={() => setActiveTab("profiles")}
                          className="h-8 px-2.5 rounded-lg bg-[var(--k-panel-2)] hover:bg-[var(--k-panel)] border border-[var(--k-accent)]/50 text-[11.5px] font-medium text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer transition max-w-[270px]"
                          title={getProfileModeText(locale, "globalOnlyDesc")}
                        >
                          <KaonaIcon name="Compass" size={13} className="text-[var(--k-accent)] shrink-0" />
                          <span className="truncate">{getProfileModeText(locale, "globalActiveBadge")}</span>
                        </button>
                      ) : (
                        <>
                          <GlassSelect
                            value={activeProfile.id}
                            onChange={(e) => {
                              setSelectedProfileId(e.target.value);
                              setSubWheelPath([]);
                              setSelectedSliceIdx(0);
                            }}
                            className="max-w-[185px]"
                          >
                            {config.profiles.map((p) => (
                              <option key={p.id} value={p.id}>
                                {trText(locale, p.name)}
                                {p.enabled === false ? ` (${t(locale, "profiles.disabled")})` : ""}
                              </option>
                            ))}
                          </GlassSelect>

                          {!activeProfile.isDefault && activeProfile.id !== "global" && (
                            <button
                              type="button"
                              onClick={() => deleteProfileById(activeProfile.id)}
                              className="h-8 w-8 rounded-lg bg-[var(--k-panel)] hover:bg-rose-500/15 border border-[var(--k-line)] hover:border-rose-400/40 text-[var(--k-dim)] hover:text-rose-400 flex items-center justify-center cursor-pointer shrink-0"
                              title={t(locale, "wheel.deleteProfile")}
                            >
                              <KaonaIcon name="Trash2" size={13} />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              setSelectedProfileId(globalProfile.id);
                              setSubWheelPath([]);
                              setSelectedSliceIdx(0);
                              persistNextConfig({
                                ...config,
                                settings: {
                                  ...config.settings,
                                  appProfilesEnabled: false,
                                  manualProfileOverride: null,
                                },
                              });
                              showToast(getProfileModeText(locale, "globalOnlyTitle"));
                            }}
                            className="h-8 px-2 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] text-[var(--k-muted)] hover:text-[var(--k-fg)] flex items-center gap-1 cursor-pointer shrink-0"
                            title={getProfileModeText(locale, "globalOnlyTitle")}
                          >
                            <KaonaIcon name="Compass" size={12.5} className="text-[var(--k-accent)]" />
                            <span>Global</span>
                          </button>
                        </>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5">
                      <div className="flex items-center gap-0.5 p-0.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)]">
                        <button
                          type="button"
                          disabled={historyCounts.undo === 0}
                          onClick={undoConfigChange}
                          className="w-7 h-6 rounded-md flex items-center justify-center text-[var(--k-muted)] hover:text-[var(--k-fg)] disabled:opacity-35 cursor-pointer transition"
                          title="Ctrl+Z"
                        >
                          <KaonaIcon name="Undo2" size={12.5} />
                        </button>
                        <button
                          type="button"
                          disabled={historyCounts.redo === 0}
                          onClick={redoConfigChange}
                          className="w-7 h-6 rounded-md flex items-center justify-center text-[var(--k-muted)] hover:text-[var(--k-fg)] disabled:opacity-35 cursor-pointer transition"
                          title="Ctrl+Y"
                        >
                          <KaonaIcon name="Redo2" size={12.5} />
                        </button>
                      </div>

                      <div className="flex items-center gap-1 p-0.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)]">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingRing(1);
                            setSubWheelPath([]);
                            setSelectedSliceIdx(0);
                          }}
                          className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                            effectiveEditingRing === 1 ? "k-btn-accent" : "text-[var(--k-muted)]"
                          }`}
                        >
                          {currentRingMode === "paged_single"
                            ? `Page 1 (${activeProfile.ring1.length})`
                            : `${t(locale, "overlay.ring")} 1 (${activeProfile.ring1.length})`}
                        </button>
                        {currentRingMode !== "single" && (
                          <button
                            type="button"
                            onClick={() => {
                              setEditingRing(2);
                              setSubWheelPath([]);
                              setSelectedSliceIdx(0);
                            }}
                            className={`px-2.5 py-1 rounded-md text-xs font-medium cursor-pointer ${
                              effectiveEditingRing === 2 ? "k-btn-accent" : "text-[var(--k-muted)]"
                            }`}
                          >
                            {currentRingMode === "paged_single"
                              ? `Page 2 (${previewRing2.length})`
                              : `${t(locale, "overlay.ring")} 2 (${previewRing2.length})`}
                          </button>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Ring Architecture Switcher (Localized across 15 languages) */}
                  <div className="flex flex-wrap gap-1.5">
                    {WHEEL_RING_MODES.map((rm) => {
                      const active = currentRingMode === rm.id;
                      const shortLbl = getRingModeLabel(locale, rm.id);
                      return (
                        <button
                          key={rm.id}
                          type="button"
                          onClick={() => {
                            if (rm.id === "single" && editingRing === 2) {
                              setEditingRing(1);
                              setSubWheelPath([]);
                              setSelectedSliceIdx(0);
                            }
                            persistNextConfig({
                              ...config,
                              settings: { ...config.settings, wheelRingMode: rm.id },
                            });
                          }}
                          className={`flex-1 min-w-fit px-2.5 py-1.5 rounded-lg border text-[10.5px] font-medium flex items-center justify-center gap-1.5 whitespace-nowrap cursor-pointer transition ${
                            active
                              ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                              : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                          }`}
                          title={shortLbl}
                        >
                          <KaonaIcon
                            name={rm.icon}
                            size={11.5}
                            className={active ? "text-[var(--k-accent)] shrink-0" : "text-[var(--k-dim)] shrink-0"}
                          />
                          <span>{shortLbl}</span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Nested Sub-Wheel Folder Breadcrumb Bar */}
                  {isInsideSubWheel && (
                    <div className="px-3 py-2 rounded-xl bg-[var(--k-panel-2)] border border-[var(--k-accent)]/50 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5 text-xs min-w-0">
                        <KaonaIcon
                          name="FolderOpen"
                          size={13.5}
                          className="text-[var(--k-accent)] shrink-0"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            setSubWheelPath([]);
                            setSelectedSliceIdx(0);
                          }}
                          className="text-[var(--k-muted)] hover:text-[var(--k-fg)] cursor-pointer truncate"
                        >
                          {tp(locale, "folder.breadcrumbRoot")}
                        </button>
                        {resolvedSubWheel.trail.map((crumb, cIdx) => (
                          <React.Fragment key={crumb.id}>
                            <span className="text-[var(--k-dim)]">›</span>
                            <button
                              type="button"
                              onClick={() => {
                                setSubWheelPath(
                                  resolvedSubWheel.validIds.slice(0, cIdx + 1)
                                );
                                setSelectedSliceIdx(0);
                              }}
                              className="font-semibold text-[var(--k-accent)] truncate cursor-pointer"
                            >
                              {trText(locale, crumb.label)}
                            </button>
                          </React.Fragment>
                        ))}
                      </div>

                      <button
                        type="button"
                        onClick={() => {
                          setSubWheelPath((prev) => prev.slice(0, -1));
                          setSelectedSliceIdx(0);
                        }}
                        className="px-2.5 py-1 rounded-lg bg-[var(--k-surface)] hover:bg-[var(--k-panel)] border border-[var(--k-line-strong)] text-[11px] font-medium text-[var(--k-fg)] cursor-pointer shrink-0"
                      >
                        {tp(locale, "folder.backToMainWheel")}
                      </button>
                    </div>
                  )}

                  {/* Interactive Zero-Crop SVG Wheel Preview (1:1 Skinned Live Renderer + Direct Drag-Swap) */}
                  <div className="w-full max-w-[440px] aspect-square mx-auto p-1.5 flex items-center justify-center">
                    <svg
                      viewBox={`0 0 ${previewSize} ${previewSize}`}
                      className="w-full h-full overflow-visible select-none"
                    >
                      {currentSkin !== "floating_pills" && (
                        <circle
                          cx={previewHalf}
                          cy={previewHalf}
                          r={previewOuterR + 6}
                          fill="var(--k-wheel-bg)"
                          stroke={currentSkin === "soft_aura" ? "none" : "var(--k-line-strong)"}
                          strokeWidth={1}
                        />
                      )}

                      {cardinalBadges.map((cb) => {
                        const pt = polarToCartesian(
                          previewHalf,
                          previewHalf,
                          previewOuterR + 22,
                          cb.deg
                        );
                        return (
                          <text
                            key={cb.label}
                            x={pt.x}
                            y={pt.y}
                            textAnchor="middle"
                            dominantBaseline="central"
                            fill="var(--k-dim)"
                            fontSize="9"
                            fontFamily="ui-monospace, SFMono-Regular, Consolas, monospace"
                            letterSpacing="0.06em"
                          >
                            {cb.label}
                          </text>
                        );
                      })}

                      {/* Skinned Preview Primary Ring */}
                      {(() => {
                        const primaryEditRing: 1 | 2 =
                          !isInsideSubWheel &&
                          currentRingMode === "paged_single" &&
                          effectiveEditingRing === 2
                            ? 2
                            : 1;
                        return renderStyledWheelRing({
                          slices: previewPrimarySlices,
                          cx: previewHalf,
                          cy: previewHalf,
                          innerR: previewRadii.ring1Inner,
                          outerR: previewRadii.ring1Outer,
                          skin: currentSkin,
                          locale,
                          isOuterRing: false,
                          sizeScale: 0.78,
                          selectedIdx:
                            !isInsideSubWheel &&
                            currentRingMode === "dual" &&
                            effectiveEditingRing === 2
                              ? -1
                              : safeSliceIdx,
                          dragSourceIdx:
                            svgDragSource?.ring === primaryEditRing ? svgDragSource.idx : -1,
                          dragTargetIdx:
                            svgDragSource?.ring === primaryEditRing && svgDragTargetIdx !== null
                              ? svgDragTargetIdx
                              : -1,
                          interactiveCursor: true,
                          onSliceClick: (sl, idx) => {
                            if (!isInsideSubWheel && currentRingMode === "dual") {
                              setEditingRing(1);
                            }
                            if (
                              idx === safeSliceIdx &&
                              sl.action.type === "sub_wheel"
                            ) {
                              setSubWheelPath([...resolvedSubWheel.validIds, sl.id]);
                              setSelectedSliceIdx(0);
                              haptics.pushPastBloom();
                              return;
                            }
                            setSelectedSliceIdx(idx);
                            haptics.sliceTick(idx, 1);
                          },
                          onSliceContextMenu: (sl, idx, e) => {
                            e.preventDefault();
                            if (sl.action.type === "sub_wheel") {
                              setSubWheelPath([...resolvedSubWheel.validIds, sl.id]);
                              setSelectedSliceIdx(0);
                              haptics.pushPastBloom();
                            } else {
                              setSelectedSliceIdx(idx);
                            }
                          },
                          onSlicePointerDown: (_sl, idx, e) => {
                            if (e.button === 0) {
                              setSvgDragSource({ ring: primaryEditRing, idx });
                              setSvgDragTargetIdx(null);
                            }
                          },
                          onSlicePointerEnter: (_sl, idx) => {
                            if (
                              svgDragSource &&
                              svgDragSource.ring === primaryEditRing &&
                              svgDragSource.idx !== idx
                            ) {
                              setSvgDragTargetIdx(idx);
                            }
                          },
                          onSlicePointerUp: (_sl, idx) => {
                            if (
                              svgDragSource &&
                              svgDragSource.ring === primaryEditRing &&
                              svgDragSource.idx !== idx
                            ) {
                              swapSvgRingSlices(primaryEditRing, svgDragSource.idx, idx);
                            }
                            setSvgDragSource(null);
                            setSvgDragTargetIdx(null);
                          },
                        });
                      })()}

                      {/* Skinned Preview Outer Ring (shown only in Dual Concentric mode) */}
                      {hasPreviewOuterRing &&
                        renderStyledWheelRing({
                          slices: previewRing2,
                          cx: previewHalf,
                          cy: previewHalf,
                          innerR: previewRadii.ring2Inner,
                          outerR: previewRadii.ring2Outer,
                          skin: currentSkin,
                          locale,
                          isOuterRing: true,
                          sizeScale: 0.78,
                          selectedIdx: effectiveEditingRing === 2 ? safeSliceIdx : -1,
                          dragSourceIdx: svgDragSource?.ring === 2 ? svgDragSource.idx : -1,
                          dragTargetIdx:
                            svgDragSource?.ring === 2 && svgDragTargetIdx !== null
                              ? svgDragTargetIdx
                              : -1,
                          interactiveCursor: true,
                          onSliceClick: (sl, idx) => {
                            setEditingRing(2);
                            if (
                              effectiveEditingRing === 2 &&
                              idx === safeSliceIdx &&
                              sl.action.type === "sub_wheel"
                            ) {
                              setSubWheelPath([sl.id]);
                              setSelectedSliceIdx(0);
                              haptics.pushPastBloom();
                              return;
                            }
                            setSelectedSliceIdx(idx);
                            haptics.sliceTick(idx, 2);
                          },
                          onSlicePointerDown: (_sl, idx, e) => {
                            if (e.button === 0) {
                              setSvgDragSource({ ring: 2, idx });
                              setSvgDragTargetIdx(null);
                            }
                          },
                          onSlicePointerEnter: (_sl, idx) => {
                            if (
                              svgDragSource &&
                              svgDragSource.ring === 2 &&
                              svgDragSource.idx !== idx
                            ) {
                              setSvgDragTargetIdx(idx);
                            }
                          },
                          onSlicePointerUp: (_sl, idx) => {
                            if (
                              svgDragSource &&
                              svgDragSource.ring === 2 &&
                              svgDragSource.idx !== idx
                            ) {
                              swapSvgRingSlices(2, svgDragSource.idx, idx);
                            }
                            setSvgDragSource(null);
                            setSvgDragTargetIdx(null);
                          },
                        })}

                      {/* Center Hub Preview (acts as Back button when inside a Sub-Wheel folder) */}
                      <foreignObject
                        x={previewHalf - previewRadii.hubRadius}
                        y={previewHalf - previewRadii.hubRadius}
                        width={previewRadii.hubRadius * 2}
                        height={previewRadii.hubRadius * 2}
                      >
                        <div
                          onClick={() => {
                            if (isInsideSubWheel) {
                              setSubWheelPath((prev) => prev.slice(0, -1));
                              setSelectedSliceIdx(0);
                            }
                          }}
                          className={`relative w-full h-full rounded-full overflow-hidden flex flex-col items-center justify-between text-center px-1.5 py-2 border border-[var(--k-line-strong)] ${
                            isInsideSubWheel ? "cursor-pointer hover:border-[var(--k-accent)]" : ""
                          }`}
                          style={{ backgroundColor: "var(--k-wheel-hub)" }}
                        >
                          {config.settings.albumCoverHubBg !== false &&
                            media.hasSession &&
                            Boolean(media.thumbnailDataUrl) && (
                              <>
                                <img
                                  src={media.thumbnailDataUrl}
                                  alt=""
                                  className="absolute inset-0 w-full h-full object-cover pointer-events-none select-none"
                                  style={{
                                    opacity: media.isPlaying ? 0.24 : 0.13,
                                    filter: "brightness(0.56) contrast(1.04) saturate(0.84)",
                                  }}
                                />
                                <div
                                  className="absolute inset-0 rounded-full pointer-events-none"
                                  style={{
                                    background:
                                      "radial-gradient(circle, rgba(10, 12, 18, 0.22) 0%, rgba(10, 12, 18, 0.66) 100%)",
                                  }}
                                />
                              </>
                            )}
                          {isInsideSubWheel ? (
                            <span className="relative z-10 text-[8px] text-[var(--k-accent)] font-mono uppercase truncate max-w-[68px]">
                              ← {tp(locale, "wheel.backToParent")}
                            </span>
                          ) : activeProfile.id !== "global" && !activeProfile.isDefault ? (
                            <span className="relative z-10 text-[8px] text-[var(--k-muted)] font-medium truncate max-w-[66px]">
                              {shortProfileLabel(trText(locale, activeProfile.name))}
                            </span>
                          ) : (
                            <span className="relative z-10 h-2.5" aria-hidden="true" />
                          )}
                          <span className="relative z-10 text-[9.5px] font-semibold text-[var(--k-fg)] truncate max-w-[78px]">
                            {trText(locale, currentSlice?.label) ||
                              (media.hasSession && media.title ? media.title : "Kaona Hub")}
                          </span>
                          <div className="relative z-10 flex items-center justify-center gap-1 text-[var(--k-accent)]">
                            <KaonaIcon name="SkipBack" size={8} className="text-[var(--k-dim)]" />
                            <KaonaIcon name={media.isPlaying ? "Pause" : "Play"} size={9.5} />
                            <KaonaIcon name="SkipForward" size={8} className="text-[var(--k-dim)]" />
                          </div>
                        </div>
                      </foreignObject>
                    </svg>
                  </div>

                  {/* Quick Visual Skin Selector (6 Skins in 1 Click — 15 Languages) */}
                  <div className="space-y-1.5 pt-1 border-t border-[var(--k-line)]">
                    <div className="flex items-center justify-between text-[11px] text-[var(--k-dim)]">
                      <span>{tp(locale, "studio.wheelSkinLabel")}</span>
                      <span className="font-mono text-[10px] text-[var(--k-accent)]">
                        {getSkinLabel(locale, currentSkin)}
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-1.5">
                      {WHEEL_SKINS.map((sk) => {
                        const active = currentSkin === sk.id;
                        const skLbl = getSkinLabel(locale, sk.id);
                        return (
                          <button
                            key={sk.id}
                            type="button"
                            onClick={() =>
                              persistNextConfig({
                                ...config,
                                settings: { ...config.settings, wheelSkin: sk.id },
                              })
                            }
                            className={`px-2 py-1.5 rounded-lg border text-[10.5px] font-medium flex items-center gap-1.5 cursor-pointer transition ${
                              active
                                ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                                : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                            }`}
                            title={skLbl}
                          >
                            <KaonaIcon
                              name={sk.icon}
                              size={11.5}
                              className={active ? "text-[var(--k-accent)] shrink-0" : "text-[var(--k-dim)] shrink-0"}
                            />
                            <span className="truncate">{skLbl}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Non-Destructive Tile Count Presets (4 · 6 · 8 · 10 · 12) + Fine Step */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[var(--k-line)]">
                    <span className="text-xs text-[var(--k-muted)]">
                      {tp(locale, "studio.tilesCountLabel")} :{" "}
                      <strong className="text-[var(--k-fg)]">{effectiveRingSlices.length}</strong>
                    </span>
                    <div className="flex items-center gap-1">
                      {TILE_COUNT_PRESETS.map((n) => {
                        const active = effectiveRingSlices.length === n;
                        return (
                          <button
                            key={n}
                            type="button"
                            onClick={() => applyTileCountPreset(n)}
                            className={`w-7 h-7 rounded-lg border text-xs font-mono cursor-pointer transition ${
                              active
                                ? "k-btn-accent font-semibold"
                                : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                            }`}
                          >
                            {n}
                          </button>
                        );
                      })}
                      <button
                        type="button"
                        onClick={() => changeSliceCount(-1)}
                        disabled={effectiveRingSlices.length <= 4}
                        className="px-2 h-7 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] disabled:opacity-40 border border-[var(--k-line)] text-xs font-mono cursor-pointer"
                      >
                        −
                      </button>
                      <button
                        type="button"
                        onClick={() => changeSliceCount(1)}
                        disabled={effectiveRingSlices.length >= 12}
                        className="px-2 h-7 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] disabled:opacity-40 border border-[var(--k-line)] text-xs font-mono cursor-pointer"
                      >
                        +
                      </button>
                    </div>
                  </div>

                  {/* Drag-Swap Hint + Copy / Paste Tile Toolbar */}
                  <div className="flex flex-wrap items-center justify-between gap-1.5 pt-1">
                    <span className="text-[10.5px] text-[var(--k-dim)] truncate">
                      {tp(locale, "wheel.swapHint")}
                    </span>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        disabled={!currentSlice}
                        onClick={() => {
                          if (!currentSlice) return;
                          setCopiedSlice(structuredClone(currentSlice));
                          showToast(tp(locale, "wheel.copyTile"));
                        }}
                        className="px-2 py-1 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[10.5px] text-[var(--k-muted)] hover:text-[var(--k-fg)] flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        <KaonaIcon name="Copy" size={11} className="text-[var(--k-accent)]" />
                        <span>{tp(locale, "wheel.copyTile")}</span>
                      </button>
                      <button
                        type="button"
                        disabled={!copiedSlice || !currentSlice}
                        onClick={() => {
                          if (!copiedSlice || !currentSlice) return;
                          const cloned = structuredClone(copiedSlice);
                          cloned.id = currentSlice.id;
                          const next = effectiveRingSlices.map((s, i) =>
                            i === safeSliceIdx ? cloned : s
                          );
                          updateActiveRingSlices(next);
                          showToast(tp(locale, "wheel.pasteTile"));
                        }}
                        className="px-2 py-1 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[10.5px] text-[var(--k-muted)] hover:text-[var(--k-fg)] flex items-center gap-1 cursor-pointer disabled:opacity-40"
                      >
                        <KaonaIcon
                          name="ClipboardPaste"
                          size={11}
                          className="text-[var(--k-accent)]"
                        />
                        <span>{tp(locale, "wheel.pasteTile")}</span>
                      </button>
                    </div>
                  </div>

                  {/* Drag-and-Drop Swappable Slice List */}
                  <div className="space-y-1 max-h-52 overflow-y-auto pr-1">
                    {effectiveRingSlices.map((sl, idx) => {
                      const active = idx === safeSliceIdx;
                      const isDropTarget =
                        dragSliceIdx !== null &&
                        dragOverSliceIdx === idx &&
                        dragSliceIdx !== idx;
                      const isFolder = sl.action.type === "sub_wheel";
                      return (
                        <div
                          key={sl.id}
                          draggable
                          onDragStart={() => setDragSliceIdx(idx)}
                          onDragOver={(e) => {
                            e.preventDefault();
                            if (dragOverSliceIdx !== idx) setDragOverSliceIdx(idx);
                          }}
                          onDragLeave={() => {
                            if (dragOverSliceIdx === idx) setDragOverSliceIdx(null);
                          }}
                          onDragEnd={() => {
                            setDragSliceIdx(null);
                            setDragOverSliceIdx(null);
                          }}
                          onDrop={() => {
                            if (dragSliceIdx === null || dragSliceIdx === idx) return;
                            const copy = [...effectiveRingSlices];
                            const swapped = copy[dragSliceIdx];
                            copy[dragSliceIdx] = copy[idx];
                            copy[idx] = swapped;
                            setDragSliceIdx(null);
                            setDragOverSliceIdx(null);
                            updateActiveRingSlices(copy);
                            setSelectedSliceIdx(idx);
                          }}
                          onClick={() => setSelectedSliceIdx(idx)}
                          onDoubleClick={() => {
                            if (sl.action.type === "sub_wheel") {
                              setSubWheelPath([...resolvedSubWheel.validIds, sl.id]);
                              setSelectedSliceIdx(0);
                            }
                          }}
                          className={`flex items-center justify-between gap-2 px-3 py-2 rounded-xl border text-xs cursor-pointer transition ${
                            isDropTarget
                              ? "bg-[var(--k-panel-2)] border-dashed border-[var(--k-accent)] text-[var(--k-fg)]"
                              : active
                              ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                              : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                          }`}
                        >
                          <div className="flex items-center gap-2.5 min-w-0">
                            <span className="font-mono text-[10px] text-[var(--k-dim)] w-4">
                              {idx + 1}
                            </span>
                            <KaonaIcon
                              name={sl.icon}
                              size={14}
                              className="text-[var(--k-accent)] shrink-0"
                            />
                            <span className="truncate font-medium">
                              {trText(locale, sl.label)}
                            </span>
                          </div>
                          <div className="flex items-center gap-1 shrink-0">
                            {isFolder && sl.action.type === "sub_wheel" && (
                              <button
                                type="button"
                                onClick={(e) => {
                                  e.stopPropagation();
                                  setSubWheelPath([...resolvedSubWheel.validIds, sl.id]);
                                  setSelectedSliceIdx(0);
                                }}
                                className="px-1.5 py-0.5 rounded bg-[var(--k-surface)] hover:border-[var(--k-accent)] border border-[var(--k-line)] text-[9.5px] font-mono text-[var(--k-accent)] flex items-center gap-1 cursor-pointer"
                              >
                                <KaonaIcon name="FolderOpen" size={10} />
                                <span>{sl.action.slices.length}</span>
                              </button>
                            )}
                            {sl.pushPast && (
                              <span className="px-1.5 py-0.5 rounded bg-[var(--k-panel-2)] text-[9.5px] font-mono text-[var(--k-accent)] shrink-0">
                                {sl.pushPast.mode === "arc_slider" ? "Arc" : "Sub-Fan"}
                              </span>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* Right Column: Gesture Cross + Slice Action Editor + Per-App Mouse Buttons */}
              <div className="xl:col-span-7 space-y-4">
                {effectiveEditingRing === 1 &&
                  !isInsideSubWheel &&
                  effectiveRingSlices.length >= 4 &&
                  (() => {
                    const n = effectiveRingSlices.length;
                    const dirs = [
                      { label: cardinalBadges[0].label, dirIcon: "ArrowUp", idx: 0 },
                      {
                        label: cardinalBadges[1].label,
                        dirIcon: "ArrowRight",
                        idx: Math.round(n / 4) % n,
                      },
                      {
                        label: cardinalBadges[2].label,
                        dirIcon: "ArrowDown",
                        idx: Math.round(n / 2) % n,
                      },
                      {
                        label: cardinalBadges[3].label,
                        dirIcon: "ArrowLeft",
                        idx: Math.round((n * 3) / 4) % n,
                      },
                    ];
                    return (
                      <div className="k-card p-4 space-y-3">
                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                          {dirs.map((d) => {
                            const sl = effectiveRingSlices[d.idx];
                            const selected = safeSliceIdx === d.idx;
                            return (
                              <button
                                key={d.label}
                                type="button"
                                onClick={() => setSelectedSliceIdx(d.idx)}
                                className={`p-2.5 rounded-xl border text-left cursor-pointer transition ${
                                  selected
                                    ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                                    : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                                }`}
                              >
                                <div className="flex items-center justify-between text-[10px] font-mono text-[var(--k-dim)]">
                                  <span className="flex items-center gap-1">
                                    <KaonaIcon
                                      name={d.dirIcon}
                                      size={11}
                                      className="text-[var(--k-accent)]"
                                    />
                                    {d.label}
                                  </span>
                                  <span>#{d.idx + 1}</span>
                                </div>
                                <div className="flex items-center gap-1.5 mt-1.5">
                                  {sl && (
                                    <KaonaIcon
                                      name={sl.icon}
                                      size={14}
                                      className="text-[var(--k-accent)] shrink-0"
                                    />
                                  )}
                                  <span className="text-xs font-semibold text-[var(--k-fg)] truncate">
                                    {trText(locale, sl?.label) || "Action"}
                                  </span>
                                </div>
                              </button>
                            );
                          })}
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 pt-1 border-t border-[var(--k-line)]">
                          {(
                            [
                              { id: "bluetooth_default", label: "Bluetooth & Apps", icon: "Bluetooth" },
                              { id: "open_apps_fan", label: "Apps & Scènes", icon: "LayoutGrid" },
                              { id: "virtual_desktops", label: "Desktops", icon: "Layers" },
                              { id: "window_management", label: "Snap Layouts", icon: "LayoutPanelLeft" },
                              { id: "media_control", label: "Audio & Mixer", icon: "Headphones" },
                              { id: "windows_tools", label: "Fenêtres & outils", icon: "Pin" },
                            ] as const
                          ).map((pk) => (
                            <button
                              key={pk.id}
                              type="button"
                              onClick={() => applyThumbGesturePreset(pk.id)}
                              className="flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] text-[var(--k-muted)] hover:text-[var(--k-fg)] cursor-pointer transition"
                            >
                              <KaonaIcon name={pk.icon} size={12} className="text-[var(--k-accent)]" />
                              <span>{pk.label}</span>
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })()}

                {currentSlice && (
                  <SliceActionEditor
                    slice={currentSlice}
                    macros={config.macros}
                    kaonaApps={kaonaApps}
                    locale={locale}
                    onOpenSubWheel={() => {
                      if (currentSlice.action.type === "sub_wheel") {
                        setSubWheelPath([...resolvedSubWheel.validIds, currentSlice.id]);
                        setSelectedSliceIdx(0);
                      }
                    }}
                    onChange={(updated) => {
                      const next = effectiveRingSlices.map((s, i) =>
                        i === safeSliceIdx ? updated : s
                      );
                      updateActiveRingSlices(next);
                    }}
                  />
                )}

                {!isInsideSubWheel && renderMouseButtonsRemapper(activeProfile, false)}
              </div>
            </div>
          )}

          {/* ═══════════ TAB 2: SMART ACTIONS & MACROS ═══════════ */}
          {activeTab === "macros" && (
            <MacroStudioTab
              macros={config.macros}
              macroLive={macroLive}
              locale={locale}
              onSaveMacros={(nextMacros) => persistNextConfig({ ...config, macros: nextMacros })}
            />
          )}

          {/* ═══════════ TAB 3: PROFILS PAR LOGICIEL (MODE GLOBAL PAR DÉFAUT + PROFILS OPT-IN) ═══════════ */}
          {activeTab === "profiles" && (
            <div className="space-y-5 max-w-5xl">
              {/* Primary 2-Mode Switcher: Same Wheel Everywhere (Global) vs Per-App Profiles */}
              <div ref={profilesPillRef} className="k-pill-cards grid grid-cols-1 md:grid-cols-2 gap-3">
                <button
                  data-kpill-key="global"
                  data-kpill-active={!appProfilesEnabled}
                  type="button"
                  onClick={() => {
                    setSelectedProfileId(globalProfile.id);
                    persistNextConfig({
                      ...config,
                      settings: {
                        ...config.settings,
                        appProfilesEnabled: false,
                        manualProfileOverride: null,
                      },
                    });
                    showToast(getProfileModeText(locale, "globalOnlyTitle"));
                  }}
                  className={`p-4 rounded-2xl border text-left transition cursor-pointer flex items-start gap-3 ${
                    !appProfilesEnabled
                      ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] shadow-sm"
                      : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                  }`}
                >
                  <div className="w-9 h-9 rounded-xl bg-[var(--k-surface)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-accent)] shrink-0 mt-0.5">
                    <KaonaIcon name="Compass" size={17} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--k-fg)]">
                        {getProfileModeText(locale, "globalOnlyTitle")}
                      </span>
                      {!appProfilesEnabled && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 text-[10px] font-mono flex items-center gap-1 shrink-0">
                          <KaonaIcon name="Check" size={11} />
                          <span>{t(locale, "profiles.enabled")}</span>
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[var(--k-dim)] mt-1 leading-relaxed">
                      {getProfileModeText(locale, "globalOnlyDesc")}
                    </p>
                  </div>
                </button>

                <button
                  data-kpill-key="apps"
                  data-kpill-active={appProfilesEnabled}
                  type="button"
                  onClick={() => {
                    persistNextConfig({
                      ...config,
                      settings: {
                        ...config.settings,
                        appProfilesEnabled: true,
                      },
                    });
                    showToast(getProfileModeText(locale, "perAppTitle"));
                  }}
                  className={`p-4 rounded-2xl border text-left transition cursor-pointer flex items-start gap-3 ${
                    appProfilesEnabled
                      ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] shadow-sm"
                      : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                  }`}
                >
                  <div className="w-9 h-9 rounded-xl bg-[var(--k-surface)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-accent)] shrink-0 mt-0.5">
                    <KaonaIcon name="AppWindow" size={17} />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-semibold text-[var(--k-fg)]">
                        {getProfileModeText(locale, "perAppTitle")}
                      </span>
                      {appProfilesEnabled && (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-500/15 border border-emerald-400/40 text-emerald-300 text-[10px] font-mono flex items-center gap-1 shrink-0">
                          <KaonaIcon name="Check" size={11} />
                          <span>{t(locale, "profiles.enabled")}</span>
                        </span>
                      )}
                    </div>
                    <p className="text-[11px] text-[var(--k-dim)] mt-1 leading-relaxed">
                      {getProfileModeText(locale, "perAppDesc")}
                    </p>
                  </div>
                </button>
              </div>

              <div className="k-card p-4 flex flex-wrap items-center justify-between gap-4">
                <div>
                  <h2 className="text-sm font-semibold text-[var(--k-fg)]">
                    {t(locale, "profiles.title")}
                  </h2>
                  <p className="text-xs text-[var(--k-dim)] mt-0.5">
                    {t(locale, "profiles.subtitle")}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-3">
                  <label className="flex items-center gap-2 text-xs text-[var(--k-fg)] cursor-pointer">
                    <KaonaToggle
                      checked={config.settings.keepRing2Global}
                      onChange={(on) =>
                        persistNextConfig({
                          ...config,
                          settings: { ...config.settings, keepRing2Global: on },
                        })
                      }
                    />
                    <span>{t(locale, "wheel.keepRing2Global")}</span>
                  </label>
                  <button
                    type="button"
                    onClick={() => openVisualWindowPicker({ mode: "create" })}
                    className="px-3 py-1.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-xs font-medium text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer"
                  >
                    <KaonaIcon name="AppWindow" size={13.5} className="text-[var(--k-accent)]" />
                    <span>{tp(locale, "studio.targetOpenWindow")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={(e) => {
                      confirmWork(e.currentTarget, async () => {
                      const res = await wheelBridge.importSingleProfile();
                      if (res.ok && res.config) {
                        const nextCfg = {
                          ...res.config,
                          settings: { ...res.config.settings, appProfilesEnabled: true },
                        };
                        persistNextConfig(nextCfg);
                        if (res.profile) {
                          setSelectedProfileId(res.profile.id);
                          showToast(`Import : ${res.profile.name}`);
                        } else {
                          showToast("OK");
                        }
                      } else if (res.error) {
                        showToast(res.error);
                      }
                      return res;
                      }, { label: t(locale, "kit.importing"), doneLabel: t(locale, "kit.imported") }, bridgeOutcome);
                    }}
                    className="px-3 py-1.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs font-medium text-[var(--k-muted)] hover:text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer"
                  >
                    <KaonaIcon name="Upload" size={13.5} className="text-[var(--k-accent)]" />
                    <span>{tp(locale, "studio.importSingleProfile")}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const id = `prof_${Date.now()}`;
                      const fresh: WheelProfile = {
                        id,
                        name: locale === "fr" ? "Nouveau Profil App" : "New App Profile",
                        icon: "Aperture",
                        isDefault: false,
                        enabled: true,
                        matchExes: ["app.exe"],
                        matchTitles: [],
                        ring1: globalProfile.ring1.slice(0, 6).map((s, i) => ({
                          ...s,
                          id: `${id}_r1_${i}`,
                        })),
                        ring2: [],
                      };
                      persistNextConfig({
                        ...config,
                        profiles: [...config.profiles, fresh],
                        settings: { ...config.settings, appProfilesEnabled: true },
                      });
                      setSelectedProfileId(id);
                      showToast(fresh.name);
                    }}
                    className="k-btn-accent px-3 py-1.5 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                  >
                    <KaonaIcon name="Plus" size={14} />
                    <span>{t(locale, "profiles.newProfile")}</span>
                  </button>
                  {config.profiles.some((p) => !p.isDefault && p.id !== "global") && (
                    <button
                      type="button"
                      onClick={deleteAllNonGlobalProfiles}
                      className="px-3 py-2 rounded-xl bg-[var(--k-panel)] hover:bg-rose-500/15 border border-[var(--k-line)] hover:border-rose-400/40 text-xs font-medium text-[var(--k-muted)] hover:text-rose-300 flex items-center gap-1.5 cursor-pointer transition"
                      title={
                        locale === "fr"
                          ? "Supprimer tous les profils par logiciel et ne garder que Global"
                          : "Delete all per-app profiles and keep only Global"
                      }
                    >
                      <KaonaIcon name="Trash2" size={13.5} />
                      <span>
                        {locale === "fr" ? "Garder Global uniquement" : "Keep Global only"}
                      </span>
                    </button>
                  )}
                </div>
              </div>

              {/* 1-Click Preset Gallery (Kaona Suite + Creative / Dev Apps) */}
              <div className="k-card p-4 space-y-3">
                <h3 className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-1.5">
                  <KaonaIcon name="Sparkles" size={13} className="text-[var(--k-accent)]" />
                  <span>{t(locale, "profiles.kaonaPresets")}</span>
                </h3>

                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
                  {(
                    [
                      {
                        id: "kaona-darkroom",
                        name: "Kaona Frame",
                        subtitle: "Before/After · Export · Zoom",
                        icon: "Aperture",
                        matchExes: ["kaona-darkroom.exe", "Kaona Darkroom", "kaona-darkroom", "kaona-frame.exe", "Kaona Frame"],
                        matchTitles: ["Kaona Darkroom", "Kaona Frame"],
                        ring1: [
                          { id: "kd_0", label: "Avant / Après", subtitle: "Comparer (\\)", icon: "Columns2", action: { type: "shortcut" as const, keys: ["\\"] } },
                          { id: "kd_1", label: "Auto Tone", subtitle: "Ctrl + U", icon: "Wand2", action: { type: "shortcut" as const, keys: ["Ctrl", "U"] } },
                          { id: "kd_2", label: "Exporter Photo", subtitle: "Ctrl + Shift + E", icon: "Download", action: { type: "shortcut" as const, keys: ["Ctrl", "Shift", "E"] } },
                          { id: "kd_3", label: "Pipette OKLCH", subtitle: "Couleur Écran", icon: "Pipette", action: { type: "color_picker" as const, format: "OKLCH" as const } },
                          { id: "kd_4", label: "Plein Écran", subtitle: "F", icon: "Maximize", action: { type: "shortcut" as const, keys: ["F"] } },
                          { id: "kd_5", label: "Noter 5 Étoiles", subtitle: "touche 5", icon: "Sparkles", action: { type: "shortcut" as const, keys: ["5"] } },
                          { id: "kd_6", label: "Annuler", subtitle: "Ctrl + Z", icon: "Undo2", action: { type: "shortcut" as const, keys: ["Ctrl", "Z"] } },
                          { id: "kd_7", label: "Rétablir", subtitle: "Ctrl + Y", icon: "Redo2", action: { type: "shortcut" as const, keys: ["Ctrl", "Y"] } },
                        ],
                      },
                      {
                        id: "kaona-video",
                        name: "Kaona Player (Video & LG)",
                        subtitle: "Cinéma OLED · Veille · Audio",
                        icon: "Tv",
                        matchExes: ["kaona-video.exe", "kaona video.exe", "Kaona Video", "kaona-video", "kaona-player.exe", "Kaona Player"],
                        matchTitles: ["Kaona Video", "Kaona Player"],
                        ring1: [
                          { id: "kv_0", label: "Lecture / Pause", subtitle: "Espace", icon: "Play", action: { type: "shortcut" as const, keys: ["Space"] } },
                          { id: "kv_1", label: "Scène Cinéma LG", subtitle: "Dimmer + Caféine", icon: "Clapperboard", action: { type: "scene" as const, sceneId: "scene_cinema_lg" as const } },
                          { id: "kv_2", label: "Avancer +10s", subtitle: "Flèche Droite", icon: "SkipForward", action: { type: "shortcut" as const, keys: ["Right"] } },
                          { id: "kv_3", label: "Sortie Audio", subtitle: "Casque ⇄ Enceintes", icon: "Headphones", action: { type: "audio_device" as const, operation: "cycle_output" as const, flow: "render" as const } },
                          { id: "kv_4", label: "Mode Veille LG", subtitle: "--veille-lg", icon: "Tv", action: { type: "kaona_bridge" as const, appId: "kaona-video-veille-lg" } },
                          { id: "kv_5", label: "Plein Écran", subtitle: "F", icon: "Maximize", action: { type: "shortcut" as const, keys: ["F"] } },
                          { id: "kv_6", label: "Reculer -10s", subtitle: "Flèche Gauche", icon: "SkipBack", action: { type: "shortcut" as const, keys: ["Left"] } },
                          { id: "kv_7", label: "Volume App", subtitle: "Arc Audio App", icon: "Volume1", action: { type: "app_audio" as const, operation: "mute_foreground" as const }, pushPast: { mode: "arc_slider" as const, sliderKind: "app_volume" as const, label: "Volume Kaona Player" } },
                        ],
                      },
                      {
                        id: "kaona-music",
                        name: "Kaona Player (Music) & Spotify",
                        subtitle: "Pistes · Sortie Audio · BPM",
                        icon: "Music",
                        matchExes: ["kaona-music.exe", "kaona music.exe", "spotify.exe", "Kaona Music", "Spotify", "kaona-music", "spotify", "kaona-player.exe", "Kaona Player"],
                        matchTitles: ["Kaona Music", "Kaona Player", "Spotify"],
                        ring1: [
                          { id: "sp_0", label: "Lecture / Pause", subtitle: "Play / Pause", icon: "Play", action: { type: "media" as const, mediaCmd: "play_pause" as const } },
                          { id: "sp_1", label: "Bluetooth Win+K", subtitle: "Appareils sans fil", icon: "Bluetooth", action: { type: "system_action" as const, actionId: "cast_connect" as const } },
                          { id: "sp_2", label: "Piste Suivante", subtitle: "Next", icon: "SkipForward", action: { type: "media" as const, mediaCmd: "next" as const } },
                          { id: "sp_3", label: "Sortie Audio", subtitle: "Casque ⇄ Enceintes", icon: "Headphones", action: { type: "audio_device" as const, operation: "cycle_output" as const, flow: "render" as const } },
                          { id: "sp_4", label: "Mixeur Apps", subtitle: "Volume par App", icon: "Volume1", action: { type: "app_audio" as const, operation: "mute_foreground" as const }, pushPast: { mode: "dynamic_sub_fan" as const, dynamicKind: "audio_sessions" as const, label: "Mixeur Audio Apps" } },
                          { id: "sp_5", label: "BPM → ms", subtitle: "Mini-outil", icon: "Sliders", action: { type: "tool_open" as const, tool: "converter" as const } },
                          { id: "sp_6", label: "Piste Précédente", subtitle: "Prev", icon: "SkipBack", action: { type: "media" as const, mediaCmd: "prev" as const } },
                          { id: "sp_7", label: "Couper le Son", subtitle: "Mute", icon: "VolumeX", action: { type: "audio_mute_toggle" as const } },
                        ],
                      },
                      {
                        id: "youtube-streaming",
                        name: "YouTube & Streaming",
                        subtitle: "Vitesse · Cinéma · J/K/L",
                        icon: "Tv",
                        matchExes: [],
                        matchTitles: ["YouTube", "Twitch", "Vimeo"],
                        ring1: [
                          { id: "yt_0", label: "Lecture / Pause", subtitle: "K / Espace", icon: "Play", action: { type: "shortcut" as const, keys: ["K"] } },
                          { id: "yt_1", label: "Vitesse +", subtitle: "Shift + .", icon: "FastForward", action: { type: "shortcut" as const, keys: ["Shift", "."] } },
                          { id: "yt_2", label: "Avancer +10s", subtitle: "Touche L", icon: "SkipForward", action: { type: "shortcut" as const, keys: ["L"] } },
                          { id: "yt_3", label: "Mode Cinéma", subtitle: "Touche T", icon: "Tv", action: { type: "shortcut" as const, keys: ["T"] } },
                          { id: "yt_4", label: "Plein Écran", subtitle: "Touche F", icon: "Maximize", action: { type: "shortcut" as const, keys: ["F"] } },
                          { id: "yt_5", label: "Sous-titres (CC)", subtitle: "Touche C", icon: "FileText", action: { type: "shortcut" as const, keys: ["C"] } },
                          { id: "yt_6", label: "Reculer -10s", subtitle: "Touche J", icon: "SkipBack", action: { type: "shortcut" as const, keys: ["J"] } },
                          { id: "yt_7", label: "Vitesse −", subtitle: "Shift + ,", icon: "Rewind", action: { type: "shortcut" as const, keys: ["Shift", ","] } },
                        ],
                      },
                      {
                        id: "figma-design",
                        name: "Figma Design",
                        subtitle: "Frame · Auto-Layout · OKLCH",
                        icon: "Palette",
                        matchExes: ["figma.exe", "Figma", "figma-linux"],
                        matchTitles: ["Figma"],
                        ring1: [
                          { id: "fg_0", label: "Frame (F)", subtitle: "Créer Frame", icon: "Maximize", action: { type: "shortcut" as const, keys: ["F"] } },
                          { id: "fg_1", label: "Auto-Layout", subtitle: "Shift + A", icon: "LayoutGrid", action: { type: "shortcut" as const, keys: ["Shift", "A"] } },
                          { id: "fg_2", label: "Copier PNG", subtitle: "Ctrl+Shift+C", icon: "Camera", action: { type: "shortcut" as const, keys: ["Ctrl", "Shift", "C"] } },
                          { id: "fg_3", label: "Composant", subtitle: "Ctrl+Alt+K", icon: "Layers", action: { type: "shortcut" as const, keys: ["Ctrl", "Alt", "K"] } },
                          { id: "fg_4", label: "Pipette OKLCH", subtitle: "Couleur CSS", icon: "Pipette", action: { type: "color_picker" as const, format: "OKLCH" as const } },
                          { id: "fg_5", label: "px ⇄ rem", subtitle: "Mini-outil", icon: "Sliders", action: { type: "tool_open" as const, tool: "converter" as const } },
                          { id: "fg_6", label: "Actions Rapides", subtitle: "Ctrl + /", icon: "Search", action: { type: "shortcut" as const, keys: ["Ctrl", "/"] } },
                          { id: "fg_7", label: "Masquer UI", subtitle: "Ctrl + \\", icon: "Eye", action: { type: "shortcut" as const, keys: ["Ctrl", "\\"] } },
                        ],
                      },
                      {
                        id: "github-web",
                        name: "GitHub & GitLab",
                        subtitle: "PR · Palette · Code",
                        icon: "Code2",
                        matchExes: [],
                        matchTitles: ["GitHub", "GitLab", "Pull Request"],
                        ring1: [
                          { id: "gh_0", label: "Palette GitHub", subtitle: "Ctrl + K", icon: "Command", action: { type: "shortcut" as const, keys: ["Ctrl", "K"] } },
                          { id: "gh_1", label: "Chercher Fichier", subtitle: "Touche T", icon: "Search", action: { type: "shortcut" as const, keys: ["T"] } },
                          { id: "gh_2", label: "Ouvrir web.dev", subtitle: "Touche .", icon: "Code2", action: { type: "shortcut" as const, keys: ["."] } },
                          { id: "gh_3", label: "Nettoyer URL", subtitle: "Sans UTM", icon: "ExternalLink", action: { type: "selection_action" as const, operation: "strip_url_trackers" as const } },
                          { id: "gh_4", label: "Capture Zone", subtitle: "Kaona Capture", icon: "Camera", action: { type: "kaona_capture" as const, mode: "photo" as const } },
                          { id: "gh_5", label: "Snippets", subtitle: "Modèles PR", icon: "FileText", action: { type: "tool_open" as const, tool: "snippets" as const } },
                          { id: "gh_6", label: "Dictée Vocale", subtitle: "Kaona Flow", icon: "Mic", action: { type: "kaona_speech" as const, mode: "handsfree" as const } },
                          { id: "gh_7", label: "Issues / PRs", subtitle: "G puis P", icon: "Layers", action: { type: "shortcut" as const, keys: ["Ctrl", "F"] } },
                        ],
                      },
                      {
                        id: "obs-studio",
                        name: "OBS Studio",
                        subtitle: "Mute Micro · Sortie · Caféine",
                        icon: "Film",
                        matchExes: ["obs64.exe", "obs.exe", "OBS", "obs"],
                        matchTitles: ["OBS"],
                        ring1: [
                          { id: "ob_0", label: "Couper Micro", subtitle: "Mute Micro", icon: "MicOff", action: { type: "system_action" as const, actionId: "mic_mute" as const } },
                          { id: "ob_1", label: "Mode Caféine", subtitle: "Anti-Veille", icon: "Zap", action: { type: "system_action" as const, actionId: "keep_awake_toggle" as const } },
                          { id: "ob_2", label: "Sortie Audio", subtitle: "Casque ⇄ Enc.", icon: "Headphones", action: { type: "audio_device" as const, operation: "cycle_output" as const, flow: "render" as const } },
                          { id: "ob_3", label: "Micro d’Entrée", subtitle: "Changer Micro", icon: "Mic", action: { type: "audio_device" as const, operation: "cycle_input" as const, flow: "capture" as const } },
                          { id: "ob_4", label: "Mixeur Apps", subtitle: "Audio par App", icon: "Volume1", action: { type: "app_audio" as const, operation: "mute_foreground" as const } },
                          { id: "ob_5", label: "Capture Zone", subtitle: "Kaona Capture", icon: "Camera", action: { type: "kaona_capture" as const, mode: "photo" as const } },
                          { id: "ob_6", label: "1er Plan", subtitle: "Always on Top", icon: "Pin", action: { type: "system_action" as const, actionId: "pin_window_topmost" as const } },
                          { id: "ob_7", label: "Autre Écran", subtitle: "Moniteur suivant", icon: "MonitorUp", action: { type: "system_action" as const, actionId: "move_window_next_monitor" as const } },
                        ],
                      },
                      {
                        id: "blender-3d",
                        name: "Blender 3D",
                        subtitle: "Rendu · Caméra · Edit Mode",
                        icon: "Aperture",
                        matchExes: ["blender.exe", "Blender", "blender"],
                        matchTitles: ["Blender"],
                        ring1: [
                          { id: "bl_0", label: "Objet / Edit", subtitle: "Tab", icon: "Layers", action: { type: "shortcut" as const, keys: ["Tab"] } },
                          { id: "bl_1", label: "Rendu F12", subtitle: "F12", icon: "Camera", action: { type: "shortcut" as const, keys: ["F12"] } },
                          { id: "bl_2", label: "Recherche F3", subtitle: "F3", icon: "Search", action: { type: "shortcut" as const, keys: ["F3"] } },
                          { id: "bl_3", label: "Bevel", subtitle: "Ctrl + B", icon: "Scissors", action: { type: "shortcut" as const, keys: ["Ctrl", "B"] } },
                          { id: "bl_4", label: "Mode Caféine", subtitle: "Anti-Veille", icon: "Zap", action: { type: "system_action" as const, actionId: "keep_awake_toggle" as const } },
                          { id: "bl_5", label: "Pin Référence", subtitle: "Kaona Capture", icon: "Pin", action: { type: "kaona_capture" as const, mode: "pin-last" as const } },
                          { id: "bl_6", label: "Annuler", subtitle: "Ctrl + Z", icon: "Undo2", action: { type: "shortcut" as const, keys: ["Ctrl", "Z"] } },
                          { id: "bl_7", label: "Rétablir", subtitle: "Ctrl+Shift+Z", icon: "Redo2", action: { type: "shortcut" as const, keys: ["Ctrl", "Shift", "Z"] } },
                        ],
                      },
                      {
                        id: "notion-obsidian",
                        name: "Notion & Obsidian",
                        subtitle: "Dictée · OCR · Texte Propre",
                        icon: "BookOpen",
                        matchExes: ["notion.exe", "obsidian.exe", "Notion", "Obsidian", "obsidian"],
                        matchTitles: ["Notion", "Obsidian"],
                        ring1: [
                          { id: "no_0", label: "Dictée Vocale", subtitle: "Kaona Flow", icon: "Mic", action: { type: "kaona_speech" as const, mode: "handsfree" as const } },
                          { id: "no_1", label: "Recherche", subtitle: "Ctrl + P", icon: "Search", action: { type: "shortcut" as const, keys: ["Ctrl", "P"] } },
                          { id: "no_2", label: "OCR Texte", subtitle: "Kaona Capture", icon: "FileText", action: { type: "kaona_capture" as const, mode: "ocr" as const } },
                          { id: "no_3", label: "Casse Texte", subtitle: "MAJ ⇄ min", icon: "Edit3", action: { type: "selection_action" as const, operation: "case_cycle" as const } },
                          { id: "no_4", label: "Nettoyer PDF", subtitle: "Coller propre", icon: "ClipboardPaste", action: { type: "selection_action" as const, operation: "clean_text" as const } },
                          { id: "no_5", label: "Mots / Tokens", subtitle: "Statistiques", icon: "Hash", action: { type: "selection_action" as const, operation: "count_stats" as const } },
                          { id: "no_6", label: "Nouvelle Page", subtitle: "Ctrl + N", icon: "Plus", action: { type: "shortcut" as const, keys: ["Ctrl", "N"] } },
                          { id: "no_7", label: "Traduire", subtitle: "DeepL", icon: "Globe", action: { type: "system_action" as const, actionId: "translate_selection" as const } },
                        ],
                      },
                      {
                        id: "terminal-ssh",
                        name: "Terminal & SSH",
                        subtitle: "Ports · QR LAN · Git",
                        icon: "TerminalSquare",
                        matchExes: [
                          "windowsterminal.exe",
                          "wt.exe",
                          "powershell.exe",
                          "iTerm2",
                          "Terminal",
                          "Ghostty",
                          "Warp",
                          "gnome-terminal-server",
                          "kitty",
                          "alacritty",
                          "wezterm-gui",
                        ],
                        matchTitles: ["PowerShell", "Ubuntu", "SSH", "zsh", "bash"],
                        ring1: [
                          { id: "tm_0", label: "Split Terminal", subtitle: "Alt+Shift+D", icon: "Columns2", action: { type: "shortcut" as const, keys: ["Alt", "Shift", "D"] } },
                          { id: "tm_1", label: "Nouvel Onglet", subtitle: "Ctrl+Shift+T", icon: "Plus", action: { type: "shortcut" as const, keys: ["Ctrl", "Shift", "T"] } },
                          { id: "tm_2", label: "Ports & Réseau", subtitle: "Kill PID", icon: "TerminalSquare", action: { type: "tool_open" as const, tool: "ports" as const } },
                          { id: "tm_3", label: "QR Mobile LAN", subtitle: "Partage Localhost", icon: "Grid2x2", action: { type: "tool_open" as const, tool: "qrcode" as const } },
                          { id: "tm_4", label: "Mode Caféine", subtitle: "Anti-Veille", icon: "Zap", action: { type: "system_action" as const, actionId: "keep_awake_toggle" as const } },
                          { id: "tm_5", label: "Snippets CLI", subtitle: "Commandes", icon: "FileText", action: { type: "tool_open" as const, tool: "snippets" as const } },
                          { id: "tm_6", label: "Historique", subtitle: "Ctrl + R", icon: "History", action: { type: "shortcut" as const, keys: ["Ctrl", "R"] } },
                          { id: "tm_7", label: "Git Résumé", subtitle: "Copier branche/diff", icon: "Code2", action: { type: "file_quick_action" as const, operation: "git_copy_status" as const } },
                        ],
                      },
                    ]
                  ).map((tpl) => {
                    const exists = config.profiles.some((p) => p.id === tpl.id);
                    return (
                      <button
                        key={tpl.id}
                        type="button"
                        onClick={() => {
                          if (exists) {
                            const nextProfiles = config.profiles.map((p) =>
                              p.id === tpl.id ? { ...p, enabled: true } : p
                            );
                            persistNextConfig({
                              ...config,
                              profiles: nextProfiles,
                              settings: { ...config.settings, appProfilesEnabled: true },
                            });
                            setSelectedProfileId(tpl.id);
                            setActiveTab("wheel");
                            return;
                          }
                          const added: WheelProfile = {
                            id: tpl.id,
                            name: tpl.name,
                            icon: tpl.icon,
                            isDefault: false,
                            enabled: true,
                            matchExes: tpl.matchExes,
                            matchTitles: tpl.matchTitles,
                            ring1: tpl.ring1,
                            ring2: [],
                          };
                          persistNextConfig({
                            ...config,
                            profiles: [...config.profiles, added],
                            settings: { ...config.settings, appProfilesEnabled: true },
                            deletedProfileIds: (config.deletedProfileIds || []).filter(
                              (id) => id !== tpl.id
                            ),
                          });
                          setSelectedProfileId(tpl.id);
                          showToast(`+ ${tpl.name}`);
                        }}
                        className={`p-2.5 rounded-xl border text-left transition cursor-pointer ${
                          exists
                            ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                            : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1.5">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--k-fg)] truncate">
                            <KaonaIcon
                              name={tpl.icon}
                              size={13}
                              className="text-[var(--k-accent)] shrink-0"
                            />
                            <span className="truncate">{tpl.name}</span>
                          </div>
                          <span className="text-[9.5px] font-mono text-[var(--k-accent)] shrink-0">
                            {exists ? t(locale, "profiles.enabled") : "+"}
                          </span>
                        </div>
                        <div className="text-[10px] text-[var(--k-dim)] mt-1 truncate">
                          {tpl.subtitle}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Active Profile Cards Grid (with Enable/Disable Switch + Permanent Delete) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {config.profiles.map((prof) => {
                  const isGlobal = !!prof.isDefault || prof.id === "global";
                  const isEnabled = prof.enabled !== false;
                  return (
                    <div
                      key={prof.id}
                      data-profile-card={prof.id}
                      className={`k-card p-4 space-y-3 transition ${
                        !isEnabled ? "opacity-60" : ""
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="w-8 h-8 rounded-lg bg-[var(--k-panel-2)] flex items-center justify-center text-[var(--k-accent)] shrink-0">
                            <KaonaIcon name={prof.icon || "Compass"} size={16} />
                          </div>
                          <input
                            type="text"
                            value={prof.name}
                            disabled={isGlobal}
                            onChange={(e) => {
                              const next = config.profiles.map((p) =>
                                p.id === prof.id ? { ...p, name: e.target.value } : p
                              );
                              persistNextConfig({ ...config, profiles: next });
                            }}
                            className="text-sm font-semibold bg-transparent text-[var(--k-fg)] focus:outline-none min-w-0 flex-1 truncate"
                          />
                        </div>

                        <div className="flex items-center gap-1.5 shrink-0">
                          {!isGlobal && (
                            <button
                              type="button"
                              onClick={() => {
                                const nextEnable = !(appProfilesEnabled && isEnabled);
                                const next = config.profiles.map((p) =>
                                  p.id === prof.id ? { ...p, enabled: nextEnable } : p
                                );
                                persistNextConfig({
                                  ...config,
                                  profiles: next,
                                  settings: {
                                    ...config.settings,
                                    appProfilesEnabled: nextEnable ? true : config.settings.appProfilesEnabled,
                                  },
                                });
                              }}
                              className={`px-2 py-1 rounded-lg text-[10.5px] font-mono border cursor-pointer ${
                                appProfilesEnabled && isEnabled
                                  ? "bg-emerald-500/10 border-emerald-400/30 text-emerald-300"
                                  : "bg-[var(--k-panel)] border-[var(--k-line)] text-[var(--k-dim)]"
                              }`}
                            >
                              {appProfilesEnabled && isEnabled
                                ? t(locale, "profiles.enabled")
                                : t(locale, "profiles.disabled")}
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={(e) => {
                              // Icon-only button: no working label, the drawn check when it is done.
                              confirmWork(e.currentTarget, async () => {
                                const res = await wheelBridge.exportSingleProfile(prof.id);
                                if (res.ok) {
                                  showToast(`${tp(locale, "studio.exportSingleProfile")} : ${prof.name}`);
                                } else if (res.error) {
                                  showToast(res.error);
                                }
                                return res;
                              }, {}, bridgeOutcome);
                            }}
                            className="p-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[var(--k-muted)] hover:text-[var(--k-accent)] cursor-pointer transition"
                            title={tp(locale, "studio.exportSingleProfile")}
                          >
                            <KaonaIcon name="Download" size={13.5} />
                          </button>

                          <button
                            type="button"
                            onClick={() => {
                              if (!isGlobal && !appProfilesEnabled) {
                                const next = config.profiles.map((p) =>
                                  p.id === prof.id ? { ...p, enabled: true } : p
                                );
                                persistNextConfig({
                                  ...config,
                                  profiles: next,
                                  settings: { ...config.settings, appProfilesEnabled: true },
                                });
                              }
                              setSelectedProfileId(prof.id);
                              setSubWheelPath([]);
                              setSelectedSliceIdx(0);
                              setActiveTab("wheel");
                            }}
                            className="px-2.5 py-1 rounded-lg bg-[var(--k-panel-2)] hover:border-[var(--k-accent)] border border-transparent text-xs text-[var(--k-accent)] cursor-pointer"
                          >
                            {t(locale, "profiles.editWheel")}
                          </button>

                          {!isGlobal && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                // Kaona Kit 1.2.0 dissolve (s7·f1): the card goes, then the profile is deleted.
                                const card = (e.currentTarget as HTMLElement).closest("[data-profile-card]");
                                dissolveThen(card, () => deleteProfileById(prof.id), { mode: "pop" });
                              }}
                              className="p-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-rose-500/15 border border-[var(--k-line)] hover:border-rose-400/40 text-[var(--k-dim)] hover:text-rose-400 cursor-pointer transition"
                              title={t(locale, "profiles.delete")}
                            >
                              <KaonaIcon name="Trash2" size={14} />
                            </button>
                          )}
                        </div>
                      </div>

                      {isGlobal ? (
                        <div className="text-xs text-[var(--k-dim)]">
                          {t(locale, "profiles.globalBadge")}
                          {showPersonal ? " — MX Master 3 & Kaona Suite" : ""}
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <div>
                            <div className="flex items-center justify-between gap-2 mb-1">
                              <label className="block text-[11px] text-[var(--k-dim)]">
                                {t(locale, "profiles.exeLabel")}
                              </label>
                              <button
                                type="button"
                                onClick={() =>
                                  openVisualWindowPicker({ mode: "append", profileId: prof.id })
                                }
                                className="text-[10.5px] text-[var(--k-accent)] hover:underline inline-flex items-center gap-1 cursor-pointer"
                              >
                                <KaonaIcon name="AppWindow" size={11} />
                                <span>+ {tp(locale, "studio.targetOpenWindow")}</span>
                              </button>
                            </div>
                            <input
                              type="text"
                              value={prof.matchExes.join(", ")}
                              onChange={(e) => {
                                const exes = e.target.value
                                  .split(",")
                                  .map((x) => x.trim())
                                  .filter(Boolean);
                                persistNextConfig({
                                  ...config,
                                  profiles: config.profiles.map((p) =>
                                    p.id === prof.id ? { ...p, matchExes: exes } : p
                                  ),
                                });
                              }}
                              placeholder="chrome.exe, brave.exe"
                              className="w-full h-8 px-2.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
                            />
                          </div>
                          <div>
                            <label className="block text-[11px] text-[var(--k-dim)] mb-1">
                              {t(locale, "profiles.titleLabel")}
                            </label>
                            <input
                              type="text"
                              value={prof.matchTitles.join(", ")}
                              onChange={(e) => {
                                const titles = e.target.value
                                  .split(",")
                                  .map((x) => x.trim())
                                  .filter(Boolean);
                                persistNextConfig({
                                  ...config,
                                  profiles: config.profiles.map((p) =>
                                    p.id === prof.id ? { ...p, matchTitles: titles } : p
                                  ),
                                });
                              }}
                              placeholder="Figma, DaVinci Resolve"
                              className="w-full h-8 px-2.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] text-xs text-[var(--k-fg)]"
                            />
                          </div>
                        </div>
                      )}

                      {/* Per-App Mouse Buttons Remapping (Mouse4 / Mouse5 / MiddleClick) */}
                      {renderMouseButtonsRemapper(prof, true)}
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* ═══════════ TAB 4: MINI-OUTILS ═══════════ */}
          {activeTab === "tools" && (
            <div className="max-w-5xl">
              <MiniToolsModal
                activeTool={activeTool}
                onSelectTool={setActiveTool}
                clipboard={clipboard}
                scratchpadContent={config.scratchpad?.content || ""}
                onScratchpadChange={(content) =>
                  setConfig((prev) =>
                    prev
                      ? { ...prev, scratchpad: { content, updatedAt: new Date().toISOString() } }
                      : prev
                  )
                }
                snippets={config.snippets}
                onSnippetsChange={(nextSnippets) =>
                  persistNextConfig({ ...config, snippets: nextSnippets })
                }
                eyedropperHistory={config.eyedropperHistory}
                kaonaApps={kaonaApps}
                isOverlayMode={false}
                locale={locale}
                clipboardPrivacyGuard={config.settings.clipboardPrivacyGuard !== false}
                clipboardPaused={!!config.settings.clipboardPaused}
                onToggleClipboardPrivacy={(enabled) =>
                  persistNextConfig({
                    ...config,
                    settings: { ...config.settings, clipboardPrivacyGuard: enabled },
                  })
                }
                onToggleClipboardPause={(paused) =>
                  persistNextConfig({
                    ...config,
                    settings: { ...config.settings, clipboardPaused: paused },
                  })
                }
              />
            </div>
          )}

          {/* ═══════════ TAB 5: PARAMÈTRES ÉPURÉS (5 RUBRIQUES CLAIRES, ZÉRO FOUILLIS) ═══════════ */}
          {activeTab === "settings" && (
            <div className="space-y-5 max-w-5xl">
              {/* Clean Sub-Navigation Bar + Top-Right Discreet Report a Bug Button */}
              <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                <div ref={settingsPillRef} className="flex flex-wrap items-center gap-1.5">
                  {(
                    [
                      { id: "appearance", label: t(locale, "settings.appearance"), icon: "Palette" },
                      {
                        id: "kaona_cloud",
                        label: "Kaona ID & Cloud",
                        icon: "Cloud",
                      },
                      { id: "mouse_audio", label: t(locale, "settings.mouseAudio"), icon: "Mouse" },
                      { id: "general", label: t(locale, "settings.general"), icon: "Monitor" },
                      { id: "updates", label: t(locale, "settings.updates"), icon: "Sparkles" },
                    ] as const
                  ).map((cat) => {
                    const active = settingsCategory === cat.id;
                    return (
                      <button
                        key={cat.id}
                        data-kpill-key={cat.id}
                        type="button"
                        onClick={() => setSettingsCategory(cat.id)}
                        className={`px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-2 border transition cursor-pointer ${
                          active
                            ? "k-btn-accent"
                            : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                        }`}
                      >
                        <KaonaIcon name={cat.icon} size={14} />
                        <span>{cat.label}</span>
                        {cat.id === "updates" && appInfo?.upToDate === false && (
                          <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />
                        )}
                      </button>
                    );
                  })}
                </div>

                <button
                  type="button"
                  onClick={() => {
                    setBugFeedback(null);
                    setBugModalOpen(true);
                  }}
                  className="px-3 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] hover:border-rose-400/40 text-[var(--k-muted)] hover:text-rose-300 transition cursor-pointer"
                  title={t(locale, "topbar.reportBug")}
                  aria-label={t(locale, "topbar.reportBug")}
                >
                  <KaonaIcon name="Bug" size={13.5} />
                  <span>{t(locale, "topbar.reportBug")}</span>
                </button>
              </div>

              {/* ─── 1. APPARENCE & LANGUE (8 THÈMES + 12 LANGUES AUTO-DÉTECTÉES) ─── */}
              {settingsCategory === "appearance" && (
                <div className="space-y-4">
                  {/* Language Selector Card */}
                  <div className="k-card p-5 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--k-fg)] flex items-center gap-2">
                          <KaonaIcon name="Globe" size={15} className="text-[var(--k-accent)]" />
                          <span>{t(locale, "settings.langTitle")}</span>
                        </h3>
                        <p className="text-xs text-[var(--k-dim)] mt-0.5">
                          {t(locale, "settings.langDesc")}
                        </p>
                      </div>
                      <span className="px-2.5 py-1 rounded-full bg-[var(--k-panel-2)] border border-[var(--k-accent)]/40 text-[11px] font-mono text-[var(--k-accent)]">
                        {t(locale, "settings.langDetected")} : {getLocaleNativeName(locale)} (
                        {locale.toUpperCase()})
                      </span>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-2">
                      {LANGUAGE_OPTIONS.map((lang) => {
                        const currentSetting = config.settings.language || "auto";
                        const active = currentSetting === lang.id;
                        return (
                          <button
                            key={lang.id}
                            type="button"
                            onClick={() =>
                              persistNextConfig({
                                ...config,
                                settings: {
                                  ...config.settings,
                                  language: lang.id as KaonaLanguageSetting,
                                },
                              })
                            }
                            className={`px-3 py-2 rounded-xl border text-left transition cursor-pointer flex items-center justify-between gap-2 ${
                              active
                                ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                                : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                            }`}
                          >
                            <span className="text-xs font-medium truncate">
                              {lang.id === "auto"
                                ? t(locale, "settings.langAutoLabel")
                                : lang.nativeName}
                            </span>
                            <span className="text-[10px] font-mono text-[var(--k-accent)] shrink-0">
                              {lang.code}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 6 Wheel Skins + 3 Ring Architectures Card */}
                  <div className="k-card p-5 space-y-4">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--k-fg)] flex items-center gap-2">
                        <KaonaIcon name="Disc" size={15} className="text-[var(--k-accent)]" />
                        <span>{tp(locale, "studio.wheelSkinLabel")}</span>
                      </h3>
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      {WHEEL_RING_MODES.map((rm) => {
                        const active = currentRingMode === rm.id;
                        return (
                          <button
                            key={rm.id}
                            type="button"
                            onClick={() =>
                              persistNextConfig({
                                ...config,
                                settings: { ...config.settings, wheelRingMode: rm.id },
                              })
                            }
                            className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                              active
                                ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                                : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <KaonaIcon
                                name={rm.icon}
                                size={14}
                                className="text-[var(--k-accent)] shrink-0"
                              />
                              <span className="text-xs font-semibold text-[var(--k-fg)] truncate">
                                {getRingModeLabel(locale, rm.id)}
                              </span>
                            </div>
                            <div className="text-[10.5px] text-[var(--k-dim)] mt-1 line-clamp-2">
                              {locale === "fr" ? rm.descFr : rm.descEn}
                            </div>
                          </button>
                        );
                      })}
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 pt-1">
                      {WHEEL_SKINS.map((sk) => {
                        const active = currentSkin === sk.id;
                        return (
                          <button
                            key={sk.id}
                            type="button"
                            onClick={() =>
                              persistNextConfig({
                                ...config,
                                settings: { ...config.settings, wheelSkin: sk.id },
                              })
                            }
                            className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                              active
                                ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                                : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                            }`}
                          >
                            <div className="flex items-center gap-2">
                              <KaonaIcon
                                name={sk.icon}
                                size={14}
                                className="text-[var(--k-accent)] shrink-0"
                              />
                              <span className="text-xs font-semibold text-[var(--k-fg)] truncate">
                                {getSkinLabel(locale, sk.id)}
                              </span>
                            </div>
                            <div className="text-[10.5px] text-[var(--k-dim)] mt-1 truncate">
                              {locale === "fr" ? sk.descFr : sk.descEn}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* 8 Visual Themes Card */}
                  <div className="k-card p-5 space-y-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--k-fg)] flex items-center gap-2">
                          <KaonaIcon name="Palette" size={15} className="text-[var(--k-accent)]" />
                          <span>{t(locale, "settings.themeTitle")}</span>
                        </h3>
                        <p className="text-xs text-[var(--k-dim)] mt-0.5">
                          {t(locale, "settings.themeDesc")}
                        </p>
                      </div>
                      <label className="flex items-center gap-2 text-xs text-[var(--k-muted)] cursor-pointer">
                        <KaonaToggle
                          checked={config.settings.livingCover}
                          onChange={(on) =>
                            persistNextConfig({
                              ...config,
                              settings: { ...config.settings, livingCover: on },
                            })
                          }
                        />
                        <span>{t(locale, "settings.livingCover")}</span>
                      </label>
                    </div>

                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                      {THEMES.map((th) => {
                        const active = config.settings.theme === th.id;
                        return (
                          <button
                            key={th.id}
                            data-theme-id={th.id}
                            type="button"
                            onClick={(e) => {
                              if (active) return;
                              // Kaona Kit 1.2.0 themeRipple (s3·b1): the new background opens in a circle
                              // from the button, then the theme applies (at once under a guardrail).
                              rippleTheme(
                                e.currentTarget,
                                () => {
                                  const base = configRef.current || config;
                                  persistNextConfig({
                                    ...base,
                                    settings: { ...base.settings, theme: th.id },
                                  });
                                },
                                { mode: "cover", color: th.bgPreview }
                              );
                            }}
                            className={`p-3 rounded-xl border text-left transition cursor-pointer ${
                              active
                                ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                                : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                            }`}
                          >
                            <div className="flex items-center gap-2.5">
                              <span
                                className="w-5 h-5 rounded-full border border-white/20 flex items-center justify-center shrink-0"
                                style={{ backgroundColor: th.bgPreview }}
                              >
                                <span
                                  className="w-2.5 h-2.5 rounded-full"
                                  style={{ backgroundColor: th.swatch }}
                                />
                              </span>
                              <span className="text-xs font-semibold text-[var(--k-fg)] truncate">
                                {locale === "fr" ? th.name : th.nameEn}
                              </span>
                            </div>
                            <div className="text-[10.5px] text-[var(--k-dim)] mt-1.5 truncate">
                              {locale === "fr" ? th.desc : th.descEn}
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Wheel Scale, Ring 1 Dwell-to-Bloom & WebAudio Haptics */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                    <div className="k-card p-5 space-y-3.5">
                      <div className="space-y-1">
                        <div className="flex justify-between text-xs text-[var(--k-fg)] font-medium">
                          <span>{t(locale, "settings.wheelScale")}</span>
                          <span className="font-mono text-[var(--k-accent)]">
                            {Math.round((config.settings.wheelScale || 1) * 100)} %
                          </span>
                        </div>
                        <input
                          type="range"
                          min={80}
                          max={125}
                          value={Math.round((config.settings.wheelScale || 1) * 100)}
                          onChange={(e) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                wheelScale: Number(e.target.value) / 100,
                              },
                            })
                          }
                          className="w-full"
                        />
                      </div>

                      <div className="space-y-1">
                        <div className="flex justify-between text-xs text-[var(--k-fg)] font-medium">
                          <span>{t(locale, "settings.ring1Dwell")}</span>
                          <span className="font-mono text-[var(--k-accent)]">
                            {config.settings.ring1DwellMs ?? 185} ms
                          </span>
                        </div>
                        <p className="text-[10.5px] text-[var(--k-dim)]">
                          {t(locale, "settings.ring1DwellDesc")}
                        </p>
                        <input
                          type="range"
                          min={110}
                          max={340}
                          step={15}
                          value={config.settings.ring1DwellMs ?? 185}
                          onChange={(e) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                ring1DwellMs: Number(e.target.value),
                              },
                            })
                          }
                          className="w-full"
                        />
                      </div>
                    </div>

                    <div className="k-card p-5 space-y-3.5">
                      {/* Kaona Kit 1.3.0 (HANDOFFS/35): "Interface sounds", then one switch per sound type. */}
                      <KaonaSoundSettings
                        labels={{
                          title: t(locale, "settings.sounds.title"),
                          desc: t(locale, "settings.sounds.desc"),
                          types: t(locale, "settings.sounds.types"),
                          groups: {
                            hover: t(locale, "settings.sounds.group.hover"),
                            click: t(locale, "settings.sounds.group.click"),
                            toggles: t(locale, "settings.sounds.group.toggles"),
                            notify: t(locale, "settings.sounds.group.notify"),
                            feedback: t(locale, "settings.sounds.group.feedback"),
                            windows: t(locale, "settings.sounds.group.windows"),
                          },
                        }}
                        onMasterChange={(on) => {
                          const cur = configRef.current;
                          if (!cur || (cur.settings.soundHaptics !== false) === on) return;
                          persistNextConfig({ ...cur, settings: { ...cur.settings, soundHaptics: on } });
                        }}
                      />

                      <div className="space-y-1">
                        <div className="flex justify-between text-[11px] text-[var(--k-dim)]">
                          <span>{t(locale, "settings.soundVolume")}</span>
                          <span className="font-mono text-[var(--k-fg)]">
                            {Math.round((config.settings.soundVolume ?? 0.35) * 100)} %
                          </span>
                        </div>
                        <input
                          type="range"
                          min={5}
                          max={100}
                          step={5}
                          value={Math.round((config.settings.soundVolume ?? 0.35) * 100)}
                          onChange={(e) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                soundVolume: Number(e.target.value) / 100,
                              },
                            })
                          }
                          className="w-full"
                        />
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-1">
                        <span className="text-xs text-[var(--k-dim)]">Eyedropper Format</span>
                        <div className="flex items-center gap-1">
                          {(["HEX", "RGB", "OKLCH"] as const).map((fmt) => (
                            <button
                              key={fmt}
                              type="button"
                              onClick={() =>
                                persistNextConfig({
                                  ...config,
                                  settings: { ...config.settings, defaultColorFormat: fmt },
                                })
                              }
                              className={`px-2.5 py-1 rounded-lg text-[11px] font-mono border cursor-pointer ${
                                config.settings.defaultColorFormat === fmt
                                  ? "k-btn-accent"
                                  : "bg-[var(--k-panel)] border-[var(--k-line)] text-[var(--k-muted)]"
                              }`}
                            >
                              {fmt}
                            </button>
                          ))}
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* v2.2.0 Album Cover Hub + Drop2Wheel + Contextual Magic Selection Ring */}
                  <div className="k-card p-5 space-y-3.5">
                    <div>
                      <h3 className="text-sm font-semibold text-[var(--k-fg)] flex items-center gap-2">
                        <KaonaIcon name="Sparkles" size={15} className="text-[var(--k-accent)]" />
                        <span>
                          {locale === "fr"
                            ? "Pochette Musicale, Drop2Wheel & Anneau Magique"
                            : "Album Artwork Hub, Drop2Wheel & Magic Selection Ring"}
                        </span>
                      </h3>
                      <p className="text-xs text-[var(--k-dim)] mt-0.5">
                        {locale === "fr"
                          ? "Personnalisez l’affichage de la pochette dans le cercle central et les anneaux contextuels intelligents."
                          : "Customize the dimmed album cover inside the central Hub and smart contextual rings."}
                      </p>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <label className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-start justify-between gap-3 cursor-pointer">
                        <div>
                          <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-1.5">
                            <KaonaIcon name="Music" size={13} className="text-[var(--k-accent)] shrink-0" />
                            <span>
                              {locale === "fr"
                                ? "Pochette d’album estompée"
                                : "Dimmed Album Cover"}
                            </span>
                          </div>
                          <div className="text-[10.5px] text-[var(--k-dim)] mt-1 leading-snug">
                            {locale === "fr"
                              ? "Fond translucide et sobre dans le cercle central pendant la lecture Kaona Player / système."
                              : "Subtle, dimmed & translucent album artwork inside the central Hub while playing."}
                          </div>
                        </div>
                        <KaonaToggle
                          checked={config.settings.albumCoverHubBg !== false}
                          onChange={(on) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                albumCoverHubBg: on,
                              },
                            })
                          }
                        />
                      </label>

                      <label className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-start justify-between gap-3 cursor-pointer">
                        <div>
                          <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-1.5">
                            <KaonaIcon name="FolderPlus" size={13} className="text-[var(--k-accent)] shrink-0" />
                            <span>Drop2Wheel</span>
                          </div>
                          <div className="text-[10.5px] text-[var(--k-dim)] mt-1 leading-snug">
                            {locale === "fr"
                              ? "Activez le raccourci pendant le glisser-déposer d’un fichier pour le déposer sur une action."
                              : "Trigger the wheel while dragging a file to drop it directly onto a file action."}
                          </div>
                        </div>
                        <KaonaToggle
                          checked={config.settings.dropToWheelEnabled !== false}
                          onChange={(on) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                dropToWheelEnabled: on,
                              },
                            })
                          }
                        />
                      </label>

                      <label className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-start justify-between gap-3 cursor-pointer">
                        <div>
                          <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-1.5">
                            <KaonaIcon name="Wand2" size={13} className="text-[var(--k-accent)] shrink-0" />
                            <span>
                              {locale === "fr"
                                ? "Anneau Magique sélection"
                                : "Magic Selection Ring"}
                            </span>
                          </div>
                          <div className="text-[10.5px] text-[var(--k-dim)] mt-1 leading-snug">
                            {locale === "fr"
                              ? "Actions contextuelles automatiques sur texte, URL, couleur (#HEX/OKLCH), JSON ou code."
                              : "Automatic contextual actions on selected text, URLs, colors, JSON, or code."}
                          </div>
                        </div>
                        <KaonaToggle
                          checked={config.settings.magicSelectionRingAuto !== false}
                          onChange={(on) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                magicSelectionRingAuto: on,
                              },
                            })
                          }
                        />
                      </label>
                    </div>
                  </div>
                </div>
              )}

              {/* ─── 1B. KAONA ID & SYNCHRONISATION CLOUD AUTOMATIQUE ─── */}
              {settingsCategory === "kaona_cloud" && (
                <div className="space-y-4">
                  <div className="k-card-elevated p-5 space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-4">
                      <div className="flex items-start gap-3">
                        <div className="w-10 h-10 rounded-xl bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] flex items-center justify-center text-[var(--k-accent)] shrink-0">
                          <KaonaIcon name="Cloud" size={19} />
                        </div>
                        <div>
                          <div className="flex items-center gap-2 flex-wrap">
                            <h2 className="text-sm font-semibold text-[var(--k-fg)]">
                              {ta(locale, "title")}
                            </h2>
                            <span
                              className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-mono flex items-center gap-1.5 border ${
                                kaonaAccount.signedIn
                                  ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-300"
                                  : "bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-dim)]"
                              }`}
                            >
                              <KaonaIcon
                                name={kaonaAccount.signedIn ? "UserCheck" : "Cloud"}
                                size={11}
                              />
                              <span>
                                {kaonaAccount.signedIn
                                  ? ta(locale, "connected")
                                  : ta(locale, "signedOut")}
                              </span>
                            </span>
                          </div>
                          <p className="text-xs text-[var(--k-dim)] mt-1">
                            {ta(locale, "intro")}
                          </p>
                        </div>
                      </div>
                    </div>

                    {kaonaAccount.signedIn && kaonaAccount.user ? (
                      <div className="space-y-4 pt-1">
                        {kaonaAccount.needsConsent && (
                          <div className="p-4 rounded-xl bg-amber-500/10 border border-amber-400/40 space-y-2.5">
                            <div className="text-xs font-semibold text-[var(--k-fg)]">
                              {ta(locale, "consentTitle")}
                            </div>
                            <div className="text-[11px] text-[var(--k-muted)] leading-relaxed">
                              {ta(locale, "consentBody")}
                            </div>
                            <div className="flex flex-wrap gap-2">
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await wheelBridge.grantKaonaSyncConsent();
                                  if (res.state) setKaonaAccount(res.state);
                                  if (res.error) showToast(res.error);
                                }}
                                className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-semibold cursor-pointer"
                              >
                                {ta(locale, "consentEnable")}
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  const res = await wheelBridge.signOutKaonaAccount();
                                  if (res.state) setKaonaAccount(res.state);
                                  if (res.revoked === false) showToast(ta(locale, "signedOutNotRevoked"));
                                }}
                                className="px-3 py-2 rounded-xl bg-[var(--k-surface)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] cursor-pointer"
                              >
                                {ta(locale, "consentDecline")}
                              </button>
                            </div>
                          </div>
                        )}
                        {!kaonaAccount.needsConsent && (kaonaAccount.withheldCount ?? 0) > 0 && (
                          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] text-[11px] text-[var(--k-muted)]">
                            {ta(locale, "withheld", { n: kaonaAccount.withheldCount ?? 0 })}
                          </div>
                        )}
                        <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line-strong)] flex flex-wrap items-center justify-between gap-3">
                          <div className="space-y-0.5">
                            <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-2">
                              <span>
                                @{kaonaAccount.user.handle || kaonaAccount.user.email.split("@")[0]}
                              </span>
                              <span className="text-[11px] font-normal text-[var(--k-dim)]">
                                ({kaonaAccount.user.email})
                              </span>
                            </div>
                            <div className="text-[11px] text-[var(--k-dim)]">
                              {kaonaAccount.syncing
                                ? ta(locale, "syncing")
                                : kaonaAccount.lastSyncAt
                                ? `${ta(locale, "lastSync")} ${new Date(kaonaAccount.lastSyncAt).toLocaleString(locale)}`
                                : ta(locale, "ready")}
                            </div>
                            {kaonaAccount.lastError && (
                              <div className="text-[11px] text-amber-300 mt-1">
                                {kaonaAccount.lastError}
                              </div>
                            )}
                          </div>

                          <div className="flex flex-wrap items-center gap-2">
                            <button
                              type="button"
                              disabled={kaonaAccount.syncing}
                              onClick={async () => {
                                const res = await wheelBridge.syncKaonaCloudNow();
                                if (res.state) setKaonaAccount(res.state);
                                if (res.ok) {
                                  showToast(
                                    ta(locale, "synced")
                                  );
                                } else if (res.error) {
                                  showToast(res.error);
                                }
                              }}
                              className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <KaonaIcon name="RefreshCw" size={13} />
                              <span>
                                {ta(locale, "syncNow")}
                              </span>
                            </button>

                            <button
                              type="button"
                              onClick={async () => {
                                const res = await wheelBridge.signOutKaonaAccount();
                                if (res.state) setKaonaAccount(res.state);
                                showToast(
                                  ta(locale, res.revoked === false ? "signedOutNotRevoked" : "signedOutToast")
                                );
                              }}
                              className="px-3 py-2 rounded-xl bg-[var(--k-surface)] hover:bg-rose-500/15 border border-[var(--k-line)] hover:border-rose-400/40 text-xs text-[var(--k-muted)] hover:text-rose-300 flex items-center gap-1.5 cursor-pointer transition"
                            >
                              <KaonaIcon name="LogOut" size={13} />
                              <span>{ta(locale, "signOut")}</span>
                            </button>
                          </div>
                        </div>

                        <label className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                          <div>
                            <div className="text-xs font-semibold text-[var(--k-fg)]">
                              {ta(locale, "autoTitle")}
                            </div>
                            <div className="text-[11px] text-[var(--k-dim)] mt-0.5">
                              {ta(locale, "autoDesc")}
                            </div>
                          </div>
                          <KaonaToggle
                            checked={config.settings.kaonaCloudAutoSync !== false}
                            onChange={(on) =>
                              persistNextConfig({
                                ...config,
                                settings: {
                                  ...config.settings,
                                  kaonaCloudAutoSync: on,
                                },
                              })
                            }
                          />
                        </label>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
                          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
                            <div className="text-[10px] font-mono uppercase text-[var(--k-dim)]">
                              {ta(locale, "syncedProfiles")}
                            </div>
                            <div className="text-xs font-semibold text-[var(--k-fg)] mt-0.5">
                              {config.profiles.length}
                            </div>
                          </div>
                          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
                            <div className="text-[10px] font-mono uppercase text-[var(--k-dim)]">
                              {ta(locale, "skinMode")}
                            </div>
                            <div className="text-xs font-semibold text-[var(--k-fg)] mt-0.5 truncate">
                              {currentSkin} · {currentRingMode}
                            </div>
                          </div>
                          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
                            <div className="text-[10px] font-mono uppercase text-[var(--k-dim)]">
                              {ta(locale, "macros")}
                            </div>
                            <div className="text-xs font-semibold text-[var(--k-fg)] mt-0.5">
                              {config.macros.length}
                            </div>
                          </div>
                          <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
                            <div className="text-[10px] font-mono uppercase text-[var(--k-dim)]">
                              {ta(locale, "snippets")}
                            </div>
                            <div className="text-xs font-semibold text-[var(--k-fg)] mt-0.5">
                              {(config.snippets || []).length}
                            </div>
                          </div>
                        </div>
                      </div>
                    ) : (
                      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                        {/* Option A: approve in the browser (the main process polls) */}
                        <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line-strong)] space-y-3 flex flex-col justify-between">
                          <div className="space-y-2">
                            <div className="flex items-center gap-2 text-xs font-semibold text-[var(--k-fg)]">
                              <KaonaIcon name="Globe" size={14} className="text-[var(--k-accent)]" />
                              <span>{ta(locale, "browserTitle")}</span>
                            </div>
                            <p className="text-[11px] text-[var(--k-dim)]">{ta(locale, "browserDesc")}</p>
                          </div>

                          {kaonaAccount.browserSignIn ? (
                            <div
                              className="p-3 rounded-xl bg-[var(--k-surface)] border border-[var(--k-accent)] text-center space-y-1.5"
                              role="status"
                            >
                              <div className="text-[10px] font-mono uppercase text-[var(--k-dim)]">
                                {ta(locale, "browserWaiting")}
                              </div>
                              <div
                                dir="ltr"
                                className="text-lg font-mono font-bold tracking-widest text-[var(--k-accent)] select-text"
                              >
                                {kaonaAccount.browserSignIn.code}
                              </div>
                              <div className="text-[10.5px] text-[var(--k-muted)]">{ta(locale, "browserCheck")}</div>
                              {kaonaAccount.browserSignIn.browserOpened === false && (
                                <div className="text-[10.5px] text-amber-300">{ta(locale, "browserNotOpened")}</div>
                              )}
                              <div className="text-[10.5px] text-[var(--k-dim)] select-text">
                                {ta(locale, "browserManual", { page: kaonaAccount.browserSignIn.page })}
                              </div>
                              <div className="flex items-center justify-center gap-3">
                                <button
                                  type="button"
                                  onClick={() => wheelBridge.reopenKaonaBrowserSignIn()}
                                  className="text-[10.5px] text-[var(--k-accent)] underline cursor-pointer"
                                >
                                  {ta(locale, "browserReopen")}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => wheelBridge.cancelKaonaBrowserSignIn()}
                                  className="text-[10.5px] text-[var(--k-dim)] hover:text-[var(--k-fg)] underline cursor-pointer"
                                >
                                  {ta(locale, "cancel")}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-2">
                              {kaonaAccount.browserSignInError && (
                                <div className="text-[11px] text-rose-300 flex items-start gap-1.5" role="alert">
                                  <KaonaIcon name="AlertTriangle" size={13} className="shrink-0 mt-0.5" />
                                  <span>{ta(locale, BROWSER_SIGNIN_ERRORS[kaonaAccount.browserSignInError])}</span>
                                </div>
                              )}
                              <button
                                type="button"
                                disabled={kaonaBrowserBusy}
                                onClick={async () => {
                                  setKaonaBrowserBusy(true);
                                  setKaonaAuthFeedback(null);
                                  try {
                                    await wheelBridge.startKaonaBrowserSignIn(locale);
                                  } finally {
                                    setKaonaBrowserBusy(false);
                                  }
                                }}
                                className="k-btn-accent w-full py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                              >
                                <KaonaIcon name="ExternalLink" size={13} />
                                <span>{ta(locale, kaonaBrowserBusy ? "browserOpening" : "browserTitle")}</span>
                              </button>
                            </div>
                          )}
                        </div>

                        {/* Option B: e-mail code */}
                        <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-3">
                          <div className="flex items-center gap-2 text-xs font-semibold text-[var(--k-fg)]">
                            <KaonaIcon name="Mail" size={14} className="text-[var(--k-accent)]" />
                            <span>
                              {ta(locale, "emailTitle")}
                            </span>
                          </div>
                          <p className="text-[11px] text-[var(--k-dim)]">
                            {ta(locale, "emailDesc")}
                          </p>

                          <input
                            type="email"
                            value={kaonaEmail}
                            disabled={kaonaAuthBusy || kaonaCodeSent}
                            onChange={(e) => setKaonaEmail(e.target.value)}
                            placeholder="name@example.com"
                            className="w-full h-9 px-3 rounded-xl bg-[var(--k-surface)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] focus:outline-none focus:border-[var(--k-accent)]"
                          />

                          {kaonaCodeSent ? (
                            <div className="space-y-2">
                              <input
                                type="text"
                                inputMode="numeric"
                                maxLength={8}
                                value={kaonaMagicCode}
                                onChange={(e) => setKaonaMagicCode(e.target.value)}
                                placeholder={ta(locale, "codePlaceholder")}
                                className="w-full h-9 px-3 rounded-xl bg-[var(--k-surface)] border border-[var(--k-accent)] text-xs font-mono tracking-widest text-[var(--k-fg)] focus:outline-none"
                              />
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  disabled={kaonaAuthBusy || kaonaMagicCode.trim().length < 4}
                                  onClick={async () => {
                                    setKaonaAuthBusy(true);
                                    setKaonaAuthFeedback(null);
                                    try {
                                      const res = await wheelBridge.verifyKaonaMagicCode({
                                        email: kaonaEmail.trim(),
                                        code: kaonaMagicCode.trim(),
                                      });
                                      if (res.state) setKaonaAccount(res.state);
                                      if (res.ok) {
                                        setKaonaCodeSent(false);
                                        setKaonaMagicCode("");
                                        showToast(ta(locale, "signedInToast"));
                                      } else {
                                        setKaonaAuthFeedback({
                                          ok: false,
                                          msg: res.error || ta(locale, "badCode"),
                                        });
                                      }
                                    } finally {
                                      setKaonaAuthBusy(false);
                                    }
                                  }}
                                  className="k-btn-accent flex-1 py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                                >
                                  <KaonaIcon name="Check" size={13} />
                                  <span>{ta(locale, "verify")}</span>
                                </button>
                                <button
                                  type="button"
                                  onClick={() => {
                                    setKaonaCodeSent(false);
                                    setKaonaMagicCode("");
                                  }}
                                  className="py-2 px-3 rounded-xl bg-[var(--k-surface)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] cursor-pointer"
                                >
                                  {ta(locale, "edit")}
                                </button>
                              </div>
                            </div>
                          ) : (
                            <button
                              type="button"
                              disabled={kaonaAuthBusy || !kaonaEmail.includes("@")}
                              onClick={async () => {
                                setKaonaAuthBusy(true);
                                setKaonaAuthFeedback(null);
                                try {
                                  const res = await wheelBridge.requestKaonaMagicLink(
                                    kaonaEmail.trim()
                                  );
                                  if (res.ok) {
                                    setKaonaCodeSent(true);
                                    setKaonaAuthFeedback({
                                      ok: true,
                                      msg:
                                        ta(locale, "codeSent"),
                                    });
                                  } else {
                                    setKaonaAuthFeedback({
                                      ok: false,
                                      msg: res.error || ta(locale, "sendFailed"),
                                    });
                                  }
                                } finally {
                                  setKaonaAuthBusy(false);
                                }
                              }}
                              className="k-btn-accent w-full py-2 px-3 rounded-xl text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer disabled:opacity-50"
                            >
                              <KaonaIcon name="Send" size={13} />
                              <span>
                                {ta(locale, "sendCode")}
                              </span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}

                    {kaonaAuthFeedback && (
                      <div
                        className={`px-3.5 py-2.5 rounded-xl border text-xs flex items-center gap-2 ${
                          kaonaAuthFeedback.ok
                            ? "bg-emerald-500/10 border-emerald-400/40 text-emerald-300"
                            : "bg-rose-500/10 border-rose-400/40 text-rose-300"
                        }`}
                      >
                        <KaonaIcon
                          name={kaonaAuthFeedback.ok ? "CheckCircle2" : "AlertTriangle"}
                          size={14}
                        />
                        <span>{kaonaAuthFeedback.msg}</span>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* ─── 2. SOURIS & AUDIO (TRIGGER, THUMB WHEEL, CHORDS & AUDIO ENDPOINTS) ─── */}
              {settingsCategory === "mouse_audio" && (
                <div className="space-y-4">
                  {/* Hardware & Keyboard Dual Trigger (#1 + #2) + Logi Options+ F14 Helper */}
                  <div className="k-card p-5 space-y-4">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-[var(--k-fg)] flex items-center gap-2">
                          <KaonaIcon name="Mouse" size={15} className="text-[var(--k-accent)]" />
                          <span>{t(locale, "settings.triggerTitle")}</span>
                        </h3>
                        <p className="text-xs text-[var(--k-dim)] mt-0.5">
                          <span>#1 : </span>
                          <code className="text-[var(--k-accent)]">
                            {config.settings.trigger.label}
                          </code>
                          {config.settings.secondaryTrigger?.enabled && (
                            <>
                              <span> · #2 : </span>
                              <code className="text-[var(--k-accent)]">
                                {config.settings.secondaryTrigger.label}
                              </code>
                            </>
                          )}
                          {showPersonal && logiSync?.foundLogiOptions && " · Logi Options+ Ready"}
                        </p>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setOnboardingOpen(true)}
                          className="px-2.5 py-2 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] hover:text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer"
                          title={
                            locale === "fr"
                              ? "Ouvrir l’assistant de permissions OS et d’onboarding"
                              : "Open OS Permissions & Setup Wizard"
                          }
                        >
                          <KaonaIcon name="Shield" size={13} className="text-[var(--k-accent)]" />
                          <span>{locale === "fr" ? "Assistant OS" : "OS Wizard"}</span>
                        </button>

                        {showPersonal && (
                          <button
                            type="button"
                            onClick={() => {
                              applyMxMasterPreset("f14_gesture", 1);
                              setBindCountdown(3);
                              wheelBridge.emitLogiBindKey("F14", 3);
                            }}
                            className="px-3 py-2 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-xs font-medium text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer"
                          >
                            <KaonaIcon name="Command" size={13} className="text-[var(--k-accent)]" />
                            <span>
                              {bindCountdown !== null
                                ? `F14 (${bindCountdown}s)…`
                                : t(locale, "settings.logiHelper")}
                            </span>
                          </button>
                        )}

                        <button
                          type="button"
                          onClick={() => {
                            if (capturingSlot === 1) {
                              setCapturingSlot(null);
                              wheelBridge.stopTriggerCapture();
                            } else {
                              void beginTriggerCapture(1);
                            }
                          }}
                          className={`px-3.5 py-2 rounded-xl text-xs font-medium cursor-pointer ${
                            capturingSlot === 1
                              ? "bg-amber-500/20 border border-amber-400 text-amber-200 animate-pulse"
                              : "k-btn-accent"
                          }`}
                        >
                          {capturingSlot === 1
                            ? `#1 · ${ts(locale, "capture.pressing")}`
                            : t(locale, "settings.captureTrigger")}
                        </button>
                      </div>
                    </div>

                    {captureIssue && (
                      <div
                        role="alert"
                        className="p-3 rounded-xl bg-amber-500/10 border border-amber-400/40 text-[11.5px] text-[var(--k-fg)] flex flex-wrap items-center justify-between gap-2.5"
                      >
                        <span className="flex items-start gap-2 min-w-0 flex-1">
                          <KaonaIcon name="Shield" size={13} className="text-amber-400 shrink-0 mt-0.5" />
                          <span>
                            {captureIssue === "permission"
                              ? ts(locale, "capture.permission")
                              : captureIssue === "input_group"
                                ? ts(locale, "capture.inputGroup")
                                : captureIssue === "hook"
                                  ? ts(locale, "capture.hook")
                                  : captureIssue === "timeout"
                                    ? ts(locale, "capture.timeout")
                                    : ts(locale, "capture.daemon")}
                          </span>
                        </span>
                        <span className="flex items-center gap-1.5 shrink-0">
                          {captureIssue === "permission" && isMac && (
                            <button
                              type="button"
                              onClick={() => wheelBridge.requestOsPermission("accessibility").catch(() => {})}
                              className="px-2.5 py-1.5 rounded-lg k-btn-accent text-[11px] font-medium cursor-pointer"
                            >
                              {ts(locale, "capture.openSettings")}
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => setCaptureIssue(null)}
                            className="h-7 w-7 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[var(--k-dim)] hover:text-[var(--k-fg)] flex items-center justify-center cursor-pointer"
                            aria-label={t(locale, "topbar.close")}
                          >
                            <KaonaIcon name="X" size={12} />
                          </button>
                        </span>
                      </div>
                    )}

                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                      <button
                        type="button"
                        onClick={() => applyMxMasterPreset("alt_space", 1)}
                        className={`p-3 rounded-xl border text-left cursor-pointer ${
                          config.settings.trigger.kind === "key" &&
                          config.settings.trigger.key === "Space" &&
                          config.settings.trigger.alt
                            ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                            : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                        }`}
                      >
                        <div className="text-xs font-semibold text-[var(--k-fg)]">
                          Alt + Space
                        </div>
                        <div className="text-[11px] text-[var(--k-dim)] mt-0.5">
                          {locale === "fr"
                            ? "Clavier universel (Démo par défaut)"
                            : "Universal keyboard shortcut"}
                        </div>
                      </button>

                      {showPersonal && (
                        <button
                          type="button"
                          onClick={() => applyMxMasterPreset("f14_gesture", 1)}
                          className={`p-3 rounded-xl border text-left cursor-pointer ${
                            config.settings.trigger.kind === "key" &&
                            config.settings.trigger.key === "F14"
                              ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                              : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                          }`}
                        >
                          <div className="text-xs font-semibold text-[var(--k-fg)]">
                            MX Master 3 Thumb → `F14`
                          </div>
                          <div className="text-[11px] text-[var(--k-dim)] mt-0.5">
                            Hold = Wheel · Tap = Dictation
                          </div>
                        </button>
                      )}

                      <button
                        type="button"
                        onClick={() => applyMxMasterPreset("middle", 1)}
                        className={`p-3 rounded-xl border text-left cursor-pointer ${
                          config.settings.trigger.kind === "mouse" &&
                          config.settings.trigger.mouseButton === "MiddleClick"
                            ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                            : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                        }`}
                      >
                        <div className="text-xs font-semibold text-[var(--k-fg)]">
                          {ts(locale, "capture.middle")}
                        </div>
                        {showPersonal && (
                          <div className="text-[11px] text-[var(--k-dim)] mt-0.5">
                            Zero Logi Options+ setup needed
                          </div>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => applyMxMasterPreset("mouse5", 1)}
                        className={`p-3 rounded-xl border text-left cursor-pointer ${
                          config.settings.trigger.kind === "mouse" &&
                          config.settings.trigger.mouseButton === "Mouse5"
                            ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                            : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                        }`}
                      >
                        <div className="text-xs font-semibold text-[var(--k-fg)]">
                          Side Button (`Mouse5` / `Mouse4`)
                        </div>
                        <div className="text-[11px] text-[var(--k-dim)] mt-0.5">
                          Standard Forward/Back side button
                        </div>
                      </button>
                    </div>

                    {/* Secondary Simultaneous Trigger (#2 — Keyboard OR Mouse) */}
                    <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-2.5">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <label className="flex items-center gap-2.5 cursor-pointer">
                          <KaonaToggle
                            checked={!!config.settings.secondaryTrigger?.enabled}
                            onChange={(on) => {
                              const prevSec = config.settings.secondaryTrigger || {
                                enabled: true,
                                kind: "mouse" as const,
                                mouseButton: "Mouse5" as const,
                                key: "F14",
                                vk: 125,
                                ctrl: false,
                                alt: false,
                                shift: false,
                                win: false,
                                label: "Mouse 5 (Forward Thumb)",
                              };
                              persistNextConfig({
                                ...config,
                                settings: {
                                  ...config.settings,
                                  secondaryTrigger: {
                                    ...prevSec,
                                    enabled: on,
                                  },
                                },
                              });
                            }}
                          />
                          <div>
                            <div className="text-xs font-semibold text-[var(--k-fg)]">
                              {locale === "fr"
                                ? "Second Déclencheur Simultané (#2 — Souris ou Clavier)"
                                : "Secondary Simultaneous Trigger (#2 — Mouse or Keyboard)"}
                            </div>
                            <div className="text-[11px] text-[var(--k-dim)]">
                              {config.settings.secondaryTrigger?.enabled
                                ? `${locale === "fr" ? "Actif :" : "Active:"} ${config.settings.secondaryTrigger.label}`
                                : locale === "fr"
                                ? "Permet d’utiliser à la fois un bouton souris ET un raccourci clavier"
                                : "Use both a mouse button AND a keyboard shortcut at the same time"}
                            </div>
                          </div>
                        </label>

                        {config.settings.secondaryTrigger?.enabled && (
                          <button
                            type="button"
                            onClick={() => {
                              if (capturingSlot === 2) {
                                setCapturingSlot(null);
                                wheelBridge.stopTriggerCapture();
                              } else {
                                void beginTriggerCapture(2);
                              }
                            }}
                            className={`px-3 py-1.5 rounded-xl text-xs font-medium cursor-pointer ${
                              capturingSlot === 2
                                ? "bg-amber-500/20 border border-amber-400 text-amber-200 animate-pulse"
                                : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-[var(--k-fg)]"
                            }`}
                          >
                            {capturingSlot === 2
                              ? `#2 · ${ts(locale, "capture.pressing")}`
                              : locale === "fr"
                              ? "Capturer #2…"
                              : "Capture #2…"}
                          </button>
                        )}
                      </div>

                      {config.settings.secondaryTrigger?.enabled && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {(
                            [
                              { id: "mouse5", label: "Mouse 5" },
                              { id: "mouse4", label: "Mouse 4" },
                              { id: "middle", label: "Middle Click" },
                              { id: "alt_space", label: "Alt + Space" },
                              { id: "f14_gesture", label: "F14" },
                              { id: "ctrl_alt_tab", label: "Ctrl+Alt+Tab" },
                            ] as const
                          )
                            .filter((p) => showPersonal || p.id !== "f14_gesture")
                            .map((p) => (
                            <button
                              key={p.id}
                              type="button"
                              onClick={() => applyMxMasterPreset(p.id, 2)}
                              className="px-2.5 py-1 rounded-lg bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] font-mono text-[var(--k-muted)] hover:text-[var(--k-accent)] cursor-pointer"
                            >
                              {p.label}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                      <div>
                        <label className="block text-[11px] text-[var(--k-dim)] mb-1">
                          {t(locale, "settings.tapBehavior")}
                        </label>
                        <GlassSelect
                          value={currentTapPresetValue}
                          onChange={(e) => handleTapPresetChange(e.target.value)}
                          className="w-full"
                        >
                          <option value="kaona_handsfree">
                            Kaona Flow — Hands-Free (Ctrl+Shift+Alt)
                          </option>
                          <option value="kaona_ptt">Kaona Flow — PTT (RightCtrl)</option>
                          <option value="kaona_vision">Kaona Flow — Vision-Aware (Alt+!)</option>
                          <option value="kaona_architect">Prompt Architect AI (Alt+Shift+A)</option>
                          <option value="media_play">Media — Play / Pause</option>
                          <option value="lock_wheel">{t(locale, "settings.tapLock")}</option>
                          <option value="none">{t(locale, "settings.tapNone")}</option>
                        </GlassSelect>
                      </div>

                      <div>
                        <label className="block text-[11px] text-[var(--k-dim)] mb-1">
                          {t(locale, "settings.thumbWheelTitle")}
                        </label>
                        <GlassSelect
                          value={config.settings.thumbWheelMode || "volume"}
                          onChange={(e) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                thumbWheelMode: e.target.value as ThumbWheelMode,
                              },
                            })
                          }
                          className="w-full"
                        >
                          <option value="volume">System Volume (CoreAudio)</option>
                          <option value="app_volume">
                            Foreground App Volume (Per-App Mixer)
                          </option>
                          <option value="jog_context">
                            Contextual Jog (Resolve Timeline / Adobe Brush / Zoom)
                          </option>
                          <option value="brightness">Screen Brightness (SunsetScreen)</option>
                          <option value="ring_switch">Switch Ring 1 ⇄ Ring 2</option>
                          <option value="tabs">Browser / IDE Tabs (Ctrl+Tab)</option>
                          <option value="desktops">Virtual Desktops (Ctrl+Win+←/→)</option>
                        </GlassSelect>
                      </div>
                    </div>

                    {/* MX Master 3 Thumb Chords (F14 + Left / Middle Click): administrator only */}
                    {showPersonal && (
                    <div className="p-3.5 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <div className="text-xs font-semibold text-[var(--k-fg)]">
                          {t(locale, "settings.thumbChordsTitle")}
                        </div>
                        <div className="text-[11px] text-[var(--k-dim)]">
                          {t(locale, "settings.thumbChordsDesc")} (`F14 + Left Click` = Play/Pause ·
                          `F14 + Middle Click` = Capture)
                        </div>
                      </div>
                      <KaonaToggle
                        label={t(locale, "settings.thumbChordsTitle")}
                        checked={!!config.settings.thumbChordsEnabled}
                        onChange={(on) =>
                          persistNextConfig({
                            ...config,
                            settings: {
                              ...config.settings,
                              thumbChordsEnabled: on,
                            },
                          })
                        }
                      />
                    </div>
                    )}
                  </div>

                  {/* Global Mouse Buttons Remapping (Back / Forward / MiddleClick + Logi Options+ Import) */}
                  {renderMouseButtonsRemapper(globalProfile, false)}

                  {/* Mouse DPI & Speed Presets (Personal vs Guest High vs Precision) */}
                  {(() => {
                    const presets: MouseDpiPreset[] =
                      config.settings.mouseDpiPresets && config.settings.mouseDpiPresets.length > 0
                        ? config.settings.mouseDpiPresets
                        : [
                            { id: "dpi_precision", label: "Precision", dpi: 800, winSpeed: 7 },
                            { id: "dpi_personal", label: "Personal", dpi: 1200, winSpeed: 10 },
                            { id: "dpi_guest_fast", label: "Guest High", dpi: 2800, winSpeed: 16 },
                            { id: "dpi_turbo", label: "Ultra Fast", dpi: 4800, winSpeed: 20 },
                          ];
                    const activeId = config.settings.activeMouseDpiPresetId || presets[1]?.id || presets[0]?.id;
                    const savePresets = (nextList: MouseDpiPreset[], nextActiveId?: string) => {
                      persistNextConfig({
                        ...config,
                        settings: {
                          ...config.settings,
                          mouseDpiPresets: nextList,
                          activeMouseDpiPresetId: nextActiveId || activeId,
                        },
                      });
                    };
                    const autoSpeed = (dpi: number) =>
                      Math.max(1, Math.min(20, Math.round(10 + Math.log2(Math.max(200, dpi) / 1200) * 5)));

                    return (
                      <div className="k-card p-5 space-y-3.5">
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <div>
                            <h3 className="text-sm font-semibold text-[var(--k-fg)] flex items-center gap-2">
                              <KaonaIcon name="Gauge" size={16} className="text-[var(--k-accent)]" />
                              {getDpiModeText(locale, "title")}
                            </h3>
                            <p className="text-xs text-[var(--k-dim)] mt-0.5">
                              {getDpiModeText(locale, "desc")}
                            </p>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              onClick={() => wheelBridge.cycleMouseDpiPreset()}
                              className="k-btn-accent px-3 py-1.5 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer"
                            >
                              <KaonaIcon name="RefreshCw" size={12} />
                              <span>{getDpiModeText(locale, "cycleBtn")}</span>
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                const newId = `dpi_custom_${Date.now().toString(36)}`;
                                const next: MouseDpiPreset = {
                                  id: newId,
                                  label: getDpiModeText(locale, "newPresetDefault"),
                                  dpi: 2000,
                                  winSpeed: 14,
                                };
                                savePresets([...presets, next]);
                              }}
                              className="px-3 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] cursor-pointer"
                            >
                              {getDpiModeText(locale, "addBtn")}
                            </button>
                          </div>
                        </div>

                        <div className="space-y-2">
                          {presets.map((preset) => {
                            const isCurrent = preset.id === activeId;
                            const curSpeed = preset.winSpeed ?? autoSpeed(preset.dpi);
                            return (
                              <div
                                key={preset.id}
                                className={`p-3 rounded-xl border flex flex-wrap items-center gap-3 transition ${
                                  isCurrent
                                    ? "bg-[var(--k-panel-2)] border-[var(--k-accent)]"
                                    : "bg-[var(--k-panel)] border-[var(--k-line)]"
                                }`}
                              >
                                <button
                                  type="button"
                                  onClick={() => wheelBridge.setMouseDpiPreset(preset.id)}
                                  className={`px-2.5 py-1 rounded-lg text-[11px] font-medium cursor-pointer shrink-0 ${
                                    isCurrent
                                      ? "bg-[var(--k-accent)] text-black font-semibold"
                                      : "bg-[var(--k-panel-2)] hover:border-[var(--k-accent)] border border-[var(--k-line)] text-[var(--k-fg)]"
                                  }`}
                                >
                                  {isCurrent ? getDpiModeText(locale, "activeBadge") : `${preset.dpi} DPI`}
                                </button>

                                <input
                                  type="text"
                                  value={preset.label}
                                  maxLength={24}
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    savePresets(
                                      presets.map((p) => (p.id === preset.id ? { ...p, label: val } : p))
                                    );
                                  }}
                                  className="w-36 px-2.5 py-1 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)]"
                                />

                                <div className="flex items-center gap-2 flex-1 min-w-[200px]">
                                  <span className="text-[11px] text-[var(--k-dim)] shrink-0">
                                    {getDpiModeText(locale, "dpiLabel")}
                                  </span>
                                  <input
                                    type="range"
                                    min={400}
                                    max={6400}
                                    step={100}
                                    value={preset.dpi}
                                    onChange={(e) => {
                                      const nextDpi = Number(e.target.value);
                                      const nextSpd = autoSpeed(nextDpi);
                                      savePresets(
                                        presets.map((p) =>
                                          p.id === preset.id ? { ...p, dpi: nextDpi, winSpeed: nextSpd } : p
                                        )
                                      );
                                    }}
                                    className="flex-1"
                                  />
                                  <span className="text-[11px] font-mono text-[var(--k-fg)] w-14 text-right">
                                    {preset.dpi}
                                  </span>
                                </div>

                                <div className="flex items-center gap-1.5 shrink-0">
                                  <span className="text-[11px] text-[var(--k-dim)]">
                                    {getDpiModeText(locale, "speedLabel")}
                                  </span>
                                  <input
                                    type="number"
                                    min={1}
                                    max={20}
                                    value={curSpeed}
                                    onChange={(e) => {
                                      const nextSpd = Math.max(1, Math.min(20, Number(e.target.value) || 10));
                                      savePresets(
                                        presets.map((p) =>
                                          p.id === preset.id ? { ...p, winSpeed: nextSpd } : p
                                        )
                                      );
                                    }}
                                    className="w-14 px-2 py-1 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)] text-center"
                                  />
                                  <span className="text-[10px] text-[var(--k-dim)] font-mono">/20</span>
                                </div>

                                {presets.length > 1 && (
                                  <button
                                    type="button"
                                    onClick={() => {
                                      const filtered = presets.filter((p) => p.id !== preset.id);
                                      const nextAct = isCurrent ? filtered[0]?.id : activeId;
                                      savePresets(filtered, nextAct);
                                    }}
                                    className="p-1.5 rounded-lg text-[var(--k-dim)] hover:text-red-400 hover:bg-[var(--k-panel-2)] cursor-pointer"
                                    title="Delete"
                                  >
                                    <KaonaIcon name="Trash2" size={13} />
                                  </button>
                                )}
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    );
                  })()}

                  {/* Audio Output & Microphone Endpoints */}
                  <div className="k-card p-5 space-y-3.5">
                    <div className="flex items-center justify-between">
                      <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                        {t(locale, "settings.audioEndpoints")}
                      </h3>
                      <button
                        type="button"
                        onClick={() =>
                          wheelBridge.listAudioDevices().then((d) => setAudioDevices(d))
                        }
                        className="px-2.5 py-1 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] cursor-pointer"
                      >
                        <KaonaIcon name="RefreshCw" size={12} />
                      </button>
                    </div>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      <div className="space-y-1 max-h-44 overflow-y-auto pr-1">
                        {audioDevices.outputs.map((dev) => (
                          <button
                            key={dev.id}
                            type="button"
                            onClick={() => wheelBridge.setAudioDevice(dev.id, "render")}
                            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs cursor-pointer ${
                              dev.isDefault
                                ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                                : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                            }`}
                          >
                            <span className="truncate">{dev.name}</span>
                            {dev.isDefault && (
                              <span className="text-[10px] font-mono text-[var(--k-accent)] ml-2">
                                OUT
                              </span>
                            )}
                          </button>
                        ))}
                      </div>

                      <div className="space-y-1 max-h-44 overflow-y-auto pr-1">
                        {audioDevices.inputs.map((dev) => (
                          <button
                            key={dev.id}
                            type="button"
                            onClick={() => wheelBridge.setAudioDevice(dev.id, "capture")}
                            className={`w-full flex items-center justify-between px-3 py-2 rounded-xl border text-xs cursor-pointer ${
                              dev.isDefault
                                ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-fg)]"
                                : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                            }`}
                          >
                            <span className="truncate">{dev.name}</span>
                            {dev.isDefault && (
                              <span className="text-[10px] font-mono text-[var(--k-accent)] ml-2">
                                MIC
                              </span>
                            )}
                          </button>
                        ))}
                      </div>
                    </div>

                    {/* Logitech HID++ DPI (MX Master 3): administrator only */}
                    {wheelBridge.platform === "linux" && showPersonal && (
                      <div className="pt-3 border-t border-[var(--k-line)] flex items-center justify-between gap-3">
                        <span className="text-xs text-[var(--k-fg)]">
                          Linux HID++ DPI ({linuxDpi})
                        </span>
                        <div className="flex items-center gap-2">
                          <input
                            type="range"
                            min={400}
                            max={4000}
                            step={50}
                            value={linuxDpi}
                            onChange={(e) => setLinuxDpi(Number(e.target.value))}
                          />
                          <button
                            type="button"
                            onClick={() => wheelBridge.setLogiLinuxDpi(linuxDpi)}
                            className="k-btn-accent px-3 py-1 rounded-lg text-xs cursor-pointer"
                          >
                            DPI
                          </button>
                        </div>
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* ─── 3. GÉNÉRAL & SYSTÈME (STARTUP, FULLSCREEN GAME GUARD & BACKUP) ─── */}
              {settingsCategory === "general" && (
                <div className="space-y-4">
                  {/* Kaona ID administrator only (isAdmin from /v1/auth/me): raw flag, so the
                      toggle stays reachable while the preview hides the personal features. */}
                  {accountIsAdmin && (
                    <div className="k-card p-5">
                      <label className="flex items-center justify-between gap-3 cursor-pointer">
                        <div className="min-w-0">
                          <div className="text-xs font-semibold text-[var(--k-fg)] flex items-center gap-2">
                            <KaonaIcon name="Eye" size={13.5} className="text-[var(--k-accent)]" />
                            <span>{ts(locale, "preview.title")}</span>
                          </div>
                          <div className="text-[10.5px] text-[var(--k-dim)] mt-0.5">
                            {ts(locale, "preview.desc")}
                          </div>
                        </div>
                        <KaonaToggle
                          label={ts(locale, "preview.title")}
                          checked={previewNonAdmin}
                          onChange={(on) => updatePreviewNonAdmin(on)}
                        />
                      </label>
                    </div>
                  )}
                  <div className="k-card p-5 space-y-4">
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                      <label className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-[var(--k-fg)]">
                            {ts(locale, "startup.launchAtStartup")}
                          </div>
                          <div className="text-[10.5px] text-[var(--k-dim)]">
                            {ts(locale, "startup.launchAtStartupDesc")}
                          </div>
                        </div>
                        <KaonaToggle
                          label={ts(locale, "startup.launchAtStartup")}
                          checked={config.settings.launchAtStartup}
                          onChange={(on) => wheelBridge.setLaunchAtLogin(on)}
                        />
                      </label>

                      <label className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-[var(--k-fg)]">
                            {ts(locale, "startup.startMinimized")}
                          </div>
                          <div className="text-[10.5px] text-[var(--k-dim)]">
                            {ts(locale, "startup.startMinimizedDesc")}
                          </div>
                        </div>
                        <KaonaToggle
                          label={ts(locale, "startup.startMinimized")}
                          checked={!!config.settings.startMinimized}
                          onChange={(on) =>
                            persistNextConfig({
                              ...config,
                              settings: { ...config.settings, startMinimized: on },
                            })
                          }
                        />
                      </label>

                      <label className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                        <div className="min-w-0">
                          <div className="text-xs font-medium text-[var(--k-fg)]">
                            {ts(locale, "startup.closeKeepsRunning")}
                          </div>
                          <div className="text-[10.5px] text-[var(--k-dim)]">
                            {ts(locale, "startup.closeKeepsRunningDesc")}
                          </div>
                        </div>
                        <KaonaToggle
                          label={ts(locale, "startup.closeKeepsRunning")}
                          checked={config.settings.closeBehavior !== "quit"}
                          onChange={(on) =>
                            persistNextConfig({
                              ...config,
                              settings: { ...config.settings, closeBehavior: on ? "tray" : "quit" },
                            })
                          }
                        />
                      </label>

                      {wheelBridge.platform !== "linux" && (
                        <label className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                          <div className="min-w-0">
                            <div className="text-xs font-medium text-[var(--k-fg)]">
                              {ts(locale, isMac ? "startup.hideDockMac" : "startup.hideDockWin")}
                            </div>
                            <div className="text-[10.5px] text-[var(--k-dim)]">
                              {ts(locale, isMac ? "startup.hideDockMacDesc" : "startup.hideDockWinDesc")}
                            </div>
                          </div>
                          <KaonaToggle
                            label={ts(locale, isMac ? "startup.hideDockMac" : "startup.hideDockWin")}
                            checked={!!config.settings.hideDockWhenMinimized}
                            onChange={(on) =>
                              persistNextConfig({
                                ...config,
                                settings: { ...config.settings, hideDockWhenMinimized: on },
                              })
                            }
                          />
                        </label>
                      )}

                      <label className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                        <div>
                          <div className="text-xs font-medium text-[var(--k-fg)]">
                            {t(locale, "settings.pauseFullscreen")}
                          </div>
                          <div className="text-[10.5px] text-[var(--k-dim)]">
                            {t(locale, "settings.pauseFullscreenDesc")}
                          </div>
                        </div>
                        <KaonaToggle
                          checked={config.settings.pauseInFullscreen !== false}
                          onChange={(on) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                pauseInFullscreen: on,
                              },
                            })
                          }
                        />
                      </label>

                      <label className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                        <span className="text-xs font-medium text-[var(--k-fg)]">
                          {t(locale, "settings.openCenter")}
                        </span>
                        <KaonaToggle
                          checked={!!config.settings.openAtCenterOfScreen}
                          onChange={(on) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                openAtCenterOfScreen: on,
                              },
                            })
                          }
                        />
                      </label>
                    </div>

                    {/* Clipboard Privacy Guard & Lossless Full-Resolution PNG Storage */}
                    <div className="pt-3 border-t border-[var(--k-line)] space-y-2.5">
                      <div className="flex items-center gap-2 text-xs font-semibold text-[var(--k-fg)]">
                        <KaonaIcon name="Lock" size={13.5} className="text-[var(--k-accent)]" />
                        <span>
                          {locale === "fr"
                            ? "Vie Privée du Presse-papiers & Images Pleine Résolution"
                            : "Clipboard Privacy Guard & Lossless Full-Resolution Images"}
                        </span>
                      </div>

                      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                        <label className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                          <div>
                            <div className="text-xs font-medium text-[var(--k-fg)]">
                              {locale === "fr"
                                ? "Exclure mots de passe & clés secrètes"
                                : "Ignore password managers & secret tokens"}
                            </div>
                            <div className="text-[10.5px] text-[var(--k-dim)]">
                              1Password, Bitwarden, KeePassXC, ConcealedType, clés PEM & API
                            </div>
                          </div>
                          <KaonaToggle
                            checked={config.settings.clipboardPrivacyGuard !== false}
                            onChange={(on) =>
                              persistNextConfig({
                                ...config,
                                settings: {
                                  ...config.settings,
                                  clipboardPrivacyGuard: on,
                                },
                              })
                            }
                          />
                        </label>

                        <label className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-between gap-3 cursor-pointer">
                          <div>
                            <div className="text-xs font-medium text-[var(--k-fg)]">
                              {locale === "fr"
                                ? "Mettre en pause l’historique Presse-papiers"
                                : "Pause Clipboard History capture"}
                            </div>
                            <div className="text-[10.5px] text-[var(--k-dim)]">
                              {locale === "fr"
                                ? "Historique chiffré sur le disque ; les éléments non épinglés sont effacés après 24 h"
                                : "History is encrypted on disk; unpinned items are erased after 24 h"}
                            </div>
                          </div>
                          <KaonaToggle
                            checked={!!config.settings.clipboardPaused}
                            onChange={(on) =>
                              persistNextConfig({
                                ...config,
                                settings: {
                                  ...config.settings,
                                  clipboardPaused: on,
                                },
                              })
                            }
                          />
                        </label>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                clipboardPausedUntil: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
                              },
                            });
                            showToast(
                              locale === "fr"
                                ? "Historique du presse-papiers en pause pour 5 minutes"
                                : "Clipboard history paused for 5 minutes"
                            );
                          }}
                          className="px-3 py-2 rounded-xl bg-[var(--k-surface)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] flex items-center gap-1.5 cursor-pointer"
                        >
                          <KaonaIcon name="Pause" size={12.5} />
                          <span>{locale === "fr" ? "Pause 5 minutes" : "Pause for 5 minutes"}</span>
                        </button>
                        <input
                          type="text"
                          defaultValue={(config.settings.clipboardExcludedExes || []).join(", ")}
                          placeholder={
                            locale === "fr"
                              ? "Applications exclues de l’historique (ex. keepass.exe, terminal)"
                              : "Apps excluded from history (e.g. keepass.exe, terminal)"
                          }
                          onBlur={(e) =>
                            persistNextConfig({
                              ...config,
                              settings: {
                                ...config.settings,
                                clipboardExcludedExes: e.target.value
                                  .split(",")
                                  .map((x) => x.trim())
                                  .filter(Boolean)
                                  .slice(0, 64),
                              },
                            })
                          }
                          className="flex-1 min-w-[220px] px-3 py-2 rounded-xl bg-[var(--k-surface)] border border-[var(--k-line)] text-xs text-[var(--k-fg)]"
                        />
                      </div>
                    </div>

                    {/* Excluded Apps & Games Blacklist (Win / macOS / Linux) */}
                    <div className="pt-3 border-t border-[var(--k-line)] space-y-2.5">
                      <div>
                        <div className="text-xs font-semibold text-[var(--k-fg)]">
                          {locale === "fr"
                            ? "Applications exclues (Pause automatique)"
                            : "Excluded Apps & Games (Auto-Pause)"}
                        </div>
                        <div className="text-[11px] text-[var(--k-dim)] mt-0.5">
                          {locale === "fr"
                            ? "Kaona Wheel laisse passer le bouton d’origine dans ces applications (Windows, macOS & Ubuntu)."
                            : "Kaona Wheel passes the native button through inside these apps (Windows, macOS & Ubuntu)."}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {(config.settings.excludedExes || []).map((exe) => (
                          <span
                            key={exe}
                            className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-accent)]/45 text-xs font-mono text-[var(--k-fg)]"
                          >
                            <span>{exe}</span>
                            <button
                              type="button"
                              onClick={() => {
                                const nextExes = (config.settings.excludedExes || []).filter(
                                  (x) => x !== exe
                                );
                                persistNextConfig({
                                  ...config,
                                  settings: { ...config.settings, excludedExes: nextExes },
                                });
                              }}
                              className="text-[var(--k-dim)] hover:text-rose-400 cursor-pointer"
                            >
                              <KaonaIcon name="X" size={11} />
                            </button>
                          </span>
                        ))}
                        {(config.settings.excludedExes || []).length === 0 && (
                          <span className="text-[11px] text-[var(--k-dim)] italic">
                            {locale === "fr" ? "Aucune application exclue" : "No excluded apps"}
                          </span>
                        )}
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          type="text"
                          value={excludedInput}
                          onChange={(e) => setExcludedInput(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") {
                              e.preventDefault();
                              const cleaned = excludedInput.trim();
                              if (!cleaned) return;
                              const nextExes = Array.from(
                                new Set([...(config.settings.excludedExes || []), cleaned])
                              );
                              setExcludedInput("");
                              persistNextConfig({
                                ...config,
                                settings: { ...config.settings, excludedExes: nextExes },
                              });
                            }
                          }}
                          placeholder="cs2.exe, valorant, Blender, Cyberpunk2077..."
                          className="flex-1 h-8 px-2.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] text-xs font-mono text-[var(--k-fg)]"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            const cleaned = excludedInput.trim();
                            if (!cleaned) return;
                            const nextExes = Array.from(
                              new Set([...(config.settings.excludedExes || []), cleaned])
                            );
                            setExcludedInput("");
                            persistNextConfig({
                              ...config,
                              settings: { ...config.settings, excludedExes: nextExes },
                            });
                          }}
                          className="k-btn-accent px-3 h-8 rounded-lg text-xs font-medium cursor-pointer"
                        >
                          +
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {["cs2", "valorant", "league of legends", "eldenring", "unrealeditor"].map(
                          (presetExe) => {
                            const already = (config.settings.excludedExes || []).some(
                              (x) => x.toLowerCase().replace(/\.exe$/, "") === presetExe
                            );
                            return (
                              <button
                                key={presetExe}
                                type="button"
                                onClick={() => {
                                  const cur = config.settings.excludedExes || [];
                                  const nextExes = already
                                    ? cur.filter(
                                        (x) => x.toLowerCase().replace(/\.exe$/, "") !== presetExe
                                      )
                                    : [...cur, presetExe];
                                  persistNextConfig({
                                    ...config,
                                    settings: { ...config.settings, excludedExes: nextExes },
                                  });
                                }}
                                className={`px-2 py-0.5 rounded-md border text-[10.5px] font-mono inline-flex items-center gap-1 cursor-pointer transition ${
                                  already
                                    ? "bg-[var(--k-panel-2)] border-[var(--k-accent)] text-[var(--k-accent)]"
                                    : "bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-dim)]"
                                }`}
                              >
                                {already ? <KaonaIcon name="Check" size={10} /> : <span>+</span>}
                                <span>{presetExe}</span>
                              </button>
                            );
                          }
                        )}
                      </div>
                    </div>
                  </div>

                  {/* Windows Administrator Privilege (UIPI) Card */}
                  {wheelBridge.platform === "win32" && (
                    <div className="k-card p-5 flex flex-wrap items-center justify-between gap-4">
                      <div className="space-y-1 max-w-xl">
                        <div className="flex items-center gap-2">
                          <KaonaIcon name="Shield" size={15} className="text-[var(--k-accent)]" />
                          <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                            {locale === "fr"
                              ? "Privilèges Administrateur Windows (UIPI)"
                              : "Windows Administrator Privileges (UIPI)"}
                          </h3>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-mono border ${
                              appInfo?.isAdmin
                                ? "bg-emerald-500/15 border-emerald-400/40 text-emerald-300"
                                : "bg-[var(--k-panel-2)] border-[var(--k-line)] text-[var(--k-muted)]"
                            }`}
                          >
                            {appInfo?.isAdmin
                              ? locale === "fr"
                                ? "Élevé (Admin)"
                                : "Elevated (Admin)"
                              : locale === "fr"
                              ? "Standard"
                              : "Standard"}
                          </span>
                        </div>
                        <p className="text-xs text-[var(--k-dim)] leading-relaxed">
                          {locale === "fr"
                            ? "Windows bloque par sécurité (UIPI) l’interception souris/clavier au-dessus des fenêtres lancées en Administrateur tant que Kaona Wheel n’est pas lui-même lancé en Administrateur. Expérimental : en mode Administrateur, les tranches qui lancent un programme ou une commande sont désactivées, car tout ce qu’elles lanceraient tournerait aussi en Administrateur."
                            : "Windows UIPI blocks keyboard/mouse hooks over Administrator windows unless Kaona Wheel is also running as Administrator. Experimental: in Administrator mode, slices that launch a program or a command are disabled, since anything they start would also run as Administrator."}
                        </p>
                        {appInfo?.adminModeAvailable === false && (
                          <p className="text-xs text-[var(--k-muted)] leading-relaxed">
                            {locale === "fr"
                              ? "Indisponible avec cette installation : Kaona Wheel est installé hors de Program Files (par exemple dans AppData), dans un dossier que tout programme de votre session peut modifier. Le mode Administrateur demande une installation dans Program Files ou depuis le Microsoft Store."
                              : "Unavailable with this installation: Kaona Wheel is installed outside Program Files (for example in AppData), in a folder any program in your session can modify. Administrator mode needs an installation under Program Files or from the Microsoft Store."}
                          </p>
                        )}
                      </div>

                      {!appInfo?.isAdmin && appInfo?.adminModeAvailable !== false && (
                        <button
                          type="button"
                          onClick={async () => {
                            const res = await wheelBridge.relaunchAsAdmin();
                            if (!res.ok && res.error) {
                              showToast(res.error);
                            }
                          }}
                          className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer shrink-0"
                        >
                          <KaonaIcon name="Shield" size={13} />
                          <span>
                            {locale === "fr"
                              ? "Relancer en Administrateur (expérimental)"
                              : "Relaunch as Administrator (experimental)"}
                          </span>
                        </button>
                      )}
                    </div>
                  )}

                  {/* Config Backup & Factory Reset */}
                  <div className="k-card p-5 space-y-3.5">
                    <h3 className="text-sm font-semibold text-[var(--k-fg)] flex items-center gap-2">
                      <KaonaIcon name="FolderOpen" size={15} className="text-[var(--k-accent)]" />
                      <span>{t(locale, "settings.backupTitle")}</span>
                    </h3>

                    <div className="flex flex-wrap items-center gap-2.5">
                      <button
                        type="button"
                        onClick={(e) => {
                          // Kaona Kit 1.2.0 confirm (s2·h3): working, then done / failed / back if cancelled.
                          confirmWork(
                            e.currentTarget,
                            () => wheelBridge.exportConfigFile(),
                            { label: t(locale, "kit.exporting"), doneLabel: t(locale, "kit.exported") },
                            bridgeOutcome
                          );
                        }}
                        className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-medium flex items-center gap-1.5 cursor-pointer"
                      >
                        <KaonaIcon name="Download" size={14} />
                        <span>{t(locale, "settings.exportJson")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          confirmWork(
                            e.currentTarget,
                            async () => {
                              const res = await wheelBridge.importConfigFile();
                              if (res.ok && res.config) setConfig(res.config);
                              return { ok: Boolean(res.ok && res.config), error: res.ok && !res.config ? "no config" : undefined };
                            },
                            { label: t(locale, "kit.importing"), doneLabel: t(locale, "kit.imported") },
                            bridgeOutcome
                          );
                        }}
                        className="px-3.5 py-2 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer"
                      >
                        <KaonaIcon name="FolderOpen" size={13} />
                        <span>{t(locale, "settings.importJson")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => wheelBridge.openSystemFolder("userData")}
                        className="px-3.5 py-2 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] hover:text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer"
                      >
                        <KaonaIcon name="FolderOpen" size={13} />
                        <span>{t(locale, "settings.openUserData")}</span>
                      </button>

                      <button
                        type="button"
                        onClick={async () => {
                          const fresh = await wheelBridge.resetDefaultConfig();
                          setConfig(fresh);
                          setSelectedProfileId("global");
                          setSubWheelPath([]);
                          showToast("v2.5.1 Reset OK");
                        }}
                        className="px-3 py-2 rounded-xl text-xs text-[var(--k-dim)] hover:text-rose-400 cursor-pointer ml-auto"
                      >
                        {t(locale, "settings.resetDefault")}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* ─── 4. MISES À JOUR (CONCISE STATUS CARD — NO BLOATED CHANGELOG) ─── */}
              {settingsCategory === "updates" && (
                <div className="k-card-elevated p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-4">
                    <div className="flex items-center gap-3.5">
                      <img
                        src="./kaona-wheel-icon.png"
                        alt="Kaona Wheel"
                        className="w-11 h-11 object-contain shrink-0 select-none"
                      />
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <h2 className="text-base font-semibold text-[var(--k-fg)]">
                            Kaona Wheel v{appInfo?.version || config.version || "2.5.2"}
                          </h2>
                          {isStoreBuild ? (
                            // Microsoft Store (MSIX) build: the Store installs updates.
                            <span className="px-2.5 py-0.5 rounded-full text-[10.5px] font-mono flex items-center gap-1.5 border bg-[var(--k-panel)] border-[var(--k-line-strong)] text-[var(--k-muted)]">
                              <KaonaIcon name="Check" size={11} />
                              <span>{t(locale, "settings.storeManaged")}</span>
                            </span>
                          ) : (
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-[10.5px] font-mono flex items-center gap-1.5 border ${
                              appInfo?.upToDate === false
                                ? "bg-amber-500/15 border-amber-400/40 text-amber-300"
                                : "bg-emerald-500/15 border-emerald-400/40 text-emerald-300"
                            }`}
                          >
                            <KaonaIcon
                              name={appInfo?.upToDate === false ? "RotateCcw" : "Check"}
                              size={11}
                            />
                            <span>
                              {appInfo?.upToDate === false
                                ? `${t(locale, "settings.updateAvailable")} · v${appInfo.latestVersion}`
                                : `${t(locale, "settings.upToDate")} · v${appInfo?.version || config.version}`}
                            </span>
                          </span>
                          )}
                        </div>
                        <p className="text-xs text-[var(--k-dim)] mt-1">
                          {appInfo?.buildDate || "2026-11-13"} ·{" "}
                          <code className="text-[var(--k-muted)]">
                            {appInfo?.platform || wheelBridge.platform} ({appInfo?.arch || "x64"})
                          </code>
                          {appInfo?.sha256 && appInfo.upToDate === false && (
                            <span className="ml-2 text-[10.5px] font-mono text-emerald-400">
                              SHA-256
                            </span>
                          )}
                        </p>
                        {appInfo?.upToDate === false && releaseNoteBullets(appInfo.releaseNotes).length > 0 && (
                          <ul className="mt-1.5 max-w-xl space-y-0.5 text-[11px] text-[var(--k-muted)] list-disc ps-4">
                            {releaseNoteBullets(appInfo.releaseNotes).map((b, i) => (
                              <li key={i}>{b}</li>
                            ))}
                          </ul>
                        )}
                      </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {!isStoreBuild && appInfo?.upToDate === false && appInfo.downloadUrl && (
                        <button
                          type="button"
                          disabled={downloadingUpdate}
                          onClick={async () => {
                            setDownloadingUpdate(true);
                            setUpdateProgress({ phase: "downloading", percent: 0 });
                            try {
                              const res = await wheelBridge.downloadAndInstallUpdate();
                              if (res.ok) {
                                showToast(
                                  locale === "fr"
                                    ? "Mise à jour vérifiée et lancée"
                                    : "Update verified & launched"
                                );
                              } else if (res.error) {
                                showToast(res.error);
                              }
                            } finally {
                              setDownloadingUpdate(false);
                            }
                          }}
                          className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                        >
                          <KaonaIcon name="Download" size={13} />
                          <span>
                            {downloadingUpdate
                              ? `${updateProgress?.percent ?? 0}%`
                              : `${locale === "fr" ? "Installer" : "Install"} v${appInfo.latestVersion}`}
                          </span>
                        </button>
                      )}

                      {!isStoreBuild && (
                      <button
                        type="button"
                        disabled={checkingUpdates}
                        onClick={async () => {
                          setCheckingUpdates(true);
                          try {
                            const info = await wheelBridge.checkForUpdates();
                            setAppInfo(info);
                            showToast(
                              info.upToDate === false
                                ? `${t(locale, "settings.updateAvailable")} · v${info.latestVersion}`
                                : `${t(locale, "settings.upToDate")} · v${info.version}`
                            );
                          } finally {
                            setCheckingUpdates(false);
                          }
                        }}
                        className="k-btn-accent px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                      >
                        <KaonaIcon name="RefreshCw" size={13} />
                        <span>{t(locale, "settings.checkUpdates")}</span>
                      </button>
                      )}

                      <button
                        type="button"
                        onClick={() => wheelBridge.restartApp()}
                        className="px-3.5 py-2 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line-strong)] text-xs font-medium text-[var(--k-fg)] flex items-center gap-1.5 cursor-pointer"
                      >
                        <KaonaIcon name="Zap" size={13} className="text-[var(--k-accent)]" />
                        <span>{t(locale, "settings.restartApp")}</span>
                      </button>
                    </div>
                  </div>

                  {updateProgress &&
                    (downloadingUpdate || updateProgress.phase === "error") && (
                      <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] space-y-1.5">
                        <div className="flex items-center justify-between text-[11px]">
                          <span className="font-medium text-[var(--k-fg)]">
                            {updateProgress.phase === "downloading"
                              ? locale === "fr"
                                ? "Téléchargement de la mise à jour…"
                                : "Downloading update…"
                              : updateProgress.phase === "verifying"
                              ? locale === "fr"
                                ? "Vérification SHA-256…"
                                : "Verifying SHA-256…"
                              : updateProgress.phase === "launching"
                              ? locale === "fr"
                                ? "Lancement de l’installeur…"
                                : "Launching installer…"
                              : updateProgress.error || "Update"}
                          </span>
                          <span className="font-mono text-[var(--k-accent)]">
                            {updateProgress.totalBytes && updateProgress.totalBytes > 0
                              ? `${((updateProgress.transferredBytes || 0) / 1048576).toFixed(1)} / ${(
                                  updateProgress.totalBytes / 1048576
                                ).toFixed(1)} MB (${updateProgress.percent}%)`
                              : `${updateProgress.percent}%`}
                          </span>
                        </div>
                        <div className="h-1.5 w-full rounded-full bg-[var(--k-surface)] overflow-hidden">
                          <div
                            className={`h-full transition-all duration-150 ${
                              updateProgress.phase === "error"
                                ? "bg-rose-400"
                                : "bg-[var(--k-accent)]"
                            }`}
                            style={{ width: `${Math.max(2, Math.min(100, updateProgress.percent))}%` }}
                          />
                        </div>
                      </div>
                    )}

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-[var(--k-line)]">
                    <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
                      <div className="text-[10px] font-mono uppercase text-[var(--k-dim)]">
                        {t(locale, "settings.currentVersion")}
                      </div>
                      <div className="text-xs font-semibold text-[var(--k-fg)] mt-0.5">
                        v{appInfo?.version || config.version || "2.5.1"}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
                      <div className="text-[10px] font-mono uppercase text-[var(--k-dim)]">
                        {t(locale, "settings.daemonStatus")}
                      </div>
                      <div className="text-xs font-semibold text-[var(--k-fg)] mt-0.5">
                        {appInfo?.daemonPid
                          ? `${t(locale, "settings.daemonReady")} (PID ${appInfo.daemonPid})`
                          : t(locale, "settings.daemonReady")}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)]">
                      <div className="text-[10px] font-mono uppercase text-[var(--k-dim)]">
                        {t(locale, "tab.profiles")}
                      </div>
                      <div className="text-xs font-semibold text-[var(--k-fg)] mt-0.5">
                        {config.profiles.length} active
                      </div>
                    </div>
                  </div>
                </div>
              )}

              {/* ─── 5. SIGNALER UN BUG (DISCORD KAONAYA #ALERT) ─── */}
              {settingsCategory === "bug_report" && (
                <div className="k-card-elevated p-5 space-y-4">
                  <div className="flex items-start gap-3">
                    <div className="w-9 h-9 rounded-xl bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-accent)] shrink-0">
                      <KaonaIcon name="Bug" size={18} />
                    </div>
                    <div>
                      <h2 className="text-sm font-semibold text-[var(--k-fg)]">
                        {t(locale, "bug.title")}
                      </h2>
                      <p className="text-xs text-[var(--k-dim)] mt-0.5">
                        {t(locale, "bug.subtitle")}
                      </p>
                    </div>
                  </div>
                  {renderBugReportForm(false)}
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      {/* ─── DISCORD KAONAYA #ALERT QUICK BUG REPORT MODAL (FROM TOPBAR BUG ICON) ─── */}
      {bugModalOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
          onMouseDown={() => setBugModalOpen(false)}
        >
          <div
            className="w-full max-w-lg k-card-elevated p-5 space-y-4 shadow-2xl animate-wheel-bloom"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-accent)]">
                  <KaonaIcon name="Bug" size={16} />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                    {t(locale, "bug.title")}
                  </h3>
                  <p className="text-[11px] text-[var(--k-dim)]">{t(locale, "bug.subtitle")}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setBugModalOpen(false)}
                className="p-1.5 rounded-lg text-[var(--k-dim)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel-2)] cursor-pointer"
              >
                <KaonaIcon name="X" size={15} />
              </button>
            </div>

            {renderBugReportForm(true)}
          </div>
        </div>
      )}

      {/* ─── FIRST-LAUNCH ONBOARDING & OS PERMISSIONS WIZARD ─── */}
      {onboardingOpen && (
        <OnboardingModal
          config={config}
          locale={locale}
          onSaveConfig={(next) => persistNextConfig(next)}
          onClose={() => setOnboardingOpen(false)}
          showPersonal={showPersonal}
        />
      )}

      {/* ─── VISUAL OPEN-WINDOW PICKER MODAL (CREATE PROFILE OR APPEND EXE) ─── */}
      {windowPickerMode && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4"
          onMouseDown={() => setWindowPickerMode(null)}
        >
          <div
            className="w-full max-w-lg k-card-elevated p-5 space-y-3.5 shadow-2xl animate-wheel-bloom"
            onMouseDown={(e) => e.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-[var(--k-panel-2)] border border-[var(--k-line)] flex items-center justify-center text-[var(--k-accent)]">
                  <KaonaIcon name="AppWindow" size={16} />
                </div>
                <div>
                  <h3 className="text-sm font-semibold text-[var(--k-fg)]">
                    {windowPickerMode.mode === "create"
                      ? locale === "fr"
                        ? "Créer un profil depuis une fenêtre ouverte"
                        : "Create Profile from Open Window"
                      : locale === "fr"
                      ? "Ajouter une application ouverte à ce profil"
                      : "Add Open Window to Profile"}
                  </h3>
                  <p className="text-[11px] text-[var(--k-dim)]">
                    {locale === "fr"
                      ? "Cliquez sur une application active pour associer automatiquement son exécutable."
                      : "Click any running window to bind its executable automatically."}
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => openVisualWindowPicker(windowPickerMode)}
                  className="p-1.5 rounded-lg text-[var(--k-dim)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel-2)] cursor-pointer"
                  title={locale === "fr" ? "Actualiser la liste" : "Refresh"}
                >
                  <KaonaIcon name="RefreshCw" size={14} />
                </button>
                <button
                  type="button"
                  onClick={() => setWindowPickerMode(null)}
                  className="p-1.5 rounded-lg text-[var(--k-dim)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel-2)] cursor-pointer"
                >
                  <KaonaIcon name="X" size={15} />
                </button>
              </div>
            </div>

            <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
              {loadingOpenWindows ? (
                <div className="py-8 text-center text-xs text-[var(--k-dim)]">
                  {locale === "fr" ? "Analyse des fenêtres ouvertes…" : "Scanning open windows…"}
                </div>
              ) : openWindows.length === 0 ? (
                <div className="py-8 text-center text-xs text-[var(--k-dim)]">
                  {locale === "fr"
                    ? "Aucune autre fenêtre détectée actuellement."
                    : "No open windows detected."}
                </div>
              ) : (
                openWindows.map((win) => (
                  <button
                    key={`${win.hwnd}_${win.exeName}_${win.title}`}
                    type="button"
                    onClick={() => handleSelectOpenWindow(win)}
                    className="w-full p-2.5 rounded-xl bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] hover:border-[var(--k-accent)] flex items-center justify-between gap-3 text-left cursor-pointer transition"
                  >
                    <div className="flex items-center gap-2.5 min-w-0 flex-1">
                      {win.iconDataUrl ? (
                        <img
                          src={win.iconDataUrl}
                          alt={win.exeName}
                          className="w-7 h-7 rounded-md object-contain shrink-0"
                        />
                      ) : (
                        <div className="w-7 h-7 rounded-md bg-[var(--k-panel-2)] flex items-center justify-center text-[var(--k-accent)] shrink-0">
                          <KaonaIcon name="AppWindow" size={14} />
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold text-[var(--k-fg)] truncate">
                          {win.title || win.exeName}
                        </div>
                        <div className="text-[10.5px] font-mono text-[var(--k-accent)] truncate">
                          {win.exeName}
                        </div>
                      </div>
                    </div>
                    <KaonaIcon name="Plus" size={14} className="text-[var(--k-muted)] shrink-0" />
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Top-Right Frameless Window Controls (Windows, macOS & Linux): the only set of
          window buttons; the Studio window has no native title bar on any platform. */}
      <div className="k-winbar">
        <div className="k-winbtns">
          {appInfo?.upToDate === false && !isStoreBuild && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("settings");
                setSettingsCategory("updates");
              }}
              className="k-winbtn k-winbtn--update"
              title={`${ts(locale, "update.badge")}${appInfo.latestVersion ? ` · v${appInfo.latestVersion}` : ""}`}
              aria-label={ts(locale, "update.badge")}
            >
              <svg viewBox="0 0 16 16" width="14" height="14" fill="none" aria-hidden="true">
                <circle cx="8" cy="8" r="6.4" stroke="currentColor" strokeWidth="1.2" />
                <path
                  d="M8 4.9v5.2M5.7 7.9 8 10.2l2.3-2.3"
                  stroke="currentColor"
                  strokeWidth="1.2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
          )}
          <button
            type="button"
            onClick={() => wheelBridge.minimizeWindow()}
            className="k-winbtn"
            title={t(locale, "topbar.minimize")}
            aria-label={t(locale, "topbar.minimize")}
          >
            <svg viewBox="0 0 10 10" width="10" height="10">
              <path d="M1 5h8" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => wheelBridge.toggleMaximizeWindow().then(setIsMaximized)}
            className="k-winbtn"
            title={t(locale, "topbar.maximize")}
            aria-label={t(locale, "topbar.maximize")}
          >
            <svg viewBox="0 0 10 10" width="10" height="10">
              <rect
                x="1.5"
                y="1.5"
                width="7"
                height="7"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.1"
              />
            </svg>
          </button>
          <button
            type="button"
            onClick={() => wheelBridge.closeWindow()}
            className="k-winbtn k-winbtn--close"
            title={t(locale, "topbar.close")}
            aria-label={t(locale, "topbar.close")}
          >
            <svg viewBox="0 0 10 10" width="10" height="10">
              <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.1" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
};
