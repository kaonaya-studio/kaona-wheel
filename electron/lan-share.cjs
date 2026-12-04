const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const crypto = require("node:crypto");

// LAN share: one HTTP server bound to the LAN address only (not 0.0.0.0, so
// not on a VPN or other interfaces), links valid 25 minutes and for a few
// completed downloads, server closed as soon as no link is left.
const LAN_SHARE_TTL_MS = 25 * 60 * 1000;
const LAN_SHARE_MAX_DOWNLOADS = 3;
// Socket limits: a handful of phones at most, no connection left hanging.
const LAN_SHARE_MAX_CONNECTIONS = 8;
const LAN_SHARE_HEADERS_TIMEOUT_MS = 10 * 1000;
const LAN_SHARE_IDLE_TIMEOUT_MS = 2 * 60 * 1000;
// A reader that keeps a download open by reading a little at a time is cut off.
const LAN_SHARE_MAX_DOWNLOAD_MS = 10 * 60 * 1000;

/** Regular file only: a symbolic link (or anything else) is refused. */
function lstatRegularFile(filePath) {
  try {
    const st = fs.lstatSync(filePath);
    return st.isFile() ? st : null;
  } catch {
    return null;
  }
}

/**
 * Opens the shared file once and checks the descriptor, not the path: it must
 * still be the very file chosen when the link was made (same volume and file
 * id). A file swapped since, or a link put in its place, is refused.
 * Returns { fd, size } or null.
 */
function openSharedFile(entry) {
  const noFollow = process.platform !== "win32" && fs.constants.O_NOFOLLOW ? fs.constants.O_NOFOLLOW : 0;
  let fd = null;
  try {
    fd = fs.openSync(entry.realPath, fs.constants.O_RDONLY | noFollow);
    const st = fs.fstatSync(fd, { bigint: true });
    if (!st.isFile() || st.dev !== entry.dev || st.ino !== entry.ino) throw new Error("changed");
    return { fd, size: st.size };
  } catch {
    if (fd !== null) {
      try {
        fs.closeSync(fd);
      } catch {}
    }
    return null;
  }
}

function createLanShareService({ getLocalLanIp, openOverlayTool, broadcast, msgLocale }) {
  let lanShareServer = null;
  let lanSharePort = 0;
  let lanShareHost = "";
  let lanShareSweepTimer = null;
  const lanSharedFiles = new Map();

  function closeLanShareServerIfIdle() {
    const now = Date.now();
    for (const [token, entry] of lanSharedFiles) {
      if (entry.expiresAt < now || entry.downloads >= LAN_SHARE_MAX_DOWNLOADS) {
        lanSharedFiles.delete(token);
      }
    }
    if (lanSharedFiles.size > 0 || !lanShareServer) return;
    try {
      lanShareServer.close();
    } catch {}
    lanShareServer = null;
    lanSharePort = 0;
    lanShareHost = "";
    if (lanShareSweepTimer) {
      clearInterval(lanShareSweepTimer);
      lanShareSweepTimer = null;
    }
  }

  function close() {
    lanSharedFiles.clear();
    if (lanShareServer) {
      try {
        lanShareServer.close();
      } catch {}
      lanShareServer = null;
    }
    lanSharePort = 0;
    lanShareHost = "";
    if (lanShareSweepTimer) {
      clearInterval(lanShareSweepTimer);
      lanShareSweepTimer = null;
    }
  }

  function handleLanShareRequest(req, res) {
    const fail = (code, text) => {
      if (!res.headersSent) res.writeHead(code, { "Content-Type": "text/plain; charset=utf-8" });
      res.end(text);
    };
    try {
      if (req.method !== "GET" && req.method !== "HEAD") return fail(405, "Method Not Allowed");
      const u = new URL(req.url || "/", "http://127.0.0.1");
      const parts = u.pathname.split("/").filter(Boolean);
      if (parts[0] !== "dl" || !parts[1]) return fail(404, "Not Found");
      const entry = lanSharedFiles.get(parts[1]);
      const expire = () => {
        lanSharedFiles.delete(parts[1]);
        setImmediate(closeLanShareServerIfIdle);
        return fail(410, "Link expired");
      };
      if (!entry || entry.expiresAt < Date.now() || entry.downloads >= LAN_SHARE_MAX_DOWNLOADS) return expire();
      // Downloads in progress count against the limit too: parallel requests
      // cannot all pass. One cut short frees its place but is not counted
      // (phones often probe or resume first); only a full download is.
      if (req.method === "GET" && entry.downloads + (entry.active || 0) >= LAN_SHARE_MAX_DOWNLOADS) {
        return fail(429, "Too Many Downloads");
      }
      const opened = openSharedFile(entry);
      if (!opened) return expire();
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": String(opened.size),
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(entry.filePath))}`,
        "Cache-Control": "no-store",
      });
      if (req.method === "HEAD") {
        try {
          fs.closeSync(opened.fd);
        } catch {}
        return res.end();
      }
      entry.active = (entry.active || 0) + 1;
      const stream = fs.createReadStream(null, { fd: opened.fd, autoClose: true });
      const deadline = setTimeout(() => res.destroy(), LAN_SHARE_MAX_DOWNLOAD_MS);
      let settled = false;
      const settle = (completed) => {
        if (settled) return;
        settled = true;
        clearTimeout(deadline);
        // pipe() leaves the source open when the client goes away: close the file here.
        if (!completed) stream.destroy();
        entry.active -= 1;
        if (completed) entry.downloads += 1;
        setImmediate(closeLanShareServerIfIdle);
      };
      stream.on("error", () => res.destroy());
      res.on("finish", () => settle(true));
      res.on("close", () => settle(false));
      stream.pipe(res);
    } catch {
      fail(500, "Error");
    }
  }

  async function ensureLanShareServer(host) {
    if (lanShareServer && lanSharePort > 0 && lanShareHost === host) return lanSharePort;
    if (lanShareServer) {
      try {
        lanShareServer.close();
      } catch {}
      lanShareServer = null;
    }
    return new Promise((resolve, reject) => {
      const srv = http.createServer(handleLanShareRequest);
      srv.maxConnections = LAN_SHARE_MAX_CONNECTIONS;
      srv.headersTimeout = LAN_SHARE_HEADERS_TIMEOUT_MS;
      srv.requestTimeout = LAN_SHARE_HEADERS_TIMEOUT_MS * 3;
      srv.setTimeout(LAN_SHARE_IDLE_TIMEOUT_MS, (socket) => socket.destroy());
      srv.on("error", reject);
      srv.on("clientError", (_err, socket) => socket.destroy());
      srv.listen(0, host, () => {
        const addr = srv.address();
        lanSharePort = addr && typeof addr === "object" ? addr.port : 0;
        lanShareServer = srv;
        lanShareHost = host;
        if (!lanShareSweepTimer) {
          lanShareSweepTimer = setInterval(closeLanShareServerIfIdle, 60 * 1000);
          lanShareSweepTimer.unref();
        }
        resolve(lanSharePort);
      });
    });
  }

  async function startEphemeralLanFileShare(filePath) {
    const stat = lstatRegularFile(filePath);
    if (!stat) {
      broadcast("toast:notify", {
        label: msgLocale(
          "Partage LAN : seuls les fichiers peuvent être partagés (compressez un dossier en ZIP d'abord).",
          "LAN share: only files can be shared (zip a folder first)."
        ),
        icon: "AlertTriangle",
      });
      return { ok: false, error: "NOT_A_FILE" };
    }
    const lanIp = getLocalLanIp();
    if (lanIp === "127.0.0.1") {
      broadcast("toast:notify", {
        label: msgLocale("Partage LAN : aucun réseau local détecté.", "LAN share: no local network found."),
        icon: "AlertTriangle",
      });
      return { ok: false, error: "NO_LAN" };
    }
    // The file is pinned now: its real path (no link left in it) and its id.
    let realPath = "";
    let pinned = null;
    try {
      realPath = fs.realpathSync(filePath);
      pinned = fs.lstatSync(realPath, { bigint: true });
    } catch {}
    if (!pinned || !pinned.isFile()) return { ok: false, error: "NOT_A_FILE" };
    const port = await ensureLanShareServer(lanIp);
    const token = crypto.randomBytes(16).toString("hex");
    lanSharedFiles.set(token, {
      filePath,
      realPath,
      dev: pinned.dev,
      ino: pinned.ino,
      expiresAt: Date.now() + LAN_SHARE_TTL_MS,
      downloads: 0,
    });
    const url = `http://${lanIp}:${port}/dl/${token}/${encodeURIComponent(path.basename(filePath))}`;
    openOverlayTool({
      tool: "qrcode",
      qrText: url,
      qrSubtitle: `${path.basename(filePath)} · Wi-Fi LAN (25 min)`,
    });
    return { ok: true, url };
  }

  return {
    startEphemeralLanFileShare,
    ensureLanShareServer,
    closeLanShareServerIfIdle,
    close,
    getState: () => ({
      active: !!lanShareServer,
      port: lanSharePort,
      host: lanShareHost,
      tokenCount: lanSharedFiles.size,
    }),
  };
}

// ─── Which address is "the LAN" ──────────────────────────────────────────────
// os.networkInterfaces() lists VPN and virtual adapters too, often before the
// real network card (Tailscale first on Windows). The share must bind to the
// local network the phone is on, so:
//  - never loopback, link-local (169.254/16) nor carrier-grade NAT
//    (100.64/10: Tailscale and other mesh VPNs);
//  - private ranges only (10/8, 172.16/12, 192.168/16), physical adapters
//    before virtual ones (Hyper-V, WSL, Docker, VirtualBox, VMware);
//  - never a public address: without a private one, no share.
const VIRTUAL_ADAPTER_RE = /vethernet|hyper-v|wsl|docker|virtualbox|vmware|vboxnet|\bveth|\bbr-|tailscale|zerotier|wireguard|\butun|\bwg\d/i;

function parseIpv4(address) {
  const parts = String(address || "").split(".");
  if (parts.length !== 4) return null;
  const nums = parts.map((p) => (/^\d{1,3}$/.test(p) ? Number(p) : NaN));
  return nums.every((n) => Number.isInteger(n) && n >= 0 && n <= 255) ? nums : null;
}

function isPrivateIpv4(o) {
  return o[0] === 10 || (o[0] === 172 && o[1] >= 16 && o[1] <= 31) || (o[0] === 192 && o[1] === 168);
}

/**
 * Picks the LAN IPv4 address from an os.networkInterfaces() result, or
 * "127.0.0.1" when there is none (the share then refuses to start).
 */
function pickLanIpv4(nets) {
  const candidates = [];
  let order = 0;
  for (const [name, list] of Object.entries(nets || {})) {
    for (const net of Array.isArray(list) ? list : []) {
      if (!net || net.internal) continue;
      if (net.family !== "IPv4" && net.family !== 4) continue;
      const o = parseIpv4(net.address);
      if (!o || !isPrivateIpv4(o)) continue;
      const rank = VIRTUAL_ADAPTER_RE.test(name) ? 1 : 0;
      candidates.push({ address: net.address, rank, order: order++ });
    }
  }
  candidates.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return candidates.length > 0 ? candidates[0].address : "127.0.0.1";
}

module.exports = {
  LAN_SHARE_MAX_DOWNLOAD_MS,
  LAN_SHARE_TTL_MS,
  LAN_SHARE_MAX_DOWNLOADS,
  createLanShareService,
  pickLanIpv4,
};
