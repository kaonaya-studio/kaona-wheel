import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { safeIconSrc } from "../core/safeImage";
import type {
  AudioState,
  BuiltinToolId,
  ClipboardItem,
  KaonaWheelConfig,
  MediaState,
  OverlayOpenPayload,
  PomodoroState,
  QuickSnippetItem,
  SelectionContextHint,
  WheelAction,
  WheelProfile,
  WheelRingMode,
  WheelSkinId,
  WheelSlice,
} from "../types/wheel";
import { wheelBridge } from "../bridge/wheelBridge";
import { IS_WEB_EMBED, isWebDemoEmptySlice } from "../web/webDemo";
import { ACTION_CATALOG } from "../core/actionCatalog";
import { haptics } from "../core/haptics";
import { flashSectorNow, playKaonaSound } from "../core/kaonaKit";
import { ICON_NAMES, KaonaIcon } from "../core/icons";
import { applyDocumentLocale, resolveLocale, t, trText } from "../core/i18n";
import { tp } from "../core/i18nPanels";
import {
  angleToSliceIndex,
  describeAnnularSector,
  describeArcStroke,
  getRadii,
  pointToClockAngleDeg,
  polarToCartesian,
  resolveRadialHit,
  sliceCenterAngleDeg,
  type RadialHitResult,
} from "../core/wheelGeometry";
import { renderStyledWheelRing } from "../core/wheelSkins";
import { MiniToolsModal, safeEvaluateMath } from "./MiniToolsModal";

interface SubWheelLevel {
  sliceId: string;
  ring: 1 | 2;
  sliceIndex: number;
  label: string;
  icon: string;
  slices: WheelSlice[];
}

interface QuickEditTarget {
  ring: 1 | 2;
  sliceIndex: number;
  subWheelSliceId?: string;
}

const QUICK_EDIT_ICONS = [
  "Sparkles",
  "Zap",
  "FolderOpen",
  "Mic",
  "Camera",
  "Scissors",
  "ClipboardList",
  "Terminal",
  "Globe",
  "Volume2",
  "Play",
  "Columns2",
  "Code2",
  "Bot",
  "Search",
  "Settings",
  "Send",
  "Layers",
];

function resolveEffectiveRings(
  sess: ActiveSession,
  ringMode: WheelRingMode,
  fRing: 1 | 2 | null,
  special?: {
    dropMode?: boolean;
    dropSlices?: WheelSlice[];
    magicRingActive?: boolean;
    magicSlices?: WheelSlice[];
    subWheelTop?: SubWheelLevel | null;
  }
): {
  ring1: WheelSlice[];
  ring2: WheelSlice[];
  forcedRingForHit: 1 | 2 | null;
  isPagedPage2: boolean;
  specialMode: "drop" | "magic" | "sub_wheel" | null;
} {
  if (special?.dropMode && special.dropSlices && special.dropSlices.length > 0) {
    return {
      ring1: special.dropSlices,
      ring2: [],
      forcedRingForHit: null,
      isPagedPage2: false,
      specialMode: "drop",
    };
  }
  if (special?.magicRingActive && special.magicSlices && special.magicSlices.length > 0) {
    return {
      ring1: special.magicSlices,
      ring2: [],
      forcedRingForHit: null,
      isPagedPage2: false,
      specialMode: "magic",
    };
  }
  if (special?.subWheelTop) {
    return {
      ring1: special.subWheelTop.slices,
      ring2: [],
      forcedRingForHit: null,
      isPagedPage2: false,
      specialMode: "sub_wheel",
    };
  }
  if (ringMode === "single") {
    return {
      ring1: sess.ring1,
      ring2: [],
      forcedRingForHit: null,
      isPagedPage2: false,
      specialMode: null,
    };
  }
  if (ringMode === "paged_single") {
    const page2Active = fRing === 2 && sess.ring2.length > 0;
    return {
      ring1: page2Active ? sess.ring2 : sess.ring1,
      ring2: [],
      forcedRingForHit: null,
      isPagedPage2: page2Active,
      specialMode: null,
    };
  }
  return {
    ring1: sess.ring1,
    ring2: sess.ring2,
    forcedRingForHit: fRing,
    isPagedPage2: false,
    specialMode: null,
  };
}

interface ActiveSession {
  rawCursorX: number;
  rawCursorY: number;
  centerX: number;
  centerY: number;
  openedAtPerf: number;
  openedAtNativeTs: number;
  profile: OverlayOpenPayload["profile"];
  ring1: WheelSlice[];
  ring2: WheelSlice[];
  selectionHint?: OverlayOpenPayload["selectionHint"];
}

interface OmniCandidate {
  id: string;
  label: string;
  subtitle: string;
  icon: string;
  customIconUrl?: string;
  run: () => Promise<void> | void;
}

export const RadialOverlayWindow: React.FC = () => {
  const [config, setConfig] = useState<KaonaWheelConfig | null>(null);
  const [systemLocale, setSystemLocale] = useState<string>("en");
  const [session, setSession] = useState<ActiveSession | null>(null);
  const [isLocked, setIsLocked] = useState(false);
  const [relOffset, setRelOffset] = useState<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const [forcedRing, setForcedRing] = useState<1 | 2 | null>(null);
  const [lockedPushPast, setLockedPushPast] = useState<{ ring: 1 | 2; sliceIndex: number } | null>(
    null
  );
  const [bloomedRing1Slice, setBloomedRing1Slice] = useState<number | null>(null);
  const [activeBuiltinTool, setActiveBuiltinTool] = useState<BuiltinToolId | null>(null);
  const [initialRoadmapTarget, setInitialRoadmapTarget] = useState<string | undefined>(
    undefined
  );
  const [initialAutoDictate, setInitialAutoDictate] = useState<boolean>(false);
  const [initialRoadmapText, setInitialRoadmapText] = useState<string | undefined>(undefined);
  const [initialQrText, setInitialQrText] = useState<string | undefined>(undefined);
  const [initialQrSubtitle, setInitialQrSubtitle] = useState<string | undefined>(undefined);

  // Drop2Wheel & Contextual Magic Ring state
  const [dropMode, setDropMode] = useState<boolean>(false);
  const [draggedFiles, setDraggedFiles] = useState<string[]>([]);
  const [dropSlices, setDropSlices] = useState<WheelSlice[]>([]);
  const [magicSelectionHint, setMagicSelectionHint] = useState<SelectionContextHint | null>(null);
  const [magicRingActive, setMagicRingActive] = useState<boolean>(false);

  // True Multi-Level Sub-Wheel Folder Stack + Live Wheel Quick-Edit & Drag-Swap state
  const [subWheelStack, setSubWheelStack] = useState<SubWheelLevel[]>([]);
  const [wheelEditMode, setWheelEditMode] = useState<boolean>(false);
  const [quickEditTarget, setQuickEditTarget] = useState<QuickEditTarget | null>(null);
  const [qeSearch, setQeSearch] = useState<string>("");
  const [qeRecordingKeys, setQeRecordingKeys] = useState<boolean>(false);
  const [dragSource, setDragSource] = useState<{ ring: 1 | 2; idx: number } | null>(null);
  const [dragTargetIdx, setDragTargetIdx] = useState<number | null>(null);

  // Omni-Wheel Command Bar state
  const [omniOpen, setOmniOpen] = useState<boolean>(false);
  const [omniQuery, setOmniQuery] = useState<string>("");
  const [omniSelectedIdx, setOmniSelectedIdx] = useState<number>(0);
  const omniInputRef = useRef<HTMLInputElement | null>(null);

  const [audio, setAudio] = useState<AudioState>({ volume: 50, muted: false });
  const [appVolumePct, setAppVolumePct] = useState<number>(80);
  const [brightness, setBrightness] = useState<number>(80);
  const [media, setMedia] = useState<MediaState>({
    hasSession: false,
    title: "",
    artist: "",
    isPlaying: false,
    sourceApp: "",
  });
  const [pomodoro, setPomodoro] = useState<PomodoroState>({
    running: false,
    remainingSec: 25 * 60,
    totalSec: 25 * 60,
    label: "Pomodoro",
  });
  const [clipboard, setClipboard] = useState<ClipboardItem[]>([]);
  const [scratchpad, setScratchpad] = useState<string>("");
  const [isVisible, setIsVisible] = useState<boolean>(false);
  const [flickBadge, setFlickBadge] = useState<{
    label: string;
    icon?: string;
    x: number;
    y: number;
  } | null>(null);
  // s7·d4: Brief translucent glass keycap HUD for keyboard shortcuts
  const [shortcutHud, setShortcutHud] = useState<{ keys: string; seq: number } | null>(null);
  const shortcutHudTimerRef = useRef<number | null>(null);

  const showShortcutHud = useCallback((keysLabel: string) => {
    if (!keysLabel) return;
    if (shortcutHudTimerRef.current !== null) {
      window.clearTimeout(shortcutHudTimerRef.current);
    }
    setShortcutHud((prev) => ({ keys: keysLabel, seq: (prev?.seq ?? 0) + 1 }));
    shortcutHudTimerRef.current = window.setTimeout(() => {
      shortcutHudTimerRef.current = null;
      setShortcutHud(null);
    }, 840);
  }, []);

  // Refs for instant 0-lag access inside native event callbacks
  const sessionRef = useRef<ActiveSession | null>(null);
  const lockedRef = useRef(false);
  const omniOpenRef = useRef(false);
  const wheelEditModeRef = useRef(false);
  const subWheelStackRef = useRef<SubWheelLevel[]>([]);
  const subWheelDwellTimerRef = useRef<number | null>(null);
  const pendingSubWheelSliceRef = useRef<string | null>(null);
  const rawVirtualDeltaRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const virtualOriginOffsetRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const revealTimerRef = useRef<number | null>(null);
  const ring1DwellTimerRef = useRef<number | null>(null);
  const pendingDwellSliceRef = useRef<number | null>(null);
  const bloomedRing1Ref = useRef<number | null>(null);
  const relOffsetRef = useRef<{ dx: number; dy: number }>({ dx: 0, dy: 0 });
  const configRef = useRef<KaonaWheelConfig | null>(null);
  const hitRef = useRef<RadialHitResult | null>(null);
  const forcedRingRef = useRef<1 | 2 | null>(null);
  const lockedPushRef = useRef<{ ring: 1 | 2; sliceIndex: number } | null>(null);
  const clickedInSessionRef = useRef<boolean>(false);
  const dropModeRef = useRef<boolean>(false);
  const draggedFilesRef = useRef<string[]>([]);
  const dropSlicesRef = useRef<WheelSlice[]>([]);
  const magicSelectionHintRef = useRef<SelectionContextHint | null>(null);
  const magicRingActiveRef = useRef<boolean>(false);
  const lastSoundKeyRef = useRef<string>("");
  const lastScrubStepRef = useRef<number>(50);
  const lastSentBrightnessRef = useRef<number>(-1);
  const lastSentVolumeRef = useRef<number>(-1);
  const lastSentAppVolRef = useRef<number>(-1);
  const audioRef = useRef<AudioState>(audio);
  const appVolRef = useRef<number>(appVolumePct);
  const brightnessRef = useRef<number>(brightness);

  audioRef.current = audio;
  appVolRef.current = appVolumePct;
  brightnessRef.current = brightness;

  const locale = useMemo(
    () => resolveLocale(config?.settings.language, systemLocale),
    [config?.settings.language, systemLocale]
  );

  useEffect(() => {
    applyDocumentLocale(locale);
  }, [locale]);

  const clearDwellTimer = useCallback(() => {
    if (ring1DwellTimerRef.current !== null) {
      window.clearTimeout(ring1DwellTimerRef.current);
      ring1DwellTimerRef.current = null;
    }
    pendingDwellSliceRef.current = null;
    if (subWheelDwellTimerRef.current !== null) {
      window.clearTimeout(subWheelDwellTimerRef.current);
      subWheelDwellTimerRef.current = null;
    }
    pendingSubWheelSliceRef.current = null;
  }, []);

  const closeAll = useCallback(() => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    clearDwellTimer();
    sessionRef.current = null;
    lockedRef.current = false;
    omniOpenRef.current = false;
    wheelEditModeRef.current = false;
    subWheelStackRef.current = [];
    rawVirtualDeltaRef.current = { dx: 0, dy: 0 };
    virtualOriginOffsetRef.current = { dx: 0, dy: 0 };
    forcedRingRef.current = null;
    lockedPushRef.current = null;
    bloomedRing1Ref.current = null;
    clickedInSessionRef.current = false;
    dropModeRef.current = false;
    draggedFilesRef.current = [];
    dropSlicesRef.current = [];
    magicSelectionHintRef.current = null;
    magicRingActiveRef.current = false;
    relOffsetRef.current = { dx: 0, dy: 0 };
    lastSoundKeyRef.current = "";
    setIsVisible(false);
    setSession(null);
    setIsLocked(false);
    setWheelEditMode(false);
    setQuickEditTarget(null);
    setQeSearch("");
    setQeRecordingKeys(false);
    setDragSource(null);
    setDragTargetIdx(null);
    setSubWheelStack([]);
    setRelOffset({ dx: 0, dy: 0 });
    setOmniOpen(false);
    setOmniQuery("");
    setForcedRing(null);
    setLockedPushPast(null);
    setBloomedRing1Slice(null);
    setDropMode(false);
    setDraggedFiles([]);
    setDropSlices([]);
    setMagicSelectionHint(null);
    setMagicRingActive(false);
    setActiveBuiltinTool(null);
    setInitialRoadmapTarget(undefined);
    setInitialAutoDictate(false);
    setInitialRoadmapText(undefined);
    setInitialQrText(undefined);
    setInitialQrSubtitle(undefined);
    wheelBridge.setOverlayState({ open: false, locked: false, typingInTool: false });
  }, [clearDwellTimer]);

  const enterSubWheel = useCallback(
    (slice: WheelSlice, ring: 1 | 2, sliceIndex: number, lockWheel: boolean) => {
      if (slice.action.type !== "sub_wheel") return;
      clearDwellTimer();
      const level: SubWheelLevel = {
        sliceId: slice.id,
        ring,
        sliceIndex,
        label: slice.label,
        icon: slice.icon || "FolderOpen",
        slices: Array.isArray(slice.action.slices) ? slice.action.slices : [],
      };
      const nextStack = [...subWheelStackRef.current, level];
      subWheelStackRef.current = nextStack;
      setSubWheelStack(nextStack);
      bloomedRing1Ref.current = null;
      setBloomedRing1Slice(null);
      lockedPushRef.current = null;
      setLockedPushPast(null);
      setQuickEditTarget(null);

      // Recenter virtual cursor at (0,0) in the newly opened Sub-Wheel!
      virtualOriginOffsetRef.current = {
        dx: rawVirtualDeltaRef.current.dx,
        dy: rawVirtualDeltaRef.current.dy,
      };
      relOffsetRef.current = { dx: 0, dy: 0 };
      setRelOffset({ dx: 0, dy: 0 });
      hitRef.current = null;

      if (lockWheel) {
        if (revealTimerRef.current !== null) {
          window.clearTimeout(revealTimerRef.current);
          revealTimerRef.current = null;
        }
        setIsVisible(true);
        lockedRef.current = true;
        setIsLocked(true);
        wheelBridge.setOverlayInteractive(true, wheelEditModeRef.current);
      }
      haptics.panel(true);
    },
    [clearDwellTimer]
  );

  const popSubWheel = useCallback((): boolean => {
    if (subWheelStackRef.current.length === 0) return false;
    clearDwellTimer();
    const nextStack = subWheelStackRef.current.slice(0, -1);
    subWheelStackRef.current = nextStack;
    setSubWheelStack(nextStack);
    bloomedRing1Ref.current = null;
    setBloomedRing1Slice(null);
    lockedPushRef.current = null;
    setLockedPushPast(null);
    setQuickEditTarget(null);
    virtualOriginOffsetRef.current = {
      dx: rawVirtualDeltaRef.current.dx,
      dy: rawVirtualDeltaRef.current.dy,
    };
    relOffsetRef.current = { dx: 0, dy: 0 };
    setRelOffset({ dx: 0, dy: 0 });
    hitRef.current = null;
    haptics.panel(false);
    return true;
  }, [clearDwellTimer]);

  const toggleWheelEditMode = useCallback(
    (forceState?: boolean) => {
      const next = typeof forceState === "boolean" ? forceState : !wheelEditModeRef.current;
      if (revealTimerRef.current !== null) {
        window.clearTimeout(revealTimerRef.current);
        revealTimerRef.current = null;
      }
      clearDwellTimer();
      setIsVisible(true);
      lockedRef.current = true;
      setIsLocked(true);
      wheelEditModeRef.current = next;
      setWheelEditMode(next);
      if (!next) {
        setQuickEditTarget(null);
        setQeRecordingKeys(false);
        setDragSource(null);
        setDragTargetIdx(null);
      }
      haptics.toggle(next);
      wheelBridge.setOverlayInteractive(true, next);
    },
    [clearDwellTimer]
  );

  // Live in-place mutator for drag-swap & quick-edit directly on the open overlay wheel!
  const mutateLiveProfileSlices = useCallback(
    (mutator: (prof: WheelProfile) => WheelProfile) => {
      const sess = sessionRef.current;
      const cfg = configRef.current;
      if (!sess || !cfg) return;
      const targetProfId = sess.profile.id;
      const nextProfiles = cfg.profiles.map((p) => (p.id === targetProfId ? mutator(p) : p));
      const updatedProf = nextProfiles.find((p) => p.id === targetProfId);
      const nextCfg: KaonaWheelConfig = { ...cfg, profiles: nextProfiles };
      configRef.current = nextCfg;
      setConfig(nextCfg);
      wheelBridge.saveConfig(nextCfg);

      if (updatedProf) {
        const nextSess: ActiveSession = {
          ...sess,
          ring1: updatedProf.ring1,
          ring2: updatedProf.ring2,
        };
        sessionRef.current = nextSess;
        setSession(nextSess);

        // Keep open Sub-Wheel stack synced with updated slices
        if (subWheelStackRef.current.length > 0) {
          let cursorSlices: WheelSlice[] =
            subWheelStackRef.current[0].ring === 2 ? updatedProf.ring2 : updatedProf.ring1;
          const refreshedStack: SubWheelLevel[] = [];
          for (const lvl of subWheelStackRef.current) {
            const found =
              cursorSlices.find((s) => s.id === lvl.sliceId) || cursorSlices[lvl.sliceIndex];
            if (found && found.action.type === "sub_wheel") {
              const childSlices = found.action.slices || [];
              refreshedStack.push({
                ...lvl,
                label: found.label,
                icon: found.icon,
                slices: childSlices,
              });
              cursorSlices = childSlices;
            }
          }
          subWheelStackRef.current = refreshedStack;
          setSubWheelStack(refreshedStack);
        }
      }
    },
    []
  );

  const swapLiveSlices = useCallback(
    (ring: 1 | 2, fromIdx: number, toIdx: number) => {
      if (fromIdx === toIdx || fromIdx < 0 || toIdx < 0) return;
      const topSub =
        subWheelStackRef.current.length > 0
          ? subWheelStackRef.current[subWheelStackRef.current.length - 1]
          : null;
      const rMode = configRef.current?.settings.wheelRingMode || "paged_single";
      const effRing: 1 | 2 =
        ring === 2 || (rMode === "paged_single" && forcedRingRef.current === 2) ? 2 : 1;

      const swapArr = (arr: WheelSlice[]) => {
        if (fromIdx >= arr.length || toIdx >= arr.length) return arr;
        const copy = [...arr];
        const tmp = copy[fromIdx];
        copy[fromIdx] = copy[toIdx];
        copy[toIdx] = tmp;
        return copy;
      };

      const updateNestedFolder = (
        slices: WheelSlice[],
        targetFolderId: string,
        fn: (child: WheelSlice[]) => WheelSlice[]
      ): WheelSlice[] =>
        slices.map((s) => {
          if (s.id === targetFolderId && s.action.type === "sub_wheel") {
            return { ...s, action: { ...s.action, slices: fn(s.action.slices || []) } };
          }
          if (s.action.type === "sub_wheel") {
            return {
              ...s,
              action: {
                ...s.action,
                slices: updateNestedFolder(s.action.slices || [], targetFolderId, fn),
              },
            };
          }
          return s;
        });

      mutateLiveProfileSlices((prof) => {
        if (topSub) {
          return {
            ...prof,
            ring1: updateNestedFolder(prof.ring1, topSub.sliceId, swapArr),
            ring2: updateNestedFolder(prof.ring2, topSub.sliceId, swapArr),
          };
        }
        return effRing === 2
          ? { ...prof, ring2: swapArr(prof.ring2) }
          : { ...prof, ring1: swapArr(prof.ring1) };
      });
      haptics.confirmFire();
    },
    [mutateLiveProfileSlices]
  );

  const updateLiveSlice = useCallback(
    (target: QuickEditTarget, patch: Partial<WheelSlice>) => {
      const updateNestedSlice = (
        slices: WheelSlice[],
        folderId: string,
        idx: number
      ): WheelSlice[] =>
        slices.map((s) => {
          if (s.id === folderId && s.action.type === "sub_wheel") {
            const nextChildren = (s.action.slices || []).map((c, ci) =>
              ci === idx ? { ...c, ...patch } : c
            );
            return { ...s, action: { ...s.action, slices: nextChildren } };
          }
          if (s.action.type === "sub_wheel") {
            return {
              ...s,
              action: {
                ...s.action,
                slices: updateNestedSlice(s.action.slices || [], folderId, idx),
              },
            };
          }
          return s;
        });

      mutateLiveProfileSlices((prof) => {
        if (target.subWheelSliceId) {
          return {
            ...prof,
            ring1: updateNestedSlice(prof.ring1, target.subWheelSliceId, target.sliceIndex),
            ring2: updateNestedSlice(prof.ring2, target.subWheelSliceId, target.sliceIndex),
          };
        }
        if (target.ring === 2) {
          return {
            ...prof,
            ring2: prof.ring2.map((s, i) => (i === target.sliceIndex ? { ...s, ...patch } : s)),
          };
        }
        return {
          ...prof,
          ring1: prof.ring1.map((s, i) => (i === target.sliceIndex ? { ...s, ...patch } : s)),
        };
      });
    },
    [mutateLiveProfileSlices]
  );

  useEffect(() => {
    if (!dragSource) return;
    const onWinUp = () => {
      setDragSource(null);
      setDragTargetIdx(null);
    };
    window.addEventListener("pointerup", onWinUp);
    return () => window.removeEventListener("pointerup", onWinUp);
  }, [dragSource]);

  const openOmniSearch = useCallback(() => {
    if (revealTimerRef.current !== null) {
      window.clearTimeout(revealTimerRef.current);
      revealTimerRef.current = null;
    }
    clearDwellTimer();
    setIsVisible(true);
    lockedRef.current = true;
    omniOpenRef.current = true;
    setIsLocked(true);
    setOmniOpen(true);
    setOmniQuery("");
    setOmniSelectedIdx(0);
    haptics.panel(true);
    wheelBridge.setOverlayInteractive(true, true);
    setTimeout(() => omniInputRef.current?.focus(), 25);
  }, [clearDwellTimer]);

  const triggerWheelAction = useCallback(
    (
      action: WheelAction,
      rawOrigin?: { x: number; y: number },
      sliceMeta?: { slice: WheelSlice; ring: 1 | 2; sliceIndex: number }
    ) => {
      // Démo web : la case vide « Choose an action » ouvre l'éditeur rapide de la tuile
      if (IS_WEB_EMBED && sliceMeta && isWebDemoEmptySlice(sliceMeta.slice)) {
        haptics.sliceTick(sliceMeta.sliceIndex, sliceMeta.ring);
        toggleWheelEditMode(true);
        setQuickEditTarget({ ring: sliceMeta.ring, sliceIndex: sliceMeta.sliceIndex });
        return;
      }

      if (action.type === "sub_wheel") {
        const folderSlice: WheelSlice = sliceMeta?.slice || {
          id: `sub_${Date.now()}`,
          label: tp(locale, "wheel.subWheelBadge"),
          icon: "FolderOpen",
          action,
        };
        enterSubWheel(folderSlice, sliceMeta?.ring || 1, sliceMeta?.sliceIndex || 0, true);
        return;
      }

      if (action.type === "tool_open") {
        haptics.confirmFire();
        sessionRef.current = null;
        omniOpenRef.current = false;
        setSession(null);
        setOmniOpen(false);
        setIsLocked(true);
        lockedRef.current = true;
        setActiveBuiltinTool(action.tool);
        wheelBridge.setOverlayInteractive(
          true,
          action.tool !== "snapper" && action.tool !== "timer"
        );
        return;
      }

      // s13·w1 + 0 ms guard: flash sector WITHOUT callback while firing action immediately in parallel
      if (sliceMeta) {
        const sectorEl = document.querySelector(
          `[data-wheel-slice="${sliceMeta.ring}-${sliceMeta.sliceIndex}"]`
        );
        flashSectorNow(sectorEl);
      }

      // Non-blocking sound: macro uses toggle-on, standard selection uses click
      if (action.type === "macro") {
        playKaonaSound("toggle-on");
      } else {
        playKaonaSound("click");
      }

      // s7·d4: Display shortcut keycap HUD when firing a shortcut action
      if (action.type === "shortcut" && Array.isArray(action.keys) && action.keys.length > 0) {
        showShortcutHud(action.keys.join(" + "));
      }

      closeAll();
      Promise.resolve(
        wheelBridge.executeAction(action, rawOrigin ? { coords: rawOrigin } : undefined)
      ).catch(() => {
        playKaonaSound("error");
      });
    },
    [closeAll, enterSubWheel, locale, showShortcutHud]
  );

  const handleMediaTransport = useCallback((cmd: "prev" | "play_pause" | "next") => {
    clickedInSessionRef.current = true;
    haptics.confirmFire();
    if (cmd === "play_pause") {
      setMedia((prev) => ({ ...prev, isPlaying: !prev.isPlaying }));
    }
    wheelBridge.mediaControl(cmd);
  }, []);

  // Bootstrap & live state sync
  useEffect(() => {
    wheelBridge.getBootstrap().then((boot) => {
      setConfig(boot.config);
      configRef.current = boot.config;
      if (boot.systemLocale) setSystemLocale(boot.systemLocale);
      setClipboard(boot.clipboard || []);
      setAudio(boot.audio);
      setBrightness(boot.brightness);
      setMedia(boot.media);
      if (boot.pomodoro) setPomodoro(boot.pomodoro);
      setScratchpad(boot.config.scratchpad?.content || "");
      document.documentElement.dataset.theme = boot.config.settings.theme || "glass";
      haptics.syncFromSettings(boot.config.settings.soundHaptics, boot.config.settings.soundVolume);
    });

    const unsubs = [
      wheelBridge.onEvent<KaonaWheelConfig>("config:updated", (cfg) => {
        setConfig(cfg);
        configRef.current = cfg;
        setScratchpad(cfg.scratchpad?.content || "");
        document.documentElement.dataset.theme = cfg.settings.theme || "glass";
        haptics.syncFromSettings(cfg.settings.soundHaptics, cfg.settings.soundVolume);
      }),
      wheelBridge.onEvent<AudioState>("audio:updated", (a) => setAudio(a)),
      wheelBridge.onEvent<number>("brightness:updated", (b) => setBrightness(b)),
      wheelBridge.onEvent<MediaState>("media:updated", (m) => setMedia(m)),
      wheelBridge.onEvent<PomodoroState>("pomodoro:state", (p) => setPomodoro(p)),
      wheelBridge.onEvent<ClipboardItem[]>("clipboard:updated", (c) => setClipboard(c)),
      wheelBridge.onEvent<{ label: string; icon?: string }>("toast:notify", (toast) => {
        if (!toast?.label) return;
        setFlickBadge({
          label: toast.label,
          icon: toast.icon || "Sparkles",
          x: window.innerWidth / 2,
          y: 90,
        });
        setTimeout(() => setFlickBadge(null), 2200);
      }),
    ];

    return () => unsubs.forEach((u) => u());
  }, []);

  // Recompute hit from wheel-relative offset (dx, dy) — ALWAYS (0, 0) at initial Thumb press!
  const computeAndApplyHit = useCallback(
    (
      sess: ActiveSession,
      dx: number,
      dy: number,
      fRing: 1 | 2 | null,
      lPush: { ring: 1 | 2; sliceIndex: number } | null,
      bRing1: number | null
    ) => {
      const scale = configRef.current?.settings.wheelScale || 1.0;
      const skin: WheelSkinId = configRef.current?.settings.wheelSkin || "kaona_glass";
      const ringMode: WheelRingMode = configRef.current?.settings.wheelRingMode || "paged_single";
      const topSub =
        subWheelStackRef.current.length > 0
          ? subWheelStackRef.current[subWheelStackRef.current.length - 1]
          : null;
      const eff = resolveEffectiveRings(sess, ringMode, fRing, {
        dropMode: dropModeRef.current,
        dropSlices: dropSlicesRef.current,
        magicRingActive: magicRingActiveRef.current,
        magicSlices: magicSelectionHintRef.current?.slices,
        subWheelTop: topSub,
      });

      let hit = resolveRadialHit({
        dx,
        dy,
        ring1: eff.ring1,
        ring2: eff.ring2,
        scale,
        skin,
        forcedRing: eff.forcedRingForHit,
        lockedPushPast: lPush,
        bloomedRing1Slice: bRing1,
      });

      // Prevent fast directional swipes (< 220 ms) from accidentally latching outer Push-Past
      const heldDurationMs = performance.now() - sess.openedAtPerf;
      if (
        hit.zone === "push_past" &&
        !lPush &&
        bRing1 === null &&
        !lockedRef.current &&
        heldDurationMs < 220
      ) {
        const r1Idx = angleToSliceIndex(hit.angleDeg, eff.ring1.length);
        hit = {
          ...hit,
          zone: "ring1",
          activeRing: 1,
          sliceIndex: r1Idx,
          slice: r1Idx >= 0 ? eff.ring1[r1Idx] : null,
          subSliceIndex: -1,
          arcPercent: null,
        };
      }

      hitRef.current = hit;

      // Sub-Wheel Folder Dwell-to-Enter (~250 ms while holding trigger): glides smoothly into child wheel!
      if (
        !wheelEditModeRef.current &&
        !lockedRef.current &&
        (hit.zone === "ring1" || hit.zone === "ring2") &&
        hit.slice?.action.type === "sub_wheel" &&
        hit.sliceIndex >= 0
      ) {
        if (pendingSubWheelSliceRef.current !== hit.slice.id) {
          if (subWheelDwellTimerRef.current !== null) {
            window.clearTimeout(subWheelDwellTimerRef.current);
          }
          const targetFolderId = hit.slice.id;
          pendingSubWheelSliceRef.current = targetFolderId;
          subWheelDwellTimerRef.current = window.setTimeout(() => {
            subWheelDwellTimerRef.current = null;
            pendingSubWheelSliceRef.current = null;
            const liveHit = hitRef.current;
            if (
              !sessionRef.current ||
              lockedRef.current ||
              wheelEditModeRef.current ||
              !liveHit?.slice ||
              liveHit.slice.id !== targetFolderId ||
              liveHit.slice.action.type !== "sub_wheel"
            ) {
              return;
            }
            enterSubWheel(liveHit.slice, liveHit.activeRing, liveHit.sliceIndex, false);
          }, 250);
        }
      } else if (subWheelDwellTimerRef.current !== null) {
        window.clearTimeout(subWheelDwellTimerRef.current);
        subWheelDwellTimerRef.current = null;
        pendingSubWheelSliceRef.current = null;
      }

      // Manage Ring 1 Dwell-to-Bloom (~185 ms) so Ring 1 sub-fans & arc sliders open cleanly
      // without colliding with Ring 2 on fast outward flicks!
      const dwellMs = configRef.current?.settings.ring1DwellMs ?? 185;
      if (hit.zone === "ring1" && hit.slice?.pushPast && hit.sliceIndex >= 0) {
        if (bRing1 !== null && bRing1 !== hit.sliceIndex) {
          bloomedRing1Ref.current = null;
          setBloomedRing1Slice(null);
        }
        if (bloomedRing1Ref.current !== hit.sliceIndex && pendingDwellSliceRef.current !== hit.sliceIndex) {
          if (ring1DwellTimerRef.current !== null) {
            window.clearTimeout(ring1DwellTimerRef.current);
            ring1DwellTimerRef.current = null;
          }
          const targetIdx = hit.sliceIndex;
          pendingDwellSliceRef.current = targetIdx;
          ring1DwellTimerRef.current = window.setTimeout(() => {
            ring1DwellTimerRef.current = null;
            pendingDwellSliceRef.current = null;
            const liveSess = sessionRef.current;
            const liveHit = hitRef.current;
            if (!liveSess || !liveHit) return;
            const liveTopSub =
              subWheelStackRef.current.length > 0
                ? subWheelStackRef.current[subWheelStackRef.current.length - 1]
                : null;
            const effLive = resolveEffectiveRings(
              liveSess,
              configRef.current?.settings.wheelRingMode || "paged_single",
              forcedRingRef.current,
              {
                dropMode: dropModeRef.current,
                dropSlices: dropSlicesRef.current,
                magicRingActive: magicRingActiveRef.current,
                magicSlices: magicSelectionHintRef.current?.slices,
                subWheelTop: liveTopSub,
              }
            );
            if (
              liveHit.zone === "ring1" &&
              liveHit.sliceIndex === targetIdx &&
              effLive.ring1[targetIdx]?.pushPast
            ) {
              bloomedRing1Ref.current = targetIdx;
              setBloomedRing1Slice(targetIdx);
              haptics.pushPastBloom();
            }
          }, dwellMs);
        }
      } else if (hit.zone === "hub" || hit.zone === "ring2") {
        if (ring1DwellTimerRef.current !== null) {
          window.clearTimeout(ring1DwellTimerRef.current);
          ring1DwellTimerRef.current = null;
        }
        pendingDwellSliceRef.current = null;
        if (bRing1 !== null) {
          bloomedRing1Ref.current = null;
          setBloomedRing1Slice(null);
        }
      }

      // Latch or release Push-Past smoothly
      if (hit.zone === "push_past" && !lPush && hit.sliceIndex >= 0) {
        clearDwellTimer();
        const nextLock = { ring: hit.activeRing, sliceIndex: hit.sliceIndex };
        lockedPushRef.current = nextLock;
        setLockedPushPast(nextLock);
        if (bRing1 === null) haptics.pushPastBloom();
        lastScrubStepRef.current = 50;
      } else if (hit.zone !== "push_past" && lPush) {
        lockedPushRef.current = null;
        setLockedPushPast(null);
      }

      // Live Arc Slider streaming (System Volume / Foreground App Volume / Brightness / Media / Jog)
      if (
        hit.zone === "push_past" &&
        hit.slice?.pushPast?.mode === "arc_slider" &&
        hit.arcPercent !== null
      ) {
        const kind = hit.slice.pushPast.sliderKind;
        if (kind === "volume") {
          setAudio((prev) => ({ ...prev, volume: hit.arcPercent! }));
          if (Math.abs(hit.arcPercent - lastSentVolumeRef.current) >= 2) {
            lastSentVolumeRef.current = hit.arcPercent;
            wheelBridge.setSystemVolume(hit.arcPercent);
          }
        } else if (kind === "app_volume") {
          setAppVolumePct(hit.arcPercent);
          if (Math.abs(hit.arcPercent - lastSentAppVolRef.current) >= 3) {
            lastSentAppVolRef.current = hit.arcPercent;
            wheelBridge.setAppVolume({ volume: hit.arcPercent });
          }
        } else if (kind === "brightness") {
          setBrightness(hit.arcPercent);
          if (Math.abs(hit.arcPercent - lastSentBrightnessRef.current) >= 5) {
            lastSentBrightnessRef.current = hit.arcPercent;
            wheelBridge.setScreenBrightness(hit.arcPercent);
          }
        } else if (kind === "media_scrub") {
          if (hit.arcPercent - lastScrubStepRef.current >= 28) {
            lastScrubStepRef.current = hit.arcPercent;
            haptics.sliceTick(2, 2);
            wheelBridge.mediaControl("next");
          } else if (lastScrubStepRef.current - hit.arcPercent >= 28) {
            lastScrubStepRef.current = hit.arcPercent;
            haptics.sliceTick(0, 2);
            wheelBridge.mediaControl("prev");
          }
        } else if (kind === "jog_timeline" || kind === "jog_brush" || kind === "jog_zoom") {
          if (hit.arcPercent - lastScrubStepRef.current >= 8) {
            lastScrubStepRef.current = hit.arcPercent;
            haptics.sliceTick(2, 1);
            wheelBridge.jogStep(kind, 1);
          } else if (lastScrubStepRef.current - hit.arcPercent >= 8) {
            lastScrubStepRef.current = hit.arcPercent;
            haptics.sliceTick(0, 1);
            wheelBridge.jogStep(kind, -1);
          }
        }
      }

      // Subtle WebAudio micro-haptic tick when crossing into a new slice
      const soundKey = `${hit.zone}:${hit.activeRing}:${hit.sliceIndex}:${hit.subSliceIndex}`;
      if (soundKey !== lastSoundKeyRef.current) {
        lastSoundKeyRef.current = soundKey;
        if (hit.zone === "ring1" || hit.zone === "ring2") {
          haptics.sliceTick(hit.sliceIndex, hit.activeRing);
        } else if (hit.zone === "push_past" && hit.subSliceIndex >= 0) {
          haptics.sliceTick(hit.subSliceIndex, 2);
        }
      }
    },
    [clearDwellTimer, enterSubWheel]
  );

  // Native Hook IPC Event Subscriptions
  useEffect(() => {
    const unsubs = [
      wheelBridge.onEvent<OverlayOpenPayload>("overlay:open", (payload) => {
        clearDwellTimer();
        setActiveBuiltinTool(null);
        setFlickBadge(null);
        setOmniOpen(false);
        setOmniQuery("");
        omniOpenRef.current = false;
        wheelEditModeRef.current = false;
        subWheelStackRef.current = [];
        rawVirtualDeltaRef.current = { dx: 0, dy: 0 };
        virtualOriginOffsetRef.current = { dx: 0, dy: 0 };
        setWheelEditMode(false);
        setQuickEditTarget(null);
        setQeSearch("");
        setQeRecordingKeys(false);
        setDragSource(null);
        setDragTargetIdx(null);
        setSubWheelStack([]);

        const nextSession: ActiveSession = {
          rawCursorX: payload.rawCursorX,
          rawCursorY: payload.rawCursorY,
          centerX: payload.centerX,
          centerY: payload.centerY,
          openedAtPerf: performance.now(),
          openedAtNativeTs: payload.ts || 0,
          profile: payload.profile,
          ring1: payload.ring1 || [],
          ring2: payload.ring2 || [],
          selectionHint: payload.selectionHint || null,
        };

        const initialDrop =
          Boolean(payload.isFileDrag) && configRef.current?.settings.dropToWheelEnabled !== false;
        const initDropFiles = payload.draggedFiles || [];
        const initDropSlices = payload.dropSlices || [];
        const initHint = payload.selectionHint || null;
        const initMagic =
          !initialDrop &&
          Boolean(initHint?.isActiveSelection && initHint?.slices?.length) &&
          configRef.current?.settings.magicSelectionRingAuto !== false;

        sessionRef.current = nextSession;
        lockedRef.current = !!payload.startLocked;
        forcedRingRef.current = null;
        lockedPushRef.current = null;
        bloomedRing1Ref.current = null;
        clickedInSessionRef.current = false;
        dropModeRef.current = initialDrop;
        draggedFilesRef.current = initDropFiles;
        dropSlicesRef.current = initDropSlices;
        magicSelectionHintRef.current = initHint;
        magicRingActiveRef.current = initMagic;
        relOffsetRef.current = { dx: 0, dy: 0 };

        setSession(nextSession);
        setIsLocked(!!payload.startLocked);
        setForcedRing(null);
        setLockedPushPast(null);
        setBloomedRing1Slice(null);
        setDropMode(initialDrop);
        setDraggedFiles(initDropFiles);
        setDropSlices(initDropSlices);
        setMagicSelectionHint(initHint);
        setMagicRingActive(initMagic);
        setRelOffset({ dx: 0, dy: 0 });
        setAudio(payload.audio);
        setBrightness(payload.brightness);
        setMedia(payload.media);
        if (payload.pomodoro) setPomodoro(payload.pomodoro);

        if (revealTimerRef.current !== null) {
          window.clearTimeout(revealTimerRef.current);
          revealTimerRef.current = null;
        }
        const baseDelay = configRef.current?.settings.visualDelayMs ?? 55;
        const tapMode =
          configRef.current?.settings.tapBehavior ||
          (configRef.current?.settings.tapToLockEnabled ? "lock_wheel" : "none");
        const delayMs =
          payload.startLocked || initialDrop
            ? 0
            : tapMode === "custom_action"
            ? Math.max(baseDelay, 135)
            : baseDelay;
        if (delayMs <= 0) {
          setIsVisible(true);
        } else {
          setIsVisible(false);
          revealTimerRef.current = window.setTimeout(() => {
            revealTimerRef.current = null;
            if (sessionRef.current) setIsVisible(true);
          }, delayMs);
        }

        // Initial Thumb Button origin ALWAYS starts at (0, 0) center of the wheel,
        // even when the physical cursor is near the bottom/top/side edges of the screen!
        computeAndApplyHit(nextSession, 0, 0, null, null, null);
      }),

      wheelBridge.onEvent<{ files: string[]; dropSlices: WheelSlice[] }>(
        "overlay:dragFilesDetected",
        (det) => {
          if (!sessionRef.current || configRef.current?.settings.dropToWheelEnabled === false) {
            return;
          }
          const files = Array.isArray(det?.files) ? det.files : [];
          const slices = Array.isArray(det?.dropSlices) ? det.dropSlices : [];
          if (files.length === 0) return;
          dropModeRef.current = true;
          setDropMode(true);
          draggedFilesRef.current = files;
          setDraggedFiles(files);
          if (slices.length > 0) {
            dropSlicesRef.current = slices;
            setDropSlices(slices);
          }
          if (revealTimerRef.current !== null) {
            window.clearTimeout(revealTimerRef.current);
            revealTimerRef.current = null;
          }
          setIsVisible(true);
          computeAndApplyHit(
            sessionRef.current,
            relOffsetRef.current.dx,
            relOffsetRef.current.dy,
            forcedRingRef.current,
            lockedPushRef.current,
            bloomedRing1Ref.current
          );
        }
      ),

      wheelBridge.onEvent<{ x: number; y: number; dx?: number; dy?: number }>(
        "overlay:dragDropRelease",
        (rel) => {
          const sess = sessionRef.current;
          const cfg = configRef.current;
          if (!sess || !cfg || !dropModeRef.current) {
            closeAll();
            return;
          }
          const dx = typeof rel.dx === "number" ? rel.dx : relOffsetRef.current.dx;
          const dy = typeof rel.dy === "number" ? rel.dy : relOffsetRef.current.dy;
          computeAndApplyHit(
            sess,
            dx,
            dy,
            forcedRingRef.current,
            lockedPushRef.current,
            bloomedRing1Ref.current
          );
          const dropHit = hitRef.current;
          const files = draggedFilesRef.current;
          if (dropHit && dropHit.zone !== "hub" && dropHit.slice) {
            const baseAction = dropHit.slice.action;
            const finalAction: WheelAction =
              baseAction.type === "drop_file_action" && files.length > 0
                ? { ...baseAction, filePaths: files }
                : baseAction;
            triggerWheelAction(finalAction);
            return;
          }
          if (dropHit && dropHit.zone === "hub" && files.length > 0) {
            triggerWheelAction({
              type: "drop_file_action",
              operation: "drop_shelf",
              filePaths: files,
            });
            return;
          }
          closeAll();
        }
      ),

      wheelBridge.onEvent<SelectionContextHint>("overlay:selectionDetected", (hint) => {
        if (!sessionRef.current || !hint) return;
        magicSelectionHintRef.current = hint;
        setMagicSelectionHint(hint);
        if (
          !dropModeRef.current &&
          configRef.current?.settings.magicSelectionRingAuto !== false &&
          hint.slices &&
          hint.slices.length > 0
        ) {
          magicRingActiveRef.current = true;
          setMagicRingActive(true);
          computeAndApplyHit(
            sessionRef.current,
            relOffsetRef.current.dx,
            relOffsetRef.current.dy,
            forcedRingRef.current,
            lockedPushRef.current,
            bloomedRing1Ref.current
          );
        }
      }),

      wheelBridge.onEvent<{ x: number; y: number; dx?: number; dy?: number }>(
        "overlay:mouseMove",
        (pt) => {
          if (omniOpenRef.current || lockedRef.current) return;
          if (sessionRef.current) {
            const scaleVal = configRef.current?.settings.wheelScale || 1.0;
            const rawDx =
              typeof pt.dx === "number"
                ? pt.dx
                : pt.x - sessionRef.current.rawCursorX;
            const rawDy =
              typeof pt.dy === "number"
                ? pt.dy
                : pt.y - sessionRef.current.rawCursorY;
            rawVirtualDeltaRef.current = { dx: rawDx, dy: rawDy };

            let dx = rawDx - virtualOriginOffsetRef.current.dx;
            let dy = rawDy - virtualOriginOffsetRef.current.dy;
            const moved = Math.hypot(dx, dy);
            const rawMoved = Math.hypot(rawDx, rawDy);
            const maxRad = 320 * scaleVal;
            if (moved > maxRad) {
              const ratio = maxRad / moved;
              dx *= ratio;
              dy *= ratio;
            }

            relOffsetRef.current = { dx, dy };
            setRelOffset({ dx, dy });

            if (
              rawMoved > 18 &&
              performance.now() - sessionRef.current.openedAtPerf > 28 &&
              revealTimerRef.current !== null
            ) {
              window.clearTimeout(revealTimerRef.current);
              revealTimerRef.current = null;
              setIsVisible(true);
            }
            computeAndApplyHit(
              sessionRef.current,
              dx,
              dy,
              forcedRingRef.current,
              lockedPushRef.current,
              bloomedRing1Ref.current
            );
          }
        }
      ),

      wheelBridge.onEvent<{ x: number; y: number; dx?: number; dy?: number }>(
        "overlay:wheelClick",
        (pt) => {
          if (omniOpenRef.current || lockedRef.current) return;
          const sess = sessionRef.current;
          const cfg = configRef.current;
          if (!sess || !cfg) return;

          const curScale = cfg.settings.wheelScale || 1.0;
          const curSkin: WheelSkinId = cfg.settings.wheelSkin || "kaona_glass";
          const curRingMode: WheelRingMode = cfg.settings.wheelRingMode || "paged_single";
          const topSub =
            subWheelStackRef.current.length > 0
              ? subWheelStackRef.current[subWheelStackRef.current.length - 1]
              : null;
          const eff = resolveEffectiveRings(sess, curRingMode, forcedRingRef.current, {
            dropMode: dropModeRef.current,
            dropSlices: dropSlicesRef.current,
            magicRingActive: magicRingActiveRef.current,
            magicSlices: magicSelectionHintRef.current?.slices,
            subWheelTop: topSub,
          });
          const curRadii = getRadii(curScale, eff.ring2.length > 0, curSkin);
          const outerWheelR = eff.ring2.length > 0 ? curRadii.ring2Outer : curRadii.ring1Outer;

          const rawDx = typeof pt.dx === "number" ? pt.dx : relOffsetRef.current.dx;
          const rawDy = typeof pt.dy === "number" ? pt.dy : relOffsetRef.current.dy;
          const dx = rawDx - virtualOriginOffsetRef.current.dx;
          const dy = rawDy - virtualOriginOffsetRef.current.dy;
          const dist = Math.hypot(dx, dy);

          // 1. Top outer Omni-Search pill click
          if (
            Math.abs(dx) <= 68 * curScale &&
            dy <= -(outerWheelR + 6) &&
            dy >= -(outerWheelR + 48)
          ) {
            clickedInSessionRef.current = true;
            openOmniSearch();
            return;
          }

          // 1b. Bottom Contextual Selection Pill click -> Toggle Magic Selection Ring
          if (
            !dropModeRef.current &&
            magicSelectionHintRef.current?.slices?.length &&
            Math.abs(dx) <= 150 * curScale &&
            dy >= outerWheelR + 8 &&
            dy <= outerWheelR + 52
          ) {
            clickedInSessionRef.current = true;
            const nextMagic = !magicRingActiveRef.current;
            magicRingActiveRef.current = nextMagic;
            setMagicRingActive(nextMagic);
            haptics.pushPastBloom();
            computeAndApplyHit(sess, dx, dy, forcedRingRef.current, null, null);
            return;
          }

          // 2. Center Hub click -> Back from Sub-Wheel OR Media Transport (Prev / Play-Pause / Next)
          if (dist <= curRadii.hubRadius) {
            if (subWheelStackRef.current.length > 0) {
              clickedInSessionRef.current = true;
              popSubWheel();
              return;
            }
            if (dy >= 0 && dx < -15 * curScale) {
              handleMediaTransport("prev");
            } else if (dy >= 0 && dx > 15 * curScale) {
              handleMediaTransport("next");
            } else {
              handleMediaTransport("play_pause");
            }
            return;
          }

          // 3. Slice or Sub-Fan click while holding Thumb
          clickedInSessionRef.current = true;
          computeAndApplyHit(
            sess,
            dx,
            dy,
            forcedRingRef.current,
            lockedPushRef.current,
            bloomedRing1Ref.current
          );
          const clickHit = hitRef.current;
          if (
            clickHit?.zone === "push_past" &&
            clickHit.slice?.pushPast?.mode === "sub_fan" &&
            clickHit.subSliceIndex >= 0
          ) {
            const subItem = clickHit.slice.pushPast.items[clickHit.subSliceIndex];
            if (subItem) triggerWheelAction(subItem.action);
            return;
          }
          if (clickHit?.slice) {
            const baseAct = clickHit.slice.action;
            const finalAct: WheelAction =
              dropModeRef.current &&
              baseAct.type === "drop_file_action" &&
              draggedFilesRef.current.length > 0
                ? { ...baseAct, filePaths: draggedFilesRef.current }
                : baseAct;
            triggerWheelAction(finalAct, undefined, {
              slice: clickHit.slice,
              ring: clickHit.activeRing,
              sliceIndex: clickHit.sliceIndex,
            });
          }
        }
      ),

      wheelBridge.onEvent<{ x: number; y: number; dx?: number; dy?: number; ts: number }>(
        "overlay:triggerUp",
        (up) => {
          const sess = sessionRef.current;
          const cfg = configRef.current;
          if (!sess || !cfg) return;

          // If already locked in Tap-to-Lock, Sub-Wheel lock, Edit mode, or Omni-Search mode, ignore button release
          if (lockedRef.current || omniOpenRef.current || wheelEditModeRef.current) return;

          const elapsedPerf = performance.now() - sess.openedAtPerf;
          const elapsedNative =
            up.ts && sess.openedAtNativeTs
              ? Math.max(0, up.ts - sess.openedAtNativeTs)
              : elapsedPerf;
          const elapsedMs = Math.min(elapsedPerf, elapsedNative > 0 ? elapsedNative : elapsedPerf);

          const rawDx =
            typeof up.dx === "number"
              ? up.dx
              : typeof up.x === "number"
              ? up.x - sess.rawCursorX
              : rawVirtualDeltaRef.current.dx;
          const rawDy =
            typeof up.dy === "number"
              ? up.dy
              : typeof up.y === "number"
              ? up.y - sess.rawCursorY
              : rawVirtualDeltaRef.current.dy;
          const rawDist = Math.hypot(rawDx, rawDy);
          const inSubWheel = subWheelStackRef.current.length > 0;
          const effDx = inSubWheel ? rawDx - virtualOriginOffsetRef.current.dx : rawDx;
          const effDy = inSubWheel ? rawDy - virtualOriginOffsetRef.current.dy : rawDy;
          const effDist = Math.hypot(effDx, effDy);

          const badgeX = Math.max(
            70,
            Math.min(window.innerWidth - 70, sess.rawCursorX + rawDx)
          );
          const badgeY = Math.max(
            44,
            Math.min(window.innerHeight - 54, sess.rawCursorY + rawDy)
          );

          const s = cfg.settings;
          const topSub = inSubWheel
            ? subWheelStackRef.current[subWheelStackRef.current.length - 1]
            : null;
          const eff = resolveEffectiveRings(
            sess,
            s.wheelRingMode || "paged_single",
            forcedRingRef.current,
            {
              dropMode: dropModeRef.current,
              dropSlices: dropSlicesRef.current,
              magicRingActive: magicRingActiveRef.current,
              magicSlices: magicSelectionHintRef.current?.slices,
              subWheelTop: topSub,
            }
          );
          const curRadii = getRadii(
            s.wheelScale || 1.0,
            eff.ring2.length > 0,
            s.wheelSkin || "kaona_glass"
          );

          // If user already left-clicked inside the Hub while holding Thumb,
          // releasing Thumb inside the Hub simply closes the wheel without firing Dictation or Flick!
          if (clickedInSessionRef.current && effDist <= curRadii.hubRadius + 6) {
            closeAll();
            return;
          }

          // 1. FLICK ÉCLAIR / MUSCLE MEMORY (< 260 ms & > 38 px — MX Master 3 Directional Gestures)
          if (
            !inSubWheel &&
            s.flickEnabled &&
            elapsedMs <= (s.flickMaxMs || 260) &&
            rawDist >= (s.flickMinPx || 38) &&
            eff.ring1.length > 0
          ) {
            const flickAngle = pointToClockAngleDeg(rawDx, rawDy);
            const idx = angleToSliceIndex(flickAngle, eff.ring1.length);
            const targetSlice = eff.ring1[idx];
            if (targetSlice) {
              if (targetSlice.action.type !== "sub_wheel") {
                setFlickBadge({
                  label: targetSlice.label,
                  icon: targetSlice.icon || "Zap",
                  x: badgeX,
                  y: badgeY,
                });
                setTimeout(() => setFlickBadge(null), 360);
              }
              triggerWheelAction(targetSlice.action, undefined, {
                slice: targetSlice,
                ring: 1,
                sliceIndex: idx,
              });
              return;
            }
          }

          // 2. SINGLE TAP (Stationary Thumb Click anywhere on screen -> Dictation / Tap-to-Lock!)
          const maxTapMs = Math.max(s.tapMaxMs || 380, 380);
          const maxTapPx = Math.max(s.tapMaxMovePx || 24, 24);
          if (!inSubWheel && elapsedMs <= maxTapMs && rawDist <= maxTapPx) {
            const tapMode = s.tapBehavior || (s.tapToLockEnabled ? "lock_wheel" : "none");
            if (tapMode === "custom_action" && s.tapAction) {
              const cleanLabel = (s.tapActionLabel || "Kaona Flow").split("(")[0].trim();
              setFlickBadge({
                label: cleanLabel,
                icon: s.tapAction.type === "kaona_speech" ? "Mic" : "Zap",
                x: badgeX,
                y: badgeY,
              });
              setTimeout(() => setFlickBadge(null), 450);
              triggerWheelAction(s.tapAction);
              return;
            }

            if (tapMode === "lock_wheel") {
              if (revealTimerRef.current !== null) {
                window.clearTimeout(revealTimerRef.current);
                revealTimerRef.current = null;
              }
              setIsVisible(true);
              lockedRef.current = true;
              setIsLocked(true);
              haptics.sliceTick(0, 1);
              wheelBridge.setOverlayInteractive(true, false);
              return;
            }

            closeAll();
            return;
          }

          // 3. HOLD, POINT & RELEASE (relative to initial Thumb press origin or active Sub-Wheel center!)
          if (effDist <= maxTapPx) {
            closeAll();
            return;
          }

          computeAndApplyHit(
            sess,
            effDx,
            effDy,
            forcedRingRef.current,
            lockedPushRef.current,
            bloomedRing1Ref.current
          );
          const finalHit = hitRef.current;

          if (!finalHit || finalHit.zone === "hub") {
            closeAll();
            return;
          }

          if (finalHit.zone === "push_past" && finalHit.slice?.pushPast) {
            if (finalHit.slice.pushPast.mode === "sub_fan") {
              const subItem = finalHit.slice.pushPast.items[finalHit.subSliceIndex];
              if (subItem) {
                triggerWheelAction(subItem.action);
                return;
              }
            } else if (finalHit.slice.pushPast.mode === "arc_slider") {
              if (finalHit.arcPercent !== null) {
                if (finalHit.slice.pushPast.sliderKind === "brightness") {
                  wheelBridge.setScreenBrightness(finalHit.arcPercent);
                } else if (finalHit.slice.pushPast.sliderKind === "volume") {
                  wheelBridge.setSystemVolume(finalHit.arcPercent);
                } else if (finalHit.slice.pushPast.sliderKind === "app_volume") {
                  wheelBridge.setAppVolume({ volume: finalHit.arcPercent });
                }
              }
              haptics.confirmFire();
              closeAll();
              return;
            }
          }

          if (finalHit.slice) {
            const baseAct = finalHit.slice.action;
            const finalAct: WheelAction =
              dropModeRef.current &&
              baseAct.type === "drop_file_action" &&
              draggedFilesRef.current.length > 0
                ? { ...baseAct, filePaths: draggedFilesRef.current }
                : baseAct;
            triggerWheelAction(finalAct, undefined, {
              slice: finalHit.slice,
              ring: finalHit.activeRing,
              sliceIndex: finalHit.sliceIndex,
            });
          } else {
            closeAll();
          }
        }
      ),

      // Vertical Scroll Wheel -> Switch Page 1 <-> Page 2 (in Paged Single Ring) or Concentric Ring 1 <-> Ring 2
      wheelBridge.onEvent<{ delta: number }>("overlay:wheelV", ({ delta }) => {
        if (omniOpenRef.current || subWheelStackRef.current.length > 0) return;
        const sess = sessionRef.current;
        const rMode = configRef.current?.settings.wheelRingMode || "paged_single";
        if (!sess || sess.ring2.length === 0 || rMode === "single") return;
        const nextRing: 1 | 2 = delta < 0 ? 2 : 1;
        if (forcedRingRef.current !== nextRing) {
          forcedRingRef.current = nextRing;
          setForcedRing(nextRing);
          bloomedRing1Ref.current = null;
          setBloomedRing1Slice(null);
          lockedPushRef.current = null;
          setLockedPushPast(null);
          haptics.sliceTick(0, nextRing);
          computeAndApplyHit(
            sess,
            relOffsetRef.current.dx,
            relOffsetRef.current.dy,
            nextRing,
            null,
            null
          );
        }
      }),

      // Logitech MX Master 3 Horizontal Thumb Wheel -> Adjust Arc Slider, App Volume, or System Volume!
      wheelBridge.onEvent<{ delta: number }>("overlay:wheelH", ({ delta }) => {
        if (omniOpenRef.current) return;
        const sess = sessionRef.current;
        if (!sess) return;
        const step = delta > 0 ? 4 : -4;
        const curHit = hitRef.current;

        if (
          curHit?.slice?.pushPast?.mode === "arc_slider" &&
          curHit.slice.pushPast.sliderKind === "app_volume"
        ) {
          const nextV = Math.max(0, Math.min(100, appVolRef.current + step));
          setAppVolumePct(nextV);
          wheelBridge.setAppVolume({ volume: nextV });
          haptics.sliceTick(1, 1);
          return;
        }

        if (
          curHit?.slice?.pushPast?.mode === "arc_slider" &&
          curHit.slice.pushPast.sliderKind === "brightness"
        ) {
          const bStep = delta > 0 ? 5 : -5;
          const nextB = Math.max(10, Math.min(100, brightnessRef.current + bStep));
          setBrightness(nextB);
          wheelBridge.setScreenBrightness(nextB);
          haptics.sliceTick(1, 1);
          return;
        }

        if (
          curHit?.slice?.pushPast?.mode === "arc_slider" &&
          curHit.slice.pushPast.sliderKind === "media_scrub"
        ) {
          wheelBridge.mediaControl(delta > 0 ? "next" : "prev");
          haptics.sliceTick(2, 2);
          return;
        }

        if (
          curHit?.slice?.pushPast?.mode === "arc_slider" &&
          (curHit.slice.pushPast.sliderKind === "jog_timeline" ||
            curHit.slice.pushPast.sliderKind === "jog_brush" ||
            curHit.slice.pushPast.sliderKind === "jog_zoom")
        ) {
          wheelBridge.jogStep(curHit.slice.pushPast.sliderKind, delta > 0 ? 1 : -1);
          haptics.sliceTick(delta > 0 ? 2 : 0, 1);
          return;
        }

        const twMode = configRef.current?.settings.thumbWheelMode || "volume";
        if (twMode === "app_volume") {
          wheelBridge.jogStep("app_volume", delta > 0 ? 1 : -1);
          haptics.sliceTick(delta > 0 ? 2 : 0, 1);
          return;
        }
        if (twMode === "jog_context") {
          const pid = sess.profile.id;
          const autoKind =
            pid === "davinci-resolve"
              ? "jog_timeline"
              : pid === "adobe-suite"
              ? "jog_brush"
              : "jog_zoom";
          wheelBridge.jogStep(autoKind, delta > 0 ? 1 : -1);
          haptics.sliceTick(delta > 0 ? 2 : 0, 1);
          return;
        }
        if (twMode === "brightness") {
          const nextB = Math.max(5, Math.min(100, brightnessRef.current + step));
          setBrightness(nextB);
          wheelBridge.setScreenBrightness(nextB);
          haptics.sliceTick(1, 1);
          return;
        }
        if (twMode === "ring_switch" && sess.ring2.length > 0) {
          const nextR: 1 | 2 = delta > 0 ? 2 : 1;
          forcedRingRef.current = nextR;
          setForcedRing(nextR);
          haptics.sliceTick(0, nextR);
          return;
        }
        if (twMode === "tabs") {
          triggerWheelAction({
            type: "shortcut",
            keys: delta > 0 ? ["Ctrl", "Tab"] : ["Ctrl", "Shift", "Tab"],
          });
          return;
        }
        if (twMode === "desktops") {
          triggerWheelAction({
            type: "system_action",
            actionId: delta > 0 ? "desktop_right" : "desktop_left",
          });
          return;
        }

        const nextVol = Math.max(0, Math.min(100, audioRef.current.volume + step));
        setAudio((prev) => ({ ...prev, volume: nextVol }));
        wheelBridge.setSystemVolume(nextVol);
        // No sound on a thumb-wheel volume step (Kaona Kit: never a sound on scrolling or on the volume).
      }),

      // Keyboard Shortcuts inside Wheel (Space / '/' OmniSearch, E EditWheel, Backspace Parent, 1-9, Arrows, Tab, Enter, Escape)
      wheelBridge.onEvent<{ key: string }>("overlay:wheelKey", ({ key }) => {
        if (key === "Escape") {
          if (wheelEditModeRef.current) {
            toggleWheelEditMode(false);
            return;
          }
          closeAll();
          return;
        }
        const sess = sessionRef.current;
        if (!sess) return;

        if (key === "Backspace") {
          if (!popSubWheel()) {
            closeAll();
          }
          return;
        }

        if (key === "EditWheel") {
          toggleWheelEditMode();
          return;
        }

        if (key === "OmniSearch") {
          openOmniSearch();
          return;
        }

        if (omniOpenRef.current || wheelEditModeRef.current) return;

        if (key === "LockWheel") {
          if (revealTimerRef.current !== null) {
            window.clearTimeout(revealTimerRef.current);
            revealTimerRef.current = null;
          }
          setIsVisible(true);
          lockedRef.current = true;
          setIsLocked(true);
          haptics.pushPastBloom();
          wheelBridge.setOverlayInteractive(true, false);
          return;
        }

        const rMode = configRef.current?.settings.wheelRingMode || "paged_single";
        const activeRing = forcedRingRef.current || hitRef.current?.activeRing || 1;
        const topSub =
          subWheelStackRef.current.length > 0
            ? subWheelStackRef.current[subWheelStackRef.current.length - 1]
            : null;
        const eff = resolveEffectiveRings(sess, rMode, activeRing, {
          dropMode: dropModeRef.current,
          dropSlices: dropSlicesRef.current,
          magicRingActive: magicRingActiveRef.current,
          magicSlices: magicSelectionHintRef.current?.slices,
          subWheelTop: topSub,
        });
        const slices =
          rMode === "dual" && activeRing === 2 && eff.ring2.length > 0 ? eff.ring2 : eff.ring1;

        if (/^[1-9]$/.test(key)) {
          const idx = parseInt(key, 10) - 1;
          if (slices[idx]) {
            const act =
              dropModeRef.current &&
              slices[idx].action.type === "drop_file_action" &&
              draggedFilesRef.current.length > 0
                ? { ...slices[idx].action, filePaths: draggedFilesRef.current }
                : slices[idx].action;
            triggerWheelAction(act, undefined, {
              slice: slices[idx],
              ring: activeRing,
              sliceIndex: idx,
            });
          }
          return;
        }

        if (key === "Tab") {
          if (!dropModeRef.current && magicSelectionHintRef.current?.slices?.length) {
            const nextMagic = !magicRingActiveRef.current;
            magicRingActiveRef.current = nextMagic;
            setMagicRingActive(nextMagic);
            bloomedRing1Ref.current = null;
            setBloomedRing1Slice(null);
            haptics.pushPastBloom();
            computeAndApplyHit(
              sess,
              relOffsetRef.current.dx,
              relOffsetRef.current.dy,
              activeRing,
              null,
              null
            );
            return;
          }
          if (!dropModeRef.current) {
            wheelBridge.captureActiveSelection().then((captured) => {
              if (captured?.slices && captured.slices.length > 0 && sessionRef.current) {
                magicSelectionHintRef.current = captured;
                setMagicSelectionHint(captured);
                magicRingActiveRef.current = true;
                setMagicRingActive(true);
                bloomedRing1Ref.current = null;
                setBloomedRing1Slice(null);
                haptics.pushPastBloom();
                computeAndApplyHit(
                  sessionRef.current,
                  relOffsetRef.current.dx,
                  relOffsetRef.current.dy,
                  forcedRingRef.current ?? 1,
                  null,
                  null
                );
                return;
              }
              if (sess.ring2.length > 0 && rMode !== "single") {
                const nextR: 1 | 2 = activeRing === 1 ? 2 : 1;
                forcedRingRef.current = nextR;
                setForcedRing(nextR);
                bloomedRing1Ref.current = null;
                setBloomedRing1Slice(null);
                haptics.sliceTick(0, nextR);
              }
            });
            return;
          }
          if (sess.ring2.length > 0 && rMode !== "single") {
            const nextR: 1 | 2 = activeRing === 1 ? 2 : 1;
            forcedRingRef.current = nextR;
            setForcedRing(nextR);
            bloomedRing1Ref.current = null;
            setBloomedRing1Slice(null);
            haptics.sliceTick(0, nextR);
          }
          return;
        }

        if (key === "ArrowRight" || key === "ArrowDown" || key === "ArrowLeft" || key === "ArrowUp") {
          if (slices.length === 0) return;
          const curIdx = hitRef.current?.sliceIndex ?? -1;
          const dir = key === "ArrowRight" || key === "ArrowDown" ? 1 : -1;
          const nextIdx = curIdx < 0 ? 0 : (curIdx + dir + slices.length) % slices.length;
          const angle = sliceCenterAngleDeg(nextIdx, slices.length);
          const r = rMode === "dual" && activeRing === 2 ? 205 : 120;
          const pt = polarToCartesian(0, 0, r, angle);
          relOffsetRef.current = { dx: pt.x, dy: pt.y };
          setRelOffset({ dx: pt.x, dy: pt.y });
          computeAndApplyHit(sess, pt.x, pt.y, activeRing, null, null);
          return;
        }

        if (key === "Enter" && hitRef.current?.slice) {
          triggerWheelAction(hitRef.current.slice.action, undefined, {
            slice: hitRef.current.slice,
            ring: hitRef.current.activeRing,
            sliceIndex: hitRef.current.sliceIndex,
          });
        }
      }),

      wheelBridge.onEvent("overlay:cancel", () => closeAll()),
      wheelBridge.onEvent<{ summary: string }>("selection:stats", (stats) => {
        if (!stats?.summary) return;
        setFlickBadge({
          label: stats.summary,
          icon: "Hash",
          x: window.innerWidth / 2,
          y: 90,
        });
        setTimeout(() => setFlickBadge(null), 2400);
      }),
      wheelBridge.onEvent<boolean>("system:keepAwake", (awake) => {
        setFlickBadge({
          label: awake ? "Keep-Awake ON" : "Keep-Awake OFF",
          icon: "Zap",
          x: window.innerWidth / 2,
          y: 90,
        });
        setTimeout(() => setFlickBadge(null), 1800);
      }),
      wheelBridge.onEvent<{ action: string; running: boolean; brightness: number }>(
        "sunset:state",
        (st) => {
          if (!st) return;
          setBrightness(st.brightness);
          const msg =
            st.action === "toggle"
              ? st.running
                ? `SunsetScreen ON · ${st.brightness}%`
                : "SunsetScreen OFF"
              : st.action === "cinema_dimmer"
              ? `Cinema Focus · ${st.brightness}%`
              : `SunsetScreen · ${st.brightness}%`;
          setFlickBadge({
            label: msg,
            icon: "Sun",
            x: window.innerWidth / 2,
            y: 90,
          });
          setTimeout(() => setFlickBadge(null), 1700);
        }
      ),
      wheelBridge.onEvent<{
        tool: BuiltinToolId;
        roadmapTarget?: string;
        autoDictate?: boolean;
        initialText?: string;
        qrText?: string;
        qrSubtitle?: string;
      }>("overlay:openTool", (payload) => {
        if (!payload?.tool) return;
        sessionRef.current = null;
        omniOpenRef.current = false;
        setSession(null);
        setOmniOpen(false);
        setIsLocked(true);
        lockedRef.current = true;
        setInitialRoadmapTarget(payload.roadmapTarget);
        setInitialAutoDictate(Boolean(payload.autoDictate));
        setInitialRoadmapText(payload.initialText);
        setInitialQrText(payload.qrText);
        setInitialQrSubtitle(payload.qrSubtitle);
        setActiveBuiltinTool(payload.tool);
        wheelBridge.setOverlayInteractive(
          true,
          payload.tool !== "snapper" && payload.tool !== "timer"
        );
      }),
    ];

    return () => unsubs.forEach((u) => u());
  }, [
    clearDwellTimer,
    closeAll,
    computeAndApplyHit,
    handleMediaTransport,
    openOmniSearch,
    popSubWheel,
    toggleWheelEditMode,
    triggerWheelAction,
  ]);

  // DOM Keyboard handling when wheel is in interactive Quick-Edit mode or recording a shortcut
  useEffect(() => {
    if (!isLocked) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (qeRecordingKeys && quickEditTarget) {
        e.preventDefault();
        e.stopPropagation();
        if (e.key === "Escape") {
          setQeRecordingKeys(false);
          return;
        }
        const modNames = ["Control", "Shift", "Alt", "Meta"];
        if (modNames.includes(e.key)) return;
        const combo: string[] = [];
        if (e.ctrlKey) combo.push("Ctrl");
        if (e.altKey) combo.push("Alt");
        if (e.shiftKey) combo.push("Shift");
        if (e.metaKey) combo.push("Win");
        const mainKey =
          e.key === " "
            ? "Space"
            : e.key.length === 1
            ? e.key.toUpperCase()
            : e.key;
        combo.push(mainKey);
        updateLiveSlice(quickEditTarget, {
          action: { type: "shortcut", keys: combo },
          subtitle: combo.join(" + "),
        });
        setQeRecordingKeys(false);
        haptics.confirmFire();
        return;
      }

      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea") {
        if (e.key === "Escape") {
          (e.target as HTMLElement).blur();
        }
        return;
      }

      if (e.key === "Escape") {
        e.preventDefault();
        if (wheelEditMode) {
          toggleWheelEditMode(false);
        } else {
          closeAll();
        }
      } else if (e.key === "Backspace" && !omniOpen) {
        e.preventDefault();
        if (!popSubWheel() && !wheelEditMode) {
          closeAll();
        }
      } else if ((e.key === "e" || e.key === "E") && !omniOpen && !e.ctrlKey && !e.metaKey) {
        e.preventDefault();
        toggleWheelEditMode();
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    isLocked,
    qeRecordingKeys,
    quickEditTarget,
    wheelEditMode,
    omniOpen,
    updateLiveSlice,
    toggleWheelEditMode,
    popSubWheel,
    closeAll,
  ]);

  // Omni-Wheel Command Bar Results (150+ actions, open windows, math, kill port, roadmap notes)
  const omniCandidates = useMemo<OmniCandidate[]>(() => {
    if (!omniOpen) return [];
    const q = omniQuery.trim();
    const out: OmniCandidate[] = [];

    // 1. Quick Remote Note: "note: ..." or "b2: ..."
    const note1Match = q.match(/^(?:note|b1|board1)\s*:\s*(.+)$/i);
    const note2Match = q.match(/^(?:b2|board2)\s*:\s*(.+)$/i);
    if (note1Match && note1Match[1].trim()) {
      const text = note1Match[1].trim();
      out.push({
        id: "omni_remote_b1",
        label: `Add Note (Board #1): "${text}"`,
        subtitle: "Remote Notes · Board #1",
        icon: "Compass",
        run: async () => {
          closeAll();
          await wheelBridge.addRoadmapNote({ target: "board1", folder: "Notes", text });
        },
      });
    }
    if (note2Match && note2Match[1].trim()) {
      const text = note2Match[1].trim();
      out.push({
        id: "omni_remote_b2",
        label: `Add Note (Board #2): "${text}"`,
        subtitle: "Remote Notes · Board #2",
        icon: "Sparkles",
        run: async () => {
          closeAll();
          await wheelBridge.addRoadmapNote({ target: "board2", folder: "Notes", text });
        },
      });
    }

    // 2. Quick Port Killer: "kill 5173" or ":5173"
    const killMatch = q.match(/^(?:kill\s+|:)(\d{2,5})$/i);
    if (killMatch) {
      const portNum = Number(killMatch[1]);
      out.push({
        id: `omni_kill_${portNum}`,
        label: `Kill Process on Port :${portNum}`,
        subtitle: "Dev Network · Instant Terminate",
        icon: "TerminalSquare",
        run: async () => {
          closeAll();
          const net = await wheelBridge.listLocalPorts();
          const entry = net.ports.find((p) => p.port === portNum);
          if (entry) {
            await wheelBridge.killPortProcess(entry.pid);
          }
        },
      });
    }

    // 3. Inline Math Evaluator
    if (q.length >= 2 && /[+\-*/^()]/.test(q)) {
      const mathRes = safeEvaluateMath(q);
      if (mathRes !== null && mathRes !== q) {
        out.push({
          id: "omni_math",
          label: `= ${mathRes}`,
          subtitle: "Copy result to clipboard",
          icon: "Calculator",
          run: () => {
            navigator.clipboard?.writeText(mathRes).catch(() => {});
            haptics.confirmFire();
            closeAll();
          },
        });
      }
    }

    // 4. Open Windows from hydrated sub-fans
    const openWinItems =
      session?.ring1
        .flatMap((s) => (s.pushPast?.mode === "sub_fan" ? s.pushPast.items : []))
        .filter((it) => it.action.type === "focus_window") || [];

    const tokens = q.toLowerCase().split(/\s+/).filter(Boolean);
    const matchAll = (haystack: string) => {
      if (tokens.length === 0) return true;
      const low = haystack.toLowerCase();
      return tokens.every((tk) => low.includes(tk));
    };

    for (const winIt of openWinItems) {
      if (matchAll(`${winIt.label} window switch focus`)) {
        out.push({
          id: `win_${winIt.id}`,
          label: winIt.label,
          subtitle: "Focus Open Window",
          icon: winIt.icon || "AppWindow",
          customIconUrl: winIt.customIconUrl,
          run: () => triggerWheelAction(winIt.action),
        });
      }
    }

    // 5. Action Catalog (150+ commands)
    for (const item of ACTION_CATALOG) {
      if (
        matchAll(
          `${item.label} ${trText(locale, item.label)} ${item.subtitle} ${item.description} ${item.keywords.join(" ")}`
        )
      ) {
        out.push({
          id: `cat_${item.id}`,
          label: trText(locale, item.label),
          subtitle: item.subtitle,
          icon: item.icon,
          run: () => triggerWheelAction(item.action),
        });
      }
      if (out.length >= 16) break;
    }

    // 6. Macros
    for (const m of config?.macros || []) {
      if (matchAll(`${m.name} ${m.description || ""} macro`)) {
        out.push({
          id: `mac_${m.id}`,
          label: m.name,
          subtitle: "Studio Macro",
          icon: "Zap",
          run: () => triggerWheelAction({ type: "macro", macroId: m.id }),
        });
      }
    }

    return out.slice(0, 12);
  }, [omniOpen, omniQuery, session, config?.macros, locale, closeAll, triggerWheelAction]);

  const handleSnippetsSave = useCallback(
    (nextSnippets: QuickSnippetItem[]) => {
      if (!configRef.current) return;
      const updated = { ...configRef.current, snippets: nextSnippets };
      setConfig(updated);
      configRef.current = updated;
      wheelBridge.saveConfig(updated);
    },
    []
  );

  const scale = config?.settings.wheelScale || 1.0;
  const skin: WheelSkinId = config?.settings.wheelSkin || "kaona_glass";
  const ringMode: WheelRingMode = config?.settings.wheelRingMode || "paged_single";

  const activeSubWheel =
    subWheelStack.length > 0 ? subWheelStack[subWheelStack.length - 1] : null;

  const effRings = useMemo(() => {
    if (!session) {
      return {
        ring1: [],
        ring2: [],
        forcedRingForHit: null as 1 | 2 | null,
        isPagedPage2: false,
        specialMode: null as "drop" | "magic" | "sub_wheel" | null,
      };
    }
    return resolveEffectiveRings(session, ringMode, forcedRing, {
      dropMode,
      dropSlices,
      magicRingActive,
      magicSlices: magicSelectionHint?.slices,
      subWheelTop: activeSubWheel,
    });
  }, [
    session,
    ringMode,
    forcedRing,
    dropMode,
    dropSlices,
    magicRingActive,
    magicSelectionHint,
    activeSubWheel,
  ]);

  const hit = useMemo<RadialHitResult | null>(() => {
    if (!session) return null;
    return resolveRadialHit({
      dx: relOffset.dx,
      dy: relOffset.dy,
      ring1: effRings.ring1,
      ring2: effRings.ring2,
      scale,
      skin,
      forcedRing: effRings.forcedRingForHit,
      lockedPushPast,
      bloomedRing1Slice,
    });
  }, [session, relOffset, effRings, scale, skin, lockedPushPast, bloomedRing1Slice]);

  const formatMmSs = (sec: number) => {
    const m = Math.floor(sec / 60);
    const s = sec % 60;
    return `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  };

  // 1. If a built-in tool popup is open in overlay mode
  if (activeBuiltinTool) {
    return (
      <div
        className="fixed inset-0 flex items-center justify-center bg-black/25"
        onMouseDown={() => closeAll()}
      >
        <div onMouseDown={(e) => e.stopPropagation()}>
          <MiniToolsModal
            activeTool={activeBuiltinTool}
            onSelectTool={(tl) => setActiveBuiltinTool(tl)}
            onClose={closeAll}
            clipboard={clipboard}
            scratchpadContent={scratchpad}
            onScratchpadChange={(v) => setScratchpad(v)}
            snippets={config?.snippets}
            onSnippetsChange={handleSnippetsSave}
            isOverlayMode={true}
            locale={locale}
            initialRoadmapTarget={initialRoadmapTarget}
            initialAutoDictate={initialAutoDictate}
            initialRoadmapText={initialRoadmapText}
            initialQrText={initialQrText}
            initialQrSubtitle={initialQrSubtitle}
          />
        </div>
      </div>
    );
  }

  // 2. If Omni-Wheel Spotlight Bar is open
  if (omniOpen) {
    const safeIdx = Math.min(omniSelectedIdx, Math.max(0, omniCandidates.length - 1));
    return (
      <div
        className="fixed inset-0 flex items-start justify-center pt-[16vh] bg-black/30"
        onMouseDown={() => closeAll()}
      >
        <div
          className="w-[560px] k-card-elevated overflow-hidden shadow-2xl animate-wheel-bloom"
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center gap-2.5 px-4 py-3 border-b border-[var(--k-line)]">
            <KaonaIcon name="Search" size={16} className="text-[var(--k-accent)] shrink-0" />
            <input
              ref={omniInputRef}
              type="text"
              value={omniQuery}
              onChange={(e) => {
                setOmniQuery(e.target.value);
                setOmniSelectedIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.preventDefault();
                  closeAll();
                } else if (e.key === "ArrowDown") {
                  e.preventDefault();
                  setOmniSelectedIdx((i) =>
                    omniCandidates.length ? (i + 1) % omniCandidates.length : 0
                  );
                } else if (e.key === "ArrowUp") {
                  e.preventDefault();
                  setOmniSelectedIdx((i) =>
                    omniCandidates.length
                      ? (i - 1 + omniCandidates.length) % omniCandidates.length
                      : 0
                  );
                } else if (e.key === "Enter" && omniCandidates[safeIdx]) {
                  e.preventDefault();
                  omniCandidates[safeIdx].run();
                }
              }}
              placeholder={t(locale, "overlay.searchPlaceholder")}
              className="flex-1 bg-transparent text-xs text-[var(--k-fg)] placeholder:text-[var(--k-dim)] focus:outline-none"
            />
            <button
              type="button"
              onClick={closeAll}
              className="p-1 rounded-lg text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer"
            >
              <KaonaIcon name="X" size={14} />
            </button>
          </div>

          <div className="max-h-[340px] overflow-y-auto p-2 space-y-1">
            {omniCandidates.length === 0 ? (
              <div className="py-8 text-center text-xs text-[var(--k-dim)]">
                {t(locale, "overlay.searchEmpty")}
              </div>
            ) : (
              omniCandidates.map((cand, idx) => {
                const selected = idx === safeIdx;
                return (
                  <button
                    key={cand.id}
                    type="button"
                    onMouseEnter={() => setOmniSelectedIdx(idx)}
                    onClick={() => cand.run()}
                    className={`w-full flex items-center justify-between gap-3 px-3 py-2 rounded-xl text-left cursor-pointer transition ${
                      selected
                        ? "bg-[var(--k-panel-2)] border border-[var(--k-accent)] text-[var(--k-fg)]"
                        : "hover:bg-[var(--k-panel)] border border-transparent text-[var(--k-muted)]"
                    }`}
                  >
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="w-7 h-7 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] flex items-center justify-center shrink-0">
                        {safeIconSrc(cand.customIconUrl) ? (
                          <img src={safeIconSrc(cand.customIconUrl)} alt="" className="w-4 h-4 object-contain" />
                        ) : (
                          <KaonaIcon
                            name={cand.icon}
                            size={14}
                            className="text-[var(--k-accent)]"
                          />
                        )}
                      </div>
                      <span className="text-xs font-medium text-[var(--k-fg)] truncate">
                        {cand.label}
                      </span>
                    </div>
                    <span className="text-[10px] font-mono text-[var(--k-dim)] shrink-0">
                      {cand.subtitle}
                    </span>
                  </button>
                );
              })
            )}
          </div>
        </div>
      </div>
    );
  }

  // 3. Brief Flick / Single-Tap / System Toast Micro-Badge & s7·d4 Shortcut HUD
  if (!session && (flickBadge || shortcutHud)) {
    return (
      <div className="fixed inset-0 pointer-events-none">
        {flickBadge && (
          <div
            className="fixed -translate-x-1/2 -translate-y-1/2 px-3 py-1.5 rounded-full bg-[var(--k-wheel-hub)] border border-[var(--k-accent)] text-xs font-medium text-[var(--k-accent)] shadow-lg flex items-center gap-1.5"
            style={{ left: flickBadge.x, top: flickBadge.y }}
          >
            <KaonaIcon name={flickBadge.icon || "Zap"} size={12} />
            <span>{flickBadge.label}</span>
          </div>
        )}
        {shortcutHud && (
          <div
            key={shortcutHud.seq}
            data-kaona-gesture="s7-d4"
            className="k-key-hud fixed left-1/2 top-1/2 px-4 py-2 rounded-2xl bg-[var(--k-wheel-hub)] border border-[var(--k-line-strong)] text-sm font-mono font-semibold text-[var(--k-fg)] shadow-2xl"
          >
            {shortcutHud.keys}
          </div>
        )}
      </div>
    );
  }

  if (!session || !isVisible) return null;

  const hasRing2 = effRings.ring2.length > 0;
  const radii = getRadii(scale, hasRing2, skin);
  const outerWheelRadius = hasRing2 ? radii.ring2Outer : radii.ring1Outer;
  const svgSize = radii.pushPastOuter * 2 + 80;
  const svgHalf = svgSize / 2;

  // Show Push-Past Sub-Fan or Arc Slider either when cursor is in push_past OR when Ring 1 Dwell-to-Bloom just bloomed!
  const bloomedPreviewSlice =
    bloomedRing1Slice !== null && effRings.ring1[bloomedRing1Slice]?.pushPast
      ? effRings.ring1[bloomedRing1Slice]
      : null;

  const activePushSlice =
    hit?.zone === "push_past" && hit.slice?.pushPast
      ? hit.slice
      : bloomedPreviewSlice;

  const activePushAngle =
    hit?.zone === "push_past" && hit.slice?.pushPast
      ? sliceCenterAngleDeg(
          hit.sliceIndex,
          hit.activeRing === 2 ? effRings.ring2.length : effRings.ring1.length
        )
      : bloomedRing1Slice !== null
      ? sliceCenterAngleDeg(bloomedRing1Slice, effRings.ring1.length)
      : 0;

  const effRing1Logical: 1 | 2 = effRings.isPagedPage2 ? 2 : 1;

  const selectedRing1Idx =
    wheelEditMode && quickEditTarget && quickEditTarget.ring === effRing1Logical
      ? quickEditTarget.sliceIndex
      : hit &&
        hit.activeRing === 1 &&
        hit.sliceIndex >= 0 &&
        (hit.zone === "ring1" || hit.zone === "push_past")
      ? hit.sliceIndex
      : bloomedRing1Slice !== null
      ? bloomedRing1Slice
      : -1;

  const selectedRing2Idx =
    wheelEditMode && quickEditTarget && quickEditTarget.ring === 2 && !effRings.isPagedPage2
      ? quickEditTarget.sliceIndex
      : hit &&
        hit.activeRing === 2 &&
        hit.sliceIndex >= 0 &&
        (hit.zone === "ring2" || hit.zone === "push_past")
      ? hit.sliceIndex
      : -1;

  const hubCompact = skin === "compact_zen";

  const draggedSummaryLabel = (() => {
    if (draggedFiles.length === 0) {
      return tp(locale, "shelf.dropZoneTitle");
    }
    const firstBase = draggedFiles[0].split(/[\\/]/).pop() || draggedFiles[0];
    if (draggedFiles.length === 1) return firstBase;
    return `${firstBase} +${draggedFiles.length - 1}`;
  })();

  // Resolve currently targeted slice in Quick-Edit mode
  const quickEditSlice: WheelSlice | null = (() => {
    if (!wheelEditMode || !quickEditTarget) return null;
    if (quickEditTarget.subWheelSliceId && activeSubWheel) {
      return activeSubWheel.slices[quickEditTarget.sliceIndex] || null;
    }
    if (quickEditTarget.ring === 2 && !effRings.isPagedPage2) {
      return effRings.ring2[quickEditTarget.sliceIndex] || null;
    }
    return effRings.ring1[quickEditTarget.sliceIndex] || null;
  })();

  const quickEditOnLeft = session.centerX + outerWheelRadius + 320 > window.innerWidth;
  const quickEditLeftPx = quickEditOnLeft
    ? Math.max(14, session.centerX - outerWheelRadius - 306)
    : Math.min(window.innerWidth - 306, session.centerX + outerWheelRadius + 18);
  const quickEditTopPx = Math.max(
    18,
    Math.min(window.innerHeight - 440, session.centerY - 205)
  );

  const qeFilteredCatalog = qeSearch.trim()
    ? ACTION_CATALOG.filter((it) => {
        const q = qeSearch.trim().toLowerCase();
        return `${it.label} ${trText(locale, it.label)} ${it.subtitle} ${it.keywords.join(" ")}`
          .toLowerCase()
          .includes(q);
      }).slice(0, 12)
    : ACTION_CATALOG.slice(0, 8);

  const qeIconsToShow = qeSearch.trim()
    ? ICON_NAMES.filter((ic) => ic.toLowerCase().includes(qeSearch.trim().toLowerCase())).slice(
        0,
        18
      )
    : QUICK_EDIT_ICONS;

  return (
    <div
      className="fixed inset-0 overflow-hidden"
      style={{ pointerEvents: isLocked ? "auto" : "none" }}
      onMouseDown={() => {
        if (isLocked) closeAll();
      }}
      onContextMenu={(e) => {
        if (isLocked) e.preventDefault();
      }}
      onMouseMove={(e) => {
        if (isLocked && !wheelEditMode) {
          const dx = e.clientX - session.centerX;
          const dy = e.clientY - session.centerY;
          relOffsetRef.current = { dx, dy };
          setRelOffset({ dx, dy });
          computeAndApplyHit(
            session,
            dx,
            dy,
            forcedRing,
            lockedPushPast,
            bloomedRing1Ref.current
          );
        }
      }}
      onDragEnter={(e) => {
        if (config?.settings.dropToWheelEnabled === false) return;
        const types = Array.from(e.dataTransfer?.types || []);
        if (types.includes("Files")) {
          e.preventDefault();
          if (!dropModeRef.current) {
            dropModeRef.current = true;
            setDropMode(true);
            if (dropSlicesRef.current.length === 0) {
              wheelBridge.getDropSlicesForFiles(draggedFilesRef.current).then((slices) => {
                if (Array.isArray(slices) && slices.length > 0) {
                  dropSlicesRef.current = slices;
                  setDropSlices(slices);
                }
              });
            }
          }
        }
      }}
      onDragOver={(e) => {
        if (config?.settings.dropToWheelEnabled === false) return;
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = "copy";
        }
        const dx = e.clientX - session.centerX;
        const dy = e.clientY - session.centerY;
        relOffsetRef.current = { dx, dy };
        setRelOffset({ dx, dy });
        computeAndApplyHit(
          session,
          dx,
          dy,
          forcedRing,
          lockedPushPast,
          bloomedRing1Ref.current
        );
      }}
      onDrop={(e) => {
        e.preventDefault();
        e.stopPropagation();
        const rawFiles = Array.from(e.dataTransfer?.files || []);
        const electronPaths =
          rawFiles.length > 0 ? wheelBridge.getPathsForDroppedFiles(rawFiles) : [];
        const resolvedFiles =
          electronPaths.length > 0 ? electronPaths : draggedFilesRef.current;

        const dx = e.clientX - session.centerX;
        const dy = e.clientY - session.centerY;
        const dropHit = resolveRadialHit({
          dx,
          dy,
          ring1: effRings.ring1,
          ring2: effRings.ring2,
          scale,
          skin,
          forcedRing: effRings.forcedRingForHit,
          lockedPushPast,
          bloomedRing1Slice,
        });

        if (dropHit && dropHit.zone !== "hub" && dropHit.slice) {
          const baseAction = dropHit.slice.action;
          const finalAction: WheelAction =
            baseAction.type === "drop_file_action" && resolvedFiles.length > 0
              ? { ...baseAction, filePaths: resolvedFiles }
              : baseAction;
          triggerWheelAction(finalAction);
          return;
        }

        if (dropHit && dropHit.zone === "hub" && resolvedFiles.length > 0) {
          triggerWheelAction({
            type: "drop_file_action",
            operation: "drop_shelf",
            filePaths: resolvedFiles,
          });
          return;
        }

        closeAll();
      }}
    >
      {/* Centered Radial Assembly at Clamped (centerX, centerY) */}
      <div
        className="fixed animate-wheel-bloom"
        style={{
          left: session.centerX - svgHalf,
          top: session.centerY - svgHalf,
          width: svgSize,
          height: svgSize,
        }}
        onMouseDown={(e) => e.stopPropagation()}
      >
        <svg width={svgSize} height={svgSize} className="overflow-visible select-none">
          {/* Outer Ambient Halo Ring (omitted on Floating Pills skin for true levitating capsules) */}
          {skin !== "floating_pills" && (
            <circle
              cx={svgHalf}
              cy={svgHalf}
              r={outerWheelRadius + 6}
              fill="var(--k-wheel-bg)"
              stroke={
                dropMode || wheelEditMode
                  ? "var(--k-accent)"
                  : skin === "soft_aura"
                  ? "none"
                  : "var(--k-line-strong)"
              }
              strokeWidth={dropMode || wheelEditMode ? 1.5 : 1}
              strokeDasharray={dropMode || wheelEditMode ? "6 4" : undefined}
            />
          )}

          {/* ─── RING 1 (SKINNED CONTEXTUAL / SUB-WHEEL / DROP2WHEEL / MAGIC RING / PAGED RING) ─── */}
          {renderStyledWheelRing({
            slices: effRings.ring1,
            cx: svgHalf,
            cy: svgHalf,
            innerR: radii.ring1Inner,
            outerR: radii.ring1Outer,
            skin,
            locale,
            isOuterRing: false,
            sizeScale: scale,
            selectedIdx: selectedRing1Idx,
            bloomedIdx: wheelEditMode ? null : bloomedRing1Slice,
            dragSourceIdx:
              wheelEditMode && dragSource?.ring === effRing1Logical ? dragSource.idx : null,
            dragTargetIdx:
              wheelEditMode && dragSource?.ring === effRing1Logical ? dragTargetIdx : null,
            interactiveCursor: isLocked || wheelEditMode,
            onSlicePointerDown: (_slice, idx, ev) => {
              if (!wheelEditMode || ev.button !== 0) return;
              ev.stopPropagation();
              setDragSource({ ring: effRing1Logical, idx });
              setDragTargetIdx(idx);
            },
            onSlicePointerEnter: (_slice, idx) => {
              if (wheelEditMode && dragSource?.ring === effRing1Logical) {
                setDragTargetIdx(idx);
              }
            },
            onSlicePointerUp: (_slice, idx, ev) => {
              if (!wheelEditMode) return;
              ev.stopPropagation();
              if (dragSource && dragSource.ring === effRing1Logical && dragSource.idx !== idx) {
                swapLiveSlices(effRing1Logical, dragSource.idx, idx);
                setQuickEditTarget({
                  ring: effRing1Logical,
                  sliceIndex: idx,
                  subWheelSliceId: activeSubWheel?.sliceId,
                });
              } else {
                setQuickEditTarget({
                  ring: effRing1Logical,
                  sliceIndex: idx,
                  subWheelSliceId: activeSubWheel?.sliceId,
                });
              }
              setDragSource(null);
              setDragTargetIdx(null);
            },
            onSliceContextMenu: (_slice, idx) => {
              if (!isLocked) return;
              toggleWheelEditMode(true);
              setQuickEditTarget({
                ring: effRing1Logical,
                sliceIndex: idx,
                subWheelSliceId: activeSubWheel?.sliceId,
              });
            },
            onSliceClick: (slice, idx) => {
              if (!isLocked) return;
              if (wheelEditMode) {
                setQuickEditTarget({
                  ring: effRing1Logical,
                  sliceIndex: idx,
                  subWheelSliceId: activeSubWheel?.sliceId,
                });
                return;
              }
              const act =
                dropMode &&
                slice.action.type === "drop_file_action" &&
                draggedFiles.length > 0
                  ? { ...slice.action, filePaths: draggedFiles }
                  : slice.action;
              triggerWheelAction(act, undefined, {
                slice,
                ring: effRing1Logical,
                sliceIndex: idx,
              });
            },
          })}

          {/* ─── RING 2 (SKINNED OUTER CONCENTRIC RING IN DUAL MODE) ─── */}
          {hasRing2 &&
            renderStyledWheelRing({
              slices: effRings.ring2,
              cx: svgHalf,
              cy: svgHalf,
              innerR: radii.ring2Inner,
              outerR: radii.ring2Outer,
              skin,
              locale,
              isOuterRing: true,
              dimmed: bloomedRing1Slice !== null && !wheelEditMode,
              sizeScale: scale,
              selectedIdx: selectedRing2Idx,
              dragSourceIdx: wheelEditMode && dragSource?.ring === 2 ? dragSource.idx : null,
              dragTargetIdx: wheelEditMode && dragSource?.ring === 2 ? dragTargetIdx : null,
              interactiveCursor: isLocked || wheelEditMode,
              onSlicePointerDown: (_slice, idx, ev) => {
                if (!wheelEditMode || ev.button !== 0) return;
                ev.stopPropagation();
                setDragSource({ ring: 2, idx });
                setDragTargetIdx(idx);
              },
              onSlicePointerEnter: (_slice, idx) => {
                if (wheelEditMode && dragSource?.ring === 2) {
                  setDragTargetIdx(idx);
                }
              },
              onSlicePointerUp: (_slice, idx, ev) => {
                if (!wheelEditMode) return;
                ev.stopPropagation();
                if (dragSource && dragSource.ring === 2 && dragSource.idx !== idx) {
                  swapLiveSlices(2, dragSource.idx, idx);
                  setQuickEditTarget({ ring: 2, sliceIndex: idx });
                } else {
                  setQuickEditTarget({ ring: 2, sliceIndex: idx });
                }
                setDragSource(null);
                setDragTargetIdx(null);
              },
              onSliceContextMenu: (_slice, idx) => {
                if (!isLocked) return;
                toggleWheelEditMode(true);
                setQuickEditTarget({ ring: 2, sliceIndex: idx });
              },
              onSliceClick: (slice, idx) => {
                if (!isLocked) return;
                if (wheelEditMode) {
                  setQuickEditTarget({ ring: 2, sliceIndex: idx });
                  return;
                }
                triggerWheelAction(slice.action, undefined, {
                  slice,
                  ring: 2,
                  sliceIndex: idx,
                });
              },
            })}

          {/* ─── PUSH-PAST BLOOM: SUB-FAN ─── */}
          {!wheelEditMode &&
            activePushSlice?.pushPast?.mode === "sub_fan" &&
            (() => {
              const items = activePushSlice.pushPast.items;
              const totalSpan = Math.min(130, items.length * 26);
              const startBase = activePushAngle - totalSpan / 2;
              const itemStep = totalSpan / Math.max(1, items.length);
              const fanInner = (hasRing2 ? radii.ring2Outer : radii.ring1Outer) + 10;
              const fanOuter = fanInner + 58;

              return items.map((sub, sIdx) => {
                const sStart = startBase + sIdx * itemStep;
                const sEnd = sStart + itemStep;
                const sMid = sStart + itemStep * 0.5;
                const subHovered = hit?.zone === "push_past" && hit?.subSliceIndex === sIdx;
                const subPath = describeAnnularSector(
                  svgHalf,
                  svgHalf,
                  fanInner,
                  subHovered ? fanOuter + 4 : fanOuter,
                  sStart,
                  sEnd,
                  1.5
                );
                const subPos = polarToCartesian(svgHalf, svgHalf, (fanInner + fanOuter) * 0.5, sMid);

                return (
                  <g
                    key={sub.id}
                    className={isLocked ? "cursor-pointer" : ""}
                    onClick={() => {
                      if (isLocked) triggerWheelAction(sub.action);
                    }}
                  >
                    <path
                      d={subPath}
                      fill={subHovered ? "var(--k-wheel-slice-hover)" : "var(--k-wheel-hub)"}
                      stroke={subHovered ? "var(--k-accent)" : "var(--k-line-strong)"}
                      strokeWidth={subHovered ? 1.6 : 1}
                    />
                    <foreignObject
                      x={subPos.x - 36}
                      y={subPos.y - 20}
                      width={72}
                      height={40}
                      className="pointer-events-none"
                    >
                      <div className="w-full h-full flex flex-col items-center justify-center text-center">
                        <div className={subHovered ? "text-[var(--k-accent)]" : "text-[var(--k-fg)]"}>
                          {safeIconSrc(sub.customIconUrl) ? (
                            <img src={safeIconSrc(sub.customIconUrl)} alt="" className="w-4 h-4 object-contain" />
                          ) : (
                            <KaonaIcon name={sub.icon} size={14} />
                          )}
                        </div>
                        <span className="mt-0.5 text-[9.5px] font-medium text-[var(--k-fg)] max-w-[68px] truncate">
                          {trText(locale, sub.label)}
                        </span>
                      </div>
                    </foreignObject>
                  </g>
                );
              });
            })()}

          {/* ─── PUSH-PAST BLOOM: REAL-TIME RADIAL ARC SLIDER ─── */}
          {!wheelEditMode &&
            activePushSlice?.pushPast?.mode === "arc_slider" &&
            (() => {
              const slider = activePushSlice.pushPast;
              const currentPct =
                slider.sliderKind === "volume"
                  ? audio.volume
                  : slider.sliderKind === "app_volume"
                  ? appVolumePct
                  : slider.sliderKind === "brightness"
                  ? brightness
                  : hit?.arcPercent ?? 50;

              const arcR = (hasRing2 ? radii.ring2Outer : radii.ring1Outer) + 34;
              const startA = activePushAngle - 58;
              const endA = activePushAngle + 58;
              const isBottomArc = activePushAngle > 110 && activePushAngle < 250;
              const valA = isBottomArc
                ? endA - (currentPct / 100) * 116
                : startA + (currentPct / 100) * 116;

              const bgTrack = describeArcStroke(svgHalf, svgHalf, arcR, startA, endA);
              const fgTrack = isBottomArc
                ? describeArcStroke(
                    svgHalf,
                    svgHalf,
                    arcR,
                    Math.min(endA - 0.5, valA),
                    endA
                  )
                : describeArcStroke(
                    svgHalf,
                    svgHalf,
                    arcR,
                    startA,
                    Math.max(startA + 0.5, valA)
                  );
              const knobPt = polarToCartesian(svgHalf, svgHalf, arcR, valA);

              return (
                <g>
                  <path
                    d={bgTrack}
                    fill="none"
                    stroke="var(--k-wheel-hub)"
                    strokeWidth={18}
                    strokeLinecap="round"
                  />
                  <path
                    d={bgTrack}
                    fill="none"
                    stroke="var(--k-line-strong)"
                    strokeWidth={6}
                    strokeLinecap="round"
                  />
                  <path
                    d={fgTrack}
                    fill="none"
                    stroke="var(--k-accent)"
                    strokeWidth={6}
                    strokeLinecap="round"
                  />
                  <circle
                    cx={knobPt.x}
                    cy={knobPt.y}
                    r={8}
                    fill="var(--k-fg)"
                    stroke="var(--k-accent)"
                    strokeWidth={2.5}
                  />
                </g>
              );
            })()}

          {/* s9·b5: Translucent Glass Pill Following Pointer / Active Sector */}
          {!wheelEditMode && hit && hit.zone !== "hub" && hit.sliceIndex >= 0 && (() => {
            const pillR = hit.activeRing === 2 && hasRing2 ? (radii.ring2Inner + radii.ring2Outer) * 0.5 : (radii.ring1Inner + radii.ring1Outer) * 0.5;
            const pillCount = hit.activeRing === 2 && hasRing2 ? effRings.ring2.length : effRings.ring1.length;
            const pillAngle = sliceCenterAngleDeg(hit.sliceIndex, Math.max(1, pillCount));
            const pillPt = polarToCartesian(svgHalf, svgHalf, pillR, pillAngle);
            return (
              <g
                data-kaona-gesture="s9-b5"
                className="k-wheel-follow-pill"
                style={{ transform: `translate3d(${pillPt.x}px, ${pillPt.y}px, 0)` }}
              >
                <rect
                  x={-34 * scale}
                  y={-20 * scale}
                  width={68 * scale}
                  height={40 * scale}
                  rx={12 * scale}
                  fill="var(--k-wheel-slice-hover)"
                  stroke="var(--k-accent)"
                  strokeOpacity={0.35}
                  strokeWidth={1}
                />
              </g>
            );
          })()}

          {/* Direction Pointer Ray from Hub Edge to Cursor */}
          {!wheelEditMode && hit && hit.zone !== "hub" && (
            <line
              x1={polarToCartesian(svgHalf, svgHalf, radii.hubRadius - 2, hit.angleDeg).x}
              y1={polarToCartesian(svgHalf, svgHalf, radii.hubRadius - 2, hit.angleDeg).y}
              x2={polarToCartesian(svgHalf, svgHalf, radii.hubRadius + 10, hit.angleDeg).x}
              y2={polarToCartesian(svgHalf, svgHalf, radii.hubRadius + 10, hit.angleDeg).y}
              stroke="var(--k-accent)"
              strokeWidth={2.2}
              strokeLinecap="round"
            />
          )}

          {/* Virtual Centered Pointer Dot when Wheel is clamped near screen edges or in a Sub-Wheel */}
          {!isLocked &&
            (activeSubWheel !== null ||
              Math.hypot(
                session.centerX - session.rawCursorX,
                session.centerY - session.rawCursorY
              ) > 4) && (
              <g className="pointer-events-none">
                <circle
                  cx={svgHalf + relOffset.dx}
                  cy={svgHalf + relOffset.dy}
                  r={7}
                  fill="rgba(42, 166, 160, 0.16)"
                />
                <circle
                  cx={svgHalf + relOffset.dx}
                  cy={svgHalf + relOffset.dy}
                  r={3.2}
                  fill="var(--k-accent)"
                  stroke="var(--k-fg)"
                  strokeWidth={1.2}
                />
              </g>
            )}
        </svg>

        {/* ─── DISCREET TOP OMNI-SEARCH + SUB-WHEEL BACK + MAGIC SELECTION + LIVE EDIT PILL BAR ─── */}
        <div
          className="absolute left-1/2 -translate-x-1/2 flex items-center gap-1.5 whitespace-nowrap"
          style={{
            top: svgHalf - outerWheelRadius - 36,
          }}
        >
          {activeSubWheel && (
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                popSubWheel();
              }}
              className="px-2.5 py-1 rounded-full border border-[var(--k-accent)]/60 hover:border-[var(--k-accent)] shadow-md flex items-center gap-1 text-[10px] font-medium text-[var(--k-accent)] transition cursor-pointer"
              style={{ backgroundColor: "var(--k-wheel-hub)" }}
              title="Backspace"
            >
              <KaonaIcon name="ArrowLeft" size={10} className="shrink-0" />
              <span>{tp(locale, "wheel.backToParent")}</span>
            </button>
          )}

          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              openOmniSearch();
            }}
            className="px-2.5 py-1 rounded-full border border-[var(--k-line)] hover:border-[var(--k-accent)] shadow-md flex items-center gap-1.5 text-[10px] text-[var(--k-dim)] hover:text-[var(--k-fg)] transition cursor-pointer"
            style={{ backgroundColor: "var(--k-wheel-hub)" }}
            title={t(locale, "overlay.omniPill")}
          >
            <KaonaIcon name="Search" size={10} className="text-[var(--k-accent)] shrink-0" />
            <span className="font-mono">{tp(locale, "wheel.spaceKey")}</span>
            {ringMode === "paged_single" && session.ring2.length > 0 && !activeSubWheel && (
              <span className="pl-1 border-l border-[var(--k-line)] text-[var(--k-accent)] font-mono">
                {effRings.isPagedPage2 ? "2/2" : "1/2"}
              </span>
            )}
          </button>

          {!dropMode && !activeSubWheel && (
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                if (magicSelectionHintRef.current?.slices?.length) {
                  const nextMagic = !magicRingActiveRef.current;
                  magicRingActiveRef.current = nextMagic;
                  setMagicRingActive(nextMagic);
                  haptics.pushPastBloom();
                  return;
                }
                wheelBridge.captureActiveSelection().then((captured) => {
                  if (captured?.slices && captured.slices.length > 0 && sessionRef.current) {
                    magicSelectionHintRef.current = captured;
                    setMagicSelectionHint(captured);
                    magicRingActiveRef.current = true;
                    setMagicRingActive(true);
                    bloomedRing1Ref.current = null;
                    setBloomedRing1Slice(null);
                    haptics.pushPastBloom();
                  }
                });
              }}
              className={`px-2 py-1 rounded-full border shadow-md flex items-center gap-1 text-[10px] transition cursor-pointer ${
                magicRingActive
                  ? "border-[var(--k-accent)] text-[var(--k-accent)]"
                  : "border-[var(--k-line)] hover:border-[var(--k-accent)] text-[var(--k-dim)] hover:text-[var(--k-fg)]"
              }`}
              style={{ backgroundColor: "var(--k-wheel-hub)" }}
              title={tp(locale, "wheel.captureSelectionHint")}
            >
              <KaonaIcon name="Sparkles" size={10} className="text-[var(--k-accent)] shrink-0" />
              <span className="font-mono">Tab</span>
            </button>
          )}

          {!dropMode && !magicRingActive && (
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                toggleWheelEditMode();
              }}
              className={`px-2.5 py-1 rounded-full border shadow-md flex items-center gap-1 text-[10px] transition cursor-pointer ${
                wheelEditMode
                  ? "border-[var(--k-accent)] text-[var(--k-accent)] font-semibold"
                  : "border-[var(--k-line)] hover:border-[var(--k-accent)] text-[var(--k-dim)] hover:text-[var(--k-fg)]"
              }`}
              style={{ backgroundColor: "var(--k-wheel-hub)" }}
              title={`${tp(locale, "wheel.editModeBtn")} (E)`}
            >
              <KaonaIcon name="Pencil" size={10} className="text-[var(--k-accent)] shrink-0" />
              <span>
                {wheelEditMode ? tp(locale, "wheel.editModeActive") : tp(locale, "wheel.editModeBtn")}
              </span>
            </button>
          )}
        </div>

        {/* ─── HUB CENTRAL VIVANT (Subtle Dimmed Album Cover + Clean Header + Centered Media Transport / Sub-Wheel Back) ─── */}
        <div
          className="absolute rounded-full overflow-hidden flex flex-col items-center justify-between px-2 py-2.5 text-center border border-[var(--k-line-strong)] shadow-xl"
          style={{
            left: svgHalf - radii.hubRadius,
            top: svgHalf - radii.hubRadius,
            width: radii.hubRadius * 2,
            height: radii.hubRadius * 2,
            backgroundColor: "var(--k-wheel-hub)",
          }}
        >
          {/* Minimalist Dimmed & Translucent Album Cover Background */}
          {config?.settings.albumCoverHubBg !== false &&
            media.hasSession &&
            Boolean(media.thumbnailDataUrl) && (
              <>
                <img
                  src={media.thumbnailDataUrl}
                  alt=""
                  className="absolute inset-0 w-full h-full object-cover pointer-events-none select-none transition-opacity duration-500"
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

          {/* Top Status Slot: Only shown for transient modes (Sub-Wheel, Edit, Drop2Wheel, Magic Ring, Pomodoro, Page 2) */}
          {activeSubWheel ? (
            <div className="relative z-10 flex items-center justify-center gap-1 pt-0.5 max-w-[92px]">
              <KaonaIcon
                name={activeSubWheel.icon || "FolderOpen"}
                size={9.5}
                className="text-[var(--k-accent)] shrink-0"
              />
              <span className="text-[9px] font-mono font-semibold text-[var(--k-accent)] truncate">
                {trText(locale, activeSubWheel.label)}
              </span>
            </div>
          ) : wheelEditMode ? (
            <div className="relative z-10 flex items-center justify-center gap-1 pt-0.5 max-w-[92px]">
              <KaonaIcon name="Pencil" size={9.5} className="text-[var(--k-accent)] shrink-0" />
              <span className="text-[9px] font-mono font-semibold text-[var(--k-accent)] truncate">
                {tp(locale, "wheel.editModeBtn")}
              </span>
            </div>
          ) : dropMode ? (
            <div className="relative z-10 flex items-center justify-center gap-1 pt-0.5 max-w-[88px]">
              <KaonaIcon name="FolderPlus" size={9.5} className="text-[var(--k-accent)] shrink-0" />
              <span className="text-[9px] font-mono font-semibold text-[var(--k-accent)] truncate">
                Drop2Wheel
              </span>
            </div>
          ) : magicRingActive ? (
            <div className="relative z-10 flex items-center justify-center gap-1 pt-0.5 max-w-[88px]">
              <KaonaIcon name="Sparkles" size={9.5} className="text-[var(--k-accent)] shrink-0" />
              <span className="text-[9px] font-mono font-semibold text-[var(--k-accent)] truncate">
                {tp(locale, "wheel.selectionBadge")}
              </span>
            </div>
          ) : pomodoro.running ? (
            <div className="relative z-10 flex items-center justify-center gap-1 pt-0.5 max-w-[82px]">
              <KaonaIcon name="Timer" size={10} className="text-[var(--k-accent)] shrink-0" />
              <span className="text-[9.5px] font-mono font-semibold text-[var(--k-accent)]">
                {formatMmSs(pomodoro.remainingSec)}
              </span>
            </div>
          ) : effRings.isPagedPage2 ? (
            <div className="relative z-10 flex items-center justify-center gap-1 pt-0.5 max-w-[82px]">
              <KaonaIcon name="Layers" size={9.5} className="text-[var(--k-accent)] shrink-0" />
              <span className="text-[9px] font-mono font-semibold text-[var(--k-accent)] truncate">
                Page 2
              </span>
            </div>
          ) : (
            <div className="relative z-10 h-3.5" aria-hidden="true" />
          )}

          {/* Center Dynamic Area: Hovered Action OR Sub-Wheel Back OR Drop2Wheel Target OR Now Playing / Volume */}
          {!wheelEditMode && hit && hit.zone !== "hub" && hit.slice ? (
            <div className="relative z-10 flex flex-col items-center justify-center px-1">
              {hit.zone === "push_past" && hit.slice.pushPast?.mode === "arc_slider" ? (
                <>
                  <span className="text-base font-mono font-semibold text-[var(--k-accent)] leading-none">
                    {hit.slice.pushPast.sliderKind === "volume"
                      ? `${audio.volume}%`
                      : hit.slice.pushPast.sliderKind === "app_volume"
                      ? `${appVolumePct}%`
                      : hit.slice.pushPast.sliderKind === "brightness"
                      ? `${brightness}%`
                      : hit.slice.pushPast.sliderKind === "jog_timeline"
                      ? "JOG"
                      : hit.slice.pushPast.sliderKind === "jog_brush"
                      ? "BRUSH"
                      : hit.slice.pushPast.sliderKind === "jog_zoom"
                      ? "ZOOM"
                      : "Scrub"}
                  </span>
                  {!hubCompact && (
                    <span className="text-[9px] text-[var(--k-muted)] mt-0.5 truncate max-w-[106px]">
                      {trText(locale, hit.slice.pushPast.label)}
                    </span>
                  )}
                </>
              ) : hit.zone === "push_past" &&
                hit.slice.pushPast?.mode === "sub_fan" &&
                hit.subSliceIndex >= 0 ? (
                <>
                  <span className="text-[10.5px] font-semibold text-[var(--k-fg)] leading-tight max-w-[108px] truncate">
                    {trText(locale, hit.slice.pushPast.items[hit.subSliceIndex]?.label)}
                  </span>
                  {!hubCompact && (
                    <span className="text-[8.5px] text-[var(--k-accent)] mt-0.5">
                      {t(locale, "overlay.subAction")}
                    </span>
                  )}
                </>
              ) : (
                <>
                  <span
                    className={`font-semibold text-[var(--k-fg)] leading-tight truncate ${
                      hubCompact ? "text-[9.5px] max-w-[78px]" : "text-[11px] max-w-[112px]"
                    }`}
                  >
                    {trText(locale, hit.slice.label)}
                  </span>
                  {!hubCompact && (
                    <span className="text-[8.5px] text-[var(--k-dim)] mt-0.5 max-w-[106px] truncate">
                      {hit.slice.action.type === "sub_wheel"
                        ? tp(locale, "wheel.openSubWheel")
                        : trText(locale, hit.slice.subtitle) ||
                          `${t(locale, "overlay.ring")} ${effRings.isPagedPage2 ? 2 : hit.activeRing}`}
                    </span>
                  )}
                </>
              )}
            </div>
          ) : activeSubWheel ? (
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                popSubWheel();
              }}
              className="relative z-10 px-2.5 py-1 rounded-full bg-[var(--k-panel-2)]/90 border border-[var(--k-accent)]/45 hover:border-[var(--k-accent)] flex items-center gap-1 text-[10px] font-medium text-[var(--k-accent)] cursor-pointer transition"
            >
              <KaonaIcon name="ArrowLeft" size={11} />
              <span>{tp(locale, "wheel.backToParent")}</span>
            </button>
          ) : dropMode ? (
            <div className="relative z-10 flex flex-col items-center justify-center px-1 w-full">
              <div
                className={`font-medium text-[var(--k-fg)] truncate ${
                  hubCompact ? "text-[9px] max-w-[78px]" : "text-[10px] max-w-[110px]"
                }`}
              >
                {draggedSummaryLabel}
              </div>
              {!hubCompact && (
                <div className="text-[8px] text-[var(--k-accent)] mt-0.5 truncate max-w-[104px]">
                  {tp(locale, "wheel.dropHereShelf")}
                </div>
              )}
            </div>
          ) : (
            <div className="relative z-10 flex flex-col items-center justify-center px-1 w-full">
              {media.hasSession && media.title ? (
                <>
                  <div
                    className={`font-medium text-[var(--k-fg)] truncate ${
                      hubCompact ? "text-[9px] max-w-[78px]" : "text-[10px] max-w-[110px]"
                    }`}
                  >
                    {media.title}
                  </div>
                  {!hubCompact && (
                    <div className="text-[8.5px] text-[var(--k-dim)] max-w-[102px] truncate">
                      {media.artist || t(locale, "overlay.playing")}
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="text-[10px] font-medium text-[var(--k-muted)]">
                    Vol. {audio.muted ? t(locale, "overlay.muted") : `${audio.volume} %`}
                  </div>
                  {!hubCompact && (
                    <div className="text-[8px] text-[var(--k-dim)] mt-0.5 truncate max-w-[104px]">
                      {isLocked ? t(locale, "overlay.lockedHint") : t(locale, "overlay.cancelCenter")}
                    </div>
                  )}
                </>
              )}
            </div>
          )}

          {/* Symmetrical 3-Button Media Transport Bar: [Prev] [Play/Pause DEAD-CENTER] [Next] */}
          <div className="relative z-10 flex items-center justify-center gap-1.5 pb-0.5">
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleMediaTransport("prev");
              }}
              className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-[var(--k-panel-2)] text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer transition"
            >
              <KaonaIcon name="SkipBack" size={10.5} />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleMediaTransport("play_pause");
              }}
              className="w-7 h-7 rounded-full flex items-center justify-center bg-[var(--k-panel-2)] border border-[var(--k-accent)]/45 hover:border-[var(--k-accent)] text-[var(--k-accent)] shadow-sm cursor-pointer transition"
            >
              <KaonaIcon name={media.isPlaying ? "Pause" : "Play"} size={12} />
            </button>
            <button
              type="button"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                handleMediaTransport("next");
              }}
              className="w-5 h-5 rounded-full flex items-center justify-center hover:bg-[var(--k-panel-2)] text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer transition"
            >
              <KaonaIcon name="SkipForward" size={10.5} />
            </button>
          </div>
        </div>

        {/* Selection-Aware Context Pill (Toggles Magic Selection Ring via Click or Tab!) */}
        {!dropMode && magicSelectionHint && !wheelEditMode && (
          <button
            type="button"
            onMouseDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              if (magicSelectionHint.slices && magicSelectionHint.slices.length > 0) {
                const nextMagic = !magicRingActiveRef.current;
                magicRingActiveRef.current = nextMagic;
                setMagicRingActive(nextMagic);
                haptics.pushPastBloom();
              } else {
                triggerWheelAction(magicSelectionHint.action);
              }
            }}
            className={`absolute left-1/2 -translate-x-1/2 px-3 py-1.5 rounded-full border shadow-lg flex items-center gap-2 text-[11px] text-[var(--k-fg)] transition cursor-pointer whitespace-nowrap ${
              magicRingActive
                ? "border-[var(--k-accent)]"
                : "border-[var(--k-line-strong)] hover:border-[var(--k-accent)]"
            }`}
            style={{
              top: svgHalf + (hasRing2 ? radii.ring2Outer : radii.ring1Outer) + 14,
              backgroundColor: "var(--k-wheel-hub)",
            }}
          >
            {magicSelectionHint.colorSwatch ? (
              <span
                className="w-3 h-3 rounded-full border border-white/20 shrink-0"
                style={{ backgroundColor: magicSelectionHint.colorSwatch }}
              />
            ) : (
              <KaonaIcon name="Sparkles" size={12} className="text-[var(--k-accent)] shrink-0" />
            )}
            <span className="font-medium text-[var(--k-accent)]">
              {trText(locale, magicSelectionHint.label)}
            </span>
            <span className="text-[10px] text-[var(--k-dim)] font-mono max-w-[150px] truncate">
              {magicSelectionHint.preview}
            </span>
            {magicSelectionHint.slices && magicSelectionHint.slices.length > 0 && (
              <span className="pl-1.5 border-l border-[var(--k-line)] text-[9.5px] font-mono text-[var(--k-accent)]">
                Tab
              </span>
            )}
          </button>
        )}
      </div>

      {/* ─── LIVE WHEEL QUICK-EDIT & DRAG-REORDER POPOVER CARD ─── */}
      {wheelEditMode && (
        <div
          className="fixed w-[292px] k-card-elevated shadow-2xl border border-[var(--k-accent)]/55 p-3 space-y-2.5 animate-wheel-bloom z-30"
          style={{ left: quickEditLeftPx, top: quickEditTopPx }}
          onMouseDown={(e) => e.stopPropagation()}
        >
          <div className="flex items-center justify-between gap-2 pb-2 border-b border-[var(--k-line)]">
            <div className="flex items-center gap-1.5 min-w-0">
              <KaonaIcon name="Pencil" size={12} className="text-[var(--k-accent)] shrink-0" />
              <span className="text-xs font-semibold text-[var(--k-fg)] truncate">
                {tp(locale, "wheel.quickEditTitle")}
              </span>
            </div>
            <button
              type="button"
              onClick={() => toggleWheelEditMode(false)}
              className="p-1 rounded-lg text-[var(--k-dim)] hover:text-[var(--k-fg)] cursor-pointer"
            >
              <KaonaIcon name="X" size={13} />
            </button>
          </div>

          <div className="text-[10.5px] text-[var(--k-muted)] leading-snug">
            {tp(locale, "wheel.editBannerHint")}
          </div>

          {quickEditTarget && quickEditSlice && (
            <div className="space-y-2.5 pt-1">
              {/* Label + Clockwise / Counter-Clockwise Move Buttons */}
              <div className="flex items-center gap-1.5">
                <input
                  type="text"
                  value={quickEditSlice.label}
                  onChange={(e) => updateLiveSlice(quickEditTarget, { label: e.target.value })}
                  placeholder={tp(locale, "editor.tileLabel")}
                  className="flex-1 px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] focus:border-[var(--k-accent)] text-xs text-[var(--k-fg)] focus:outline-none"
                />
                <button
                  type="button"
                  title={tp(locale, "wheel.movePrev")}
                  onClick={() => {
                    const arr =
                      quickEditTarget.ring === 2 && !effRings.isPagedPage2
                        ? effRings.ring2
                        : effRings.ring1;
                    if (arr.length < 2) return;
                    const prevIdx =
                      (quickEditTarget.sliceIndex - 1 + arr.length) % arr.length;
                    swapLiveSlices(quickEditTarget.ring, quickEditTarget.sliceIndex, prevIdx);
                    setQuickEditTarget({ ...quickEditTarget, sliceIndex: prevIdx });
                  }}
                  className="p-1.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] hover:border-[var(--k-accent)] text-[var(--k-muted)] hover:text-[var(--k-fg)] cursor-pointer"
                >
                  <KaonaIcon name="ChevronLeft" size={12} />
                </button>
                <button
                  type="button"
                  title={tp(locale, "wheel.moveNext")}
                  onClick={() => {
                    const arr =
                      quickEditTarget.ring === 2 && !effRings.isPagedPage2
                        ? effRings.ring2
                        : effRings.ring1;
                    if (arr.length < 2) return;
                    const nextIdx = (quickEditTarget.sliceIndex + 1) % arr.length;
                    swapLiveSlices(quickEditTarget.ring, quickEditTarget.sliceIndex, nextIdx);
                    setQuickEditTarget({ ...quickEditTarget, sliceIndex: nextIdx });
                  }}
                  className="p-1.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] hover:border-[var(--k-accent)] text-[var(--k-muted)] hover:text-[var(--k-fg)] cursor-pointer"
                >
                  <KaonaIcon name="ChevronRight" size={12} />
                </button>
              </div>

              {/* Compact Icon Grid */}
              <div className="grid grid-cols-6 gap-1">
                {qeIconsToShow.map((ic) => {
                  const active = quickEditSlice.icon === ic;
                  return (
                    <button
                      key={ic}
                      type="button"
                      onClick={() =>
                        updateLiveSlice(quickEditTarget, {
                          icon: ic,
                          customIconUrl: undefined,
                        })
                      }
                      className={`h-7 rounded-lg flex items-center justify-center border transition cursor-pointer ${
                        active
                          ? "bg-[var(--k-accent)]/15 border-[var(--k-accent)] text-[var(--k-accent)]"
                          : "bg-[var(--k-panel)] border-[var(--k-line)] text-[var(--k-muted)] hover:text-[var(--k-fg)]"
                      }`}
                      title={ic}
                    >
                      <KaonaIcon name={ic} size={13} />
                    </button>
                  );
                })}
              </div>

              {/* Quick Shortcut Recorder + Convert/Open Sub-Wheel Folder */}
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  onClick={() => setQeRecordingKeys((v) => !v)}
                  className={`px-2 py-1.5 rounded-lg border text-[10.5px] font-medium flex items-center justify-center gap-1 cursor-pointer transition ${
                    qeRecordingKeys
                      ? "bg-[var(--k-accent)] text-black border-[var(--k-accent)]"
                      : "bg-[var(--k-panel)] border-[var(--k-line)] hover:border-[var(--k-accent)] text-[var(--k-fg)]"
                  }`}
                >
                  <KaonaIcon name="Keyboard" size={11} />
                  <span className="truncate">
                    {qeRecordingKeys
                      ? tp(locale, "mouseRemap.pressKeys")
                      : tp(locale, "editor.recordKeys")}
                  </span>
                </button>

                {quickEditSlice.action.type === "sub_wheel" ? (
                  <button
                    type="button"
                    onClick={() =>
                      enterSubWheel(
                        quickEditSlice,
                        quickEditTarget.ring,
                        quickEditTarget.sliceIndex,
                        true
                      )
                    }
                    className="px-2 py-1.5 rounded-lg bg-[var(--k-accent)]/15 border border-[var(--k-accent)] text-[10.5px] font-medium text-[var(--k-accent)] flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <KaonaIcon name="FolderOpen" size={11} />
                    <span className="truncate">{tp(locale, "wheel.enterFolderBtn")}</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() =>
                      updateLiveSlice(quickEditTarget, {
                        icon: "FolderOpen",
                        subtitle: tp(locale, "wheel.subWheelBadge"),
                        action: {
                          type: "sub_wheel",
                          slices: ACTION_CATALOG.slice(0, 6).map((it, idx) => ({
                            id: `sub_${Date.now()}_${idx}`,
                            label: it.label,
                            subtitle: it.subtitle,
                            icon: it.icon,
                            action: it.action,
                          })),
                        },
                      })
                    }
                    className="px-2 py-1.5 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] hover:border-[var(--k-accent)] text-[10.5px] font-medium text-[var(--k-fg)] flex items-center justify-center gap-1 cursor-pointer"
                  >
                    <KaonaIcon name="FolderOpen" size={11} className="text-[var(--k-accent)]" />
                    <span className="truncate">{tp(locale, "wheel.subWheelBadge")}</span>
                  </button>
                )}
              </div>

              {/* Searchable Action Picker */}
              <div className="space-y-1">
                <input
                  type="text"
                  value={qeSearch}
                  onChange={(e) => setQeSearch(e.target.value)}
                  placeholder={tp(locale, "editor.searchCatalog")}
                  className="w-full px-2.5 py-1 rounded-lg bg-[var(--k-panel)] border border-[var(--k-line)] focus:border-[var(--k-accent)] text-[10.5px] text-[var(--k-fg)] placeholder:text-[var(--k-dim)] focus:outline-none"
                />
                <div className="max-h-[112px] overflow-y-auto space-y-0.5 pr-0.5">
                  {qeFilteredCatalog.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() =>
                        updateLiveSlice(quickEditTarget, {
                          label: trText(locale, item.label),
                          subtitle: item.subtitle,
                          icon: item.icon,
                          action: item.action,
                        })
                      }
                      className="w-full px-2 py-1 rounded-lg hover:bg-[var(--k-panel-2)] flex items-center justify-between gap-2 text-left text-[10.5px] text-[var(--k-fg)] cursor-pointer transition"
                    >
                      <span className="flex items-center gap-1.5 min-w-0">
                        <KaonaIcon
                          name={item.icon}
                          size={11}
                          className="text-[var(--k-accent)] shrink-0"
                        />
                        <span className="truncate">{trText(locale, item.label)}</span>
                      </span>
                      <span className="text-[9px] font-mono text-[var(--k-dim)] shrink-0">
                        {item.subtitle}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              {/* Jump to Full Studio Editor on this exact tile */}
              <button
                type="button"
                onClick={() => {
                  wheelBridge.openStudioAtSlice({
                    profileId: session.profile.id,
                    ring: quickEditTarget.ring,
                    sliceIndex: quickEditTarget.sliceIndex,
                    subWheelSliceId: quickEditTarget.subWheelSliceId,
                  });
                  closeAll();
                }}
                className="w-full px-2.5 py-1.5 rounded-lg bg-[var(--k-panel-2)] border border-[var(--k-accent)]/50 hover:border-[var(--k-accent)] text-[10.5px] font-medium text-[var(--k-accent)] flex items-center justify-center gap-1.5 cursor-pointer transition"
              >
                <KaonaIcon name="Sliders" size={11} />
                <span>{tp(locale, "wheel.openFullStudio")}</span>
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
};
