"""Render the WatchtowerTimer book-and-clock mark into PWA PNG sizes."""

from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parents[1]
BG = "#F2F5EF"
INK = "#174536"
GOLD = "#F4D691"


def cubic(start, control1, control2, end, steps=48):
    points = []
    for index in range(steps + 1):
        t = index / steps
        u = 1 - t
        points.append((
            u**3 * start[0] + 3 * u**2 * t * control1[0] + 3 * u * t**2 * control2[0] + t**3 * end[0],
            u**3 * start[1] + 3 * u**2 * t * control1[1] + 3 * u * t**2 * control2[1] + t**3 * end[1],
        ))
    return points


def render(size):
    scale = 3
    side = size * scale
    image = Image.new("RGB", (side, side), BG)
    draw = ImageDraw.Draw(image)

    def p(value):
        return int(round(value * side / 512))

    def line(points, width=30, fill=INK):
        draw.line([(p(x), p(y)) for x, y in points], fill=fill, width=p(width), joint="curve")

    # Open pages, with a slight rise toward the center fold.
    left = cubic((91, 145), (152, 126), (210, 138), (256, 181))
    left += [(p(256) / scale, p(384) / scale)]
    left += list(reversed(cubic((91, 348), (152, 329), (210, 341), (256, 384))))
    left += [(91, 145)]
    line(left, 30)

    right = cubic((421, 145), (360, 126), (302, 138), (256, 181))
    right += [(256, 384)]
    right += list(reversed(cubic((421, 348), (360, 329), (302, 341), (256, 384))))
    right += [(421, 145)]
    line(right, 30)

    for y, start, end in [(207, 130, 206), (249, 130, 206), (207, 306, 382), (249, 306, 382)]:
        line([(start, y), (end, y)], 22)

    draw.ellipse((p(298), p(282), p(454), p(438)), fill=GOLD, outline=INK, width=p(24))
    line([(376, 311), (376, 362), (410, 384)], 19)
    return image.resize((size, size), Image.Resampling.LANCZOS)


for filename, size in [
    ("icon-192.png", 192),
    ("icon-512.png", 512),
    ("icon-maskable-512.png", 512),
    ("apple-touch-icon.png", 180),
]:
    render(size).save(ROOT / "icons" / filename, optimize=True)
