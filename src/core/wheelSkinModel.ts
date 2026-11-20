import type { WheelProfile, WheelSkinId, WheelRingMode, WheelSlice } from "../types/wheel";

export interface WheelSkinMeta {
  id: WheelSkinId;
  icon: string;
  labelFr: string;
  labelEn: string;
  descFr: string;
  descEn: string;
}

export const WHEEL_SKINS: WheelSkinMeta[] = [
  {
    id: "kaona_glass",
    icon: "Disc",
    labelFr: "Verre Kaona",
    labelEn: "Kaona Glass",
    descFr: "Secteurs continus obsidienne & halo fin",
    descEn: "Obsidian continuous sectors & fine halo",
  },
  {
    id: "floating_pills",
    icon: "LayoutGrid",
    labelFr: "Bulles Flottantes",
    labelEn: "Floating Pills",
    descFr: "Capsules indépendantes sans disque de fond",
    descEn: "Floating rounded pills with no background disk",
  },
  {
    id: "minimal_orbit",
    icon: "Compass",
    labelFr: "Orbite Épurée",
    labelEn: "Minimal Orbit",
    descFr: "Anneau continu sans cloisons & arc glissant",
    descEn: "Seamless ring with sliding accent arc",
  },
  {
    id: "tactical_hud",
    icon: "Crosshair",
    labelFr: "HUD Précision",
    labelEn: "Tactical HUD",
    descFr: "Graduations 360°, entailles franches & réticule",
    descEn: "360° degree ticks, crisp gaps & reticle",
  },
  {
    id: "soft_aura",
    icon: "Sparkles",
    labelFr: "Aura Velours",
    labelEn: "Soft Aura",
    descFr: "Sans bordures dures, halo organique Kaona",
    descEn: "Borderless sectors with soft ambient glow",
  },
  {
    id: "compact_zen",
    icon: "Minimize2",
    labelFr: "Zen Compact",
    labelEn: "Compact Zen",
    descFr: "Format réduit (-20 %) & icônes pures",
    descEn: "Compact footprint (-20%) & pure icons",
  },
];

export interface WheelRingModeMeta {
  id: WheelRingMode;
  icon: string;
  labelFr: string;
  labelEn: string;
  descFr: string;
  descEn: string;
}

export const WHEEL_RING_MODES: WheelRingModeMeta[] = [
  {
    id: "paged_single",
    icon: "Disc",
    labelFr: "1 Épaisseur (Molette = Page 2)",
    labelEn: "Single Ring (Scroll = Page 2)",
    descFr: "Une seule épaisseur épurée ; la molette bascule vers la 2e page si besoin",
    descEn: "Clean single button layer; scroll wheel flips to Page 2 on demand",
  },
  {
    id: "single",
    icon: "CircleDot",
    labelFr: "1 Épaisseur Pure",
    labelEn: "Pure Single Ring",
    descFr: "Uniquement l’anneau principal, zéro couronne secondaire",
    descEn: "Primary ring only, zero secondary ring",
  },
  {
    id: "dual",
    icon: "Layers",
    labelFr: "2 Couronnes Concentriques",
    labelEn: "Dual Concentric Rings",
    descFr: "Anneau 1 contextuel + Anneau 2 système affichés ensemble",
    descEn: "Inner contextual Ring 1 + outer system Ring 2",
  },
];

export const TILE_COUNT_PRESETS = [4, 6, 8, 10, 12] as const;

const EXTRA_FALLBACK_SLICES: WheelSlice[] = [
  {
    id: "extra_clip",
    label: "Presse-papiers",
    subtitle: "60 éléments",
    icon: "Clipboard",
    action: { type: "tool_open", tool: "clipboard" },
  },
  {
    id: "extra_pick",
    label: "Pipette HEX",
    subtitle: "Pixel écran",
    icon: "Pipette",
    action: { type: "color_picker", format: "HEX" },
  },
  {
    id: "extra_snap",
    label: "Snapper",
    subtitle: "Grille écran",
    icon: "LayoutGrid",
    action: { type: "tool_open", tool: "snapper" },
  },
  {
    id: "extra_timer",
    label: "Pomodoro",
    subtitle: "Focus 25m",
    icon: "Timer",
    action: { type: "tool_open", tool: "timer" },
  },
  {
    id: "extra_calc",
    label: "Conversion",
    subtitle: "Maths & Unités",
    icon: "Sliders",
    action: { type: "tool_open", tool: "converter" },
  },
  {
    id: "extra_qr",
    label: "QR Code",
    subtitle: "Partage mobile",
    icon: "Grid2x2",
    action: { type: "tool_open", tool: "qrcode" },
  },
];

/**
 * Resizes profile.ring1 to targetCount (4..12) WITHOUT losing previously configured slices!
 * Switching 8 -> 4 preserves North (0), East (2), South (4), West (6) and stashes all 8 so 4 -> 8 restores everything.
 */
export function resizeProfileRing1NonDestructive(
  profile: WheelProfile,
  targetCount: number
): WheelProfile {
  const clamped = Math.max(4, Math.min(12, Math.round(targetCount)));
  if (profile.ring1.length === clamped) return profile;

  // Merge latest user edits from profile.ring1 back into the stashed pool
  const prevStash = Array.isArray(profile.stashedRing1) ? [...profile.stashedRing1] : [];
  const byId = new Map<string, WheelSlice>();
  for (const s of prevStash) byId.set(s.id, s);
  for (const s of profile.ring1) byId.set(s.id, s);

  let pool: WheelSlice[];
  if (prevStash.length >= profile.ring1.length) {
    pool = prevStash.map((s) => byId.get(s.id) || s);
    for (const s of profile.ring1) {
      if (!pool.some((p) => p.id === s.id)) {
        pool.push(s);
      }
    }
  } else {
    pool = [...profile.ring1];
  }

  let nextRing1: WheelSlice[];
  if (clamped === 4 && pool.length >= 8) {
    // Keep exact North / East / South / West cardinal directions!
    nextRing1 = [pool[0], pool[2], pool[4], pool[6]];
  } else if (clamped === 6 && pool.length >= 8) {
    nextRing1 = [pool[0], pool[1], pool[2], pool[4], pool[6], pool[7]];
  } else if (clamped <= pool.length) {
    nextRing1 = pool.slice(0, clamped);
  } else {
    nextRing1 = [...pool];
    let fbIdx = 0;
    while (nextRing1.length < clamped) {
      const tpl = EXTRA_FALLBACK_SLICES[fbIdx % EXTRA_FALLBACK_SLICES.length];
      fbIdx++;
      nextRing1.push({
        ...tpl,
        id: `${profile.id}_sl_${Date.now()}_${nextRing1.length}`,
      });
    }
    pool = [...nextRing1];
  }

  return {
    ...profile,
    ring1: nextRing1,
    stashedRing1: pool,
  };
}

/**
 * Strips verbose parenthetical suffixes like "Global (MX Master 3)" -> "Global"
 * so the Hub header fits cleanly inside the circular chord without ever clipping.
 */
export function shortProfileLabel(rawName: string): string {
  if (!rawName) return "Global";
  const withoutParens = rawName.replace(/\s*\([^)]*\)/g, "").trim();
  if (withoutParens.length <= 15) return withoutParens;
  return withoutParens.slice(0, 14).trim() + "…";
}
