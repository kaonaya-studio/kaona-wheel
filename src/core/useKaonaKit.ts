/**
 * React hooks for Kaona Kit 1.2.0 (kaona-os HANDOFFS/27), Studio windows only.
 * The radial overlay never uses them: the wheel opens and fires at 0 ms.
 *
 * React and the kit share the DOM safely here:
 *  - pill only prepends its own <span class="kpill"> into the host;
 *  - cascade only animates (no DOM change);
 *  - highlight wraps text in <mark>: it is only run inside <HighlightText>,
 *    whose <span> is re-created (new React key) whenever the query changes,
 *    so React never updates a text node the kit has split.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from "react";
import { cascadeIn, getKaonaMotion, slidePill } from "./kaonaKit";

/**
 * The highlight that slides to the active item of a row of buttons (s3·a3).
 * Items carry data-kpill-key; the host is the row container.
 */
export function useKaonaPill(hostRef: RefObject<HTMLElement | null>, activeKey: string | number | null | undefined): void {
  const first = useRef(true);
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const active = activeKey == null ? null : host.querySelector(`:scope > [data-kpill-key="${String(activeKey)}"]`);
    slidePill(host, active, first.current ? { instant: true } : undefined);
    first.current = false;
  }, [hostRef, activeKey]);

  // Layout changes (window resize, wrapping): move the pill without motion.
  useEffect(() => {
    const host = hostRef.current;
    if (!host || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      const active = activeKey == null ? null : host.querySelector(`:scope > [data-kpill-key="${String(activeKey)}"]`);
      slidePill(host, active, { instant: true });
    });
    ro.observe(host);
    return () => ro.disconnect();
  }, [hostRef, activeKey]);
}

/**
 * Results that arrive one after the other (s3·a2). Items carry data-kcascade-key;
 * while the user types, only new results move.
 */
export function useKaonaCascade(listRef: RefObject<HTMLElement | null>, signature: string): void {
  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    cascadeIn(list, { key: (el) => (el as HTMLElement).dataset.kcascadeKey || "" });
  }, [listRef, signature]);
}

/** Runs KaonaMotion.highlight on a span React re-creates for each query. */
export function useKaonaHighlight(spanRef: RefObject<HTMLElement | null>, query: string): void {
  useLayoutEffect(() => {
    const el = spanRef.current;
    const motion = getKaonaMotion();
    if (!el || !motion?.highlight || !query.trim()) return;
    try {
      motion.highlight(el, query);
    } catch {}
  }, [spanRef, query]);
}
