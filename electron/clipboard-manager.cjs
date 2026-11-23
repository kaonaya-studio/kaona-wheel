const fs = require("node:fs");

// Unpinned clipboard entries are forgotten after this long; pinned ones stay.
const CLIPBOARD_RETENTION_MS = 24 * 60 * 60 * 1000;

function dropExpiredClipboardItems(items, nowMs = Date.now()) {
  if (!Array.isArray(items)) return [];
  const cutoff = nowMs - CLIPBOARD_RETENTION_MS;
  return items.filter((it) => {
    if (!it || typeof it !== "object") return false;
    if (it.pinned) return true;
    const at = Date.parse(it.copiedAt || "");
    return Number.isFinite(at) && at >= cutoff;
  });
}

function createClipboardStore({ getClipboardPath, localSecrets, safeStorage, nativeImage }) {
  async function loadClipboardHistory() {
    // Encrypted with safeStorage when available (see local-secrets.cjs); a
    // legacy clear-text file is read once and rewritten encrypted.
    const read = await localSecrets.readSealedJsonFile(getClipboardPath(), safeStorage);
    if (!read || !Array.isArray(read.value)) return { items: [], rewrite: false };
    const items = dropExpiredClipboardItems(read.value.slice(0, 60));
    return { items, rewrite: read.needsRewrite || items.length !== read.value.length };
  }

  function persistClipboardHistory(items, clipboardHistoryLoaded) {
    if (!clipboardHistoryLoaded) return;
    try {
      localSecrets.writeSealedJsonFile(getClipboardPath(), items.slice(0, 60), safeStorage);
    } catch {}
  }

  /** Full-resolution clipboard images are stored encrypted too (sealed bytes, .png name kept). */
  async function readClipboardImageFile(imagePath) {
    try {
      const bytes = await localSecrets.openBytes(fs.readFileSync(imagePath), safeStorage);
      if (!bytes) return null;
      const img = nativeImage.createFromBuffer(bytes);
      return img && !img.isEmpty() ? img : null;
    } catch {
      return null;
    }
  }

  async function sealLegacyClipboardImages(items) {
    if (!(await localSecrets.canEncrypt(safeStorage))) return;
    for (const it of items) {
      if (!it || !it.imagePath) continue;
      try {
        const raw = fs.readFileSync(it.imagePath);
        if (!localSecrets.isSealedBytes(raw)) {
          fs.writeFileSync(it.imagePath, await localSecrets.sealBytes(raw, safeStorage), { mode: 0o600 });
        }
      } catch {}
    }
  }

  return {
    loadClipboardHistory,
    persistClipboardHistory,
    readClipboardImageFile,
    sealLegacyClipboardImages,
  };
}

module.exports = {
  CLIPBOARD_RETENTION_MS,
  dropExpiredClipboardItems,
  createClipboardStore,
};
