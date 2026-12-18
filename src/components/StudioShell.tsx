import React, { useCallback, useEffect, useState } from "react";
import { createPortal } from "react-dom";


/** Separator of the keys of a shortcut inside a data-kg-tip-kbd attribute. */
export const KEY_SEPARATOR = "\u001f";

/** A shortcut, each key in its own small cap. */
/** Renders floating windows (menus, dialogs) under <body>, outside any blurred panel, so their own blur sees what is behind. */
export function FloatPortal({ children }: { children: React.ReactNode }): React.ReactElement {
  return createPortal(children, document.body);
}

export function KeyCaps({ keys, className = "" }: { keys: string[]; className?: string }) {
  return (
    <span className={`kg-keys ${className}`.trim()}>
      {keys.map((k, i) => (
        <kbd key={`${i}-${k}`} className="kg-kbd">
          {k}
        </kbd>
      ))}
    </span>
  );
}

let layer: HTMLDivElement | null = null;

/** Root layer (end of <body>) for tooltips: above every panel, never clipped by one. */
function getFloatingLayer(): HTMLDivElement {
  if (layer && layer.isConnected) return layer;
  layer = document.createElement("div");
  layer.className = "kg-layer";
  document.body.appendChild(layer);
  return layer;
}

const SIDEBAR_STORAGE_KEY = "kaona:sidebarCollapsed";

function readCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null;
  if (!el) return false;
  if (el.isContentEditable) return true;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/**
 * Collapsed state of the Studio sidebar (icon rail), kept across launches.
 * Ctrl B (Cmd B on macOS) toggles it, except while typing in a field or while a
 * shortcut is being recorded (recorders stop the key event first).
 */
/**
 * Width of a resizable panel: kept in localStorage, clamped to [min, max]. `edge` is the side of
 * the panel where the grip sits ("end": the panel grows when the pointer moves toward the
 * content, as for a left sidebar; "start": the opposite, as for a right panel). Mirrored in RTL.
 */
export function usePanelWidth(storageKey: string, initial: number, min: number, max: number, edge: "start" | "end") {
  const [width, setWidth] = useState<number>(() => {
    try {
      const v = Number(localStorage.getItem(storageKey));
      if (Number.isFinite(v) && v >= min && v <= max) return v;
    } catch {
      /* default width */
    }
    return initial;
  });
  const onGripPointerDown = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture?.(e.pointerId);
    const rtl = document.documentElement.dir === "rtl";
    const x0 = e.clientX;
    const w0 = width;
    let last = w0;
    const sign = (edge === "end" ? 1 : -1) * (rtl ? -1 : 1);
    const onMove = (ev: PointerEvent) => {
      last = Math.max(min, Math.min(max, Math.round(w0 + sign * (ev.clientX - x0))));
      setWidth(last);
    };
    const onUp = () => {
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onUp);
      target.removeEventListener("pointercancel", onUp);
      try {
        localStorage.setItem(storageKey, String(last));
      } catch {
        /* the width lasts for this session */
      }
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onUp);
    target.addEventListener("pointercancel", onUp);
  };
  const reset = () => {
    setWidth(initial);
    try {
      localStorage.removeItem(storageKey);
    } catch {
      /* ignore */
    }
  };
  return { width, onGripPointerDown, reset };
}

export function useSidebarCollapsed(): [boolean, () => void] {
  const [collapsed, setCollapsed] = useState<boolean>(readCollapsed);

  const toggle = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_STORAGE_KEY, next ? "1" : "0");
      } catch {}
      return next;
    });
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.repeat || e.altKey || e.shiftKey) return;
      if (!(e.ctrlKey || e.metaKey) || e.key.toLowerCase() !== "b") return;
      if (isTypingTarget(e.target)) return;
      e.preventDefault();
      toggle();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [toggle]);

  return [collapsed, toggle];
}

type TipState = { label: string; kbd: string; x: number; y: number; rtl: boolean } | null;

/**
 * Translucent tooltip for any element carrying `data-kg-tip` (and optionally
 * `data-kg-tip-kbd`), drawn in the floating layer beside the element: after it
 * in the reading direction, vertically centred on it.
 */
export function ShellTooltip(): React.ReactElement | null {
  const [tip, setTip] = useState<TipState>(null);

  useEffect(() => {
    let current: HTMLElement | null = null;
    const show = (el: HTMLElement) => {
      const label = el.getAttribute("data-kg-tip");
      if (!label) return;
      current = el;
      const r = el.getBoundingClientRect();
      const rtl = getComputedStyle(el).direction === "rtl";
      setTip({
        label,
        kbd: el.getAttribute("data-kg-tip-kbd") || "",
        x: rtl ? window.innerWidth - r.left + 8 : r.right + 8,
        y: r.top + r.height / 2,
        rtl,
      });
    };
    const hide = () => {
      current = null;
      setTip(null);
    };
    const onOver = (e: Event) => {
      const el = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-kg-tip]");
      if (el && el !== current) show(el);
      else if (!el && current) hide();
    };
    const onFocus = (e: FocusEvent) => {
      const el = (e.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-kg-tip]");
      if (el && (e.target as HTMLElement).matches(":focus-visible")) show(el);
    };
    document.addEventListener("pointerover", onOver);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide, true);
    window.addEventListener("blur", hide);
    window.addEventListener("scroll", hide, true);
    return () => {
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide, true);
      window.removeEventListener("blur", hide);
      window.removeEventListener("scroll", hide, true);
    };
  }, []);

  if (!tip) return null;
  const style: React.CSSProperties = tip.rtl
    ? { right: tip.x, top: tip.y }
    : { left: tip.x, top: tip.y };
  return createPortal(
    <div className="kg-tip" role="tooltip" style={style}>
      <span>{tip.label}</span>
      {tip.kbd && <KeyCaps keys={tip.kbd.split(KEY_SEPARATOR)} />}
    </div>,
    getFloatingLayer()
  );
}
