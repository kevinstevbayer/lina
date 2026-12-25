#!/usr/bin/env python3
"""
Convert an eye-region photo into a 140-column ASCII art grid (js/eyes.js)
and save a side-by-side verification PNG (original crop vs ASCII render).

No tint, filter, contrast boost, smoothing, enlarging, or invented detail.
"""

import argparse
import json
import math
import os
import numpy as np
from PIL import Image, ImageDraw, ImageFont

RAMP = " .:-=+*#%@"
CELL_RATIO = 0.6  # cell_width / cell_height for standard monospace


def load_monospace_font(size):
    candidates = [
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf",
        "/usr/share/fonts/truetype/liberation/LiberationMono-Regular.ttf",
        "/System/Library/Fonts/Menlo.ttc",
        "C:/Windows/Fonts/consola.ttf",
    ]
    for path in candidates:
        if os.path.exists(path):
            return ImageFont.truetype(path, size)
    return ImageFont.load_default()


def compute_feather_alpha(cols, rows):
    """Feather only the outer edge of the crop smoothly into the background."""
    alpha = np.ones((rows, cols), dtype=np.float32)
    for r in range(rows):
        ny = (r + 0.5) / rows * 2.0 - 1.0  # -1..1
        for c in range(cols):
            nx = (c + 0.5) / cols * 2.0 - 1.0  # -1..1
            d = (abs(nx) ** 4 + abs(ny) ** 4) ** 0.25
            if d <= 0.83:
                a = 1.0
            elif d >= 1.0:
                a = 0.0
            else:
                t = (d - 0.83) / (1.0 - 0.83)
                a = 1.0 - (t * t * (3.0 - 2.0 * t))
            alpha[r, c] = a
    return alpha


def find_catchlights(cell_lum, cols, rows):
    """Detect actual specular catchlight cells inside the left and right irises."""
    catchlights = []
    # Left eye iris zone & right eye iris zone
    zones = [
        (int(cols * 0.20), int(cols * 0.40), int(rows * 0.45), int(rows * 0.68)),
        (int(cols * 0.72), int(cols * 0.88), int(rows * 0.45), int(rows * 0.68)),
    ]
    for c0, c1, r0, r1 in zones:
        best_score = -1.0
        best_pos = None
        for r in range(max(2, r0), min(rows - 2, r1)):
            for c in range(max(3, c0), min(cols - 3, c1)):
                lum = float(cell_lum[r, c])
                # A true catchlight sits inside a dark iris: check ring at distance 2-3
                # on all four sides (left, right, top, bottom)
                left_d = float(cell_lum[r, max(0, c - 3):max(1, c - 1)].mean())
                right_d = float(cell_lum[r, min(cols - 1, c + 2):min(cols, c + 4)].mean())
                top_d = float(cell_lum[max(0, r - 2), c])
                bot_d = float(cell_lum[min(rows - 1, r + 2), c])
                surround_max = max(left_d, right_d, top_d, bot_d)
                surround_avg = (left_d + right_d + top_d + bot_d) * 0.25
                # Must be noticeably brighter than surrounding iris
                if lum > surround_avg + 20.0 and surround_avg < 125.0:
                    score = (lum - surround_avg) + 0.5 * (lum - surround_max)
                    if score > best_score:
                        best_score = score
                        best_pos = (c, r)
        if best_pos is not None:
            bc, br = best_pos
            peak = float(cell_lum[br, bc])
            # Include immediate bright neighbor pixels that belong to the same catchlight
            for dr in (-1, 0, 1):
                for dc in (-1, 0, 1):
                    nc, nr = bc + dc, br + dr
                    if 0 <= nc < cols and 0 <= nr < rows:
                        if float(cell_lum[nr, nc]) >= peak * 0.76:
                            catchlights.append([int(nc), int(nr)])
    seen = set()
    unique = []
    for pt in catchlights:
        k = (pt[0], pt[1])
        if k not in seen:
            seen.add(k)
            unique.append(pt)
    return unique


def generate(input_path, crop_box, out_js, out_compare, cols=140, cell_ratio=CELL_RATIO):
    img = Image.open(input_path).convert("RGB")
    x0, y0, x1, y1 = crop_box
    crop = img.crop((x0, y0, x1, y1))
    cw, ch = crop.size
    rows = int(round(cols * (ch / float(cw)) * cell_ratio))

    arr = np.asarray(crop, dtype=np.float32)  # untouched raw RGB

    # Exact per-cell average colour directly from raw cropped pixels
    cell_rgb = np.zeros((rows, cols, 3), dtype=np.float32)
    for r in range(rows):
        py0 = int(math.floor(r * ch / float(rows)))
        py1 = max(py0 + 1, int(math.floor((r + 1) * ch / float(rows))))
        for c in range(cols):
            px0 = int(math.floor(c * cw / float(cols)))
            px1 = max(px0 + 1, int(math.floor((c + 1) * cw / float(cols))))
            cell_rgb[r, c] = arr[py0:py1, px0:px1].mean(axis=(0, 1))

    # Perceived luminance (Rec. 709) directly from raw cell RGB
    cell_lum = 0.2126 * cell_rgb[:, :, 0] + 0.7152 * cell_rgb[:, :, 1] + 0.0722 * cell_rgb[:, :, 2]

    # Sobel gradient on cell luminance for strong edges (lids, lashes, brows)
    padded = np.pad(cell_lum, 1, mode="edge")
    gx = (
        -padded[:-2, :-2] + padded[:-2, 2:]
        - 2.0 * padded[1:-1, :-2] + 2.0 * padded[1:-1, 2:]
        - padded[2:, :-2] + padded[2:, 2:]
    )
    gy = (
        -padded[:-2, :-2] - 2.0 * padded[:-2, 1:-1] - padded[:-2, 2:]
        + padded[2:, :-2] + 2.0 * padded[2:, 1:-1] + padded[2:, 2:]
    )
    gy_phys = gy * cell_ratio
    mag = np.hypot(gx, gy_phys)
    edge_thresh = float(np.percentile(mag, 89))

    alpha = compute_feather_alpha(cols, rows)
    catchlights = find_catchlights(cell_lum, cols, rows)
    catchlight_set = {(pt[0], pt[1]) for pt in catchlights}

    glyphs = []
    for r in range(rows):
        for c in range(cols):
            lum = cell_lum[r, c]
            m = mag[r, c]
            if m >= edge_thresh and (c, r) not in catchlight_set and lum < 190:
                angle = math.degrees(math.atan2(gy_phys[r, c], gx[r, c]))
                tang = (angle + 90.0) % 180.0
                if tang < 22.5 or tang >= 157.5:
                    ch_glyph = "_" if gy_phys[r, c] > 0 else "-"
                elif 22.5 <= tang < 67.5:
                    ch_glyph = "\\"
                elif 67.5 <= tang < 112.5:
                    ch_glyph = "|"
                else:
                    ch_glyph = "/"
            else:
                idx = int(round((lum / 255.0) * (len(RAMP) - 1)))
                idx = max(0, min(len(RAMP) - 1, idx))
                ch_glyph = RAMP[idx]
            glyphs.append(ch_glyph)

    glyph_str = "".join(glyphs)
    rgb_flat = np.clip(np.round(cell_rgb), 0, 255).astype(np.uint8).reshape(-1).tolist()
    alpha_flat = np.clip(np.round(alpha * 255.0), 0, 255).astype(np.uint8).reshape(-1).tolist()

    data = {
        "cols": cols,
        "rows": rows,
        "cellRatio": cell_ratio,
        "glyphs": glyph_str,
        "rgb": rgb_flat,
        "alpha": alpha_flat,
        "catchlights": catchlights,
    }

    with open(out_js, "w", encoding="utf-8") as f:
        f.write("// Auto-generated by tools/make_eyes.py — grid data only\n")
        f.write("window.EYES_DATA = ")
        json.dump(data, f, separators=(",", ":"))
        f.write(";\n")

    # Render side-by-side comparison PNG (original crop vs ASCII render)
    render_cell_w = 6
    render_cell_h = int(round(render_cell_w / cell_ratio))
    ascii_w = cols * render_cell_w
    ascii_h = rows * render_cell_h

    ascii_img = Image.new("RGB", (ascii_w, ascii_h), (0, 0, 0))
    draw = ImageDraw.Draw(ascii_img)
    font = load_monospace_font(render_cell_h)

    fill_dim = 0.50
    for r in range(rows):
        y = r * render_cell_h
        for c in range(cols):
            a = float(alpha[r, c])
            if a <= 0.005:
                continue
            x = c * render_cell_w
            rv, gv, bv = cell_rgb[r, c]
            bg = (
                int(round(rv * fill_dim * a)),
                int(round(gv * fill_dim * a)),
                int(round(bv * fill_dim * a)),
            )
            draw.rectangle([x, y, x + render_cell_w - 1, y + render_cell_h - 1], fill=bg)
            fg = (
                int(round(rv * a)),
                int(round(gv * a)),
                int(round(bv * a)),
            )
            g = glyphs[r * cols + c]
            if g != " ":
                draw.text((x, y - 1), g, fill=fg, font=font)

    orig_resized = crop.resize((ascii_w, ascii_h), Image.Resampling.NEAREST)
    pad = 16
    label_h = 24
    comp_w = ascii_w * 2 + pad * 3
    comp_h = ascii_h + label_h + pad * 2
    comp = Image.new("RGB", (comp_w, comp_h), (12, 12, 14))
    cdraw = ImageDraw.Draw(comp)
    lfont = load_monospace_font(15)
    cdraw.text((pad, 6), f"Original crop ({cw}x{ch})", fill=(220, 220, 220), font=lfont)
    cdraw.text((pad * 2 + ascii_w, 6), f"ASCII render ({cols}x{rows})", fill=(220, 220, 220), font=lfont)
    comp.paste(orig_resized, (pad, label_h + pad // 2))
    comp.paste(ascii_img, (pad * 2 + ascii_w, label_h + pad // 2))
    comp.save(out_compare)

    print(f"Generated {out_js}: {cols}x{rows} grid, {len(catchlights)} catchlight cells: {catchlights}")
    print(f"Saved comparison: {out_compare} ({comp_w}x{comp_h})")


if __name__ == "__main__":
    p = argparse.ArgumentParser()
    p.add_argument("input", help="Path to source photo")
    p.add_argument("--crop", type=int, nargs=4, required=True, metavar=("X0", "Y0", "X1", "Y1"))
    p.add_argument("--out-js", default="js/eyes.js")
    p.add_argument("--out-compare", default="eyes_compare.png")
    p.add_argument("--cols", type=int, default=140)
    args = p.parse_args()
    generate(args.input, tuple(args.crop), args.out_js, args.out_compare, cols=args.cols)
