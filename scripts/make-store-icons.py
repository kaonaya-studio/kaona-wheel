#!/usr/bin/env python3
"""Microsoft Store (MSIX) tile and logo assets for Kaona Wheel.

Writes build/appx/*.png from the canonical icon master (build/icon-master-512.png).
scripts/build-msix.mjs copies every file of build/appx into the package's assets folder;
the .scale-200 variants are picked by Windows on high-DPI screens (MRT naming).
Same sizes and naming as Kaona Files (kaona-pdf/scripts/make-store-icons.py).

  StoreLogo          50 x 50     (Store listing, package logo)
  Square44x44Logo    44 x 44     (taskbar, Start list, app list)
  SmallTile          71 x 71
  Square150x150Logo 150 x 150    (medium Start tile)
  Wide310x150Logo   310 x 150    (wide tile)
  LargeTile         310 x 310
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
MASTER = ROOT / "build" / "icon-master-512.png"
OUT = ROOT / "build" / "appx"

ASSETS = {
    "StoreLogo": (50, 50),
    "Square44x44Logo": (44, 44),
    "SmallTile": (71, 71),
    "Square150x150Logo": (150, 150),
    "Wide310x150Logo": (310, 150),
    "LargeTile": (310, 310),
}


def render(master: Image.Image, w: int, h: int) -> Image.Image:
    """Full-bleed icon for square sizes; the icon centred on its own background colour for wide."""
    if w == h:
        return master.resize((w, h), Image.LANCZOS)
    bg = master.getpixel((2, 2))
    canvas = Image.new("RGBA", (w, h), bg)
    icon = master.resize((h, h), Image.LANCZOS)
    canvas.paste(icon, ((w - h) // 2, 0))
    return canvas


def main() -> None:
    master = Image.open(MASTER).convert("RGBA")
    OUT.mkdir(parents=True, exist_ok=True)
    for name, (w, h) in ASSETS.items():
        render(master, w, h).save(OUT / f"{name}.png", optimize=True)
        render(master, w * 2, h * 2).save(OUT / f"{name}.scale-200.png", optimize=True)
    print(f"{len(ASSETS) * 2} Store assets written to {OUT}")


if __name__ == "__main__":
    main()
