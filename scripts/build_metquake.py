#!/usr/bin/env python3
"""Build the metquake.pages.dev dashboard output."""

from pathlib import Path
import shutil


ROOT = Path(__file__).resolve().parent.parent
OUTPUT = ROOT / "dist-metquake"


def main():
    OUTPUT.mkdir(exist_ok=True)
    shutil.copy2(ROOT / "historico.html", OUTPUT / "index.html")
    for name in ("historico.html", "historico.js", "historico.css"):
        shutil.copy2(ROOT / name, OUTPUT / name)


if __name__ == "__main__":
    main()
