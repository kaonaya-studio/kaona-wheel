import { useEffect, useRef } from "react";
import { getKaonaMotion, type KaonaToggleHandle } from "../core/kaonaKit";

interface KaonaToggleProps {
  checked: boolean;
  onChange: (on: boolean) => void;
  /** Accessible name (already translated). Optional inside a <label>, which names the switch. */
  label?: string;
  disabled?: boolean;
  className?: string;
  /** Kit sound (toggle-on / toggle-off). Off by default: the kit never imposes a sound (HANDOFFS/27 §3.6). */
  sound?: boolean;
  /** Kept as data-kaona-setting on the switch. */
  setting?: string;
}

/**
 * Kaona Kit 1.2.0 toggle (s2·d2): the switch that stretches like a drop.
 * The kit owns its own <button role="switch"> inside this <span> (React renders
 * no child there), so React never reconciles kit-made DOM. Without the kit, a
 * plain checkbox keeps the setting usable.
 */
export function KaonaToggle({ checked, onChange, label, disabled = false, className, sound = false, setting }: KaonaToggleProps) {
  const hostRef = useRef<HTMLSpanElement | null>(null);
  const handleRef = useRef<KaonaToggleHandle | null>(null);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const hasKit = Boolean(getKaonaMotion()?.toggle?.create);

  useEffect(() => {
    const host = hostRef.current;
    const motion = getKaonaMotion();
    if (!host || !motion?.toggle?.create) return;
    let handle: KaonaToggleHandle | null = null;
    try {
      handle = motion.toggle.create({
        checked,
        label,
        disabled,
        className,
        sound,
        onChange: (on) => onChangeRef.current(on),
      });
      if (setting) handle.el.dataset.kaonaSetting = setting;
      host.appendChild(handle.el);
      handleRef.current = handle;
    } catch {
      handle = null;
    }
    return () => {
      try {
        handle?.destroy();
      } catch {}
      handleRef.current = null;
    };
    // Created once; later prop changes go through set() / attributes below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Every render: a change the app refused (or reverted) puts the switch back too.
  useEffect(() => {
    handleRef.current?.set(checked);
  });

  useEffect(() => {
    const el = handleRef.current?.el;
    if (!el) return;
    el.disabled = disabled;
    if (label) el.setAttribute("aria-label", label);
    else el.removeAttribute("aria-label");
  }, [disabled, label]);

  if (!hasKit) {
    return (
      <input
        type="checkbox"
        className={className}
        checked={checked}
        disabled={disabled}
        aria-label={label}
        data-kaona-setting={setting}
        onChange={(e) => onChange(e.target.checked)}
      />
    );
  }
  return <span ref={hostRef} className="inline-flex items-center shrink-0" />;
}
