// Gestures checked by scripts/verify-kit-motion.mjs (Kaona Kit 1.2.0 in the Studio).
// Headless Chrome runs in en-US, without Electron (the fallback bridge of wheelBridge.ts).
// Each gesture is a real CDP click or typing.
//   expectFinal(h, mode): the state right after the gesture (null = right)
//   waitDone(h): waits for what the gesture starts (the 2 s then count from there)
//   afterDone(h, mode): the state once waitDone is over

// Puts data-kw-target on the element the expression returns, for a real click on it.
const mark = (expr) =>
  `(() => { document.querySelectorAll('[data-kw-target]').forEach((e) => e.removeAttribute('data-kw-target')); const el = (${expr}); if (!el) return false; el.setAttribute('data-kw-target', '1'); return true; })()`;
const byText = (sel, text) => `[...document.querySelectorAll(${JSON.stringify(sel)})].find((b) => b.textContent.trim() === ${JSON.stringify(text)})`;
async function clickWhere(h, expr) {
  if (!(await h.ev(mark(expr)))) throw new Error(`introuvable : ${expr.slice(0, 100)}`);
  await h.click("[data-kw-target]");
}
const openTab = async (h, id) => {
  await h.click(`nav [data-kpill-key="${id}"]`);
  await h.sleep(250);
};
const openSettings = async (h, category) => {
  await clickWhere(h, byText("aside button", "Settings"));
  await h.sleep(250);
  if (category) {
    await h.click(`[data-kpill-key="${category}"]`);
    await h.sleep(250);
  }
};
const TEMPLATE_BTN = `[...document.querySelectorAll('button')].find((b) => b.className.includes('justify-between px-2.5 py-2 rounded-lg'))`;
const yes = (ok, why) => (ok ? null : why);

// Kit 1.3.0 "Interface sounds" (Settings > Appearance): each gesture starts from all sounds on.
const SOUNDS = ".k-sounds";
const soundsReset = async (h) => {
  await openSettings(h, "appearance");
  await h.ev(`(() => { const S = window.KaonaSons; S.couper(false); for (const g of S.groupes()) S.couperGroupe(g.id, false); return true; })()`);
  await h.sleep(150);
};
const soundRow = (id) => `${SOUNDS} .ksons__ligne[data-groupe="${id}"] .ktoggle`;
const SOUND_MAIN = `${SOUNDS} .ksons__ligne--general .ktoggle`;
const offTypes = `JSON.parse(localStorage.getItem('kaona:sons:off') || '[]')`;

export const GESTURES = [
  {
    name: "sons : couper le type Hover",
    kitTarget: ".ktoggle, .ktoggle__knob",
    prepare: soundsReset,
    act: (h) => h.click(soundRow("hover")),
    expectFinal: async (h) =>
      yes(
        await h.ev(`${offTypes}.join(',') === 'hover' && window.KaonaSons.groupeCoupe('hover') && !window.KaonaSons.groupeCoupe('click') && window.KaonaSons.jouer('hover') === false && document.querySelector(${JSON.stringify(soundRow("hover"))}).getAttribute('aria-checked') === 'false'`),
        "Hover pas coupé seul (clé, API ou interrupteur)"
      ),
  },
  {
    name: "sons : tout couper (la liste se cache)",
    kitTarget: ".ktoggle, .ktoggle__knob",
    prepare: async (h) => {
      await soundsReset(h);
      await h.click(soundRow("hover"));
      await h.sleep(2200);
    },
    act: (h) => h.click(SOUND_MAIN),
    expectFinal: async (h) =>
      yes(await h.ev(`localStorage.getItem('kaona:sons') === 'off' && document.querySelector('${SOUNDS} .ksons__types').hidden === true`), "kaona:sons pas à off ou liste visible"),
  },
  {
    name: "sons : tout rallumer (les types d'avant)",
    kitTarget: ".ktoggle, .ktoggle__knob",
    prepare: async (h) => {
      await soundsReset(h);
      await h.click(soundRow("hover"));
      await h.sleep(300);
      await h.click(SOUND_MAIN);
      await h.sleep(2200);
    },
    act: (h) => h.click(SOUND_MAIN),
    expectFinal: async (h) =>
      yes(
        await h.ev(`localStorage.getItem('kaona:sons') !== 'off' && document.querySelector('${SOUNDS} .ksons__types').hidden === false && ${offTypes}.join(',') === 'hover' && document.querySelector(${JSON.stringify(soundRow("hover"))}).getAttribute('aria-checked') === 'false' && document.querySelector(${JSON.stringify(soundRow("click"))}).getAttribute('aria-checked') === 'true'`),
        "général pas rallumé, liste cachée ou types d'avant perdus"
      ),
  },
  {
    name: "pill : onglet Macros",
    kitTarget: ".kpill",
    act: (h) => h.click('nav [data-kpill-key="macros"]'),
    expectFinal: async (h) =>
      yes(await h.ev(`document.querySelector('nav [data-kpill-key="macros"]').classList.contains('k-btn-accent') && !!document.querySelector('nav > .kpill:not(.is-off)')`), "onglet ou pastille"),
  },
  {
    name: "pill : rubrique des Réglages",
    kitTarget: ".kpill",
    prepare: (h) => openSettings(h),
    act: (h) => h.click('[data-kpill-key="general"]'),
    expectFinal: async (h) => yes(await h.ev(`document.querySelector('[data-kpill-key="general"]').classList.contains('k-btn-accent')`), "rubrique"),
  },
  {
    name: "pill : mode Profils par appli",
    kitTarget: ".kpill",
    prepare: (h) => openTab(h, "profiles"),
    act: (h) => h.click('[data-kpill-key="apps"]'),
    expectFinal: async (h) => yes(await h.ev(`document.querySelector('[data-kpill-key="apps"]').getAttribute('data-kpill-active') === 'true'`), "mode"),
  },
  {
    name: "pill : onglet des mini-outils",
    kitTarget: ".kpill",
    prepare: (h) => openTab(h, "tools"),
    act: (h) => clickWhere(h, `[...document.querySelectorAll('.k-card-elevated [data-kpill-key]')].find((b) => !b.classList.contains('k-btn-accent'))`),
    expectFinal: async (h) => yes(await h.ev(`!!document.querySelector('[data-kw-target].k-btn-accent')`), "outil"),
  },
  {
    name: "toggle : un réglage Général",
    kitTarget: ".ktoggle, .ktoggle__knob",
    prepare: (h) => openSettings(h, "general"),
    act: (h) => clickWhere(h, `document.querySelector('.ktoggle[aria-checked="false"]')`),
    expectFinal: async (h) => yes(await h.ev(`document.querySelector('[data-kw-target]').getAttribute('aria-checked') === 'true'`), "aria-checked pas posé tout de suite"),
  },
  {
    name: "themeRipple : thème Frost",
    kitTarget: ".kripple",
    prepare: (h) => openSettings(h, "appearance"),
    act: (h) => h.click('button[data-theme-id="frost"]'),
    // Under a guardrail the theme applies at once; otherwise once the circle covers the window (420 ms).
    expectFinal: async (h, mode) => (mode === "normal" ? null : yes(await h.ev(`document.documentElement.dataset.theme === 'frost'`), "thème pas appliqué tout de suite")),
    waitDone: async (h) => {
      for (let i = 0; i < 30 && (await h.ev(`document.documentElement.dataset.theme !== 'frost'`)); i++) await h.sleep(100);
    },
    afterDone: async (h) => yes(await h.ev(`document.documentElement.dataset.theme === 'frost'`), "thème non appliqué"),
  },
  {
    name: "cascade + highlight : recherche d'action",
    kitTarget: "mark.kmark > *, [data-kcascade-key]",
    prepare: (h) => openTab(h, "wheel"),
    act: async (h) => {
      await clickWhere(h, `[...document.querySelectorAll('input[type="text"]')].find((i) => i.className.includes('pl-9'))`);
      await h.typeText("volume");
    },
    expectFinal: async (h) => yes(await h.ev(`document.querySelectorAll('mark.kmark').length > 0`), "aucun <mark>"),
  },
  {
    // The fallback bridge (no Electron) closes the file dialog at once: the button must just come back.
    name: "confirm : export, boîte fermée",
    prepare: (h) => openSettings(h, "general"),
    act: (h) => clickWhere(h, byText("button", "Export Config")),
    noAnimExpected: true,
    expectFinal: async (h) => yes(await h.ev(`!document.querySelector('[data-kaona-busy="1"]')`), "bouton resté occupé"),
  },
  {
    name: "dissolve + undoBar : supprimer une macro puis Annuler",
    kitTarget: "[data-macro-id], [data-macro-id] *",
    prepare: async (h) => {
      await openTab(h, "macros");
      await clickWhere(h, TEMPLATE_BTN);
      await h.sleep(150);
      await clickWhere(h, TEMPLATE_BTN);
      await h.sleep(400);
    },
    act: (h) => h.click('button[title="Delete"]'),
    waitDone: async (h) => {
      for (let i = 0; i < 30 && !(await h.ev(`!!document.querySelector('.kundo__btn')`)); i++) await h.sleep(100);
      await h.click(".kundo__btn");
      await h.sleep(300);
    },
    afterDone: async (h) => yes((await h.ev(`document.querySelectorAll('[data-macro-id]').length`)) === 2 && !(await h.ev(`!!document.querySelector('.kundo')`)), "macro non restaurée ou barre restée"),
  },
  {
    name: "dissolve + undoBar : supprimer un profil puis Annuler",
    kitTarget: "[data-profile-card], [data-profile-card] *",
    prepare: async (h) => {
      await openTab(h, "profiles");
      await clickWhere(h, byText("button", "New Profile"));
      await h.sleep(400);
      await h.ev(`window.__kwProfiles = document.querySelectorAll('[data-profile-card]').length`);
    },
    act: (h) => clickWhere(h, `[...document.querySelectorAll('[data-profile-card] button[title="Delete"]')].pop()`),
    waitDone: async (h) => {
      for (let i = 0; i < 30 && !(await h.ev(`!!document.querySelector('.kundo__btn')`)); i++) await h.sleep(100);
      const gone = await h.ev(`document.querySelectorAll('[data-profile-card]').length === window.__kwProfiles - 1`);
      if (!gone) throw new Error("profil non supprimé");
      await h.click(".kundo__btn");
      await h.sleep(300);
    },
    afterDone: async (h) => yes(await h.ev(`document.querySelectorAll('[data-profile-card]').length === window.__kwProfiles && !document.querySelector('.kundo')`), "profil non restauré ou barre restée"),
  },
];
