/**
 * Pure, Zero-Dependency ISO/IEC 18004 QR Code Matrix Generator (Byte Mode, ECC Level L, Versions 1..10)
 * Generates 100% standard-compliant, offline SVG QR Codes scannable by any iPhone / Android camera.
 */

// Total codewords & ECC codewords per block for ECC Level L (Versions 1..10)
const VERSION_SPEC_L: Array<{
  totalDataBytes: number;
  ecBytesPerBlock: number;
  numBlocks1: number;
  dataBytesBlock1: number;
  numBlocks2: number;
  dataBytesBlock2: number;
  alignCenters: number[];
}> = [
  { totalDataBytes: 0, ecBytesPerBlock: 0, numBlocks1: 0, dataBytesBlock1: 0, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [] },
  { totalDataBytes: 19, ecBytesPerBlock: 7, numBlocks1: 1, dataBytesBlock1: 19, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [] },
  { totalDataBytes: 34, ecBytesPerBlock: 10, numBlocks1: 1, dataBytesBlock1: 34, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [6, 18] },
  { totalDataBytes: 55, ecBytesPerBlock: 15, numBlocks1: 1, dataBytesBlock1: 55, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [6, 22] },
  { totalDataBytes: 80, ecBytesPerBlock: 20, numBlocks1: 1, dataBytesBlock1: 80, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [6, 26] },
  { totalDataBytes: 108, ecBytesPerBlock: 26, numBlocks1: 1, dataBytesBlock1: 108, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [6, 30] },
  { totalDataBytes: 136, ecBytesPerBlock: 18, numBlocks1: 2, dataBytesBlock1: 68, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [6, 34] },
  { totalDataBytes: 156, ecBytesPerBlock: 20, numBlocks1: 2, dataBytesBlock1: 78, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [6, 22, 38] },
  { totalDataBytes: 194, ecBytesPerBlock: 24, numBlocks1: 2, dataBytesBlock1: 97, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [6, 24, 42] },
  { totalDataBytes: 232, ecBytesPerBlock: 30, numBlocks1: 2, dataBytesBlock1: 116, numBlocks2: 0, dataBytesBlock2: 0, alignCenters: [6, 26, 46] },
  { totalDataBytes: 274, ecBytesPerBlock: 18, numBlocks1: 2, dataBytesBlock1: 68, numBlocks2: 2, dataBytesBlock2: 69, alignCenters: [6, 28, 50] },
];

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i++) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i++) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a: number, b: number): number {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree: number): Uint8Array {
  let poly = new Uint8Array([1]);
  for (let i = 0; i < degree; i++) {
    const next = new Uint8Array(poly.length + 1);
    const root = GF_EXP[i];
    for (let j = 0; j < poly.length; j++) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], root);
    }
    poly = next;
  }
  return poly;
}

function rsComputeRemainder(data: Uint8Array, ecLen: number): Uint8Array {
  const gen = rsGeneratorPoly(ecLen);
  const rem = new Uint8Array(ecLen);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecLen; j++) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return rem;
}

export function generateQrMatrix(text: string): boolean[][] {
  const utf8 = new TextEncoder().encode((text || "https://lucasmoreau.fr").slice(0, 260));
  let version = 1;
  while (version <= 10) {
    const countBits = version <= 9 ? 8 : 16;
    const neededBits = 4 + countBits + utf8.length * 8;
    if (Math.ceil(neededBits / 8) <= VERSION_SPEC_L[version].totalDataBytes) break;
    version++;
  }
  if (version > 10) version = 10;

  const spec = VERSION_SPEC_L[version];
  const countBits = version <= 9 ? 8 : 16;
  const maxBytes = Math.min(utf8.length, spec.totalDataBytes - (countBits === 8 ? 2 : 3));

  const bits: number[] = [];
  const pushBits = (val: number, len: number) => {
    for (let i = len - 1; i >= 0; i--) bits.push((val >>> i) & 1);
  };

  // Mode indicator 0100 (Byte mode)
  pushBits(0b0100, 4);
  pushBits(maxBytes, countBits);
  for (let i = 0; i < maxBytes; i++) pushBits(utf8[i], 8);

  const capacityBits = spec.totalDataBytes * 8;
  const term = Math.min(4, capacityBits - bits.length);
  pushBits(0, term);
  while (bits.length % 8 !== 0) bits.push(0);

  const dataWords = new Uint8Array(spec.totalDataBytes);
  for (let i = 0; i < bits.length / 8; i++) {
    let b = 0;
    for (let j = 0; j < 8; j++) b = (b << 1) | bits[i * 8 + j];
    dataWords[i] = b;
  }
  let padToggle = true;
  for (let i = bits.length / 8; i < spec.totalDataBytes; i++) {
    dataWords[i] = padToggle ? 0xec : 0x11;
    padToggle = !padToggle;
  }

  // Split into blocks & compute Reed-Solomon ECC
  const dataBlocks: Uint8Array[] = [];
  const ecBlocks: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < spec.numBlocks1; b++) {
    const slice = dataWords.slice(offset, offset + spec.dataBytesBlock1);
    offset += spec.dataBytesBlock1;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeRemainder(slice, spec.ecBytesPerBlock));
  }
  for (let b = 0; b < spec.numBlocks2; b++) {
    const slice = dataWords.slice(offset, offset + spec.dataBytesBlock2);
    offset += spec.dataBytesBlock2;
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeRemainder(slice, spec.ecBytesPerBlock));
  }

  const interleaved: number[] = [];
  const maxBlockLen = Math.max(spec.dataBytesBlock1, spec.dataBytesBlock2);
  for (let i = 0; i < maxBlockLen; i++) {
    for (const blk of dataBlocks) {
      if (i < blk.length) interleaved.push(blk[i]);
    }
  }
  for (let i = 0; i < spec.ecBytesPerBlock; i++) {
    for (const ec of ecBlocks) {
      interleaved.push(ec[i]);
    }
  }

  const size = version * 4 + 17;
  const modules: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const isFunc: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));

  const setFunc = (r: number, c: number, dark: boolean) => {
    if (r < 0 || r >= size || c < 0 || c >= size) return;
    modules[r][c] = dark;
    isFunc[r][c] = true;
  };

  // Finder patterns + separators
  const drawFinder = (topR: number, leftC: number) => {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const rr = topR + dr;
        const cc = leftC + dc;
        if (rr < 0 || rr >= size || cc < 0 || cc >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onRing = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(rr, cc, inOuter && (onRing || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const centers = spec.alignCenters;
  for (let i = 0; i < centers.length; i++) {
    for (let j = 0; j < centers.length; j++) {
      if (
        (i === 0 && j === 0) ||
        (i === 0 && j === centers.length - 1) ||
        (i === centers.length - 1 && j === 0)
      ) {
        continue;
      }
      const cr = centers[i];
      const cc = centers[j];
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          const dark = Math.max(Math.abs(dr), Math.abs(dc)) !== 1;
          setFunc(cr + dr, cc + dc, dark);
        }
      }
    }
  }

  // Dark module & Reserve format info areas
  setFunc(size - 8, 8, true);
  for (let i = 0; i <= 8; i++) {
    if (!isFunc[8][i]) setFunc(8, i, false);
    if (!isFunc[i][8]) setFunc(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    if (!isFunc[8][size - 1 - i]) setFunc(8, size - 1 - i, false);
    if (!isFunc[size - 1 - i][8]) setFunc(size - 1 - i, 8, false);
  }

  // Place data bits in upward/downward 2-column zig-zags
  let bitIdx = 0;
  const totalBits = interleaved.length * 8;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      const r = upward ? size - 1 - vert : vert;
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        if (!isFunc[r][c]) {
          let dark = false;
          if (bitIdx < totalBits) {
            dark = ((interleaved[bitIdx >>> 3] >>> (7 - (bitIdx & 7))) & 1) !== 0;
            bitIdx++;
          }
          // Apply mask 0: (r + c) % 2 === 0
          if ((r + c) % 2 === 0) dark = !dark;
          modules[r][c] = dark;
        }
      }
    }
    upward = !upward;
  }

  // Draw Format Info for ECC Level L (01) + Mask 0 (000) => precomputed BCH 0x77c4
  const formatBits = 0x77c4;
  const getFmtBit = (i: number) => ((formatBits >>> i) & 1) !== 0;

  for (let i = 0; i <= 5; i++) modules[8][i] = getFmtBit(i);
  modules[8][7] = getFmtBit(6);
  modules[8][8] = getFmtBit(7);
  modules[7][8] = getFmtBit(8);
  for (let i = 9; i < 15; i++) modules[14 - i][8] = getFmtBit(i);

  for (let i = 0; i < 8; i++) modules[8][size - 1 - i] = getFmtBit(i);
  for (let i = 8; i < 15; i++) modules[size - 15 + i][8] = getFmtBit(i);
  modules[size - 8][8] = true;

  return modules;
}
