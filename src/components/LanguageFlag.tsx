import React from "react";
import { KaonaIcon } from "../core/icons";

const STAR = (cx: number, cy: number, r: number) => {
  const pts: string[] = [];
  for (let i = 0; i < 10; i++) {
    const a = (Math.PI / 5) * i - Math.PI / 2;
    const rr = i % 2 === 0 ? r : r * 0.4;
    pts.push(`${(cx + Math.cos(a) * rr).toFixed(2)},${(cy + Math.sin(a) * rr).toFixed(2)}`);
  }
  return pts.join(" ");
};

const stripesH = (colors: string[], weights?: number[]) => {
  const w = weights || colors.map(() => 1);
  const total = w.reduce((a, b) => a + b, 0);
  let y = 0;
  return colors.map((c, i) => {
    const h = (20 * w[i]) / total;
    const el = <rect key={i} x="0" y={y} width="30" height={h + 0.2} fill={c} />;
    y += h;
    return el;
  });
};
const stripesV = (colors: string[]) =>
  colors.map((c, i) => <rect key={i} x={(30 / colors.length) * i} y="0" width={30 / colors.length + 0.2} height="20" fill={c} />);

const FLAGS: Record<string, () => React.ReactNode> = {
  en: () => (
    <>
      <rect width="30" height="20" fill="#1c3f94" />
      <path d="M0 0 30 20M30 0 0 20" stroke="#fff" strokeWidth="4" />
      <path d="M0 0 30 20M30 0 0 20" stroke="#c8102e" strokeWidth="1.6" />
      <path d="M15 0v20M0 10h30" stroke="#fff" strokeWidth="6" />
      <path d="M15 0v20M0 10h30" stroke="#c8102e" strokeWidth="3.4" />
    </>
  ),
  fr: () => stripesV(["#1c3f94", "#ffffff", "#e1202a"]),
  es: () => stripesH(["#c60b1e", "#ffc400", "#c60b1e"], [1, 2, 1]),
  de: () => stripesH(["#111111", "#dd0000", "#ffce00"]),
  it: () => stripesV(["#009246", "#ffffff", "#ce2b37"]),
  pt: () => (
    <>
      <rect width="12" height="20" fill="#046a38" />
      <rect x="12" width="18" height="20" fill="#da291c" />
      <circle cx="12" cy="10" r="3.6" fill="#ffd100" />
    </>
  ),
  nl: () => stripesH(["#ae1c28", "#ffffff", "#21468b"]),
  pl: () => stripesH(["#ffffff", "#dc143c"]),
  tr: () => (
    <>
      <rect width="30" height="20" fill="#e30a17" />
      <circle cx="11.5" cy="10" r="5" fill="#fff" />
      <circle cx="13" cy="10" r="4" fill="#e30a17" />
      <polygon points={STAR(17.5, 10, 2.4)} fill="#fff" />
    </>
  ),
  ru: () => stripesH(["#ffffff", "#0039a6", "#d52b1e"]),
  ar: () => (
    <>
      <rect width="30" height="20" fill="#0c7a43" />
      <circle cx="14" cy="10" r="5" fill="#fff" />
      <circle cx="15.6" cy="10" r="4.1" fill="#0c7a43" />
      <polygon points={STAR(18.2, 10, 2.2)} fill="#fff" />
    </>
  ),
  sv: () => (
    <>
      <rect width="30" height="20" fill="#006aa7" />
      <rect x="9" width="4" height="20" fill="#fecc00" />
      <rect y="8" width="30" height="4" fill="#fecc00" />
    </>
  ),
  ja: () => (
    <>
      <rect width="30" height="20" fill="#ffffff" />
      <circle cx="15" cy="10" r="5.4" fill="#bc002d" />
    </>
  ),
  ko: () => (
    <>
      <rect width="30" height="20" fill="#ffffff" />
      <path d="M9.6 10a5.4 5.4 0 0 1 10.8 0z" fill="#cd2e3a" />
      <path d="M9.6 10a5.4 5.4 0 0 0 10.8 0z" fill="#0047a0" />
      <g fill="#111">
        <rect x="3" y="3" width="4" height="0.9" />
        <rect x="3" y="5" width="4" height="0.9" />
        <rect x="23" y="14" width="4" height="0.9" />
        <rect x="23" y="16" width="4" height="0.9" />
        <rect x="23" y="3" width="4" height="0.9" />
        <rect x="23" y="5" width="4" height="0.9" />
        <rect x="3" y="14" width="4" height="0.9" />
        <rect x="3" y="16" width="4" height="0.9" />
      </g>
    </>
  ),
  zh: () => (
    <>
      <rect width="30" height="20" fill="#de2910" />
      <polygon points={STAR(6, 6, 3.4)} fill="#ffde00" />
      <polygon points={STAR(11.5, 2.6, 1.1)} fill="#ffde00" />
      <polygon points={STAR(13.5, 5, 1.1)} fill="#ffde00" />
      <polygon points={STAR(13.5, 8, 1.1)} fill="#ffde00" />
      <polygon points={STAR(11.5, 10.4, 1.1)} fill="#ffde00" />
    </>
  ),
};

/** A drawn flag (not an emoji, which Windows shows as two letters), or a globe for "automatic". */
export const LanguageFlag: React.FC<{ id: string; width?: number }> = ({ id, width = 24 }) => {
  const draw = FLAGS[id];
  const height = Math.round((width * 2) / 3);
  if (!draw) {
    return (
      <span className="inline-flex items-center justify-center shrink-0 text-[var(--k-accent)]" style={{ width, height }} aria-hidden="true">
        <KaonaIcon name="Globe" size={Math.round(width * 0.7)} />
      </span>
    );
  }
  return (
    <svg
      viewBox="0 0 30 20"
      width={width}
      height={height}
      className="shrink-0 rounded-[3px]"
      style={{ boxShadow: "0 0 0 1px rgba(128,128,128,0.35)" }}
      aria-hidden="true"
    >
      {draw()}
    </svg>
  );
};
