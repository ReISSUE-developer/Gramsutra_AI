/*!
 * glyph-bg.js — "Glyph Animals" ASCII flock background (drop-in, no dependencies)
 *
 * Usage (put just before </body>):
 *   <script>window.GLYPH_BG = { animal: 'moths', opacity: 1 };</script>   (optional)
 *   <script src="/glyph-bg.js" defer></script>
 *
 * Options (window.GLYPH_BG, all optional):
 *   animal     'moths' | 'rabbits' | 'turtles' | 'squid' | 'owls' | 'flyingfish' | 'eagles'  (default 'moths')
 *   opacity    0..1   canvas opacity, lower it if text over it gets busy (default 1)
 *   zIndex     CSS z-index of the canvas (default -1 = behind all page content)
 *   scatter    true/false — clicking empty page space scatters animals (default true)
 *   count      fix the number of animals (default: auto from screen size)
 *   background page background colour under the grid (default '#06070c')
 *   setPageBackground  make <html> dark and <body> transparent so the canvas shows (default true)
 *   tweaks     object of tuning overrides, e.g. { density: .6, speed: .8 }
 *
 * Runtime API:  GlyphBG.setAnimal('owls'), GlyphBG.set({ density: .5 }), GlyphBG.list
 * URL params:   ?animal=owls  ?count=12
 */
(function () {
  'use strict';
  if (window.GlyphBG) return;

  var cfg = Object.assign({
    animal: 'moths', opacity: 1, zIndex: -1, scatter: true, count: 0,
    background: '#06070c', setPageBackground: true, tweaks: {}
  }, window.GLYPH_BG || {});

  var PI = Math.PI, TAU = PI * 2;
  var min = Math.min, max = Math.max, abs = Math.abs, sin = Math.sin, cos = Math.cos,
      sqrt = Math.sqrt, floor = Math.floor, round = Math.round, atan2 = Math.atan2,
      hypot = Math.hypot, exp = Math.exp, pow = Math.pow, rnd = Math.random;
  function clamp(x, a, b) { return x < a ? a : x > b ? b : x; }
  function smooth(x) { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); }
  function fract(x) { return x - floor(x); }
  function hash(a, b, c) {
    var n = (Math.imul(a | 0, 374761393) + Math.imul(b | 0, 668265263) + Math.imul(c | 0, 1274126177)) | 0;
    n = Math.imul(n ^ (n >>> 13), 1274126177);
    return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
  }
  function angDiff(a, b) { var d = (b - a) % TAU; if (d > PI) d -= TAU; if (d < -PI) d += TAU; return d; }

  var BG = [6, 7, 12];
  (function parseBg() {
    var m = /^#?([0-9a-f]{6})$/i.exec(cfg.background || '');
    if (m) { var n = parseInt(m[1], 16); BG = [n >> 16 & 255, n >> 8 & 255, n & 255]; }
  })();

  // ---------- kinds ----------
  var PLAIN = 0, SHINE = 1, DARK = 2, LIGHT = 3, FUR = 4, SOFT = 5, BRIGHT = 6, LINE = 7;
  var RAMP = '.:;+=*%#';
  var DEF_GL = [RAMP, RAMP, '#%@', 'o*', '8#@', RAMP, '.:*', '.:+*'];

  // shape-hit output registers (no allocation in the hot loop)
  var R, G, B, K, GL, LM = 1;
  function H(r, g, b, k, gl) { R = r * LM; G = g * LM; B = b * LM; K = k; GL = gl || null; return true; }

  // ---------- shared tuning ----------
  var SHARED = {
    direction: 49, corner: false, density: 1, speed: 1, sway: .04, spread: .06, size: 1,
    farthest: .45, farBias: 1.6, grip: 2, separation: 300, shimmer: .3, sparkle: .12,
    fog: .75, trail: 1, trailFade: 1.3, grid: 1.05, detail: 1.3
  };

  // polar lobe used for wings and fins. returns normalised radius or -1; sets LT (sweep position)
  var LT = 0;
  function lobe(du, vv, a0, a1, reach, peak, roundness, scallop) {
    var ang = atan2(du, vv);
    if (ang < a0 || ang > a1) return -1;
    var t = (ang - a0) / (a1 - a0);
    var g = t < peak ? .5 * t / peak : .5 + .5 * (t - peak) / (1 - peak);
    var f = pow(sin(PI * g), roundness);
    if (scallop) f *= 1 - .05 * (.5 + .5 * cos(t * PI * 12));
    var Rr = reach * f, d = hypot(du, vv);
    if (d > Rr) return -1;
    LT = t;
    return d / Rr;
  }
  function blade(u, v, bu, bv, ang, len, wid) {
    var dx = u - bu, dy = v - bv, c = cos(ang), s = sin(ang);
    var t = (dx * c + dy * s) / len;
    if (t < 0 || t > 1) return false;
    var perp = abs(-dx * s + dy * c);
    var w = wid * (1 - .75 * t) * min(1, .45 + t * 3);
    return perp < w;
  }
  function ell(u, v, cu, cv, a, b) { var x = (u - cu) / a, y = (v - cv) / b; return x * x + y * y; }

  // ======================================================================
  // SPECIES
  // ======================================================================
  var SPECIES = {};

  // ---------------- MOTH ----------------
  SPECIES.moths = {
    label: 'Moth', scale: 1, area: 48000, speed: 90, trail: [255, 196, 156], extent: .78,
    def: { direction: 49, density: 1.05, speed: 1.05, sway: 0, spread: 0, size: 1.25, farthest: .18, farBias: 1.7,
      grip: 5, separation: 700, trail: 1.55, trailFade: .15, flutter: 0, glide: 2.75, flap: 1 },
    init: function (a) { a.glide = 0; a.glT = 0; a.fx = 0; a.fy = 0; a.open = 1; },
    update: function (a, dt, F, T) {
      var cruise = this.speed * (.55 + .45 * a.depth) * T.speed;
      if (a.glT > 0) a.glT -= dt; else if (rnd() < .35 * T.glide * dt) a.glT = .5 + .9 * rnd();
      a.glide += ((a.glT > 0 ? 1 : 0) - a.glide) * min(1, 6 * dt);
      steer(a, F.head + a.bias * T.spread, cruise, T.grip, dt, F, T, .5);
      var fl = sqrt(dt) * 520 * 1.3 * T.flutter * (1 - .7 * a.glide), dmp = exp(-3 * dt);
      a.fx = (a.fx + (rnd() * 2 - 1) * fl) * dmp; a.fy = (a.fy + (rnd() * 2 - 1) * fl) * dmp;
      a.vx += a.fx * dt; a.vy += a.fy * dt;
      var down = max(0, -sin(a.phase)) * (1 - a.glide);
      a.vx += cos(a.h) * down * 1.4 * cruise * dt; a.vy += sin(a.h) * down * 1.4 * cruise * dt;
      capSpeed(a, cruise * 1.6 + (a.st > 0 ? 300 : 0));
      var spd = hypot(a.vx, a.vy);
      a.phase += TAU * 2.6 * T.flap * (.8 + .6 * min(1, spd / cruise)) * (1 - .9 * a.glide) * dt;
      a.open = .1 + .9 * (pow(.5 + .5 * cos(a.phase), .8) * (1 - a.glide) + .96 * a.glide);
      turnTo(a, atan2(a.vy, a.vx), 6, dt);
      a.dh = a.h + .06 * sin(a.phase);
      a.lm = .6 + .4 * a.open;
      var sh = (.25 + 1.1 * down) * dt * T.trail;
      shedL(a, .1, .55 * a.open, sh); shedL(a, .1, -.55 * a.open, sh);
    },
    startle: function (a, k, ang) {
      a.vx += cos(ang) * k * 420 * a.depth; a.vy += sin(ang) * k * 420 * a.depth;
      a.st = .6 + .6 * rnd(); a.glT = 0;
    },
    shape: function (a, u, v) {
      var av = abs(v), du = u - .15;
      if (du * du + v * v < .0016) return H(112, 70, 50, FUR, '%#8');
      if (u > -.04 && u < .11 && av < .05) return H(112, 70, 50, FUR, '%#8');
      if (u <= -.04 && u > -.34) {
        var w = .016 + .03 * (u + .34) / .3;
        if (av < w) return (floor(u * 22) & 1) ? H(70, 42, 32, FUR) : H(150, 98, 72, FUR, '%#8');
      }
      var vv = av / max(.05, a.open), r = lobe(u - .05, vv, -.78, .46, .64, .7, .3, 0);
      if (r >= 0) {
        if (r > .86) {
          if (r > .9 && fract(LT * 9) < .32) return H(252, 230, 204, LIGHT);
          return H(84, 46, 32, DARK);
        }
        if (r < .1) return H(120, 72, 50, DARK);
        if (abs(r - (.5 + .04 * sin(LT * 20))) < .045) return H(150, 88, 60, DARK);
        return H(200 + 48 * r, 132 + 46 * r, 96 + 40 * r, SHINE);
      }
      r = lobe(u + .05, vv, -1.55, -.3, .38, .5, .55, 1);
      if (r >= 0) {
        if (r > .86) return H(84, 46, 32, DARK);
        if (abs(LT - .55) < .13 && abs(r - .55) < .14) return H(60, 30, 24, DARK, '@');
        if (r < .1) return H(120, 72, 50, DARK);
        return H(186 + 48 * r, 120 + 46 * r, 88 + 40 * r, SHINE);
      }
      return false;
    },
    extras: function (a) {
      var wob = .01 * sin(a.phase * .5 + a.id);
      for (var s = -1; s <= 1; s += 2) {
        lineL(a, .17, s * .014, .36, s * (.13 + wob), 214, 170, 130);
        if (a.span * a.sd > 70) for (var i = 1; i <= 3; i++) {
          var t = i / 4, bu = .17 + .19 * t, bv = s * (.014 + (.116 + wob) * t);
          lineL(a, bu, bv, bu - .03, bv + s * .03, 190, 150, 115);
        }
      }
    }
  };

  // ---------------- RABBIT ----------------
  SPECIES.rabbits = {
    label: 'Rabbit', scale: 1.15, area: 80000, speed: 95, trail: [226, 190, 168], extent: .56, side: true,
    def: { direction: 0, detail: 1.7, fog: .12, density: 1.6, sway: 0, spread: 0, farthest: .3, farBias: .8,
      grip: 3, separation: 420, trail: 1.2, trailFade: .35, shimmer: .1, sparkle: .03, burst: 1, pause: 1, hop: 1, scare: .6 },
    init: function (a) { a.run = rnd() < .6; a.timer = rnd(); a.gait = rnd(); a.air = 0; a.alarm = 0; a.flee = 0; a.face = 1; a.stretch = 0; },
    update: function (a, dt, F, T) {
      var cruise = this.speed * (.55 + .45 * a.depth) * T.speed, fleeing = a.flee > 0;
      if (fleeing) {
        a.flee -= dt;
        var f = max(0, a.flee / a.fleeDur), sp = max(cruise, a.fleeSpd * f * f);
        a.vx += (cos(a.fleeAng) * sp - a.vx) * 8 * dt; a.vy += (sin(a.fleeAng) * sp - a.vy) * 8 * dt;
      } else {
        a.timer -= dt;
        if (a.timer <= 0) {
          if (a.run && T.pause > 0) { a.run = false; a.timer = (.3 + 1.1 * rnd()) * T.pause; }
          else { a.run = true; a.timer = (.5 + 1.1 * rnd()) * T.burst; }
        }
        if (a.run) steer(a, F.head + a.bias * T.spread, cruise, 2 * T.grip, dt, F, T, .5);
        else { var d = exp(-7 * dt); a.vx *= d; a.vy *= d; }
      }
      var spd = hypot(a.vx, a.vy);
      a.air += ((spd > 12 ? 1 : 0) - a.air) * min(1, 8 * dt);
      if (a.air > .03) {
        var prev = floor(a.gait);
        a.gait += dt * max(spd, 30 * a.air) * T.hop / max(4, .32 * a.span);
        if (floor(a.gait) !== prev) stamp(a.x, a.y + .17 * a.span, 0, .5 * a.depth * T.trail);
      } else if (fract(a.gait) > .02) a.gait = floor(a.gait) + min(1, fract(a.gait) + dt * 3);
      if (abs(a.vx) > 3) a.face = a.vx > 0 ? 1 : -1;
      turnTo(a, atan2(a.vy, a.vx), fleeing ? 10 : 3, dt);
      a.alarm = max(0, a.alarm - .7 * dt);
      var hp = fract(a.gait);
      a.liftY = -.16 * a.span * sin(PI * hp) * a.air;
      a.sd = 1 + .08 * sin(PI * hp) * a.air;
      a.stretch = sin(TAU * hp - .4) * a.air;
      a.dh = clamp(a.face * .35 * atan2(a.vy, abs(a.vx) + 1e-3), -.6, .6);
    },
    startle: function (a, k, ang, T) {
      if (T.scare <= 0) return;
      var cruise = this.speed * (.55 + .45 * a.depth) * T.speed;
      a.fleeAng = ang + (rnd() * 2 - 1) * .35;
      a.fleeSpd = cruise * (2.5 + 3 * k) * T.scare;
      a.flee = a.fleeDur = (1 + 1.5 * k) * sqrt(T.scare);
      a.alarm = 1; a.run = true; a.timer = a.flee + .3;
    },
    shape: function (a, u, v) {
      var air = a.air, st = a.stretch;
      var ea = .35 + .35 * air + .25 * a.alarm;
      // ears (near first)
      for (var e = 0; e < 2; e++) {
        var bu = e ? .105 : .13, bv = e ? -.11 : -.12, ang = ea + (e ? .12 : 0);
        var dxu = -sin(ang), dyv = -cos(ang), pu = u - bu, pv = v - bv;
        var t = (pu * dxu + pv * dyv) / .24;
        if (t >= 0 && t <= 1) {
          var perp = abs(-pu * dyv + pv * dxu), w = .034 * (1 - .45 * t) * (t > .85 ? sqrt(max(0, 1 - (t - .85) / .15)) * 1.1 : 1);
          if (perp < w) {
            if (!e && perp < .012 && t > .15 && t < .85) return H(244, 150, 156, LIGHT);
            return e ? H(203, 163, 148, FUR, '%8') : H(248, 199, 181, FUR, '%8');
          }
        }
      }
      if (ell(u, v, .17, -.07, .09, .072) <= 1) {
        if (u > .245 && v > -.075) return H(244, 150, 156, LIGHT);
        return H(248, 199, 181, FUR, '%8');
      }
      if (ell(u, v, -.28, -.01, .048, .048) <= 1) return H(255, 250, 246, LIGHT, '*@');
      var ba = .2 * (1 + .12 * st), bb = .125 * (1 - .05 * st);
      var hu = -.12 - .1 * max(0, st) * air;
      if (ell(u, v, hu, .17, .1 + .03 * max(0, st), .03) <= 1) return H(226, 176, 158, FUR, '%8');
      if (ell(u, v, -.05, .02, ba, bb) <= 1 || ell(u, v, -.15, .05, .12, .12) <= 1) {
        if (v > .08) return H(206, 150, 132, FUR);
        return H(248, 199, 181, FUR, '%8');
      }
      return false;
    },
    extras: function (a) {
      var reach = .05 * a.air * max(0, -a.stretch);
      lineL(a, .07, .1, .1 + reach, .17, 230, 180, 162);
      spotL(a, .2, -.09, 250, 236, 228, 30, 20, 20, '●');
    }
  };

  // ---------------- SEA TURTLE ----------------
  var pellets = [];
  SPECIES.turtles = {
    label: 'Sea turtle', scale: 1.6, area: 110000, speed: 46, trail: [110, 200, 186], extent: .58,
    def: { direction: 49, fog: .64, density: 1.4, speed: 1.4, spread: 0, sway: 0, farthest: .33, farBias: 1.3, grip: 2.65,
      separation: 780, trail: 3, trailFade: .4, shimmer: .35, sparkle: .08, meander: .4, beat: 1, food: 200 },
    init: function (a, F) { a.h = F.head; },
    update: function (a, dt, F, T) {
      var cruise = this.speed * (.55 + .45 * a.depth) * T.speed;
      var aim = F.head + a.bias * T.spread + T.meander * .6 * sin(.35 * F.t + 1.7 * a.id);
      var best = null, bd = T.food;
      for (var i = 0; i < pellets.length; i++) {
        var p = pellets[i], d = hypot(p.x - a.x, p.y - a.y);
        if (d < bd) { bd = d; best = p; }
      }
      var c = 0;
      if (best) {
        c = 1 - bd / T.food; aim = atan2(best.y - a.y, best.x - a.x);
        if (bd < .32 * a.span + 6) { pellets.splice(pellets.indexOf(best), 1); stamp(best.x, best.y, 1, .7); }
      }
      sep(a, F, T, .5);
      var ax = cos(aim) + SX / 400, ay = sin(aim) + SY / 400;
      turnTo(a, atan2(ay, ax), best ? .9 * T.grip + (2.6 - .9 * T.grip) * c : .9 * T.grip, dt);
      var spd = cruise * (.85 + .25 * sin(.5 * F.t + a.id)) * (1 + .8 * c);
      a.vx = cos(a.h) * spd; a.vy = sin(a.h) * spd;
      a.phase += (1.4 + spd / 40) * T.beat * dt;
      a.dh = a.h;
      shedL(a, -.32, 0, .6 * dt * T.trail);
    },
    onTap: function (x, y) {
      var n = 7 + floor(rnd() * 5);
      for (var i = 0; i < n; i++) {
        var ang = rnd() * TAU, r = rnd() * 70, sp = 4 + rnd() * 10;
        pellets.push({ x: x + cos(ang) * r, y: y + sin(ang) * r, vx: cos(ang) * sp, vy: sin(ang) * sp, life: 0 });
        stamp(x + cos(ang) * r, y + sin(ang) * r, 1, .5);
      }
      while (pellets.length > 60) pellets.shift();
    },
    bgUpdate: function (dt) {
      var d = exp(-.8 * dt);
      for (var i = pellets.length - 1; i >= 0; i--) {
        var p = pellets[i]; p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= d; p.vy *= d; p.life += dt;
        if (p.life > 14) pellets.splice(i, 1);
      }
    },
    bgDraw: function () {
      for (var i = 0; i < pellets.length; i++) {
        var p = pellets[i], f = p.life / 14, fade = f > .7 ? 1 - (f - .7) / .3 : 1;
        dot(p.x, p.y, f > .7 ? '.' : 'o', 190 * fade + BG[0] * (1 - fade), 226 * fade + BG[1] * (1 - fade), 150 * fade + BG[2] * (1 - fade));
      }
    },
    shape: function (a, u, v) {
      var x = (u + .02) / .28, y = v / .22, nr = sqrt(x * x + y * y);
      if (nr <= 1) {
        if (nr > .83) return H(74, 132, 100, DARK, '=');
        var ay = abs(y);
        if (abs(ay - .34) < .06) return H(40, 84, 62, DARK);
        var per = ay < .34 ? 1 / 1.7 : 1 / 1.4;
        if (fract((x + 1) / per) < .1) return H(40, 84, 62, DARK);
        var m = .86 + .32 * (1 - nr);
        return H(109 * m, 176 * m, 138 * m, SHINE);
      }
      if (ell(u, v, .33, 0, .085, .07) <= 1 || (u > .2 && u < .33 && abs(v) < .045)) return H(142, 200, 164, PLAIN);
      var fa = 1.25 - .6 * sin(a.phase), ra = 2.5 + .28 * sin(a.phase + 1.4);
      if (blade(u, v, .12, .17, fa, .24, .06) || blade(u, v, .12, -.17, -fa, .24, .06)) return H(122, 182, 148, PLAIN);
      if (blade(u, v, -.2, .13, ra, .11, .05) || blade(u, v, -.2, -.13, -ra, .11, .05)) return H(122, 182, 148, PLAIN);
      if (u > -.37 && u < -.28 && abs(v) < .03 * (u + .37) / .09) return H(122, 182, 148, PLAIN);
      return false;
    },
    extras: function (a) {
      spotL(a, .37, .045, 142, 200, 164, 12, 20, 16, '●');
      spotL(a, .37, -.045, 142, 200, 164, 12, 20, 16, '●');
    }
  };

  // ---------------- SQUID ----------------
  var snow = [];
  SPECIES.squid = {
    label: 'Squid', scale: 1.55, area: 95000, speed: 55, trail: [255, 140, 196], extent: .6,
    def: { direction: 131, speed: 1.05, sway: .04, spread: .08, farthest: .3, farBias: 1.4, grip: 1.4, trail: .8, trailFade: .6,
      sparkle: .1, prate: 1, ppower: 1, pglow: 1, arm: 1 },
    init: function (a, F) { a.pp = rnd(); a.sq = 0; a.glow = 0; a.h = F.head; a.tr = 0; },
    update: function (a, dt, F, T) {
      var cruise = this.speed * (.55 + .45 * a.depth) * T.speed, rate = .6 * T.prate * (.9 + .2 * a.roll);
      a.pp += dt * rate;
      var cyc = fract(a.pp);
      a.sq = cyc < .22 ? smooth(cyc / .22) : 1 - smooth((cyc - .22) / .78);
      a.glow = (cyc < .16 ? smooth(cyc / .16) : exp(-4.5 * (cyc - .16) / max(.05, rate))) * T.pglow;
      if (cyc < .22) { var j = 6.2 * cruise * T.ppower; a.vx += cos(a.h) * j * dt; a.vy += sin(a.h) * j * dt; }
      sep(a, F, T, .5);
      a.vx += (SX - 1.4 * a.vx) * dt; a.vy += (SY - 1.4 * a.vy) * dt;
      var before = a.h;
      turnTo(a, F.head + a.bias * T.spread, .6 * T.grip, dt);
      a.tr += (angDiff(before, a.h) / dt - a.tr) * min(1, 3 * dt);
      a.dh = a.h;
      // tentacle clubs shed a little trail
      shedL(a, -.06 - .78 * T.arm, 0, .25 * dt * T.trail);
    },
    startle: function (a, k) { a.pp = Math.ceil(a.pp); a.vx += cos(a.h) * 260 * k * a.depth; a.vy += sin(a.h) * 260 * k * a.depth; },
    bgUpdate: function (dt, F) {
      var want = floor(F.W * F.H / 6000);
      while (snow.length < want) snow.push({ x: rnd() * F.W, y: rnd() * F.H, s: 3 + rnd() * 9, d: rnd(), star: rnd() < .08, p: rnd() * TAU });
      if (snow.length > want) snow.length = want;
      for (var i = 0; i < snow.length; i++) {
        var p = snow[i]; p.y += p.s * dt; p.x += sin(F.t * .5 + p.p) * 4 * dt;
        if (p.y > F.H + 5) { p.y = -5; p.x = rnd() * F.W; }
      }
    },
    bgDraw: function (F) {
      for (var i = 0; i < snow.length; i++) {
        var p = snow[i], f = .25 + .45 * p.d * (.7 + .3 * sin(F.t * 2 + p.p * 7));
        dot(p.x, p.y, p.star ? '*' : '.', mixc(255, 0, f), mixc(176, 1, f), mixc(214, 2, f));
      }
    },
    shape: function (a, u, v) {
      var av = abs(v);
      if (u > -.02 && u < .52) {
        var s = (.52 - u) / .54; // 0 at tip, 1 at head end
        var hw = .1 * (1 - .16 * a.sq) * sqrt(max(0, 1 - pow(1 - s, 2.4)));
        var sm = 1 - s, fin = sm > .62 ? .11 * sin(PI * min(1, (sm - .62) / .38) * .5 + PI * .5 * 0) * ((sm - .62) / .38) : 0;
        if (av < hw) {
          if (av > hw * .8) return H(255, 200, 226, BRIGHT, ':;');
          if (av < .012) return H(255, 200, 226, BRIGHT, '|');
          if (hash(a.id, round(u * 40), round(v * 40) + floor(SIM_T * 2) * 131) < .14) return H(150, 40, 96, DARK, '%#');
          var m = .85 + .3 * (1 - av / hw);
          return H(232 * m, 106 * m, 160 * m, SHINE);
        }
        if (fin > 0 && av < hw + fin * (1 - (sm - .62) / .38 * .3)) return H(240, 136, 184, SOFT);
        if (a.glow > .05 && av < hw * 1.5 + .03) return H(255 * a.glow, 160 * a.glow, 204 * a.glow, LINE, '.');
      }
      if (ell(u, v, -.06, 0, .06, .07) <= 1) return H(220, 96, 150, PLAIN);
      return false;
    },
    extras: function (a, T) {
      var arm = T.arm, sq = a.sq, ph = SIM_T * TAU * .6;
      for (var i = 0; i < 8; i++) {
        var side = i < 4 ? -1 : 1, k = (i % 4) / 3;
        var off = side * (.012 + .05 * k) * (1 - .55 * sq);
        var len = .42 * arm * (1 + .15 * (hash(a.id, i, 7) * 2 - 1));
        var pu = -.1, pv = off;
        for (var s = 1; s <= 12; s++) {
          var t = s / 12, nu = -.1 - len * t;
          var nv = off * (1 + t * .8) + .035 * sin(ph - 3.5 * sq + 1.3 * i + t * 3) * t - a.tr * .04 * t * t;
          var f = 1 - .6 * t;
          lineL(a, pu, pv, nu, nv, 232 * f + BG[0] * (1 - f), 104 * f + BG[1] * (1 - f), 168 * f + BG[2] * (1 - f));
          pu = nu; pv = nv;
        }
      }
      for (var tt = -1; tt <= 1; tt += 2) {
        var L = .78 * arm, u0 = -.1, v0 = tt * .02, uu = u0, vv = v0;
        for (var st = 1; st <= 22; st++) {
          var q = st / 22;
          uu = u0 - L * q; vv = v0 + tt * .03 * q + .03 * sin(ph * .8 + q * 4 + tt) * q - a.tr * .06 * q * q;
          if (st % 2 === 0) dotL(a, uu, vv, q < .5 ? ':' : '|', 232, 104, 168);
        }
        dotL(a, uu + .02, vv, 'o', 255, 160, 204); dotL(a, uu, vv, '@', 255, 160, 204); dotL(a, uu - .02, vv, 'o', 255, 160, 204);
      }
      spotL(a, -.055, .06, 255, 220, 236, 20, 6, 14, '●');
      spotL(a, -.055, -.06, 255, 220, 236, 20, 6, 14, '●');
    }
  };

  // ---------------- OWL ----------------
  SPECIES.owls = {
    label: 'Owl', scale: 2.1, area: 130000, speed: 70, trail: [236, 212, 170], extent: .66,
    def: { direction: 49, fog: .26, density: 1.5, sway: 0, spread: 0, farthest: .32, farBias: 2.4, grip: 5, separation: 720,
      trail: .6, trailFade: 1.2, sparkle: .08, hover: 1.3, cruising: .5, swoop: 1.3, beat: 1 },
    init: function (a, F, T) { a.state = 'hover'; a.timer = this.hoverTime(T) * rnd(); a.tuck = 0; a.open = 1; a.h = F.head; },
    hoverTime: function (T) { return min(3, max(.15, -Math.log(1 - rnd()) * .7)) * T.hover; },
    update: function (a, dt, F, T) {
      var cruise = this.speed * (.55 + .45 * a.depth) * T.speed, aim = F.head + a.bias * T.spread;
      a.timer -= dt;
      if (a.timer <= 0) {
        if (a.state === 'hover') { a.state = 'swoop'; a.timer = .15 + .3 * rnd(); }
        else if (a.state === 'swoop') {
          if (rnd() < T.cruising) { a.state = 'cruise'; a.timer = 1.2 + 3.3 * rnd(); }
          else { a.state = 'hover'; a.timer = this.hoverTime(T); }
        } else {
          if (rnd() < .35) { a.state = 'swoop'; a.timer = .15 + .3 * rnd(); }
          else { a.state = 'hover'; a.timer = this.hoverTime(T); }
        }
      }
      var sw = a.state === 'swoop';
      if (a.state === 'hover') {
        steer(a, aim, cruise * .25, T.grip, dt, F, T, .5);
        a.vx += 40 * sin(F.t * 1.3 + a.id) * dt; a.vy += 40 * sin(F.t * 2.6 + a.id * 2) * dt;
        turnTo(a, aim, 3, dt);
      } else if (sw) {
        steer(a, aim, 4 * cruise * T.swoop, T.grip * 2, dt, F, T, .5);
        turnTo(a, atan2(a.vy, a.vx), 14, dt);
        shedL(a, -.1, 0, 1.2 * dt * T.trail);
      } else {
        steer(a, aim + .4 * sin(.7 * F.t + a.id), cruise, T.grip, dt, F, T, .5);
        turnTo(a, atan2(a.vy, a.vx), 4, dt);
      }
      a.tuck += ((sw ? 1 : 0) - a.tuck) * min(1, 6 * dt);
      a.phase += TAU * (a.state === 'hover' ? 3.4 : 2.2) * T.beat * (1 - .85 * a.tuck) * dt;
      a.open = max(.3, (.55 + .45 * pow(.5 + .5 * cos(a.phase), .8)) * (1 - .5 * a.tuck));
      a.dh = a.h;
    },
    startle: function (a, k, ang, T, F) { a.state = 'swoop'; a.timer = .25 + .3 * k; a.h = F.head; },
    shape: function (a, u, v) {
      var av = abs(v), dr = hypot(u - .13, v);
      if (dr < .1) {
        if (u > .17 && u < .215 && av < .016) return H(90, 70, 40, DARK, 'v');
        if (dr > .08) return H(128, 100, 70, DARK);
        return H(244, 232, 206, PLAIN);
      }
      if (ell(u, v, -.06, 0, .16, .085) <= 1) {
        if (fract((u + av * .8) * 14) < .22) return H(150, 118, 82, DARK, 'v');
        return H(217, 195, 160, FUR, '%8');
      }
      if (u > -.34 && u < -.18 && av < .05 + .02 * (-.18 - u) / .16) {
        if (fract(u * 18) < .3) return H(150, 118, 82, DARK);
        return H(200, 176, 140, PLAIN);
      }
      var L = .5 * a.open;
      if (av > .06 && av < .06 + L) {
        var s = (av - .06) / L, le = .12 - .04 * s - .06 * s * s, te = -.18 + .08 * s + .012 * cos(s * PI * 14);
        if (s > .8) {
          var q = (s - .8) / .2, mid = (le + te) / 2, half = (le - te) / 2 * sqrt(max(0, 1 - q * q));
          le = mid + half; te = mid - half;
        }
        if (u > te && u < le) {
          var f = (u - te) / (le - te);
          if (s > .8 && (s - .8) / .2 > .25 && fract(f * 5) < .25) return false;
          if (s < .45 && f > .7) return H(238, 220, 184, PLAIN);
          if (fract(s * 7) < .22 && f < .6) return H(150, 118, 82, DARK);
          var m = .85 + .25 * f;
          return H(217 * m, 195 * m, 160 * m, PLAIN);
        }
      }
      return false;
    },
    extras: function (a) {
      dotL(a, .225, .06, '^', 200, 170, 130); dotL(a, .225, -.06, '^', 200, 170, 130);
      spotL(a, .135, .045, 250, 186, 58, 14, 10, 6, '●');
      spotL(a, .135, -.045, 250, 186, 58, 14, 10, 6, '●');
    }
  };

  // ---------------- FLYING FISH ----------------
  SPECIES.flyingfish = {
    label: 'Flying fish', scale: 1.25, area: 85000, speed: 80, trail: [120, 214, 226], extent: .56,
    def: { direction: 131, fog: 0, size: 1.2, density: 1.3, sway: 0, spread: 0, farthest: .35, farBias: 1.4, separation: 450,
      trail: 3.45, trailFade: .4, shimmer: .25, sparkle: .1, often: 1, leapLen: .6, leapH: 1 },
    init: function (a, F, T) { a.leap = false; a.timer = rnd() * 1.5; a.h = a.aim = F.head; a.s = 0; a.wo = .42; },
    startLeap: function (a, F, T, aim, power) {
      var d = a.span * (2.4 + 1.2 * rnd()) * T.leapLen * T.speed * (power || 1);
      var mults = T.separation > 0 ? [1, .8, 1.2, .65, 1.35] : [1], best = 1, bestRoom = -1;
      for (var i = 0; i < mults.length; i++) {
        var tx = a.x + cos(aim) * d * mults[i], ty = a.y + sin(aim) * d * mults[i], room = 1e9;
        for (var j = 0; j < F.animals.length; j++) {
          var b = F.animals[j]; if (b === a) continue;
          var bx = b.leap ? b.x1 : b.x, by = b.leap ? b.y1 : b.y;
          room = min(room, hypot(bx - tx, by - ty));
        }
        if (room > bestRoom) { bestRoom = room; best = mults[i]; }
      }
      a.x0 = a.x; a.y0 = a.y; a.x1 = a.x + cos(aim) * d * best; a.y1 = a.y + sin(aim) * d * best;
      a.dur = (.42 + .13 * rnd()) * sqrt(T.leapLen) / (power > 1 ? 1.2 : 1);
      a.s = 0; a.leap = true; a.h = aim;
    },
    update: function (a, dt, F, T) {
      if (!a.leap) {
        a.timer -= dt; turnTo(a, a.aim, 3, dt);
        a.vx = a.vy = 0;
        if (a.timer <= 0) this.startLeap(a, F, T, F.head + clamp(angDiff(F.head, a.aim), -.35, .35), 1);
        a.fogX = .22; a.dh = a.h + .05 * sin(F.t * 2 + a.id); a.sd = 1; a.wo += (.42 - a.wo) * min(1, 4 * dt);
      } else {
        a.s += dt / a.dur;
        var s = min(1, a.s), px = a.x, py = a.y;
        a.x = a.x0 + (a.x1 - a.x0) * s; a.y = a.y0 + (a.y1 - a.y0) * s;
        a.vx = (a.x - px) / dt; a.vy = (a.y - py) / dt;
        var arc = 4 * s * (1 - s) * T.leapH;
        a.sd = 1 + .35 * arc;
        a.fogX = s < .1 ? .22 * (1 - s / .1) : s > .9 ? .22 * (s - .9) / .1 : 0;
        a.wo = s < .06 ? .42 : s < .16 ? .42 + .58 * (s - .06) / .1 : s < .72 ? 1 : s < .82 ? 1 - .58 * (s - .72) / .1 : .42;
        a.dh = a.h;
        shedL(a, -.3, 0, .5 * dt * T.trail * (1 - a.fogX * 4));
        if (a.s >= 1) {
          a.leap = false; stamp(a.x, a.y, 2, .7 * a.depth * T.trail);
          a.aim = F.head + (rnd() * 2 - 1) * .7 * T.spread;
          a.timer = (.5 + 1.7 * rnd()) / max(.05, T.often * T.speed);
        }
      }
    },
    startle: function (a, k, ang, T, F) { if (!a.leap) this.startLeap(a, F, T, ang, 1 + k); },
    shape: function (a, u, v) {
      var av = abs(v);
      if (u > -.3 && u < .32) {
        var s = (u + .3) / .62, hw = .082 * pow(sin(PI * s), .7);
        if (av < hw) {
          var rel = av / hw;
          if (rel < .3) return H(62, 150, 150, DARK, '=:');
          if (rel > .8) return H(224, 250, 246, LIGHT, 'o.');
          return H(133, 227, 221, SHINE);
        }
      }
      if (u <= -.27 && u > -.49) {
        var q = (-.27 - u) / .19, lim = v > 0 ? 1.15 : 1;
        if (q <= lim && abs(av - (.015 + .075 * q)) < .022 * (1 - .3 * q)) return H(110, 200, 196, SHINE);
      }
      var vv = av / max(.05, a.wo), r = lobe(u - .12, vv, -1.2, -.12, .46, .36, .5, 1);
      if (r >= 0) {
        if (fract(LT * 8) < .14) return H(92, 190, 186, LINE);
        return H(160, 238, 232, SOFT, '.:');
      }
      r = lobe(u + .1, av / max(.3, a.wo), -1.3, -.3, .2, .4, .5, 0);
      if (r >= 0) return H(160, 238, 232, SOFT, '.:');
      return false;
    },
    extras: function (a) {
      spotL(a, .24, .032, 133, 227, 221, 8, 20, 24, '●');
      spotL(a, .24, -.032, 133, 227, 221, 8, 20, 24, '●');
    }
  };

  // ---------------- EAGLE ----------------
  SPECIES.eagles = {
    label: 'Eagle', scale: 1.5, area: 60000, speed: 82, trail: [200, 204, 226], extent: .68,
    def: { direction: 49, detail: 1.7, density: .75, speed: 1.4, sway: 0, spread: 0, farthest: .35, farBias: 1.3, grip: 3,
      separation: 150, trail: 0, shimmer: .1, sparkle: .04, beat: .85, glide: 1.6 },
    init: function (a, F) { a.glide = 0; a.glT = 0; a.pace = .8 + .4 * rnd(); a.arm = 1; a.h = F.head; },
    update: function (a, dt, F, T) {
      var cruise = this.speed * (.55 + .45 * a.depth) * T.speed;
      steer(a, F.head + a.bias * T.spread, cruise, T.grip, dt, F, T, .45);
      capSpeed(a, 1.6 * cruise + (a.st > 0 ? 300 : 0));
      turnTo(a, atan2(a.vy, a.vx), 2, dt);
      if (a.glT > 0) a.glT -= dt; else if (rnd() < .25 * T.glide * dt) a.glT = 1 + 1.5 * rnd();
      a.glide += ((a.glT > 0 ? 1 : 0) - a.glide) * min(1, 3 * dt);
      a.phase += TAU * 1.25 * T.beat * a.pace * (1 - .92 * a.glide) * dt;
      var flap = pow(.5 + .5 * cos(a.phase), .8);
      a.arm = max(.12, .25 + .75 * (flap * (1 - a.glide) + a.glide));
      a.lm = .82 + .18 * a.arm; a.dh = a.h;
      if (T.trail > 0) shedL(a, -.3, 0, .4 * dt * T.trail);
    },
    startle: function (a, k, ang) { a.vx += cos(ang) * k * 300 * a.depth; a.vy += sin(ang) * k * 300 * a.depth; a.st = .8; },
    shape: function (a, u, v) {
      var av = abs(v);
      if (ell(u, v, .215, 0, .075, .048) <= 1) return H(252, 252, 255, LIGHT, 'o.');
      if (u >= .28 && u < .315 && av < .018) return u > .3 ? H(240, 190, 70, LIGHT, 'v') : H(240, 190, 70, LIGHT, '@');
      if (ell(u, v, 0, 0, .17, .062) <= 1) return fract(u * 14) < .2 ? H(214, 216, 226, PLAIN, 'v') : H(236, 238, 246, PLAIN);
      if (u < -.14 && u > -.38) {
        var q = (-.14 - u) / .24;
        if (av < .04 + .08 * q) {
          if (q > .9 && fract(v * 40) < .3) return false;
          return H(236, 238, 246, PLAIN);
        }
      }
      var L = .49 * a.arm;
      if (av > .05 && av < .05 + L) {
        var s = (av - .05) / L, le = .13 + .02 * s - .07 * s * s, te = -.115 + .025 * s;
        if (s < .74) te += .012 * cos(s * 8 * TAU);
        var qq = 0;
        if (s > .7) {
          qq = (s - .7) / .3; var mid = (le + te) / 2, half = (le - te) / 2 * sqrt(max(0, 1 - qq * qq));
          le = mid + half; te = mid - half;
        }
        if (u > te && u < le) {
          var f = (u - te) / (le - te);
          if (qq > .2 && fract(f * 6) < .3) return false;
          if (s > .7) return H(112, 120, 144, DARK);
          if (f < .4) return H(150, 158, 180, DARK, '=#');
          return H(236, 238, 246, PLAIN);
        }
      }
      return false;
    },
    extras: function (a) {
      lineL(a, -.12, .03, -.2, .045, 240, 190, 70); lineL(a, -.12, -.03, -.2, -.045, 240, 190, 70);
      var S = a.span * a.sd;
      if (S > 60) {
        var ev = max(.026, F.cw / S);
        spotL(a, .225, ev, 240, 190, 70, 20, 16, 10, '●'); spotL(a, .225, -ev, 240, 190, 70, 20, 16, 10, '●');
      }
    }
  };

  var KEYS = ['moths', 'rabbits', 'turtles', 'squid', 'owls', 'flyingfish', 'eagles'];

  // ======================================================================
  // ENGINE
  // ======================================================================
  var canvas = document.createElement('canvas');
  canvas.className = 'glyph-bg-field';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.style.cssText = 'position:fixed;inset:0;width:100vw;height:100vh;display:block;pointer-events:none;' +
    'z-index:' + cfg.zIndex + ';opacity:' + cfg.opacity + ';font-family:"Geist Mono",ui-monospace,Menlo,monospace;';
  var ctx = canvas.getContext('2d');
  var bgc = document.createElement('canvas'), bctx = bgc.getContext('2d');

  var F = { W: 0, H: 0, cw: 9, ch: 13, cols: 0, rows: 0, t: 0, head: 0, animals: [] };
  var SIM_T = 0, dpr = 1, fontFamily = '"Geist Mono", ui-monospace, Menlo, monospace';
  var SP = null, T = null, nextId = 1;
  var st, fr, fg, fb, gr, gg, gb, spk, gc, energy, energy2;
  var reduce = window.matchMedia && !cfg.alwaysAnimate ? window.matchMedia('(prefers-reduced-motion: reduce)') : { matches: false };

  function buildTuning() {
    T = Object.assign({}, SHARED, SP.def, cfg.tweaks || {});
  }

  function resize() {
    var W = window.innerWidth, Hh = window.innerHeight;
    dpr = min(2, window.devicePixelRatio || 1);
    F.W = W; F.H = Hh;
    canvas.width = round(W * dpr); canvas.height = round(Hh * dpr);
    F.cw = clamp(round(W / 124 / T.detail), 5, 24); F.ch = round(F.cw * 1.45);
    F.cols = Math.ceil(W / F.cw) + 1; F.rows = Math.ceil(Hh / F.ch) + 1;
    var n = F.cols * F.rows;
    st = new Uint8Array(n); fr = new Float32Array(n); fg = new Float32Array(n); fb = new Float32Array(n);
    gr = new Float32Array(n); gg = new Float32Array(n); gb = new Float32Array(n); spk = new Float32Array(n);
    gc = new Array(n); energy = new Float32Array(n); energy2 = new Float32Array(n);
    paintBg();
    population();
  }

  function paintBg() {
    bgc.width = canvas.width; bgc.height = canvas.height;
    bctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    bctx.fillStyle = 'rgb(' + BG + ')'; bctx.fillRect(0, 0, F.W, F.H);
    bctx.fillStyle = 'rgba(255,255,255,' + (.055 * T.grid) + ')';
    var lw = 1 / dpr;
    for (var x = 0; x <= F.W; x += F.cw) bctx.fillRect(x, 0, lw, F.H);
    for (var y = 0; y <= F.H; y += F.ch) bctx.fillRect(0, y, F.W, lw);
  }

  function baseSize() { return clamp(min(F.W, F.H) * .2, 80, 190) * SP.scale; }

  function courseAngle() {
    if (T.corner) return atan2(-F.H, F.W);
    return -T.direction * PI / 180;
  }

  function newAnimal(anywhere) {
    var a = { id: nextId++, roll: rnd(), bias: rnd() * 2 - 1, phase: rnd() * TAU, x: 0, y: 0, vx: 0, vy: 0,
      h: F.head, dh: F.head, sd: 1, liftY: 0, fogX: 0, lm: 1, st: 0, face: 1 };
    updateSpan(a);
    if (anywhere) { a.x = rnd() * F.W; a.y = rnd() * F.H; } else placeUpwind(a);
    var c = SP.speed * (.55 + .45 * a.depth) * T.speed;
    a.vx = cos(F.head) * c; a.vy = sin(F.head) * c;
    if (SP.init) SP.init(a, F, T);
    return a;
  }
  function updateSpan(a) {
    a.depth = T.farthest + (1 - T.farthest) * pow(a.roll, T.farBias);
    a.span = baseSize() * a.depth * T.size;
  }
  function placeUpwind(a) {
    var dx = cos(F.head), dy = sin(F.head), W = F.W, Hh = F.H, m = a.span * .8;
    var wl = max(0, dx) * Hh, wr = max(0, -dx) * Hh, wt = max(0, dy) * W, wb = max(0, -dy) * W, tot = wl + wr + wt + wb || 1;
    var r = rnd() * tot;
    if ((r -= wl) < 0) { a.x = -m; a.y = rnd() * Hh; }
    else if ((r -= wr) < 0) { a.x = W + m; a.y = rnd() * Hh; }
    else if ((r -= wt) < 0) { a.x = rnd() * W; a.y = -m; }
    else { a.x = rnd() * W; a.y = Hh + m; }
  }
  function population() {
    if (!F.W) return;
    var b = baseSize() / SP.scale / 160;
    var target = cfg.count ? cfg.count : clamp(round(F.W * F.H / (SP.area * b * b) * T.density), 1, 200);
    var A = F.animals;
    while (A.length > target) A.splice(floor(rnd() * A.length), 1);
    while (A.length < target) A.push(newAnimal(F.t < .5 || rnd() < .5));
    A.sort(function (p, q) { return p.roll - q.roll; });
  }

  // ---- motion helpers ----
  var SX = 0, SY = 0;
  function sep(a, F, T, reach) {
    SX = 0; SY = 0;
    if (!T.separation) return;
    var A = F.animals;
    for (var i = 0; i < A.length; i++) {
      var b = A[i]; if (b === a || abs(a.depth - b.depth) >= .18) continue;
      var Rr = (a.span + b.span) * reach, dx = a.x - b.x, dy = a.y - b.y, d2 = dx * dx + dy * dy;
      if (d2 < Rr * Rr && d2 > 1e-4) { var d = sqrt(d2), f = T.separation * (1 - d / Rr) / d; SX += dx * f; SY += dy * f; }
    }
  }
  function steer(a, aim, speed, gain, dt, F, T, reach) {
    sep(a, F, T, reach);
    a.vx += ((cos(aim) * speed - a.vx) * gain + SX) * dt;
    a.vy += ((sin(aim) * speed - a.vy) * gain + SY) * dt;
  }
  function capSpeed(a, m) { var s = hypot(a.vx, a.vy); if (s > m) { a.vx *= m / s; a.vy *= m / s; } }
  function turnTo(a, target, rate, dt) { var d = angDiff(a.h, target), m = rate * dt; a.h += clamp(d, -m, m); }

  // ---- trails ----
  function stamp(x, y, r, amt) {
    var cx = floor(x / F.cw), cy = floor(y / F.ch);
    for (var j = -r; j <= r; j++) for (var i = -r; i <= r; i++) {
      var d = sqrt(i * i + (j * 1.4) * (j * 1.4)); if (d > r + .5) continue;
      var c = cx + i, rr = cy + j; if (c < 0 || rr < 0 || c >= F.cols || rr >= F.rows) continue;
      var k = rr * F.cols + c; energy[k] = min(1.6, energy[k] + amt * (1 - d / (r + 1)));
    }
  }
  function shed(x, y, amt) {
    var c = floor(x / F.cw), r = floor(y / F.ch);
    if (c < 0 || r < 0 || c >= F.cols || r >= F.rows) return;
    var k = r * F.cols + c; energy[k] = min(1.6, energy[k] + amt);
  }
  function shedL(a, u, v, amt) {
    if (amt <= 0) return;
    var S = a.span * a.sd, c = cos(a.dh), s = sin(a.dh);
    if (SP.side) u *= a.face;
    shed(a.x + (u * c - v * s) * S, a.y + a.liftY + (u * s + v * c) * S, amt);
  }
  function stepTrail(dt) {
    var C = F.cols, Rw = F.rows, e = energy, n = energy2, dec = exp(-dt * T.trailFade);
    for (var r = 0; r < Rw; r++) for (var c = 0; c < C; c++) {
      var k = r * C + c, s = e[k];
      var l = c > 0 ? e[k - 1] : s, rt = c < C - 1 ? e[k + 1] : s, u = r > 0 ? e[k - C] : s, d = r < Rw - 1 ? e[k + C] : s;
      n[k] = (4 * s + l + rt + u + d) / 8 * dec;
    }
    energy = n; energy2 = e;
  }

  // ---- simulation step ----
  function step(dt) {
    F.t += dt; SIM_T = F.t;
    var course = courseAngle();
    F.head = course + T.sway * (sin(.13 * F.t) + .5 * sin(.31 * F.t + 1.7));
    if (SP.bgUpdate) SP.bgUpdate(dt, F);
    var A = F.animals, dx = cos(F.head), dy = sin(F.head);
    for (var i = 0; i < A.length; i++) {
      var a = A[i];
      updateSpan(a);
      if (a.st > 0) a.st -= dt;
      SP.update(a, dt, F, T);
      if (!(SP === SPECIES.flyingfish && a.leap)) { a.x += a.vx * dt; a.y += a.vy * dt; }
      var m = a.span * SP.extent + 4, W = F.W, Hh = F.H;
      var down = (a.x > W + m && dx > .05) || (a.x < -m && dx < -.05) || (a.y > Hh + m && dy > .05) || (a.y < -m && dy < -.05);
      var far = a.x < -3 * a.span || a.x > W + 3 * a.span || a.y < -3 * a.span || a.y > Hh + 3 * a.span;
      if (down || far) {
        placeUpwind(a); a.leap = false;
        var c = SP.speed * (.55 + .45 * a.depth) * T.speed; a.vx = dx * c; a.vy = dy * c; a.h = F.head;
      }
    }
    stepTrail(dt);
  }

  // ---- raster helpers ----
  function mixc(v, ch, f) { return v * f + BG[ch] * (1 - f); }
  function putStroke(x, y, ch, r, g, b) {
    var c = floor(x / F.cw), rr = floor(y / F.ch);
    if (c < 0 || rr < 0 || c >= F.cols || rr >= F.rows) return;
    var k = rr * F.cols + c; if (st[k] === 2) return;
    st[k] = 1; gc[k] = ch; gr[k] = r; gg[k] = g; gb[k] = b; spk[k] = 0;
  }
  function dot(x, y, ch, r, g, b) { putStroke(x, y, ch, r, g, b); }
  function line(x1, y1, x2, y2, r, g, b, end) {
    var len = hypot(x2 - x1, y2 - y1), n = max(1, Math.ceil(len / (min(F.cw, F.ch) * .5)));
    var ang = atan2(y2 - y1, x2 - x1); if (ang < 0) ang += PI; if (ang >= PI) ang -= PI;
    var g8 = ang < PI / 8 || ang > 7 * PI / 8 ? '-' : ang < 3 * PI / 8 ? '\\' : ang < 5 * PI / 8 ? '|' : '/';
    for (var i = 0; i <= n; i++) putStroke(x1 + (x2 - x1) * i / n, y1 + (y2 - y1) * i / n, i === n && end ? end : g8, r, g, b);
  }
  var cur = null;
  function L2S(a, u, v) { // writes PX,PY
    if (SP.side) u *= a.face;
    var S = a.span * a.sd, c = cos(a.dh), s = sin(a.dh);
    PX = a.x + (u * c - v * s) * S; PY = a.y + a.liftY + (u * s + v * c) * S;
  }
  var PX = 0, PY = 0;
  function fogOf(a) { return min(1, (1 - a.depth) * T.fog + (a.fogX || 0)); }
  function lineL(a, u1, v1, u2, v2, r, g, b, end) {
    var f = 1 - fogOf(a); L2S(a, u1, v1); var x1 = PX, y1 = PY; L2S(a, u2, v2);
    line(x1, y1, PX, PY, mixc(r, 0, f), mixc(g, 1, f), mixc(b, 2, f), end);
  }
  function dotL(a, u, v, ch, r, g, b) { var f = 1 - fogOf(a); L2S(a, u, v); dot(PX, PY, ch, mixc(r, 0, f), mixc(g, 1, f), mixc(b, 2, f)); }
  function spotL(a, u, v, r, g, b, r2, g2, b2, ch) {
    var f = 1 - fogOf(a); L2S(a, u, v);
    var c = floor(PX / F.cw), rr = floor(PY / F.ch);
    if (c < 0 || rr < 0 || c >= F.cols || rr >= F.rows) return;
    var k = rr * F.cols + c;
    st[k] = 2; fr[k] = mixc(r, 0, f); fg[k] = mixc(g, 1, f); fb[k] = mixc(b, 2, f);
    gr[k] = mixc(r2, 0, f); gg[k] = mixc(g2, 1, f); gb[k] = mixc(b2, 2, f); gc[k] = ch; spk[k] = 0;
  }

  var PXO = [.5, .25, .75, .25, .75], PYO = [.5, .30, .30, .72, .72];
  var EDGE_HI = ':;', EDGE_LO = ".',`";

  function rasterAnimal(a) {
    var S = a.span * a.sd, ext = SP.extent * S, cx = a.x, cy = a.y + a.liftY;
    var cw = F.cw, chh = F.ch, C = F.cols;
    var c0 = max(0, floor((cx - ext) / cw)), c1 = min(C - 1, floor((cx + ext) / cw));
    var r0 = max(0, floor((cy - ext) / chh)), r1 = min(F.rows - 1, floor((cy + ext) / chh));
    if (c0 > c1 || r0 > r1) return;
    var co = cos(a.dh), si = sin(a.dh), side = SP.side, face = a.face;
    var fog = fogOf(a), keep = 1 - fog, sh = T.shimmer, t = F.t;
    LM = a.lm || 1;
    for (var r = r0; r <= r1; r++) for (var c = c0; c <= c1; c++) {
      var hits = 0, centre = false, hr = 0, hg = 0, hb = 0, hk = 0, hgl = null, cu = 0, cv = 0;
      for (var p = 0; p < 5; p++) {
        var dx = (c + PXO[p]) * cw - cx, dy = (r + PYO[p]) * chh - cy;
        var u = (dx * co + dy * si) / S, v = (-dx * si + dy * co) / S;
        if (side) u *= face;
        if (p === 0) { cu = u; cv = v; }
        if (SP.shape(a, u, v)) {
          if (p === 0 || !hits) { hr = R; hg = G; hb = B; hk = K; hgl = GL; }
          hits++; if (p === 0) centre = true;
        }
      }
      if (!hits) continue;
      var k = r * C + c, cov = hits / 5;
      var hh = hash(a.id, round(cu * S / cw), round(cv * S / chh));
      if (hk === LINE) {
        if (!centre || st[k] === 2) continue;
        var lum = (.299 * hr + .587 * hg + .114 * hb) / 255, set = hgl || DEF_GL[LINE];
        st[k] = 1; gc[k] = set[clamp(floor(lum * set.length), 0, set.length - 1)];
        gr[k] = mixc(hr, 0, keep); gg[k] = mixc(hg, 1, keep); gb[k] = mixc(hb, 2, keep); spk[k] = 0;
        continue;
      }
      if (!centre || cov < .6) {
        if (st[k] === 2) continue;
        var fade = clamp(fog + .55 - .45 * cov, 0, 1), kk = 1 - fade;
        var es = cov >= .5 ? EDGE_HI : EDGE_LO;
        st[k] = 1; gc[k] = es[floor(hh * es.length)];
        gr[k] = mixc(hr, 0, kk); gg[k] = mixc(hg, 1, kk); gb[k] = mixc(hb, 2, kk); spk[k] = 0;
        continue;
      }
      // solid
      var r_ = mixc(hr, 0, keep), g_ = mixc(hg, 1, keep), b_ = mixc(hb, 2, keep);
      var FR, FG, FB, GR, GG, GB, glyphs = hgl || DEF_GL[hk], sp = 0, ramp = false;
      switch (hk) {
        case SHINE:
          var m = 1 - .4 * sh + sh * sin(2.2 * t + 9 * cu + 6 * cv + a.dh * 2);
          FR = r_ * m; FG = g_ * m; FB = b_ * m; GR = FR * .42; GG = FG * .42; GB = FB * .42; sp = 1; ramp = !hgl; break;
        case DARK: FR = r_; FG = g_; FB = b_; GR = FR * 1.7 + 34; GG = FG * 1.7 + 30; GB = FB * 1.7 + 30; break;
        case LIGHT: FR = r_; FG = g_; FB = b_; GR = FR * .4; GG = FG * .4; GB = FB * .4; break;
        case FUR: FR = r_; FG = g_; FB = b_; GR = FR * 1.6 + 44; GG = FG * 1.6 + 40; GB = FB * 1.6 + 36; break;
        case SOFT:
          var sf = 1 - min(1, .62 + .38 * fog);
          FR = mixc(hr, 0, sf); FG = mixc(hg, 1, sf); FB = mixc(hb, 2, sf); GR = r_; GG = g_; GB = b_; sp = .5; ramp = !hgl; break;
        case BRIGHT: FR = r_ * .58; FG = g_ * .58; FB = b_ * .58; GR = r_ * 1.05 + 50; GG = g_ * 1.05 + 50; GB = b_ * 1.05 + 50; sp = .5; break;
        default: FR = r_; FG = g_; FB = b_; GR = FR * .42; GG = FG * .42; GB = FB * .42; sp = 1 / 3; ramp = !hgl;
      }
      var ch;
      if (ramp) {
        var L = (.299 * FR + .587 * FG + .114 * FB) / 255;
        ch = RAMP[clamp(round((1 - L) * 7) + floor(hh * 3) - 1, 0, 7)];
      } else ch = glyphs[floor(hh * glyphs.length)];
      st[k] = 2; fr[k] = FR; fg[k] = FG; fb[k] = FB; gr[k] = GR; gg[k] = GG; gb[k] = GB; gc[k] = ch; spk[k] = sp;
    }
    LM = 1;
  }

  var SPARK = [[255, 255, 255], [214, 236, 255], [190, 250, 255]];
  function draw() {
    var cw = F.cw, chh = F.ch, C = F.cols, n = C * F.rows;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.drawImage(bgc, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    st.fill(0);
    if (SP.bgDraw) SP.bgDraw(F);
    var A = F.animals;
    for (var i = 0; i < A.length; i++) { rasterAnimal(A[i]); if (SP.extras) SP.extras(A[i], T); }

    // trails
    var tc = SP.trail, sz = max(2, round(.19 * cw)), t = F.t;
    ctx.fillStyle = 'rgb(' + tc[0] + ',' + tc[1] + ',' + tc[2] + ')';
    for (var k = 0; k < n; k++) {
      var e = energy[k]; if (e < .04 || st[k] === 2) continue;
      var stp = clamp(Math.ceil(e * 6), 1, 6);
      var tw = .75 + .25 * sin(5 * t + hash(k, 3, 9) * 40);
      ctx.globalAlpha = .85 * stp / 6 * tw;
      var s = e > .6 ? sz + 1 : sz, x = (k % C) * cw + cw * .5 - s / 2, y = floor(k / C) * chh + chh * .6 - s / 2;
      ctx.fillRect(x, y, s, s);
    }
    ctx.globalAlpha = 1;

    // cells
    ctx.font = '600 ' + round(chh * .74) + 'px ' + fontFamily;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    var t6 = floor(t * 6), tS = floor(t * 2.4), spark = T.sparkle;
    for (var q = 0; q < n; q++) {
      var s0 = st[q]; if (!s0) continue;
      var x0 = (q % C) * cw, y0 = floor(q / C) * chh;
      var fl = 1 + .03 * (hash(q, t6, 1) * 2 - 1);
      if (s0 === 2) {
        ctx.fillStyle = 'rgb(' + (fr[q] * fl | 0) + ',' + (fg[q] * fl | 0) + ',' + (fb[q] * fl | 0) + ')';
        ctx.fillRect(x0 + 1, y0 + 1, cw - 1, chh - 1);
      }
      var R1 = gr[q] * fl, G1 = gg[q] * fl, B1 = gb[q] * fl;
      if (spk[q] > 0 && hash(q, tS, 77) < spark * spk[q]) { var sc = SPARK[floor(hash(q, tS, 5) * 3)]; R1 = sc[0]; G1 = sc[1]; B1 = sc[2]; }
      ctx.fillStyle = 'rgb(' + min(255, R1 | 0) + ',' + min(255, G1 | 0) + ',' + min(255, B1 | 0) + ')';
      ctx.fillText(gc[q], x0 + cw / 2, y0 + chh / 2 + 1);
    }
  }

  // ---- loop ----
  var running = false, last = 0, acc = 0, raf = 0;
  function frame(now) {
    if (!running) return;
    var dt = min(.1, (now - last) / 1000 || 0); last = now; acc += dt;
    var steps = 0;
    while (acc >= 1 / 60 && steps < 4) { step(1 / 60); acc -= 1 / 60; steps++; }
    if (steps === 4) acc = 0;
    draw();
    raf = requestAnimationFrame(frame);
  }
  function start() {
    if (running || reduce.matches || document.hidden) return;
    running = true; last = performance.now(); raf = requestAnimationFrame(frame);
  }
  function stop() { running = false; cancelAnimationFrame(raf); }
  function still() {
    if (!reduce.matches) return;
    for (var i = 0; i < 240; i++) step(1 / 60);
    draw();
  }

  function setAnimal(key) {
    if (!SPECIES[key]) return;
    SP = SPECIES[key]; buildTuning();
    F.animals = []; pellets.length = 0; snow.length = 0;
    try { localStorage.setItem('glyph-bg:animal', key); } catch (e) {}
    F.t = 0;
    if (F.W) { resize(); F.head = courseAngle(); population(); still(); }
  }

  // ---- taps ----
  var INTERACTIVE = 'a,button,input,textarea,select,label,summary,video,audio,iframe,[role=button],[contenteditable],[onclick],.no-scatter';
  function onDown(ev) {
    if (!cfg.scatter || reduce.matches) return;
    var tgt = ev.target;
    if (tgt && tgt.closest && tgt.closest(INTERACTIVE)) return;
    if (cfg.scatterOnlyEmpty && tgt && !/^(HTML|BODY|MAIN|SECTION|CANVAS)$/.test(tgt.tagName)) return;
    var x = ev.clientX, y = ev.clientY;
    stamp(x, y, 6, 1.4);
    if (SP.onTap) { SP.onTap(x, y); return; }
    var A = F.animals;
    for (var i = 0; i < A.length; i++) {
      var a = A[i], d = hypot(a.x - x, a.y - y);
      if (d < 240 && SP.startle) SP.startle(a, 1 - d / 240, atan2(a.y - y, a.x - x), T, F);
    }
  }

  // ---- boot ----
  function boot() {
    var qs = new URLSearchParams(location.search);
    var key = qs.get('animal');
    if (!SPECIES[key]) { try { key = localStorage.getItem('glyph-bg:animal'); } catch (e) { key = null; } }
    if (!SPECIES[key] || (window.GLYPH_BG && window.GLYPH_BG.animal && !qs.get('animal'))) key = SPECIES[cfg.animal] ? cfg.animal : 'moths';
    if (qs.get('count')) cfg.count = clamp(parseInt(qs.get('count'), 10) || 0, 0, 200);
    SP = SPECIES[key]; buildTuning();

    if (cfg.setPageBackground) {
      document.documentElement.style.background = cfg.background;
      document.body.style.background = 'transparent';
    }
    document.body.insertBefore(canvas, document.body.firstChild);

    if (!document.querySelector('link[data-glyph-bg-font]')) {
      var lk = document.createElement('link');
      lk.rel = 'stylesheet'; lk.setAttribute('data-glyph-bg-font', '');
      lk.href = 'https://fonts.googleapis.com/css2?family=Geist+Mono:wght@600&display=swap';
      document.head.appendChild(lk);
    }
    fontFamily = getComputedStyle(canvas).fontFamily || fontFamily;

    resize(); F.head = courseAngle(); population();
    window.addEventListener('resize', function () { resize(); if (reduce.matches) still(); });
    document.addEventListener('pointerdown', onDown, { passive: true });
    document.addEventListener('visibilitychange', function () { document.hidden ? stop() : start(); });
    var onPref = function () { if (reduce.matches) { stop(); still(); } else start(); };
    if (reduce.addEventListener) reduce.addEventListener('change', onPref); else if (reduce.addListener) reduce.addListener(onPref);

    if (document.fonts && document.fonts.load) {
      document.fonts.load('600 16px "Geist Mono"').then(function () { if (reduce.matches) still(); }, function () {});
    }
    if (reduce.matches) still(); else start();
  }

  window.GlyphBG = {
    list: KEYS.map(function (k) { return { key: k, label: SPECIES[k].label }; }),
    setAnimal: setAnimal,
    set: function (o) {
      cfg.tweaks = Object.assign({}, cfg.tweaks, o); buildTuning();
      if (F.W) { resize(); if (reduce.matches) still(); }
    },
    get animal() { return KEYS.filter(function (k) { return SPECIES[k] === SP; })[0]; },
    pause: stop, resume: start
  };

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot); else boot();
})();
