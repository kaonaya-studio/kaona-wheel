/**
 * Typed bridge for Kaona Kit 1.3.0 (vendor/kaona-kit/1.3.0/, kaona-studio HANDOFFS/27 and 35).
 * 1.3.0: KaonaSons 1.1.0 filters every sound by its type (hover, click, toggles, notify,
 * feedback, windows) inside jouer(); the app adds no filter of its own.
 * Never modifies the vendored kit files; exposes non-blocking wrappers for
 * KaonaSons and KaonaMotion with strict "0 ms" wheel guardrails.
 * Every 1.2.0 brick sets its final state at once (value, aria-*, callback);
 * the motion only starts from the old look. Without the kit, or under a
 * guardrail (reduced motion, kaona-calm, kaona-lite, data-perf="low"), the
 * wrappers below apply the result directly.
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
  // ── 1.1.0 (kit 1.3.0): sound types ──
  groupes?: () => Array<{ id: KaonaSoundGroup; sons: KaonaSoundId[]; coupe: boolean }>;
  groupeCoupe?: (id: KaonaSoundGroup | string) => boolean;
  couperGroupe?: (id: KaonaSoundGroup | string, coupe?: boolean) => boolean;
  groupeDe?: (id: KaonaSoundId | string) => KaonaSoundGroup | null;
  jouerBrut?: (id: KaonaSoundId | string, opts?: { volume?: number; pan?: number }) => boolean;
  reglages?: (
    host: Element,
    opts: {
      labels: {
        title: string;
        desc?: string;
        types?: string;
        groups?: Partial<Record<KaonaSoundGroup, string>>;
      };
      groupes?: KaonaSoundGroup[];
      onChange?: (state: { coupe: boolean; groupes: string[] }) => void;
    }
  ) => { el: HTMLElement; refresh: () => void; destroy: () => void } | null;
}

/** The six sound types of the suite (kit 1.3.0, HANDOFFS/35 §2), in display order. */
export type KaonaSoundGroup = "hover" | "click" | "toggles" | "notify" | "feedback" | "windows";
export const KAONA_SOUND_GROUPS: KaonaSoundGroup[] = ["hover", "click", "toggles", "notify", "feedback", "windows"];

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
  // ── 1.2.0 (vague 2) ──
  pill?: (host: Element, active: Element | null, opts?: { instant?: boolean; duration?: number; className?: string }) => Element | null;
  toggle?: {
    create: (opts: {
      checked?: boolean;
      label?: string;
      labelledBy?: string;
      disabled?: boolean;
      className?: string;
      sound?: boolean | KaonaSoundId;
      onChange?: (on: boolean) => void;
    }) => KaonaToggleHandle;
  };
  themeRipple?: (
    origin: Element | Event,
    apply: () => void,
    opts?: { mode?: "cover" | "wave"; color?: string; duration?: number }
  ) => boolean;
  confirm?: (
    btn: HTMLElement,
    opts?: {
      label?: string;
      doneLabel?: string | ((r: unknown) => string);
      failLabel?: string;
      work?: Promise<unknown> | ((api: KaonaConfirmHandle) => Promise<unknown> | unknown);
      hold?: number;
      sound?: boolean | KaonaSoundId;
    }
  ) => KaonaConfirmHandle | null;
  cascade?: (
    items: Element | Element[],
    opts?: { key?: (el: Element) => string; stagger?: number; distance?: number; max?: number; container?: Element }
  ) => number;
  highlight?: ((root: Element, query: string, opts?: { min?: number; stagger?: number; max?: number }) => number) & {
    clear: (root: Element) => void;
  };
  undoBar?: (opts: {
    text: string;
    actionLabel: string;
    label?: string;
    timeout?: number;
    sound?: boolean | KaonaSoundId;
    onUndo?: () => void;
    onCommit?: () => void;
  }) => { el: HTMLElement | null; undo: () => void; commit: () => void; close: () => void };
  dissolve?: (
    target: Element | Element[],
    then: () => void,
    opts?: { mode?: "pop" | "sink" | "tiles"; stagger?: number; sound?: boolean | KaonaSoundId }
  ) => boolean;
  like?: ((btn: HTMLElement, on: boolean, opts?: { target?: Element | null; sound?: boolean | KaonaSoundId }) => boolean) & {
    icon: (opts?: { full?: boolean; className?: string }) => SVGSVGElement;
  };
}

export interface KaonaToggleHandle {
  el: HTMLButtonElement;
  checked: () => boolean;
  set: (on: boolean) => void;
  toggle: () => boolean;
  destroy: () => void;
}

export interface KaonaConfirmHandle {
  busy: () => boolean;
  progress: (p: number) => void;
  done: (text?: string) => void;
  fail: (text?: string) => void;
  reset: () => void;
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

// ── 1.2.0 wrappers: the result always happens, with or without the kit ──────

function motionCall<T>(run: (m: KaonaMotionApi) => T | undefined, fallback: () => T): T {
  const motion = getKaonaMotion();
  if (motion) {
    try {
      const r = run(motion);
      if (r !== undefined) return r;
    } catch {}
  }
  return fallback();
}

/** pill: the highlight that slides from the old item to `active` (s3·a3, s9·b5). Never blocks. */
export function slidePill(host: Element | null | undefined, active: Element | null | undefined, opts?: { instant?: boolean; duration?: number }): void {
  if (!host) return;
  motionCall((m) => (m.pill ? (m.pill(host, active ?? null, opts), true) : undefined), () => true);
}

/** themeRipple: `apply` always runs (at once in "wave" mode or under a guardrail). */
export function rippleTheme(origin: Element | Event | null | undefined, apply: () => void, opts?: { mode?: "cover" | "wave"; color?: string }): void {
  let applied = false;
  const once = () => {
    if (applied) return;
    applied = true;
    apply();
  };
  if (!origin) return once();
  motionCall((m) => (m.themeRipple ? (m.themeRipple(origin, once, opts), true) : undefined), () => (once(), true));
}

/** cascade: newly shown items arrive one after the other (s3·a2); with `key`, only new ones. */
export function cascadeIn(items: Element | null | undefined, opts?: { key?: (el: Element) => string; stagger?: number; distance?: number }): number {
  if (!items) return 0;
  return motionCall((m) => (m.cascade ? m.cascade(items, opts) : undefined), () => 0);
}

export type ConfirmOutcome = "done" | "fail" | "cancel";

/** Bridge results: { ok: true } done, { ok: false, error } failed, { ok: false } a dialog the user closed. */
export function bridgeOutcome(r: { ok?: boolean; error?: unknown } | null | undefined): ConfirmOutcome {
  if (r && r.ok) return "done";
  return r && r.error ? "fail" : "cancel";
}

/**
 * confirm: Save / Export / Import that confirm (s2·h3). `work` runs at once; the
 * button shows its work, then done (green, drawn check), fail (shakes) or, when
 * the user closed the file dialog, simply comes back. Without the kit, `work`
 * still runs. A second click while busy is ignored (returns null).
 */
export function confirmWork<T>(
  btn: HTMLElement | null | undefined,
  work: () => Promise<T> | T,
  labels: { label?: string; doneLabel?: string },
  outcome: (r: T) => ConfirmOutcome = () => "done"
): Promise<T> | null {
  if (btn && btn.dataset.kaonaBusy === "1") return null;
  const motion = getKaonaMotion();
  let c: KaonaConfirmHandle | null = null;
  if (btn && motion && motion.confirm) {
    try {
      c = motion.confirm(btn, { label: labels.label, sound: false });
    } catch {
      c = null;
    }
  }
  const result = Promise.resolve().then(work);
  if (c) {
    const handle = c;
    result.then(
      (r) => {
        const o = outcome(r);
        if (o === "done") handle.done(labels.doneLabel);
        else if (o === "fail") handle.fail();
        else handle.reset();
      },
      () => handle.fail()
    );
  }
  return result;
}

/** dissolve: the item goes away (s7·f1 pop, s15·g4 sink), then `then` removes it. `then` always runs once. */
export function dissolveThen(el: Element | null | undefined, then: () => void, opts?: { mode?: "pop" | "sink" | "tiles" }): void {
  let done = false;
  const once = () => {
    if (done) return;
    done = true;
    then();
  };
  if (!el) return once();
  motionCall((m) => (m.dissolve ? (m.dissolve(el, once, opts), true) : undefined), () => (once(), true));
}

/** undoBar: "Undo" with its countdown (s6·a8). Returns false when the kit is missing (no undo offered). */
export function offerUndo(opts: { text: string; actionLabel: string; onUndo: () => void; onCommit?: () => void; timeout?: number }): boolean {
  return motionCall(
    (m) => (m.undoBar ? (m.undoBar({ ...opts, timeout: opts.timeout ?? 5000, sound: false }), true) : undefined),
    () => false
  );
}

/** like: the heart for a favorite (s5·a3). Sets aria-pressed / .is-liked at once. */
export function likeFx(btn: HTMLElement | null | undefined, on: boolean): void {
  if (!btn) return;
  motionCall((m) => (m.like ? (m.like(btn, on, { sound: false }), true) : undefined), () => true);
}
