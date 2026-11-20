import type { WheelSkinId, WheelSlice } from "../types/wheel";

export interface RadialRadii {
  hubRadius: number;
  ring1Inner: number;
  ring1Outer: number;
  ring2Inner: number;
  ring2Outer: number;
  pushPastOuter: number;
}

export function getRadii(
  scale = 1.0,
  hasRing2 = true,
  skin: WheelSkinId = "kaona_glass"
): RadialRadii {
  const skinMult = skin === "compact_zen" ? 0.82 : 1.0;
  const s = Math.max(0.75, Math.min(1.35, scale)) * skinMult;
  return {
    hubRadius: Math.round((skin === "compact_zen" ? 64 : 70) * s),
    ring1Inner: Math.round((skin === "compact_zen" ? 70 : 76) * s),
    ring1Outer: Math.round((hasRing2 ? 166 : 172) * s),
    ring2Inner: Math.round(172 * s),
    ring2Outer: Math.round((hasRing2 ? 238 : 172) * s),
    pushPastOuter: Math.round((hasRing2 ? 302 : 240) * s),
  };
}

/**
 * Converts clockwise-from-top degrees (0° = North / Up, 90° = East / Right) to Cartesian (x, y).
 */
export function polarToCartesian(cx: number, cy: number, radius: number, angleDegFromTop: number) {
  const rad = ((angleDegFromTop - 90) * Math.PI) / 180.0;
  return {
    x: cx + radius * Math.cos(rad),
    y: cy + radius * Math.sin(rad),
  };
}

/**
 * Computes clockwise angle in [0, 360) where 0° is straight UP (12 o'clock), 90° is RIGHT (3 o'clock).
 */
export function pointToClockAngleDeg(dx: number, dy: number): number {
  let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
  if (deg < 0) deg += 360;
  return deg % 360;
}

/**
 * Builds an SVG path for an annular sector with subtle gap padding (in degrees).
 */
export function describeAnnularSector(
  cx: number,
  cy: number,
  innerR: number,
  outerR: number,
  startDeg: number,
  endDeg: number,
  gapDeg = 1.4
): string {
  const sDeg = startDeg + gapDeg * 0.5;
  const eDeg = endDeg - gapDeg * 0.5;
  const span = eDeg - sDeg;
  if (span <= 0.2) return "";

  const p1 = polarToCartesian(cx, cy, outerR, sDeg);
  const p2 = polarToCartesian(cx, cy, outerR, eDeg);
  const p3 = polarToCartesian(cx, cy, innerR, eDeg);
  const p4 = polarToCartesian(cx, cy, innerR, sDeg);
  const largeArc = span > 180 ? 1 : 0;

  return [
    `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`,
    `A ${outerR} ${outerR} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`,
    `L ${p3.x.toFixed(2)} ${p3.y.toFixed(2)}`,
    `A ${innerR} ${innerR} 0 ${largeArc} 0 ${p4.x.toFixed(2)} ${p4.y.toFixed(2)}`,
    "Z",
  ].join(" ");
}

/**
 * Builds an open SVG stroke arc path from startDeg to endDeg at radius r.
 */
export function describeArcStroke(
  cx: number,
  cy: number,
  r: number,
  startDeg: number,
  endDeg: number
): string {
  const span = Math.max(0.1, endDeg - startDeg);
  const p1 = polarToCartesian(cx, cy, r, startDeg);
  const p2 = polarToCartesian(cx, cy, r, startDeg + span);
  const largeArc = span > 180 ? 1 : 0;
  return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
}

/**
 * Maps a clock angle [0, 360) into slice index [0..count-1] where Slice 0 is centered at 0° (North / Up)!
 * That guarantees 4-slice / 8-slice wheels align naturally with Up (0), Right (2), Down (4), Left (6) MX Master 3 flicks.
 */
export function angleToSliceIndex(clockAngleDeg: number, count: number): number {
  if (count <= 0) return -1;
  const step = 360 / count;
  const shifted = (clockAngleDeg + step / 2) % 360;
  return Math.floor(shifted / step) % count;
}

export function sliceCenterAngleDeg(index: number, count: number): number {
  if (count <= 0) return 0;
  return ((index * 360) / count) % 360;
}

/**
 * Signed shortest angular difference (target - center) in [-180, +180].
 */
export function signedAngleDiffDeg(targetDeg: number, centerDeg: number): number {
  let diff = ((targetDeg - centerDeg + 540) % 360) - 180;
  if (diff === -180) diff = 180;
  return diff;
}

export interface RadialHitResult {
  zone: "hub" | "ring1" | "ring2" | "push_past";
  distance: number;
  angleDeg: number;
  activeRing: 1 | 2;
  sliceIndex: number;
  slice: WheelSlice | null;
  subSliceIndex: number;
  arcPercent: number | null;
}

export function resolveRadialHit(params: {
  dx: number;
  dy: number;
  ring1: WheelSlice[];
  ring2: WheelSlice[];
  scale?: number;
  skin?: WheelSkinId;
  forcedRing?: 1 | 2 | null;
  lockedPushPast?: { ring: 1 | 2; sliceIndex: number } | null;
  bloomedRing1Slice?: number | null;
}): RadialHitResult {
  const {
    dx,
    dy,
    ring1,
    ring2,
    scale = 1.0,
    skin = "kaona_glass",
    forcedRing = null,
    lockedPushPast = null,
    bloomedRing1Slice = null,
  } = params;
  const hasRing2 = ring2.length > 0;
  const radii = getRadii(scale, hasRing2, skin);
  const dist = Math.hypot(dx, dy);
  const angleDeg = pointToClockAngleDeg(dx, dy);

  if (dist < radii.hubRadius && !lockedPushPast) {
    return {
      zone: "hub",
      distance: dist,
      angleDeg,
      activeRing: forcedRing || 1,
      sliceIndex: -1,
      slice: null,
      subSliceIndex: -1,
      arcPercent: null,
    };
  }

  // Helper to evaluate a Push-Past hit on a specific (ring, sliceIndex)
  const evaluatePushPast = (
    targetRing: 1 | 2,
    targetSliceIdx: number,
    minDist: number
  ): RadialHitResult | null => {
    const pSlices = targetRing === 2 ? ring2 : ring1;
    const pSlice = pSlices[targetSliceIdx] || null;
    if (!pSlice || !pSlice.pushPast || dist < minDist) return null;

    const cAngle = sliceCenterAngleDeg(targetSliceIdx, pSlices.length);
    const relAngle = signedAngleDiffDeg(angleDeg, cAngle);
    // Release Push-Past if cursor swings far outside the fan/arc corridor (> 82°)
    if (Math.abs(relAngle) > 82) return null;

    if (pSlice.pushPast.mode === "sub_fan" && pSlice.pushPast.items.length > 0) {
      const items = pSlice.pushPast.items;
      const totalSpan = Math.min(130, items.length * 26);
      const halfSpan = totalSpan / 2;
      const clamped = Math.max(-halfSpan + 0.01, Math.min(halfSpan - 0.01, relAngle));
      const subIdx = Math.min(
        items.length - 1,
        Math.max(0, Math.floor(((clamped + halfSpan) / totalSpan) * items.length))
      );
      return {
        zone: "push_past",
        distance: dist,
        angleDeg,
        activeRing: targetRing,
        sliceIndex: targetSliceIdx,
        slice: pSlice,
        subSliceIndex: subIdx,
        arcPercent: null,
      };
    }

    if (pSlice.pushPast.mode === "arc_slider") {
      const halfArc = 58; // 116° smooth sweep
      // For bottom-hemisphere slices (e.g. 180° South), invert relAngle so moving cursor Left -> Right increases 0% -> 100%
      const effectiveRel = cAngle > 110 && cAngle < 250 ? -relAngle : relAngle;
      const pct = Math.round(Math.max(0, Math.min(100, ((effectiveRel + halfArc) / (halfArc * 2)) * 100)));
      return {
        zone: "push_past",
        distance: dist,
        angleDeg,
        activeRing: targetRing,
        sliceIndex: targetSliceIdx,
        slice: pSlice,
        subSliceIndex: -1,
        arcPercent: pct,
      };
    }

    return null;
  };

  // 1. If user already entered a Push-Past zone, keep tracking it smoothly with hysteresis!
  if (lockedPushPast) {
    const pSlices = lockedPushPast.ring === 2 ? ring2 : ring1;
    const pSlice = pSlices[lockedPushPast.sliceIndex] || null;
    const isArcSlider = pSlice?.pushPast?.mode === "arc_slider";
    const pushThreshold =
      lockedPushPast.ring === 2
        ? isArcSlider
          ? radii.ring2Inner - 8
          : radii.ring2Outer - 16
        : radii.ring1Outer - 14;

    const lockedHit = evaluatePushPast(lockedPushPast.ring, lockedPushPast.sliceIndex, pushThreshold);
    if (lockedHit) return lockedHit;
  }

  // 2. If user dwelled on a Ring 1 slice (bloomedRing1Slice) and now pushes outward (>= ring1Outer - 6),
  //    bridge directly into Ring 1's Push-Past instead of colliding with Ring 2!
  if (bloomedRing1Slice !== null && bloomedRing1Slice >= 0 && forcedRing !== 2) {
    const bloomHit = evaluatePushPast(1, bloomedRing1Slice, radii.ring1Outer - 6);
    if (bloomHit) return bloomHit;
  }

  // 3. Determine active ring (either forced by vertical mouse wheel/Tab or by radial distance)
  let ring: 1 | 2 = 1;
  if (forcedRing && (forcedRing === 1 || (forcedRing === 2 && hasRing2))) {
    ring = forcedRing;
  } else if (hasRing2 && dist >= radii.ring1Outer + 4) {
    ring = 2;
  }

  const slices = ring === 2 ? ring2 : ring1;
  const idx = angleToSliceIndex(angleDeg, slices.length);
  const slice = idx >= 0 ? slices[idx] : null;

  // 4. Check if user pushed past the outer edge of the active ring
  const outerBoundary =
    ring === 2
      ? radii.ring2Outer - 4
      : hasRing2 && forcedRing !== 1
      ? Infinity
      : radii.ring1Outer - 4;

  if (dist >= radii.ring2Outer - 4) {
    if (slice && slice.pushPast) {
      const hit2 = evaluatePushPast(ring, idx, radii.ring2Outer - 8);
      if (hit2) return hit2;
    }
    const r1Idx = angleToSliceIndex(angleDeg, ring1.length);
    const r1Slice = r1Idx >= 0 ? ring1[r1Idx] : null;
    if (r1Slice && r1Slice.pushPast) {
      const hit1 = evaluatePushPast(1, r1Idx, radii.ring2Outer - 8);
      if (hit1) return hit1;
    }
  } else if (dist >= outerBoundary && slice && slice.pushPast) {
    const hitDirect = evaluatePushPast(ring, idx, outerBoundary - 4);
    if (hitDirect) return hitDirect;
  }

  return {
    zone: ring === 2 ? "ring2" : "ring1",
    distance: dist,
    angleDeg,
    activeRing: ring,
    sliceIndex: idx,
    slice,
    subSliceIndex: -1,
    arcPercent: null,
  };
}
