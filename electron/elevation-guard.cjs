// Administrator mode (Windows): what an elevated Kaona Wheel starts runs as
// Administrator too, and the programs it would start (Kaona apps, Capture,
// Player, the native daemon...) sit in folders the standard account can
// write to. Two guards:
//  - createLaunchGuard: one check, placed at the top of every function that
//    starts a program or opens a file with its default program; it refuses
//    while the process is elevated and tells the user (at most every few
//    seconds);
//  - verifyDaemonIntegrity: the native daemon cannot be refused (the mode
//    exists for it), so its SHA-256 must match the value written into
//    app.asar at build time (electron/native-integrity.json). Enforced for
//    an elevated, packaged app only; fails closed when the value is missing.
//
// No dependency on Electron: scripts/check.mts loads this module directly.

const nodeCrypto = require("node:crypto");
const nodeFs = require("node:fs");
const path = require("node:path");

const NATIVE_INTEGRITY_FILE = "native-integrity.json";
const SHA256_RE = /^[a-f0-9]{64}$/;

/**
 * @param {object} deps
 * @param {() => Promise<boolean>} deps.isElevated
 * @param {(label: string) => void} deps.notify  shows the refusal to the user
 * @param {(fr: string, en: string) => string} deps.msgLocale
 * @param {() => number} [deps.now]
 * @param {number} [deps.noticeEveryMs]
 */
function createLaunchGuard({ isElevated, notify, msgLocale, now = Date.now, noticeEveryMs = 4000 }) {
  let lastNoticeAt = -Infinity;

  /** Resolves true (launch refused) while the process is elevated. Fails closed. */
  async function refuseLaunchWhenElevated() {
    let elevated;
    try {
      elevated = !!(await isElevated());
    } catch {
      elevated = true;
    }
    if (!elevated) return false;
    const t = now();
    if (t - lastNoticeAt >= noticeEveryMs) {
      lastNoticeAt = t;
      try {
        notify(
          msgLocale(
            "Mode Administrateur : les commandes et programmes ne sont pas lancés. Relancez Kaona Wheel normalement pour les utiliser.",
            "Administrator mode: commands and programs are not launched. Restart Kaona Wheel normally to use them."
          )
        );
      } catch {}
    }
    return true;
  }

  return { refuseLaunchWhenElevated };
}

/** Expected hashes written at build time: { "wheel-hook.exe": "<sha256>" }, or null. */
function readNativeIntegrity(manifestPath, fs = nodeFs) {
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function sha256File(filePath, fs = nodeFs) {
  return nodeCrypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

/**
 * May the native daemon at `exePath` be started?
 * { ok: true } when not elevated or not packaged (development); otherwise the
 * file's SHA-256 must equal the value recorded for its name in the manifest.
 */
function verifyDaemonIntegrity({ exePath, manifestPath, elevated, packaged, fs = nodeFs }) {
  if (!elevated || !packaged) return { ok: true, checked: false };
  const manifest = readNativeIntegrity(manifestPath, fs);
  const expected = manifest ? String(manifest[path.basename(String(exePath || ""))] || "").toLowerCase() : "";
  if (!SHA256_RE.test(expected)) return { ok: false, reason: "missing_expected_hash" };
  let actual;
  try {
    actual = sha256File(exePath, fs);
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const a = Buffer.from(actual, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length || !nodeCrypto.timingSafeEqual(a, b)) return { ok: false, reason: "hash_mismatch" };
  return { ok: true, checked: true };
}

/**
 * Remembers a refused daemon start: the watchdog asks again every few seconds.
 *  - The user is told once per run.
 *  - A wrong or unrecorded hash is final until Wheel restarts: the file will
 *    not fix itself, and each new try would be one more chance to swap it
 *    between the check and the start.
 *  - An unreadable file (antivirus scan, lock) may be tried again, silently.
 */
function createDaemonRefusalLatch() {
  let told = false;
  let final = false;
  return {
    isFinal: () => final,
    /** Records a refusal; true when the user has not been told yet. */
    refuse(reason) {
      if (reason !== "unreadable") final = true;
      const first = !told;
      told = true;
      return first;
    },
  };
}

/**
 * Runs `fn` once every page in `pages` (webContents) has finished loading: a
 * message sent only once must not leave before a window can show it.
 */
function whenPagesLoaded(pages, fn) {
  const loading = pages.filter((p) => p && p.isLoading());
  let left = loading.length;
  if (!left) return void fn();
  for (const page of loading) {
    page.once("did-finish-load", () => {
      if (--left === 0) fn();
    });
  }
}

module.exports = {
  NATIVE_INTEGRITY_FILE,
  createDaemonRefusalLatch,
  whenPagesLoaded,
  createLaunchGuard,
  readNativeIntegrity,
  sha256File,
  verifyDaemonIntegrity,
};
