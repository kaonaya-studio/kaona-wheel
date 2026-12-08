// Where scripts/publish-release.mjs sends the updates, and with which token. Pure functions,
// without network access, tested by scripts/check.mts. Same module as Kaona Files and Kaona Capture,
// except the token names, which are Wheel's.
//
// HANDOFFS/31 (kaona-studio): kaona-api accepts PUT /v1/updates/* on its admin port, which is
// open on the tailnet only (https://<NAS>.<tailnet>.ts.net:3081). Once every script goes
// through it, Lucas can set UPDATES_PUBLIC_PUT=0 so the Cloudflare tunnel refuses publication.
//   - KAONA_API_ADMIN_URL set: every PUT (installer, .sig, manifest) goes there. The PC must be on
//     the tailnet. If the port does not answer, the script stops: no fallback to the public address.
//   - KAONA_API_ADMIN_URL unset or empty: public address (KAONA_API_URL, otherwise
//     kaona-api.lucasmoreau.fr), refused once UPDATES_PUBLIC_PUT=0 is set on the NAS.
//   - Token: KAONA_UPDATES_TOKEN_WHEEL (Kaona Wheel's own token, "wheel:…" in UPDATES_TOKENS on the
//     NAS), otherwise KAONA_UPDATES_TOKEN. Otherwise the shared one, with a warning: UPDATES_TOKEN,
//     then ~/.tauri/kaona-updates-token.txt.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const PUBLIC_API = "https://kaona-api.lucasmoreau.fr";
export const ADMIN_API_EXAMPLE = "https://<NAS>.<tailnet>.ts.net:3081";
export const TOKEN_FILE = path.join(os.homedir(), ".tauri", "kaona-updates-token.txt");
// Cloudflare refuses bodies over 100 MB; the admin port takes up to 400 MB (kaona-api MAX_FILE).
export const PUBLIC_DIRECT_LIMIT = 95 * 1024 * 1024;
export const ADMIN_DIRECT_LIMIT = 390 * 1024 * 1024;

const isLoopback = (host) => host === "localhost" || host === "[::1]" || /^127(?:\.\d{1,3}){3}$/.test(host);

/**
 * Validates the admin address: https (http on loopback only), without credentials, path,
 * query or fragment. Returns the origin (without a trailing /). Throws if the address is
 * unusable: the token is sent there, so a wrong address must never be used.
 */
export function parseAdminUrl(raw) {
  let url;
  try {
    url = new URL(String(raw).trim());
  } catch {
    throw new Error(`KAONA_API_ADMIN_URL invalide : « ${raw} » (attendu : ${ADMIN_API_EXAMPLE})`);
  }
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url.hostname))) {
    throw new Error(`KAONA_API_ADMIN_URL doit être en https (http seulement vers 127.0.0.1) : ${url.protocol}//${url.host}`);
  }
  if (url.username || url.password) {
    throw new Error("KAONA_API_ADMIN_URL ne doit pas contenir d'identifiants");
  }
  if ((url.pathname && url.pathname !== "/") || url.search || url.hash) {
    throw new Error(`KAONA_API_ADMIN_URL : l'origine seule, sans chemin (${ADMIN_API_EXAMPLE})`);
  }
  return url.origin;
}

/**
 * Picks the publication address.
 * @returns {{ base: string, via: "admin" | "public", readBase: string }}
 *   base: where the PUTs go; readBase: the public address, for reads.
 */
export function resolvePublishTarget(env, { legacyVar = "KAONA_API_URL" } = {}) {
  const readBase = (env[legacyVar] || PUBLIC_API).trim().replace(/\/+$/, "");
  const admin = (env.KAONA_API_ADMIN_URL || "").trim();
  if (!admin) return { base: readBase, via: "public", readBase };
  return { base: parseAdminUrl(admin), via: "admin", readBase };
}

/**
 * The publication token and where it comes from (never its value in the logs).
 * @returns {{ token: string, source: string, warning?: string }} source: the variable, the file,
 *   or "" if none. warning: set when the token is the shared one (UPDATES_TOKEN or the file).
 */
export function resolveUpdatesToken(env, { tokenFile = TOKEN_FILE, readFile = defaultReadFile } = {}) {
  for (const name of ["KAONA_UPDATES_TOKEN_WHEEL", "KAONA_UPDATES_TOKEN"]) {
    const v = (env[name] || "").trim();
    if (v) return { token: v, source: name };
  }
  const shared = (token, source) => ({
    token,
    source,
    warning: `jeton commun (${source}) : poser KAONA_UPDATES_TOKEN_WHEEL, le jeton commun doit être vidé sur le NAS (HANDOFFS/31).`,
  });
  const fromEnv = (env.UPDATES_TOKEN || "").trim();
  if (fromEnv) return shared(fromEnv, "UPDATES_TOKEN");
  const fromFile = (readFile(tokenFile) || "").trim();
  if (fromFile) return shared(fromFile, tokenFile);
  return { token: "", source: "" };
}

function defaultReadFile(file) {
  return fs.existsSync(file) ? fs.readFileSync(file, "utf8") : "";
}

export function isDryRun(argv, env) {
  return argv.includes("--dry-run") || env.KAONA_DRY_RUN === "1";
}

/**
 * How a file goes up: "direct" (PUT to target.base) or "nas" (scp, then curl on the NAS itself,
 * 127.0.0.1:3080). KAONA_UPLOAD_VIA=direct|nas forces one way.
 */
export function uploadRoute(size, target, env = {}) {
  const forced = String(env.KAONA_UPLOAD_VIA || "").trim();
  if (forced === "direct" || forced === "nas") return forced;
  return size > (target.via === "admin" ? ADMIN_DIRECT_LIMIT : PUBLIC_DIRECT_LIMIT) ? "nas" : "direct";
}

/** What the dry run prints: address and token source, never the token itself. */
export function describeTarget(app, target, tokenInfo) {
  const lines = [
    `[dry-run] appli : ${app}`,
    `[dry-run] publication (PUT) : ${target.base}/v1/updates/${app}/… (${target.via === "admin" ? "port admin, tailnet" : "adresse publique"})`,
    `[dry-run] jeton : ${tokenInfo.token ? `présent (${tokenInfo.source})` : "absent"}`,
  ];
  if (tokenInfo.warning) lines.push(`[dry-run] ⚠ ${tokenInfo.warning}`);
  if (target.via === "public") {
    lines.push("[dry-run] KAONA_API_ADMIN_URL non défini : adresse publique, refusée une fois UPDATES_PUBLIC_PUT=0 posé sur le NAS.");
  }
  return lines;
}
