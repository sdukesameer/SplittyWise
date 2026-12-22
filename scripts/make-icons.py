#!/usr/bin/env python3
"""Draws the app icon, a bill torn in two, and every size made from it.

    python3 scripts/make-icons.py     (needs rsvg-convert: brew install librsvg)

The files are cached for a year (netlify.toml), so a new drawing needs new names.
src/components/Logo.tsx holds the same drawing for use inside the app.
"""
import subprocess
from pathlib import Path

OUT = Path(__file__).resolve().parent.parent / 'public' / 'icons'

LEFT = 'M144 112H262L236 150L264 188L236 226L264 264L236 302L264 340L236 378L246 404L221 384L196 404L171 384L146 404L124 386V132Q124 112 144 112Z'
RIGHT = 'M262 112H368Q388 112 388 132V386L366 404L341 384L316 404L291 384L246 404L236 378L264 340L236 302L264 264L236 226L264 188L236 150Z'
LEFT_LINES = 'M158 176H202M158 232H190M158 288H202'
RIGHT_LINES = 'M306 176H354M322 232H354M306 288H354'

def art(left='#fff', right='#ffe3d3', lines='#f4633a'):
    bars = f'fill="none" stroke="{lines}" stroke-width="20" stroke-linecap="round"' if lines else ''
    def half(move, paper, fill, marks):
        return f'<g transform="{move}"><path d="{paper}" fill="{fill}"/>' + (f'<path d="{marks}" {bars}/>' if lines else '') + '</g>'
    return (half('translate(-16 6) rotate(-7 190 400)', LEFT, left, LEFT_LINES)
            + half('translate(16 6) rotate(7 322 400)', RIGHT, right, RIGHT_LINES))

def svg(body, radius=None):
    tile = '' if radius is None else (
        '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffa63d"/>'
        '<stop offset="1" stop-color="#ee3f5c"/></linearGradient></defs>'
        f'<rect width="512" height="512" rx="{radius}" fill="url(#bg)"/>')
    return f'<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 512 512" width="512" height="512">{tile}{body}</svg>\n'

def scaled(k):
    return f'<g transform="translate(256 256) scale({k}) translate(-256 -256)">{art()}</g>'

def png(source, name, size):
    subprocess.run(['rsvg-convert', '-w', str(size), '-h', str(size), '-o', str(OUT / name)], input=source.encode(), check=True)

icon = svg(art(), 116)
maskable = svg(scaled(.8), 0)       # inside the safe zone, so Android's mask cannot clip it
(OUT / 'bill.svg').write_text(icon)
png(icon, 'bill-192.png', 192)
png(icon, 'bill-512.png', 512)
png(icon, 'bill-64.png', 64)
png(maskable, 'bill-maskable-512.png', 512)
png(svg(scaled(.92), 0), 'bill-apple-180.png', 180)   # iOS rounds the corners itself
# Android's status bar keeps only the shape, so this one is a plain silhouette.
png(svg(f'<g transform="translate(256 256) scale(1.3) translate(-256 -262)">{art("#fff", "#fff", None)}</g>'), 'bill-badge-96.png', 96)
