// "Sign in with your browser" (HANDOFFS/39 bis): the flow, its errors and
// cancellation, the stored token and the sign-out. Run by scripts/check.mts.
// No network, no browser, no real timer: all three are test doubles.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { SUPPORTED_LOCALES } from "../src/core/i18n.ts";
import { ACCOUNT_TEXTS, ta, type AccountTextKey } from "../src/core/i18nAccount.ts";

const require = createRequire(import.meta.url);
const { createBrowserSignIn, approvalUrl, CODE_TTL_MS } = require("../electron/kaona-browser-signin.cjs");
const { createKaonaCloudSync } = require("../electron/kaona-sync.cjs");
const secrets = require("../electron/local-secrets.cjs");
const { registerAccountIpc } = require("../electron/ipc/account-ipc.cjs");

const CODE = "ABCD-EFGH";
const POLL = "poll_secret_0123456789abcdef0123456789";
const TOKEN = "tok_wheel_browser_session_0123456789";
const USER = { id: "u_1", email: "someone@example.com", handle: "someone" };
const httpError = (status: number) => Object.assign(new Error(`HTTP ${status}`), { status });

function fakeTimers() {
  const list: Array<{ fn: () => unknown; ms: number; done: boolean }> = [];
  return {
    setTimer: (fn: () => unknown, ms: number) => {
      const timer = { fn, ms, done: false };
      list.push(timer);
      return timer;
    },
    clearTimer: (timer: { done: boolean }) => {
      timer.done = true;
    },
    pending: () => list.filter((t) => !t.done),
    /** Fires the one waiting timer and waits for the poll it starts. */
    async fire() {
      const waiting = list.filter((t) => !t.done);
      assert.equal(waiting.length, 1, "Exactement un sondage en attente");
      waiting[0].done = true;
      await waiting[0].fn();
    },
  };
}

function harness(options: { start?: () => unknown; open?: () => unknown } = {}) {
  const timers = fakeTimers();
  const log = {
    requests: [] as Array<{ route: string; body: any }>,
    opened: [] as string[],
    sessions: [] as any[],
    revoked: [] as string[],
  };
  const polls: Array<() => unknown> = [];
  let clock = 1_000_000;
  const flow = createBrowserSignIn({
    request: async (_method: string, route: string, body: any) => {
      log.requests.push({ route, body });
      if (route === "/v1/auth/device-code") {
        return options.start ? options.start() : { code: CODE, pollToken: POLL, expiresAt: clock + CODE_TTL_MS, interval: 2 };
      }
      const next = polls.shift();
      return next ? next() : { pending: true };
    },
    openExternal: async (url: string) => {
      log.opened.push(url);
      if (options.open) await options.open();
    },
    deviceName: () => "Kaona Wheel (test)",
    onSession: (res: any) => {
      log.sessions.push(res);
    },
    revoke: async (token: string) => {
      log.revoked.push(token);
    },
    onChange: () => {},
    now: () => clock,
    ...timers,
  });
  return { flow, timers, log, polls, advance: (ms: number) => (clock += ms) };
}

async function checkFlow() {
  assert.equal(approvalUrl(CODE, "en"), "https://kaona.lucasmoreau.fr/id/approve#code=ABCD-EFGH");
  assert.equal(approvalUrl(CODE, "fr"), "https://kaona.lucasmoreau.fr/id/approve?lang=fr#code=ABCD-EFGH");
  assert.equal(approvalUrl(CODE, "de"), approvalUrl(CODE, "en"), "La page n'existe qu'en anglais et en français");

  // Success: ask with the app's name, open the browser, wait, receive once.
  {
    const h = harness();
    assert.deepEqual(await h.flow.start("en"), { ok: true });
    assert.deepEqual(h.log.requests[0], { route: "/v1/auth/device-code", body: { device: "Kaona Wheel (test)", app: "kaona-wheel" } });
    assert.deepEqual(h.log.opened, [approvalUrl(CODE, "en")]);
    assert.ok(!h.log.opened[0].includes(POLL), "Le jeton de sondage n'est jamais dans l'URL");
    const state = h.flow.getState();
    assert.deepEqual(state.browserSignIn, { code: CODE, page: "kaona.lucasmoreau.fr/id/approve", browserOpened: true });
    assert.ok(!JSON.stringify(state).includes(POLL), "Le jeton de sondage ne part pas vers la fenêtre");
    await h.timers.fire();
    assert.deepEqual(h.log.requests[1], { route: "/v1/auth/device-code/poll", body: { pollToken: POLL } });
    h.polls.push(() => ({ token: TOKEN, user: USER, expiresAt: 2_000_000 }));
    await h.timers.fire();
    assert.equal(h.log.sessions.length, 1);
    assert.equal(h.log.sessions[0].token, TOKEN);
    assert.deepEqual(h.flow.getState(), { browserSignIn: null, browserSignInError: null });
    assert.equal(h.timers.pending().length, 0, "Plus de sondage après la connexion");
    assert.deepEqual(h.log.revoked, []);
  }

  // Cancel: no more polling, nothing opened on the account.
  {
    const h = harness();
    await h.flow.start("en");
    h.flow.cancel();
    assert.deepEqual(h.flow.getState(), { browserSignIn: null, browserSignInError: null });
    assert.equal(h.timers.pending().length, 0);
    assert.deepEqual(h.log.sessions, []);
  }

  // Cancel while a poll is in flight: the session it brings back is closed, not used.
  {
    const h = harness();
    await h.flow.start("en");
    let release: (v: unknown) => void = () => {};
    h.polls.push(() => new Promise((r) => (release = r)));
    const inFlight = h.timers.fire();
    h.flow.cancel();
    release({ token: TOKEN, user: USER });
    await inFlight;
    assert.deepEqual(h.log.sessions, [], "Aucune connexion après une annulation");
    assert.deepEqual(h.log.revoked, [TOKEN], "La session orpheline est révoquée");
    assert.equal(h.timers.pending().length, 0);
  }

  // A second start replaces the first: only one waits.
  {
    const h = harness();
    await h.flow.start("en");
    await h.flow.start("fr");
    assert.equal(h.timers.pending().length, 1);
    assert.equal(h.log.opened[1], approvalUrl(CODE, "fr"));
  }

  // Cancel while the code is being asked for: no browser opens afterwards.
  {
    let release: (v: unknown) => void = () => {};
    const h = harness({ start: () => new Promise((r) => (release = r)) });
    const starting = h.flow.start("en");
    h.flow.cancel();
    release({ code: CODE, pollToken: POLL, interval: 2 });
    assert.deepEqual(await starting, { ok: false });
    assert.deepEqual(h.log.opened, []);
    assert.equal(h.timers.pending().length, 0);
  }

  // A timeout, a 429 or a 502 do not end a five-minute wait; 404 and 410 do.
  for (const final of [404, 410]) {
    const h = harness();
    await h.flow.start("en");
    for (const failure of [new Error("timeout"), httpError(429), httpError(502)]) {
      h.polls.push(() => {
        throw failure;
      });
      await h.timers.fire();
      assert.ok(h.flow.getState().browserSignIn, "On attend toujours");
      if ((failure as any).status === 429) assert.equal(h.timers.pending()[0].ms, 10_000, "Après un 429, on ralentit");
    }
    h.polls.push(() => {
      throw httpError(final);
    });
    await h.timers.fire();
    assert.deepEqual(h.flow.getState(), { browserSignIn: null, browserSignInError: "expired" });
    assert.equal(h.timers.pending().length, 0);
    h.flow.cancel();
    assert.equal(h.flow.getState().browserSignInError, null, "Annuler efface aussi l'erreur");
  }

  // Past five minutes: no request at all.
  {
    const h = harness();
    await h.flow.start("en");
    h.advance(CODE_TTL_MS);
    await h.timers.fire();
    assert.equal(h.log.requests.length, 1);
    assert.equal(h.flow.getState().browserSignInError, "expired");
  }

  // An incomplete answer is a failure, and any session in it is closed.
  {
    const h = harness();
    await h.flow.start("en");
    h.polls.push(() => ({ token: TOKEN }));
    await h.timers.fire();
    assert.equal(h.flow.getState().browserSignInError, "failed");
    assert.deepEqual(h.log.revoked, [TOKEN]);
    assert.deepEqual(h.log.sessions, []);
  }

  // No default browser: the code and the page stay on screen, and can be reopened.
  {
    let broken = true;
    const h = harness({
      open: () => {
        if (broken) throw new Error("no browser");
      },
    });
    await h.flow.start("en");
    assert.equal(h.flow.getState().browserSignIn.browserOpened, false);
    assert.equal(h.flow.getState().browserSignIn.code, CODE);
    assert.equal(h.timers.pending().length, 1, "On sonde quand même : le code peut être saisi à la main");
    broken = false;
    assert.deepEqual(await h.flow.reopen(), { ok: true });
    assert.equal(h.flow.getState().browserSignIn.browserOpened, true);
  }

  // The server cannot start the flow, or answers something that must not reach the browser.
  for (const [start, reason] of [
    [() => { throw new Error("offline"); }, "unavailable"],
    [() => { throw httpError(429); }, "rate_limited"],
    [() => ({ code: "ABCD&calc.exe", pollToken: POLL }), "unavailable"],
    [() => ({ code: CODE }), "unavailable"],
    [() => null, "unavailable"],
  ] as const) {
    const h = harness({ start });
    assert.deepEqual(await h.flow.start("en"), { ok: false, error: reason });
    assert.equal(h.flow.getState().browserSignInError, reason);
    assert.deepEqual(h.log.opened, [], "Rien n'est ouvert");
    assert.equal(h.timers.pending().length, 0);
  }
}

/** The whole path through kaona-sync: stored token, restart, sign-out. */
async function checkStoredSession() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "kw-sso-"));
  const userData = path.join(tmp, "Kaona Wheel");
  const sessionFile = path.join(userData, "kaona-session.json");
  const fakeSafe = {
    isEncryptionAvailable: () => true,
    encryptString: (s: string) => Buffer.from(Buffer.from(s, "utf8").toString("base64").split("").reverse().join(""), "utf8"),
    decryptString: (b: Buffer) => Buffer.from(b.toString("utf8").split("").reverse().join(""), "base64").toString("utf8"),
  };
  const calls: Array<{ method: string; route: string; auth: string; body: any }> = [];
  let expiresAt: number = Date.now() + 90 * 86400000; // milliseconds, as kaona-api sends it
  let logoutDown = false;
  const timers = fakeTimers();
  const opened: string[] = [];
  const intervals: ReturnType<typeof setInterval>[] = [];
  const realFetch = globalThis.fetch;
  const realSetInterval = globalThis.setInterval;
  // @ts-expect-error test double: fake Kaona ID API
  globalThis.fetch = async (url: string, init: any) => {
    const route = new URL(url).pathname;
    calls.push({ method: init.method, route, auth: init.headers.Authorization || "", body: init.body ? JSON.parse(init.body) : undefined });
    const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
    if (route === "/v1/auth/device-code") return json({ code: CODE, pollToken: POLL, interval: 2 });
    if (route === "/v1/auth/device-code/poll") return json({ token: TOKEN, user: USER, expiresAt });
    if (route === "/v1/auth/magic-link/verify") return json({ token: `${TOKEN}_mail`, user: USER, expiresAt });
    if (route === "/v1/auth/logout") return logoutDown ? json({ error: "down" }, 502) : json({ ok: true });
    return json({ values: {} });
  };
  // @ts-expect-error test double
  globalThis.setInterval = (...args: Parameters<typeof setInterval>) => {
    const id = realSetInterval(...args);
    intervals.push(id);
    return id;
  };
  const create = () =>
    createKaonaCloudSync({
      app: { getPath: () => userData },
      getConfig: () => ({ settings: {}, profiles: [], macros: [], snippets: [] }),
      applyMergedConfig: () => {},
      onStateChanged: () => {},
      safeStorage: fakeSafe,
      openExternal: async (url: string) => void opened.push(url),
      signInTimers: { setTimer: timers.setTimer, clearTimer: timers.clearTimer },
    });
  const logouts = () => calls.filter((c) => c.route === "/v1/auth/logout").map((c) => c.auth);
  const signInByBrowser = async (cloud: any) => {
    await cloud.startBrowserSignIn("fr");
    await timers.fire();
    await secrets.flushPendingWrites();
  };

  try {
    const cloud = create();
    await signInByBrowser(cloud);
    assert.deepEqual(opened, [approvalUrl(CODE, "fr")]);
    assert.equal(calls[0].auth, "", "La demande de code part sans session");
    assert.equal(cloud.getState().signedIn, true);
    assert.equal(cloud.getState().browserSignIn, null);
    assert.ok(!JSON.stringify(cloud.getState()).includes(TOKEN), "Le jeton ne part jamais vers la fenêtre");
    const onDisk = fs.readFileSync(sessionFile, "utf8");
    assert.ok(!onDisk.includes(TOKEN) && !onDisk.includes(POLL), "Jeton chiffré sur le disque, jeton de sondage jamais écrit");
    for (const file of fs.readdirSync(userData)) {
      assert.ok(!fs.readFileSync(path.join(userData, file), "utf8").includes(TOKEN), `${file} sans jeton en clair`);
    }

    // Restart: the session is still there (expiresAt is a number).
    const restarted = create();
    await restarted.init();
    assert.equal(restarted.getState().signedIn, true, "La session survit au redémarrage");

    // Clicked before the session file was read back: the attempt stops, nothing polls unseen.
    const early = create();
    await early.startBrowserSignIn("en");
    assert.ok(early.getState().browserSignIn);
    await early.init();
    assert.equal(early.getState().signedIn, true);
    assert.equal(early.getState().browserSignIn, null, "Session relue : l'essai par le navigateur s'arrête");
    assert.equal(timers.pending().length, 0, "Plus de sondage caché");

    // Sign-out: closed on the server with its own token, then gone from the disk.
    const out = await restarted.signOut();
    await secrets.flushPendingWrites();
    assert.equal(out.revoked, true);
    assert.equal(restarted.getState().signedIn, false);
    assert.deepEqual(logouts(), [`Bearer ${TOKEN}`]);
    assert.ok(!fs.existsSync(sessionFile), "Fichier de session supprimé");

    // Server unreachable: signed out here all the same, and said so.
    const offline = create();
    await signInByBrowser(offline);
    logoutDown = true;
    assert.equal((await offline.signOut()).revoked, false);
    await secrets.flushPendingWrites();
    assert.ok(!fs.existsSync(sessionFile));
    logoutDown = false;

    // A session saved by 2.6.1 or older (signed out on screen since its restart)
    // comes back, but sends nothing until the user agrees again.
    await secrets.writeSealedJsonFile(sessionFile, { token: TOKEN, user: USER, expiresAt }, fakeSafe);
    fs.writeFileSync(path.join(userData, "kaona-sync-meta.json"), JSON.stringify({ consentAt: new Date().toISOString() }));
    const before = calls.length;
    const old = create();
    await old.init();
    assert.equal(old.getState().signedIn, true);
    assert.equal(old.getState().needsConsent, true, "Nouvel accord demandé");
    assert.equal((await old.syncNow("periodic")).ok, true);
    await secrets.flushPendingWrites();
    const again = create();
    await again.init();
    assert.equal(again.getState().needsConsent, true, "Toujours demandé tant qu'il n'est pas donné");
    assert.equal(calls.length, before, "Rien n'est envoyé ni lu sans accord");
    await again.grantConsent();
    const agreed = create();
    await agreed.init();
    assert.equal(agreed.getState().needsConsent, false, "L'accord donné est conservé");
    await agreed.signOut();
    await secrets.flushPendingWrites();

    // An expired session is not taken back.
    expiresAt = Date.now() - 1000;
    await signInByBrowser(create());
    const expired = create();
    await expired.init();
    assert.equal(expired.getState().signedIn, false, "Session expirée ignorée");
    fs.rmSync(sessionFile, { force: true });
    expiresAt = Date.now() + 86400000;

    // Signing out, or signing in by e-mail, drops a browser attempt under way.
    const waiting = create();
    await waiting.startBrowserSignIn("en");
    assert.ok(waiting.getState().browserSignIn);
    await waiting.signOut();
    assert.equal(waiting.getState().browserSignIn, null);
    assert.equal(timers.pending().length, 0);
    await waiting.startBrowserSignIn("en");
    assert.equal((await waiting.verifyMagicCode("someone@example.com", "123456")).ok, true);
    assert.equal(waiting.getState().browserSignIn, null);
    assert.equal(timers.pending().length, 0);
    const codesAsked = calls.filter((c) => c.route === "/v1/auth/device-code").length;
    await waiting.startBrowserSignIn("en");
    assert.equal(calls.filter((c) => c.route === "/v1/auth/device-code").length, codesAsked, "Déjà connecté : aucun nouveau code");
    await waiting.signOut();
    await secrets.flushPendingWrites();
    assert.ok(
      calls.filter((c) => c.route.startsWith("/v1/auth/device-code")).every((c) => c.auth === ""),
      "Demande et sondage du code toujours sans jeton de session"
    );
  } finally {
    globalThis.fetch = realFetch;
    globalThis.setInterval = realSetInterval;
    for (const id of intervals) clearInterval(id);
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

function checkIpcAndTexts(root: string) {
  const handlers: Record<string, any> = {};
  const locales: string[] = [];
  registerAccountIpc(
    { handle: (name: string, fn: any) => (handlers[name] = fn) },
    { getSync: () => ({ startBrowserSignIn: (locale: string) => (locales.push(locale), { ok: true }) }) }
  );
  for (const sent of ["fr", "de", "https://evil.example", undefined]) handlers["kaonaAccount:startBrowserSignIn"]({}, sent);
  assert.deepEqual(locales, ["fr", "en", "en", "en"], "La fenêtre ne choisit que la langue de la page");
  assert.ok(handlers["kaonaAccount:cancelBrowserSignIn"] && handlers["kaonaAccount:reopenBrowserSignIn"]);
  assert.ok(!handlers["kaonaAccount:pollDevicePairing"], "Le sondage ne dépend plus de la fenêtre");

  const mainSrc = fs.readFileSync(path.join(root, "electron", "main.cjs"), "utf8");
  assert.ok(mainSrc.includes("openExternal: (url) => shell.openExternal(url),"), "Navigateur par défaut branché");
  const syncSrc = fs.readFileSync(path.join(root, "electron", "kaona-sync.cjs"), "utf8");
  assert.ok(
    syncSrc.includes("request: (method, route, body) => apiRequest(method, route, body, ANONYMOUS),") &&
      syncSrc.includes("tokenOverride === ANONYMOUS ? null"),
    "Code d'appareil : jamais d'en-tête Authorization, même avec une session en mémoire"
  );
  const dashboard = fs.readFileSync(path.join(root, "src", "components", "StudioDashboard.tsx"), "utf8");
  const card = dashboard.slice(dashboard.indexOf('settingsCategory === "kaona_cloud" &&'), dashboard.indexOf('settingsCategory === "mouse_audio" &&'));
  assert.ok(card.includes('ta(locale, "browserTitle")') && card.includes('ta(locale, "emailTitle")'), "Navigateur et e-mail côte à côte");
  assert.ok(!card.includes('locale === "fr"'), "Écran Kaona ID : plus de texte limité au français et à l'anglais");
  assert.ok(
    dashboard.includes('if (kaonaAccount.signedIn && browserWaitRef.current) showToast(ta(locale, "signedInToast"));'),
    "Approuvé dans le navigateur : la fenêtre le confirme"
  );

  const keys = Object.keys(ACCOUNT_TEXTS.en) as AccountTextKey[];
  for (const locale of SUPPORTED_LOCALES) {
    const dict = ACCOUNT_TEXTS[locale];
    assert.deepEqual(Object.keys(dict).sort(), [...keys].sort(), `Textes Kaona ID complets (${locale})`);
    for (const key of keys) assert.ok(dict[key].trim(), `${locale}.${key} vide`);
    assert.ok(dict.browserManual.includes("{page}") && dict.withheld.includes("{n}"), `Variables conservées (${locale})`);
    if (locale !== "en") assert.notEqual(dict.browserDesc, ACCOUNT_TEXTS.en.browserDesc, `Traduit (${locale})`);
  }
  assert.ok(ta("ja", "browserManual", { page: "example.test/p" }).includes("example.test/p"));
  assert.equal(ta("xx" as any, "cancel"), "Cancel", "Repli sur l'anglais");
}

export async function checkBrowserSignIn(root: string): Promise<void> {
  await checkFlow();
  await checkStoredSession();
  checkIpcAndTexts(root);
}
