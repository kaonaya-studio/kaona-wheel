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
  const keyRef = useRef(activeKey);
  keyRef.current = activeKey;
  const findActive = (host: HTMLElement) =>
    keyRef.current == null ? null : host.querySelector(`:scope > [data-kpill-key="${String(keyRef.current)}"]`);

  // Every render, but only acts when the row or the active item changed: the row is
  // often mounted later than the hook (loading screen, a tab that opens), and must
  // then get its pill at once, so that the next click slides from it.
  const placed = useRef<{ host: HTMLElement | null; key: unknown }>({ host: null, key: undefined });
  useLayoutEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    const last = placed.current;
    if (last.host === host && last.key === activeKey) return;
    const instant = first.current || last.host !== host;
    placed.current = { host, key: activeKey };
    slidePill(host, findActive(host), instant ? { instant: true } : undefined);
    first.current = false;
  });

  // Layout changes (window resize, wrapping, a row that becomes visible): move the pill
  // without motion. One observer per host; a slide in progress is never cut short.
  const host = hostRef.current;
  useEffect(() => {
    const el = hostRef.current;
    if (!el || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      // A tab switch often resizes the row too: let the slide finish, then re-place.
      const pillEl = el.querySelector(":scope > .kpill");
      const running = pillEl ? pillEl.getAnimations() : [];
      if (running.length) {
        Promise.all(running.map((a) => a.finished)).then(
          () => slidePill(el, findActive(el), { instant: true }),
          () => {}
        );
        return;
      }
      slidePill(el, findActive(el), { instant: true });
    });
    ro.observe(el);
    return () => ro.disconnect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostRef, host]);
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
