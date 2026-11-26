// Ed25519 signature of Kaona Wheel updates, on top of the SHA-256 of the manifest.
//
// Why: the manifest (version, URL, SHA-256) comes from kaona-api, relayed by
// Kaona Studio. Whoever controls either server could point every Wheel at a
// file of their choice with its matching SHA-256. A signature made offline with
// a private key that never sits on those servers closes that gap (securite.json,
// "Update download checked only by SHA-256 from the same manifest", P1).
//
// Format (same scheme as Kaona Frame's v2 signatures, scripts/sign-update.mjs):
//   <installer>.sig, next to the installer in kaona-api: one line, 128 hex chars,
//   the Ed25519 signature of
//     kaona-wheel-update:v2:version:<x.y.z>:sha256:<sha-256 hex of the installer>
//   The app id stops a package signed for another Kaona app (if the suite shares
//   one key) from passing as a Wheel update; the version stops an older signed
//   installer from being replayed as a new one.
//
// Until UPDATE_PUBLIC_KEY_HEX holds a key, the check is off and the updater keeps
// today's behaviour (SHA-256 from the manifest only). Once it is set, a missing,
// malformed or wrong signature refuses the update: there is no fallback.

const crypto = require("node:crypto");

// Raw 32-byte Ed25519 public key, 64 hex chars. Empty: signature check not enabled yet.
// The key pair is to be decided at suite level (one Kaona key, or one per app):
// see kaona-os docs/kaona-studio/INBOX.md.
const UPDATE_PUBLIC_KEY_HEX = "";

const SIGNED_MESSAGE_PREFIX = "kaona-wheel-update:v2";
const RELEASE_VERSION_RE = /^\d{1,6}\.\d{1,6}\.\d{1,6}$/;
const SHA256_RE = /^[a-f0-9]{64}$/;
const SIGNATURE_RE = /^[a-f0-9]{128}$/;
const KEY_RE = /^[a-f0-9]{64}$/;
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const MAX_SIGNATURE_BYTES = 1024;

function signedMessage(version, sha256Hex) {
  const v = String(version || "");
  const sha = String(sha256Hex || "").toLowerCase();
  if (!RELEASE_VERSION_RE.test(v)) throw new Error(`invalid release version: ${v}`);
  if (!SHA256_RE.test(sha)) throw new Error("invalid sha256");
  return Buffer.from(`${SIGNED_MESSAGE_PREFIX}:version:${v}:sha256:${sha}`, "utf8");
}

function publicKeyFromHex(hex) {
  const clean = String(hex || "").trim().toLowerCase();
  if (!KEY_RE.test(clean)) return null;
  return crypto.createPublicKey({
    key: Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(clean, "hex")]),
    format: "der",
    type: "spki",
  });
}

/** Content of a .sig file: one line of 128 hex chars (trailing newline allowed). */
function parseSignatureText(text) {
  const clean = String(text || "").trim().toLowerCase();
  return SIGNATURE_RE.test(clean) ? clean : null;
}

/** True only for a valid signature of exactly this version and this SHA-256. */
function verifyUpdateSignature({ publicKeyHex, version, sha256, signatureHex }) {
  try {
    const key = publicKeyFromHex(publicKeyHex);
    const sig = parseSignatureText(signatureHex);
    if (!key || !sig) return false;
    return crypto.verify(null, signedMessage(version, sha256), key, Buffer.from(sig, "hex"));
  } catch {
    return false;
  }
}

function isSignatureCheckEnabled(publicKeyHex = UPDATE_PUBLIC_KEY_HEX) {
  return KEY_RE.test(String(publicKeyHex || "").trim().toLowerCase());
}

/** Where the signature of an installer is published: same URL, ".sig" appended to the path. */
function signatureUrlFor(installerUrl) {
  const u = new URL(installerUrl);
  u.pathname = `${u.pathname}.sig`;
  u.search = "";
  u.hash = "";
  return u.toString();
}

module.exports = {
  UPDATE_PUBLIC_KEY_HEX,
  SIGNED_MESSAGE_PREFIX,
  MAX_SIGNATURE_BYTES,
  signedMessage,
  publicKeyFromHex,
  parseSignatureText,
  verifyUpdateSignature,
  isSignatureCheckEnabled,
  signatureUrlFor,
};
