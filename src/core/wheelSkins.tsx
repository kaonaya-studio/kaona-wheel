import React from "react";
import { safeIconSrc } from "./safeImage";
import type { SupportedLocale, WheelSkinId, WheelSlice } from "../types/wheel";
import { describeAnnularSector, describeArcStroke, polarToCartesian } from "./wheelGeometry";
import { KaonaIcon } from "./icons";
import { trText } from "./i18n";

export {
  type WheelSkinMeta,
  type WheelRingModeMeta,
  WHEEL_SKINS,
  WHEEL_RING_MODES,
  TILE_COUNT_PRESETS,
  resizeProfileRing1NonDestructive,
  shortProfileLabel,
} from "./wheelSkinModel";

export function renderStyledWheelRing(opts: {
  slices: WheelSlice[];
  cx: number;
  cy: number;
  innerR: number;
  outerR: number;
  skin: WheelSkinId;
  locale: SupportedLocale;
  isOuterRing?: boolean;
  dimmed?: boolean;
  sizeScale?: number;
  selectedIdx: number;
  bloomedIdx?: number | null;
  dragSourceIdx?: number | null;
  dragTargetIdx?: number | null;
  interactiveCursor?: boolean;
  onSliceClick?: (slice: WheelSlice, idx: number) => void;
  onSliceContextMenu?: (slice: WheelSlice, idx: number, e: React.MouseEvent<SVGGElement>) => void;
  onSlicePointerDown?: (slice: WheelSlice, idx: number, e: React.PointerEvent<SVGGElement>) => void;
  onSlicePointerEnter?: (slice: WheelSlice, idx: number, e: React.PointerEvent<SVGGElement>) => void;
  onSlicePointerUp?: (slice: WheelSlice, idx: number, e: React.PointerEvent<SVGGElement>) => void;
}): React.ReactNode {
  const {
    slices,
    cx,
    cy,
    innerR,
    outerR,
    skin,
    locale,
    isOuterRing = false,
    dimmed = false,
    sizeScale = 1,
    selectedIdx,
    bloomedIdx = null,
    dragSourceIdx = null,
    dragTargetIdx = null,
    interactiveCursor = false,
    onSliceClick,
    onSliceContextMenu,
    onSlicePointerDown,
    onSlicePointerEnter,
    onSlicePointerUp,
  } = opts;

  if (slices.length === 0) return null;

  const count = slices.length;
  const step = 360 / count;
  const midR = (innerR + outerR) * 0.5;
  const hideLabels = skin === "compact_zen";

  return (
    <g style={{ opacity: dimmed ? 0.36 : 1 }}>
      {/* Skin-specific continuous underlay / orbital guides */}
      {skin === "minimal_orbit" && (
        <path
          d={describeAnnularSector(cx, cy, innerR + 2, outerR - 2, 0, 359.85, 0)}
          fill={isOuterRing ? "rgba(255,255,255,0.022)" : "var(--k-wheel-slice)"}
          stroke="var(--k-line)"
          strokeWidth={1}
        />
      )}

      {skin === "floating_pills" && (
        <circle
          cx={cx}
          cy={cy}
          r={midR}
          fill="none"
          stroke="var(--k-line)"
          strokeWidth={1}
          strokeDasharray="3 6"
        />
      )}

      {skin === "soft_aura" && !isOuterRing && (
        <circle
          cx={cx}
          cy={cy}
          r={outerR + 8}
          fill="var(--k-accent-soft)"
          opacity={0.32}
        />
      )}

      {skin === "tactical_hud" && !isOuterRing && (
        <g className="pointer-events-none" opacity={0.55}>
          {Array.from({ length: 24 }).map((_, tIdx) => {
            const deg = tIdx * 15;
            const isCard = deg % 90 === 0;
            const pIn = polarToCartesian(cx, cy, outerR + 4, deg);
            const pOut = polarToCartesian(cx, cy, outerR + (isCard ? 11 : 7), deg);
            return (
              <line
                key={deg}
                x1={pIn.x}
                y1={pIn.y}
                x2={pOut.x}
                y2={pOut.y}
                stroke={isCard ? "var(--k-accent)" : "var(--k-line-strong)"}
                strokeWidth={isCard ? 1.5 : 0.9}
              />
            );
          })}
        </g>
      )}

      {/* Individual Slices */}
      {slices.map((slice, idx) => {
        const startDeg = idx * step - step / 2;
        const endDeg = startDeg + step;
        const midDeg = idx * step;
        const isSelected = selectedIdx === idx || bloomedIdx === idx;
        const isDragSource = dragSourceIdx === idx;
        const isDragTarget =
          dragTargetIdx === idx && dragSourceIdx !== null && dragSourceIdx !== idx;
        const isSubWheel = slice.action.type === "sub_wheel";
        const iconPos = polarToCartesian(cx, cy, midR, midDeg);
        const pushDotPos =
          slice.pushPast || isSubWheel
            ? polarToCartesian(cx, cy, outerR - (skin === "floating_pills" ? 10 : 6), midDeg)
            : null;

        const basePillW =
          count <= 4 ? 86 : count <= 6 ? 80 : count <= 8 ? 72 : count <= 10 ? 62 : 54;
        const basePillH = count <= 6 ? 46 : count <= 8 ? 42 : 36;
        const pillW = Math.round(basePillW * sizeScale * (isOuterRing ? 0.86 : 1));
        const pillH = Math.round(basePillH * sizeScale * (isOuterRing ? 0.84 : 1));

        const sectorGap =
          skin === "tactical_hud"
            ? 4.4
            : skin === "soft_aura"
            ? 3.2
            : skin === "compact_zen"
            ? 2.4
            : isOuterRing
            ? 1.4
            : 1.8;

        const iconSize = Math.round(
          (hideLabels ? 19 : isOuterRing ? 14 : 18) * sizeScale
        );

        return (
          <g
            key={slice.id}
            data-wheel-slice={`${isOuterRing ? 2 : 1}-${idx}`}
            className={interactiveCursor ? "cursor-pointer" : ""}
            style={isDragSource ? { opacity: 0.45 } : undefined}
            onClick={() => onSliceClick?.(slice, idx)}
            onContextMenu={(e) => onSliceContextMenu?.(slice, idx, e)}
            onPointerDown={(e) => onSlicePointerDown?.(slice, idx, e)}
            onPointerEnter={(e) => onSlicePointerEnter?.(slice, idx, e)}
            onPointerUp={(e) => onSlicePointerUp?.(slice, idx, e)}
          >
            {skin === "floating_pills" ? (
              <>
                {(isSelected || isDragTarget) && (
                  <line
                    x1={polarToCartesian(cx, cy, innerR - 4, midDeg).x}
                    y1={polarToCartesian(cx, cy, innerR - 4, midDeg).y}
                    x2={iconPos.x}
                    y2={iconPos.y}
                    stroke="var(--k-accent)"
                    strokeWidth={1.4}
                    strokeDasharray="2 3"
                    opacity={0.75}
                  />
                )}
                <rect
                  x={iconPos.x - (isSelected || isDragTarget ? pillW * 0.53 : pillW * 0.5)}
                  y={iconPos.y - (isSelected || isDragTarget ? pillH * 0.53 : pillH * 0.5)}
                  width={isSelected || isDragTarget ? pillW * 1.06 : pillW}
                  height={isSelected || isDragTarget ? pillH * 1.06 : pillH}
                  rx={Math.round(14 * sizeScale)}
                  fill={isSelected || isDragTarget ? "var(--k-wheel-slice-hover)" : "var(--k-wheel-hub)"}
                  stroke={isSelected || isDragTarget ? "var(--k-accent)" : "var(--k-line-strong)"}
                  strokeWidth={isSelected || isDragTarget ? 1.6 : 1}
                  strokeDasharray={isDragTarget ? "4 3" : undefined}
                  className="transition-colors duration-75"
                />
              </>
            ) : skin === "minimal_orbit" ? (
              <>
                {/* Invisible full sector hit target for locked clicks */}
                <path
                  d={describeAnnularSector(cx, cy, innerR, outerR, startDeg, endDeg, 0.5)}
                  fill={isSelected || isDragTarget ? "var(--k-wheel-slice-hover)" : "transparent"}
                  stroke={isDragTarget ? "var(--k-accent)" : "none"}
                  strokeDasharray={isDragTarget ? "4 3" : undefined}
                />
                {(isSelected || isDragTarget) && (
                  <>
                    <path
                      d={describeArcStroke(cx, cy, outerR - 2, startDeg + 3, endDeg - 3)}
                      fill="none"
                      stroke="var(--k-accent)"
                      strokeWidth={2.8}
                      strokeLinecap="round"
                    />
                    <path
                      d={describeArcStroke(cx, cy, innerR + 2, startDeg + 5, endDeg - 5)}
                      fill="none"
                      stroke="var(--k-accent)"
                      strokeWidth={1.6}
                      strokeLinecap="round"
                      opacity={0.75}
                    />
                  </>
                )}
              </>
            ) : (
              <>
                <path
                  d={describeAnnularSector(
                    cx,
                    cy,
                    innerR,
                    isSelected || isDragTarget ? outerR + 3 : outerR,
                    startDeg,
                    endDeg,
                    sectorGap
                  )}
                  fill={
                    isSelected || isDragTarget
                      ? "var(--k-wheel-slice-hover)"
                      : skin === "soft_aura"
                      ? "rgba(255,255,255,0.038)"
                      : isOuterRing
                      ? "rgba(255,255,255,0.025)"
                      : "var(--k-wheel-slice)"
                  }
                  stroke={
                    isSelected || isDragTarget
                      ? "var(--k-accent)"
                      : skin === "soft_aura"
                      ? "transparent"
                      : "var(--k-line)"
                  }
                  strokeWidth={
                    isDragTarget
                      ? 1.9
                      : isSelected
                      ? skin === "tactical_hud"
                        ? 1.8
                        : 1.5
                      : 0.95
                  }
                  strokeDasharray={isDragTarget ? "4 3" : undefined}
                  className="transition-colors duration-75"
                />
                {skin === "tactical_hud" && isSelected && (
                  <path
                    d={describeArcStroke(cx, cy, innerR + 3.5, startDeg + 4, endDeg - 4)}
                    fill="none"
                    stroke="var(--k-accent)"
                    strokeWidth={2}
                    strokeLinecap="round"
                  />
                )}
              </>
            )}

            {isSubWheel ? (
              <g className="pointer-events-none">
                {[-4.2, 0, 4.2].map((angOff, dotIdx) => {
                  const pt = polarToCartesian(
                    cx,
                    cy,
                    skin === "floating_pills" ? midR + pillH * 0.42 : outerR - 6,
                    midDeg + angOff
                  );
                  return (
                    <circle
                      key={dotIdx}
                      cx={pt.x}
                      cy={pt.y}
                      r={dotIdx === 1 ? 2.4 : 1.75}
                      fill={isSelected ? "var(--k-accent)" : "var(--k-fg)"}
                      opacity={isSelected ? 1 : 0.72}
                    />
                  );
                })}
              </g>
            ) : (
              pushDotPos &&
              skin !== "floating_pills" && (
                <circle
                  cx={pushDotPos.x}
                  cy={pushDotPos.y}
                  r={bloomedIdx === idx ? 3.1 : 2.2}
                  fill={isSelected ? "var(--k-accent)" : "var(--k-dim)"}
                />
              )
            )}

            <foreignObject
              x={iconPos.x - 50 * sizeScale}
              y={iconPos.y - 30 * sizeScale}
              width={100 * sizeScale}
              height={60 * sizeScale}
              className="pointer-events-none"
            >
              <div className="w-full h-full flex flex-col items-center justify-center text-center">
                {slice.action.type === "open_target" && safeIconSrc(slice.action.appIconDataUrl) ? (
                  <img
                    src={safeIconSrc(slice.action.appIconDataUrl)}
                    alt=""
                    style={{ width: iconSize + 2, height: iconSize + 2 }}
                    className="rounded-sm object-contain"
                  />
                ) : (
                  <div
                    className={
                      isSelected
                        ? "text-[var(--k-accent)]"
                        : isOuterRing
                        ? "text-[var(--k-muted)]"
                        : "text-[var(--k-fg)]"
                    }
                  >
                    <KaonaIcon name={slice.icon} size={iconSize} />
                  </div>
                )}
                {!hideLabels && (
                  <span
                    dir="auto"
                    style={{ fontSize: `${Math.max(8, (isOuterRing ? 9.5 : 10.5) * sizeScale)}px` }}
                    className={`mt-0.5 w-full px-0.5 text-center leading-[1.1] font-medium break-words line-clamp-2 ${
                      isSelected
                        ? "text-[var(--k-fg)]"
                        : isOuterRing
                        ? "text-[var(--k-dim)]"
                        : "text-[var(--k-muted)]"
                    }`}
                  >
                    {trText(locale, slice.label)}
                  </span>
                )}
              </div>
            </foreignObject>
          </g>
        );
      })}
    </g>
  );
}
