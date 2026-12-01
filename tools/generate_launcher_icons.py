#!/usr/bin/env python3
"""Generate Android launcher icons (mipmap-*) from tray-icon.png.

Produces, for every density folder:
  * ic_launcher.png            – legacy full-bleed icon (API 24-25 + some launchers)
  * ic_launcher_round.png      – legacy circular icon
  * ic_launcher_foreground.png – adaptive-icon foreground (API 26+), centered in
                                 the 108dp safe zone so the launcher mask never
                                 clips the emblem.

Idempotent: safe to re-run after every `npx cap sync android`.

Requires Pillow:  pip install pillow
Usage:            python tools/generate_launcher_icons.py
"""
import os
import sys
from PIL import Image, ImageDraw

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, "tray-icon.png")
RES = os.path.join(ROOT, "android", "app", "src", "main", "res")

# density folder -> (legacy launcher px, adaptive foreground canvas px)
# dp values are Android's canonical launcher-icon sizes (48dp base, 108dp adaptive).
DENSITIES = {
    "mipmap-mdpi":    (48,  108),
    "mipmap-hdpi":    (72,  162),
    "mipmap-xhdpi":   (96,  216),
    "mipmap-xxhdpi":  (144, 324),
    "mipmap-xxxhdpi": (192, 432),
}
FOREGROUND_SAFE_SCALE = 0.66  # emblem occupies 66% of the adaptive canvas


def resize(img, px):
    return img.resize((px, px), Image.LANCZOS)


def circular(img):
    mask = Image.new("L", img.size, 0)
    ImageDraw.Draw(mask).ellipse((0, 0, img.width, img.height), fill=255)
    out = img.copy()
    out.putalpha(mask)
    return out


def adaptive_foreground(img, canvas_px):
    safe = int(canvas_px * FOREGROUND_SAFE_SCALE)
    icon = resize(img, safe)
    canvas = Image.new("RGBA", (canvas_px, canvas_px), (0, 0, 0, 0))
    offset = (canvas_px - safe) // 2
    canvas.paste(icon, (offset, offset), icon)
    return canvas


def main():
    if not os.path.exists(SRC):
        sys.exit(f"Missing source icon: {SRC}")
    base = Image.open(SRC).convert("RGBA")
    print(f"Source icon: {os.path.basename(SRC)} {base.width}x{base.height}")

    for folder, (launcher_px, fg_px) in DENSITIES.items():
        d = os.path.join(RES, folder)
        os.makedirs(d, exist_ok=True)
        launcher = resize(base, launcher_px)
        launcher.save(os.path.join(d, "ic_launcher.png"))
        circular(launcher).save(os.path.join(d, "ic_launcher_round.png"))
        adaptive_foreground(base, fg_px).save(os.path.join(d, "ic_launcher_foreground.png"))
        print(f"  {folder}: launcher={launcher_px}px  foreground={fg_px}px")

    print("Launcher icons generated from tray-icon.png")


if __name__ == "__main__":
    main()