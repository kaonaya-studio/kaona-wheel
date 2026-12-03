// Checks on file paths that Kaona Wheel turns into "recent file" slices
// (recent captures, recent downloads) and on what a click on them may do.
//
// A path can come from Kaona Capture's bridge or from the window
// (wheel:executeAction), so it is checked where it is used:
//  - only local absolute paths: no UNC or device path (\\server\share,
//    \\?\, //host), no URL; checked before any disk access, so a network
//    path never makes Windows authenticate to another machine;
//  - only inside the folders these slices list (Capture's folders, the
//    Desktop, Downloads), compared on real paths (links resolved);
//  - opening with the default program only for media and PDF; anything
//    else (programs, scripts, shortcuts, archives...) is shown in its
//    folder instead, where the user sees its full name.
//
// No dependency on Electron: scripts/check.mts loads this module directly.

const nodeFs = require("node:fs");
const nodeOs = require("node:os");
const path = require("node:path");

/** Extensions Wheel lists as recent captures (same list as the disk scan). */
const CAPTURE_MEDIA_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".gif", ".mp4", ".mov", ".pdf"]);
/** Images copied to the clipboard and pasted, never opened. */
const CLIPBOARD_IMAGE_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp"]);
/** Files a click may open with their default program: media and PDF only. */
const SAFE_OPEN_EXTENSIONS = new Set([
  ".png", ".jpg", ".jpeg", ".webp", ".gif", ".heic", ".avif", ".bmp",
  ".mp4", ".mov", ".mkv", ".webm", ".avi",
  ".mp3", ".wav", ".flac", ".ogg", ".m4a", ".aac",
  ".pdf",
]);

/**
 * True for a plain local absolute path. Refuses UNC and device paths
 * (\\x, //x, \\?\, \\.\), URLs and any scheme, relative paths, NUL bytes.
 */
function isLocalAbsolutePath(p, platform = process.platform) {
  if (typeof p !== "string" || !p || p.length > 4096 || p.includes("\0")) return false;
  if (/^[\\/]{2}/.test(p)) return false;
  // Windows: drive letter only, and no other ":" (alternate data streams).
  if (platform === "win32") return /^[A-Za-z]:[\\/]/.test(p) && !p.slice(2).includes(":");
  return p.startsWith("/") && !/^[a-z][a-z0-9+.-]*:/i.test(p);
}

function normalizeForCompare(p, platform) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  let out = pathApi.resolve(p);
  if (platform === "win32") out = out.toLowerCase();
  return out;
}

/** True when `candidate` is `root` or inside it (separator-bounded, case-insensitive on Windows). */
function isInsideRoot(candidate, root, platform = process.platform) {
  const sep = platform === "win32" ? "\\" : "/";
  const c = normalizeForCompare(candidate, platform);
  let r = normalizeForCompare(root, platform);
  if (c === r) return true;
  if (!r.endsWith(sep)) r += sep;
  return c.startsWith(r);
}

/**
 * Folders whose files may become recent-file slices: Kaona Capture's own
 * folders, Screenshots, the Desktop (Capture's default output) and
 * Downloads. `knownDirs` adds the system's own locations (Electron's
 * app.getPath, which OneDrive may redirect).
 */
function recentFileRoots({ home = nodeOs.homedir(), platform = process.platform, knownDirs = {} } = {}) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const videosName = platform === "darwin" ? "Movies" : "Videos";
  const pictures = [pathApi.join(home, "Pictures"), knownDirs.pictures].filter(Boolean);
  const videos = [pathApi.join(home, videosName), knownDirs.videos].filter(Boolean);
  const captures = [
    ...pictures.map((d) => pathApi.join(d, "Kaona Capture")),
    ...pictures.map((d) => pathApi.join(d, "Screenshots")),
    ...videos.map((d) => pathApi.join(d, "Kaona Capture")),
  ];
  const desktop = [pathApi.join(home, "Desktop"), knownDirs.desktop].filter(Boolean);
  const downloads = [pathApi.join(home, "Downloads"), knownDirs.downloads].filter(Boolean);
  const uniq = (list) => Array.from(new Set(list));
  return { captures: uniq([...captures, ...desktop]), downloads: uniq(downloads) };
}

/**
 * Resolves `p` to its real path when it is a local absolute path to an
 * existing regular file inside one of `roots` (roots resolved too).
 * Returns the real path, or null. Never touches the disk for a refused path.
 */
function resolveAllowedFile(p, roots, { platform = process.platform, fs = nodeFs } = {}) {
  if (!isLocalAbsolutePath(p, platform)) return null;
  let real;
  try {
    real = fs.realpathSync(p);
    if (!fs.statSync(real).isFile()) return null;
  } catch {
    return null;
  }
  if (!isLocalAbsolutePath(real, platform)) return null;
  for (const root of roots || []) {
    if (!isLocalAbsolutePath(root, platform)) continue;
    let realRoot = root;
    try {
      realRoot = fs.realpathSync(root);
    } catch {}
    if (isInsideRoot(real, realRoot, platform) || isInsideRoot(real, root, platform)) return real;
  }
  return null;
}

/** A Kaona Capture library entry, kept only for a media file inside Capture's folders. */
function vetCaptureLibraryPath(p, roots, opts = {}) {
  const platform = opts.platform || process.platform;
  if (!isLocalAbsolutePath(p, platform)) return null;
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  if (!CAPTURE_MEDIA_EXTENSIONS.has(pathApi.extname(p).toLowerCase())) return null;
  const real = resolveAllowedFile(p, roots, opts);
  if (!real || !CAPTURE_MEDIA_EXTENSIONS.has(pathApi.extname(real).toLowerCase())) return null;
  return real;
}

/**
 * What a click on a recent-file slice does with an already vetted path:
 * "copy_image" (paste it), "open" (default program: media, PDF) or
 * "reveal" (show it in its folder).
 */
function planRecentFileClick(realPath, platform = process.platform) {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const ext = pathApi.extname(String(realPath || "")).toLowerCase();
  if (CLIPBOARD_IMAGE_EXTENSIONS.has(ext)) return "copy_image";
  if (SAFE_OPEN_EXTENSIONS.has(ext)) return "open";
  return "reveal";
}

module.exports = {
  CAPTURE_MEDIA_EXTENSIONS,
  CLIPBOARD_IMAGE_EXTENSIONS,
  SAFE_OPEN_EXTENSIONS,
  isLocalAbsolutePath,
  isInsideRoot,
  recentFileRoots,
  resolveAllowedFile,
  vetCaptureLibraryPath,
  planRecentFileClick,
};
