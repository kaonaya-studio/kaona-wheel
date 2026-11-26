/**
 * Démo web de Kaona Wheel (build KAONA_WEB_EMBED=1, page /apps/kaona-wheel/ de Kaona Studio).
 *
 * Sur le bureau, le hook natif capture le raccourci, ouvre la roue et lui envoie les
 * mouvements du pointeur (overlay:open, overlay:mouseMove, overlay:triggerUp). Dans la page,
 * ce module joue ce rôle avec les événements clavier / souris du navigateur et les envoie
 * aux mêmes abonnés (wheelBridge.onEvent) par un petit bus local.
 *
 * Seul effet au chargement : envelopper window.kaonaWheel (le pont du shim de Kaona Studio),
 * et seulement dans ce build ; le build de bureau n'en garde rien.
 */
import type { TriggerBinding, WheelSlice } from "../types/wheel";

export const IS_WEB_EMBED = import.meta.env.VITE_KAONA_WEB_EMBED === "1";

// ─── Bus local : mêmes canaux que l'IPC du bureau ───
type Listener = (payload: unknown) => void;
const localListeners = new Map<string, Set<Listener>>();

export function onLocalEvent<T = unknown>(channel: string, fn: (payload: T) => void): () => void {
  let set = localListeners.get(channel);
  if (!set) {
    set = new Set();
    localListeners.set(channel, set);
  }
  set.add(fn as Listener);
  return () => {
    localListeners.get(channel)?.delete(fn as Listener);
  };
}

export function emitLocalEvent(channel: string, payload: unknown): void {
  const set = localListeners.get(channel);
  if (!set) return;
  [...set].forEach((fn) => {
    try {
      fn(payload);
    } catch {}
  });
}

// ─── État de la roue dans la page (ouverte, verrouillée après un appui bref) ───
export const webOverlayState = { open: false, locked: false };

// ─── Case vide « Choose an action » du tutoriel ───
// Reconnue par son action : le choix dans l'éditeur rapide remplace l'action, pas l'id.
export const WEB_DEMO_EMPTY_PREFIX = "web-demo-empty";
export const WEB_DEMO_EMPTY_LABEL = "Choose an action";

export function isWebDemoEmptySlice(slice: WheelSlice | null | undefined): boolean {
  return (
    !!slice &&
    slice.id.startsWith(WEB_DEMO_EMPTY_PREFIX) &&
    slice.action.type === "system_passthrough" &&
    slice.label === WEB_DEMO_EMPTY_LABEL
  );
}

export function makeWebDemoEmptySlice(): WheelSlice {
  return {
    id: `${WEB_DEMO_EMPTY_PREFIX}-${Date.now().toString(36)}`,
    label: WEB_DEMO_EMPTY_LABEL,
    subtitle: "Click to pick",
    icon: "Plus",
    action: { type: "system_passthrough" },
  };
}

// ─── Capture du raccourci (équivalent de capture_trigger_start du hook natif) ───
export type CapturedTrigger = Partial<TriggerBinding> & { kind: "mouse" | "key"; label: string };
type CaptureKinds = { key: boolean; mouse: boolean };

let captureKinds: CaptureKinds | null = null;

export function startWebCapture(kinds: CaptureKinds = { key: true, mouse: true }): void {
  captureKinds = kinds;
}

export function stopWebCapture(): void {
  captureKinds = null;
}

export function isWebCapturing(): boolean {
  return captureKinds !== null;
}

// Libellés des boutons, ceux des préréglages de l'appli
export const MOUSE_BUTTON_LABELS: Record<TriggerBinding["mouseButton"], string> = {
  MiddleClick: "Middle Click (MB3)",
  Mouse4: "Mouse 4 (Back Thumb)",
  Mouse5: "Mouse 5 (Forward Thumb)",
};

// MouseEvent.button → bouton connu de l'appli (le clic gauche et le clic droit n'en sont pas)
export function mouseButtonFromEvent(button: number): TriggerBinding["mouseButton"] | null {
  if (button === 1) return "MiddleClick";
  if (button === 3) return "Mouse4";
  if (button === 4) return "Mouse5";
  return null;
}

const MODIFIER_KEYS = ["Control", "Shift", "Alt", "Meta", "AltGraph", "OS"];

export function isModifierKey(e: KeyboardEvent): boolean {
  return MODIFIER_KEYS.includes(e.key);
}

// Nom de touche comme VkToName du hook natif : lettres en capitales, chiffres, F1…F24, Space…
// Lettres et chiffres d'après keyCode (code virtuel, celui du clavier AZERTY ou QWERTY réel),
// pas d'après e.code (position physique : la touche A d'un AZERTY donnerait « Q »).
export function keyNameFromEvent(e: KeyboardEvent): string {
  const code = e.code || "";
  const vk = e.keyCode || 0;
  if (vk >= 65 && vk <= 90) return String.fromCharCode(vk);
  if (vk >= 48 && vk <= 57) return String.fromCharCode(vk);
  if (/^Numpad[0-9]$/.test(code)) return `Num${code.slice(6)}`;
  if (/^F[0-9]{1,2}$/.test(code)) return code;
  if (code === "Space" || e.key === " ") return "Space";
  if (code.startsWith("Arrow")) return code.slice(5);
  if (e.key.length === 1) return e.key.toUpperCase();
  return e.key || code;
}

export function capturedFromKey(e: KeyboardEvent): CapturedTrigger {
  const key = keyNameFromEvent(e);
  const parts: string[] = [];
  if (e.ctrlKey) parts.push("Ctrl");
  if (e.altKey) parts.push("Alt");
  if (e.shiftKey) parts.push("Shift");
  if (e.metaKey) parts.push("Win");
  parts.push(key);
  return {
    kind: "key",
    key,
    vk: e.keyCode || 0,
    ctrl: e.ctrlKey,
    alt: e.altKey,
    shift: e.shiftKey,
    win: e.metaKey,
    label: parts.join("+"),
  };
}

export function capturedFromMouse(btn: TriggerBinding["mouseButton"]): CapturedTrigger {
  return {
    kind: "mouse",
    mouseButton: btn,
    ctrl: false,
    alt: false,
    shift: false,
    win: false,
    label: MOUSE_BUTTON_LABELS[btn],
  };
}

/**
 * Appelée par la couche web à chaque keydown / mousedown (phase de capture).
 * Rend true si l'événement a servi à enregistrer le raccourci.
 */
export function feedWebCapture(e: KeyboardEvent | MouseEvent): boolean {
  if (!captureKinds) return false;
  if (e instanceof KeyboardEvent) {
    if (!captureKinds.key || e.repeat || isModifierKey(e) || e.key === "Escape") return false;
    e.preventDefault();
    e.stopPropagation();
    captureKinds = null;
    emitLocalEvent("trigger:captured", capturedFromKey(e));
    return true;
  }
  const btn = mouseButtonFromEvent(e.button);
  if (!captureKinds.mouse || !btn) return false;
  e.preventDefault();
  e.stopPropagation();
  captureKinds = null;
  emitLocalEvent("trigger:captured", capturedFromMouse(btn));
  return true;
}

// ─── Pont : wheelBridge du build web passe par ici ───
type BridgeLike = {
  onEvent: <T = unknown>(channel: string, listener: (payload: T) => void) => () => void;
  setOverlayState: (payload: { open: boolean; locked?: boolean; typingInTool?: boolean }) => void;
  setOverlayInteractive: (interactive: boolean, focusableInput?: boolean) => void;
  startTriggerCapture: () => Promise<{ ok: boolean }>;
  stopTriggerCapture: () => Promise<{ ok: boolean }>;
  triggerTestOverlay: () => Promise<{ ok: boolean }>;
};

// Ouvre la roue dans la page, branchée par WebDemoLayer
let openTestWheel: (() => void) | null = null;
export function setWebTestWheelOpener(fn: (() => void) | null): void {
  openTestWheel = fn;
}

export function withWebDemo<B extends BridgeLike>(base: B): B {
  const overrides: Partial<BridgeLike> = {
    // Abonnés : ceux du shim de Kaona Studio + le bus local
    onEvent: (channel, listener) => {
      const offBase = base.onEvent(channel, listener);
      const offLocal = onLocalEvent(channel, listener as Listener);
      return () => {
        offBase();
        offLocal();
      };
    },
    setOverlayState: (payload) => {
      webOverlayState.open = !!payload?.open;
      webOverlayState.locked = !!payload?.open && !!payload?.locked;
      return base.setOverlayState(payload);
    },
    setOverlayInteractive: (interactive, focusableInput) => {
      if (interactive && webOverlayState.open) webOverlayState.locked = true;
      return base.setOverlayInteractive(interactive, focusableInput);
    },
    startTriggerCapture: async () => {
      startWebCapture();
      return { ok: true };
    },
    stopTriggerCapture: async () => {
      stopWebCapture();
      return { ok: true };
    },
    // « Test wheel » : la roue s'ouvre dans la page, verrouillée, comme sur le bureau
    triggerTestOverlay: async () => {
      if (openTestWheel) {
        openTestWheel();
        return { ok: true };
      }
      return base.triggerTestOverlay();
    },
  };
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && prop in overrides) {
        return overrides[prop as keyof BridgeLike];
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

// Installé dès le chargement du module, avant que wheelBridge.ts ne lise window.kaonaWheel.
// Le shim de Kaona Studio (script classique dans <head>) l'a déjà posé à ce moment-là.
if (IS_WEB_EMBED && typeof window !== "undefined" && window.kaonaWheel) {
  window.kaonaWheel = withWebDemo(window.kaonaWheel);
}
