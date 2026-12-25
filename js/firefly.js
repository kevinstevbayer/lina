(function (global) {
  "use strict";

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function smoothstep(t) {
    t = clamp(t, 0, 1);
    return t * t * (3 - 2 * t);
  }

  function catmullRom(p0, p1, p2, p3, t) {
    var t2 = t * t;
    var t3 = t2 * t;
    return 0.5 * (
      (2 * p1) +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  }

  function evalSpline(pts, u) {
    var n = pts.length;
    if (n === 0) return { x: 0, y: 0 };
    if (n === 1) return { x: pts[0][0], y: pts[0][1] };
    u = clamp(u, 0, 1);
    var scaled = u * (n - 1);
    var i = Math.floor(scaled);
    if (i >= n - 1) i = n - 2;
    var localT = scaled - i;

    var p0 = pts[i > 0 ? i - 1 : 0];
    var p1 = pts[i];
    var p2 = pts[i + 1];
    var p3 = pts[i + 2 < n ? i + 2 : n - 1];

    return {
      x: catmullRom(p0[0], p1[0], p2[0], p3[0], localT),
      y: catmullRom(p0[1], p1[1], p2[1], p3[1], localT)
    };
  }

  function Firefly(eyesLayout) {
    this.layout = eyesLayout;
    this.reset();
  }

  Firefly.prototype.setLayout = function (eyesLayout) {
    this.layout = eyesLayout;
    this._buildPaintPath();
  };

  Firefly.prototype.reset = function () {
    this.x = 0;
    this.y = 0;
    this.z = 0; // 0 = eye plane, negative = further away, positive = closer
    this.brushTipX = 0;
    this.brushTipY = 0;
    this.painting = false;
    this.hasBrush = true;
    this.lookingUp = false;
    this.glowSwell = 0;
    this.wakeProgress = 0;
    this.wingPhase = 0;
    this.sparkAccum = 0;
    this.sparks = [];
    this.tapLoop = null;
    this.finalCatchlightPlaced = false;

    // Dropped brush state (16-18s)
    this.brushDrop = {
      active: false,
      x: 0,
      y: 0,
      vx: 0,
      vy: 0,
      angle: 0,
      vAngle: 0,
      alpha: 0
    };

    this._buildPaintPath();
  };

  Firefly.prototype._gridToScreen = function (col, row) {
    var L = this.layout;
    return [
      L.x + (col / L.cols) * L.w,
      L.y + (row / L.rows) * L.h
    ];
  };

  Firefly.prototype._buildPaintPath = function () {
    var L = this.layout;
    if (!L) return;

    // Anatomical curved painting path (normalized to 140x33 grid):
    // 1. Brows (4.0 - 6.2s)
    // 2. Lids  (6.2 - 8.8s)
    // 3. Lashes & outer contours (8.8 - 11.2s)
    // 4. Irises & final soft fill (11.2 - 14.0s)
    var gridPts = [
      // --- BROWS (left brow outer->peak->inner, bridge, right brow inner->peak->outer) ---
      [6, 11], [16, 7], [28, 5], [44, 6], [58, 9],
      [72, 8], [86, 6], [104, 7], [122, 8], [134, 11],
      // Upper forehead/brow feather pass back across
      [126, 3], [96, 3], [66, 3], [36, 3], [12, 4],

      // --- LIDS (left upper lid -> left lower lid -> bridge -> right upper lid -> right lower lid) ---
      [14, 15], [26, 13], [40, 13], [52, 16], [58, 20],
      [48, 24], [32, 24], [18, 22], [12, 18],
      [66, 17], [82, 16], [96, 14], [112, 14], [126, 16],
      [128, 21], [116, 25], [100, 24], [88, 21],

      // --- LASHES (left wing + crisp lash line, lower cheek rim, right lashes + outer curls) ---
      [8, 19], [18, 17], [30, 16], [46, 17], [56, 22],
      [46, 28], [26, 29], [10, 26],
      [68, 25], [84, 28], [106, 29], [126, 27], [133, 21],
      [124, 17], [108, 17], [94, 18],

      // --- IRISES (left iris curved swirl -> nose bridge -> right iris curved swirl) ---
      [44, 18], [38, 21], [32, 19], [36, 16], [44, 20],
      [64, 22], [78, 20],
      [104, 20], [112, 18], [118, 21], [110, 23], [102, 21]
    ];

    this.paintScreenPts = [];
    for (var i = 0; i < gridPts.length; i++) {
      this.paintScreenPts.push(this._gridToScreen(gridPts[i][0], gridPts[i][1]));
    }

    // Left eye catchlight target (held back until 14-16s for the careful tap)
    this.finalCatchlightGrid = [34.5, 18.3];
    this.finalCatchlightScreen = this._gridToScreen(34.5, 18.3);
  };

  Firefly.prototype.triggerTapLoop = function (tx, ty, currentTime) {
    // Allow tap interaction once the firefly is awake (t > 2s)
    if (currentTime < 2.0) return;
    var sx = this.x;
    var sy = this.y;
    var dx = tx - sx;
    var dy = ty - sy;
    var dist = Math.sqrt(dx * dx + dy * dy);
    if (dist < 10) dist = 10;
    // Perpendicular offset so both outgoing and return legs are graceful curves
    var nx = -dy / dist;
    var ny = dx / dist;
    var bend = clamp(dist * 0.35, 34, 95);

    this.tapLoop = {
      startT: currentTime,
      duration: 1.85,
      sx: sx,
      sy: sy,
      tx: tx,
      ty: ty,
      c1x: sx + dx * 0.45 + nx * bend,
      c1y: sy + dy * 0.45 + ny * bend,
      c2x: sx + dx * 0.55 - nx * bend,
      c2y: sy + dy * 0.55 - ny * bend
    };
  };

  Firefly.prototype._emitSpark = function (x, y, vx, vy, life, size) {
    if (this.sparks.length > 64) {
      this.sparks.shift();
    }
    this.sparks.push({
      x: x,
      y: y,
      vx: vx,
      vy: vy,
      life: life,
      maxLife: life,
      size: size,
      ch: (this.sparks.length % 3 === 0) ? "*" : ((this.sparks.length % 2 === 0) ? "+" : ".")
    });
  };

  Firefly.prototype.update = function (t, dt, viewW, viewH, onPaintBrush, onFinalTap) {
    var L = this.layout;
    var cx = viewW * 0.5;
    var wakeX = cx;
    var wakeY = L.y + L.h + Math.min(viewH * 0.16, 130);
    var restX = cx;
    var restY = L.y + L.h + Math.min(viewH * 0.17, 138);
    var leftBrowStart = this.paintScreenPts[0];

    this.painting = false;
    this.lookingUp = false;
    this.glowSwell = 0;

    // Wing beat speed varies by phase (calm & slow when settled at 21+s)
    var wingRate = 22.0;
    if (t < 1.0) wingRate = 0.0;
    else if (t < 2.0) wingRate = 10.0;
    else if (t >= 18.0 && t < 21.0) wingRate = 6.5;
    else if (t >= 21.0) wingRate = 4.2;
    this.wingPhase += dt * wingRate;

    // Subtle organic bob (never straight lines)
    var bobAmp = (t < 1.2) ? 0.0 : (t >= 21.0 ? 4.5 : 3.2);
    var bobX = Math.sin(t * 2.3 + 0.4) * bobAmp * 0.7;
    var bobY = Math.cos(t * 3.1) * bobAmp;

    if (t < 2.0) {
      // 0-2s: Darkness. One aqua dot blinks, then becomes the firefly, stretching awake.
      this.wakeProgress = t;
      this.x = wakeX + bobX * 0.4;
      this.y = wakeY + bobY * 0.4;
      this.z = -0.25 + 0.15 * smoothstep((t - 1.0) / 1.0);
      this.hasBrush = (t > 1.35);
    } else if (t < 4.0) {
      // 2-4s: Flies on a smooth S-curve to the left brow and dips its brush.
      this.wakeProgress = 2.0;
      this.hasBrush = true;
      var u2 = (t - 2.0) / 2.0;
      var flyPts = [
        [wakeX, wakeY],
        [viewW * 0.22, wakeY - viewH * 0.07],
        [viewW * 0.10, L.y + L.h * 0.55],
        [leftBrowStart[0] - 12, leftBrowStart[1] - 14],
        [leftBrowStart[0], leftBrowStart[1]]
      ];
      var pos2 = evalSpline(flyPts, smoothstep(u2));
      // Gentle brush dip during the last 0.45s (3.55-4.0s)
      var dip = 0;
      if (t > 3.55) {
        var du = (t - 3.55) / 0.45;
        dip = Math.sin(du * Math.PI) * 9.0;
      }
      this.x = pos2.x + bobX * 0.6;
      this.y = pos2.y + bobY * 0.6 + dip;
      this.z = -0.10 * (1.0 - smoothstep(u2));
    } else if (t < 14.0) {
      // 4-14s: Paints brows, lids, lashes, then irises in smooth curved strokes.
      this.wakeProgress = 2.0;
      this.hasBrush = true;
      this.painting = true;
      var u4 = (t - 4.0) / 10.0;
      var p4 = evalSpline(this.paintScreenPts, u4);
      // Offset body slightly so the brush tip lands directly on the stroke point
      this.brushTipX = p4.x;
      this.brushTipY = p4.y;
      this.x = p4.x - 10 + bobX * 0.35;
      this.y = p4.y - 11 + bobY * 0.35;
      this.z = 0.02 * Math.sin(t * 1.7);

      if (onPaintBrush) {
        onPaintBrush(this.brushTipX, this.brushTipY);
      }

      // Leave a few fading aqua sparks along the brush stroke
      this.sparkAccum += dt * 13.0;
      while (this.sparkAccum >= 1.0) {
        this.sparkAccum -= 1.0;
        var ang = (t * 17.3 + this.sparks.length * 2.1) % (Math.PI * 2);
        this._emitSpark(
          this.brushTipX + Math.cos(ang) * 2.5,
          this.brushTipY + Math.sin(ang) * 2.5,
          Math.cos(ang) * 9.0,
          Math.sin(ang) * 9.0 - 4.0,
          0.55,
          1.0
        );
      }
    } else if (t < 16.0) {
      // 14-16s: Places the last catchlight with one careful tap.
      this.wakeProgress = 2.0;
      this.hasBrush = true;
      var u14 = (t - 14.0) / 2.0;
      var lastPt = this.paintScreenPts[this.paintScreenPts.length - 1];
      var cl = this.finalCatchlightScreen;
      var approachPts = [
        lastPt,
        [viewW * 0.56, L.y + L.h * 0.15],
        [cl[0] + 18, cl[1] - 18],
        [cl[0], cl[1]]
      ];
      var tapPos;
      if (u14 < 0.55) {
        tapPos = evalSpline(approachPts, smoothstep(u14 / 0.55));
        this.z = 0.05 * Math.sin((u14 / 0.55) * Math.PI);
      } else {
        // Hover over catchlight, gentle careful downward tap at u14 = 0.65
        var tapPhase = (u14 - 0.55) / 0.45;
        var tapDip = Math.sin(clamp(tapPhase * 2.2, 0, 1) * Math.PI) * 5.0;
        tapPos = { x: cl[0], y: cl[1] + tapDip - 3.0 };
        this.z = 0.04 * (1.0 - tapPhase);
        if (!this.finalCatchlightPlaced && t >= 15.1) {
          this.finalCatchlightPlaced = true;
          if (onFinalTap) onFinalTap();
          for (var k = 0; k < 6; k++) {
            var ka = (k / 6) * Math.PI * 2 + 0.3;
            this._emitSpark(cl[0], cl[1], Math.cos(ka) * 18, Math.sin(ka) * 18, 0.75, 1.15);
          }
        }
      }
      this.brushTipX = tapPos.x;
      this.brushTipY = tapPos.y;
      this.x = tapPos.x - 10 + bobX * 0.2;
      this.y = tapPos.y - 11 + bobY * 0.2;
    } else if (t < 18.0) {
      // 16-18s: Backs away, getting smaller. Stops. Brush slips and falls.
      this.wakeProgress = 2.0;
      var u16 = (t - 16.0) / 2.0;
      var cl2 = this.finalCatchlightScreen;
      var backPts = [
        [cl2[0] - 10, cl2[1] - 11],
        [viewW * 0.36, L.y + L.h * 0.88],
        [viewW * 0.46, restY - 12],
        [restX, restY - 6]
      ];
      // Stops smoothly by t = 17.1s
      var moveU = smoothstep(clamp(u16 / 0.55, 0, 1));
      var bPos = evalSpline(backPts, moveU);
      this.x = bPos.x + bobX * 0.45;
      this.y = bPos.y + bobY * 0.45;
      this.z = -0.34 * moveU;

      // Brush slips at t = 16.95s
      if (t >= 16.95) {
        if (this.hasBrush) {
          this.hasBrush = false;
          this.brushDrop.active = true;
          this.brushDrop.x = this.x + 11;
          this.brushDrop.y = this.y + 8;
          this.brushDrop.vx = 10;
          this.brushDrop.vy = 18;
          this.brushDrop.angle = 0.25;
          this.brushDrop.vAngle = 2.4;
          this.brushDrop.alpha = 0.95;
        }
      } else {
        this.hasBrush = true;
      }
    } else if (t < 21.0) {
      // 18-21s: Glow swells slowly, like a held breath.
      this.wakeProgress = 2.0;
      this.hasBrush = false;
      this.lookingUp = true;
      var u18 = (t - 18.0) / 3.0;
      // Smooth inhale-hold-exhale curve
      this.glowSwell = Math.sin(u18 * Math.PI);
      this.glowSwell = this.glowSwell * this.glowSwell;
      this.x = restX + bobX * 0.35;
      this.y = (restY - 6) + 6 * smoothstep(u18) + bobY * 0.35;
      this.z = -0.34 + 0.14 * this.glowSwell;
    } else {
      // 21+s: Settles below her eyes, looking up, wings slowing.
      this.wakeProgress = 2.0;
      this.hasBrush = false;
      this.lookingUp = true;
      this.glowSwell = 0.08 * (0.5 + 0.5 * Math.sin((t - 21.0) * 1.1));
      this.x = restX + Math.sin(t * 0.7) * 5.5 + bobX * 0.4;
      this.y = restY + Math.cos(t * 0.95) * 3.5 + bobY * 0.4;
      this.z = -0.28 + 0.04 * Math.sin(t * 0.6);
    }

    // Apply interactive tap loop override (smooth curved loop out and back)
    if (this.tapLoop) {
      var tl = this.tapLoop;
      var tu = (t - tl.startT) / tl.duration;
      if (tu >= 1.0) {
        this.tapLoop = null;
      } else {
        var lx, ly;
        if (tu < 0.5) {
          var a = smoothstep(tu / 0.5);
          var inv = 1 - a;
          lx = inv * inv * tl.sx + 2 * inv * a * tl.c1x + a * a * tl.tx;
          ly = inv * inv * tl.sy + 2 * inv * a * tl.c1y + a * a * tl.ty;
        } else {
          var b = smoothstep((tu - 0.5) / 0.5);
          var invb = 1 - b;
          lx = invb * invb * tl.tx + 2 * invb * b * tl.c2x + b * b * this.x;
          ly = invb * invb * tl.ty + 2 * invb * b * tl.c2y + b * b * this.y;
        }
        this.x = lx;
        this.y = ly;
        this.z = 0.12 * Math.sin(tu * Math.PI);
        this.sparkAccum += dt * 18.0;
        while (this.sparkAccum >= 1.0) {
          this.sparkAccum -= 1.0;
          this._emitSpark(this.x, this.y, (Math.sin(t * 13) * 8), (Math.cos(t * 11) * 8), 0.65, 1.0);
        }
      }
    }

    // Update falling brush physics
    if (this.brushDrop.active) {
      var bd = this.brushDrop;
      bd.vy += 170 * dt;
      bd.x += bd.vx * dt;
      bd.y += bd.vy * dt;
      bd.angle += bd.vAngle * dt;
      bd.alpha -= dt * 0.42;
      if (bd.alpha <= 0 || bd.y > viewH + 40) {
        bd.active = false;
      }
    }

    // Update fading aqua sparks
    for (var s = this.sparks.length - 1; s >= 0; s--) {
      var sp = this.sparks[s];
      sp.life -= dt;
      if (sp.life <= 0) {
        this.sparks.splice(s, 1);
      } else {
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.vx *= 0.96;
        sp.vy *= 0.96;
      }
    }
  };

  Firefly.prototype.draw = function (ctx, t) {
    // 1. Draw fading aqua sparks
    if (this.sparks.length > 0) {
      ctx.save();
      ctx.font = "bold 10px 'DejaVu Sans Mono', 'Roboto Mono', monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      for (var i = 0; i < this.sparks.length; i++) {
        var sp = this.sparks[i];
        var a = clamp(sp.life / sp.maxLife, 0, 1);
        ctx.fillStyle = "rgba(0,255,255," + (a * 0.85).toFixed(3) + ")";
        ctx.fillText(sp.ch, sp.x, sp.y);
      }
      ctx.restore();
    }

    // 2. Draw falling brush (if dropped at 16-18s)
    if (this.brushDrop.active) {
      var bd = this.brushDrop;
      ctx.save();
      ctx.translate(bd.x, bd.y);
      ctx.rotate(bd.angle);
      ctx.font = "bold 11px 'DejaVu Sans Mono', 'Roboto Mono', monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "rgba(0,255,255," + clamp(bd.alpha, 0, 1).toFixed(3) + ")";
      ctx.fillText("/", 0, -4);
      ctx.fillText("*", -3, 3);
      ctx.restore();
    }

    // Depth-driven size, blur/halo, and brightness
    var scale = 1.0 + this.z * 0.55; // z=-0.34 -> scale ~0.81; z=0 -> 1.0; z=+0.12 -> 1.07
    var brightness = clamp(0.86 + this.z * 0.45 + this.glowSwell * 0.25, 0.45, 1.0);
    var blurFactor = 1.0 + Math.abs(this.z) * 1.1 + this.glowSwell * 1.3;

    // 0-1.0s: Single blinking aqua dot in darkness
    if (t < 1.05) {
      var blink = 0.0;
      if (t > 0.15 && t < 0.55) {
        blink = Math.sin(((t - 0.15) / 0.40) * Math.PI);
      } else if (t >= 0.72) {
        blink = smoothstep((t - 0.72) / 0.33);
      }
      if (blink <= 0.01) return;

      ctx.save();
      var dr = 14 + 14 * blink;
      var dg = ctx.createRadialGradient(this.x, this.y, 0, this.x, this.y, dr);
      dg.addColorStop(0, "rgba(0,255,255," + (0.95 * blink).toFixed(3) + ")");
      dg.addColorStop(0.35, "rgba(0,255,255," + (0.35 * blink).toFixed(3) + ")");
      dg.addColorStop(1, "rgba(0,255,255,0)");
      ctx.fillStyle = dg;
      ctx.beginPath();
      ctx.arc(this.x, this.y, dr, 0, Math.PI * 2);
      ctx.fill();

      ctx.font = "bold 12px 'DejaVu Sans Mono', 'Roboto Mono', monospace";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "rgba(0,255,255," + blink.toFixed(3) + ")";
      ctx.fillText(blink > 0.6 ? "o" : ".", this.x, this.y);
      ctx.restore();
      return;
    }

    // Soft aqua radial halo (expands dramatically during 18-21s held-breath swell)
    var haloR = (24 + this.glowSwell * 42) * scale * (0.9 + 0.15 * blurFactor);
    var haloCore = clamp((0.32 + this.glowSwell * 0.42) * brightness, 0, 0.85);
    ctx.save();
    var grad = ctx.createRadialGradient(this.x, this.y, 0, this.x, this.y, haloR);
    grad.addColorStop(0, "rgba(0,255,255," + haloCore.toFixed(3) + ")");
    grad.addColorStop(0.35, "rgba(0,255,255," + (haloCore * 0.42).toFixed(3) + ")");
    grad.addColorStop(0.7, "rgba(0,255,255," + (haloCore * 0.12).toFixed(3) + ")");
    grad.addColorStop(1, "rgba(0,255,255,0)");
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.arc(this.x, this.y, haloR, 0, Math.PI * 2);
    ctx.fill();

    // 7x5 ASCII firefly sprite
    ctx.translate(this.x, this.y);
    ctx.scale(scale, scale);

    var fontSize = 10;
    ctx.font = "bold " + fontSize + "px 'DejaVu Sans Mono', 'Roboto Mono', monospace";
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.shadowColor = "rgba(0,255,255," + (0.8 * brightness).toFixed(3) + ")";
    ctx.shadowBlur = 4 + blurFactor * 5;
    ctx.fillStyle = "rgba(0,255,255," + brightness.toFixed(3) + ")";

    var wf = Math.floor(this.wingPhase) % 3;
    var lines;
    if (t < 2.0) {
      // Stretching awake (1.05-2.0s)
      var su = (t - 1.05) / 0.95;
      if (su < 0.35) {
        lines = [
          "   .   ",
          "  (o)  ",
          "   '   "
        ];
      } else if (su < 0.7) {
        lines = [
          "  \\ /  ",
          " ~(o)~ ",
          "   |   ",
          "  ' '  "
        ];
      } else {
        lines = [
          " \\ ~ / ",
          "~( @ )~",
          "  /|\\  ",
          "  ' '  ",
          this.hasBrush ? "     \\*" : "       "
        ];
      }
    } else if (this.lookingUp) {
      // Settled below her eyes, looking up
      var wingChar = (wf === 0) ? "~" : ((wf === 1) ? "-" : "~");
      var topWing = (wf === 0) ? "  ^ ^  " : ((wf === 1) ? "  ~ ~  " : "  ^ ^  ");
      lines = [
        topWing,
        wingChar + "( @ )" + wingChar,
        " /   \\ ",
        "  ' '  ",
        "       "
      ];
    } else {
      // Active flying / painting 7x5 ASCII firefly with flickering wings & tiny brush
      var row0 = (wf === 0) ? " \\ ~ / " : ((wf === 1) ? " - ~ - " : " / ~ \\ ");
      var row1 = (wf === 0) ? "~( @ )~" : ((wf === 1) ? "=( @ )=" : "~( o )~");
      var row2 = this.hasBrush ? "  /|\\  " : "  /|\\  ";
      var row3 = this.hasBrush ? "  ' '\\ " : "  ' '  ";
      var row4 = this.hasBrush ? (this.painting ? "      *" : "      .") : "       ";
      lines = [row0, row1, row2, row3, row4];
    }

    var lineH = 8.5;
    var startY = -((lines.length - 1) * lineH) * 0.5;
    for (var r = 0; r < lines.length; r++) {
      ctx.fillText(lines[r], 0, startY + r * lineH);
    }

    ctx.restore();
  };

  global.Firefly = Firefly;
})(window);
