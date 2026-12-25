(function (global) {
  "use strict";

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function DepthSystem(canvas, callbacks) {
    this.canvas = canvas;
    this.cb = callbacks || {};

    this.width = 412;
    this.height = 915;

    // Parallax normalized target and smoothed state (-1..1)
    this.targetX = 0;
    this.targetY = 0;
    this.smoothX = 0;
    this.smoothY = 0;

    // DeviceOrientation calibration (neutral phone holding angle)
    this.hasOrientation = false;
    this.baseBeta = null;
    this.baseGamma = null;
    this.orientPermRequested = false;

    // Touch / pointer state
    this.pointerDown = false;
    this.pointerStartX = 0;
    this.pointerStartY = 0;
    this.pointerMoved = false;
    this.longPressTimer = null;
    this.longPressFired = false;
    this.dragOffsetX = 0;
    this.dragOffsetY = 0;

    // Layer elements
    this.stars = [];
    this.motes = [];

    this._seedLayers();
    this._bindEvents();
  }

  DepthSystem.prototype._seedLayers = function () {
    // Deterministic pseudo-random generator for clean layout
    var seed = 133742;
    function rand() {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    }

    // Back layer: sparse dim stars
    this.stars = [];
    for (var i = 0; i < 42; i++) {
      this.stars.push({
        nx: rand(),
        ny: rand(),
        r: 0.55 + rand() * 0.95,
        baseAlpha: 0.10 + rand() * 0.24,
        twinkleSpeed: 0.4 + rand() * 1.1,
        phase: rand() * Math.PI * 2,
        warm: rand() > 0.5
      });
    }

    // Front layer: a few large blurred aqua motes
    this.motes = [];
    var moteCoords = [
      [0.14, 0.16, 26],
      [0.86, 0.22, 34],
      [0.18, 0.68, 40],
      [0.82, 0.74, 30],
      [0.52, 0.88, 36],
      [0.09, 0.48, 22],
      [0.91, 0.54, 24]
    ];
    for (var j = 0; j < moteCoords.length; j++) {
      this.motes.push({
        nx: moteCoords[j][0],
        ny: moteCoords[j][1],
        radius: moteCoords[j][2],
        alpha: 0.045 + rand() * 0.045,
        driftX: 6 + rand() * 10,
        driftY: 5 + rand() * 9,
        speedX: 0.18 + rand() * 0.16,
        speedY: 0.14 + rand() * 0.15,
        phase: rand() * Math.PI * 2
      });
    }
  };

  DepthSystem.prototype.resize = function (w, h) {
    this.width = w;
    this.height = h;
  };

  DepthSystem.prototype._requestOrientationPermission = function () {
    if (this.orientPermRequested) return;
    this.orientPermRequested = true;
    if (typeof DeviceOrientationEvent !== "undefined" &&
        typeof DeviceOrientationEvent.requestPermission === "function") {
      try {
        DeviceOrientationEvent.requestPermission().then(function () {}).catch(function () {});
      } catch (e) {}
    }
  };

  DepthSystem.prototype._bindEvents = function () {
    var self = this;

    // Tilt parallax via deviceorientation, calibrated to current phone angle
    global.addEventListener("deviceorientation", function (ev) {
      if (ev.beta === null || ev.gamma === null ||
          typeof ev.beta !== "number" || typeof ev.gamma !== "number") {
        return;
      }
      if (!self.hasOrientation) {
        self.baseBeta = ev.beta;
        self.baseGamma = ev.gamma;
        self.hasOrientation = true;
      }
      // Subtle slow re-centering so natural posture shifts stay comfortable
      var dGamma = ev.gamma - self.baseGamma;
      var dBeta = ev.beta - self.baseBeta;
      // Map +/- 22 degrees to full [-1, 1] parallax range
      self.targetX = clamp(dGamma / 22.0, -1, 1);
      self.targetY = clamp(dBeta / 22.0, -1, 1);
    }, true);

    function getPos(ev) {
      var rect = self.canvas.getBoundingClientRect();
      var cx, cy;
      if (ev.changedTouches && ev.changedTouches.length > 0) {
        cx = ev.changedTouches[0].clientX;
        cy = ev.changedTouches[0].clientY;
      } else if (ev.touches && ev.touches.length > 0) {
        cx = ev.touches[0].clientX;
        cy = ev.touches[0].clientY;
      } else {
        cx = ev.clientX;
        cy = ev.clientY;
      }
      return { x: cx - rect.left, y: cy - rect.top };
    }

    function clearLongPress() {
      if (self.longPressTimer !== null) {
        clearTimeout(self.longPressTimer);
        self.longPressTimer = null;
      }
    }

    function onStart(ev) {
      if (ev.preventDefault) ev.preventDefault();
      self._requestOrientationPermission();
      var pos = getPos(ev);
      self.pointerDown = true;
      self.pointerStartX = pos.x;
      self.pointerStartY = pos.y;
      self.pointerMoved = false;
      self.longPressFired = false;

      clearLongPress();
      self.longPressTimer = setTimeout(function () {
        if (self.pointerDown && !self.pointerMoved) {
          self.longPressFired = true;
          if (self.cb.onLongPress) self.cb.onLongPress();
        }
      }, 1500);
    }

    function onMove(ev) {
      if (!self.pointerDown) return;
      if (ev.preventDefault) ev.preventDefault();
      var pos = getPos(ev);
      var dx = pos.x - self.pointerStartX;
      var dy = pos.y - self.pointerStartY;
      if (dx * dx + dy * dy > 144) { // > 12px counts as drag, cancels tap & long-press
        self.pointerMoved = true;
        clearLongPress();
      }
      if (self.pointerMoved && !self.hasOrientation) {
        self.dragOffsetX = clamp(dx / (self.width * 0.35), -1, 1);
        self.dragOffsetY = clamp(dy / (self.height * 0.35), -1, 1);
        self.targetX = self.dragOffsetX;
        self.targetY = self.dragOffsetY;
      }
    }

    function onEnd(ev) {
      if (!self.pointerDown) return;
      if (ev.preventDefault) ev.preventDefault();
      clearLongPress();
      var pos = getPos(ev);
      var wasTap = !self.pointerMoved && !self.longPressFired;
      self.pointerDown = false;
      if (!self.hasOrientation) {
        self.targetX = 0;
        self.targetY = 0;
      }
      if (wasTap && self.cb.onTap) {
        self.cb.onTap(pos.x, pos.y);
      }
    }

    this.canvas.addEventListener("touchstart", onStart, { passive: false });
    this.canvas.addEventListener("touchmove", onMove, { passive: false });
    this.canvas.addEventListener("touchend", onEnd, { passive: false });
    this.canvas.addEventListener("touchcancel", onEnd, { passive: false });

    this.canvas.addEventListener("mousedown", onStart);
    global.addEventListener("mousemove", onMove);
    global.addEventListener("mouseup", onEnd);
  };

  DepthSystem.prototype.update = function (dt) {
    // Smooth exponential damping
    var k = 1.0 - Math.exp(-Math.min(dt, 0.1) * 6.0);
    this.smoothX += (this.targetX - this.smoothX) * k;
    this.smoothY += (this.targetY - this.smoothY) * k;
  };

  // Max parallax offsets: stars 4 px, eyes 1 px, motes 10 px
  DepthSystem.prototype.getEyesOffset = function () {
    return {
      x: this.smoothX * 1.0,
      y: this.smoothY * 1.0
    };
  };

  DepthSystem.prototype.drawStars = function (ctx, t) {
    var ox = this.smoothX * 4.0;
    var oy = this.smoothY * 4.0;
    var w = this.width;
    var h = this.height;
    // Stars fade in gently after the opening beat
    var master = clamp((t - 0.8) / 2.5, 0, 1);
    if (master <= 0.001) return;

    ctx.save();
    for (var i = 0; i < this.stars.length; i++) {
      var s = this.stars[i];
      var tw = 0.65 + 0.35 * Math.sin(t * s.twinkleSpeed + s.phase);
      var a = s.baseAlpha * tw * master;
      ctx.fillStyle = s.warm
        ? "rgba(235,232,226," + a.toFixed(3) + ")"
        : "rgba(215,228,240," + a.toFixed(3) + ")";
      ctx.beginPath();
      ctx.arc(s.nx * w + ox, s.ny * h + oy, s.r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  DepthSystem.prototype.drawMotes = function (ctx, t) {
    var ox = this.smoothX * 10.0;
    var oy = this.smoothY * 10.0;
    var w = this.width;
    var h = this.height;
    var master = clamp((t - 2.2) / 3.0, 0, 1);
    if (master <= 0.001) return;

    ctx.save();
    for (var i = 0; i < this.motes.length; i++) {
      var m = this.motes[i];
      var mx = m.nx * w + Math.sin(t * m.speedX + m.phase) * m.driftX + ox;
      var my = m.ny * h + Math.cos(t * m.speedY + m.phase * 1.3) * m.driftY + oy;
      var a = m.alpha * master * (0.8 + 0.2 * Math.sin(t * 0.7 + m.phase));
      var grad = ctx.createRadialGradient(mx, my, 0, mx, my, m.radius);
      grad.addColorStop(0, "rgba(0,255,255," + a.toFixed(4) + ")");
      grad.addColorStop(0.45, "rgba(0,255,255," + (a * 0.38).toFixed(4) + ")");
      grad.addColorStop(1, "rgba(0,255,255,0)");
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(mx, my, m.radius, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  };

  global.DepthSystem = DepthSystem;
})(window);
