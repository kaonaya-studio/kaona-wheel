#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const ASAR_BLOCK_SIZE = 4 * 1024 * 1024; // 4 MiB

function computeIntegrity(buf) {
  const fullHash = crypto.createHash("sha256").update(buf).digest("hex");
  const blocks = [];
  if (buf.length === 0) {
    blocks.push(crypto.createHash("sha256").update(Buffer.alloc(0)).digest("hex"));
  } else {
    for (let off = 0; off < buf.length; off += ASAR_BLOCK_SIZE) {
      const slice = buf.subarray(off, Math.min(off + ASAR_BLOCK_SIZE, buf.length));
      blocks.push(crypto.createHash("sha256").update(slice).digest("hex"));
    }
  }
  return {
    algorithm: "SHA256",
    hash: fullHash,
    blockSize: ASAR_BLOCK_SIZE,
    blocks,
  };
}

/**
 * Packs a directory into an Electron-compatible ASAR v4 archive (with SHA-256 block integrity)
 * and copies unpacked entries to `<outAsarPath>.unpacked`.
 */
export function packAsar({
  srcDir,
  outAsarPath,
  unpackPrefixes = ["native/", "build/"],
}) {
  const absSrc = path.resolve(srcDir);
  const absOut = path.resolve(outAsarPath);
  const unpackedRoot = `${absOut}.unpacked`;

  fs.rmSync(absOut, { force: true });
  fs.rmSync(unpackedRoot, { recursive: true, force: true });
  fs.mkdirSync(path.dirname(absOut), { recursive: true });

  const packedChunks = [];
  let currentOffset = 0n;

  function shouldUnpack(relPosix) {
    return unpackPrefixes.some(
      (prefix) => relPosix === prefix.replace(/\/$/, "") || relPosix.startsWith(prefix)
    );
  }

  function walkDir(currentAbs, relPrefix) {
    const entries = fs
      .readdirSync(currentAbs, { withFileTypes: true })
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const filesObj = {};

    for (const entry of entries) {
      if (entry.name === ".DS_Store" || entry.name === "Thumbs.db") continue;
      const childAbs = path.join(currentAbs, entry.name);
      const childRel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;

      if (entry.isDirectory()) {
        const subTree = walkDir(childAbs, childRel);
        const dirNode = { files: subTree };
        if (shouldUnpack(`${childRel}/`)) {
          dirNode.unpacked = true;
        }
        filesObj[entry.name] = dirNode;
      } else if (entry.isFile()) {
        const stat = fs.statSync(childAbs);
        const buf = fs.readFileSync(childAbs);
        const integrity = computeIntegrity(buf);
        const executable = (stat.mode & 0o111) !== 0;

        if (shouldUnpack(childRel)) {
          const destUnpacked = path.join(unpackedRoot, ...childRel.split("/"));
          fs.mkdirSync(path.dirname(destUnpacked), { recursive: true });
          fs.copyFileSync(childAbs, destUnpacked);
          if (executable && process.platform !== "win32") {
            fs.chmodSync(destUnpacked, 0o755);
          }
          const node = {
            size: buf.length,
            unpacked: true,
            integrity,
          };
          if (executable) node.executable = true;
          filesObj[entry.name] = node;
        } else {
          const node = {
            size: buf.length,
            offset: currentOffset.toString(),
            integrity,
          };
          if (executable) node.executable = true;
          filesObj[entry.name] = node;
          packedChunks.push(buf);
          currentOffset += BigInt(buf.length);
        }
      }
    }

    return filesObj;
  }

  const rootTree = { files: walkDir(absSrc, "") };
  const jsonBuf = Buffer.from(JSON.stringify(rootTree), "utf8");
  const jsonLen = jsonBuf.length;
  const alignedStrLen = Math.ceil(jsonLen / 4) * 4;
  const headerPayloadSize = 4 + alignedStrLen;
  const headerPickleSize = 4 + headerPayloadSize;

  const preamble = Buffer.alloc(16 + alignedStrLen, 0);
  preamble.writeUInt32LE(4, 0);
  preamble.writeUInt32LE(headerPickleSize, 4);
  preamble.writeUInt32LE(headerPayloadSize, 8);
  preamble.writeUInt32LE(jsonLen, 12);
  jsonBuf.copy(preamble, 16);

  const fd = fs.openSync(absOut, "w");
  try {
    fs.writeSync(fd, preamble);
    for (const chunk of packedChunks) {
      if (chunk.length > 0) {
        fs.writeSync(fd, chunk);
      }
    }
  } finally {
    fs.closeSync(fd);
  }

  return {
    asarPath: absOut,
    unpackedPath: fs.existsSync(unpackedRoot) ? unpackedRoot : null,
    header: rootTree,
    dataOffset: preamble.length,
  };
}

export function readAsarHeader(asarPath) {
  const buf = fs.readFileSync(asarPath);
  const outerPayload = buf.readUInt32LE(0);
  if (outerPayload !== 4) {
    throw new Error(`Invalid ASAR outer pickle size: ${outerPayload}`);
  }
  const headerPickleSize = buf.readUInt32LE(4);
  const jsonLen = buf.readUInt32LE(12);
  const jsonStr = buf.subarray(16, 16 + jsonLen).toString("utf8");
  return {
    header: JSON.parse(jsonStr),
    dataOffset: 8 + headerPickleSize,
  };
}

export function readAsarFile(asarPath, relPosixPath) {
  const { header, dataOffset } = readAsarHeader(asarPath);
  const parts = relPosixPath.replace(/^\/+/, "").split("/").filter(Boolean);
  let node = header;
  for (const part of parts) {
    if (!node?.files || !(part in node.files)) {
      throw new Error(`Entry not found in ASAR: ${relPosixPath}`);
    }
    node = node.files[part];
  }
  if (node.unpacked) {
    return fs.readFileSync(path.join(`${asarPath}.unpacked`, ...parts));
  }
  const fd = fs.openSync(asarPath, "r");
  try {
    const out = Buffer.alloc(node.size);
    fs.readSync(fd, out, 0, node.size, dataOffset + Number(node.offset));
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

const invokedPath = process.argv[1] ? path.resolve(process.argv[1]) : "";
if (invokedPath && invokedPath === path.resolve(fileURLToPath(import.meta.url))) {
  const args = process.argv.slice(2);
  const srcArg = args[0];
  const outArg = args[1];
  if (!srcArg || !outArg) {
    console.error("Usage: node scripts/pack-asar.mjs <srcDir> <outAsarPath> [--unpack dir1,dir2]");
    process.exit(1);
  }
  let unpackPrefixes = ["native/", "build/"];
  const unpackIdx = args.indexOf("--unpack");
  if (unpackIdx >= 0 && args[unpackIdx + 1]) {
    unpackPrefixes = args[unpackIdx + 1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean)
      .map((s) => (s.endsWith("/") ? s : `${s}/`));
  }
  const res = packAsar({ srcDir: srcArg, outAsarPath: outArg, unpackPrefixes });
  console.log(`✓ ASAR packed: ${res.asarPath}`);
}
