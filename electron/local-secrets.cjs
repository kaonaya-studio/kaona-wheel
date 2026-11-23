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
// Electron 45 deprecates the synchronous safeStorage calls; this module uses
// the asynchronous ones (isAsyncEncryptionAvailable, encryptStringAsync,
// decryptStringAsync), which also read data written by the old synchronous
// calls. The synchronous calls remain only as a fallback for a safeStorage
// object that lacks the async methods (tests).
//
// When encryption is unavailable, data is written in clear as before, with
// owner-only permissions where the OS supports them.

const fs = require("node:fs");

const SEALED_MARKER = "kaona-sealed-v1";

async function canEncrypt(safeStorage) {
  try {
    if (!safeStorage) return false;
    const available =
      typeof safeStorage.isAsyncEncryptionAvailable === "function"
        ? await safeStorage.isAsyncEncryptionAvailable()
        : safeStorage.isEncryptionAvailable();
    if (!available) return false;
    if (process.platform === "linux" && typeof safeStorage.getSelectedStorageBackend === "function") {
      const backend = safeStorage.getSelectedStorageBackend();
      if (backend === "basic_text" || backend === "unknown") return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function encryptText(text, safeStorage) {
  return typeof safeStorage.encryptStringAsync === "function"
    ? safeStorage.encryptStringAsync(text)
    : safeStorage.encryptString(text);
}

/** { text, reseal }: reseal is true when Electron asks for re-encryption (key rotated). */
async function decryptText(buf, safeStorage) {
  if (typeof safeStorage.decryptStringAsync === "function") {
    const out = await safeStorage.decryptStringAsync(buf);
    return { text: out.result, reseal: Boolean(out.shouldReEncrypt) };
  }
  return { text: safeStorage.decryptString(buf), reseal: false };
}

/** Serializes `value` for disk: sealed when possible, plain JSON otherwise. */
async function sealJson(value, safeStorage) {
  return sealText(JSON.stringify(value), safeStorage);
}

async function sealText(json, safeStorage) {
  if (!(await canEncrypt(safeStorage))) return json;
  const enc = await encryptText(json, safeStorage);
  return JSON.stringify({ [SEALED_MARKER]: enc.toString("base64") });
}

/**
 * Reads what sealJson wrote, and also legacy plain JSON files (migration).
 * Returns { value, sealed, needsRewrite } or null when the file cannot be read
 * or decrypted. needsRewrite: clear-text file, or Electron asked to re-encrypt.
 */
async function openJson(raw, safeStorage) {
  let parsed;
  try {
    parsed = JSON.parse(String(raw));
  } catch {
    return null;
  }
  if (parsed && typeof parsed === "object" && !Array.isArray(parsed) && typeof parsed[SEALED_MARKER] === "string") {
    try {
      if (!(await canEncrypt(safeStorage))) return null;
      const { text, reseal } = await decryptText(Buffer.from(parsed[SEALED_MARKER], "base64"), safeStorage);
      return { value: JSON.parse(text), sealed: true, needsRewrite: reseal };
    } catch {
      return null;
    }
  }
  return { value: parsed, sealed: false, needsRewrite: true };
}

// Writes are asynchronous now, so they are queued per file: the last value
// asked for is always the one left on disk, and a deletion queued after a
// write is never undone by that write finishing late.
const DELETE = Symbol("delete");
const writeQueues = new Map(); // filePath -> { next, hasNext, running }

async function drainQueue(filePath, q, safeStorage) {
  try {
    while (q.hasNext) {
      const next = q.next;
      q.hasNext = false;
      q.next = null;
      try {
        if (next === DELETE) {
          if (fs.existsSync(filePath)) fs.unlinkSync(filePath);
        } else {
          fs.writeFileSync(filePath, await sealText(next, safeStorage), { encoding: "utf8", mode: 0o600 });
        }
      } catch {}
    }
  } finally {
    q.running = null;
    writeQueues.delete(filePath);
  }
}

function enqueue(filePath, next, safeStorage) {
  let q = writeQueues.get(filePath);
  if (!q) {
    q = { next: null, hasNext: false, running: null };
    writeQueues.set(filePath, q);
  }
  q.next = next;
  q.hasNext = true;
  if (!q.running) q.running = drainQueue(filePath, q, safeStorage);
  return q.running;
}

/** Queues an encrypted write. The value is serialized now, so later mutations do not leak in. */
function writeSealedJsonFile(filePath, value, safeStorage) {
  return enqueue(filePath, JSON.stringify(value), safeStorage);
}

/** Queues a deletion, ordered after any pending write of the same file. */
function deleteSealedJsonFile(filePath) {
  return enqueue(filePath, DELETE, null);
}

/** Resolves once every queued write has reached the disk (used before quitting). */
function flushPendingWrites() {
  return Promise.all(Array.from(writeQueues.values(), (q) => q.running).filter(Boolean)).then(() => undefined);
}

function hasPendingWrites() {
  return writeQueues.size > 0;
}

/** null when absent or unreadable; { value, sealed, needsRewrite } otherwise. */
async function readSealedJsonFile(filePath, safeStorage) {
  let raw;
  try {
    if (!fs.existsSync(filePath)) return null;
    raw = fs.readFileSync(filePath, "utf8");
  } catch {
    return null;
  }
  return openJson(raw, safeStorage);
}

const SEALED_BYTES_MAGIC = Buffer.from("KWSEAL1\n", "utf8");

function isSealedBytes(buf) {
  return (
    Buffer.isBuffer(buf) &&
    buf.length >= SEALED_BYTES_MAGIC.length &&
    buf.subarray(0, SEALED_BYTES_MAGIC.length).equals(SEALED_BYTES_MAGIC)
  );
}

/** Binary variant for clipboard images: magic header + encrypted base64 payload. */
async function sealBytes(buf, safeStorage) {
  if (!(await canEncrypt(safeStorage))) return buf;
  const enc = await encryptText(buf.toString("base64"), safeStorage);
  return Buffer.concat([SEALED_BYTES_MAGIC, enc]);
}

async function openBytes(buf, safeStorage) {
  if (!Buffer.isBuffer(buf)) return null;
  if (!isSealedBytes(buf)) return buf; // legacy clear PNG
  try {
    if (!(await canEncrypt(safeStorage))) return null;
    const { text } = await decryptText(buf.subarray(SEALED_BYTES_MAGIC.length), safeStorage);
    return Buffer.from(text, "base64");
  } catch {
    return null;
  }
}

module.exports = {
  canEncrypt,
  sealJson,
  openJson,
  writeSealedJsonFile,
  deleteSealedJsonFile,
  readSealedJsonFile,
  flushPendingWrites,
  hasPendingWrites,
  isSealedBytes,
  sealBytes,
  openBytes,
};
