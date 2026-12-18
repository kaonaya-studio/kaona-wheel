import React from "react";
import { KaonaIcon } from "../core/icons";
import { polarToCartesian } from "../core/wheelGeometry";

/** Small picture of a wheel: its tiles' icons placed around a ring. */
export const ProfileMiniWheel: React.FC<{ icons: string[]; size?: number }> = ({ icons, size = 84 }) => {
  const shown = icons.slice(0, 8);
  const n = Math.max(shown.length, 1);
  const half = size / 2;
  const r = half - 14;
  return (
    <div className="relative shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} className="absolute inset-0">
        <circle cx={half} cy={half} r={half - 2} fill="var(--k-wheel-bg)" stroke="var(--k-line-strong)" strokeWidth={1} />
        <circle cx={half} cy={half} r={half * 0.32} fill="var(--k-wheel-hub)" stroke="var(--k-line)" strokeWidth={1} />
      </svg>
      {shown.map((icon, i) => {
        const pt = polarToCartesian(half, half, r, (i / n) * 360);
        return (
          <span
            key={i}
            className="absolute flex items-center justify-center text-[var(--k-accent)]"
            style={{ left: pt.x - 7, top: pt.y - 7, width: 14, height: 14 }}
          >
            <KaonaIcon name={icon} size={11} />
          </span>
        );
      })}
    </div>
  );
};
