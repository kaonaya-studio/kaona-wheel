import type { SupportedLocale } from "../types/wheel";
import {
  ACTION_CATALOG,
  ACTION_CATEGORIES,
  type ActionCategoryId,
  type ActionCategoryMeta,
  type CatalogActionItem,
} from "./actionCatalog.ts";
import { CATALOG_EXTRA_FR } from "./actionCatalogExtras.ts";
import ar from "./actionCatalogLocales/ar.ts";
import de from "./actionCatalogLocales/de.ts";
import en from "./actionCatalogLocales/en.ts";
import es from "./actionCatalogLocales/es.ts";
import it from "./actionCatalogLocales/it.ts";
import ja from "./actionCatalogLocales/ja.ts";
import ko from "./actionCatalogLocales/ko.ts";
import nl from "./actionCatalogLocales/nl.ts";
import pl from "./actionCatalogLocales/pl.ts";
import pt from "./actionCatalogLocales/pt.ts";
import ru from "./actionCatalogLocales/ru.ts";
import sv from "./actionCatalogLocales/sv.ts";
import tr from "./actionCatalogLocales/tr.ts";
import zh from "./actionCatalogLocales/zh.ts";

/** [label, subtitle, description] */
export type CatalogTexts = [string, string, string];
/** [label, shortLabel, description] */
export type CatalogCategoryTexts = [string, string, string];

/** One translation table per language, keyed by action id / category id / extra key. */
export interface CatalogLocaleTable {
  categories: Record<ActionCategoryId, CatalogCategoryTexts>;
  actions: Record<string, CatalogTexts>;
  extras: Record<string, string>;
}

/** The French source texts live in `actionCatalog.ts`; every other language has a table. */
export const CATALOG_TABLES: Record<Exclude<SupportedLocale, "fr">, CatalogLocaleTable> = {
  en,
  es,
  de,
  it,
  pt,
  nl,
  pl,
  tr,
  ru,
  ar,
  sv,
  ja,
  ko,
  zh,
};

const FR_TABLE: CatalogLocaleTable = {
  categories: Object.fromEntries(
    ACTION_CATEGORIES.map((c) => [c.id, [c.label, c.shortLabel, c.description]]),
  ) as Record<ActionCategoryId, CatalogCategoryTexts>,
  actions: Object.fromEntries(
    ACTION_CATALOG.map((a) => [a.id, [a.label, a.subtitle, a.description]]),
  ) as Record<string, CatalogTexts>,
  extras: CATALOG_EXTRA_FR,
};

export function getCatalogTable(locale: SupportedLocale): CatalogLocaleTable {
  return locale === "fr" ? FR_TABLE : CATALOG_TABLES[locale] || CATALOG_TABLES.en;
}

export function localizeCatalogItem(
  locale: SupportedLocale,
  item: Pick<CatalogActionItem, "id" | "label" | "subtitle" | "description">,
): { label: string; subtitle: string; description: string } {
  const row = getCatalogTable(locale).actions[item.id];
  if (!row) return { label: item.label, subtitle: item.subtitle, description: item.description };
  return { label: row[0], subtitle: row[1], description: row[2] };
}

export function localizeCatalogCategory(
  locale: SupportedLocale,
  cat: Pick<ActionCategoryMeta, "id" | "label" | "shortLabel" | "description">,
): { label: string; shortLabel: string; description: string } {
  const row = getCatalogTable(locale).categories[cat.id];
  if (!row) return { label: cat.label, shortLabel: cat.shortLabel, description: cat.description };
  return { label: row[0], shortLabel: row[1], description: row[2] };
}

// ─── Display-time translation of texts already stored in a user's config ────────
// Choosing a catalog action copies its label/subtitle into the slice. Instead of
// rewriting saved configs, any stored text that is a known catalog string (in any
// language) is shown in the current UI language.

type RevRef = { kind: "label" | "subtitle" | "category" | "short" | "extra"; key: string };

let reverseIndex: Map<string, RevRef[]> | null = null;
const lookupCache = new Map<string, string | null>();

function addRef(map: Map<string, RevRef[]>, text: string, ref: RevRef): void {
  const clean = text.trim();
  if (!clean) return;
  const list = map.get(clean);
  if (!list) map.set(clean, [ref]);
  else if (!list.some((r) => r.kind === ref.kind && r.key === ref.key)) list.push(ref);
}

function buildReverseIndex(): Map<string, RevRef[]> {
  const map = new Map<string, RevRef[]>();
  const tables: CatalogLocaleTable[] = [FR_TABLE, ...Object.values(CATALOG_TABLES)];
  for (const table of tables) {
    for (const [id, row] of Object.entries(table.actions)) {
      addRef(map, row[0], { kind: "label", key: id });
      addRef(map, row[1], { kind: "subtitle", key: id });
    }
    for (const [id, row] of Object.entries(table.categories)) {
      addRef(map, row[0], { kind: "category", key: id });
      addRef(map, row[1], { kind: "short", key: id });
    }
    for (const [key, text] of Object.entries(table.extras)) {
      addRef(map, text, { kind: "extra", key });
    }
  }
  return map;
}

function targetText(table: CatalogLocaleTable, ref: RevRef): string | undefined {
  switch (ref.kind) {
    case "label":
      return table.actions[ref.key]?.[0];
    case "subtitle":
      return table.actions[ref.key]?.[1];
    case "category":
      return table.categories[ref.key as ActionCategoryId]?.[0];
    case "short":
      return table.categories[ref.key as ActionCategoryId]?.[1];
    case "extra":
      return table.extras[ref.key];
  }
}

/**
 * Translates a catalog string (label, subtitle, category name or fallback text) written
 * in any supported language into `locale`. Returns `undefined` when the text is not a
 * catalog string, or when it is ambiguous (same text, different translations).
 */
export function translateCatalogText(locale: SupportedLocale, raw: string): string | undefined {
  const cacheKey = `${locale}\u0000${raw}`;
  const cached = lookupCache.get(cacheKey);
  if (cached !== undefined) return cached === null ? undefined : cached;

  if (!reverseIndex) reverseIndex = buildReverseIndex();
  const refs = reverseIndex.get(raw.trim());
  let result: string | undefined;
  if (refs) {
    const table = getCatalogTable(locale);
    const targets = new Set<string>();
    for (const ref of refs) {
      const text = targetText(table, ref);
      if (text) targets.add(text);
    }
    if (targets.size === 1) result = [...targets][0];
  }
  lookupCache.set(cacheKey, result ?? null);
  return result;
}
