const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");
const crypto = require("node:crypto");

// LAN share: one HTTP server bound to the LAN address only (not 0.0.0.0, so
// not on a VPN or other interfaces), links valid 25 minutes and for a few
// completed downloads, server closed as soon as no link is left.
const LAN_SHARE_TTL_MS = 25 * 60 * 1000;
const LAN_SHARE_MAX_DOWNLOADS = 3;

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
      let stat = null;
      try {
        stat = entry ? fs.statSync(entry.filePath) : null;
      } catch {}
      if (
        !entry ||
        entry.expiresAt < Date.now() ||
        entry.downloads >= LAN_SHARE_MAX_DOWNLOADS ||
        !stat ||
        !stat.isFile()
      ) {
        lanSharedFiles.delete(parts[1]);
        setImmediate(closeLanShareServerIfIdle);
        return fail(410, "Link expired");
      }
      res.writeHead(200, {
        "Content-Type": "application/octet-stream",
        "Content-Length": stat.size,
        "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(entry.filePath))}`,
        "Cache-Control": "no-store",
      });
      if (req.method === "HEAD") return res.end();
      const stream = fs.createReadStream(entry.filePath);
      stream.on("error", () => res.destroy());
      res.on("finish", () => {
        // Only a download sent in full counts (phones often probe or resume first).
        entry.downloads += 1;
        setImmediate(closeLanShareServerIfIdle);
      });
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
    let stat = null;
    try {
      stat = fs.statSync(filePath);
    } catch {}
    if (!stat || !stat.isFile()) {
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
    const port = await ensureLanShareServer(lanIp);
    const token = crypto.randomBytes(16).toString("hex");
    lanSharedFiles.set(token, {
      filePath,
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
//  - private ranges (10/8, 172.16/12, 192.168/16) first, physical adapters
//    before virtual ones (Hyper-V, WSL, Docker, VirtualBox, VMware);
//  - anything else only when nothing better exists (behaviour unchanged).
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

/** Carrier-grade NAT 100.64.0.0/10 (second octet 64 to 127): Tailscale, mesh VPNs. */
function isCgnatIpv4(o) {
  return o[0] === 100 && o[1] >= 64 && o[1] <= 127;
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
      if (!o || o[0] === 127 || o[0] === 0 || (o[0] === 169 && o[1] === 254) || isCgnatIpv4(o)) continue;
      const rank = (isPrivateIpv4(o) ? 0 : 2) + (VIRTUAL_ADAPTER_RE.test(name) ? 1 : 0);
      candidates.push({ address: net.address, rank, order: order++ });
    }
  }
  candidates.sort((a, b) => a.rank - b.rank || a.order - b.order);
  return candidates.length > 0 ? candidates[0].address : "127.0.0.1";
}

module.exports = {
  LAN_SHARE_TTL_MS,
  LAN_SHARE_MAX_DOWNLOADS,
  createLanShareService,
  pickLanIpv4,
};
