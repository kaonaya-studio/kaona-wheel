// Client of Kaona Capture's local bridge (http://127.0.0.1:18769).
//
// Since Kaona Capture 1.7.5 (bridge-auth.cjs on its side), every route except
// GET /api/health requires a 32-byte token, sent as `X-Kaona-Token`. Capture
// writes it, for the current user only, to:
//   Windows  %APPDATA%\Kaona Shared\capture-bridge.json
//   macOS    ~/Library/Application Support/Kaona Shared/capture-bridge.json
//   Linux    $XDG_DATA_HOME (or ~/.local/share)/Kaona Shared/capture-bridge.json
// as { app, port, token }. The token only ever goes to 127.0.0.1 and is never logged.
//
// The token proves to Capture that the caller is a suite app. The reverse is
// checked too: any program can listen on the port while Capture is closed, so
// before the token is sent, the server must prove it knows it.
//   1. Wheel: GET /api/health with `X-Kaona-Challenge: <64 hex, random>`,
//      and no token.
//   2. Capture: answers with `X-Kaona-Proof: <hex HMAC-SHA256>`, keyed with
//      the token (its 64 hex characters, as ASCII), over
//      "kaona-capture-bridge/v1:" + challenge.
//   3. Only a matching proof lets the request itself (with the token) go out.
// A server that cannot prove it is treated as absent: callers fall back to
// their disk scan or to launching Capture. Without capture-bridge.json,
// nothing is sent at all.
//
// Counter-audit of 2026-12-03, bridge side of Wheel:
//   P2-5  the proof and the request with the token travel on ONE connection:
//         the agent of an exchange may open a single socket, so the token is
//         only ever written on the socket that proved it. If that socket closed
//         in between, the proof is asked again on a new one (once), never skipped.
//   P2-6  the token never goes in a URL: only "/api/..." paths with no
//         token-like query parameter and without the token in them are sent.
//   P2-7  Capture may issue a new token at every start: a refused proof or a
//         401 always rereads the file (even when its date looks unchanged).
// Still open on Capture's side (kaona-capture): dropping the `?token=`
// fallback (P2-6), a new token at every start (P2-7), and signing each request
// instead of sending the token (the lasting fix for a relay, P2-5).

const nodeCrypto = require("node:crypto");
const nodeFs = require("node:fs");
const nodeHttp = require("node:http");
const nodeOs = require("node:os");
const path = require("node:path");

const DEFAULT_CAPTURE_PORT = 18769;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const PROOF_CONTEXT = "kaona-capture-bridge/v1:";
const PROOF_RE = /^[a-f0-9]{64}$/;
const CONNECTION_CHANGED = "capture_bridge_connection_changed";

/**
 * P2-6: a path Wheel may send to the bridge. Relative "/api/..." path only, no
 * query parameter whose name looks like a token, and never the token itself.
 */
function isSafeBridgePath(urlPath, token = "") {
  const p = String(urlPath || "");
  if (!/^\/api\/[A-Za-z0-9/_\-.]*(?:\?[^#\s]*)?$/.test(p) || p.includes("..")) return false;
  if (token && p.toLowerCase().includes(String(token).toLowerCase())) return false;
  let parsed;
  try {
    parsed = new URL(p, "http://127.0.0.1");
  } catch {
    return false;
  }
  for (const key of parsed.searchParams.keys()) {
    if (/token|auth|key|secret|proof|challenge/i.test(key)) return false;
  }
  return true;
}

/**
 * P2-5: an agent that keeps one socket alive and refuses to open a second
 * one. The proof and the request of an exchange share it, so the token is
 * only written on the connection that proved it knows the token.
 */
function createSingleConnectionAgent(http) {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1, maxFreeSockets: 1 });
  const openConnection = agent.createConnection;
  agent.connectionsOpened = 0;
  agent.connectionChanged = false;
  agent.createConnection = function createConnection(options, cb) {
    agent.connectionsOpened += 1;
    if (agent.connectionsOpened > 1) {
      agent.connectionChanged = true;
      const err = new Error(CONNECTION_CHANGED);
      err.code = CONNECTION_CHANGED;
      if (typeof cb === "function") cb(err);
      return undefined;
    }
    return openConnection.call(agent, options, cb);
  };
  return agent;
}

/** What Capture must answer to `challenge`: hex HMAC-SHA256(token, context + challenge). */
function computeBridgeProof(token, challenge) {
  return nodeCrypto.createHmac("sha256", String(token)).update(PROOF_CONTEXT + String(challenge)).digest("hex");
}

/** Constant-time check of the `X-Kaona-Proof` header against the expected proof. */
function bridgeProofMatches(given, token, challenge) {
  const g = String(Array.isArray(given) ? given[0] : given || "").trim().toLowerCase();
  if (!PROOF_RE.test(g) || !TOKEN_RE.test(String(token || ""))) return false;
  const a = Buffer.from(g, "utf8");
  const b = Buffer.from(computeBridgeProof(token, challenge), "utf8");
  return a.length === b.length && nodeCrypto.timingSafeEqual(a, b);
}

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
 * @param {object} [opts.fs] @param {object} [opts.http] @param {(bytes: number) => string} [opts.randomHex]  for tests
 */
function createCaptureBridgeClient(opts = {}) {
  const fs = opts.fs || nodeFs;
  const http = opts.http || nodeHttp;
  const infoPath = opts.infoPath || captureBridgeInfoPath(resolveKaonaSharedRoot());
  const portOverride = Number(opts.portOverride) || 0;
  const randomHex = opts.randomHex || ((n) => nodeCrypto.randomBytes(n).toString("hex"));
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

  function portFor(info) {
    return portOverride || (info && info.port) || DEFAULT_CAPTURE_PORT;
  }

  function send(method, urlPath, payload, timeoutMs, port, extraHeaders, agent) {
    return new Promise((resolve) => {
      const headers = { ...(extraHeaders || {}) };
      if (payload) {
        headers["Content-Type"] = "application/json";
        headers["Content-Length"] = Buffer.byteLength(payload);
      }
      const req = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: urlPath,
          method,
          timeout: timeoutMs,
          headers,
          agent,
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
            resolve({ status: res.statusCode, headers: res.headers || {}, body });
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
   * Asks the server on the port to prove it knows `info.token`, without
   * sending the token. "ok", "unverified" (something answered, without a
   * valid proof) or "unreachable".
   */
  async function verifyServer(info, timeoutMs, agent) {
    const challenge = randomHex(32);
    const res = await send(
      "GET",
      "/api/health",
      null,
      timeoutMs,
      portFor(info),
      { "X-Kaona-Challenge": challenge },
      agent
    );
    if (!res) return "unreachable";
    return bridgeProofMatches(res.headers["x-kaona-proof"], info.token, challenge) ? "ok" : "unverified";
  }

  /**
   * One authenticated exchange: the proof first, then the request with the
   * token, both on the same connection (P2-5). When the proven connection
   * closed before the request could use it, nothing was sent with the token:
   * the proof is asked again on a new connection, once.
   */
  async function attempt(method, urlPath, payload, timeoutMs, info) {
    for (let tries = 0; tries < 2; tries++) {
      const agent = createSingleConnectionAgent(http);
      try {
        const verdict = await verifyServer(info, timeoutMs, agent);
        if (verdict !== "ok") return { verdict };
        const res = await send(
          method,
          urlPath,
          payload,
          timeoutMs,
          portFor(info),
          { "X-Kaona-Token": info.token },
          agent
        );
        if (res) return { verdict, res };
        if (!agent.connectionChanged) return { verdict: "unreachable" };
      } finally {
        agent.destroy();
      }
    }
    return { verdict: "unreachable" };
  }

  /**
   * JSON request to the bridge. Resolves the parsed body, { ok: false } on a
   * refusal, or null when Capture is not reachable or cannot prove it is
   * Capture (callers then fall back to launching the app).
   */
  async function request(method, urlPath, bodyObj = null, timeoutMs = 450) {
    const payload = bodyObj ? JSON.stringify(bodyObj) : null;
    const info = readInfo();
    // No shared file: Capture never ran for this user, nothing to talk to.
    if (!info) return null;
    // P2-6: the token only ever travels in the X-Kaona-Token header.
    if (!isSafeBridgePath(urlPath, info.token)) return { ok: false, error: "capture_bridge_bad_path" };
    let out = await attempt(method, urlPath, payload, timeoutMs, info);
    // P2-7: Capture may have restarted with a new token or port. Reread the
    // file even if its date did not change, and retry once with what it says.
    if (out.verdict === "unverified" || (out.res && out.res.status === 401)) {
      const fresh = readInfo(true);
      if (fresh && (fresh.token !== info.token || fresh.port !== info.port)) {
        if (!isSafeBridgePath(urlPath, fresh.token)) return { ok: false, error: "capture_bridge_bad_path" };
        out = await attempt(method, urlPath, payload, timeoutMs, fresh);
      }
    }
    if (!out.res) return null;
    if (out.res.status === 401) return { ok: false, error: "capture_bridge_unauthorized" };
    return out.res.body;
  }

  return { request, readInfo, infoPath };
}

module.exports = {
  DEFAULT_CAPTURE_PORT,
  resolveKaonaSharedRoot,
  captureBridgeInfoPath,
  parseBridgeInfo,
  computeBridgeProof,
  bridgeProofMatches,
  isSafeBridgePath,
  createSingleConnectionAgent,
  createCaptureBridgeClient,
};
