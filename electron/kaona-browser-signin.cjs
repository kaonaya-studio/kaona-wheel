// "Sign in with your browser" (Kaona ID), Wheel side.
//
// Device-code flow: Wheel asks kaona-api for a code, opens Kaona ID's approval
// page in the default browser, then polls until the person approves there. No
// local port and no kaona:// callback. The poll token does the job of the state
// and PKCE verifier of a redirect flow: a secret only this process holds, never
// written to disk, never put in a URL, never sent to a window. The code that is
// shown (and put in the URL fragment) gives no access by itself.
//
// Everything outside (network, browser, timers) is injected, so this module is
// tested without Electron and without a server.

const APP_ID = "kaona-wheel";
const { getServices } = require("./services.cjs");
const APPROVE_PAGE = getServices().idApprovePage;
// kaona-api's alphabet (src/pairing.js): eight letters and digits that do not look alike.
const CODE_RE = /^[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}-?[ABCDEFGHJKLMNPQRSTUVWXYZ23456789]{4}$/;
const POLL_TOKEN_RE = /^[A-Za-z0-9_-]{16,200}$/;
// A code lives five minutes on the server. Counted from here: the server's
// absolute time is not compared with this computer's clock.
const CODE_TTL_MS = 5 * 60 * 1000;

/** The page only exists in English and French. The code stays in the fragment, out of server logs. */
function approvalUrl(code, locale, page = APPROVE_PAGE) {
  if (!page) return "";
  const lang = locale === "fr" ? "?lang=fr" : "";
  return `https://${page}${lang}#code=${code}`;
}

/**
 * @param {object} deps
 * @param {(method: string, route: string, body: object) => Promise<any>} deps.request  kaona-api, errors carry .status
 * @param {(url: string) => Promise<unknown>} deps.openExternal  default browser
 * @param {() => string} deps.deviceName
 * @param {(session: {token: string, user: object, expiresAt?: number}) => Promise<void> | void} deps.onSession
 * @param {(token: string) => Promise<unknown>} deps.revoke  closes a session on the server
 * @param {() => void} deps.onChange
 */
function createBrowserSignIn({
  request,
  openExternal,
  deviceName,
  onSession,
  revoke,
  onChange,
  now = Date.now,
  setTimer = setTimeout,
  clearTimer = clearTimeout,
}) {
  // The attempt under way. Every answer that arrives for another one (cancelled,
  // replaced, signed out meanwhile) is dropped, and its session closed.
  let current = null;
  // "unavailable" | "rate_limited" | "expired" | "failed": translated by the window.
  let error = null;

  function getState() {
    return {
      browserSignIn:
        current && current.code
          ? { code: current.code, page: APPROVE_PAGE, browserOpened: current.browserOpened }
          : null,
      browserSignInError: error,
    };
  }

  function drop() {
    if (current && current.timer) clearTimer(current.timer);
    current = null;
  }

  function fail(reason) {
    drop();
    error = reason;
    onChange();
    return { ok: false, error: reason };
  }

  /** The server has no cancel route: unpolled, the code just expires and no session is ever opened. */
  function cancel() {
    const changed = Boolean(current || error);
    drop();
    error = null;
    if (changed) onChange();
    return { ok: true };
  }

  async function openPage(attempt) {
    let opened = false;
    try {
      await openExternal(attempt.url);
      opened = true;
    } catch {}
    if (current !== attempt) return;
    attempt.browserOpened = opened;
    onChange();
  }

  function schedule(attempt, delayMs) {
    attempt.timer = setTimer(() => poll(attempt).catch(() => {}), delayMs);
    if (attempt.timer && typeof attempt.timer.unref === "function") attempt.timer.unref();
  }

  async function poll(attempt) {
    if (current !== attempt) return;
    if (now() >= attempt.deadline) {
      fail("expired");
      return;
    }
    let res;
    try {
      res = await request("POST", "/v1/auth/device-code/poll", { pollToken: attempt.pollToken });
    } catch (err) {
      if (current !== attempt) return;
      // Only an unknown or used code ends the wait; a timeout, a 429 or a
      // server restarting does not.
      if (err && (err.status === 404 || err.status === 410)) {
        fail("expired");
        return;
      }
      schedule(attempt, err && err.status === 429 ? attempt.intervalMs * 5 : attempt.intervalMs);
      return;
    }
    const token = res && typeof res.token === "string" ? res.token : "";
    if (current !== attempt) {
      // Cancelled while this request was in flight: nobody will use that session.
      if (token) await revoke(token);
      return;
    }
    if (res && res.pending) {
      schedule(attempt, attempt.intervalMs);
      return;
    }
    if (!token || !res.user) {
      if (token) await revoke(token);
      fail("failed");
      return;
    }
    drop();
    error = null;
    await onSession(res);
  }

  async function start(locale) {
    drop();
    error = null;
    const attempt = { code: null, pollToken: null, url: null, browserOpened: null, timer: null };
    current = attempt;
    onChange();
    // No approval page configured: no code is requested at all.
    if (!APPROVE_PAGE) return fail("unavailable");

    let res;
    try {
      res = await request("POST", "/v1/auth/device-code", { device: deviceName(), app: APP_ID });
    } catch (err) {
      if (current !== attempt) return { ok: false };
      return fail(err && err.status === 429 ? "rate_limited" : "unavailable");
    }
    if (current !== attempt) return { ok: false };

    const code = res && typeof res.code === "string" ? res.code.toUpperCase() : "";
    const pollToken = res && typeof res.pollToken === "string" ? res.pollToken : "";
    // Checked before it goes into a URL handed to the system.
    if (!CODE_RE.test(code) || !POLL_TOKEN_RE.test(pollToken)) return fail("unavailable");

    attempt.code = code;
    attempt.pollToken = pollToken;
    attempt.url = approvalUrl(code, locale);
    attempt.deadline = now() + CODE_TTL_MS;
    attempt.intervalMs = Math.min(10, Math.max(2, Number(res.interval) || 3)) * 1000;
    schedule(attempt, attempt.intervalMs);
    onChange();
    // No default browser: the code and the page stay on screen, to type by hand.
    await openPage(attempt);
    return { ok: true };
  }

  async function reopen() {
    const attempt = current;
    if (!attempt || !attempt.url) return { ok: false };
    await openPage(attempt);
    return { ok: Boolean(attempt.browserOpened) };
  }

  return { start, cancel, reopen, getState };
}

module.exports = {
  APP_ID,
  APPROVE_PAGE,
  CODE_TTL_MS,
  approvalUrl,
  createBrowserSignIn,
};
