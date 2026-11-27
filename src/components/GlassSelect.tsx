import React, { useLayoutEffect, useRef } from "react";
import { getKaonaMotion, type KaonaSelectHandle } from "../core/kaonaKit";

/**
 * Native <select> dressed as KaonaMotion.select (Kaona Kit 1.1.0, frosted glass).
 * React keeps owning the native element (value, options, onChange); the kit menu
 * mirrors it and re-dispatches a native "change" that React's onChange receives.
 * `className` sizes the glass control (width, flex); without the kit the native
 * select stays visible with that same className.
 */
type GlassSelectProps = Omit<React.SelectHTMLAttributes<HTMLSelectElement>, "className"> & {
  className?: string;
  align?: "left" | "right";
};

export default function GlassSelect({ className, align, title, children, ...rest }: GlassSelectProps) {
  const ref = useRef<HTMLSelectElement>(null);
  const handle = useRef<KaonaSelectHandle | null>(null);

  useLayoutEffect(() => {
    const el = ref.current;
    const select = getKaonaMotion()?.select;
    if (!el || !select) return;
    const h = select.enhance(el, {
      label: title || el.getAttribute("aria-label") || undefined,
      align,
      className: ["k-glass-select", className].filter(Boolean).join(" "),
    });
    handle.current = h;
    return () => {
      handle.current = null;
      h?.destroy();
    };
  }, [align, className, title]);

  // After every render: options or value may have changed on the native select.
  // Rebuild the glass menu only when they did (the dashboard re-renders often).
  const lastSig = useRef("");
  useLayoutEffect(() => {
    const el = ref.current;
    const h = handle.current;
    if (!el || !h) return;
    let sig = el.value;
    for (const op of Array.from(el.options)) sig += "\u0002" + op.value + "\u0001" + op.textContent + (op.disabled ? "\u0003" : "");
    if (sig === lastSig.current) return;
    lastSig.current = sig;
    h.refresh();
  });

  return (
    <select ref={ref} title={title} className={className} {...rest}>
      {children}
    </select>
  );
}
