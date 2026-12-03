// Marks the area being scrolled with .is-scrolling for a short moment: on macOS
// index.css shows the scrollbar thumb only under that class (CSS alone cannot
// tell that something is scrolling).

const HIDE_AFTER_MS = 800;

export function installSmartScrollbars(doc: Document = document): void {
  const timers = new WeakMap<Element, number>();
  doc.addEventListener(
    "scroll",
    (event) => {
      const el = event.target instanceof Element ? event.target : doc.scrollingElement;
      if (!el) return;
      el.classList.add("is-scrolling");
      window.clearTimeout(timers.get(el));
      timers.set(el, window.setTimeout(() => el.classList.remove("is-scrolling"), HIDE_AFTER_MS));
    },
    // Scroll events do not bubble: listen during the capture phase.
    { capture: true, passive: true }
  );
}
