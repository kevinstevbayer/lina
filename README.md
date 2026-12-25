# Her Eyes — Animated ASCII Art

A lightweight, vanilla HTML/CSS/JS Canvas 2D experience built for portrait Android Chrome and GitHub Pages. No external libraries, no build step, and no photo bundled in the repository.

## Files

- `index.html` — Full-screen portrait canvas (`noindex`, no text on screen).
- `css/style.css` — Pure black canvas styling with scroll/zoom disabled.
- `js/eyes.js` — Generated 140-column ASCII grid data (glyphs, raw cell RGB, outer feather alpha, catchlight coordinates).
- `js/firefly.js` — 7×5 ASCII firefly, curved spline paths, brush strokes, sparks, and falling brush physics.
- `js/depth.js` — Starfield, blurred foreground aqua motes, calibrated `deviceorientation` tilt parallax, touch-drag fallback, tap, and long-press handling.
- `js/main.js` — Timeline controller, offscreen glyph/eyes caching, 60 fps loop, and tab-visibility pause.
- `tools/make_eyes.py` — Offline script to regenerate `js/eyes.js` and a side-by-side comparison PNG from a source photo.

## Hosting on GitHub Pages

1. Create a GitHub repository and push the contents of this folder to the `main` branch.
2. In repository **Settings → Pages**, set **Source** to **Deploy from a branch** (`main`, `/ (root)`).
3. Open the published HTTPS URL in Chrome on Android (HTTPS is required for `deviceorientation` tilt parallax).

## Controls

- **Tilt phone** (or drag): subtle depth parallax (stars 4 px, eyes 1 px, aqua motes 10 px).
- **Tap**: the firefly loops to that spot with a short aqua trail and returns.
- **Long press (1.5 s)**: replay the animation from the start.

## Regenerating `js/eyes.js`

```bash
python3 tools/make_eyes.py path/to/photo.jpg --crop X0 Y0 X1 Y1 --out-js js/eyes.js --out-compare eyes_compare.png
```
