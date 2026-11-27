/**
 * Typed bridge for Kaona Kit 1.1.0 (vendor/kaona-kit/1.1.0/).
 * Never modifies the vendored kit files; exposes non-blocking wrappers for
 * KaonaSons and KaonaMotion with strict "0 ms" wheel guardrails.
 */

export type KaonaSoundId =
  | "hover"
  | "click"
  | "toggle-on"
  | "toggle-off"
  | "open"
  | "close"
  | "notify"
  | "message"
  | "chime"
  | "drop"
  | "done"
  | "cancel"
  | "error"
  | "copy"
  | "shutter";

export interface KaonaSonsApi {
  version?: string;
  jouer: (id: KaonaSoundId | string, opts?: { volume?: number; pan?: number }) => boolean;
  volume: (v?: number) => number;
  couper: (muted?: boolean) => boolean;
  etat: () => "aucun" | "running" | "suspended";
  ecouter: (root?: Document | Element) => () => void;
}

export interface KaonaMotionApi {
  version?: string;
  calm: () => boolean;
  swap: (el: Element | null, value: string, opts?: { html?: boolean }) => boolean;
  check: (opts?: { draw?: boolean; delay?: number; className?: string }) => SVGSVGElement;
  drawCheck: (svg: SVGSVGElement | null, opts?: { delay?: number }) => boolean;
  shake: (el: Element | null) => boolean;
  invalid: (el: Element | null) => boolean;
  valid: (el: Element | null, ms?: number) => void;
  flash: (el: Element | null, then?: () => void, ev?: Event) => boolean;
  flip: <T>(
    items: Element | Element[] | (() => Element[]),
    mutate: () => T,
    opts?: { duration?: number; easing?: string; stagger?: number; enter?: boolean }
  ) => T;
  leave: (el: Element | null, then?: () => void) => boolean;
  closeShrink: (el: Element | null, then?: () => void) => boolean;
  openGrow: (el: Element | null) => boolean;
  toast: (opts: {
    title?: string;
    text?: string;
    when?: string;
    icon?: Element | string;
    actions?: Array<{ label: string; run: () => void }>;
    timeout?: number;
    sound?: KaonaSoundId | false;
    onClose?: () => void;
  }) => { id: string; el: HTMLElement; close: () => void } | null;
  toasts: {
    configure: (opts: { label?: string; closeLabel?: string }) => void;
    close: (id: string) => void;
    closeAll: () => void;
    list: () => unknown[];
    silence: (silent?: boolean) => boolean;
  };
  /** 1.1.0: frosted-glass dropdown replacing opaque native <select>s. */
  select?: {
    enhance: (
      selectEl: HTMLSelectElement,
      opts?: { label?: string; align?: "left" | "right"; maxHeight?: number; className?: string }
    ) => KaonaSelectHandle | null;
  };
}

export interface KaonaSelectHandle {
  el: HTMLElement;
  open: () => void;
  close: () => void;
  getValue: () => string;
  setValue: (v: string) => void;
  /** Re-reads the native <select> options and value. */
  refresh: () => void;
  destroy: () => void;
}

declare global {
  interface Window {
    KaonaSons?: KaonaSonsApi;
    KaonaMotion?: KaonaMotionApi;
  }
}

export const KAONA_SONS_STORAGE_KEY = "kaona:sons";

export function getKaonaSons(): KaonaSonsApi | null {
  if (typeof globalThis === "undefined") return null;
  return ((globalThis as unknown as { KaonaSons?: KaonaSonsApi }).KaonaSons) ?? null;
}

export function getKaonaMotion(): KaonaMotionApi | null {
  if (typeof globalThis === "undefined") return null;
  return ((globalThis as unknown as { KaonaMotion?: KaonaMotionApi }).KaonaMotion) ?? null;
}

/** Non-blocking sound playback: never delays wheel action or IPC dispatch. */
export function playKaonaSound(
  id: KaonaSoundId,
  opts?: { volume?: number; pan?: number }
): boolean {
  const api = getKaonaSons();
  if (!api) return false;
  try {
    return api.jouer(id, opts);
  } catch {
    return false;
  }
}

export function isKaonaSoundMuted(): boolean {
  const api = getKaonaSons();
  if (api) {
    try {
      return api.couper();
    } catch {
      return false;
    }
  }
  try {
    return typeof localStorage !== "undefined" && localStorage.getItem(KAONA_SONS_STORAGE_KEY) === "off";
  } catch {
    return false;
  }
}

export function setKaonaSoundMuted(muted: boolean): boolean {
  const api = getKaonaSons();
  if (api) {
    try {
      return api.couper(muted);
    } catch {
      return muted;
    }
  }
  try {
    if (typeof localStorage !== "undefined") {
      if (muted) localStorage.setItem(KAONA_SONS_STORAGE_KEY, "off");
      else localStorage.removeItem(KAONA_SONS_STORAGE_KEY);
    }
  } catch {}
  return muted;
}

export function setKaonaSoundVolume(volume: number): number {
  const clamped = Math.max(0, Math.min(1, Number.isFinite(volume) ? volume : 0.8));
  const api = getKaonaSons();
  if (!api) return clamped;
  try {
    return api.volume(clamped);
  } catch {
    return clamped;
  }
}

/**
 * 0 ms guard for Kaona Wheel (s13·w1):
 * Calls KaonaMotion.flash(sectorEl) WITHOUT a callback so the action executes
 * immediately in parallel, never delayed by 180 ms.
 */
export function flashSectorNow(sectorEl: Element | null | undefined): boolean {
  if (!sectorEl) return false;
  const motion = getKaonaMotion();
  if (!motion || typeof motion.flash !== "function") return false;
  try {
    return motion.flash(sectorEl);
  } catch {
    return false;
  }
}

export function shakeElement(el: Element | null | undefined): boolean {
  if (!el) return false;
  const motion = getKaonaMotion();
  if (!motion || typeof motion.shake !== "function") return false;
  try {
    return motion.shake(el);
  } catch {
    return false;
  }
}

export function markFieldInvalid(el: Element | null | undefined): boolean {
  if (!el) return false;
  const motion = getKaonaMotion();
  if (!motion || typeof motion.invalid !== "function") return false;
  try {
    return motion.invalid(el);
  } catch {
    return false;
  }
}

export function isMotionCalm(): boolean {
  const motion = getKaonaMotion();
  if (motion && typeof motion.calm === "function") {
    try {
      return motion.calm();
    } catch {
      return false;
    }
  }
  if (typeof document !== "undefined") {
    const html = document.documentElement;
    if (
      html.classList.contains("kaona-calm") ||
      html.classList.contains("kaona-lite") ||
      html.dataset.perf === "low"
    ) {
      return true;
    }
  }
  return false;
}
