/** Accent colours offered in Settings. The first one (empty) keeps the accent of the theme. */
export const ACCENT_CHOICES: Array<{ id: string; hex: string }> = [
  { id: "default", hex: "" },
  { id: "blue", hex: "#6ea8ff" },
  { id: "cyan", hex: "#5fd4e6" },
  { id: "violet", hex: "#b392f5" },
  { id: "pink", hex: "#f472b6" },
  { id: "red", hex: "#f87171" },
  { id: "orange", hex: "#fb923c" },
  { id: "amber", hex: "#fbbf24" },
  { id: "silver", hex: "#cbd5e1" },
];

const PROPS = ["--kg-tint", "--k-accent", "--k-accent-strong", "--k-accent-rgb"] as const;

/** Applies the chosen accent on the page: --kg-tint drives the tinted surfaces and the app accent. */
export function applyAccentColor(hex: string | undefined, root: HTMLElement = document.documentElement): void {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(hex || "");
  if (!m) {
    for (const p of PROPS) root.style.removeProperty(p);
    return;
  }
  root.style.setProperty("--kg-tint", hex as string);
  root.style.setProperty("--k-accent", "var(--kg-tint-ink)");
  root.style.setProperty("--k-accent-strong", "var(--kg-tint)");
  root.style.setProperty("--k-accent-rgb", `${parseInt(m[1], 16)}, ${parseInt(m[2], 16)}, ${parseInt(m[3], 16)}`);
}
