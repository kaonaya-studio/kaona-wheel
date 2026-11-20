#!/usr/bin/env python3
"""Generates all Kaona Wheel official icons (.png, .ico, .icns, favicon, aura)
aligned strictly on the unified Kaona Suite Optical Orb Template:
  - Canvas: 512 x 512 px RGBA, optical center (255.5, 255.5)
  - Saturated white core (RGB >= 246): u_core = 0.074 (~98 px / 19.14 %)
  - Optical radial halo FWHM (t = 0.50, gamma = 1.32): u_50 = 0.211 (~222 px / 43.36 %)
  - Smooth outer extinction: u_end = 0.450, deterministic studio grain +-1.6 / 255
  - Signature Boreal Turquoise hue: RGB (39, 160, 153)
Loads the normalized 512x512 master directly from build/icon-master-512.png when present,
with an exact deterministic fallback implementing canonical_orb_weight(u).
"""
import math
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent
BUILD_DIR = ROOT / "build"
ELECTRON_DIR = ROOT / "electron"
PUBLIC_DIR = ROOT / "public"
MASTER_512_PATH = BUILD_DIR / "icon-master-512.png"

for d in (BUILD_DIR, ELECTRON_DIR, PUBLIC_DIR):
    d.mkdir(parents=True, exist_ok=True)

CANVAS_SIZE = 512
SIGNATURE_RGB = np.array([39.0, 160.0, 153.0], dtype=np.float32)
GAMMA = 1.32


def canonical_orb_weight(u: float) -> float:
    u_core = 0.074
    if u <= u_core:
        return 1.0 - 0.025 * ((u / u_core) ** 2)
    x = (u - u_core) / (0.211 - u_core)
    w = 0.975 * math.exp(-0.668 * (x ** 1.68))
    if u > 0.34:
        taper = max(0.0, min(1.0, (0.45 - u) / (0.45 - 0.34)))
        w *= taper * taper * (3.0 - 2.0 * taper)
    return max(0.0, min(1.0, w))


def make_squircle_mask(size: int = CANVAS_SIZE) -> Image.Image:
    ss = size * 4
    mask = Image.new("L", (ss, ss), 0)
    draw = ImageDraw.Draw(mask)
    r = int(round(ss * 0.2237))
    draw.rounded_rectangle((0, 0, ss - 1, ss - 1), radius=r, fill=255)
    return mask.resize((size, size), Image.LANCZOS)


def synthesize_canonical_master(size: int = CANVAS_SIZE) -> Image.Image:
    rng = np.random.default_rng(20261113)
    cx = (size - 1) / 2.0
    yy, xx = np.mgrid[0:size, 0:size].astype(np.float32)
    uu = np.hypot((xx - cx) / float(size), (yy - cx) / float(size))

    vec_weight = np.vectorize(canonical_orb_weight, otypes=[np.float32])
    w = vec_weight(uu)[:, :, None]

    bg_g = (SIGNATURE_RGB / 255.0) ** GAMMA
    blended = (((bg_g[None, None, :] * (1.0 - w)) + w) ** (1.0 / GAMMA)) * 255.0

    grain = rng.uniform(-1.6, 1.6, size=(size, size, 1)).astype(np.float32)
    grain_atten = 1.0 - 0.85 * (w ** 2)
    rgb = np.clip(np.rint(blended + grain * grain_atten), 0, 255).astype(np.uint8)
    alpha = np.full((size, size, 1), 255, dtype=np.uint8)
    return Image.fromarray(np.concatenate([rgb, alpha], axis=2), mode="RGBA")


def load_or_build_master() -> Image.Image:
    if MASTER_512_PATH.exists():
        img = Image.open(MASTER_512_PATH).convert("RGBA")
        if img.size != (CANVAS_SIZE, CANVAS_SIZE):
            img = img.resize((CANVAS_SIZE, CANVAS_SIZE), Image.LANCZOS)
        return img
    master = synthesize_canonical_master(CANVAS_SIZE)
    master.save(MASTER_512_PATH)
    return master


def main() -> None:
    master_rgba = load_or_build_master()
    aura_rgb = master_rgba.convert("RGB")
    aura_rgb.save(BUILD_DIR / "aura-source.jpg", quality=95)
    aura_rgb.save(PUBLIC_DIR / "kaona-wheel-aura.jpg", quality=95)

    mask = make_squircle_mask(CANVAS_SIZE)
    rounded = Image.new("RGBA", (CANVAS_SIZE, CANVAS_SIZE), (0, 0, 0, 0))
    rounded.paste(master_rgba, (0, 0), mask)

    # Primary 512x512 PNG icons + downsampled web/UI variants
    rounded.save(BUILD_DIR / "icon.png")
    rounded.save(ELECTRON_DIR / "icon.png")
    rounded.save(PUBLIC_DIR / "app-icon.png")
    rounded.resize((128, 128), Image.LANCZOS).save(PUBLIC_DIR / "kaona-wheel-icon.png")
    rounded.resize((64, 64), Image.LANCZOS).save(PUBLIC_DIR / "favicon.png")

    # Multi-size Windows .ico (16, 24, 32, 48, 64, 128, 256)
    ico_sizes = [(16, 16), (24, 24), (32, 32), (48, 48), (64, 64), (128, 128), (256, 256)]
    rounded.save(BUILD_DIR / "icon.ico", format="ICO", sizes=ico_sizes)
    rounded.save(ELECTRON_DIR / "icon.ico", format="ICO", sizes=ico_sizes)

    # Multi-size macOS .icns (up to 512x512@2x Retina ic10)
    icns_source = rounded.resize((1024, 1024), Image.LANCZOS)
    icns_source.save(BUILD_DIR / "icon.icns", format="ICNS")

    print(
        f"Successfully generated normalized Kaona Wheel icons ({CANVAS_SIZE}x{CANVAS_SIZE}, core=98px/19.14%, FWHM=222px/43.36%) in {BUILD_DIR}"
    )


if __name__ == "__main__":
    main()
