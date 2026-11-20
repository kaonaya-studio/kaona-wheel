// Promise-based clipboard helpers for the main process.
//
// Electron 44 replaced the synchronous clipboard API (readText, readImage,
// writeImage, availableFormats, readBuffer…) with an async one modeled on the
// W3C Clipboard API (read/write with ClipboardItem). Every main-process call
// goes through these helpers, which use the async API when it exists and the
// old one otherwise, so the code runs on both.
//
// Raw OS formats (e.g. the "ExcludeClipboardContentFromMonitorProcessing"
// marker set by password managers) appear in the async API as
// `electron application/osclipboard;format="…"`, so format-name checks keep
// working on the strings returned by formats().

function createClipboardApi({ clipboard, nativeImage, ClipboardItem }) {
  const modern = typeof clipboard.read === "function" && typeof clipboard.availableFormats !== "function";

  async function readItems() {
    try {
      return (await clipboard.read()) || [];
    } catch {
      return [];
    }
  }

  async function blobToBuffer(blob) {
    return Buffer.from(await blob.arrayBuffer());
  }

  return {
    modern,

    /** All MIME types / raw formats currently on the clipboard. */
    async formats() {
      if (!modern) {
        try {
          return clipboard.availableFormats() || [];
        } catch {
          return [];
        }
      }
      const out = new Set();
      for (const item of await readItems()) for (const t of item.types || []) out.add(t);
      return Array.from(out);
    },

    async readText() {
      try {
        return String((modern ? await clipboard.readText() : clipboard.readText()) || "");
      } catch {
        return "";
      }
    },

    async writeText(text) {
      const value = String(text ?? "");
      if (modern) await clipboard.writeText(value);
      else clipboard.writeText(value);
    },

    /** NativeImage of the clipboard image, or null when there is none. */
    async readImage() {
      if (!modern) {
        try {
          const img = clipboard.readImage();
          return img && !img.isEmpty() ? img : null;
        } catch {
          return null;
        }
      }
      for (const item of await readItems()) {
        const type = (item.types || []).find((t) => /^image\/(png|jpeg|jpg|webp|gif|bmp)$/i.test(t));
        if (!type) continue;
        try {
          const img = nativeImage.createFromBuffer(await blobToBuffer(await item.getType(type)));
          if (img && !img.isEmpty()) return img;
        } catch {}
      }
      return null;
    },

    async writeImage(img) {
      if (!img || img.isEmpty()) return;
      if (!modern) {
        clipboard.writeImage(img);
        return;
      }
      await clipboard.write([
        new ClipboardItem({ "image/png": new Blob([img.toPNG()], { type: "image/png" }) }),
      ]);
    },

    /** Raw bytes for one MIME type, or an empty Buffer. */
    async readBuffer(mime) {
      if (!modern) {
        try {
          return clipboard.readBuffer(mime) || Buffer.alloc(0);
        } catch {
          return Buffer.alloc(0);
        }
      }
      for (const item of await readItems()) {
        if (!(item.types || []).includes(mime)) continue;
        try {
          return await blobToBuffer(await item.getType(mime));
        } catch {}
      }
      return Buffer.alloc(0);
    },

    clear() {
      try {
        clipboard.clear();
      } catch {}
    },
  };
}

module.exports = { createClipboardApi };
