/**
 * Targeted regression checks (no native build needed):
 *  - text contrast of the light theme ("frost") and of the semantic status colors,
 *  - the action catalog is translated, by id, in all 15 official languages,
 *  - the "Report a bug" dialog texts exist in all 15 languages.
 *
 * Run: node --experimental-strip-types scripts/check-ui-i18n.mts
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ACTION_CATALOG, ACTION_CATEGORIES, inferSliceMetadata } from "../src/core/actionCatalog.ts";
import { CATALOG_EXTRA_FR } from "../src/core/actionCatalogExtras.ts";
import {
  CATALOG_TABLES,
  getCatalogTable,
  localizeCatalogCategory,
  localizeCatalogItem,
  translateCatalogText,
} from "../src/core/actionCatalogI18n.ts";
import { SUPPORTED_LOCALES, t, trText } from "../src/core/i18n.ts";
import { BUG_KEYS } from "../src/core/i18nBug.ts";
import { STUDIO_LOCALE_ORDER, STUDIO_ROWS } from "../src/core/i18nStudio.ts";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
let passed = 0;
function logPass(label: string) {
  passed++;
  console.log(`✓ ${label}`);
}

// ─── Contrast helpers ────────────────────────────────────────────────────────
type RGBA = [number, number, number, number];

function parseColor(raw: string): RGBA {
  const v = raw.trim();
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(v);
  if (hex) {
    let h = hex[1];
    if (h.length === 3) h = h.split("").map((c) => c + c).join("");
    return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16), 1];
  }
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/i.exec(v);
  assert.ok(m, `Couleur illisible : ${raw}`);
  return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
}

function over(top: RGBA, base: RGBA): RGBA {
  const a = top[3];
  return [
    top[0] * a + base[0] * (1 - a),
    top[1] * a + base[1] * (1 - a),
    top[2] * a + base[2] * (1 - a),
    1,
  ];
}

function luminance([r, g, b]: RGBA): number {
  const lin = (c: number) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b);
}

function contrast(fg: RGBA, bg: RGBA): number {
  const text = over(fg, bg);
  const l1 = luminance(text);
  const l2 = luminance(bg);
  return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
}

const css = fs.readFileSync(path.join(root, "src", "index.css"), "utf8").replace(/\r\n/g, "\n");

function cssBlock(selectorStart: string): Record<string, string> {
  const start = css.indexOf(selectorStart);
  assert.ok(start >= 0, `Bloc CSS introuvable : ${selectorStart}`);
  const open = css.indexOf("{", start);
  const close = css.indexOf("}", open);
  const vars: Record<string, string> = {};
  for (const m of css.slice(open + 1, close).matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) vars[m[1]] = m[2].trim();
  return vars;
}

const rootVars = cssBlock(":root,\nhtml[data-theme=\"glass\"]");
const frostVars = { ...rootVars, ...cssBlock('html[data-theme="frost"]') };

// ─── 1. Light theme contrast ─────────────────────────────────────────────────
{
  const bg = parseColor(frostVars["--k-bg"]);
  const surfaces: Record<string, RGBA> = {
    "--k-bg": bg,
    "--k-surface": over(parseColor(frostVars["--k-surface"]), bg),
    "--k-panel-2": over(parseColor(frostVars["--k-panel-2"]), bg),
  };
  const textVars = ["--k-fg", "--k-muted", "--k-dim", "--k-accent", "--k-ok", "--k-warn", "--k-danger", "--k-info"];
  for (const name of textVars) {
    assert.ok(frostVars[name], `Variable de texte manquante en thème Clair : ${name}`);
    for (const [surfaceName, surface] of Object.entries(surfaces)) {
      const ratio = contrast(parseColor(frostVars[name]), surface);
      assert.ok(ratio >= 4.5, `Thème Clair : ${name} sur ${surfaceName} = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
    }
  }
  logPass("Thème Clair : textes (fg, muted, dim, accent, ok, warn, danger, info) >= 4.5:1 sur fond, surface et panneau");

  // The "Enabled" badge: emerald-500 at 15 % over the card.
  const badgeBg = over([16, 185, 129, 0.15], surfaces["--k-surface"]);
  const okRatio = contrast(parseColor(frostVars["--k-ok"]), badgeBg);
  assert.ok(okRatio >= 4.5, `Badge « Enabled » en Clair : ${okRatio.toFixed(2)}:1 (< 4.5:1)`);
  const oldRatio = contrast(parseColor("#6ee7b7"), badgeBg);
  assert.ok(oldRatio < 2, "Garde-fou : l'ancienne teinte emerald-300 doit rester illisible sur ce fond (sinon le test ne prouve rien)");
  logPass(`Badge « Enabled » en Clair : ${okRatio.toFixed(1)}:1 (ancienne teinte : ${oldRatio.toFixed(2)}:1)`);

  // Dark themes: the semantic colors stay readable on every dark background.
  const darkBgs = [...css.matchAll(/html\[data-theme="(\w+)"\]\s*\{([^}]*)\}/g)]
    .filter((m) => m[1] !== "frost")
    .map((m) => ({ theme: m[1], bg: /--k-bg:\s*([^;]+);/.exec(m[2])?.[1] }))
    .filter((x) => x.bg);
  darkBgs.push({ theme: "glass", bg: rootVars["--k-bg"] });
  assert.ok(darkBgs.length >= 8, "8 thèmes attendus");
  for (const { theme, bg: themeBg } of darkBgs) {
    for (const name of ["--k-ok", "--k-warn", "--k-danger", "--k-info"]) {
      const ratio = contrast(parseColor(rootVars[name]), parseColor(themeBg as string));
      assert.ok(ratio >= 4.5, `Thème ${theme} : ${name} = ${ratio.toFixed(2)}:1 (< 4.5:1)`);
    }
  }
  logPass("Thèmes sombres : couleurs d'état >= 4.5:1");
}

// ─── 2. No raw light status shades left in the UI ────────────────────────────
{
  const offenders: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(tsx?|css)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        for (const m of text.matchAll(/text-(emerald|amber|rose|sky|red)-[234]00\b/g)) {
          offenders.push(`${path.relative(root, full)}: ${m[0]}`);
        }
      }
    }
  };
  walk(path.join(root, "src"));
  assert.deepEqual(offenders, [], `Teintes claires brutes à remplacer par --k-ok/--k-warn/--k-danger/--k-info : ${offenders.slice(0, 5).join(", ")}`);
  logPass("Aucune teinte text-{emerald,amber,rose,sky,red}-[234]00");
}

// ─── 3. Action catalog translated by id in the 15 languages ──────────────────
const OFFICIAL = ["en", "fr", "es", "de", "it", "pt", "nl", "pl", "tr", "ru", "ar", "sv", "ja", "ko", "zh"];
{
  assert.deepEqual([...SUPPORTED_LOCALES].sort(), [...OFFICIAL].sort(), "Les 15 langues officielles Kaona sont attendues");
  assert.equal(ACTION_CATALOG.length, 170, "170 actions attendues dans le catalogue");
  const ids = ACTION_CATALOG.map((a) => a.id);
  const catIds = ACTION_CATEGORIES.map((c) => c.id);
  const extraKeys = Object.keys(CATALOG_EXTRA_FR);
  const shortcutRe = /\b(?:Ctrl|Alt|Shift|Win|Cmd|Fn)\s*\+\s*[A-Za-z0-9]+/g;

  for (const locale of OFFICIAL.filter((l) => l !== "fr")) {
    const table = CATALOG_TABLES[locale as keyof typeof CATALOG_TABLES];
    assert.ok(table, `Table de catalogue manquante : ${locale}`);
    assert.deepEqual(Object.keys(table.actions).sort(), [...ids].sort(), `${locale} : ids d'actions différents du catalogue`);
    assert.deepEqual(Object.keys(table.categories).sort(), [...catIds].sort(), `${locale} : catégories différentes`);
    assert.deepEqual(Object.keys(table.extras).sort(), [...extraKeys].sort(), `${locale} : textes de repli différents`);
    for (const id of ids) {
      const row = table.actions[id];
      assert.equal(row.length, 3, `${locale}/${id} : [libellé, sous-titre, description] attendus`);
      for (const [i, text] of row.entries()) {
        assert.ok(typeof text === "string" && text.trim().length > 0, `${locale}/${id}[${i}] vide`);
        assert.ok(!/[\r\n]/.test(text), `${locale}/${id}[${i}] contient un retour à la ligne`);
      }
    }
    for (const id of catIds) for (const text of table.categories[id]) assert.ok(text.trim(), `${locale}/${id} catégorie vide`);
  }
  logPass("Catalogue : 170 actions x 10 catégories x textes de repli présents dans les 14 tables (en + 13 autres)");

  // Key chords must be kept verbatim, whatever the language.
  for (const locale of OFFICIAL.filter((l) => l !== "fr")) {
    const table = CATALOG_TABLES[locale as keyof typeof CATALOG_TABLES];
    for (const a of ACTION_CATALOG) {
      for (const chord of a.subtitle.match(shortcutRe) || []) {
        const modifiers = chord.split("+")[0].trim();
        assert.ok(
          table.actions[a.id][1].includes(modifiers),
          `${locale}/${a.id} : le raccourci « ${chord} » doit rester dans le sous-titre`,
        );
      }
      assert.ok(!/\+\s*(Gauche|Droite|Échap|Entrée|Suppr)\b/.test(table.actions[a.id][1]), `${locale}/${a.id} : nom de touche français dans un raccourci`);
    }
  }
  logPass("Catalogue : raccourcis clavier conservés, sans noms de touches français");

  // Real translations: non-Latin languages cannot share the French text.
  for (const locale of ["ru", "ar", "ja", "ko", "zh"]) {
    const table = CATALOG_TABLES[locale as keyof typeof CATALOG_TABLES];
    let same = 0;
    for (const a of ACTION_CATALOG) if (table.actions[a.id][0] === a.label) same++;
    // Product names and slash commands (Kaona Player, AGY /plan…) legitimately stay as they are.
    assert.ok(same <= 14, `${locale} : ${same} libellés identiques au français (traduction manquante ?)`);
    const script =
      locale === "ru" ? /[Ѐ-ӿ]/ : locale === "ar" ? /[؀-ۿ]/ : locale === "ja" ? /[぀-ヿ一-鿿]/ : locale === "ko" ? /[가-힯]/ : /[一-鿿]/;
    const withScript = ACTION_CATALOG.filter((a) => script.test(table.actions[a.id][2])).length;
    assert.ok(withScript >= 160, `${locale} : seulement ${withScript}/170 descriptions dans la bonne écriture`);
  }
  for (const locale of ["es", "de", "it", "pt", "nl", "pl", "tr", "sv", "en"]) {
    const table = CATALOG_TABLES[locale as keyof typeof CATALOG_TABLES];
    let same = 0;
    for (const a of ACTION_CATALOG) if (table.actions[a.id][2] === a.description) same++;
    assert.ok(same <= 5, `${locale} : ${same} descriptions identiques au français`);
  }
  logPass("Catalogue : traductions réelles (écritures ru/ar/ja/ko/zh, descriptions différentes du français)");

  // Display helpers + stored French labels are shown in the UI language.
  const sample = ACTION_CATALOG.find((a) => a.id === "nav_task_view");
  assert.ok(sample, "nav_task_view attendu");
  for (const locale of OFFICIAL as Array<keyof typeof CATALOG_TABLES | "fr">) {
    const loc = localizeCatalogItem(locale, sample);
    assert.equal(loc.label, getCatalogTable(locale).actions[sample.id][0]);
    // A label stored in a user's config (copied from the French catalog) is translated at display time.
    assert.equal(trText(locale, sample.label), loc.label, `trText(${locale}) doit traduire le libellé stocké`);
    assert.equal(trText(locale, sample.subtitle), loc.subtitle, `trText(${locale}) doit traduire le sous-titre stocké`);
    const cat = localizeCatalogCategory(locale, ACTION_CATEGORIES[4]);
    assert.ok(cat.label && cat.shortLabel && cat.description);
  }
  assert.notEqual(trText("ja", sample.label), sample.label, "ja : libellé du catalogue traduit");
  assert.notEqual(trText("ar", sample.label), sample.label, "ar : libellé du catalogue traduit");
  assert.equal(translateCatalogText("de", "texte-inconnu-xyz"), undefined);
  assert.equal(trText("de", "Mon libellé personnel"), "Mon libellé personnel", "un texte utilisateur reste intact");
  // Texts produced by inferSliceMetadata for non-catalog actions are covered as well.
  const inferred = inferSliceMetadata({ type: "system_passthrough" });
  assert.equal(trText("en", inferred.label), CATALOG_TABLES.en.extras.x_native_click);
  assert.notEqual(trText("ja", inferred.subtitle), inferred.subtitle);
  logPass("Catalogue : libellés enregistrés (français) traduits à l'affichage dans les 15 langues");
}

// ─── 4. Bug dialog in the 15 languages ───────────────────────────────────────
{
  const en = Object.fromEntries(BUG_KEYS.map((k) => [k, t("en", k)]));
  for (const locale of OFFICIAL) {
    for (const key of [...BUG_KEYS, "bug.title", "bug.send"] as const) {
      const text = t(locale as never, key as never);
      assert.ok(text && text !== key, `${locale} : ${key} manquant`);
    }
    if (locale === "en") continue;
    let identical = 0;
    for (const key of BUG_KEYS) if (t(locale as never, key as never) === en[key]) identical++;
    assert.ok(identical <= 3, `${locale} : ${identical}/21 textes du dialogue de bug identiques à l'anglais`);
  }
  // The dialog must not expose a channel name or a domain name to the user.
  for (const locale of OFFICIAL) {
    for (const key of ["bug.subtitle", "bug.sentOk"] as const) {
      const text = t(locale as never, key as never);
      assert.ok(!/#|https?:|\b[a-z0-9-]+\.[a-z]{2,}\b/i.test(text.replace(/[.!。！]+$/, "")), `${locale}/${key} : ni salon ni domaine dans le texte`);
    }
  }
  logPass("Dialogue « Signaler un bug » : 23 clés traduites dans les 15 langues, sans nom de salon ni domaine");
}

// ─── 5. Studio rows complete in all 15 languages ─────────────────────────────
{
  const rowCount = Object.keys(STUDIO_ROWS).length;
  assert.ok(rowCount > 0, "STUDIO_ROWS vide");
  for (const [key, row] of Object.entries(STUDIO_ROWS)) {
    assert.equal(row.length, STUDIO_LOCALE_ORDER.length, `i18nStudio : ${key} doit avoir 15 langues`);
    for (let i = 0; i < row.length; i++) {
      assert.ok(row[i] && row[i].trim().length > 0, `i18nStudio : ${key}[${STUDIO_LOCALE_ORDER[i]}] vide`);
    }
  }
  const jaIdx = STUDIO_LOCALE_ORDER.indexOf("ja");
  const arIdx = STUDIO_LOCALE_ORDER.indexOf("ar");
  for (const key of ["topbar.pause", "settings.langDetected", "settings.themeDesc", "settings.livingCover"]) {
    const row = STUDIO_ROWS[key];
    assert.ok(row, `i18nStudio : ${key} manquant`);
    assert.notEqual(row[jaIdx], row[0], `${key} doit être traduit en ja`);
    assert.notEqual(row[arIdx], row[0], `${key} doit être traduit en ar`);
  }
  logPass(`i18nStudio : ${rowCount} lignes complètes dans les 15 langues`);
}

console.log(`━━━ ${passed} VÉRIFICATIONS UI / I18N VERTES ✓ ━━━`);
