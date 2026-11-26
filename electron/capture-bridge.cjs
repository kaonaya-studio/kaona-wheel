// Client of Kaona Capture's local bridge (http://127.0.0.1:18769).
//
// Since Kaona Capture 1.7.5 (bridge-auth.cjs on its side), every route except
// GET /api/health requires a 32-byte token, sent as `X-Kaona-Token`. Capture
// writes it, for the current user only, to:
//   Windows  %APPDATA%\Kaona Shared\capture-bridge.json
//   macOS    ~/Library/Application Support/Kaona Shared/capture-bridge.json
//   Linux    $XDG_DATA_HOME (or ~/.local/share)/Kaona Shared/capture-bridge.json
// as { app, port, token }. The token only ever goes to 127.0.0.1 and is never logged.

const nodeFs = require("node:fs");
const nodeHttp = require("node:http");
const nodeOs = require("node:os");
const path = require("node:path");

const DEFAULT_CAPTURE_PORT = 18769;
const TOKEN_RE = /^[a-f0-9]{64}$/;

/** Same rule as Kaona Capture (kaona-clipboard.cjs, resolveKaonaSharedRoot). */
function resolveKaonaSharedRoot(platform = process.platform, env = process.env, home = nodeOs.homedir()) {
  if (platform === "win32") return env.APPDATA || path.join(home, "AppData", "Roaming");
  if (platform === "darwin") return path.join(home, "Library", "Application Support");
  if (platform === "linux") return env.XDG_DATA_HOME || path.join(home, ".local", "share");
  return nodeOs.tmpdir();
}

function captureBridgeInfoPath(sharedRoot) {
  return path.join(sharedRoot, "Kaona Shared", "capture-bridge.json");
}

/** { port, token } from the file, or null when absent or malformed. */
function parseBridgeInfo(raw) {
  try {
    const parsed = JSON.parse(String(raw));
    const token = String((parsed && parsed.token) || "");
    if (!TOKEN_RE.test(token)) return null;
    const port = Number(parsed.port);
    return { token, port: Number.isInteger(port) && port > 0 && port < 65536 ? port : null };
  } catch {
    return null;
  }
}

/**
 * @param {object} [opts]
 * @param {string} [opts.infoPath]  defaults to the shared file of the current user
 * @param {number} [opts.portOverride]  KAONA_CAPTURE_PORT, wins over the file
 * @param {object} [opts.fs] @param {object} [opts.http]  for tests
 */
function createCaptureBridgeClient(opts = {}) {
  const fs = opts.fs || nodeFs;
  const http = opts.http || nodeHttp;
  const infoPath = opts.infoPath || captureBridgeInfoPath(resolveKaonaSharedRoot());
  const portOverride = Number(opts.portOverride) || 0;
  let cache = { mtimeMs: -1, info: null };

  /** Rereads the file only when it changed (Capture rewrites it on restart). */
  function readInfo(force = false) {
    try {
      const st = fs.statSync(infoPath);
      if (!force && st.mtimeMs === cache.mtimeMs) return cache.info;
      cache = { mtimeMs: st.mtimeMs, info: parseBridgeInfo(fs.readFileSync(infoPath, "utf8")) };
    } catch {
      cache = { mtimeMs: -1, info: null };
    }
    return cache.info;
  }

  function send(method, urlPath, payload, timeoutMs, info) {
    return new Promise((resolve) => {
      const headers = {};
      if (payload) {
        headers["Content-Type"] = "application/json";
        headers["Content-Length"] = Buffer.byteLength(payload);
      }
      if (info && info.token) headers["X-Kaona-Token"] = info.token;
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port: portOverride || (info && info.port) || DEFAULT_CAPTURE_PORT,
          path: urlPath,
          method,
          timeout: timeoutMs,
          headers,
        },
        (res) => {
          let raw = "";
          res.setEncoding("utf8");
          res.on("data", (c) => {
            if (raw.length < 65536) raw += c;
          });
          res.on("end", () => {
            let body;
            try {
              body = JSON.parse(raw);
            } catch {
              body = { ok: res.statusCode === 200 };
            }
            resolve({ status: res.statusCode, body });
          });
        }
      );
      req.on("timeout", () => {
        req.destroy();
        resolve(null);
      });
      req.on("error", () => resolve(null));
      if (payload) req.write(payload);
      req.end();
    });
  }

  /**
   * JSON request to the bridge. Resolves the parsed body, { ok: false } on a
   * refusal, or null when Capture is not reachable (callers then fall back to
   * launching the app).
   */
  async function request(method, urlPath, bodyObj = null, timeoutMs = 450) {
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const info = readInfo();
    let res = await send(method, urlPath, payload, timeoutMs, info);
    // 401: Capture may have restarted with a new token; reread once and retry.
    if (res && res.status === 401) {
      const fresh = readInfo(true);
      if (fresh && (!info || fresh.token !== info.token || fresh.port !== info.port)) {
        res = await send(method, urlPath, payload, timeoutMs, fresh);
      }
    }
    if (!res) return null;
    if (res.status === 401) return { ok: false, error: "capture_bridge_unauthorized" };
    return res.body;
  }

  return { request, readInfo, infoPath };
}

module.exports = {
  DEFAULT_CAPTURE_PORT,
  resolveKaonaSharedRoot,
  captureBridgeInfoPath,
  parseBridgeInfo,
  createCaptureBridgeClient,
};
