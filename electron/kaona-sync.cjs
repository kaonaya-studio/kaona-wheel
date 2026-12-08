const fs = require("node:fs");
const path = require("node:path");
const os = require("node:os");
const crypto = require("node:crypto");
const configGuard = require("./config-guard.cjs");

const localSecrets = require("./local-secrets.cjs");
const { createBrowserSignIn } = require("./kaona-browser-signin.cjs");

const PRODUCTION_API_BASE = "https://kaona-api.lucasmoreau.fr";

/**
 * KAONA_API_URL may point the app at another server (development, tests), but
 * only over HTTPS, or plain HTTP on this machine. Any other value disables
 * Cloud Sync instead of silently falling back to the production server.
 */
function resolveApiBase(envValue) {
  if (envValue === undefined || envValue === null || envValue === "") return PRODUCTION_API_BASE;
  try {
    const u = new URL(String(envValue));
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
    if (u.protocol === "https:" || (u.protocol === "http:" && loopback)) {
      return u.toString().replace(/\/+$/, "");
    }
  } catch {}
  return null;
}

const DEFAULT_API_BASE = resolveApiBase(process.env.KAONA_API_URL);
// Kaona Wheel only ever uses its own Kaona ID session (userData/kaona-session.json,
// signed in from Wheel). It never reads the session files or databases of the
// other Kaona apps: that looked like credential theft (kaona-wheel a-lire/
// inventaire-hook-defender.md) and let one app reuse another app's token.
const FORBIDDEN_KEY_RE = /key|token|secret|password|passwd|session|salt|cookie/i;
const VALID_KEY_RE = /^[a-z][a-zA-Z0-9:_.-]{0,63}$/;
const MAX_ENTRY_BYTES = 15200; // Strictly under kaona-api's 16384-byte per-key limit
const MAX_BATCH_BYTES = 40000; // Strictly under kaona-api's 64KB body limit
// A Kaona ID answer is a few kilobytes: anything past this is refused, unread.
const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

/** Reads a fetch Response as text, refusing more than `maxBytes` (header first, then bytes read). */
async function readResponseTextCapped(res, maxBytes = MAX_RESPONSE_BYTES) {
  const tooLarge = () => {
    const err = new Error("Réponse de Kaona Cloud trop volumineuse.");
    err.code = "RESPONSE_TOO_LARGE";
    return err;
  };
  const declared = Number(res.headers && res.headers.get ? res.headers.get("content-length") : NaN);
  if (Number.isFinite(declared) && declared > maxBytes) {
    try {
      if (res.body && res.body.cancel) await res.body.cancel();
    } catch {}
    throw tooLarge();
  }
  if (!res.body || typeof res.body.getReader !== "function") {
    const text = await res.text();
    if (Buffer.byteLength(text, "utf8") > maxBytes) throw tooLarge();
    return text;
  }
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      try {
        await reader.cancel();
      } catch {}
      throw tooLarge();
    }
    chunks.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function profileCloudKey(profileId) {
  const hex = crypto.createHash("sha1").update(String(profileId || "global")).digest("hex").slice(0, 16);
  return `wheel.p.${hex}`;
}

function platformInputCloudKey(plat = process.platform) {
  const tag = plat === "darwin" ? "darwin" : plat === "linux" ? "linux" : "win32";
  return `wheel.input.${tag}`;
}

function isSafeSettingKey(k) {
  return typeof k === "string" && VALID_KEY_RE.test(k) && !FORBIDDEN_KEY_RE.test(k);
}

function sanitizeActionForCloud(action) {
  if (!action || typeof action !== "object") return action;
  const copy = { ...action };
  if (typeof copy.appIconDataUrl === "string" && copy.appIconDataUrl.length > 1200) {
    delete copy.appIconDataUrl;
  }
  if (copy.type === "sub_wheel" && Array.isArray(copy.slices)) {
    copy.slices = copy.slices.slice(0, 12).map(sanitizeSliceForCloud);
  }
  return copy;
}

function sanitizeMouseButtonsForCloud(mouseButtons) {
  if (!mouseButtons || typeof mouseButtons !== "object") return undefined;
  const out = {};
  for (const btn of ["Mouse4", "Mouse5", "MiddleClick"]) {
    if (mouseButtons[btn] && typeof mouseButtons[btn] === "object") {
      out[btn] = sanitizeActionForCloud(mouseButtons[btn]);
    }
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

function sanitizeSliceForCloud(slice) {
  if (!slice || typeof slice !== "object") return slice;
  const out = {
    ...slice,
    action: sanitizeActionForCloud(slice.action),
  };
  if (typeof out.customIconUrl === "string" && out.customIconUrl.length > 1200) {
    delete out.customIconUrl;
  }
  if (out.pushPast && out.pushPast.mode === "sub_fan" && Array.isArray(out.pushPast.items)) {
    out.pushPast = {
      ...out.pushPast,
      items: out.pushPast.items.map((sub) => {
        const s = { ...sub, action: sanitizeActionForCloud(sub.action) };
        if (typeof s.customIconUrl === "string" && s.customIconUrl.length > 1200) {
          delete s.customIconUrl;
        }
        return s;
      }),
    };
  }
  return out;
}

function sanitizeProfileForCloud(profile) {
  if (!profile || typeof profile !== "object") return null;
  const clean = {
    id: String(profile.id || ""),
    name: String(profile.name || "Profil"),
    icon: String(profile.icon || "Sparkles"),
    isDefault: Boolean(profile.isDefault),
    enabled: profile.enabled !== false,
    matchExes: Array.isArray(profile.matchExes) ? profile.matchExes.slice(0, 24) : [],
    matchTitles: Array.isArray(profile.matchTitles) ? profile.matchTitles.slice(0, 24) : [],
    matchChildExes: Array.isArray(profile.matchChildExes) ? profile.matchChildExes.slice(0, 24) : undefined,
    ring1: Array.isArray(profile.ring1) ? profile.ring1.map(sanitizeSliceForCloud) : [],
    ring2: Array.isArray(profile.ring2) ? profile.ring2.map(sanitizeSliceForCloud) : [],
    stashedRing1: Array.isArray(profile.stashedRing1) ? profile.stashedRing1.map(sanitizeSliceForCloud) : undefined,
    mouseButtons: sanitizeMouseButtonsForCloud(profile.mouseButtons),
  };
  const bytes = Buffer.byteLength(JSON.stringify(clean), "utf8");
  if (bytes <= MAX_ENTRY_BYTES) return clean;

  // Ultra-safe fallback if a profile has large embedded icons/stashedRing1
  const slim = {
    ...clean,
    stashedRing1: undefined,
    ring1: clean.ring1.map((s) => ({ ...s, customIconUrl: undefined })),
    ring2: clean.ring2.map((s) => ({ ...s, customIconUrl: undefined })),
  };
  if (Buffer.byteLength(JSON.stringify(slim), "utf8") <= MAX_ENTRY_BYTES) return slim;
  return null;
}

function mergeCloudProfilePreservingLocalIcons(cloudProfile, localProfile) {
  if (!localProfile) return cloudProfile;
  const localSliceIcons = new Map();
  for (const s of [...(localProfile.ring1 || []), ...(localProfile.ring2 || [])]) {
    if (s && s.id) {
      localSliceIcons.set(s.id, {
        customIconUrl: s.customIconUrl,
        appIconDataUrl: s.action && s.action.appIconDataUrl,
      });
    }
  }
  const restoreSlice = (s) => {
    const saved = s && s.id ? localSliceIcons.get(s.id) : null;
    if (!saved) return s;
    const next = { ...s };
    if (!next.customIconUrl && saved.customIconUrl) next.customIconUrl = saved.customIconUrl;
    if (next.action && !next.action.appIconDataUrl && saved.appIconDataUrl) {
      next.action = { ...next.action, appIconDataUrl: saved.appIconDataUrl };
    }
    return next;
  };
  return {
    ...cloudProfile,
    ring1: Array.isArray(cloudProfile.ring1) ? cloudProfile.ring1.map(restoreSlice) : [],
    ring2: Array.isArray(cloudProfile.ring2) ? cloudProfile.ring2.map(restoreSlice) : [],
  };
}

function extractSyncedPrefs(settings, deletedProfileIds) {
  const s = settings || {};
  return {
    theme: s.theme || "glass",
    wheelSkin: s.wheelSkin || "kaona_glass",
    wheelRingMode: s.wheelRingMode || "paged_single",
    language: s.language || "auto",
    wheelScale: typeof s.wheelScale === "number" ? s.wheelScale : 1.0,
    livingCover: Boolean(s.livingCover),
    soundHaptics: s.soundHaptics !== false,
    soundVolume: typeof s.soundVolume === "number" ? s.soundVolume : 0.4,
    pauseInFullscreen: s.pauseInFullscreen !== false,
    excludedExes: Array.isArray(s.excludedExes) ? s.excludedExes.slice(0, 64) : [],
    openAtCenterOfScreen: Boolean(s.openAtCenterOfScreen),
    osdEnabled: s.osdEnabled !== false,
    appProfilesEnabled: Boolean(s.appProfilesEnabled),
    keepRing2Global: s.keepRing2Global !== false,
    defaultColorFormat: s.defaultColorFormat || "HEX",
    albumCoverHubBg: s.albumCoverHubBg !== false,
    dropToWheelEnabled: s.dropToWheelEnabled !== false,
    magicSelectionRingAuto: s.magicSelectionRingAuto !== false,
    kaonaCloudAutoSync: s.kaonaCloudAutoSync !== false,
    onboardingCompleted: Boolean(s.onboardingCompleted),
    clipboardPrivacyGuard: s.clipboardPrivacyGuard !== false,
    deletedProfileIds: Array.isArray(deletedProfileIds) ? deletedProfileIds.slice(0, 64) : [],
  };
}

function extractSyncedPlatformInput(settings) {
  const s = settings || {};
  return {
    trigger: s.trigger
      ? {
          enabled: typeof s.trigger.enabled === "boolean" ? s.trigger.enabled : true,
          kind: s.trigger.kind === "mouse" ? "mouse" : "key",
          mouseButton: ["Mouse4", "Mouse5", "MiddleClick"].includes(s.trigger.mouseButton)
            ? s.trigger.mouseButton
            : "Mouse5",
          vk: typeof s.trigger.vk === "number" ? s.trigger.vk : 32,
          key: String(s.trigger.key || s.trigger.charName || "Space").slice(0, 32),
          charName: String(s.trigger.key || s.trigger.charName || "Space").slice(0, 32),
          ctrl: Boolean(s.trigger.ctrl),
          alt: Boolean(s.trigger.alt),
          shift: Boolean(s.trigger.shift),
          win: Boolean(s.trigger.win),
          label: String(s.trigger.label || "").slice(0, 80),
        }
      : undefined,
    secondaryTrigger: s.secondaryTrigger
      ? {
          enabled: Boolean(s.secondaryTrigger.enabled),
          kind: s.secondaryTrigger.kind === "mouse" ? "mouse" : "key",
          mouseButton: ["Mouse4", "Mouse5", "MiddleClick"].includes(s.secondaryTrigger.mouseButton)
            ? s.secondaryTrigger.mouseButton
            : "Mouse5",
          vk: typeof s.secondaryTrigger.vk === "number" ? s.secondaryTrigger.vk : 32,
          key: String(s.secondaryTrigger.key || s.secondaryTrigger.charName || "Space").slice(0, 32),
          charName: String(s.secondaryTrigger.key || s.secondaryTrigger.charName || "Space").slice(0, 32),
          ctrl: Boolean(s.secondaryTrigger.ctrl),
          alt: Boolean(s.secondaryTrigger.alt),
          shift: Boolean(s.secondaryTrigger.shift),
          win: Boolean(s.secondaryTrigger.win),
          label: String(s.secondaryTrigger.label || "").slice(0, 80),
        }
      : undefined,
    tapBehavior: s.tapBehavior || "custom_action",
    tapAction: s.tapAction ? sanitizeActionForCloud(s.tapAction) : undefined,
    tapActionLabel: String(s.tapActionLabel || "").slice(0, 80),
    thumbWheelMode: s.thumbWheelMode || "volume",
    thumbChordsEnabled: Boolean(s.thumbChordsEnabled),
    thumbChordLeftAction: s.thumbChordLeftAction ? sanitizeActionForCloud(s.thumbChordLeftAction) : undefined,
    thumbChordMiddleAction: s.thumbChordMiddleAction ? sanitizeActionForCloud(s.thumbChordMiddleAction) : undefined,
    activeMouseDpiPresetId: typeof s.activeMouseDpiPresetId === "string" ? s.activeMouseDpiPresetId.slice(0, 64) : undefined,
    mouseDpiPresets: Array.isArray(s.mouseDpiPresets)
      ? s.mouseDpiPresets.slice(0, 12).map((p) => ({
          id: String(p.id || "").slice(0, 64),
          label: String(p.label || "DPI").slice(0, 32),
          dpi: Math.max(200, Math.min(8000, Math.round(Number(p.dpi) || 1200))),
          winSpeed: Math.max(1, Math.min(20, Math.round(Number(p.winSpeed) || 10))),
        }))
      : undefined,
  };
}

function buildCloudEntriesFromConfig(config, plat = process.platform) {
  const entries = {};
  if (!config || typeof config !== "object") return entries;

  entries["wheel.prefs"] = extractSyncedPrefs(config.settings, config.deletedProfileIds);
  entries[platformInputCloudKey(plat)] = extractSyncedPlatformInput(config.settings);

  const profiles = Array.isArray(config.profiles) ? config.profiles : [];
  const profileIds = [];
  for (const prof of profiles.slice(0, 24)) {
    if (!prof || !prof.id) continue;
    const key = profileCloudKey(prof.id);
    if (!isSafeSettingKey(key)) continue;
    const cleanProf = sanitizeProfileForCloud(prof);
    if (cleanProf) {
      entries[key] = cleanProf;
      profileIds.push(prof.id);
    }
  }

  entries["wheel.p.index"] = {
    ids: profileIds,
    deletedIds: Array.isArray(config.deletedProfileIds) ? config.deletedProfileIds.slice(0, 64) : [],
  };

  if (Array.isArray(config.snippets)) {
    const snips = config.snippets.slice(0, 80);
    if (Buffer.byteLength(JSON.stringify(snips), "utf8") <= MAX_ENTRY_BYTES) {
      entries["wheel.snippets"] = snips;
    }
  }

  if (Array.isArray(config.macros)) {
    const macros = config.macros.slice(0, 40);
    if (Buffer.byteLength(JSON.stringify(macros), "utf8") <= MAX_ENTRY_BYTES) {
      entries["wheel.macros"] = macros;
    }
  }

  return entries;
}

/**
 * Keys whose content looks like a secret (API key, private key, JWT). They are
 * neither uploaded nor downloaded: since snippets and macros are replaced
 * wholesale on download, pulling a key that was withheld locally would delete
 * the local item.
 */
function findWithheldKeys(entries) {
  const out = new Set();
  for (const [k, v] of Object.entries(entries || {})) {
    if (k === "wheel.p.index") continue;
    if (configGuard.containsSecretText(v)) out.add(k);
  }
  return out;
}

// A remote timestamp further ahead than this is refused: kept, it would win every
// later merge and local edits of that key would never be pushed again.
const MAX_REMOTE_CLOCK_SKEW_MS = 24 * 60 * 60 * 1000;

/** Remote entries without a usable timestamp, or dated in the future, are ignored. */
function dropFutureEntries(values, now) {
  const out = {};
  if (!values || typeof values !== "object") return out;
  for (const [k, entry] of Object.entries(values)) {
    if (!entry || typeof entry !== "object") continue;
    const at = entry.at;
    if (typeof at !== "number" || !Number.isFinite(at) || at < 0 || at > now + MAX_REMOTE_CLOCK_SKEW_MS) continue;
    out[k] = entry;
  }
  return out;
}

// No automatic network request in the first minutes after launch (startup, config push,
// periodic sync). Only what the user triggers (button, sign-in) goes out at once.
const AUTO_NETWORK_DELAY_MS = 5 * 60 * 1000;

/** kaona-api sends `expiresAt` in milliseconds; older session files may hold a date string. */
function expiryMs(value) {
  const ms = typeof value === "number" ? value : Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

// Session files written from this version on. Up to 2.6.1, a session with a
// numeric expiry was silently ignored at the next launch.
const SESSION_FORMAT = 2;

// apiRequest(..., ANONYMOUS): sent without any Authorization header.
const ANONYMOUS = Symbol("anonymous");

function createKaonaCloudSync({
  app,
  getConfig,
  applyMergedConfig,
  onStateChanged,
  safeStorage,
  openExternal,
  signInTimers,
  autoNetworkDelayMs = AUTO_NETWORK_DELAY_MS,
  now = Date.now,
}) {
  const autoNetworkAllowedAt = now() + autoNetworkDelayMs;
  let deferredAutoTimer = null;
  const userDataDir = app.getPath("userData");
  const sessionFile = path.join(userDataDir, "kaona-session.json");
  const metaFile = path.join(userDataDir, "kaona-sync-meta.json");

  let session = null; // { token, user, expiresAt, signedInAt }
  // consentAt: when the user agreed, in Kaona Wheel, to sync this device.
  // Stored locally only; a session adopted from another Kaona app has none.
  let syncMeta = {
    timestamps: {},
    lastSyncedAt: null,
    lastError: null,
    lastConfigHash: "",
    consentAt: null,
    withheldKeys: [],
  };
  let syncing = false;
  let pushTimer = null;
  let periodicTimer = null;
  const browserSignIn = createBrowserSignIn({
    // Never with the stored session: a code is asked for and polled anonymously,
    // even if a session file is read back from the disk meanwhile.
    request: (method, route, body) => apiRequest(method, route, body, ANONYMOUS),
    openExternal: async (url) => {
      if (typeof openExternal !== "function") throw new Error("no browser");
      await openExternal(url);
    },
    deviceName: () => deviceLabel(),
    onSession: async (res) => {
      adoptSession(res);
      await syncNow("signin");
    },
    revoke: (token) => revokeToken(token),
    onChange: () => emitState(),
    now,
    ...(signInTimers || {}),
  });

  async function loadLocalFiles() {
    let comeBack = false;
    try {
      const read = await localSecrets.readSealedJsonFile(sessionFile, safeStorage);
      const parsed = read && read.value;
      // A sign-in completed while the file was being decrypted wins.
      if (!session && parsed && typeof parsed.token === "string" && parsed.token.length > 10) {
        const expires = expiryMs(parsed.expiresAt);
        if (expires === null || expires > Date.now()) {
          session = parsed;
          // Signed in already: a browser attempt started meanwhile would poll unseen.
          browserSignIn.cancel();
          comeBack = parsed.format !== SESSION_FORMAT && typeof parsed.expiresAt === "number";
          // Legacy clear-text file, or key rotated: rewrite it encrypted.
          if (read.needsRewrite && (await localSecrets.canEncrypt(safeStorage))) saveSessionFile();
        }
      }
    } catch {}
    try {
      if (fs.existsSync(metaFile)) {
        const parsed = JSON.parse(fs.readFileSync(metaFile, "utf8"));
        if (parsed && typeof parsed === "object") {
          syncMeta = {
            timestamps: parsed.timestamps && typeof parsed.timestamps === "object" ? parsed.timestamps : {},
            lastSyncedAt: typeof parsed.lastSyncedAt === "number" ? parsed.lastSyncedAt : null,
            lastError: null,
            lastConfigHash: typeof parsed.lastConfigHash === "string" ? parsed.lastConfigHash : "",
            consentAt: typeof parsed.consentAt === "string" ? parsed.consentAt : null,
            withheldKeys: [],
          };
        }
      }
    } catch {}
    // Wheel showed "signed out" for this session after a restart: it comes back,
    // but nothing is sent or merged until the user agrees again.
    if (comeBack && session) {
      session.format = SESSION_FORMAT;
      syncMeta.consentAt = null;
      saveSessionFile();
      saveMetaFile();
    }
  }

  function saveSessionFile() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      // Queued: a sign-out is never undone by an earlier write finishing late.
      if (!session) {
        localSecrets.deleteSealedJsonFile(sessionFile);
      } else {
        localSecrets.writeSealedJsonFile(sessionFile, session, safeStorage);
      }
    } catch {}
  }

  function saveMetaFile() {
    try {
      fs.mkdirSync(userDataDir, { recursive: true });
      fs.writeFileSync(
        metaFile,
        JSON.stringify(
          {
            timestamps: syncMeta.timestamps,
            lastSyncedAt: syncMeta.lastSyncedAt,
            lastConfigHash: syncMeta.lastConfigHash,
            consentAt: syncMeta.consentAt,
          },
          null,
          2
        ),
        "utf8"
      );
    } catch {}
  }

  // Kaona ID role (personal features shown to the administrator only). Fails
  // closed: false until /v1/auth/me says otherwise for the current session,
  // and never saved on disk.
  let accountIsAdmin = false;
  // Session whose role GET /v1/auth/me answered (once per session and launch);
  // a failed request leaves it unset, so the next sync or user action asks again.
  let roleCheckedToken = null;
  let roleRequest = null;

  /**
   * Asks the role once per session. Like the automatic sync, never by itself
   * during the quiet first minutes after launch; a user action (sign-in, sync
   * button, opening the Studio settings) asks at once.
   */
  function refreshAccountRoleOnce() {
    if (!session || !session.token || roleCheckedToken === session.token) return roleRequest || Promise.resolve();
    if (!roleRequest) {
      roleRequest = refreshAccountRole().finally(() => {
        roleRequest = null;
      });
    }
    return roleRequest;
  }

  async function refreshAccountRole() {
    const token = session && session.token;
    if (!token) {
      if (accountIsAdmin) {
        accountIsAdmin = false;
        emitState();
      }
      return;
    }
    try {
      const me = await apiRequest("GET", "/v1/auth/me");
      if (!session || session.token !== token) return;
      roleCheckedToken = token;
      const next = readAccountIsAdmin(me);
      if (next !== accountIsAdmin) {
        accountIsAdmin = next;
        emitState();
      }
    } catch (err) {
      if (err && err.status === 401) {
        roleCheckedToken = token;
        if (accountIsAdmin) {
          accountIsAdmin = false;
          emitState();
        }
      }
    }
  }

  function getState() {
    const cfg = getConfig();
    const autoSync = cfg?.settings?.kaonaCloudAutoSync !== false;
    return {
      signedIn: Boolean(session && session.token && session.user),
      user: session?.user
        ? {
            id: String(session.user.id || ""),
            email: String(session.user.email || ""),
            handle: session.user.handle || null,
            isAdmin: accountIsAdmin === true,
          }
        : null,
      autoSync,
      syncing,
      needsConsent: Boolean(session && session.token && !syncMeta.consentAt),
      withheldCount: syncMeta.withheldKeys.length,
      cloudDisabled: !DEFAULT_API_BASE,
      lastSyncAt: syncMeta.lastSyncedAt ? new Date(syncMeta.lastSyncedAt).toISOString() : null,
      lastError: syncMeta.lastError || null,
      // Code, approval page and error reason only: never a token (poll or session).
      ...browserSignIn.getState(),
    };
  }

  function emitState() {
    if (typeof onStateChanged === "function") {
      onStateChanged(getState());
    }
  }

  /** tokenOverride: a token, ANONYMOUS for no Authorization at all, or nothing for the current session. */
  async function apiRequest(method, route, body, tokenOverride) {
    const headers = { Accept: "application/json" };
    const tok = tokenOverride === ANONYMOUS ? null : tokenOverride || (session && session.token);
    if (tok) headers.Authorization = `Bearer ${tok}`;
    if (body !== undefined) headers["Content-Type"] = "application/json";

    if (!DEFAULT_API_BASE) {
      throw new Error("Kaona Cloud désactivé : KAONA_API_URL invalide (HTTPS requis).");
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 10000);
    try {
      const res = await fetch(`${DEFAULT_API_BASE}${route}`, {
        method,
        headers,
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
      const text = await readResponseTextCapped(res);
      let data = null;
      try {
        data = text ? JSON.parse(text) : null;
      } catch {
        data = null;
      }
      if (!res.ok) {
        const msg = (data && (data.error || data.message)) || `HTTP ${res.status}`;
        const err = new Error(msg);
        err.status = res.status;
        throw err;
      }
      return data;
    } finally {
      clearTimeout(timer);
    }
  }

  function deviceLabel() {
    const host = os.hostname() || "PC";
    const plat = process.platform === "win32" ? "Windows" : process.platform === "darwin" ? "macOS" : "Linux";
    return `Kaona Wheel (${plat} · ${host})`.slice(0, 80);
  }

  async function requestMagicLink(email) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    if (!cleanEmail || !cleanEmail.includes("@")) {
      return { ok: false, error: "Adresse e-mail invalide." };
    }
    try {
      await apiRequest("POST", "/v1/auth/magic-link", { email: cleanEmail }, null);
      syncMeta.lastError = null;
      emitState();
      return { ok: true };
    } catch (err) {
      return { ok: false, error: err.message || "Impossible d'envoyer le code." };
    }
  }

  async function verifyMagicCode(email, code) {
    const cleanEmail = String(email || "").trim().toLowerCase();
    const cleanCode = String(code || "").replace(/\s+/g, "").trim();
    if (!cleanEmail || cleanCode.length < 4) {
      return { ok: false, error: "Code invalide." };
    }
    try {
      const res = await apiRequest(
        "POST",
        "/v1/auth/magic-link/verify",
        { email: cleanEmail, code: cleanCode, device: deviceLabel() },
        null
      );
      if (!res || !res.token || !res.user) {
        return { ok: false, error: "Réponse d'authentification incomplète." };
      }
      browserSignIn.cancel();
      adoptSession(res);
      await syncNow("signin");
      return { ok: true, state: getState() };
    } catch (err) {
      return { ok: false, error: err.message || "Code incorrect ou expiré." };
    }
  }

  /** A new Kaona ID session, from the e-mail code or from the browser approval. */
  function adoptSession(res) {
    const previous = session && session.token;
    session = {
      token: res.token,
      user: res.user,
      expiresAt: res.expiresAt || null,
      signedInAt: new Date().toISOString(),
      format: SESSION_FORMAT,
    };
    syncMeta.lastError = null;
    syncMeta.consentAt = new Date().toISOString();
    saveSessionFile();
    saveMetaFile();
    emitState();
    if (previous && previous !== res.token) revokeToken(previous);
    accountIsAdmin = false;
    roleCheckedToken = null;
    refreshAccountRoleOnce();
  }

  /** Closes a session on the server. false: it could not be reached. */
  async function revokeToken(token) {
    try {
      await apiRequest("POST", "/v1/auth/logout", {}, token);
      return true;
    } catch (err) {
      return Boolean(err && err.status === 401); // already closed
    }
  }

  async function signOut() {
    const oldToken = session?.token;
    session = null;
    accountIsAdmin = false;
    roleCheckedToken = null;
    browserSignIn.cancel();
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = null;
    syncMeta.lastError = null;
    syncMeta.consentAt = null;
    saveSessionFile();
    saveMetaFile();
    emitState();
    const revoked = oldToken ? await revokeToken(oldToken) : true;
    return { ok: true, revoked, state: getState() };
  }

  function markLocalConfigChanged(config) {
    const entries = buildCloudEntriesFromConfig(config);
    const hash = crypto.createHash("sha1").update(JSON.stringify(entries)).digest("hex");
    if (hash === syncMeta.lastConfigHash) return;

    const now = Date.now();
    for (const k of Object.keys(entries)) {
      syncMeta.timestamps[k] = now;
    }
    syncMeta.lastConfigHash = hash;
    saveMetaFile();

    if (session && session.token && syncMeta.consentAt && config?.settings?.kaonaCloudAutoSync !== false) {
      schedulePush(2000);
    }
  }

  function schedulePush(delayMs = 2000) {
    if (pushTimer) clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      pushTimer = null;
      syncNow("auto").catch(() => {});
    }, delayMs);
  }

  async function putEntriesInBatches(toPut) {
    const keys = Object.keys(toPut);
    if (keys.length === 0) return;

    let currentBatch = {};
    let currentBytes = 16;

    for (const k of keys) {
      if (!isSafeSettingKey(k)) continue;
      const entry = toPut[k];
      const entryJson = JSON.stringify(entry.v);
      if (Buffer.byteLength(entryJson, "utf8") > MAX_ENTRY_BYTES) continue;

      const pairBytes = Buffer.byteLength(JSON.stringify({ [k]: entry }), "utf8");
      if (currentBytes + pairBytes > MAX_BATCH_BYTES && Object.keys(currentBatch).length > 0) {
        await apiRequest("PUT", "/v1/me/settings", { values: currentBatch });
        currentBatch = {};
        currentBytes = 16;
      }
      currentBatch[k] = entry;
      currentBytes += pairBytes;
    }

    if (Object.keys(currentBatch).length > 0) {
      await apiRequest("PUT", "/v1/me/settings", { values: currentBatch });
    }
  }

  async function syncNow(reason = "manual") {
    if (!session || !session.token) {
      return { ok: false, error: "Non connecté à Kaona ID.", state: getState() };
    }
    const cfg = getConfig();
    // Only syncs the user asked for (button, sign-in) run when
    // automatic sync is switched off; "auto", "startup" and "periodic" do not.
    const userInitiated = reason === "manual" || reason === "signin";
    if (!userInitiated && now() < autoNetworkAllowedAt) {
      // Too early for an automatic request: try again once the quiet period is over.
      if (!deferredAutoTimer) {
        deferredAutoTimer = setTimeout(() => {
          deferredAutoTimer = null;
          syncNow(reason).catch(() => {});
        }, Math.max(0, autoNetworkAllowedAt - now()) + 50);
        if (deferredAutoTimer.unref) deferredAutoTimer.unref();
      }
      return { ok: true, skipped: true, deferred: true, state: getState() };
    }
    // A sync allowed to reach the network may ask the role too (once per session).
    refreshAccountRoleOnce();
    if (reason === "manual" && !syncMeta.consentAt) {
      // Pressing "Sync now" is the user agreeing to sync this device.
      syncMeta.consentAt = new Date().toISOString();
      saveMetaFile();
    }
    if (!syncMeta.consentAt) {
      return { ok: true, skipped: true, needsConsent: true, state: getState() };
    }
    if (!userInitiated && cfg?.settings?.kaonaCloudAutoSync === false) {
      return { ok: true, skipped: true, state: getState() };
    }
    if (syncing) {
      return { ok: true, busy: true, state: getState() };
    }

    syncing = true;
    syncMeta.lastError = null;
    emitState();
    const sessionAtStart = session;

    try {
      const remoteRes = await apiRequest("GET", "/v1/me/settings");
      const remoteValues = dropFutureEntries((remoteRes && remoteRes.values) || {}, Date.now());

      const currentCfg = JSON.parse(JSON.stringify(getConfig()));
      const localEntries = buildCloudEntriesFromConfig(currentCfg);
      const withheld = findWithheldKeys(localEntries);
      syncMeta.withheldKeys = Array.from(withheld);
      for (const k of withheld) {
        delete localEntries[k];
        delete remoteValues[k];
      }
      let mergedAnyFromRemote = false;

      // 1. Check remote wheel.prefs (shared visual & behavior preferences — NEVER overwrites OS-specific shortcuts)
      const remPrefs = remoteValues["wheel.prefs"];
      const locPrefsAt = syncMeta.timestamps["wheel.prefs"] || 0;
      if (remPrefs && typeof remPrefs.at === "number" && remPrefs.at > locPrefsAt && remPrefs.v && typeof remPrefs.v === "object") {
        const p = remPrefs.v;
        // Remote values are untrusted: typed and bounded by the same validator as imports.
        const clean = configGuard.sanitizeImportedSettings(p);
        currentCfg.settings = {
          ...currentCfg.settings,
          ...(clean.theme ? { theme: clean.theme } : {}),
          ...(clean.wheelSkin ? { wheelSkin: clean.wheelSkin } : {}),
          ...(clean.wheelRingMode ? { wheelRingMode: clean.wheelRingMode } : {}),
          ...(clean.language ? { language: clean.language } : {}),
          ...(typeof clean.wheelScale === "number" ? { wheelScale: clean.wheelScale } : {}),
          ...(typeof p.livingCover === "boolean" ? { livingCover: p.livingCover } : {}),
          ...(typeof p.soundHaptics === "boolean" ? { soundHaptics: p.soundHaptics } : {}),
          ...(typeof clean.soundVolume === "number" ? { soundVolume: clean.soundVolume } : {}),
          ...(typeof p.pauseInFullscreen === "boolean" ? { pauseInFullscreen: p.pauseInFullscreen } : {}),
          ...(Array.isArray(clean.excludedExes) ? { excludedExes: clean.excludedExes } : {}),
          ...(typeof p.openAtCenterOfScreen === "boolean" ? { openAtCenterOfScreen: p.openAtCenterOfScreen } : {}),
          ...(typeof p.osdEnabled === "boolean" ? { osdEnabled: p.osdEnabled } : {}),
          ...(typeof p.appProfilesEnabled === "boolean" ? { appProfilesEnabled: p.appProfilesEnabled } : {}),
          ...(typeof p.keepRing2Global === "boolean" ? { keepRing2Global: p.keepRing2Global } : {}),
          ...(clean.defaultColorFormat ? { defaultColorFormat: clean.defaultColorFormat } : {}),
          ...(typeof p.albumCoverHubBg === "boolean" ? { albumCoverHubBg: p.albumCoverHubBg } : {}),
          ...(typeof p.dropToWheelEnabled === "boolean" ? { dropToWheelEnabled: p.dropToWheelEnabled } : {}),
          ...(typeof p.magicSelectionRingAuto === "boolean" ? { magicSelectionRingAuto: p.magicSelectionRingAuto } : {}),
          ...(typeof p.onboardingCompleted === "boolean" ? { onboardingCompleted: p.onboardingCompleted } : {}),
          // The cloud may switch the clipboard privacy guard on, never off.
          ...(p.clipboardPrivacyGuard === true ? { clipboardPrivacyGuard: true } : {}),
        };
        if (Array.isArray(p.deletedProfileIds)) {
          const remoteDeleted = p.deletedProfileIds.filter((id) => typeof id === "string" && id !== "global").slice(0, 128);
          const unionDel = Array.from(new Set([...(currentCfg.deletedProfileIds || []), ...remoteDeleted]));
          currentCfg.deletedProfileIds = unionDel;
          currentCfg.profiles = (currentCfg.profiles || []).filter(
            (pr) => pr && (pr.isDefault || pr.id === "global" || !unionDel.includes(pr.id))
          );
        }
        syncMeta.timestamps["wheel.prefs"] = remPrefs.at;
        mergedAnyFromRemote = true;
      }

      // 1b. Check per-OS hardware/shortcut bindings (wheel.input.darwin / wheel.input.win32 / wheel.input.linux)
      // Mac and Windows stay completely independent even when signed in with the same Kaona ID!
      const inputKey = platformInputCloudKey();
      const remInput = remoteValues[inputKey];
      const locInputAt = syncMeta.timestamps[inputKey] || 0;
      if (remInput && typeof remInput.at === "number" && remInput.at > locInputAt && remInput.v && typeof remInput.v === "object") {
        const inp = remInput.v;
        const cleanInp = configGuard.sanitizeImportedSettings(inp);
        currentCfg.settings = {
          ...currentCfg.settings,
          ...(cleanInp.trigger ? { trigger: cleanInp.trigger } : {}),
          ...(cleanInp.secondaryTrigger ? { secondaryTrigger: cleanInp.secondaryTrigger } : {}),
          ...(cleanInp.tapBehavior ? { tapBehavior: cleanInp.tapBehavior } : {}),
          ...(cleanInp.tapAction ? { tapAction: cleanInp.tapAction } : {}),
          ...(typeof cleanInp.tapActionLabel === "string" ? { tapActionLabel: cleanInp.tapActionLabel } : {}),
          ...(cleanInp.thumbWheelMode ? { thumbWheelMode: cleanInp.thumbWheelMode } : {}),
          ...(typeof cleanInp.thumbChordsEnabled === "boolean" ? { thumbChordsEnabled: cleanInp.thumbChordsEnabled } : {}),
          ...(cleanInp.thumbChordLeftAction ? { thumbChordLeftAction: cleanInp.thumbChordLeftAction } : {}),
          ...(cleanInp.thumbChordMiddleAction ? { thumbChordMiddleAction: cleanInp.thumbChordMiddleAction } : {}),
          ...(typeof cleanInp.activeMouseDpiPresetId === "string" && cleanInp.activeMouseDpiPresetId
            ? { activeMouseDpiPresetId: cleanInp.activeMouseDpiPresetId }
            : {}),
          ...(Array.isArray(cleanInp.mouseDpiPresets) && cleanInp.mouseDpiPresets.length > 0
            ? { mouseDpiPresets: cleanInp.mouseDpiPresets }
            : {}),
        };
        syncMeta.timestamps[inputKey] = remInput.at;
        mergedAnyFromRemote = true;
      }

      // 2. Check remote wheel.p.index & wheel.p.<hash> profiles
      const remIndex = remoteValues["wheel.p.index"];
      const locIndexAt = syncMeta.timestamps["wheel.p.index"] || 0;
      if (remIndex && typeof remIndex.at === "number" && remIndex.at > locIndexAt && remIndex.v && typeof remIndex.v === "object") {
        if (Array.isArray(remIndex.v.deletedIds)) {
          currentCfg.deletedProfileIds = Array.from(
            new Set([
              ...(currentCfg.deletedProfileIds || []),
              ...remIndex.v.deletedIds.filter((id) => typeof id === "string").slice(0, 128),
            ])
          );
          currentCfg.profiles = (currentCfg.profiles || []).filter(
            (pr) => pr && (pr.isDefault || pr.id === "global" || !currentCfg.deletedProfileIds.includes(pr.id))
          );
        }
        syncMeta.timestamps["wheel.p.index"] = remIndex.at;
        mergedAnyFromRemote = true;
      }

      const deletedSet = new Set(currentCfg.deletedProfileIds || []);
      for (const [rKey, rEntry] of Object.entries(remoteValues)) {
        if (!rKey.startsWith("wheel.p.") || rKey === "wheel.p.index") continue;
        if (!rEntry || typeof rEntry.at !== "number" || !rEntry.v || typeof rEntry.v !== "object") continue;
        // Closed list of action types and fields; a malformed profile is ignored.
        const rProf = configGuard.sanitizeProfile(rEntry.v);
        if (!rProf) continue;
        if (rProf.id !== "global" && deletedSet.has(rProf.id)) continue;

        const locProfAt = syncMeta.timestamps[rKey] || 0;
        if (rEntry.at > locProfAt) {
          const idx = (currentCfg.profiles || []).findIndex((p) => p.id === rProf.id);
          if (idx >= 0) {
            currentCfg.profiles[idx] = mergeCloudProfilePreservingLocalIcons(rProf, currentCfg.profiles[idx]);
          } else if (currentCfg.profiles.length < configGuard.MAX_PROFILES) {
            currentCfg.profiles.push(rProf);
          } else {
            continue; // profile limit reached: the rest of the remote ones are ignored
          }
          syncMeta.timestamps[rKey] = rEntry.at;
          mergedAnyFromRemote = true;
        }
      }

      // 3. Check remote snippets & macros
      const remSnippets = remoteValues["wheel.snippets"];
      if (
        remSnippets &&
        typeof remSnippets.at === "number" &&
        remSnippets.at > (syncMeta.timestamps["wheel.snippets"] || 0) &&
        Array.isArray(remSnippets.v)
      ) {
        currentCfg.snippets = configGuard.sanitizeSnippets(remSnippets.v);
        syncMeta.timestamps["wheel.snippets"] = remSnippets.at;
        mergedAnyFromRemote = true;
      }

      const remMacros = remoteValues["wheel.macros"];
      if (
        remMacros &&
        typeof remMacros.at === "number" &&
        remMacros.at > (syncMeta.timestamps["wheel.macros"] || 0) &&
        Array.isArray(remMacros.v)
      ) {
        currentCfg.macros = configGuard.sanitizeMacros(remMacros.v);
        syncMeta.timestamps["wheel.macros"] = remMacros.at;
        mergedAnyFromRemote = true;
      }

      if (mergedAnyFromRemote && typeof applyMergedConfig === "function") {
        applyMergedConfig(currentCfg);
      }

      // 4. Push any local entries missing on remote or newer locally
      const finalEntries = mergedAnyFromRemote ? buildCloudEntriesFromConfig(currentCfg) : localEntries;
      for (const k of withheld) delete finalEntries[k];
      const now = Date.now();
      const toPut = {};
      for (const [k, val] of Object.entries(finalEntries)) {
        if (!isSafeSettingKey(k)) continue;
        const remAt = remoteValues[k] && typeof remoteValues[k].at === "number" ? remoteValues[k].at : 0;
        const locAt = syncMeta.timestamps[k] || 0;
        if (remAt === 0 || locAt > remAt) {
          const effectiveAt = Math.max(now, locAt, remAt + 1);
          toPut[k] = { v: val, at: effectiveAt };
          syncMeta.timestamps[k] = effectiveAt;
        }
      }

      if (Object.keys(toPut).length > 0) {
        await putEntriesInBatches(toPut);
      }

      syncMeta.lastConfigHash = crypto
        .createHash("sha1")
        .update(JSON.stringify(finalEntries))
        .digest("hex");
      syncMeta.lastSyncedAt = Date.now();
      syncMeta.lastError = null;
      saveMetaFile();

      syncing = false;
      emitState();
      return { ok: true, state: getState() };
    } catch (err) {
      syncing = false;
      // Signed out (or signed in again) meanwhile: this failure is about the old session.
      if (session !== sessionAtStart) {
        emitState();
        return { ok: false, state: getState() };
      }
      if (err && err.status === 401) {
        session = null;
        saveSessionFile();
        syncMeta.lastError = "Session Kaona ID expirée. Veuillez vous reconnecter.";
      } else {
        syncMeta.lastError = err?.message || "Erreur de synchronisation Cloud.";
      }
      emitState();
      return { ok: false, error: syncMeta.lastError, state: getState() };
    }
  }

  async function init() {
    await loadLocalFiles();
    emitState();
    // Role of an already open session: after the quiet period, like the automatic sync.
    if (session && session.token) {
      if (now() >= autoNetworkAllowedAt) {
        refreshAccountRoleOnce();
      } else {
        const roleTimer = setTimeout(refreshAccountRoleOnce, Math.max(0, autoNetworkAllowedAt - now()) + 50);
        if (roleTimer && roleTimer.unref) roleTimer.unref();
      }
    }

    if (session && session.token && syncMeta.consentAt) {
      syncNow("startup").catch(() => {});
    }

    if (periodicTimer) clearInterval(periodicTimer);
    periodicTimer = setInterval(() => {
      if (
        session &&
        session.token &&
        syncMeta.consentAt &&
        getConfig()?.settings?.kaonaCloudAutoSync !== false
      ) {
        syncNow("periodic").catch(() => {});
      }
    }, 5 * 60 * 1000);
  }

  /** The user agreed, in Kaona Wheel, to sync this device. */
  async function grantConsent() {
    if (!session || !session.token) return { ok: false, state: getState() };
    syncMeta.consentAt = new Date().toISOString();
    saveMetaFile();
    emitState();
    return syncNow("manual");
  }

  return {
    init,
    getState,
    grantConsent,
    /** User action (Studio settings opened): asks the role now if this session has none yet. */
    refreshRole: async () => {
      await refreshAccountRoleOnce();
      return getState();
    },
    requestMagicLink,
    verifyMagicCode,
    startBrowserSignIn: (locale) =>
      session ? Promise.resolve({ ok: true }) : browserSignIn.start(locale),
    cancelBrowserSignIn: () => browserSignIn.cancel(),
    reopenBrowserSignIn: () => browserSignIn.reopen(),
    signOut,
    markLocalConfigChanged,
    schedulePush,
    syncNow,
    profileCloudKey,
    isSafeSettingKey,
    buildCloudEntriesFromConfig,
  };
}

/**
 * Kaona ID role from a GET /v1/auth/me answer: true only for a strict boolean
 * `isAdmin === true` (top level or on `user`). Anything else, a missing field
 * or an older API included, means a standard account.
 */
function readAccountIsAdmin(me) {
  if (!me || typeof me !== "object") return false;
  if (me.isAdmin === true) return true;
  return Boolean(me.user && typeof me.user === "object" && me.user.isAdmin === true);
}

module.exports = {
  readAccountIsAdmin,
  MAX_RESPONSE_BYTES,
  readResponseTextCapped,
  createKaonaCloudSync,
  AUTO_NETWORK_DELAY_MS,
  resolveApiBase,
  findWithheldKeys,
  dropFutureEntries,
  MAX_REMOTE_CLOCK_SKEW_MS,
  profileCloudKey,
  platformInputCloudKey,
  isSafeSettingKey,
  buildCloudEntriesFromConfig,
};
