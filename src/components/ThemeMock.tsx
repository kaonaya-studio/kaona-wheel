import React from "react";

const isLight = (hex: string) => {
  const n = parseInt(hex.replace("#", ""), 16);
  const lum = 0.2126 * ((n >> 16) & 255) + 0.7152 * ((n >> 8) & 255) + 0.0722 * (n & 255);
  return lum > 150;
};

/** A tiny picture of the Studio in a theme: sidebar, a wheel in the accent colour and two text lines. */
export const ThemeMock: React.FC<{ bg: string; accent: string }> = ({ bg, accent }) => {
  const ink = isLight(bg) ? "rgba(15,23,42,0.22)" : "rgba(255,255,255,0.2)";
  const panel = isLight(bg) ? "rgba(15,23,42,0.07)" : "rgba(255,255,255,0.07)";
  return (
    <svg
      viewBox="0 0 96 56"
      className="w-full h-auto block rounded-lg"
      style={{ boxShadow: "0 0 0 1px rgba(128,128,128,0.35)" }}
      aria-hidden="true"
    >
      <rect width="96" height="56" fill={bg} />
      <rect width="24" height="56" fill={panel} />
      <rect x="5" y="8" width="14" height="3" rx="1.5" fill={accent} />
      <rect x="5" y="16" width="12" height="2.5" rx="1.25" fill={ink} />
      <rect x="5" y="22" width="13" height="2.5" rx="1.25" fill={ink} />
      <circle cx="52" cy="28" r="14" fill="none" stroke={ink} strokeWidth="5" />
      <path d="M52 14a14 14 0 0 1 12.1 7" fill="none" stroke={accent} strokeWidth="5" />
      <circle cx="52" cy="28" r="4" fill={accent} />
      <rect x="74" y="12" width="16" height="3" rx="1.5" fill={ink} />
      <rect x="74" y="19" width="12" height="3" rx="1.5" fill={ink} />
      <rect x="74" y="44" width="16" height="6" rx="3" fill={accent} opacity="0.9" />
    </svg>
  );
};
