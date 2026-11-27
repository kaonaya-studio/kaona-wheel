/**
 * HANDOFFS/24 §2.3: release notes shown as 3–4 short bullets at most, never a dense block.
 * Accepts what the updater returns: a sentence joined by " ; ", lines starting with "•" / "-",
 * or several "vX.Y.Z — title" blocks (only the first version is kept).
 */
export const MAX_RELEASE_BULLETS = 4;
const MAX_BULLET_CHARS = 110;

function clip(s: string): string {
  if (s.length <= MAX_BULLET_CHARS) return s;
  const cut = s.slice(0, MAX_BULLET_CHARS - 1);
  const sp = cut.lastIndexOf(" ");
  return (sp > 60 ? cut.slice(0, sp) : cut).replace(/[\s,;:.–—-]+$/, "") + "…";
}

export function releaseNoteBullets(notes: string | null | undefined): string[] {
  const text = String(notes || "").replace(/\r\n?/g, "\n").trim();
  if (!text) return [];
  const lines = text.split("\n").map((l) => l.trim()).filter(Boolean);
  // Keep the first version block only.
  const firstHeader = lines.findIndex((l) => /^v?\d+\.\d+\.\d+\b/i.test(l));
  let block = lines;
  if (firstHeader >= 0) {
    const nextHeader = lines.findIndex((l, i) => i > firstHeader && /^v?\d+\.\d+\.\d+\b/i.test(l));
    block = lines.slice(firstHeader + 1, nextHeader > 0 ? nextHeader : undefined);
    if (!block.length) block = [lines[firstHeader]];
  }
  const parts: string[] = [];
  for (const raw of block) {
    let l = raw.replace(/^[•*\-–—]\s*/, "");
    // "Kaona Wheel 2.5.10 : a ; b" -> "a ; b"
    l = l.replace(/^Kaona Wheel\s+v?\d+\.\d+\.\d+\s*[:：]\s*/i, "");
    for (const p of l.split(/\s*;\s+|\s+;\s*/)) {
      const s = p.trim();
      if (s) parts.push(s.charAt(0).toUpperCase() + s.slice(1));
    }
  }
  return parts.slice(0, MAX_RELEASE_BULLETS).map(clip);
}
