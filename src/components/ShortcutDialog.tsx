import { useEffect, useMemo, useState } from "react";
import { FloatPortal, KeyCaps } from "./StudioShell";
import { KaonaToggle } from "./KaonaToggle";
import { chordFromEvent, checkChord, type CapturedChord, type ShortcutMap, type UserShortcut } from "../core/shortcuts";
import { ts } from "../core/i18nShell";
import type { SupportedLocale } from "../types/wheel";

interface Props {
  locale: SupportedLocale;
  isMac: boolean;
  /** Id of the action the shortcut is for, and its display name. */
  actionId: string;
  actionName: string;
  /** Display names of the other actions, to name a conflict. */
  names: Record<string, string>;
  current: UserShortcut | undefined;
  all: ShortcutMap;
  /** Global shortcuts need the desktop app. */
  canGlobal: boolean;
  onSave: (next: UserShortcut | null) => Promise<{ ok: boolean; reason?: string }>;
  onClose: () => void;
}

/** Listens to the keys, shows them as separate keys, names the conflicts and refuses what cannot work. */
export function ShortcutDialog({ locale, isMac, actionId, actionName, names, current, all, canGlobal, onSave, onClose }: Props) {
  const [chord, setChord] = useState<CapturedChord | null>(null);
  const [global, setGlobal] = useState(current?.global === true);
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
        e.preventDefault();
        onClose();
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      setFailure(null);
      setChord(chordFromEvent(e, isMac));
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [isMac, onClose]);

  const shown = chord ? chord.keys : current ? current.keys : [];
  const problem = useMemo(() => (chord && chord.complete ? checkChord(chord, isMac, actionId, all) : null), [chord, isMac, actionId, all]);

  const message = (() => {
    if (failure === "taken") return ts(locale, "shortcut.taken");
    if (!problem || problem.kind === "none") return "";
    switch (problem.kind) {
      case "needMod":
        return ts(locale, "shortcut.needMod");
      case "altGr":
        return ts(locale, "shortcut.altGr");
      case "option":
        return ts(locale, "shortcut.option");
      case "app":
        return ts(locale, "shortcut.conflictApp").replace("{name}", names[problem.actionId] || problem.actionId);
      case "kaona":
        return ts(locale, "shortcut.conflictKaona").replace("{name}", problem.app);
    }
  })();

  const canSave = Boolean(chord && chord.complete && problem && problem.kind === "none");

  const save = async () => {
    if (!chord || !canSave) return;
    const next: UserShortcut = { keys: chord.keys, accel: chord.accel, global: global && canGlobal };
    const res = await onSave(next);
    if (!res.ok) setFailure(res.reason || "taken");
  };

  return (
    <FloatPortal>
    <div className="kg-modal" role="dialog" aria-modal="true" aria-label={actionName} onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="kg-modal__card kg-float">
        <h2 className="kg-modal__title">{ts(locale, "shortcut.dialogTitle").replace("{name}", actionName)}</h2>
        <div className="kg-modal__keys" aria-live="polite">
          {shown.length > 0 ? <KeyCaps keys={shown} /> : <span className="kg-modal__hint">{ts(locale, "shortcut.press")}</span>}
        </div>
        <p className="kg-modal__msg" role="alert">{message}</p>
        {canGlobal && (
          <label className="kg-modal__check">
            <KaonaToggle checked={global} onChange={setGlobal} />
            <span>{ts(locale, "shortcut.global")}</span>
          </label>
        )}
        <div className="kg-modal__actions">
          {current && (
            <button type="button" className="k-aura k-aura--ghost k-aura--sm" onClick={() => void onSave(null).then(onClose)}>
              <span className="k-lab">{ts(locale, "shortcut.remove")}</span>
            </button>
          )}
          <span className="kg-modal__spacer" />
          <button type="button" className="k-liquid k-liquid--sm" onClick={onClose}>
            <span className="k-lab">{ts(locale, "shortcut.cancel")}</span>
          </button>
          <button type="button" className="k-liquid k-liquid--accent k-liquid--sm" disabled={!canSave} onClick={() => void save()}>
            <span className="k-lab">{ts(locale, "shortcut.save")}</span>
          </button>
        </div>
      </div>
    </div>
    </FloatPortal>
  );
}
