// Encrypted-at-rest JSON files (Kaona ID session, clipboard history, clipboard images).
//
// Uses Electron's safeStorage, injected by the caller so this module stays
// loadable from scripts/check.mts. What it protects, per Electron's own docs:
//  - Windows (DPAPI): other user accounts of the machine, offline copies of the
//    disk and backups. NOT other programs running under the same account.
//  - macOS (Keychain): other programs, unless the user allows them access.
//  - Linux: only with a real secret store (GNOME Keyring, KWallet). The
//    "basic_text" fallback uses a fixed key, so it is treated as unavailable.
//
// When encryption is unavailable, data is written in clear as before, with
// owner-only permissions where the OS supports them.

const fs = require("node:fs");

const SEALED_MARKER = "kaona-sealed-v1";

function canEncrypt(safeStorage) {
  try {
    if (!safeStorage || !safeStorage.isEncryptionAvailable()) return false;
    if (process.platform === "linux" && typeof safeStorage.getSelectedStorageBackend === "function") {
      const backend = safeStorage.getSelectedStorageBackend();
      if (backend === "basic_text" || backend === "unknown") return false;
    }
    return true;
  } catch {
    return false;
  }
}

/** Serializes `value` for disk: sealed when possible, plain JSON otherwise. */
function sealJson(value, safeStorage) {
  const json = JSON.stringify(value);
  if (!canEncrypt(safeStorage)) return json;
  const enc = safeStorage.encryptString(json);
  return JSON.stringify({ [SEALED_MARKER]: enc.toString("base64") });
}

/**
 * Reads what sealJson wrote, and also legacy plain JSON files (migration).
 * Returns { value, sealed } or null when the file cannot be read or decrypted.
 */
function openJson(raw, safeStorage) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    return null;
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed[SEALED_MARKER] === "string") {
    try {
      if (!canEncrypt(safeStorage)) return null;
      const json = safeStorage.decryptString(Buffer.from(parsed[SEALED_MARKER], "base64"));
      return { value: JSON.parse(json), sealed: true };
    } catch {
      return null;
    }
  }
  return { value: parsed, sealed: false };
}

function writeSealedJsonFile(filePath, value, safeStorage) {
  fs.writeFileSync(filePath, sealJson(value, safeStorage), { encoding: "utf8", mode: 0o600 });
}

/** null when absent or unreadable; { value, sealed } otherwise. */
function readSealedJsonFile(filePath, safeStorage) {
  try {
    if (!fs.existsSync(filePath)) return null;
    return openJson(fs.readFileSync(filePath, "utf8"), safeStorage);
  } catch {
    return null;
  }
}

const SEALED_BYTES_MAGIC = Buffer.from("KWSEAL1\n", "utf8");

/** Binary variant for clipboard images: magic header + encrypted base64 payload. */
function sealBytes(buf, safeStorage) {
  if (!canEncrypt(safeStorage)) return buf;
  const enc = safeStorage.encryptString(buf.toString("base64"));
  return Buffer.concat([SEALED_BYTES_MAGIC, enc]);
}

function openBytes(buf, safeStorage) {
  if (!Buffer.isBuffer(buf)) return null;
  if (buf.length < SEALED_BYTES_MAGIC.length || !buf.subarray(0, SEALED_BYTES_MAGIC.length).equals(SEALED_BYTES_MAGIC)) {
    return buf; // legacy clear PNG
  }
  try {
    if (!canEncrypt(safeStorage)) return null;
    return Buffer.from(safeStorage.decryptString(buf.subarray(SEALED_BYTES_MAGIC.length)), "base64");
  } catch {
    return null;
  }
}

module.exports = {
  canEncrypt,
  sealJson,
  openJson,
  writeSealedJsonFile,
  readSealedJsonFile,
  sealBytes,
  openBytes,
};
