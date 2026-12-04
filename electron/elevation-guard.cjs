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
//    It is checked on a copy placed in a folder only Administrators can write
//    to (prepareElevatedDaemonCopy), and that copy is what starts.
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

/** Refusals that may come from a passing state (antivirus scan, lock): tried again, a few times. */
const RETRYABLE_REFUSALS = new Set(["unreadable", "copy_failed"]);
const MAX_RETRYABLE_REFUSALS = 3;

/**
 * Remembers a refused daemon start: the watchdog asks again every few seconds.
 *  - The user is told once per run.
 *  - A wrong or unrecorded hash, or a folder whose rights could not be set,
 *    is final until Wheel restarts: the file will not fix itself, and each
 *    new try would be one more chance to swap it between the check and the start.
 *  - An unreadable file or a failed copy may be tried again, silently, but
 *    the third one is final: a program that locks and releases the file
 *    does not get unlimited tries.
 */
function createDaemonRefusalLatch({ maxRetries = MAX_RETRYABLE_REFUSALS } = {}) {
  let told = false;
  let final = false;
  let retries = 0;
  return {
    isFinal: () => final,
    /** Records a refusal; true when the user has not been told yet. */
    refuse(reason) {
      if (!RETRYABLE_REFUSALS.has(reason) || ++retries >= maxRetries) final = true;
      const first = !told;
      told = true;
      return first;
    },
  };
}

// ─── Elevated daemon copy ────────────────────────────────────────────────────
// Kaona Wheel is installed per user, in a folder the standard account can
// write to. Checking wheel-hook.exe there and then starting it by its path
// leaves a gap (the file, or a DLL or .exe.config beside it, can be swapped
// in between). Elevated, the daemon is copied alone into a new folder under
// Program Files that only Administrators and SYSTEM can write to; the hash is
// checked on that copy, and that copy is what starts.
const ADMIN_DAEMON_DIR_NAME = "Kaona Wheel Admin";
// By SID: group names are translated (« Administrateurs » on a French Windows).
const SID_ADMINISTRATORS = "*S-1-5-32-544";
const SID_SYSTEM = "*S-1-5-18";
const SID_USERS = "*S-1-5-32-545";

/** icacls arguments that leave `dir` writable by Administrators and SYSTEM only (Users: read and run). */
function adminOnlyAclArgs(dir) {
  return [
    [dir, "/setowner", SID_ADMINISTRATORS, "/q"],
    [
      dir,
      "/inheritance:r",
      "/grant:r",
      `${SID_ADMINISTRATORS}:(OI)(CI)F`,
      `${SID_SYSTEM}:(OI)(CI)F`,
      `${SID_USERS}:(OI)(CI)RX`,
      "/q",
    ],
  ];
}

function isPlainDirectory(p, fs) {
  try {
    const st = fs.lstatSync(p);
    return st.isDirectory() && !st.isSymbolicLink();
  } catch {
    return false;
  }
}

const isAccessDenied = (err) => !!err && (err.code === "EPERM" || err.code === "EACCES");

/**
 * Copies `sourceExe` alone into a new folder `<programFilesDir>\Kaona Wheel Admin\<random>`.
 * `runIcacls(args)` resolves true when icacls succeeded.
 * Resolves { ok: true, dir, exePath } or { ok: false, reason }:
 *  - "not_admin": Program Files refused the folder, so this process is not elevated;
 *  - "acl_failed": a folder is a link, or its rights could not be set;
 *  - "copy_failed": anything else.
 */
async function prepareElevatedDaemonCopy({
  sourceExe,
  programFilesDir,
  runIcacls,
  fs = nodeFs,
  randomName = () => nodeCrypto.randomBytes(12).toString("hex"),
}) {
  if (!sourceExe || !programFilesDir || !isPlainDirectory(programFilesDir, fs)) {
    return { ok: false, reason: "copy_failed" };
  }
  const root = path.join(programFilesDir, ADMIN_DAEMON_DIR_NAME);
  try {
    fs.mkdirSync(root);
  } catch (err) {
    if (isAccessDenied(err)) return { ok: false, reason: "not_admin" };
    if (!err || err.code !== "EEXIST") return { ok: false, reason: "copy_failed" };
  }
  if (!isPlainDirectory(root, fs)) return { ok: false, reason: "acl_failed" };
  const dir = path.join(root, randomName());
  try {
    fs.mkdirSync(dir); // not recursive: a folder that already exists is refused
  } catch (err) {
    return { ok: false, reason: isAccessDenied(err) ? "not_admin" : "copy_failed" };
  }
  const removeDir = () => {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  };
  // Rights first, so the copy inherits them.
  for (const target of [root, dir]) {
    for (const args of adminOnlyAclArgs(target)) {
      let done = false;
      try {
        done = !!(await runIcacls(args));
      } catch {
        done = false;
      }
      if (!done) {
        removeDir();
        return { ok: false, reason: "acl_failed" };
      }
    }
  }
  const exePath = path.join(dir, path.basename(String(sourceExe)));
  try {
    fs.copyFileSync(sourceExe, exePath, fs.constants.COPYFILE_EXCL);
  } catch {
    removeDir();
    return { ok: false, reason: "copy_failed" };
  }
  return { ok: true, dir, exePath };
}

/** Removes the copies left by earlier elevated runs (a running daemon keeps its file locked). */
function sweepElevatedDaemonCopies({ programFilesDir, keep = "", fs = nodeFs }) {
  const root = path.join(String(programFilesDir || ""), ADMIN_DAEMON_DIR_NAME);
  if (!programFilesDir || !isPlainDirectory(root, fs)) return;
  let names = [];
  try {
    names = fs.readdirSync(root);
  } catch {
    return;
  }
  for (const name of names) {
    const p = path.join(root, name);
    if (keep && path.resolve(p) === path.resolve(keep)) continue;
    try {
      fs.rmSync(p, { recursive: true, force: true });
    } catch {}
  }
}

// ─── Install folder (Windows) ────────────────────────────────────────────────
// Elevated, Kaona Wheel only runs from a folder the standard account cannot
// write to: an installation under Program Files (machine install, or the
// Microsoft Store's WindowsApps folder, which sits inside it). The per-user
// installer puts it in %LOCALAPPDATA%\Programs, where anything the user runs
// could swap Kaona Wheel.exe, app.asar or a DLL loaded beside it, and an
// Administrator start would then run that code as Administrator.
// Allowlist, not a write test (elevated, every folder is writable) and not
// %LOCALAPPDATA% (the environment comes from the standard account): the roots
// are read from HKLM by the caller.

/** Lower-case Windows path with a trailing separator, for prefix comparisons. */
function normalizeWinDir(p) {
  const s = path.win32.normalize(String(p || "").trim());
  if (!s || !path.win32.isAbsolute(s)) return "";
  return (s.endsWith("\\") ? s : `${s}\\`).toLowerCase();
}

/**
 * True when `exePath` sits inside one of `protectedRoots` (Program Files and
 * its siblings). Case-insensitive; "C:\Program Files Evil" is not inside
 * "C:\Program Files". `exePath` should already be resolved (realpath).
 */
function isInstalledUnderProtectedRoot(exePath, protectedRoots) {
  const exe = path.win32.normalize(String(exePath || "").trim()).toLowerCase();
  if (!exe || !path.win32.isAbsolute(exe)) return false;
  return (Array.isArray(protectedRoots) ? protectedRoots : [])
    .map(normalizeWinDir)
    .filter(Boolean)
    .some((root) => exe.startsWith(root) && exe.length > root.length);
}

/**
 * Microsoft Store package installed on another drive (Settings > Storage > where
 * new apps are saved): X:\WindowsApps\<package>\..., outside Program Files. Kept
 * only with the package identity Windows gives the process (process.windowsStore):
 * the folder name alone proves nothing, a standard account can create
 * D:\WindowsApps at the root of a data drive.
 */
function isStorePackageInstall(exePath, windowsStore) {
  if (windowsStore !== true) return false;
  const exe = path.win32.normalize(String(exePath || "").trim());
  return /^[a-z]:\\windowsapps\\[^\\]+\\.+/i.test(exe);
}

/**
 * Must this start be refused? Packaged Windows app, process confirmed
 * elevated, installed outside the protected roots (installProtected, from
 * isInstalledUnderProtectedRoot). An unknown elevation state (whoami failed or
 * too slow) does not refuse the start: the launch and daemon guards already
 * treat it as elevated.
 * @returns {"user_writable_install" | null}
 */
function elevatedStartRefusal({ platform, packaged, elevationState, installProtected }) {
  if (platform !== "win32" || !packaged || elevationState !== "elevated") return null;
  return installProtected === true ? null : "user_writable_install";
}

/** Text of the refusal, shown at startup and by "Relaunch as Administrator". */
function userWritableInstallMessage(msgLocale) {
  return {
    title: msgLocale("Mode Administrateur indisponible", "Administrator mode unavailable"),
    detail: msgLocale(
      "Kaona Wheel est installé hors de Program Files (par exemple dans AppData), dans un dossier que tout programme de votre session peut modifier. Lancé en Administrateur depuis ce dossier, un fichier modifié y obtiendrait les droits Administrateur : Kaona Wheel refuse donc de démarrer en mode Administrateur.\n\nRelancez Kaona Wheel normalement, sans « Exécuter en tant qu'administrateur ». Le mode Administrateur reste possible avec une installation dans Program Files (ou depuis le Microsoft Store).",
      "Kaona Wheel is installed outside Program Files (for example in AppData), in a folder any program in your session can modify. Started as Administrator from that folder, a modified file there would get Administrator rights, so Kaona Wheel refuses to start in Administrator mode.\n\nStart Kaona Wheel normally, without \"Run as administrator\". Administrator mode remains available with an installation under Program Files (or from the Microsoft Store)."
    ),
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
  ADMIN_DAEMON_DIR_NAME,
  NATIVE_INTEGRITY_FILE,
  adminOnlyAclArgs,
  isInstalledUnderProtectedRoot,
  isStorePackageInstall,
  elevatedStartRefusal,
  userWritableInstallMessage,
  prepareElevatedDaemonCopy,
  sweepElevatedDaemonCopies,
  createDaemonRefusalLatch,
  whenPagesLoaded,
  createLaunchGuard,
  readNativeIntegrity,
  sha256File,
  verifyDaemonIntegrity,
};
