"""Generate PNG app icons for Deckle using Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw

OUT_DIR = Path(__file__).resolve().parent.parent / "public" / "icons"
OUT_DIR.mkdir(parents=True, exist_ok=True)


def draw_icon(size: int, maskable: bool = False) -> Image.Image:
    scale = 4
    s = size * scale
    img = Image.new("RGBA", (s, s), (28, 25, 22, 255) if maskable else (0, 0, 0, 0))
    d = ImageDraw.Draw(img)

    if not maskable:
        d.rounded_rectangle([0, 0, s, s], radius=int(s * 0.14), fill=(28, 25, 22, 255))

    pad = int(s * (0.18 if maskable else 0.0))
    inner = s - 2 * pad

    def p(v: float) -> int:
        return int(pad + v * inner)

    # Book body (paper cream)
    d.rounded_rectangle(
        [p(0.22), p(0.17), p(0.78), p(0.83)],
        radius=max(2, int(inner * 0.03)),
        fill=(236, 229, 216, 255),
    )
    # Book spine (muted terracotta)
    d.rounded_rectangle(
        [p(0.22), p(0.17), p(0.33), p(0.83)],
        radius=max(1, int(inner * 0.015)),
        fill=(180, 90, 43, 255),
    )
    # Crisp ruled lines representing printed cover typography
    d.rectangle([p(0.40), p(0.30), p(0.69), p(0.335)], fill=(58, 51, 43, 255))
    d.rectangle([p(0.40), p(0.38), p(0.62), p(0.415)], fill=(112, 102, 90, 255))
    # Bookmark ribbon notch
    d.polygon(
        [
            (p(0.65), p(0.17)),
            (p(0.73), p(0.17)),
            (p(0.73), p(0.44)),
            (p(0.69), p(0.40)),
            (p(0.65), p(0.44)),
        ],
        fill=(180, 90, 43, 255),
    )

    return img.resize((size, size), Image.Resampling.LANCZOS)


def main() -> None:
    draw_icon(192, False).save(OUT_DIR / "icon-192.png")
    draw_icon(512, False).save(OUT_DIR / "icon-512.png")
    draw_icon(512, True).save(OUT_DIR / "icon-maskable-512.png")
    draw_icon(180, False).convert("RGB").save(OUT_DIR / "apple-touch-icon.png")
    print("Generated Deckle icons in", OUT_DIR)


if __name__ == "__main__":
    main()
