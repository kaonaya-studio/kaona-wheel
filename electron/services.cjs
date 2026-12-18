"use strict";
// The addresses of the online services this app can talk to. Nothing here has a default
// address: a value that is missing (or not a valid HTTPS address) turns the feature that
// needs it off, and every allow-list built from these values then refuses everything.
//
// Sources, the first one set wins for each value:
//   1. the environment of the process (KAONA_API_URL, KAONA_OS_URL, KAONA_ID_APPROVE_PAGE);
//   2. electron/services.local.json, a file ignored by git that ships inside the app package.
// See .env.example for the meaning of each value.

const fs = require("node:fs");
const path = require("node:path");

const LOCAL_FILE = path.join(__dirname, "services.local.json");
const ENV_NAMES = {
  apiBase: "KAONA_API_URL",
  osOrigin: "KAONA_OS_URL",
  idApprovePage: "KAONA_ID_APPROVE_PAGE",
};
const UPDATE_FILES_PATH = "/v1/updates/wheel/files/";
const HOST_PAGE_RE = /^(?=.{1,253}(?:\/|$))[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?(?::\d{1,5})?(?:\/[A-Za-z0-9._~/-]*)?$/i;

/** "https://host" (default port, no credentials, no path) as an origin string, else "". */
function httpsOrigin(value) {
  try {
    const u = new URL(String(value || "").trim());
    const bare = u.pathname === "/" || u.pathname === "";
    if (u.protocol !== "https:" || u.username || u.password || u.port || u.search || u.hash || !bare) return "";
    return u.origin;
  } catch {
    return "";
  }
}

function readLocalFile(file) {
  try {
    const data = JSON.parse(fs.readFileSync(file, "utf8"));
    return data && typeof data === "object" && !Array.isArray(data) ? data : {};
  } catch {
    return {};
  }
}

/** @param {{ env?: object, file?: string }} [opts] */
function resolveServices({ env = process.env, file = LOCAL_FILE } = {}) {
  const local = readLocalFile(file);
  const pick = (key) => {
    const fromEnv = env && env[ENV_NAMES[key]];
    return fromEnv !== undefined && fromEnv !== null && String(fromEnv).trim() !== "" ? fromEnv : local[key];
  };
  const apiBase = httpsOrigin(pick("apiBase"));
  const osOrigin = httpsOrigin(pick("osOrigin"));
  const rawPage = String(pick("idApprovePage") || "").trim().replace(/^https:\/\//i, "");
  const idApprovePage = HOST_PAGE_RE.test(rawPage) ? rawPage : "";
  const apiHost = apiBase ? new URL(apiBase).hostname : "";
  const osHost = osOrigin ? new URL(osOrigin).hostname : "";
  return Object.freeze({
    apiBase,
    osOrigin,
    idApprovePage,
    releasesEndpoint: osOrigin ? `${osOrigin}/api/kaona-os/releases` : "",
    appsEndpoint: osOrigin ? `${osOrigin}/api/kaona-os/apps` : "",
    bugReportEndpoint: osOrigin ? `${osOrigin}/api/kaona-os/bug-report` : "",
    updaterCheckEndpoint: apiBase ? `${apiBase}/v1/updates/wheel/check` : "",
    updateFilesBase: apiBase ? `${apiBase}${UPDATE_FILES_PATH}` : "",
    // Installers and signatures come from this one host; the release manifest from either of these two.
    updateDownloadHost: apiHost,
    manifestHosts: Object.freeze([apiHost, osHost].filter(Boolean)),
  });
}

let cached = null;

/** The services of this process, read once. */
function getServices() {
  if (!cached) cached = resolveServices();
  return cached;
}

/** Replaces the cached services (tests); `null` reads them again. */
function setServices(value) {
  cached = value;
}

/** `${osOrigin}${pathname}`, or "" when the site address is not configured. */
function osUrl(services, pathname = "") {
  return services.osOrigin ? `${services.osOrigin}${pathname}` : "";
}

module.exports = {
  ENV_NAMES,
  UPDATE_FILES_PATH,
  httpsOrigin,
  resolveServices,
  getServices,
  setServices,
  osUrl,
};
