/**
 * Couche de la démo web (build KAONA_WEB_EMBED=1 seulement) :
 *  - la vraie roue (RadialOverlayWindow) montée dans la page du studio ;
 *  - le maintien du raccourci, lu au clavier / à la souris du navigateur ;
 *  - le tutoriel d'accueil « Choose a shortcut », mémorisé dans le navigateur ;
 *  - l'indice « Click here first » quand l'iframe n'a pas le focus clavier.
 */
import React, { useCallback, useEffect, useRef, useState } from "react";
import type {
  AudioState,
  KaonaWheelConfig,
  MediaState,
  OverlayOpenPayload,
  TriggerBinding,
  WheelProfile,
} from "../types/wheel";
import { wheelBridge } from "../bridge/wheelBridge";
import { haptics } from "../core/haptics";
import { KaonaIcon } from "../core/icons";
import { RadialOverlayWindow } from "../components/RadialOverlayWindow";
import {
  emitLocalEvent,
  isModifierKey,
  isWebDemoEmptySlice,
  makeWebDemoEmptySlice,
  MOUSE_BUTTON_LABELS,
  mouseButtonFromEvent,
  onLocalEvent,
  setWebTestWheelOpener,
  startWebCapture,
  stopWebCapture,
  feedWebCapture,
  webOverlayState,
  type CapturedTrigger,
} from "./webDemo";

interface WebDemoLayerProps {
  config: KaonaWheelConfig;
  onSaveConfig: (next: KaonaWheelConfig) => void;
}

type TutorialStep = 0 | 1 | 2 | 3;
type InputKind = "key" | "mouse";

const TUTORIAL_KEY = "kaona:wheel:web-tutorial:v1";

function readTutorialDone(): boolean {
  try {
    return localStorage.getItem(TUTORIAL_KEY) === "done";
  } catch {
    return false;
  }
}

function writeTutorialDone(done: boolean): void {
  try {
    if (done) localStorage.setItem(TUTORIAL_KEY, "done");
    else localStorage.removeItem(TUTORIAL_KEY);
  } catch {}
}

function pageHasFocus(): boolean {
  try {
    return document.hasFocus();
  } catch {
    return true;
  }
}

function isEditableTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el || !el.tagName) return false;
  const tag = el.tagName.toLowerCase();
  return tag === "input" || tag === "textarea" || tag === "select" || !!el.isContentEditable;
}

// Profil ouvert : celui choisi à la main, sinon le profil par défaut (pas de fenêtre au premier plan ici)
function resolveProfiles(cfg: KaonaWheelConfig): { active: WheelProfile; global: WheelProfile } | null {
  const global = cfg.profiles.find((p) => p.isDefault) || cfg.profiles[0];
  if (!global) return null;
  const manual = cfg.settings.manualProfileOverride
    ? cfg.profiles.find((p) => p.id === cfg.settings.manualProfileOverride)
    : null;
  return { active: manual || global, global };
}

// Valeurs par défaut de syncDaemonConfig (electron/main.cjs) pour les champs absents
function activeTriggers(cfg: KaonaWheelConfig): TriggerBinding[] {
  const t = cfg.settings.trigger;
  const list: TriggerBinding[] = [];
  if (t) {
    list.push({
      ...t,
      kind: t.kind || "key",
      mouseButton: t.mouseButton || "Mouse5",
      vk: typeof t.vk === "number" ? t.vk : 32,
    });
  }
  const st = cfg.settings.secondaryTrigger;
  if (st?.enabled) {
    list.push({
      ...st,
      kind: st.kind || "key",
      mouseButton: st.mouseButton || "Mouse5",
      key: st.key || "F14",
      vk: typeof st.vk === "number" ? st.vk : 125,
    });
  }
  return list;
}

function keyMatches(t: TriggerBinding, e: KeyboardEvent): boolean {
  return (
    t.kind === "key" &&
    !!t.vk &&
    e.keyCode === t.vk &&
    !!t.ctrl === e.ctrlKey &&
    !!t.alt === e.altKey &&
    !!t.shift === e.shiftKey &&
    !!t.win === e.metaKey
  );
}

// Libellé affiché, recalculé depuis le raccourci : le libellé enregistré peut venir d'ailleurs
// (configuration par défaut du shim, en français et avec un nom de souris)
function displayTriggerLabel(t: TriggerBinding | undefined): string {
  if (!t) return "your shortcut";
  if ((t.kind || "key") === "mouse") return MOUSE_BUTTON_LABELS[t.mouseButton || "Mouse5"];
  const parts: string[] = [];
  if (t.ctrl) parts.push("Ctrl");
  if (t.alt) parts.push("Alt");
  if (t.shift) parts.push("Shift");
  if (t.win) parts.push("Win");
  parts.push(t.key || "Space");
  return parts.join("+");
}

const STEP_TITLES = ["Choose a shortcut", "Record your shortcut", "Hold to open the wheel", "Choose an action"];

type Held =
  | { kind: "key"; vk: number; ctrl: boolean; alt: boolean; shift: boolean; win: boolean }
  | { kind: "mouse"; button: number };

const WebDemoInner: React.FC<WebDemoLayerProps> = ({ config, onSaveConfig }) => {
  const configRef = useRef(config);
  const saveRef = useRef(onSaveConfig);
  useEffect(() => {
    configRef.current = config;
    saveRef.current = onSaveConfig;
  }, [config, onSaveConfig]);

  const liveRef = useRef<{ audio: AudioState; brightness: number; media: MediaState }>({
    audio: { volume: 55, muted: false },
    brightness: 80,
    media: { hasSession: false, title: "", artist: "", isPlaying: false, sourceApp: "" },
  });

  const [pageFocused, setPageFocused] = useState(pageHasFocus);
  const [tutorialOpen, setTutorialOpen] = useState(() => !readTutorialDone());
  const [step, setStep] = useState<TutorialStep>(0);
  const [inputKind, setInputKind] = useState<InputKind | null>(null);
  const [capturing, setCapturing] = useState(false);
  const [recorded, setRecorded] = useState<string | null>(null);
  const [wheelOpened, setWheelOpened] = useState(false);
  const [emptyId, setEmptyId] = useState<string | null>(null);

  // ─── État en direct pour la charge utile overlay:open ───
  useEffect(() => {
    wheelBridge.getBootstrap().then((boot) => {
      liveRef.current = {
        audio: boot.audio || liveRef.current.audio,
        brightness: typeof boot.brightness === "number" ? boot.brightness : liveRef.current.brightness,
        media: boot.media || liveRef.current.media,
      };
    });
    const unsubs = [
      wheelBridge.onEvent<AudioState>("audio:updated", (a) => {
        if (a) liveRef.current = { ...liveRef.current, audio: a };
      }),
      wheelBridge.onEvent<number>("brightness:updated", (b) => {
        if (typeof b === "number") liveRef.current = { ...liveRef.current, brightness: b };
      }),
      wheelBridge.onEvent<MediaState>("media:updated", (m) => {
        if (m) liveRef.current = { ...liveRef.current, media: m };
      }),
    ];
    return () => unsubs.forEach((u) => u());
  }, []);

  // ─── Ouverture de la roue (même calcul que openOverlayAtDipPoint dans electron/main.cjs) ───
  const rawOriginRef = useRef({ x: 0, y: 0 });
  const pointerRef = useRef({ x: -1, y: -1 });

  const openWheelAt = useCallback((x: number, y: number, startLocked: boolean) => {
    const cfg = configRef.current;
    const profiles = resolveProfiles(cfg);
    if (!profiles) return;
    const { active, global } = profiles;
    const ring2 =
      cfg.settings.keepRing2Global || !active.ring2 || active.ring2.length === 0
        ? global.ring2 || []
        : active.ring2;
    const w = window.innerWidth;
    const h = window.innerHeight;
    const rawX = x >= 0 ? x : Math.round(w / 2);
    const rawY = y >= 0 ? y : Math.round(h / 2);
    const targetX = cfg.settings.openAtCenterOfScreen ? Math.round(w / 2) : rawX;
    const targetY = cfg.settings.openAtCenterOfScreen ? Math.round(h / 2) : rawY;
    const margin = Math.round(270 * Number(cfg.settings.wheelScale || 1));
    const clampAxis = (v: number, size: number) =>
      size <= margin * 2 ? Math.round(size / 2) : Math.max(margin, Math.min(size - margin, v));

    rawOriginRef.current = { x: rawX, y: rawY };
    webOverlayState.open = true;
    webOverlayState.locked = startLocked;

    const payload: OverlayOpenPayload = {
      rawCursorX: rawX,
      rawCursorY: rawY,
      centerX: clampAxis(targetX, w),
      centerY: clampAxis(targetY, h),
      ts: Date.now(),
      startLocked,
      profile: {
        id: active.id,
        name: active.name,
        icon: active.icon,
        exeName: "",
        windowTitle: "",
      },
      ring1: active.ring1 || [],
      ring2,
      audio: liveRef.current.audio,
      brightness: liveRef.current.brightness,
      media: liveRef.current.media,
      macro: { running: false, macroId: "", mode: "", iteration: 0 },
    };
    emitLocalEvent("overlay:open", payload);
  }, []);

  // « Test wheel » du studio : roue verrouillée au centre de la page
  useEffect(() => {
    setWebTestWheelOpener(() => openWheelAt(-1, -1, true));
    return () => setWebTestWheelOpener(null);
  }, [openWheelAt]);

  // ─── Maintien du raccourci : keydown / mousedown ouvre, relâcher envoie overlay:triggerUp ───
  useEffect(() => {
    let held: Held | null = null;

    const release = (cancel: boolean) => {
      if (!held) return;
      held = null;
      if (cancel) {
        emitLocalEvent("overlay:cancel", {});
        return;
      }
      const { x, y } = pointerRef.current;
      const raw = rawOriginRef.current;
      const px = x >= 0 ? x : raw.x;
      const py = y >= 0 ? y : raw.y;
      emitLocalEvent("overlay:triggerUp", { x: px, y: py, dx: px - raw.x, dy: py - raw.y, ts: Date.now() });
    };

    const canOpen = () => {
      const cfg = configRef.current;
      return !cfg.settings.paused && !webOverlayState.locked;
    };

    const onKeyDown = (e: KeyboardEvent) => {
      if (feedWebCapture(e)) return;
      if (held) {
        if (held.kind === "key") {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      if (e.repeat || isModifierKey(e) || !canOpen()) return;
      const match = activeTriggers(configRef.current).find((t) => keyMatches(t, e));
      if (!match) return;
      const hasMods = match.ctrl || match.alt || match.win;
      if (!hasMods && isEditableTarget(e.target)) return;
      e.preventDefault();
      e.stopPropagation();
      held = { kind: "key", vk: e.keyCode, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey, win: e.metaKey };
      openWheelAt(pointerRef.current.x, pointerRef.current.y, false);
    };

    const onKeyUp = (e: KeyboardEvent) => {
      if (!held || held.kind !== "key") return;
      const h = held;
      const isMain = e.keyCode === h.vk;
      const isMod =
        (h.ctrl && e.key === "Control") ||
        (h.alt && (e.key === "Alt" || e.key === "AltGraph")) ||
        (h.shift && e.key === "Shift") ||
        (h.win && (e.key === "Meta" || e.key === "OS"));
      if (!isMain && !isMod) return;
      e.preventDefault();
      e.stopPropagation();
      release(false);
    };

    const onMouseDown = (e: MouseEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY };
      if (feedWebCapture(e)) return;
      const btn = mouseButtonFromEvent(e.button);
      // Les boutons latéraux ne doivent jamais naviguer dans l'historique de l'iframe
      if (e.button === 3 || e.button === 4) e.preventDefault();
      if (held) {
        // Clic droit pendant le maintien = annuler, comme sur le bureau
        if (e.button === 2) {
          e.preventDefault();
          e.stopPropagation();
          release(true);
        }
        return;
      }
      if (!btn || !canOpen()) return;
      const match = activeTriggers(configRef.current).find(
        (t) => t.kind === "mouse" && t.mouseButton === btn
      );
      if (!match) return;
      e.preventDefault();
      e.stopPropagation();
      held = { kind: "mouse", button: e.button };
      openWheelAt(e.clientX, e.clientY, false);
    };

    const onMouseUp = (e: MouseEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY };
      if (e.button === 3 || e.button === 4) e.preventDefault();
      if (!held || held.kind !== "mouse" || held.button !== e.button) return;
      e.preventDefault();
      e.stopPropagation();
      release(false);
    };

    const onAuxClick = (e: MouseEvent) => {
      const btn = mouseButtonFromEvent(e.button);
      if (!btn) return;
      const used = activeTriggers(configRef.current).some(
        (t) => t.kind === "mouse" && t.mouseButton === btn
      );
      if (used || e.button === 3 || e.button === 4) e.preventDefault();
    };

    const onMouseMove = (e: MouseEvent) => {
      pointerRef.current = { x: e.clientX, y: e.clientY };
      if (!held || !webOverlayState.open || webOverlayState.locked) return;
      const raw = rawOriginRef.current;
      emitLocalEvent("overlay:mouseMove", {
        x: e.clientX,
        y: e.clientY,
        dx: e.clientX - raw.x,
        dy: e.clientY - raw.y,
      });
    };

    const onContextMenu = (e: MouseEvent) => {
      if (held) e.preventDefault();
    };

    // La page perd le clavier pendant le maintien : la roue se ferme sans rien lancer
    const onBlur = () => release(true);

    window.addEventListener("keydown", onKeyDown, true);
    window.addEventListener("keyup", onKeyUp, true);
    window.addEventListener("mousedown", onMouseDown, true);
    window.addEventListener("mouseup", onMouseUp, true);
    window.addEventListener("auxclick", onAuxClick, true);
    window.addEventListener("mousemove", onMouseMove, true);
    window.addEventListener("contextmenu", onContextMenu, true);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      window.removeEventListener("keyup", onKeyUp, true);
      window.removeEventListener("mousedown", onMouseDown, true);
      window.removeEventListener("mouseup", onMouseUp, true);
      window.removeEventListener("auxclick", onAuxClick, true);
      window.removeEventListener("mousemove", onMouseMove, true);
      window.removeEventListener("contextmenu", onContextMenu, true);
      window.removeEventListener("blur", onBlur);
    };
  }, [openWheelAt]);

  // ─── Focus clavier de l'iframe ───
  useEffect(() => {
    const sync = () => setPageFocused(pageHasFocus());
    window.addEventListener("focus", sync);
    window.addEventListener("blur", sync);
    document.addEventListener("visibilitychange", sync);
    const timer = window.setInterval(sync, 1000);
    return () => {
      window.removeEventListener("focus", sync);
      window.removeEventListener("blur", sync);
      document.removeEventListener("visibilitychange", sync);
      window.clearInterval(timer);
    };
  }, []);

  const focusPage = () => {
    try {
      window.focus();
    } catch {}
    setPageFocused(pageHasFocus());
  };

  // ─── Tutoriel ───
  useEffect(() => {
    if (!tutorialOpen) return;
    return onLocalEvent("overlay:open", () => setWheelOpened(true));
  }, [tutorialOpen]);

  // Enregistrement : le raccourci capturé devient le déclencheur #1
  useEffect(() => {
    if (!tutorialOpen) return;
    return onLocalEvent<CapturedTrigger>("trigger:captured", (cap) => {
      setCapturing(false);
      const cur = configRef.current;
      const nextTrigger: TriggerBinding = {
        ...cur.settings.trigger,
        kind: cap.kind,
        mouseButton:
          (cap.mouseButton as TriggerBinding["mouseButton"]) || cur.settings.trigger.mouseButton || "Mouse5",
        key: cap.key || cur.settings.trigger.key || "Space",
        vk: cap.vk || cur.settings.trigger.vk || 32,
        ctrl: !!cap.ctrl,
        alt: !!cap.alt,
        shift: !!cap.shift,
        win: !!cap.win,
        label: cap.label,
      };
      saveRef.current({ ...cur, settings: { ...cur.settings, trigger: nextTrigger } });
      setRecorded(cap.label);
      haptics.confirmFire();
    });
  }, [tutorialOpen]);

  const beginCapture = (kind: InputKind) => {
    setRecorded(null);
    setCapturing(true);
    startWebCapture({ key: kind === "key", mouse: kind === "mouse" });
  };

  const cancelCapture = () => {
    setCapturing(false);
    stopWebCapture();
  };

  useEffect(() => {
    if (!tutorialOpen || step !== 1) cancelCapture();
  }, [tutorialOpen, step]);

  // Case vide « Choose an action » : ajoutée une seule fois à l'anneau 1 du profil ouvert
  useEffect(() => {
    if (!tutorialOpen || step < 2) return;
    const cfg = configRef.current;
    const profiles = resolveProfiles(cfg);
    if (!profiles) return;
    const ring1 = profiles.active.ring1 || [];
    const existing = ring1.find((s) => isWebDemoEmptySlice(s));
    if (existing) {
      setEmptyId(existing.id);
      return;
    }
    if (emptyId && ring1.some((s) => s.id === emptyId)) return;
    const slice = makeWebDemoEmptySlice();
    setEmptyId(slice.id);
    saveRef.current({
      ...cfg,
      profiles: cfg.profiles.map((p) =>
        p.id === profiles.active.id ? { ...p, ring1: [...(p.ring1 || []), slice] } : p
      ),
    });
  }, [tutorialOpen, step]);

  const chosenSlice = (() => {
    if (!emptyId) return null;
    for (const p of config.profiles) {
      const s = (p.ring1 || []).find((x) => x.id === emptyId) || (p.ring2 || []).find((x) => x.id === emptyId);
      if (s) return isWebDemoEmptySlice(s) ? null : s;
    }
    return null;
  })();

  const openTutorial = () => {
    setStep(0);
    setInputKind(null);
    setRecorded(null);
    setWheelOpened(false);
    setEmptyId(null);
    setTutorialOpen(true);
  };

  const closeTutorial = () => {
    cancelCapture();
    writeTutorialDone(true);
    setTutorialOpen(false);
  };

  const trig = config.settings.trigger;
  const triggerLabel = displayTriggerLabel(trig);
  // L'indice de focus ne concerne que le raccourci #1 au clavier (la souris arrive sans focus)
  const keyboardTrigger = (trig?.kind || "key") === "key";
  const modal = tutorialOpen && step < 2;

  const focusHint = !pageFocused && (
    <button
      type="button"
      onClick={focusPage}
      className="w-full px-3 py-2 rounded-xl bg-amber-500/20 border border-amber-400 text-[var(--k-warn)] text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer"
    >
      <KaonaIcon name="Info" size={13} />
      <span>Click here first</span>
      <span className="font-normal text-[11px]">· this page needs the focus to hear your keys</span>
    </button>
  );

  const stepBody = (() => {
    if (step === 0) {
      return (
        <div className="space-y-4">
          <p className="text-xs text-[var(--k-dim)]">
            Kaona Wheel opens under your pointer while you hold a shortcut. Which one do you prefer?
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
            {(
              [
                { id: "key", icon: "Keyboard", title: "Keyboard", sub: "A key or a key combination" },
                { id: "mouse", icon: "Mouse", title: "Mouse", sub: "Middle click or a side button" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => {
                  setInputKind(opt.id);
                  setStep(1);
                  beginCapture(opt.id);
                }}
                className={`p-4 rounded-xl border text-left cursor-pointer transition ${
                  inputKind === opt.id
                    ? "bg-[var(--kg-tint-soft)] border-transparent"
                    : "bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border-[var(--k-line)]"
                }`}
              >
                <div className="flex items-center gap-2">
                  <KaonaIcon name={opt.icon} size={15} className="text-[var(--k-accent)] shrink-0" />
                  <span className="text-xs font-semibold text-[var(--k-fg)]">{opt.title}</span>
                </div>
                <div className="text-[11px] text-[var(--k-dim)] mt-0.5">{opt.sub}</div>
              </button>
            ))}
          </div>
        </div>
      );
    }
    if (step === 1) {
      const isKey = inputKind !== "mouse";
      return (
        <div className="space-y-3">
          <p className="text-xs text-[var(--k-dim)]">
            {isKey
              ? "Press the key or the combination you want, for example Ctrl + Shift + K or F8."
              : "Press the mouse button you want: middle click (wheel press), Mouse 4 or Mouse 5."}
          </p>
          {isKey && focusHint}
          <div className="p-4 rounded-xl bg-[var(--k-panel)] border border-[var(--k-line)] flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <KaonaIcon name={isKey ? "Keyboard" : "Mouse"} size={14} className="text-[var(--k-accent)]" />
              <span className="text-xs font-semibold text-[var(--k-fg)]">Shortcut:</span>
              <code className="px-2 py-0.5 rounded-md bg-[var(--k-surface)] border border-[var(--k-accent)]/50 text-xs font-mono text-[var(--k-accent)]">
                {recorded || "Not recorded yet"}
              </code>
            </div>
            <button
              type="button"
              onClick={() => (capturing ? cancelCapture() : beginCapture(isKey ? "key" : "mouse"))}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer ${
                capturing ? "bg-amber-500/20 border border-amber-400 text-[var(--k-warn)] animate-pulse" : "k-btn-accent"
              }`}
            >
              <KaonaIcon name={isKey ? "Keyboard" : "Mouse"} size={12.5} />
              <span>
                {capturing
                  ? isKey
                    ? "Press your key combo…"
                    : "Press a mouse button…"
                  : recorded
                  ? "Record again"
                  : "Record"}
              </span>
            </button>
          </div>
          {recorded && (
            <div className="flex items-center gap-1.5 text-xs text-[var(--k-ok)]">
              <KaonaIcon name="CheckCircle2" size={13} className="text-[var(--k-ok)]" />
              <span>Saved. You can change it any time in Settings.</span>
            </div>
          )}
        </div>
      );
    }
    if (step === 2) {
      return (
        <div className="space-y-3">
          <p className="text-xs text-[var(--k-dim)]">
            Hold <code className="text-[var(--k-accent)] font-mono">{triggerLabel}</code> anywhere on this page.
            Point at a slice and release to run it. A quick tap keeps the wheel open.
          </p>
          {keyboardTrigger && focusHint}
          <div
            className={`px-3 py-2 rounded-xl border text-xs flex items-center gap-1.5 ${
              wheelOpened
                ? "bg-[var(--k-surface)] border-emerald-400/35 text-[var(--k-ok)]"
                : "bg-[var(--k-surface)] border-[var(--k-line)] text-[var(--k-dim)]"
            }`}
          >
            <KaonaIcon
              name={wheelOpened ? "CheckCircle2" : "Sparkles"}
              size={13}
              className={wheelOpened ? "text-[var(--k-ok)]" : "text-[var(--k-accent)]"}
            />
            <span>{wheelOpened ? "The wheel opened." : "Waiting for your shortcut…"}</span>
          </div>
        </div>
      );
    }
    return (
      <div className="space-y-3">
        <p className="text-xs text-[var(--k-dim)]">
          One slice is empty: <span className="text-[var(--k-fg)] font-semibold">Choose an action</span>. Tap{" "}
          <code className="text-[var(--k-accent)] font-mono">{triggerLabel}</code> to keep the wheel open, click that
          slice, then pick an action in the list. Right-click any slice to edit it the same way.
        </p>
        {keyboardTrigger && focusHint}
        <div
          className={`px-3 py-2 rounded-xl border text-xs flex items-center gap-1.5 ${
            chosenSlice
              ? "bg-[var(--k-surface)] border-emerald-400/35 text-[var(--k-ok)]"
              : "bg-[var(--k-surface)] border-[var(--k-line)] text-[var(--k-dim)]"
          }`}
        >
          <KaonaIcon
            name={chosenSlice ? "CheckCircle2" : "Plus"}
            size={13}
            className={chosenSlice ? "text-[var(--k-ok)]" : "text-[var(--k-accent)]"}
          />
          <span>
            {chosenSlice ? `Your slice now runs: ${chosenSlice.label}` : "Waiting for your action…"}
          </span>
        </div>
      </div>
    );
  })();

  const canNext = step === 0 ? !!inputKind : step === 1 ? !!recorded || !capturing : true;

  const tutorialCard = (
    <div
      className="w-full max-w-2xl k-card-elevated overflow-hidden shadow-2xl animate-wheel-bloom flex flex-col max-h-[90vh]"
      data-web-tutorial=""
      data-step={step}
      style={modal ? undefined : { maxWidth: 380 }}
      onMouseDown={(e) => e.stopPropagation()}
    >
      <div className="px-6 py-4 border-b border-[var(--k-line)] flex items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <img src="./orb-soft.png" alt="Kaona Wheel" className="w-9 h-9 object-contain shrink-0 select-none" />
          <div>
            <h2 className="text-sm font-semibold text-[var(--k-fg)]">{STEP_TITLES[step]}</h2>
            <p className="text-[11px] text-[var(--k-dim)]">{step + 1} / 4 · Kaona Wheel tutorial</p>
          </div>
        </div>
        <button
          type="button"
          onClick={closeTutorial}
          className="px-2.5 py-1.5 rounded-lg text-[11px] text-[var(--k-dim)] hover:text-[var(--k-fg)] hover:bg-[var(--k-panel-2)] flex items-center gap-1 cursor-pointer"
          title="Skip tutorial"
        >
          <span>Skip</span>
          <KaonaIcon name="X" size={13} />
        </button>
      </div>

      <div className="p-6 overflow-y-auto space-y-4 flex-1">{stepBody}</div>

      <div className="px-6 py-3.5 border-t border-[var(--k-line)] bg-[var(--k-panel)] flex items-center justify-between gap-3">
        <button
          type="button"
          disabled={step === 0}
          onClick={() => setStep((s) => Math.max(0, s - 1) as TutorialStep)}
          className="px-3.5 py-2 rounded-xl bg-[var(--k-surface)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-xs text-[var(--k-muted)] disabled:opacity-40 flex items-center gap-1.5 cursor-pointer"
        >
          <KaonaIcon name="ChevronLeft" size={14} />
          <span>Back</span>
        </button>
        {step < 3 ? (
          <button
            type="button"
            disabled={!canNext}
            onClick={() => setStep((s) => Math.min(3, s + 1) as TutorialStep)}
            className="k-btn-accent px-4 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 disabled:opacity-50 cursor-pointer"
          >
            <span>Next</span>
            <KaonaIcon name="ChevronRight" size={14} />
          </button>
        ) : (
          <button
            type="button"
            onClick={closeTutorial}
            className="k-btn-accent px-5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
          >
            <KaonaIcon name="Check" size={14} />
            <span>Finish</span>
          </button>
        )}
      </div>
    </div>
  );

  return (
    <>
      {/* La vraie roue, au-dessus du studio ; elle ne prend la souris qu'une fois verrouillée */}
      <div style={{ position: "fixed", inset: 0, zIndex: 70, pointerEvents: "none" }}>
        <RadialOverlayWindow />
      </div>

      {tutorialOpen && modal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4">{tutorialCard}</div>
      )}
      {tutorialOpen && !modal && (
        <div style={{ position: "fixed", right: 16, bottom: 16, left: 16, zIndex: 60, display: "flex", justifyContent: "flex-end", pointerEvents: "none" }}>
          <div style={{ pointerEvents: "auto", width: "100%", maxWidth: 380 }}>{tutorialCard}</div>
        </div>
      )}

      {!tutorialOpen && (
        <div style={{ position: "fixed", right: 12, bottom: 12, zIndex: 60, display: "flex", gap: 8, alignItems: "center" }}>
          {keyboardTrigger && !pageFocused && (
            <button
              type="button"
              onClick={focusPage}
              className="px-2.5 py-1.5 rounded-lg bg-amber-500/20 border border-amber-400 text-[var(--k-warn)] text-[11px] font-medium flex items-center gap-1 cursor-pointer"
            >
              <KaonaIcon name="Info" size={12} />
              <span>Click here first</span>
            </button>
          )}
          <button
            type="button"
            onClick={openTutorial}
            className="px-2.5 py-1.5 rounded-lg bg-[var(--k-panel)] hover:bg-[var(--k-panel-2)] border border-[var(--k-line)] text-[11px] text-[var(--k-dim)] hover:text-[var(--k-fg)] flex items-center gap-1 cursor-pointer"
            title="Show the tutorial again"
          >
            <KaonaIcon name="BookOpen" size={12} />
            <span>Tutorial</span>
          </button>
        </div>
      )}
    </>
  );
};

// Config lue et enregistrée par le pont, comme le studio : chacun suit config:updated
export const WebDemoLayer: React.FC = () => {
  const [config, setConfig] = useState<KaonaWheelConfig | null>(null);

  useEffect(() => {
    let alive = true;
    wheelBridge.getBootstrap().then((boot) => {
      if (alive) setConfig((cur) => cur || boot.config);
    });
    const off = wheelBridge.onEvent<KaonaWheelConfig>("config:updated", (cfg) => {
      if (cfg) setConfig(cfg);
    });
    return () => {
      alive = false;
      off();
    };
  }, []);

  const save = useCallback((next: KaonaWheelConfig) => {
    setConfig(next);
    wheelBridge.saveConfig(next);
  }, []);

  if (!config) return null;
  return <WebDemoInner config={config} onSaveConfig={save} />;
};

export default WebDemoLayer;
