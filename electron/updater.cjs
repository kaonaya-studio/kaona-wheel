const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const crypto = require("node:crypto");
const updateSignature = require("./update-signature.cjs");
const { verifyMacUpdateArchive } = require("./mac-update-verify.cjs");

const { getServices } = require("./services.cjs");

// Addresses come from the services configuration; an empty one skips that request.
// The direct manifest is the only source of installer URLs + SHA-256: the site catalog
// lists the Microsoft Store link for Windows and is deliberately not used for installers.
const SERVICES = getServices();
const KAONA_RELEASES_ENDPOINT = SERVICES.releasesEndpoint;
const KAONA_UPDATER_CHECK_ENDPOINT = SERVICES.updaterCheckEndpoint;
const KAONA_UPDATE_FILES_BASE = SERVICES.updateFilesBase;

/** Keys of `platforms` (kaona-api manifest) that fit this OS/arch, best first. */
function wheelPlatformKeys(platform, arch, available) {
  const a = arch === "arm64" ? "aarch64" : arch === "x64" ? "x86_64" : String(arch);
  if (platform === "win32") return [`windows-${a}`, "windows-x86_64"];
  if (platform === "darwin") return [`darwin-${a}`];
  const linux = Object.keys(available || {}).filter((k) => k.startsWith(`linux-${a}`));
  return linux.sort((x, y) => Number(y.endsWith("-deb")) - Number(x.endsWith("-deb")));
}

function sha256Of(...values) {
  for (const v of values) {
    const m = /^(?:sha256:)?([a-f0-9]{64})$/i.exec(String(v || "").trim());
    if (m) return m[1].toLowerCase();
  }
  return "";
}

/**
 * True when Kaona Wheel runs from its Microsoft Store (MSIX) package.
 * Electron sets process.windowsStore when the app has a package identity.
 * Fallback, without native code: a packaged app always runs from the
 * read-only ...\WindowsApps\<PackageFullName>\ folder.
 */
function isWindowsStoreBuild({ proc = process } = {}) {
  if (proc.platform !== "win32") return false;
  if (proc.windowsStore === true) return true;
  return /[\\/]WindowsApps[\\/][^\\/]*Kaonaya\.KaonaWheel_[^\\/]+[\\/]/i.test(String(proc.execPath || ""));
}

// First automatic update check: once the app has opened (the check button is immediate).
const { afterStartup, UPDATE_CHECK_AFTER_MS } = require("./after-startup.cjs");

function createUpdaterService({
  app,
  shell,
  ROOT_DIR,
  APP_BOOT_VERSION,
  APP_STARTED_AT,
  getDataDir,
  getLiveState,
  getProcessElevatedSnapshot,
  // False when Administrator mode is refused (per-user install folder, Windows).
  getAdminModeAvailable = () => true,
  getHookProc,
  getDaemonReady,
  getIsQuitting,
  isTrustedUpdateApiHost,
  isTrustedUpdateHost,
  resolveUpdateAssetUrl,
  formatReleaseChangelog,
  readLatestAvailableVersion,
  compareSemver,
  broadcast,
  msgLocale,
  httpsModule = https,
  updatePublicKeyHex = updateSignature.UPDATE_PUBLIC_KEY_HEX,
  platform = process.platform,
  execFileAsync = null,
  verifyMacArchive = verifyMacUpdateArchive,
  // Microsoft Store (MSIX) build: the Store installs updates. This updater then
  // sends no request at all, even when one of its
  // IPC handlers is called directly, and never downloads or opens an installer.
  storeManaged = isWindowsStoreBuild(),
  updateCheckAfterMs = UPDATE_CHECK_AFTER_MS,
}) {
  const signatureRequired = updateSignature.isSignatureCheckEnabled(updatePublicKeyHex);
  let cachedRemoteRelease = {
    latestVersion: "",
    downloadUrl: "",
    releaseNotes: "",
    sha256: "",
    size: 0,
  };

  function httpsJsonGet(urlStr, timeoutMs = 2800, hopsLeft = 2) {
    if (storeManaged) return Promise.resolve(null);
    return new Promise((resolve) => {
      try {
        const parsedTarget = new URL(urlStr);
        if (!isTrustedUpdateApiHost(parsedTarget)) {
          resolve(null);
          return;
        }
        const req = httpsModule.get(
          parsedTarget.toString(),
          {
            timeout: timeoutMs,
            headers: {
              "User-Agent": `KaonaWheel/${APP_BOOT_VERSION} (${process.platform}; ${process.arch})`,
              Accept: "application/json",
            },
          },
          (res) => {
            if (
              res.statusCode &&
              res.statusCode >= 300 &&
              res.statusCode < 400 &&
              res.headers.location &&
              hopsLeft > 0
            ) {
              res.resume();
              try {
                const nextUrl = new URL(res.headers.location, parsedTarget.toString()).toString();
                httpsJsonGet(nextUrl, timeoutMs, hopsLeft - 1).then(resolve);
              } catch {
                resolve(null);
              }
              return;
            }
            if (res.statusCode !== 200) {
              res.resume();
              resolve(null);
              return;
            }
            let raw = "";
            res.setEncoding("utf8");
            res.on("data", (c) => {
              if (raw.length < 262144) raw += c;
            });
            res.on("end", () => {
              try {
                resolve(JSON.parse(raw));
              } catch {
                resolve(null);
              }
            });
          }
        );
        req.on("timeout", () => {
          req.destroy();
          resolve(null);
        });
        req.on("error", () => resolve(null));
      } catch {
        resolve(null);
      }
    });
  }

  async function fetchRemoteReleaseInfo() {
    if (storeManaged) return cachedRemoteRelease;
    const platKey =
      process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";
    const data =
      (KAONA_UPDATER_CHECK_ENDPOINT &&
        (await httpsJsonGet(
          `${KAONA_UPDATER_CHECK_ENDPOINT}?current=${encodeURIComponent(APP_BOOT_VERSION)}&os=${platKey}&arch=${process.arch}`,
          2800
        ))) ||
      (KAONA_RELEASES_ENDPOINT &&
        (await httpsJsonGet(
          `${KAONA_RELEASES_ENDPOINT}?app=kaona-wheel&platform=${platKey}&arch=${process.arch}`,
          2800
        ))) ||
      (SERVICES.appsEndpoint && (await httpsJsonGet(SERVICES.appsEndpoint, 2400)));

    if (!data || typeof data !== "object") return cachedRemoteRelease;

    let entry = data;
    if (Array.isArray(data.apps)) {
      entry =
        data.apps.find((a) => a && (a.id === "kaona-wheel" || a.slug === "kaona-wheel" || a.id === "wheel")) ||
        {};
    } else if (data["kaona-wheel"]) {
      entry = data["kaona-wheel"];
    }

    const matchPlatItem = (list) => {
      if (!Array.isArray(list)) return null;
      return (
        list.find((it) => {
          if (!it || typeof it !== "object") return false;
          const p = String(it.id || it.platform || it.os || "").toLowerCase();
          return p === platKey || p === process.platform;
        }) || null
      );
    };

    const platFromList = matchPlatItem(entry.platformsList);
    const platFromFiles = matchPlatItem(entry.files);
    const platEntry = platFromList || platFromFiles || null;

    // Installer candidates, best first. Only one whose URL passes isTrustedUpdateHost
    // (kaona-api .../wheel/files/) is kept, so a catalog entry pointing at the Microsoft
    // Store (get.microsoft.com) can never become the direct-download URL.
    const candidates = [];
    const platforms = entry.platforms && typeof entry.platforms === "object" ? entry.platforms : null;
    if (platforms) {
      for (const key of wheelPlatformKeys(process.platform, process.arch, platforms)) {
        const p = platforms[key];
        if (!p || typeof p !== "object") continue;
        const file = typeof p.file === "string" && /^[A-Za-z0-9._-]+$/.test(p.file) ? p.file : "";
        candidates.push({
          url: p.url || p.downloadUrl || (file ? KAONA_UPDATE_FILES_BASE + file : ""),
          sha256: sha256Of(p.sha256, p.signature),
          size: Number(p.size) || 0,
          version: p.version,
        });
      }
    }
    if (entry.url) candidates.push({ url: entry.url, sha256: sha256Of(entry.sha256, entry.signature), size: Number(entry.size) || 0 });
    const downloads = entry.downloads || entry.assets || {};
    const legacyUrl =
      (platEntry && (platEntry.url || platEntry.downloadUrl)) ||
      entry.downloadUrl ||
      downloads[process.platform] ||
      downloads[platKey] ||
      (process.platform === "win32" ? entry.windowsUrl : process.platform === "darwin" ? entry.macosUrl : entry.linuxUrl);
    candidates.push({
      url: legacyUrl,
      sha256: sha256Of(platEntry && platEntry.sha256, entry.sha256),
      size: Number((platEntry && platEntry.size) || entry.size || 0) || 0,
    });
    const isTrustedUrl = (u) => {
      try {
        return isTrustedUpdateHost(new URL(u));
      } catch {
        return false;
      }
    };
    let chosen = null;
    for (const c of candidates) {
      const u = resolveUpdateAssetUrl(String(c.url || "").trim());
      if (u && isTrustedUrl(u)) {
        chosen = { ...c, url: u };
        break;
      }
    }
    const platForVer = chosen && chosen.version ? chosen : null;
    const ver = String(
      (platForVer && platForVer.version) || (platEntry && platEntry.version) || entry.latestVersion || entry.version || ""
    ).trim();
    const dlUrl = chosen ? chosen.url : "";
    const sha256 = chosen ? chosen.sha256 : "";
    const size = chosen ? chosen.size : 0;
    const notes = formatReleaseChangelog(entry);

    if (ver) {
      cachedRemoteRelease = {
        latestVersion: ver,
        downloadUrl: dlUrl,
        releaseNotes: notes,
        sha256,
        size,
      };
    }
    return cachedRemoteRelease;
  }

  function buildAppInfoPayload(checkedNow = false) {
    let latestVersion = readLatestAvailableVersion();
    if (
      cachedRemoteRelease.latestVersion &&
      compareSemver(cachedRemoteRelease.latestVersion, latestVersion) > 0
    ) {
      latestVersion = cachedRemoteRelease.latestVersion;
    }
    let diskVersion = APP_BOOT_VERSION;
    try {
      diskVersion =
        JSON.parse(fs.readFileSync(path.join(ROOT_DIR, "package.json"), "utf8")).version ||
        APP_BOOT_VERSION;
    } catch {}
    const upToDate = compareSemver(diskVersion, latestVersion) >= 0;
    const liveState = getLiveState();
    const hookProc = getHookProc();
    return {
      version: diskVersion,
      latestVersion,
      upToDate,
      buildDate: "2026-11-13",
      platform: process.platform,
      arch: process.arch,
      exePath: process.execPath,
      appPath: app.isPackaged ? path.dirname(process.execPath) : ROOT_DIR,
      userDataPath: getDataDir(),
      startedAt: APP_STARTED_AT,
      daemonPid: hookProc && hookProc.pid ? hookProc.pid : null,
      daemonReady: !!getDaemonReady(),
      isAdmin: !!(liveState && liveState.isAdmin) || !!getProcessElevatedSnapshot(),
      adminModeAvailable: !!getAdminModeAvailable(),
      ...(cachedRemoteRelease.downloadUrl ? { downloadUrl: cachedRemoteRelease.downloadUrl } : {}),
      ...(cachedRemoteRelease.releaseNotes ? { releaseNotes: cachedRemoteRelease.releaseNotes } : {}),
      ...(cachedRemoteRelease.sha256 ? { sha256: cachedRemoteRelease.sha256 } : {}),
      ...(checkedNow ? { checkedAt: new Date().toISOString() } : {}),
      // Settings show "Updated by the Microsoft Store" and no check / auto-update controls.
      storeManaged: !!storeManaged,
    };
  }

  /** GET of a small text file (a .sig) from a trusted update host, redirects included. */
  function fetchSmallText(targetUrl, hopsLeft = 3) {
    if (storeManaged) return Promise.reject(new Error("Microsoft Store build: no update download"));
    return new Promise((resolve, reject) => {
      let targetParsed;
      try {
        targetParsed = new URL(targetUrl);
      } catch {
        reject(new Error("Invalid URL"));
        return;
      }
      if (!isTrustedUpdateHost(targetParsed)) {
        reject(new Error("Untrusted host"));
        return;
      }
      const req = httpsModule.get(
        targetParsed.toString(),
        { timeout: 15000, headers: { "User-Agent": `KaonaWheel/${APP_BOOT_VERSION}` } },
        (res) => {
          if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hopsLeft > 0) {
            res.resume();
            let next;
            try {
              next = new URL(res.headers.location, targetUrl).toString();
            } catch {
              reject(new Error("Invalid redirect URL"));
              return;
            }
            fetchSmallText(next, hopsLeft - 1).then(resolve, reject);
            return;
          }
          if (res.statusCode !== 200) {
            res.resume();
            reject(new Error(`HTTP ${res.statusCode}`));
            return;
          }
          let raw = "";
          res.setEncoding("utf8");
          res.on("data", (c) => {
            raw += c;
            if (raw.length > updateSignature.MAX_SIGNATURE_BYTES) {
              req.destroy();
              reject(new Error("Signature file too large"));
            }
          });
          res.on("end", () => resolve(raw));
        }
      );
      req.on("timeout", () => req.destroy(new Error("timeout")));
      req.on("error", reject);
    });
  }

  async function downloadAndInstallUpdate() {
    if (storeManaged) {
      return {
        ok: false,
        storeManaged: true,
        error: msgLocale("Kaona Wheel est mis à jour par le Microsoft Store.", "Kaona Wheel is updated by the Microsoft Store."),
      };
    }
    // The URL and the expected SHA-256 both come from the manifest this process
    // fetched itself; the window cannot supply either.
    const resolvedUrl = resolveUpdateAssetUrl(cachedRemoteRelease.downloadUrl || "");
    const expectedSha256 = String(cachedRemoteRelease.sha256 || "");
    if (!resolvedUrl) {
      return {
        ok: false,
        error: msgLocale(
          "Aucune URL d’installeur disponible pour cette plateforme.",
          "No installer download URL available for this platform."
        ),
      };
    }
    let parsedUrl;
    try {
      parsedUrl = new URL(resolvedUrl);
    } catch {
      return {
        ok: false,
        error: msgLocale("URL de mise à jour invalide.", "Invalid update URL."),
      };
    }
    if (!isTrustedUpdateHost(parsedUrl)) {
      return {
        ok: false,
        error: msgLocale("Hôte de téléchargement non autorisé.", "Untrusted update download host."),
      };
    }

    if (!/^[a-f0-9]{64}$/.test(expectedSha256)) {
      return {
        ok: false,
        error: msgLocale(
          "Mise à jour refusée : le serveur n’a pas fourni d’empreinte SHA-256 valide pour cet installeur.",
          "Update refused: the server did not provide a valid SHA-256 for this installer."
        ),
      };
    }

    // Only a newer version is ever installed: an older (even genuine) installer
    // could bring back a fixed vulnerability.
    const targetVersion = String(cachedRemoteRelease.latestVersion || "").trim();
    if (!targetVersion || compareSemver(targetVersion, APP_BOOT_VERSION) <= 0) {
      return {
        ok: false,
        error: msgLocale(
          "Mise à jour refusée : la version proposée n’est pas plus récente que celle installée.",
          "Update refused: the offered version is not newer than the installed one."
        ),
      };
    }

    // Ed25519 signature (update-signature.cjs), fetched before the installer so a
    // missing one fails fast. Off until a public key is embedded.
    let signatureHex = null;
    if (signatureRequired) {
      try {
        signatureHex = updateSignature.parseSignatureText(
          await fetchSmallText(updateSignature.signatureUrlFor(parsedUrl.toString()), 3)
        );
      } catch {
        signatureHex = null;
      }
      if (!signatureHex) {
        return {
          ok: false,
          error: msgLocale(
            "Mise à jour refusée : signature de l’installeur introuvable.",
            "Update refused: the installer signature could not be found."
          ),
        };
      }
    }

    // Fail-closed: a packaged build never installs an
    // unsigned update, even if its key were missing.
    if (!signatureRequired && app.isPackaged) {
      return {
        ok: false,
        error: msgLocale(
          "Mise à jour refusée : cette version ne contient pas de clé de vérification.",
          "Update refused: this build has no verification key."
        ),
      };
    }

    const defaultExt = platform === "win32" ? ".exe" : platform === "darwin" ? ".zip" : ".deb";
    const baseName = path.basename(parsedUrl.pathname) || `Kaona-Wheel-Update${defaultExt}`;
    const safeName = baseName.replace(/[^a-zA-Z0-9._-]/g, "_");
    // Fresh, unpredictable folder so nothing can be planted at the path we launch.
    let destPath;
    try {
      destPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "kaona-wheel-update-")), safeName);
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }

    const downloadFileWithRedirects = (targetUrl, hopsLeft = 3) =>
      new Promise((resolve, reject) => {
        if (storeManaged) {
          reject(new Error("Microsoft Store build: no update download"));
          return;
        }
        let targetParsed;
        try {
          targetParsed = new URL(targetUrl);
        } catch {
          reject(new Error("Invalid redirect URL"));
          return;
        }
        if (!isTrustedUpdateHost(targetParsed)) {
          reject(new Error("Untrusted redirect host"));
          return;
        }
        httpsModule
          .get(
            targetParsed.toString(),
            {
              timeout: 90000,
              headers: { "User-Agent": `KaonaWheel/${APP_BOOT_VERSION}` },
            },
            (res) => {
              if (
                res.statusCode &&
                res.statusCode >= 300 &&
                res.statusCode < 400 &&
                res.headers.location &&
                hopsLeft > 0
              ) {
                const nextUrl = new URL(res.headers.location, targetUrl).toString();
                res.resume();
                downloadFileWithRedirects(nextUrl, hopsLeft - 1).then(resolve, reject);
                return;
              }
              if (res.statusCode !== 200) {
                res.resume();
                reject(new Error(`HTTP ${res.statusCode}`));
                return;
              }
              const totalBytes =
                Number(res.headers["content-length"] || 0) || cachedRemoteRelease.size || 0;
              let transferredBytes = 0;
              let lastProgressSentAt = 0;
              const hash = crypto.createHash("sha256");
              const fileStream = fs.createWriteStream(destPath);

              broadcast("update:progress", {
                phase: "downloading",
                percent: 0,
                transferredBytes: 0,
                totalBytes,
              });

              res.on("data", (chunk) => {
                transferredBytes += chunk.length;
                hash.update(chunk);
                const now = Date.now();
                if (now - lastProgressSentAt >= 80) {
                  lastProgressSentAt = now;
                  const percent =
                    totalBytes > 0
                      ? Math.min(99, Math.round((transferredBytes / totalBytes) * 100))
                      : 0;
                  broadcast("update:progress", {
                    phase: "downloading",
                    percent,
                    transferredBytes,
                    totalBytes,
                  });
                }
              });

              res.pipe(fileStream);
              fileStream.on("finish", () =>
                fileStream.close(() =>
                  resolve({
                    destPath,
                    sha256: hash.digest("hex").toLowerCase(),
                    size: transferredBytes,
                  })
                )
              );
              fileStream.on("error", (err) => {
                try {
                  fs.unlinkSync(destPath);
                } catch {}
                reject(err);
              });
            }
          )
          .on("error", reject);
      });

    try {
      const dlResult = await downloadFileWithRedirects(parsedUrl.toString(), 3);
      const st = fs.statSync(destPath);
      if (!st.size || st.size < 1024) {
        return {
          ok: false,
          error: msgLocale("Fichier téléchargé incomplet.", "Downloaded installer file is incomplete."),
        };
      }
      broadcast("update:progress", {
        phase: "verifying",
        percent: 100,
        transferredBytes: st.size,
        totalBytes: st.size,
      });
      if (dlResult.sha256 !== expectedSha256) {
        try {
          fs.unlinkSync(destPath);
        } catch {}
        return {
          ok: false,
          error: msgLocale(
            "Échec de vérification d’intégrité SHA-256 de la mise à jour.",
            "Update SHA-256 integrity verification failed."
          ),
        };
      }
      if (
        signatureRequired &&
        !updateSignature.verifyUpdateSignature({
          publicKeyHex: updatePublicKeyHex,
          version: targetVersion,
          sha256: dlResult.sha256,
          signatureHex,
        })
      ) {
        try {
          fs.unlinkSync(destPath);
        } catch {}
        return {
          ok: false,
          error: msgLocale(
            "Mise à jour refusée : la signature Ed25519 de l’installeur n’est pas valide.",
            "Update refused: the installer's Ed25519 signature is not valid."
          ),
        };
      }
      // macOS: the .app inside must be signed Developer ID by Kaonaya's team.
      // Only the verified copy is shown, never the zip.
      let openTarget = destPath;
      if (platform === "darwin") {
        const mac = await verifyMacArchive(destPath, { execFileAsync, tmpDir: path.dirname(destPath) });
        if (!mac || !mac.ok) {
          try {
            fs.unlinkSync(destPath);
          } catch {}
          return {
            ok: false,
            error: msgLocale(
              "Mise à jour refusée : l’application n’est pas signée par Kaonaya (Developer ID P5XGV7D886).",
              "Update refused: the app is not signed by Kaonaya (Developer ID P5XGV7D886)."
            ),
          };
        }
        openTarget = mac.appPath;
      }
      broadcast("update:progress", {
        phase: "launching",
        percent: 100,
        transferredBytes: st.size,
        totalBytes: st.size,
      });
      if (platform === "darwin") shell.showItemInFolder(openTarget);
      else await shell.openPath(openTarget);
      return { ok: true, filePath: openTarget, sha256: dlResult.sha256, signatureChecked: signatureRequired };
    } catch (err) {
      return { ok: false, error: String(err && err.message ? err.message : err) };
    }
  }

  function registerUpdaterIpc(ipcMain) {
    ipcMain.handle("system:getAppInfo", () => buildAppInfoPayload(false));

    ipcMain.handle("system:checkUpdates", async () => {
      await fetchRemoteReleaseInfo();
      return buildAppInfoPayload(!storeManaged);
    });

    ipcMain.handle("system:downloadAndInstallUpdate", () => downloadAndInstallUpdate());

    // Microsoft Store build: no background check either.
    if (storeManaged) return;
    afterStartup(async () => {
      if (getIsQuitting()) return;
      try {
        const rel = await fetchRemoteReleaseInfo();
        if (rel && rel.latestVersion && compareSemver(rel.latestVersion, APP_BOOT_VERSION) > 0) {
          broadcast("update:available", buildAppInfoPayload(true));
        }
      } catch {}
    }, updateCheckAfterMs);
  }

  return {
    fetchRemoteReleaseInfo,
    buildAppInfoPayload,
    downloadAndInstallUpdate,
    registerUpdaterIpc,
    setCachedRemoteReleaseForTest: (rel) => {
      cachedRemoteRelease = { ...cachedRemoteRelease, ...rel };
    },
  };
}

module.exports = {
  KAONA_RELEASES_ENDPOINT,
  KAONA_UPDATER_CHECK_ENDPOINT,
  wheelPlatformKeys,
  createUpdaterService,
  isWindowsStoreBuild,
  UPDATE_CHECK_AFTER_MS,
};
