/**
 * Generates a 128x128 TPDF (Triangular Probability Density Function) noise texture
 * on an offscreen <canvas> and binds it to `--k-dither-url` on <html>.
 * Eliminates 8-bit color banding across deep radial Living Cover gradients without blur().
 */
let initialized = false;

export function installTpdfDitherTexture(): void {
  if (initialized || typeof document === "undefined") return;
  initialized = true;

  try {
    const size = 128;
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;

    const img = ctx.createImageData(size, size);
    const data = img.data;

    // Deterministic fast PRNG (Mulberry32) so texture is clean and uniform
    let seed = 0x6d2b79f5;
    const nextRand = () => {
      seed |= 0;
      seed = (seed + 0x6d2b79f5) | 0;
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };

    for (let i = 0; i < data.length; i += 4) {
      // Triangular PDF in [-1, +1] centered at 128 with subtle amplitude
      const tpdf = nextRand() + nextRand() - 1.0;
      const lum = Math.max(0, Math.min(255, Math.round(128 + tpdf * 9)));
      data[i] = lum;
      data[i + 1] = lum;
      data[i + 2] = lum;
      data[i + 3] = 28;
    }

    ctx.putImageData(img, 0, 0);
    const url = canvas.toDataURL("image/png");
    document.documentElement.style.setProperty("--k-dither-url", `url("${url}")`);
  } catch {
    // Ignore in headless test environments
  }
}
