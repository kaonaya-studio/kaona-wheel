import { useEffect, useRef } from "react";
import { getKaonaSons, KAONA_SOUND_GROUPS, type KaonaSoundGroup } from "../core/kaonaKit";

interface KaonaSoundSettingsProps {
  labels: {
    title: string;
    desc: string;
    types: string;
    groups: Record<KaonaSoundGroup, string>;
  };
  /** Called after the main switch changes (true = sounds on), to keep settings.soundHaptics in step. */
  onMasterChange: (on: boolean) => void;
}

/**
 * Kaona Kit 1.3.0 "Interface sounds" (kaona-studio HANDOFFS/35 §4): the kit's ready-made block,
 * KaonaSons.reglages(), the same in every Kaona app. The main switch (kaona:sons), then one switch
 * per sound type (kaona:sons:off), each a kit toggle. Wheel is a desktop app with a mouse, so the
 * six types are shown, "Hover" included. The kit owns the block's DOM inside this <div> (React
 * renders no child there); it is rebuilt only when the language changes.
 */
export function KaonaSoundSettings({ labels, onMasterChange }: KaonaSoundSettingsProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const onMasterRef = useRef(onMasterChange);
  onMasterRef.current = onMasterChange;
  const labelsKey = JSON.stringify(labels);

  useEffect(() => {
    const host = hostRef.current;
    const sons = getKaonaSons();
    if (!host || !sons?.reglages) return;
    let lastMuted = sons.couper();
    let block: ReturnType<NonNullable<typeof sons.reglages>> = null;
    try {
      block = sons.reglages(host, {
        labels: JSON.parse(labelsKey),
        groupes: KAONA_SOUND_GROUPS,
        onChange: ({ coupe }) => {
          if (coupe === lastMuted) return;
          lastMuted = coupe;
          onMasterRef.current(!coupe);
        },
      });
    } catch {
      block = null;
    }
    return () => {
      try {
        block?.destroy();
      } catch {}
    };
  }, [labelsKey]);

  return <div ref={hostRef} className="k-sounds" data-kaona-setting="sons" />;
}
