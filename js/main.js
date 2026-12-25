(function (global) {
  "use strict";

  var canvas = document.getElementById("stage");
  var ctx = canvas.getContext("2d");
  var DATA = global.EYES_DATA;

  var viewW = 412;
  var viewH = 915;
  var dpr = 1;

  // Layout of the eyes block (spans 96% of screen width)
  var layout = {
    x: 0,
    y: 0,
    w: 0,
    h: 0,
    cols: DATA.cols,
    rows: DATA.rows,
    cellW: 0,
    cellH: 0
  };

  // Offscreen caches:
  // 1) Glyph cache: pre-rendered white glyph bitmaps on offscreen canvases (or font metrics)
  // 2) finishedCanvas: full finished eyes cached offscreen for 60fps single-blit after painting
  // 3) revealCanvas: progressive painting canvas where cells appear ONLY under the brush tip
  var finishedCanvas = document.createElement("canvas");
  var finishedCtx = finishedCanvas.getContext("2d");

  var revealCanvas = document.createElement("canvas");
  var revealCtx = revealCanvas.getContext("2d");

  // Offscreen glyph sprite cache (keyed by character)
  var glyphCache = {};
  var revealed = null; // Uint8Array(cols * rows)
  var revealedCount = 0;
  var totalPaintable = 0;

  // Catchlight lookup (left eye catchlight held back for the 14-16s final tap)
  var finalCatchlightMap = {};
  var allCatchlights = DATA.catchlights || [];
  for (var ci = 0; ci < allCatchlights.length; ci++) {
    var cl = allCatchlights[ci];
    // Left eye catchlight cells (col < cols / 2) are reserved for the 14-16s careful tap
    if (cl[0] < DATA.cols * 0.5) {
      finalCatchlightMap[cl[1] * DATA.cols + cl[0]] = true;
    }
  }

  var depth = null;
  var firefly = null;

  // Timeline state
  var elapsed = 0;
  var lastFrameMs = 0;
  var rafId = null;
  var paused = false;

  // Optional deterministic screenshot time via ?t=8
  function getQueryTime() {
    var s = global.location && global.location.search ? global.location.search : "";
    var m = /[?&]t=([0-9.]+)/.exec(s);
    return m ? parseFloat(m[1]) : null;
  }

  function buildGlyphCache(cellW, cellH, scale) {
    glyphCache = {};
    var chars = " .:-=+*#%@/\\|_";
    var pw = Math.max(2, Math.ceil(cellW * scale));
    var ph = Math.max(2, Math.ceil(cellH * scale));
    var fontPx = Math.max(4, Math.round(ph * 1.05));

    for (var i = 0; i < chars.length; i++) {
      var ch = chars.charAt(i);
      var oc = document.createElement("canvas");
      oc.width = pw;
      oc.height = ph;
      var octx = oc.getContext("2d");
      if (ch !== " ") {
        octx.font = "bold " + fontPx + "px 'DejaVu Sans Mono', 'Roboto Mono', 'Courier New', monospace";
        octx.textAlign = "center";
        octx.textBaseline = "middle";
        octx.fillStyle = "#ffffff";
        octx.fillText(ch, pw * 0.5, ph * 0.52);
      }
      glyphCache[ch] = oc;
    }
  }

  // Draw a single cell onto a target offscreen eyes canvas (raw photo colour over dimmed fill)
  function drawCellToContext(targetCtx, col, row, scale) {
    var idx = row * DATA.cols + col;
    var aByte = DATA.alpha[idx];
    if (aByte <= 1) return;
    var a = aByte / 255.0;

    var r = DATA.rgb[idx * 3];
    var g = DATA.rgb[idx * 3 + 1];
    var b = DATA.rgb[idx * 3 + 2];

    var cw = layout.cellW * scale;
    var ch = layout.cellH * scale;
    var x = col * cw;
    var y = row * ch;

    // 1) Dimmed fill of the same cell colour so colours don't wash out on black
    var fillDim = 0.50;
    var br = Math.round(r * fillDim * a);
    var bg = Math.round(g * fillDim * a);
    var bb = Math.round(b * fillDim * a);
    targetCtx.fillStyle = "rgb(" + br + "," + bg + "," + bb + ")";
    targetCtx.fillRect(Math.floor(x), Math.floor(y), Math.ceil(cw) + 1, Math.ceil(ch) + 1);

    // 2) Glyph in full cell colour (modulated only by outer-edge feather alpha)
    var glyph = DATA.glyphs.charAt(idx);
    if (glyph !== " ") {
      var fr = Math.round(r * a);
      var fg = Math.round(g * a);
      var fb = Math.round(b * a);
      var fontPx = Math.max(4, Math.round(ch * 1.05));
      targetCtx.font = "bold " + fontPx + "px 'DejaVu Sans Mono', 'Roboto Mono', 'Courier New', monospace";
      targetCtx.textAlign = "center";
      targetCtx.textBaseline = "middle";
      targetCtx.fillStyle = "rgb(" + fr + "," + fg + "," + fb + ")";
      targetCtx.fillText(glyph, x + cw * 0.5, y + ch * 0.52);
    }
  }

  function rebuildOffscreenEyes() {
    var cwPx = Math.ceil(layout.w * dpr);
    var chPx = Math.ceil(layout.h * dpr);

    finishedCanvas.width = cwPx;
    finishedCanvas.height = chPx;
    finishedCtx.clearRect(0, 0, cwPx, chPx);

    revealCanvas.width = cwPx;
    revealCanvas.height = chPx;
    revealCtx.clearRect(0, 0, cwPx, chPx);

    buildGlyphCache(layout.cellW, layout.cellH, dpr);

    // Pre-render the complete finished eyes once offscreen
    totalPaintable = 0;
    for (var row = 0; row < DATA.rows; row++) {
      for (var col = 0; col < DATA.cols; col++) {
        var idx = row * DATA.cols + col;
        if (DATA.alpha[idx] > 1) {
          totalPaintable++;
          drawCellToContext(finishedCtx, col, row, dpr);
        }
      }
    }

    // Re-stamp any already-revealed cells if resized mid-animation
    if (revealed) {
      for (var r2 = 0; r2 < DATA.rows; r2++) {
        for (var c2 = 0; c2 < DATA.cols; c2++) {
          if (revealed[r2 * DATA.cols + c2]) {
            drawCellToContext(revealCtx, c2, r2, dpr);
          }
        }
      }
    }
  }

  function resetReveal() {
    revealed = new Uint8Array(DATA.cols * DATA.rows);
    revealedCount = 0;
    revealCtx.clearRect(0, 0, revealCanvas.width, revealCanvas.height);
  }

  function paintUnderBrush(screenX, screenY) {
    // Convert brush tip screen coordinate to grid coordinate
    var gc = (screenX - layout.x) / layout.cellW;
    var gr = (screenY - layout.y) / layout.cellH;

    // Smooth elliptical brush footprint in grid cells (scaled for cell aspect ratio)
    var radC = 11.5;
    var radR = radC * DATA.cellRatio;

    var c0 = Math.max(0, Math.floor(gc - radC));
    var c1 = Math.min(DATA.cols - 1, Math.ceil(gc + radC));
    var r0 = Math.max(0, Math.floor(gr - radR));
    var r1 = Math.min(DATA.rows - 1, Math.ceil(gr + radR));

    for (var r = r0; r <= r1; r++) {
      var dr = (r - gr) / radR;
      var dr2 = dr * dr;
      for (var c = c0; c <= c1; c++) {
        var dc = (c - gc) / radC;
        if (dc * dc + dr2 <= 1.0) {
          var idx = r * DATA.cols + c;
          if (!revealed[idx] && !finalCatchlightMap[idx]) {
            revealed[idx] = 1;
            revealedCount++;
            drawCellToContext(revealCtx, c, r, dpr);
          }
        }
      }
    }
  }

  function placeFinalCatchlight() {
    // Place the held-back final catchlight cells with the careful tap at 14-16s
    for (var i = 0; i < allCatchlights.length; i++) {
      var col = allCatchlights[i][0];
      var row = allCatchlights[i][1];
      var idx = row * DATA.cols + col;
      if (!revealed[idx]) {
        revealed[idx] = 1;
        revealedCount++;
        drawCellToContext(revealCtx, col, row, dpr);
      }
    }
  }

  function drawCatchlightShimmer(t, ox, oy) {
    if (t < 21.0 || allCatchlights.length === 0) return;
    // Gentle, organic white/warm shimmer strictly on the catchlight cells (never aqua)
    var s1 = 0.5 + 0.5 * Math.sin((t - 21.0) * 1.9);
    var s2 = 0.5 + 0.5 * Math.sin((t - 21.0) * 2.5 + 1.1);

    ctx.save();
    for (var i = 0; i < allCatchlights.length; i++) {
      var col = allCatchlights[i][0];
      var row = allCatchlights[i][1];
      var isLeft = col < DATA.cols * 0.5;
      var pulse = isLeft ? s1 : s2;
      var x = layout.x + ox + (col + 0.5) * layout.cellW;
      var y = layout.y + oy + (row + 0.5) * layout.cellH;
      var rad = layout.cellH * (0.9 + 0.45 * pulse);
      var alpha = 0.08 + 0.20 * pulse;

      var g = ctx.createRadialGradient(x, y, 0, x, y, rad);
      g.addColorStop(0, "rgba(255,250,245," + alpha.toFixed(3) + ")");
      g.addColorStop(1, "rgba(255,250,245,0)");
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(x, y, rad, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  function resize() {
    viewW = global.innerWidth || 412;
    viewH = global.innerHeight || 915;
    dpr = Math.min(global.devicePixelRatio || 1, 3);

    canvas.width = Math.round(viewW * dpr);
    canvas.height = Math.round(viewH * dpr);
    canvas.style.width = viewW + "px";
    canvas.style.height = viewH + "px";

    // Eyes span 96% of width
    layout.w = viewW * 0.96;
    layout.cellW = layout.w / DATA.cols;
    layout.cellH = layout.cellW / DATA.cellRatio;
    layout.h = layout.cellH * DATA.rows;
    layout.x = (viewW - layout.w) * 0.5;
    // Positioned slightly above vertical center so firefly has room to settle below
    layout.y = viewH * 0.41 - layout.h * 0.5;

    if (depth) depth.resize(viewW, viewH);
    rebuildOffscreenEyes();
    if (firefly) firefly.setLayout(layout);
  }

  function restart() {
    elapsed = 0;
    resetReveal();
    firefly.reset();
    lastFrameMs = performance.now ? performance.now() : Date.now();
  }

  function renderFrame(t) {
    ctx.save();
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

    // Pure black background
    ctx.fillStyle = "#000000";
    ctx.fillRect(0, 0, viewW, viewH);

    // Back layer: sparse dim stars (max 4px parallax)
    depth.drawStars(ctx, t);

    // Middle layer: her eyes (max 1px parallax)
    var eyeOff = depth.getEyesOffset();
    if (t >= 16.0) {
      // Single offscreen blit of cached finished eyes for locked 60fps
      ctx.drawImage(
        finishedCanvas,
        0, 0, finishedCanvas.width, finishedCanvas.height,
        layout.x + eyeOff.x, layout.y + eyeOff.y, layout.w, layout.h
      );
      // 21+s: only the catchlights shimmer gently
      drawCatchlightShimmer(t, eyeOff.x, eyeOff.y);
    } else if (t >= 4.0) {
      // Progressive reveal canvas where cells appeared only under the brush tip
      ctx.drawImage(
        revealCanvas,
        0, 0, revealCanvas.width, revealCanvas.height,
        layout.x + eyeOff.x, layout.y + eyeOff.y, layout.w, layout.h
      );
    }

    // Firefly (depth-scaled, aqua halo never tints her eyes)
    firefly.draw(ctx, t);

    // Front layer: large blurred aqua motes (max 10px parallax)
    depth.drawMotes(ctx, t);

    ctx.restore();
  }

  function step(dt) {
    elapsed += dt;
    depth.update(dt);
    firefly.update(elapsed, dt, viewW, viewH, paintUnderBrush, placeFinalCatchlight);
  }

  function loop(nowMs) {
    if (paused) {
      rafId = null;
      return;
    }
    if (!lastFrameMs) lastFrameMs = nowMs;
    var dt = (nowMs - lastFrameMs) / 1000.0;
    lastFrameMs = nowMs;
    if (dt < 0) dt = 0;
    if (dt > 0.05) dt = 0.05;

    step(dt);
    renderFrame(elapsed);

    rafId = global.requestAnimationFrame(loop);
  }

  function init() {
    depth = new global.DepthSystem(canvas, {
      onTap: function (x, y) {
        firefly.triggerTapLoop(x, y, elapsed);
      },
      onLongPress: function () {
        restart();
      }
    });

    firefly = new global.Firefly(layout);
    resize();
    resetReveal();

    global.addEventListener("resize", resize);

    // Pause cleanly when tab is hidden
    document.addEventListener("visibilitychange", function () {
      if (document.hidden) {
        paused = true;
        if (rafId !== null && global.cancelAnimationFrame) {
          global.cancelAnimationFrame(rafId);
          rafId = null;
        }
      } else {
        paused = false;
        lastFrameMs = performance.now ? performance.now() : Date.now();
        if (rafId === null) {
          rafId = global.requestAnimationFrame(loop);
        }
      }
    });

    // If ?t=<seconds> is passed (for deterministic verification), simulate up to t and render
    var fixedT = getQueryTime();
    if (fixedT !== null && !isNaN(fixedT)) {
      var simDt = 1.0 / 60.0;
      var steps = Math.max(1, Math.round(fixedT / simDt));
      for (var i = 0; i < steps; i++) {
        step(simDt);
      }
      renderFrame(elapsed);
      return;
    }

    lastFrameMs = performance.now ? performance.now() : Date.now();
    rafId = global.requestAnimationFrame(loop);
  }

  init();
})(window);
