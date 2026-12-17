/* ================================================================
   POOL — PewPlay original
   Zero-bar pool-hall look: mode top-left, big scoreboard top-centre,
   red fullscreen + pause/sound top-right, mini ping bottom-left
   (online only, from the direct link's real RTT when there is one).
   Eight-ball pool seen from above a wooden table: green felt,
   mother-of-pearl diamonds, numbered balls that really roll
   (the number and the stripe turn with the ball). Tap or drag
   on the table to aim, pull the power bar and release to shoot.

   Modes: vs Computer (Casual / Regular / Shark, as in the
   original), 2 players on one device, Online and Practice
   (clear the table in as few shots as you can, as in the
   original). Break, claim solids or stripes on the first legal
   pot after the break, clear your group, then sink the 8.
   Fouls (scratch, no ball hit, wrong ball first) give the
   opponent ball in hand; the 8 on the break is re-spotted;
   sinking it early or with a foul loses the rack.

   Turn-based multiplayer: no pewplay-net.js / latency rule 4a
   and no lag-test, because shots alternate and nothing is
   shared in real time. A shot is an intent { a, p, cx, cy }
   (aim angle, power, cue-ball placement) and the physics runs
   on a fixed step (480/s) from a seeded rack, so the host
   re-simulates the guest's shot exactly and broadcasts the
   authoritative state; the rival watches a replay of the same
   shot. Every relay payload carries k: tipo.
   Graphics and sounds are all drawn/synthesised in code.
   ================================================================ */
(function () {
  'use strict';
  var GAME_ID = 'pool';
  var canvas = document.getElementById('game');
  var ctx = canvas.getContext('2d');
  var startEl = document.getElementById('start');
  var overlayEl = document.getElementById('overlay');
  var cornerEl = document.getElementById('corner');
  var recordEl = document.getElementById('record');
  var srEl = document.getElementById('sr-status');
  var continueBtn = document.getElementById('btn-continue');
  var btnFs = document.getElementById('btn-fullscreen');
  var btnPause = document.getElementById('btn-pause');
  var hudModeEl = document.getElementById('hud-mode');
  var hudModeName = document.getElementById('hud-mode-name');
  var hudModeSub = document.getElementById('hud-mode-sub');
  var scoreEl = document.getElementById('scoreboard');
  var pingEl = document.getElementById('ping');
  var pingMsEl = document.getElementById('ping-ms');
  var sbEls = [0, 1].map(function (i) {
    var side = i === 0 ? 'l' : 'r';
    return { side: document.getElementById('sb-side-' + side),
             name: document.getElementById('sb-name-' + side),
             score: document.getElementById('sb-score-' + side),
             group: document.getElementById('sb-group-' + side),
             balls: document.getElementById('sb-balls-' + side) };
  });
  var sbNoteEl = document.getElementById('sb-note');
  var sbMidTopEl = document.getElementById('sb-mid-top');
  var pingRtt = 0, pingTimer = 0;
  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  /* table measures, colours and CPU error exactly as in the original */
  var TW = 2, TH = 1, R = 0.028, MU = 0.75, MAXV = 5.2;
  var STEP = 1 / 480, MAX_STEPS = 480 * 20;
  var POCKETS = [[-0.012, -0.012, 0.058], [1, -0.032, 0.05], [2.012, -0.012, 0.058],
                 [-0.012, 1.012, 0.058], [1, 1.032, 0.05], [2.012, 1.012, 0.058]];
  var COLORS = ['#f4f1e8', '#f2c12e', '#1f4fb5', '#d0302a', '#5b2a86', '#f07a1a', '#1d7a3e', '#7a1e1e',
                '#141414', '#f2c12e', '#1f4fb5', '#d0302a', '#5b2a86', '#f07a1a', '#1d7a3e', '#7a1e1e'];
  var LEVELS = [{ label: 'Casual', s: 0.03 }, { label: 'Regular', s: 0.014 }, { label: 'Shark', s: 0.005 }];
  var MARKS = ['●', '■'];

  function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function isDark() { return document.documentElement.getAttribute('data-theme') === 'dark'; }
  function announce(t) { srEl.textContent = t; }
  function mulberry(seed) {
    var a = seed >>> 0;
    return function () {
      a |= 0; a = a + 0x6D2B79F5 | 0;
      var t = Math.imul(a ^ a >>> 15, 1 | a);
      t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t;
      return ((t ^ t >>> 14) >>> 0) / 4294967296;
    };
  }
  function shade(hex, f) {
    var n = parseInt(hex.slice(1), 16);
    var r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
    if (f >= 0) { r += (255 - r) * f; g += (255 - g) * f; b += (255 - b) * f; }
    else { r *= 1 + f; g *= 1 + f; b *= 1 + f; }
    return 'rgb(' + Math.round(r) + ',' + Math.round(g) + ',' + Math.round(b) + ')';
  }

  /* old keys kept: pool:mode / level / played / wins / bestShots / muted
     (mode 0 = vs Computer, 1 = Practice as before; added 2 = 2 players,
     3 = Online, plus save and onlineWins) */
  function store(k, v) {
    try {
      if (v === undefined) {
        var s = localStorage.getItem(GAME_ID + ':' + k);
        return s === null ? null : JSON.parse(s);
      }
      if (v === null) localStorage.removeItem(GAME_ID + ':' + k);
      else localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v));
    } catch (e) { /* storage full or blocked */ }
    return null;
  }

  /* ---------- sound, synthesised ---------- */
  var audio = null, muted = store('muted') === true;
  function ac() {
    if (!audio) audio = new (window.AudioContext || window.webkitAudioContext)();
    if (audio.state === 'suspended') audio.resume();
    return audio;
  }
  function beep(freq, dur, type, vol, slideTo, delay) {
    if (muted) return;
    try {
      var a = ac(), o = a.createOscillator(), g = a.createGain(), t = a.currentTime + (delay || 0);
      o.type = type || 'sine'; o.frequency.setValueAtTime(freq, t);
      if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
      g.gain.setValueAtTime(vol || 0.08, t);
      g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
      o.connect(g); g.connect(a.destination); o.start(t); o.stop(t + dur + 0.02);
    } catch (e) { /* no audio */ }
  }
  function noiseS(dur, vol, freq) {
    if (muted) return;
    try {
      var a = ac(), n = Math.max(1, (a.sampleRate * dur) | 0);
      var buf = a.createBuffer(1, n, a.sampleRate), d = buf.getChannelData(0);
      for (var i = 0; i < n; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var src = a.createBufferSource(); src.buffer = buf;
      var f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq || 800; f.Q.value = 0.8;
      var g = a.createGain(); g.gain.value = vol || 0.1;
      src.connect(f); f.connect(g); g.connect(a.destination); src.start();
    } catch (e) { /* no audio */ }
  }
  var sClick = function () { beep(520, 0.06, 'triangle', 0.06); };
  var sCue = function (p) { noiseS(0.04 + p * 0.05, 0.05 + p * 0.1, 1600); beep(220 + p * 160, 0.05, 'triangle', 0.08); };
  var sBall = function (rv) { beep(1750, 0.025, 'sine', clamp(rv * 0.06, 0.01, 0.15)); };
  var sRail = function (sp) { beep(140, 0.04, 'sine', clamp(sp * 0.04, 0.01, 0.12)); };
  var sPot = function () { beep(110, 0.12, 'sine', 0.2); noiseS(0.08, 0.05, 400); };
  var sFoul = function () { beep(196, 0.18, 'triangle', 0.1, 147); };
  var sWin = function () { [523, 659, 784, 1047].forEach(function (f, i) { beep(f, 0.22, 'triangle', 0.09, null, i * 0.11); }); };
  var sLose = function () { beep(330, 0.32, 'triangle', 0.09, 196); };

  /* ---------- balls and rack (seeded, so both screens agree) ---------- */
  function mkBall(rng, n, x, y) {
    var a = rng() * 7, b = rng() * 2 - 1;
    var spot = [Math.cos(a) * Math.sqrt(1 - b * b), Math.sin(a) * Math.sqrt(1 - b * b), b];
    var ax = [-spot[1], spot[0], 0], l = Math.hypot(ax[0], ax[1]) || 1;
    return { n: n, x: x, y: y, vx: 0, vy: 0, in: false, sink: 0, px: 0, py: 0,
             spot: spot, axis: [ax[0] / l, ax[1] / l, 0] };
  }
  function shuffle(rng, arr) {
    for (var i = arr.length - 1; i > 0; i--) {
      var j = (rng() * (i + 1)) | 0, t = arr[i]; arr[i] = arr[j]; arr[j] = t;
    }
    return arr;
  }
  function rack(seed) {
    var rng = mulberry(seed);
    var balls = [mkBall(rng, 0, 0.5, 0.5)];
    var order = shuffle(rng, [2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15]);
    /* apex 1, 8 in the middle of the third row, a solid and a stripe
       in the back corners, as in the original */
    var solids = order.filter(function (n) { return n < 8; });
    var stripes = order.filter(function (n) { return n > 8; });
    var cA = solids.pop(), cB = stripes.pop();
    var rest = shuffle(rng, solids.concat(stripes));
    var d = R * 2.005;
    for (var r = 0; r < 5; r++) for (var i = 0; i <= r; i++) {
      var n;
      if (r === 0) n = 1;
      else if (r === 2 && i === 1) n = 8;
      else if (r === 4 && i === 0) n = cA;
      else if (r === 4 && i === 4) n = cB;
      else n = rest.pop();
      balls.push(mkBall(rng, n, 1.5 + r * d * 0.866, 0.5 + (i - r / 2) * d + (rng() - 0.5) * 0.0008));
    }
    return balls;
  }
  function cloneBalls(list) {
    return list.map(function (b) {
      return { n: b.n, x: b.x, y: b.y, vx: b.vx || 0, vy: b.vy || 0, in: !!b.in,
               sink: b.sink || 0, px: b.px || 0, py: b.py || 0,
               spot: b.spot.slice(), axis: b.axis.slice() };
    });
  }
  function ballN(balls, n) { return balls.find(function (b) { return b.n === n; }); }
  var isSolid = function (n) { return n >= 1 && n <= 7; };
  var isStripe = function (n) { return n >= 9; };
  function remaining(balls, group) {
    return balls.filter(function (b) {
      return !b.in && (group === 'solids' ? isSolid(b.n) : isStripe(b.n));
    }).length;
  }
  function legalTargets(balls, group, practice) {
    if (practice) {
      var others = balls.some(function (b) { return !b.in && b.n && b.n !== 8; });
      return balls.filter(function (b) { return !b.in && b.n && (b.n !== 8 || !others); });
    }
    if (!group) return balls.filter(function (b) { return !b.in && b.n && b.n !== 8; });
    if (remaining(balls, group) === 0) return [ballN(balls, 8)];
    return balls.filter(function (b) {
      return !b.in && (group === 'solids' ? isSolid(b.n) : isStripe(b.n));
    });
  }
  function placementOk(balls, x, y, kitchen) {
    if (!isFinite(x) || !isFinite(y)) return false;
    if (x < R || x > TW - R || y < R || y > TH - R) return false;
    if (kitchen && x > 0.5) return false;
    for (var i = 0; i < POCKETS.length; i++) {
      if (Math.hypot(x - POCKETS[i][0], y - POCKETS[i][1]) < POCKETS[i][2] + 0.004) return false;
    }
    return !balls.some(function (b) {
      return b.n !== 0 && !b.in && Math.hypot(b.x - x, b.y - y) < 2 * R + 0.001;
    });
  }
  function clearSpot(balls, b) {
    /* spiral out from the spot until the ball fits (the original only
       slid along x, which could push it off the table) */
    var x0 = b.x, y0 = b.y;
    for (var k = 0; k < 240; k++) {
      var a = k * 2.399963, rad = 0.012 * Math.sqrt(k);
      var x = clamp(x0 + Math.cos(a) * rad, R, TW - R);
      var y = clamp(y0 + Math.sin(a) * rad, R, TH - R);
      if (!balls.some(function (o) {
        return o !== b && !o.in && Math.hypot(o.x - x, o.y - y) < 2 * R + 0.002;
      })) { b.x = x; b.y = y; return; }
    }
    b.x = clamp(x0, R, TW - R); b.y = clamp(y0, R, TH - R);
  }

  /* ---------- physics: fixed step, deterministic ---------- */
  function rotSpot(b, dx, dy) {
    var d = Math.hypot(dx, dy); if (d < 1e-7) return;
    var ang = d / R, ax = -dy / d, ay = dx / d, c = Math.cos(ang), s = Math.sin(ang);
    var rot = function (v) {
      var dot = ax * v[0] + ay * v[1];
      return [v[0] * c + ay * v[2] * s + ax * dot * (1 - c),
              v[1] * c - ax * v[2] * s + ay * dot * (1 - c),
              v[2] * c + (ax * v[1] - ay * v[0]) * s];
    };
    b.spot = rot(b.spot); b.axis = rot(b.axis);
  }
  function railHit(shot, b, fx) {
    var s = Math.hypot(b.vx, b.vy);
    if (fx && s > 0.1) fx('rail', s, b.x, b.y);
    if (shot) shot.rails++;
  }
  function cushions(balls, shot, b, fx) {
    var gapC = 0.07, gapS = 0.055, e = 0.78;
    var nearCornerX = b.x < gapC || b.x > TW - gapC;
    var nearCornerY = b.y < gapC || b.y > TH - gapC;
    var nearSide = Math.abs(b.x - 1) < gapS;
    if (b.y < R && !nearCornerX && !nearSide) { b.y = R; if (b.vy < 0) { b.vy = -b.vy * e; b.vx *= 0.96; railHit(shot, b, fx); } }
    if (b.y > TH - R && !nearCornerX && !nearSide) { b.y = TH - R; if (b.vy > 0) { b.vy = -b.vy * e; b.vx *= 0.96; railHit(shot, b, fx); } }
    if (b.x < R && !nearCornerY) { b.x = R; if (b.vx < 0) { b.vx = -b.vx * e; b.vy *= 0.96; railHit(shot, b, fx); } }
    if (b.x > TW - R && !nearCornerY) { b.x = TW - R; if (b.vx > 0) { b.vx = -b.vx * e; b.vy *= 0.96; railHit(shot, b, fx); } }
    /* pocket jaws */
    var jaws = [[gapC, 0], [0, gapC], [TW - gapC, 0], [TW, gapC], [gapC, TH], [0, TH - gapC],
                [TW - gapC, TH], [TW, TH - gapC], [1 - gapS, 0], [1 + gapS, 0], [1 - gapS, TH], [1 + gapS, TH]];
    for (var i = 0; i < jaws.length; i++) {
      var dx = b.x - jaws[i][0], dy = b.y - jaws[i][1], d = Math.hypot(dx, dy);
      if (d < R && d > 0) {
        var nx = dx / d, ny = dy / d, vn = b.vx * nx + b.vy * ny;
        b.x = jaws[i][0] + nx * R; b.y = jaws[i][1] + ny * R;
        if (vn < 0) { b.vx -= 1.7 * vn * nx; b.vy -= 1.7 * vn * ny; railHit(shot, b, fx); }
      }
    }
    b.x = clamp(b.x, -0.05, TW + 0.05); b.y = clamp(b.y, -0.05, TH + 0.05);
  }
  function stepBalls(balls, shot, h, fx) {
    var i, j, b;
    for (i = 0; i < balls.length; i++) {
      b = balls[i];
      if (b.in) { b.sink = Math.min(1, b.sink + h * 5); continue; }
      var sp = Math.hypot(b.vx, b.vy);
      if (sp > 0) {
        var ns = Math.max(0, sp - MU * h);
        b.vx *= ns / sp; b.vy *= ns / sp;
        if (ns < 0.01) b.vx = b.vy = 0;
      }
      var dx = b.vx * h, dy = b.vy * h;
      b.x += dx; b.y += dy; rotSpot(b, dx, dy);
      for (j = 0; j < POCKETS.length; j++) {
        if (Math.hypot(b.x - POCKETS[j][0], b.y - POCKETS[j][1]) < POCKETS[j][2]) {
          b.in = true; b.px = POCKETS[j][0]; b.py = POCKETS[j][1];
          b.vx = b.vy = 0; b.sink = 0;
          if (shot) {
            if (b.n === 0) shot.scratch = true; else shot.potted.push(b.n);
          }
          if (fx) fx('pot', b.n, b.px, b.py);
          break;
        }
      }
      if (!b.in) cushions(balls, shot, b, fx);
    }
    for (i = 0; i < balls.length; i++) for (j = i + 1; j < balls.length; j++) {
      var a = balls[i], c = balls[j];
      if (a.in || c.in) continue;
      var ddx = c.x - a.x, ddy = c.y - a.y, d2 = ddx * ddx + ddy * ddy;
      if (d2 >= 4 * R * R || d2 === 0) continue;
      var d = Math.sqrt(d2), nx = ddx / d, ny = ddy / d, ov = 2 * R - d;
      a.x -= nx * ov / 2; a.y -= ny * ov / 2;
      c.x += nx * ov / 2; c.y += ny * ov / 2;
      var rv = (a.vx - c.vx) * nx + (a.vy - c.vy) * ny;
      if (rv <= 0) continue;
      var imp = rv * 0.965;
      a.vx -= imp * nx; a.vy -= imp * ny;
      c.vx += imp * nx; c.vy += imp * ny;
      if (shot && shot.first === null && (a.n === 0 || c.n === 0)) {
        shot.first = a.n === 0 ? c.n : a.n;
      }
      if (fx && rv > 0.05) fx('hit', rv, a.x, a.y);
    }
  }
  function ballsStopped(balls) {
    return balls.every(function (b) { return b.in || (b.vx === 0 && b.vy === 0); });
  }
  function simulateShot(ballsIn, intent) {
    var balls = cloneBalls(ballsIn);
    var cue = balls[0];
    if (intent.cx !== undefined && intent.cx !== null) { cue.x = intent.cx; cue.y = intent.cy; }
    cue.in = false; cue.sink = 0;
    var v = clamp(intent.p, 0, 1) * MAXV;
    cue.vx = Math.cos(intent.a) * v; cue.vy = Math.sin(intent.a) * v;
    var shot = { first: null, potted: [], scratch: false, rails: 0 };
    var steps = 0;
    while (!ballsStopped(balls) && steps < MAX_STEPS) { stepBalls(balls, shot, STEP, null); steps++; }
    balls.forEach(function (b) { b.vx = b.vy = 0; if (b.in) b.sink = 1; });
    return { balls: balls, shot: shot, steps: steps };
  }

  /* ---------- rules (shared by local, online host and simulation) ----------
     S: { practice, groups:[g0,g1], cur, breakShot, inHand, kitchen,
          over, winner, names:[n0,n1] } — mutated; balls mutated too.
     Returns { msg, col, foul } for the banner. */
  function resolveShot(S, balls, shot) {
    var pl = S.cur, group = S.groups[pl];
    var potted = shot.potted, eight = potted.indexOf(8) >= 0;
    var out = { msg: '', col: '#fff', foul: false };
    if (S.practice) {
      if (shot.scratch) {
        out.msg = 'Scratch: +1 shot'; out.col = '#ff8a7a'; out.foul = true;
        S.extra = (S.extra || 0) + 1;
        respotCue(balls);
      }
      if (eight && balls.some(function (b) { return b.n && b.n !== 8 && !b.in; })) {
        respotEight(balls);
        out.msg = '8 back on the spot'; out.col = '#ffd23f';
      }
      S.breakShot = false; S.inHand = false; S.kitchen = false;
      if (balls.every(function (b) { return !b.n || b.in; })) { S.over = true; S.winner = 0; }
      return out;
    }
    /* the group was already clear before this shot when nothing of it
       is left and this shot potted none of it */
    var clearedBefore = !!group && remaining(balls, group) === 0 &&
      !potted.some(function (n) {
        return n !== 8 && (group === 'solids' ? isSolid(n) : isStripe(n));
      });
    var firstLegal = shot.first !== null && (
      clearedBefore ? shot.first === 8
      : group ? (group === 'solids' ? isSolid(shot.first) : isStripe(shot.first))
      : shot.first !== 8);
    var foul = shot.scratch || shot.first === null || !firstLegal;
    out.foul = foul;
    if (eight && !S.breakShot) {
      var legalEight = clearedBefore && !foul;
      S.over = true;
      S.winner = legalEight ? pl : 1 - pl;
      out.msg = legalEight ? 'The 8 is down!' : 'The 8 fell early';
      out.col = legalEight ? '#9fe8a8' : '#ff8a7a';
      S.breakShot = false; S.inHand = false; S.kitchen = false;
      return out;
    }
    if (eight && S.breakShot) {
      respotEight(balls);
      out.msg = '8 on the break: re-spotted'; out.col = '#ffd23f';
    }
    /* groups are claimed on the first legal pot after the break */
    if (!group && !foul && !S.breakShot) {
      var f = potted.find(function (n) { return n !== 8; });
      if (f) {
        S.groups[pl] = isSolid(f) ? 'solids' : 'stripes';
        S.groups[1 - pl] = S.groups[pl] === 'solids' ? 'stripes' : 'solids';
        group = S.groups[pl];
        out.msg = S.names[pl] + (S.names[pl] === 'You' ? ' are ' : ' is ') + group;
        out.col = '#9fe8ff';
      }
    }
    var own = potted.some(function (n) {
      return n !== 8 && (!group || (group === 'solids' ? isSolid(n) : isStripe(n)));
    });
    var wasBreak = S.breakShot;
    S.breakShot = false; S.kitchen = false;
    if (foul) {
      out.msg = shot.scratch ? 'Scratch! Ball in hand'
        : shot.first === null ? 'Foul: no ball hit' : 'Foul: wrong ball first';
      out.col = '#ff8a7a';
      if (shot.scratch) respotCue(balls);
      S.cur = 1 - pl; S.inHand = true;
    } else if (!own) {
      S.cur = 1 - pl; S.inHand = false;
      if (wasBreak && !eight) { out.msg = 'Dry break'; out.col = '#ffd9a0'; }
    } else {
      S.inHand = false;
      if (!out.msg) {
        out.msg = potted.length > 1 ? potted.length + ' balls down!' : 'Nice pot!';
        out.col = '#9fe8a8';
      }
    }
    return out;
  }
  function respotCue(balls) {
    var c = balls[0];
    c.in = false; c.sink = 0; c.vx = c.vy = 0; c.x = 0.5; c.y = 0.5;
    clearSpot(balls, c);
  }
  function respotEight(balls) {
    var e = ballN(balls, 8);
    e.in = false; e.sink = 0; e.vx = e.vy = 0; e.x = 1.5; e.y = 0.5;
    clearSpot(balls, e);
  }

  /* ---------- CPU: ghost-ball plan, then error by level (original) ---------- */
  function pathClear(balls, x0, y0, x1, y1, skip) {
    var dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy;
    for (var i = 0; i < balls.length; i++) {
      var b = balls[i];
      if (b.in || skip.indexOf(b) >= 0) continue;
      var t = clamp(((b.x - x0) * dx + (b.y - y0) * dy) / L2, 0, 1);
      if (Math.hypot(b.x - (x0 + dx * t), b.y - (y0 + dy * t)) < 2 * R * 0.98) return false;
    }
    return true;
  }
  function planShot(balls, targets) {
    var c = balls[0], best = null;
    targets.forEach(function (b) {
      POCKETS.forEach(function (pk) {
        var tx = pk[0] - b.x, ty = pk[1] - b.y, td = Math.hypot(tx, ty);
        var nx = tx / td, ny = ty / td;
        var gx = b.x - nx * 2 * R, gy = b.y - ny * 2 * R;
        var ax = gx - c.x, ay = gy - c.y, ad = Math.hypot(ax, ay);
        var cos = (ax * nx + ay * ny) / ad;
        if (cos < 0.3 || gx < R || gx > TW - R || gy < R || gy > TH - R) return;
        if (!pathClear(balls, c.x, c.y, gx, gy, [c, b])) return;
        if (!pathClear(balls, b.x, b.y, pk[0], pk[1], [b])) return;
        var score = cos * 2 - ad * 0.5 - td * 0.7;
        if (!best || score > best.score) {
          best = { score: score, ang: Math.atan2(ay, ax),
                   pow: clamp(Math.sqrt(2 * MU * (ad + td / (cos * cos) + 0.2)) / MAXV * 1.15, 0.22, 0.95) };
        }
      });
    });
    return best;
  }
  function cpuIntent(S, balls, lvl, rng) {
    var group = S.groups[S.cur];
    var targets = legalTargets(balls, group, S.practice);
    var c = balls[0], cx = c.x, cy = c.y, plan = null;
    if (S.breakShot) {
      cx = 0.5; cy = 0.5;
      plan = { ang: Math.atan2(0.5 - cy, 1.5 - cx) + (rng() - 0.5) * 0.02, pow: 1 };
    } else {
      if (S.inHand) {
        /* ball in hand: try spots and keep the easiest pot (original) */
        var bestPos = null, bestScore = -1e9;
        var trial = cloneBalls(balls);
        for (var k = 0; k < 60; k++) {
          var x = 0.1 + rng() * 1.8, y = 0.1 + rng() * 0.8;
          if (S.kitchen && x > 0.5) continue;
          if (!placementOk(balls, x, y, S.kitchen)) continue;
          trial[0].x = x; trial[0].y = y;
          var p = planShot(trial, legalTargets(trial, group, S.practice));
          if (p && p.score > bestScore) { bestScore = p.score; bestPos = [x, y]; }
        }
        if (bestPos) { cx = bestPos[0]; cy = bestPos[1]; }
        else { cx = 0.5; cy = 0.5; var t2 = cloneBalls(balls); t2[0].x = cx; t2[0].y = cy; clearSpot(t2, t2[0]); cx = t2[0].x; cy = t2[0].y; }
      }
      var view = cloneBalls(balls);
      view[0].x = cx; view[0].y = cy;
      plan = planShot(view, legalTargets(view, group, S.practice));
      if (!plan) {
        var t = targets.slice().sort(function (a, b) {
          return Math.hypot(a.x - cx, a.y - cy) - Math.hypot(b.x - cx, b.y - cy);
        })[0];
        plan = { ang: Math.atan2(t.y - cy, t.x - cx), pow: 0.45 };
      }
    }
    var s = LEVELS[lvl].s;
    return { a: plan.ang + (rng() + rng() - 1) * s, p: plan.pow, cx: cx, cy: cy };
  }
  /* whole CPU-vs-CPU rack in simulation (calibration / tests) */
  function cpuMatch(l0, l1, seed) {
    var rng = mulberry(seed * 7919 + 13);
    var balls = rack(seed);
    var S = { practice: false, groups: [null, null], cur: 0, breakShot: true,
              inHand: true, kitchen: true, over: false, winner: -1,
              names: ['CPU A', 'CPU B'], extra: 0 };
    var shots = [0, 0], fouls = [0, 0];
    for (var turn = 0; turn < 300 && !S.over; turn++) {
      var lvl = S.cur === 0 ? l0 : l1;
      var intent = cpuIntent(S, balls, lvl, rng);
      var shooter = S.cur;
      shots[S.cur]++;
      var sim = simulateShot(balls, intent);
      balls = sim.balls;
      var out = resolveShot(S, balls, sim.shot);
      if (out.foul) fouls[shooter]++;
    }
    return { winner: S.winner, shots: shots, fouls: fouls, groups: S.groups.slice(),
             left: [S.groups[0] ? remaining(balls, S.groups[0]) : 7,
                    S.groups[1] ? remaining(balls, S.groups[1]) : 7] };
  }

  /* ---------- match state ---------- */
  var mode = 0;              /* 0 cpu, 1 practice, 2 duo, 3 online */
  var level = clamp(store('level') === null ? 1 : store('level'), 0, 2);
  var playing = false, paused = false, panelOpen = false, panelKind = '';
  var G = null;
  var room = null, mySlot = 0;
  var stateSeq = 0, appliedSeq = 0, replayedKey = '', pendingSnap = null;
  var againMe = false, againPeer = false;
  var lastPeerSeen = 0, lastPeerBeat = 0, beatTimer = 0, waitingShown = false, hiddenSince = 0;
  var fxParts = [], drag = null, keys = {};

  function practice() { return mode === 1; }
  function slotName(slot) {
    if (mode === 1) return 'You';
    if (mode === 0) return slot === 0 ? 'You' : 'CPU';
    if (mode === 2) return 'Player ' + (slot + 1);
    return slot === mySlot ? 'You' : 'Rival';
  }
  function isCpuTurn() { return mode === 0 && G && G.cur === 1 && G.phase === 'aim' && !G.over; }
  function isMyTurn() {
    if (!G || G.phase !== 'aim' || G.over) return false;
    if (mode === 3) return G.cur === mySlot;
    if (mode === 0) return G.cur === 0;
    return true;
  }
  function newMatch(breaker, seed) {
    G = {
      seed: seed, balls: rack(seed), groups: [null, null], cur: breaker,
      firstBreaker: breaker, phase: 'aim', aim: 0, power: 0, charging: false,
      inHand: true, kitchen: true, breakShot: true, shots: [0, 0], extra: 0,
      msg: '', msgT: 0, msgCol: '#fff', cpuT: 0, cpuPlan: null,
      over: false, winner: -1, overT: 0, counted: false,
      roll: null, viewBalls: null, authPhase: 'aim', shotNo: 0
    };
    resetAim();
    say(slotName(breaker) + (slotName(breaker) === 'You' ? ' break' : ' breaks') +
        ' — drag the cue ball behind the line', '#ffd9a0', 2.2);
    announceTurn();
  }
  function stateS() {
    return { practice: practice(), groups: G.groups, cur: G.cur,
             breakShot: G.breakShot, inHand: G.inHand, kitchen: G.kitchen,
             over: G.over, winner: G.winner, extra: G.extra,
             names: [slotName(0), slotName(1)] };
  }
  function applyS(S) {
    G.groups = S.groups; G.cur = S.cur; G.breakShot = S.breakShot;
    G.inHand = S.inHand; G.kitchen = S.kitchen; G.over = S.over;
    G.winner = S.winner; G.extra = S.extra || 0;
  }
  function resetAim() {
    var c = G.balls[0];
    var targets = legalTargets(G.balls, G.groups[G.cur], practice());
    var t = targets.slice().sort(function (a, b) {
      return Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y);
    })[0];
    G.aim = G.breakShot ? Math.atan2(0.5 - c.y, 1.5 - c.x)
      : t ? Math.atan2(t.y - c.y, t.x - c.x) : 0;
    G.power = 0; G.charging = false; G.cpuPlan = null;
  }
  function say(t, c, d) { G.msg = t; G.msgT = d || 1.8; G.msgCol = c || '#fff'; }
  function groupText(slot) {
    if (practice()) {
      var left = G.balls.filter(function (b) { return b.n && !b.in; }).length;
      return left + (left === 1 ? ' ball' : ' balls') + ' left';
    }
    var g = G.groups[slot];
    if (!g) return 'open table';
    var r = remaining(G.balls, g);
    return g + (r === 0 ? ' · on the 8' : ' · ' + r + ' left');
  }
  function announceTurn() {
    if (!G || G.over) return;
    var t = practice()
      ? 'Practice. ' + groupText(0) + ', shot ' + (G.shots[0] + G.extra + 1) + '.'
      : slotName(0) + ' ' + groupText(0) + '. ' + slotName(1) + ' ' + groupText(1) +
        '. ' + slotName(G.cur) + ' to shoot.';
    if (G.inHand) t += G.kitchen ? ' Ball in hand behind the head string.' : ' Ball in hand.';
    announce(t);
  }
  function autosave() {
    if (mode === 3 || !playing || !G || G.over || G.phase === 'roll') return;
    store('save', {
      mode: mode, level: level, seed: G.seed, balls: cloneBalls(G.balls),
      groups: G.groups, cur: G.cur, firstBreaker: G.firstBreaker,
      inHand: G.inHand, kitchen: G.kitchen, breakShot: G.breakShot,
      shots: G.shots, extra: G.extra
    });
    syncContinue();
  }
  function syncContinue() {
    var s = store('save');
    if (s && s.balls) {
      continueBtn.textContent = 'Continue rack' +
        (s.mode === 1 ? ' — practice' : s.mode === 0 ? ' vs Computer' : ', 2 players');
      continueBtn.classList.remove('hidden');
    } else continueBtn.classList.add('hidden');
  }

  /* ---------- shot flow ---------- */
  function fxEvent(kind, v, x, y) {
    if (kind === 'hit') sBall(v);
    else if (kind === 'rail') sRail(v);
    else if (kind === 'pot') {
      sPot();
      if (!reduced && geo.k) {
        var s = w2s(x, y);
        for (var i = 0; i < 10; i++) {
          var a = Math.random() * Math.PI * 2, sp = 30 + Math.random() * 90;
          fxParts.push({ x: s.x, y: s.y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 40,
                         t: 0, life: 0.5, col: COLORS[v] || '#fff' });
        }
      }
    }
  }
  function beginRollVisual(slot, intent, preBalls, replay, key) {
    var balls = cloneBalls(preBalls);
    var cue = balls[0];
    cue.x = intent.cx; cue.y = intent.cy; cue.in = false; cue.sink = 0;
    var v = clamp(intent.p, 0, 1) * MAXV;
    cue.vx = Math.cos(intent.a) * v; cue.vy = Math.sin(intent.a) * v;
    G.viewBalls = balls;
    G.roll = { slot: slot, intent: intent, replay: replay, key: key, fast: false,
               acc: 0, steps: 0, shot: { first: null, potted: [], scratch: false, rails: 0 } };
    G.phase = replay ? 'replay' : 'roll';
    sCue(intent.p);
  }
  function shootIntent(intent) {
    var slot = G.cur;
    intent = { a: intent.a, p: clamp(intent.p, 0.03, 1),
               cx: G.balls[0].x, cy: G.balls[0].y };
    G.shots[slot]++;
    G.shotNo++;
    var key = G.seed + '-' + G.shotNo + '-' + slot;
    if (mode === 3 && room && !room.isHost) {
      G.phase = 'waitpeer';
      sendToHost({ k: 'shot', intent: intent, key: key });
      announce('Shot sent. Waiting for the result…');
      say('Waiting for your rival…', '#fff', 2);
      return;
    }
    var pre = cloneBalls(G.balls);
    G.rollPre = pre;
    beginRollVisual(slot, intent, pre, false, key);
  }
  function finishRoll() {
    var roll = G.roll;
    G.roll = null;
    if (roll.replay) { G.viewBalls = null; afterReplay(); return; }
    G.balls = G.viewBalls; G.viewBalls = null;
    G.balls.forEach(function (b) { b.vx = b.vy = 0; });
    var S = stateS();
    var out = resolveShot(S, G.balls, roll.shot);
    applyS(S);
    afterResolve(out);
    if (mode === 3 && room && room.isHost) {
      broadcast({ slot: roll.slot, key: roll.key, intent: roll.intent, pre: G.rollPre });
    }
  }
  function afterResolve(out) {
    if (out.msg) say(out.msg, out.col, G.over ? 2.6 : 1.9);
    if (out.foul) sFoul();
    G.cpuT = 1.05;
    resetAim();
    if (G.over) {
      G.phase = 'over'; G.overT = 1.15;
      countResult();
      if (mode !== 3) { store('save', null); syncContinue(); }
    } else {
      G.phase = (mode === 3 && G.cur !== mySlot) ? 'waitpeer' : 'aim';
      announceTurn();
      autosave();
    }
  }
  function countResult() {
    if (G.counted) return;
    G.counted = true;
    if (mode === 0 && G.winner === 0) store('wins', (store('wins') || 0) + 1);
    if (mode === 3 && G.winner === mySlot) store('onlineWins', (store('onlineWins') || 0) + 1);
    if (mode === 1) {
      var total = G.shots[0] + G.extra, best = store('bestShots') || 0;
      if (!best || total < best) store('bestShots', total);
    }
  }
  function afterReplay() {
    if (pendingSnap) { var s = pendingSnap; pendingSnap = null; applySnapshot(s, true); return; }
    if (G.over) { G.phase = 'over'; G.overT = G.overT > 0 ? Math.min(G.overT, 0.6) : 0.6; return; }
    G.phase = (mode === 3 && G.cur !== mySlot) ? 'waitpeer' : 'aim';
    resetAim();
    announceTurn();
  }
  function stepRoll(dt) {
    var roll = G.roll;
    if (!roll) return;
    roll.acc += dt * (roll.fast ? 6 : 1);
    var steps = Math.floor(roll.acc / STEP);
    roll.acc -= steps * STEP;
    for (var i = 0; i < steps && !ballsStopped(G.viewBalls) && roll.steps < MAX_STEPS; i++) {
      stepBalls(G.viewBalls, roll.shot, STEP, fxEvent);
      roll.steps++;
    }
    if (ballsStopped(G.viewBalls) || roll.steps >= MAX_STEPS) finishRoll();
  }
  function gameOverPanel() {
    var title, text;
    if (mode === 1) {
      var total = G.shots[0] + G.extra, best = store('bestShots') || total;
      title = 'Table cleared!';
      text = total + ' shots' + (G.extra ? ' (including ' + G.extra + ' scratch penalty)' : '') +
        '\nBest clear: ' + best + ' shots';
      sWin();
    } else {
      var iWon = (mode === 0 && G.winner === 0) || (mode === 3 && G.winner === mySlot);
      if (mode === 2) title = slotName(G.winner) + ' wins the rack!';
      else title = iWon ? 'You sank the 8!' : mode === 0 ? 'The CPU wins this rack' : 'Rival wins the rack';
      text = MARKS[0] + ' ' + slotName(0) + ': ' + groupText(0) + ' · ' + G.shots[0] + ' shots\n' +
             MARKS[1] + ' ' + slotName(1) + ': ' + groupText(1) + ' · ' + G.shots[1] + ' shots';
      if (mode === 2 || iWon) sWin(); else sLose();
    }
    announce(title + ' ' + text.replace(/\n/g, ' '));
    if (mode === 3) {
      showPanel('Rack over', title, text, 'Rematch', requestRematch, 'Leave match', openMenu, 'over');
    } else {
      showPanel('Rack over', title, text, 'Play again', function () {
        startLocal(mode, null, mode === 1 ? 0 : 1 - G.firstBreaker);
      }, 'Main menu', openMenu, 'over');
    }
  }

  /* ---------- online: host arbitrates, turn-based ---------- */
  function sendToHost(msg) {
    if (!room.sendDirect(msg, { reliable: true })) room.send(msg.k, msg);
  }
  function snapshot(lastShot) {
    return {
      seq: ++stateSeq, seed: G.seed, balls: cloneBalls(G.balls),
      groups: G.groups, cur: G.cur, firstBreaker: G.firstBreaker,
      inHand: G.inHand, kitchen: G.kitchen, breakShot: G.breakShot,
      shots: G.shots, shotNo: G.shotNo,
      phase: G.over ? 'over' : 'aim', over: G.over, winner: G.winner,
      lastShot: lastShot || null
    };
  }
  function broadcast(lastShot) { if (room) room.replaceState(snapshot(lastShot)); }
  /* RTDB relay: null and empty arrays/objects are deleted (groups
     [null, null] vanishes whole on an open table), arrays may arrive
     as numeric-keyed objects; normalize every received snapshot. */
  function asArray(v) {
    if (Array.isArray(v)) return v;
    if (v && typeof v === 'object') {
      var out = [];
      Object.keys(v).forEach(function (k) { if (/^\d+$/.test(k)) out[+k] = v[k]; });
      return out;
    }
    return [];
  }
  function asVec(v, fallback) {
    var list = asArray(v), out = [];
    for (var i = 0; i < 3; i++) out.push(isFinite(list[i]) ? list[i] : fallback[i]);
    return out;
  }
  function asBalls(v) {
    var list = asArray(v), out = [];
    for (var i = 0; i < 16; i++) {
      var b = list[i] || {}, cur = G && G.balls[i];
      out.push({
        n: isFinite(b.n) ? clamp(b.n | 0, 0, 15) : cur ? cur.n : i,
        x: isFinite(b.x) ? b.x : cur ? cur.x : 0.5,
        y: isFinite(b.y) ? b.y : cur ? cur.y : 0.5,
        vx: 0, vy: 0, in: !!b.in,
        sink: isFinite(b.sink) ? clamp(b.sink, 0, 1) : b.in ? 1 : 0,
        px: isFinite(b.px) ? b.px : 0, py: isFinite(b.py) ? b.py : 0,
        spot: asVec(b.spot, [0, 0, 1]), axis: asVec(b.axis, [1, 0, 0])
      });
    }
    return out;
  }
  function normalizeSnapshot(snap) {
    var groupsIn = asArray(snap.groups), shotsIn = asArray(snap.shots);
    var lt = snap.lastShot, lastShot = null;
    if (lt && (lt.slot === 0 || lt.slot === 1) && lt.intent &&
        isFinite(lt.intent.a) && isFinite(lt.intent.p) &&
        isFinite(lt.intent.cx) && isFinite(lt.intent.cy)) {
      lastShot = {
        slot: lt.slot, key: String(lt.key || ''),
        intent: { a: lt.intent.a, p: lt.intent.p, cx: lt.intent.cx, cy: lt.intent.cy },
        pre: asBalls(lt.pre)
      };
    }
    return {
      seq: isFinite(snap.seq) ? snap.seq : 0,
      seed: isFinite(snap.seed) ? snap.seed : 1,
      balls: asBalls(snap.balls),
      groups: [groupsIn[0] === 'solids' || groupsIn[0] === 'stripes' ? groupsIn[0] : null,
               groupsIn[1] === 'solids' || groupsIn[1] === 'stripes' ? groupsIn[1] : null],
      cur: snap.cur === 1 ? 1 : 0,
      firstBreaker: snap.firstBreaker === 1 ? 1 : 0,
      inHand: !!snap.inHand, kitchen: !!snap.kitchen, breakShot: !!snap.breakShot,
      shots: [isFinite(shotsIn[0]) ? Math.max(0, shotsIn[0] | 0) : 0,
              isFinite(shotsIn[1]) ? Math.max(0, shotsIn[1] | 0) : 0],
      shotNo: isFinite(snap.shotNo) ? Math.max(0, snap.shotNo | 0) : 0,
      phase: snap.phase === 'over' ? 'over' : 'aim',
      over: !!snap.over,
      winner: snap.winner === 0 || snap.winner === 1 ? snap.winner : -1,
      lastShot: lastShot
    };
  }
  function validIntent(it) {
    if (!it || !isFinite(it.a) || !isFinite(it.p) ||
        !isFinite(it.cx) || !isFinite(it.cy)) return null;
    if (it.p < 0.03 || it.p > 1) return null;
    if (G.inHand) {
      if (!placementOk(G.balls, it.cx, it.cy, G.kitchen)) return null;
    } else if (Math.hypot(it.cx - G.balls[0].x, it.cy - G.balls[0].y) > 0.001) return null;
    return { a: it.a, p: it.p, cx: it.cx, cy: it.cy };
  }
  function hostReceive(msg) {
    if (!room || !room.isHost || !G) return;
    if (msg.k === 'shot') {
      if (G.over || G.cur !== 1 || G.phase !== 'waitpeer') return;
      var intent = validIntent(msg.intent);
      if (!intent) return;
      var pre = cloneBalls(G.balls);
      G.shots[1]++; G.shotNo++;
      var key = msg.key || (G.seed + '-' + G.shotNo + '-1');
      var sim = simulateShot(G.balls, intent);   /* host re-simulates exactly */
      G.balls = sim.balls;
      var S = stateS();
      var out = resolveShot(S, G.balls, sim.shot);
      applyS(S);
      if (out.msg) say(out.msg, out.col, G.over ? 2.6 : 1.9);
      if (out.foul) sFoul();
      G.cpuT = 1.05;
      if (G.over) { G.authPhase = 'over'; G.overT = 1.15; countResult(); }
      else G.authPhase = 'aim';
      broadcast({ slot: 1, key: key, intent: intent, pre: pre });
      beginRollVisual(1, intent, pre, true, key);   /* watch the rival's shot */
      replayedKey = key;
    } else if (msg.k === 'again') { againPeer = true; checkRematch(); }
  }
  function guestReceive(msg) {
    if (!room || room.isHost || !G) return;
    if (msg.k === 'again') { againPeer = true; checkRematch(); }
  }
  function applySnapshot(snap, force) {
    if (!snap) return;
    snap = normalizeSnapshot(snap);
    if (snap.seq <= appliedSeq) return;
    if (room && room.isHost) { appliedSeq = snap.seq; return; }
    if (G && G.phase === 'replay' && !force) { pendingSnap = snap; return; }
    appliedSeq = snap.seq;
    if (!G) newMatch(snap.firstBreaker, snap.seed);
    G.seed = snap.seed; G.balls = cloneBalls(snap.balls);
    G.groups = snap.groups; G.cur = snap.cur;
    G.firstBreaker = snap.firstBreaker;
    G.inHand = snap.inHand; G.kitchen = snap.kitchen;
    G.breakShot = snap.breakShot; G.shots = snap.shots;
    G.shotNo = snap.shotNo; G.over = snap.over; G.winner = snap.winner;
    G.authPhase = snap.phase;
    /* fresh rack (rematch): the guest never calls newMatch, so reset
       the end-of-rack timer/result flag left over from the last rack */
    if (snap.shotNo === 0 && !snap.lastShot) { G.overT = 0; G.counted = false; }
    var lt = snap.lastShot;
    if (lt && replayedKey !== lt.key) {
      replayedKey = lt.key;
      beginRollVisual(lt.slot, lt.intent, lt.pre, true, lt.key);
      return;
    }
    if (panelKind === 'again-wait') hidePanel();
    againMe = false; againPeer = false;
    if (G.over) { G.phase = 'over'; G.overT = 0.4; countResult(); }
    else {
      G.phase = G.cur === mySlot ? 'aim' : 'waitpeer';
      resetAim();
      announceTurn();
    }
  }
  function requestRematch() {
    againMe = true;
    if (room) { if (!room.sendDirect({ k: 'again' }, { reliable: true })) room.send('again', { k: 'again' }); }
    showPanel('Rack over', 'Waiting for your rival', 'Waiting for your rival to accept the rematch…',
      'Waiting…', function () {}, 'Leave match', openMenu, 'again-wait');
    checkRematch();
  }
  function checkRematch() {
    if (!room || !room.isHost || !againMe || !againPeer) return;
    againMe = false; againPeer = false;
    hidePanel();
    store('played', (store('played') || 0) + 1);
    newMatch(1 - G.firstBreaker, (Math.random() * 1e9) | 0);  /* breaker swaps */
    replayedKey = ''; pendingSnap = null;
    G.phase = G.cur === mySlot ? 'aim' : 'waitpeer';
    broadcast(null);
  }
  function startOnline(r) {
    room = r; mode = 3; mySlot = r.isHost ? 0 : 1;
    playing = true; paused = false; againMe = false; againPeer = false;
    stateSeq = 0; appliedSeq = 0; waitingShown = false;
    replayedKey = ''; pendingSnap = null;
    lastPeerSeen = performance.now(); lastPeerBeat = 0; beatTimer = 0;
    store('mode', 3); store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    hidePanel();
    newMatch(0, r.isHost ? (Math.random() * 1e9) | 0 : 1);  /* host breaks first */
    G.phase = G.cur === mySlot ? 'aim' : 'waitpeer';
    if (!r.isHost) say('Waiting for your rival…', '#fff', 3);
    if (r.isHost) broadcast(null);
    r.on('state', function (s) { lastPeerSeen = performance.now(); if (s) applySnapshot(s); });
    r.on('event', function (e) {
      if (e.mine) return;
      lastPeerSeen = performance.now();
      var msg = e.d || {}; msg.k = msg.k || e.type;
      if (r.isHost) hostReceive(msg); else guestReceive(msg);
    });
    r.on('direct-message', function (msg) {
      lastPeerSeen = performance.now();
      if (r.isHost) hostReceive(msg); else guestReceive(msg);
    });
    r.on('players-data', function (all) {
      Object.keys(all || {}).forEach(function (uid) {
        if (uid !== r.uid && all[uid] && all[uid].t && all[uid].t !== lastPeerBeat) {
          lastPeerBeat = all[uid].t; lastPeerSeen = performance.now();
        }
      });
    });
    r.on('player-left', function () { leftAlone('Your rival left the game.'); });
    r.on('closed', function (ev) { if (ev && ev.reason !== 'left') leftAlone('The game was closed.'); });
  }
  function leftAlone(text) {
    if (!playing || mode !== 3) return;
    showPanel('Online', 'Match ended', text, 'Main menu', openMenu, 'Main menu', openMenu, 'left');
  }
  function leaveOnline() {
    pingRtt = 0;
    if (room) { var r = room; room = null; try { r.leave(); } catch (e) {} }
  }

  /* ---------- view / drawing ---------- */
  var view = { w: 0, h: 0, dpr: 1 };
  var geo = {};
  var tableCache = { key: '', canvas: null };
  function resize() {
    view.dpr = Math.min(window.devicePixelRatio || 1, 2);
    view.w = canvas.clientWidth; view.h = canvas.clientHeight;
    canvas.width = Math.round(view.w * view.dpr);
    canvas.height = Math.round(view.h * view.dpr);
    layout();
  }
  window.addEventListener('resize', resize);
  window.addEventListener('orientationchange', function () { setTimeout(resize, 120); });
  var hudBottomCache = 0, hudBottomKey = '';
  function hudBottom() {
    if (!playing || !G) return 76;
    var key = view.w + 'x' + view.h;
    if (key === hudBottomKey && hudBottomCache) return hudBottomCache;
    var r = scoreEl.getBoundingClientRect();
    hudBottomKey = key;
    hudBottomCache = Math.max(r.bottom, 70) + 12;
    return hudBottomCache;
  }
  function layout() {
    var W = view.w, H = view.h, rot = H > W * 1.05, hud = hudBottom(), bar = 58;
    var availW = rot ? W - 28 : W - bar - 34;
    var availH = rot ? H - hud - bar - 18 : H - hud - 18;
    var tw = TW + 0.24, th = TH + 0.24;
    var k = rot ? Math.min(availW / th, availH / tw) : Math.min(availW / tw, availH / th);
    geo = { W: W, H: H, rot: rot, k: k, hud: hud, bar: bar,
            cx: rot ? W / 2 : 14 + availW / 2, cy: hud + availH / 2 };
    geo.barRect = rot ? { x: 34, y: H - bar + 8, w: W - 68, h: 40 }
                      : { x: W - bar + 8, y: hud + 14, w: 40, h: H - hud - 36 };
  }
  function w2s(x, y) {
    var dx = (x - 1) * geo.k, dy = (y - 0.5) * geo.k;
    return geo.rot ? { x: geo.cx - dy, y: geo.cy + dx }
                   : { x: geo.cx + dx, y: geo.cy + dy };
  }
  function s2w(sx, sy) {
    var dx = sx - geo.cx, dy = sy - geo.cy;
    return geo.rot ? { x: 1 + dy / geo.k, y: 0.5 - dx / geo.k }
                   : { x: 1 + dx / geo.k, y: 0.5 + dy / geo.k };
  }
  function worldT(c) {
    c.translate(geo.cx, geo.cy);
    if (geo.rot) c.rotate(Math.PI / 2);
    c.scale(geo.k, geo.k);
    c.translate(-1, -0.5);
  }
  function rr(c, x, y, w, h, r) {
    r = Math.min(r, w / 2, h / 2);
    c.beginPath();
    c.moveTo(x + r, y);
    c.arcTo(x + w, y, x + w, y + h, r);
    c.arcTo(x + w, y + h, x, y + h, r);
    c.arcTo(x, y + h, x, y, r);
    c.arcTo(x, y, x + w, y, r);
    c.closePath();
  }
  function text(t, x, y, size, col, align, weight) {
    ctx.font = (weight || 700) + ' ' + size + 'px system-ui, -apple-system, "Segoe UI", Roboto, sans-serif';
    ctx.fillStyle = col; ctx.textAlign = align || 'center'; ctx.textBaseline = 'middle';
    ctx.fillText(t, x, y);
  }
  function panel(x, y, w, h, r, fill) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,.35)'; ctx.shadowBlur = 8; ctx.shadowOffsetY = 3;
    rr(ctx, x, y, w, h, r); ctx.fillStyle = fill; ctx.fill();
    ctx.restore();
  }
  function diamond(c, x, y, s) {
    var g = c.createLinearGradient(x - s, y - s, x + s, y + s);
    g.addColorStop(0, '#fffef6'); g.addColorStop(1, '#b8c4c8');
    c.fillStyle = g;
    c.beginPath();
    c.moveTo(x, y - s); c.lineTo(x + s * 0.7, y); c.lineTo(x, y + s); c.lineTo(x - s * 0.7, y);
    c.closePath(); c.fill();
  }
  function tableSprite(w, h) {
    var dark = isDark();
    var key = w + 'x' + h + (dark ? 'd' : 'l');
    if (tableCache.key === key) return tableCache.canvas;
    var cv = document.createElement('canvas');
    cv.width = Math.max(2, w); cv.height = Math.max(2, h);
    var c = cv.getContext('2d');
    var k = w / (TW + 0.24), o = 0.12 * k;
    var X = function (x) { return o + x * k; }, Y = function (y) { return o + y * k; };
    var felt = dark ? '#1f7a5a' : '#24976b';
    var wood = dark ? '#6b3418' : '#7d4520';
    c.fillStyle = dark ? '#4a2410' : '#5a2f14';
    rr(c, 0, 0, w, h, 0.05 * k); c.fill();
    c.fillStyle = wood; rr(c, 0, 0, w, h, 0.05 * k); c.fill();
    /* wood grain, drawn */
    var rng = mulberry(4242);
    c.save(); rr(c, 0, 0, w, h, 0.05 * k); c.clip();
    for (var i = 0; i < 46; i++) {
      var gy = rng() * h, amp = 2 + rng() * 5, ph = rng() * 7;
      c.strokeStyle = 'rgba(' + (rng() > 0.5 ? '255,205,150' : '30,12,4') + ',' + (0.05 + rng() * 0.1) + ')';
      c.lineWidth = 1 + rng() * 2.2;
      c.beginPath();
      for (var gx = 0; gx <= w; gx += 14) {
        var yy = gy + Math.sin(gx / w * 9 + ph) * amp;
        if (gx === 0) c.moveTo(gx, yy); else c.lineTo(gx, yy);
      }
      c.stroke();
    }
    var lg = c.createLinearGradient(0, 0, 0, h);
    lg.addColorStop(0, 'rgba(255,220,180,.18)'); lg.addColorStop(0.08, 'rgba(255,220,180,0)');
    lg.addColorStop(0.92, 'rgba(0,0,0,0)'); lg.addColorStop(1, 'rgba(0,0,0,.35)');
    c.fillStyle = lg; c.fillRect(0, 0, w, h);
    c.restore();
    /* felt with a drawn nap */
    c.fillStyle = felt;
    c.fillRect(X(-0.035), Y(-0.035), (TW + 0.07) * k, (TH + 0.07) * k);
    rng = mulberry(777);
    for (i = 0; i < 2600; i++) {
      var fx = X(-0.035) + rng() * (TW + 0.07) * k;
      var fy = Y(-0.035) + rng() * (TH + 0.07) * k;
      c.fillStyle = rng() > 0.5 ? 'rgba(255,255,255,.045)' : 'rgba(0,40,20,.06)';
      c.fillRect(fx, fy, 1.6, 1.6);
    }
    /* cushions */
    c.fillStyle = shade(felt, -0.22);
    var cs = 0.035;
    [[0.07, -cs, 1 - 0.055, 0], [1 + 0.055, -cs, TW - 0.07, 0],
     [0.07, TH, 1 - 0.055, TH + cs], [1 + 0.055, TH, TW - 0.07, TH + cs],
     [-cs, 0.07, 0, TH - 0.07], [TW, 0.07, TW + cs, TH - 0.07]].forEach(function (s) {
      c.fillRect(X(s[0]), Y(s[1]), (s[2] - s[0]) * k, (s[3] - s[1]) * k);
    });
    c.fillStyle = 'rgba(255,255,255,.06)';
    c.fillRect(X(0.07), Y(-0.004), (1 - 0.125) * k, 0.004 * k);
    /* lamp light over the table */
    var g = c.createRadialGradient(X(1), Y(0.5), 0, X(1), Y(0.5), k * 1.2);
    g.addColorStop(0, 'rgba(255,255,220,.16)'); g.addColorStop(1, 'rgba(0,0,0,.25)');
    c.fillStyle = g;
    c.fillRect(X(-0.035), Y(-0.035), (TW + 0.07) * k, (TH + 0.07) * k);
    /* head string and foot spot */
    c.strokeStyle = 'rgba(255,255,255,.18)'; c.lineWidth = 1;
    c.beginPath(); c.moveTo(X(0.5), Y(0)); c.lineTo(X(0.5), Y(TH)); c.stroke();
    c.fillStyle = 'rgba(255,255,255,.35)';
    c.beginPath(); c.arc(X(1.5), Y(0.5), 0.006 * k, 0, 7); c.fill();
    /* pockets */
    POCKETS.forEach(function (pk) {
      c.fillStyle = '#2a1a0c';
      c.beginPath(); c.arc(X(pk[0]), Y(pk[1]), (pk[2] + 0.014) * k, 0, 7); c.fill();
      var pg = c.createRadialGradient(X(pk[0]), Y(pk[1]), 0, X(pk[0]), Y(pk[1]), pk[2] * k);
      pg.addColorStop(0, '#000'); pg.addColorStop(0.8, '#0a0a0a'); pg.addColorStop(1, '#262626');
      c.fillStyle = pg;
      c.beginPath(); c.arc(X(pk[0]), Y(pk[1]), pk[2] * k, 0, 7); c.fill();
    });
    /* mother-of-pearl diamonds */
    for (i = 1; i < 8; i++) if (i !== 4) {
      diamond(c, X(i * 0.25), Y(-0.08), 0.012 * k);
      diamond(c, X(i * 0.25), Y(TH + 0.08), 0.012 * k);
    }
    for (i = 1; i < 4; i++) {
      diamond(c, X(-0.08), Y(i * 0.25), 0.012 * k);
      diamond(c, X(TW + 0.08), Y(i * 0.25), 0.012 * k);
    }
    tableCache = { key: key, canvas: cv };
    return cv;
  }
  var CAP = 0.5, CAPR = Math.sqrt(1 - CAP * CAP);
  function capPath(c, x, y, r, ax, ay, az) {
    var L = Math.hypot(ax, ay);
    var ell = function () {
      if (L < 1e-4) { c.arc(x, y, CAPR * r, 0, 7); return; }
      c.ellipse(x + ax * CAP * r, y + ay * CAP * r,
                CAPR * r * Math.abs(az) + 0.01, CAPR * r, Math.atan2(ay, ax), 0, 7);
    };
    if (L <= CAP) { if (az > 0) { c.beginPath(); ell(); c.fill(); } return; }
    var ux = ax / L, uy = ay / L, d = CAP / L * r, px = -uy, py = ux;
    var half = function () {
      c.moveTo(x + ux * d + px * 2 * r, y + uy * d + py * 2 * r);
      c.lineTo(x + ux * 2 * r + px * 2 * r, y + uy * 2 * r + py * 2 * r);
      c.lineTo(x + ux * 2 * r - px * 2 * r, y + uy * 2 * r - py * 2 * r);
      c.lineTo(x + ux * d - px * 2 * r, y + uy * d - py * 2 * r);
      c.closePath();
    };
    if (az >= 0) { c.beginPath(); ell(); c.fill(); c.beginPath(); half(); c.fill(); }
    else {
      c.save(); c.beginPath(); half(); c.clip();
      c.beginPath(); half(); ell(); c.fill('evenodd'); c.restore();
    }
  }
  function drawBallW(c, b, x, y, r) {
    var col = COLORS[b.n];
    var g = c.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.1, x, y, r * 1.05);
    g.addColorStop(0, shade(col, 0.45)); g.addColorStop(0.55, col); g.addColorStop(1, shade(col, -0.45));
    c.fillStyle = g;
    c.beginPath(); c.arc(x, y, r, 0, 7); c.fill();
    var sx = b.spot[0], sy = b.spot[1], sz = b.spot[2];
    c.save();
    c.beginPath(); c.arc(x, y, r, 0, 7); c.clip();
    if (b.n >= 9 && b.axis) {
      var wg = c.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
      wg.addColorStop(0, '#ffffff'); wg.addColorStop(0.45, '#efeadc'); wg.addColorStop(1, '#8c887c');
      c.fillStyle = wg;
      capPath(c, x, y, r, b.axis[0], b.axis[1], b.axis[2]);
      capPath(c, x, y, r, -b.axis[0], -b.axis[1], -b.axis[2]);
    }
    if (b.n > 0 && sz > -0.15) {
      var qx = x + sx * r * 0.82, qy = y + sy * r * 0.82, f = Math.max(0.15, sz);
      c.save(); c.translate(qx, qy); c.rotate(Math.atan2(sy, sx));
      c.scale(0.35 + 0.65 * f, 1);
      c.fillStyle = '#f7f4ea';
      c.beginPath(); c.arc(0, 0, r * 0.44, 0, 7); c.fill();
      c.restore();
      if (sz > 0.35) {
        c.fillStyle = '#111';
        c.font = '800 ' + (r * 0.56) + 'px system-ui, sans-serif';
        c.textAlign = 'center'; c.textBaseline = 'middle';
        c.save(); c.translate(qx, qy);
        if (geo.rot) c.rotate(-Math.PI / 2);
        c.fillText(String(b.n), 0, r * 0.03);
        c.restore();
      }
    } else if (b.n === 0 && sz > 0) {
      c.fillStyle = 'rgba(200,40,40,.55)';
      c.beginPath();
      c.arc(x + sx * r * 0.8, y + sy * r * 0.8, r * 0.1 * (0.4 + sz), 0, 7);
      c.fill();
    }
    c.restore();
    c.save(); c.translate(x - r * 0.35, y - r * 0.4); c.scale(1, 0.7);
    var s = c.createRadialGradient(0, 0, 0, 0, 0, r * 0.4);
    s.addColorStop(0, 'rgba(255,255,255,.85)'); s.addColorStop(1, 'rgba(255,255,255,0)');
    c.fillStyle = s;
    c.beginPath(); c.arc(0, 0, r * 0.4, 0, 7); c.fill();
    c.restore();
  }
  function rayCast(balls, aim) {
    var c = balls[0], dx = Math.cos(aim), dy = Math.sin(aim);
    var tBest = 9, hit = null;
    balls.forEach(function (b) {
      if (b.in || b === c) return;
      var fx = c.x - b.x, fy = c.y - b.y;
      var bq = fx * dx + fy * dy, cq = fx * fx + fy * fy - 4 * R * R;
      var disc = bq * bq - cq;
      if (disc < 0) return;
      var t = -bq - Math.sqrt(disc);
      if (t > 0 && t < tBest) { tBest = t; hit = b; }
    });
    var tw = Math.min(
      dx > 0 ? (TW - R - c.x) / dx : dx < 0 ? (R - c.x) / dx : 9,
      dy > 0 ? (TH - R - c.y) / dy : dy < 0 ? (R - c.y) / dy : 9);
    if (tw < tBest) { tBest = tw; hit = null; }
    return { t: tBest, hit: hit, gx: c.x + dx * tBest, gy: c.y + dy * tBest };
  }
  function drawCueStick(c, cue, ang, pow) {
    c.save(); c.translate(cue.x, cue.y); c.rotate(ang + Math.PI);
    var off = R * 1.6 + pow * 0.18, L = 1.45;
    c.fillStyle = 'rgba(0,0,0,.3)'; c.fillRect(off + 0.01, 0.01, L, 0.012);
    var seg = function (a, b, col1, col2) {
      var lg = c.createLinearGradient(0, -0.012, 0, 0.012);
      lg.addColorStop(0, col1); lg.addColorStop(0.45, shade(col1, 0.3)); lg.addColorStop(1, col2);
      c.fillStyle = lg;
      c.beginPath();
      c.moveTo(off + a, -(0.0045 + a * 0.006));
      c.lineTo(off + b, -(0.0045 + b * 0.006));
      c.lineTo(off + b, 0.0045 + b * 0.006);
      c.lineTo(off + a, 0.0045 + a * 0.006);
      c.closePath(); c.fill();
    };
    seg(0, 0.008, '#4d7cc4', '#1a3460');
    seg(0.008, 0.03, '#f4f0e6', '#a8a294');
    seg(0.03, 0.95, '#e2c08a', '#8a6538');
    seg(0.95, 1.2, '#3a1c0e', '#120804');
    seg(1.2, L, '#24150b', '#0a0503');
    c.strokeStyle = 'rgba(255,255,255,.12)'; c.lineWidth = 0.002;
    for (var x = 0.97; x < 1.18; x += 0.012) {
      c.beginPath(); c.moveTo(off + x, -0.011); c.lineTo(off + x + 0.006, 0.011); c.stroke();
    }
    c.restore();
  }
  function drawGuide(balls, aim, group, colGuide) {
    var c = balls[0], rc = rayCast(balls, aim);
    ctx.strokeStyle = colGuide || 'rgba(255,255,255,.65)';
    ctx.lineWidth = 0.004; ctx.setLineDash([0.015, 0.012]);
    ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(rc.gx, rc.gy); ctx.stroke();
    ctx.setLineDash([]);
    ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 0.003;
    ctx.beginPath(); ctx.arc(rc.gx, rc.gy, R, 0, 7); ctx.stroke();
    if (rc.hit) {
      var nx = rc.hit.x - rc.gx, ny = rc.hit.y - rc.gy, nd = Math.hypot(nx, ny);
      var ok = legalTargets(balls, group, practice()).indexOf(rc.hit) >= 0;
      ctx.strokeStyle = ok ? 'rgba(255,255,255,.55)' : 'rgba(255,90,80,.85)';
      ctx.lineWidth = 0.004;
      ctx.beginPath();
      ctx.moveTo(rc.hit.x, rc.hit.y);
      ctx.lineTo(rc.hit.x + nx / nd * 0.16, rc.hit.y + ny / nd * 0.16);
      ctx.stroke();
      if (!ok) {
        ctx.beginPath();
        ctx.moveTo(rc.gx - R * 0.6, rc.gy - R * 0.6); ctx.lineTo(rc.gx + R * 0.6, rc.gy + R * 0.6);
        ctx.moveTo(rc.gx + R * 0.6, rc.gy - R * 0.6); ctx.lineTo(rc.gx - R * 0.6, rc.gy + R * 0.6);
        ctx.stroke();
      }
    }
  }
  /* HUD nel DOM: modalità alto-sinistra, punteggio grande alto-centro
     (nomi, palline rimaste, gruppo, mini palline), ping mini
     basso-sinistra solo online. Niente pillole, niente chip. */
  var hudCache = '';
  function ballDot(n, potted) {
    var col = COLORS[n];
    var bg = n >= 9
      ? 'linear-gradient(180deg,#f4f1e8 22%,' + col + ' 22%,' + col + ' 78%,#f4f1e8 78%)'
      : col;
    return '<i class="' + (potted ? 'potted' : '') + '" style="background:' + bg + '"></i>';
  }
  function syncHud() {
    var inGame = playing && !!G;
    hudModeEl.classList.toggle('hidden', !inGame);
    scoreEl.classList.toggle('hidden', !inGame);
    btnPause.classList.toggle('hidden', !inGame);
    var ping = inGame && mode === 3 && pingRtt;
    pingEl.classList.toggle('hidden', !ping);
    if (ping) {
      pingMsEl.textContent = Math.round(pingRtt) + ' ms';
      pingEl.className = pingRtt <= 100 ? '' : pingRtt <= 200 ? 'warn' : 'bad';
    }
    if (!inGame) { hudCache = ''; return; }
    var modeName = mode === 0 ? 'vs Computer' : mode === 1 ? 'Practice'
      : mode === 2 ? '2 Players' : 'Online';
    var aiming = G.phase === 'aim' && !G.over && isMyTurn();
    var modeSub = mode === 0 ? LEVELS[level].label + ' · tap the table to aim'
      : mode === 1 ? 'Clear the table in few shots'
      : mode === 2 ? 'Solids vs stripes, take turns'
      : 'Tap the table to aim';
    if (aiming && G.inHand) modeSub = G.kitchen
      ? 'Drag the cue ball behind the line' : 'Ball in hand: drag the cue ball';
    else if (aiming) modeSub = 'Tap to aim · pull the power bar';
    var cheapKey = [mode, level, mySlot, G.cur, G.phase, G.over, G.inHand, G.kitchen,
      G.groups[0], G.groups[1], G.shots[0], G.shots[1], G.extra,
      G.balls.map(function (b) { return b.in ? 1 : 0; }).join('')].join('|');
    if (cheapKey === hudCache) return;
    var note = G.over ? 'Rack over'
      : G.phase === 'roll' || G.phase === 'replay' ? 'Rolling…'
      : isCpuTurn() ? 'CPU lining up…'
      : mode === 3 && G.cur !== mySlot ? 'Rival at the table…'
      : practice() ? 'Your shot'
      : slotName(G.cur) + ' to shoot';
    var sides = practice()
      ? [{ name: 'Shots', score: String(G.shots[0] + G.extra), group: 'practice',
           balls: G.balls.filter(function (b) { return b.n && !b.in; })
             .slice(0, 7).map(function (b) { return ballDot(b.n, false); }).join(''),
           turn: true },
         { name: 'Balls left', score: String(G.balls.filter(function (b) { return b.n && !b.in; }).length),
           group: groupText(0).replace(/^\d+ balls? /, ''),
           balls: ballDot(8, ballN(G.balls, 8).in), turn: false }]
      : [0, 1].map(function (slot) {
          var grp = G.groups[slot];
          var list = grp ? (grp === 'solids' ? [1,2,3,4,5,6,7] : [9,10,11,12,13,14,15]) : [];
          var left = grp ? remaining(G.balls, grp) : null;
          return { name: slotName(slot),
            score: !grp ? '–' : left === 0 ? '8' : String(left),
            group: !grp ? 'open table' : left === 0 ? 'on the 8' : grp + ' left',
            balls: (list.length ? list : [1,2,3,4,5,6,7]).map(function (n) {
              return ballDot(n, !grp || ballN(G.balls, n).in);
            }).join(''),
            turn: G.cur === slot && !G.over };
        });
    hudCache = cheapKey;
    hudModeName.textContent = modeName;
    hudModeSub.textContent = modeSub;
    sbMidTopEl.textContent = practice() ? 'PRACTICE' : '8-BALL';
    sbNoteEl.textContent = note;
    sides.forEach(function (x, i) {
      sbEls[i].name.textContent = x.name;
      sbEls[i].score.textContent = x.score;
      sbEls[i].group.textContent = x.group;
      sbEls[i].balls.innerHTML = x.balls;
      sbEls[i].side.classList.toggle('turn', !!x.turn);
    });
  }
  function drawBar() {
    var b = geo.barRect, horiz = geo.rot, dark = isDark();
    var active = (drag && drag.kind === 'power') || G.charging || G.power > 0.02;
    ctx.globalAlpha = active ? 0.97 : 0.55;
    panel(b.x, b.y, b.w, b.h, 9, dark ? 'rgba(16,42,32,.92)' : 'rgba(255,250,238,.92)');
    var p = G.power;
    var g = horiz ? ctx.createLinearGradient(b.x, 0, b.x + b.w, 0)
                  : ctx.createLinearGradient(0, b.y, 0, b.y + b.h);
    g.addColorStop(0, '#2fbf71'); g.addColorStop(0.6, '#f2c12e'); g.addColorStop(1, '#e8423a');
    ctx.save();
    rr(ctx, b.x + 6, b.y + 6, b.w - 12, b.h - 12, 8); ctx.clip();
    ctx.fillStyle = dark ? 'rgba(0,0,0,.4)' : 'rgba(23,48,31,.14)';
    ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = g;
    if (horiz) ctx.fillRect(b.x + 6, b.y + 6, (b.w - 12) * p, b.h - 12);
    else ctx.fillRect(b.x + 6, b.y + 6, b.w - 12, (b.h - 12) * p);
    ctx.restore();
    var ink = dark ? 'rgba(244,241,228,.75)' : 'rgba(33,48,31,.75)';
    if (p > 0.02) {
      text(Math.round(p * 100) + '%', b.x + b.w / 2,
           horiz ? b.y + b.h / 2 : b.y + b.h - 18, 12,
           p > 0.45 ? '#fff' : ink, 'center', 850);
    } else {
      text(horiz ? 'POWER  ▸  drag →' : 'POWER', b.x + b.w / 2,
           horiz ? b.y + b.h / 2 : b.y + 22, 11, ink, 'center', 800);
      if (!horiz) text('▼', b.x + b.w / 2, b.y + 42, 12, ink, 'center', 800);
    }
    ctx.globalAlpha = 1;
  }
  /* la sala biliardo: parete verde scura, pavimento in legno, lampade */
  var sceneCache = { key: '', wall: null, glow: null };
  function scene(W, H, dark) {
    var horizon = H * 0.8;
    var skey = W + 'x' + H + (dark ? 'd' : 'l');
    if (sceneCache.key !== skey) {
      var wallG = ctx.createLinearGradient(0, 0, 0, horizon);
      if (dark) { wallG.addColorStop(0, '#17452f'); wallG.addColorStop(1, '#0d2a1c'); }
      else { wallG.addColorStop(0, '#e9dfc8'); wallG.addColorStop(1, '#cdbb96'); }
      var glowG = ctx.createRadialGradient(W / 2, H * 0.46, 10, W / 2, H * 0.46, Math.max(W, H) * 0.58);
      glowG.addColorStop(0, 'rgba(255,238,196,.30)'); glowG.addColorStop(1, 'rgba(255,238,196,0)');
      sceneCache = { key: skey, wall: wallG, glow: glowG };
    }
    var wall = sceneCache.wall;
    ctx.fillStyle = wall; ctx.fillRect(0, 0, W, horizon);
    ctx.fillStyle = dark ? '#3a1c0c' : '#8a6238';
    ctx.fillRect(0, horizon, W, H - horizon);
    ctx.strokeStyle = 'rgba(40,20,5,.3)'; ctx.lineWidth = 1;
    for (var i = 1; i < 4; i++) {
      var y = horizon + (H - horizon) * i / 4;
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke();
    }
    ctx.fillStyle = dark ? 'rgba(201,151,63,.5)' : 'rgba(107,52,24,.55)';
    ctx.fillRect(0, horizon - 3, W, 3);
    /* alone caldo delle lampade sopra il tavolo */
    ctx.fillStyle = sceneCache.glow; ctx.fillRect(0, 0, W, H);
  }
  function draw(tNow) {
    syncHud();
    layout();
    var W = geo.W, H = geo.H, dark = isDark();
    ctx.setTransform(view.dpr, 0, 0, view.dpr, 0, 0);
    scene(W, H, dark);
    if (!G) return;
    var balls = G.viewBalls || G.balls;
    var tw = (TW + 0.24) * geo.k, th = (TH + 0.24) * geo.k;
    ctx.save();
    ctx.translate(geo.cx, geo.cy);
    if (geo.rot) ctx.rotate(Math.PI / 2);
    ctx.shadowColor = 'rgba(0,0,0,.55)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 12;
    ctx.drawImage(tableSprite(Math.round(tw), Math.round(th)), -tw / 2, -th / 2, tw, th);
    ctx.restore();
    ctx.save(); worldT(ctx);
    balls.forEach(function (b) {
      if (b.in) return;
      ctx.fillStyle = 'rgba(0,0,0,.32)';
      ctx.beginPath();
      ctx.ellipse(b.x + R * 0.28, b.y + R * 0.34, R * 1.02, R * 0.74, 0, 0, 7);
      ctx.fill();
    });
    var aiming = playing && G.phase === 'aim' && !G.over && isMyTurn() && !balls[0].in;
    var cpuAiming = playing && isCpuTurn() && G.cpuPlan && !balls[0].in;
    if (aiming) drawGuide(balls, G.aim, G.groups[G.cur]);
    if (cpuAiming) drawGuide(balls, G.cpuPlan.a, G.groups[1], 'rgba(255,209,102,.55)');
    balls.forEach(function (b) {
      if (b.in) {
        if (b.sink < 1) {
          ctx.globalAlpha = 1 - b.sink;
          drawBallW(ctx, b, lerp(b.x, b.px, b.sink), lerp(b.y, b.py, b.sink), R * (1 - b.sink * 0.5));
          ctx.globalAlpha = 1;
        }
        return;
      }
      drawBallW(ctx, b, b.x, b.y, R);
    });
    if (aiming && !(drag && drag.kind === 'place')) drawCueStick(ctx, balls[0], G.aim, G.power);
    if (cpuAiming) drawCueStick(ctx, balls[0], G.cpuPlan.a, G.cpuPlan.p * 0.6);
    if (G.inHand && aiming) {
      ctx.strokeStyle = 'rgba(255,255,255,.85)'; ctx.lineWidth = 0.004;
      ctx.setLineDash([0.01, 0.008]);
      ctx.beginPath(); ctx.arc(balls[0].x, balls[0].y, R * 1.65, 0, 7); ctx.stroke();
      ctx.setLineDash([]);
      if (G.kitchen) {
        ctx.fillStyle = 'rgba(255,255,255,.07)';
        ctx.fillRect(0, 0, 0.5, TH);
      }
    }
    ctx.restore();
    if (playing && (aiming || G.phase === 'roll' || G.phase === 'replay')) drawBar();
    fxParts.forEach(function (f) {
      ctx.globalAlpha = Math.max(0, 1 - f.t / f.life);
      ctx.fillStyle = f.col;
      ctx.beginPath(); ctx.arc(f.x, f.y, 3, 0, 7); ctx.fill();
      ctx.globalAlpha = 1;
    });
    if (G.msgT > 0 && G.msg && playing) {
      ctx.globalAlpha = clamp(G.msgT * 2, 0, 1);
      ctx.font = '850 19px system-ui, sans-serif';
      var msgSize = Math.min(19, 19 * (W - 68) / Math.max(1, ctx.measureText(G.msg).width));
      ctx.font = '850 ' + msgSize + 'px system-ui, sans-serif';
      var mw = Math.min(W - 24, ctx.measureText(G.msg).width + 44);
      panel(W / 2 - mw / 2, geo.cy - 26, mw, 52, 9, dark ? 'rgba(16,42,32,.94)' : 'rgba(255,250,238,.95)');
      text(G.msg, W / 2, geo.cy + 1, msgSize,
           dark ? G.msgCol : (G.msgCol === '#fff' ? '#17301f' : shade(G.msgCol, -0.25)),
           'center', 850);
      ctx.globalAlpha = 1;
    }
  }

  /* ---------- panels / menu ---------- */
  var primaryFn = null, secondaryFn = null;
  function showPanel(eyebrow, title, body, pLabel, pFn, sLabel, sFn, kind) {
    document.getElementById('ov-title').textContent = eyebrow;
    document.getElementById('ov-name').textContent = title;
    document.getElementById('ov-text').textContent = body;
    var p = document.getElementById('ov-primary'), s = document.getElementById('ov-secondary');
    p.textContent = pLabel; s.textContent = sLabel;
    primaryFn = pFn; secondaryFn = sFn;
    /* pp-sec-dup: niente secondo pulsante uguale al primo */
    document.getElementById('ov-secondary').style.display = (!sLabel || sLabel === pLabel) ? 'none' : '';
    overlayEl.classList.remove('hidden');
    panelOpen = true; panelKind = kind || '';
  }
  function hidePanel() {
    overlayEl.classList.add('hidden');
    panelOpen = false; panelKind = ''; paused = false;
  }
  document.getElementById('ov-primary').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick(); if (primaryFn) primaryFn();
  });
  document.getElementById('ov-secondary').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick(); if (secondaryFn) secondaryFn();
  });
  function startLocal(m, resume, breaker) {
    leaveOnline();
    mode = m; playing = true; paused = false;
    store('mode', m); store('level', level);
    if (!resume) store('played', (store('played') || 0) + 1);
    startEl.classList.add('hidden');
    hidePanel();
    if (resume) {
      newMatch(resume.firstBreaker || 0, resume.seed || 1);
      G.balls = cloneBalls(resume.balls);
      G.groups = resume.groups; G.cur = resume.cur;
      G.inHand = resume.inHand; G.kitchen = resume.kitchen;
      G.breakShot = resume.breakShot; G.shots = resume.shots;
      G.extra = resume.extra || 0;
      G.phase = 'aim'; G.cpuT = 1.05;
      resetAim();
      say('Rack resumed — ' + slotName(G.cur) + ' to shoot', '#ffd9a0', 1.8);
      announceTurn();
    } else {
      newMatch(breaker || 0, (Math.random() * 1e9) | 0);
    }
    autosave();
  }
  function openMenu() {
    leaveOnline();
    playing = false; paused = false;
    hidePanel();
    startEl.classList.remove('hidden');
    updateRecord(); syncContinue();
  }
  function updateRecord() {
    var parts = [];
    var wins = store('wins') || 0, best = store('bestShots') || 0;
    var played = store('played') || 0, ow = store('onlineWins') || 0;
    if (wins) parts.push(wins + (wins === 1 ? ' win' : ' wins') + ' vs Computer');
    if (ow) parts.push(ow + ' online ' + (ow === 1 ? 'win' : 'wins'));
    if (best) parts.push('Best practice clear: ' + best + ' shots');
    if (played) parts.push(played + ' racks played');
    recordEl.textContent = parts.length ? parts.join('  ·  ')
      : 'Casual, Regular or Shark — or clear the table in Practice.';
  }
  function pauseGame() {
    if (!playing || panelOpen || (G && G.over)) return;
    if (mode === 3) {
      showPanel('Paused', 'Pool', 'Online racks keep going — your rival will not wait for you.',
        'Resume', hidePanel, 'Leave game', openMenu, 'pause');
    } else {
      paused = true;
      showPanel('Paused', 'Pool',
        practice() ? 'Practice · ' + groupText(0) + ' · ' + (G.shots[0] + G.extra) + ' shots so far.'
          : slotName(0) + ': ' + groupText(0) + '\n' + slotName(1) + ': ' + groupText(1) +
            '\n' + slotName(G.cur) + ' to shoot.',
        'Resume', hidePanel, 'Main menu', openMenu, 'pause');
    }
  }

  /* ---------- input ---------- */
  function inBar(p) {
    var b = geo.barRect;
    return p.x >= b.x - 10 && p.x <= b.x + b.w + 10 &&
           p.y >= b.y - 10 && p.y <= b.y + b.h + 10;
  }
  function barValue(p) {
    var b = geo.barRect;
    return geo.rot ? clamp((p.x - b.x - 6) / (b.w - 12), 0, 1)
                   : clamp((p.y - b.y - 6) / (b.h - 12), 0, 1);
  }
  function aimAt(p) {
    var w = s2w(p.x, p.y), c = G.balls[0];
    if (Math.hypot(w.x - c.x, w.y - c.y) > R * 1.2) {
      G.aim = Math.atan2(w.y - c.y, w.x - c.x);
    }
  }
  canvas.addEventListener('pointerdown', function (e) {
    if (!playing || !G || panelOpen || paused) return;
    e.preventDefault();
    try { canvas.setPointerCapture(e.pointerId); } catch (err) {}
    var p = { x: e.clientX, y: e.clientY };
    if (G.phase === 'roll' || G.phase === 'replay') {
      if (G.roll) G.roll.fast = true;
      return;
    }
    if (G.phase !== 'aim') return;
    if (!isMyTurn()) {
      say(mode === 0 ? 'CPU is at the table…' : 'Wait for your rival…', '#fff', 1.1);
      return;
    }
    if (inBar(p)) { drag = { kind: 'power', id: e.pointerId }; G.power = barValue(p); return; }
    var w = s2w(p.x, p.y), c = G.balls[0];
    var grab = Math.max(R * 3, 36 / geo.k);
    if (G.inHand && Math.hypot(w.x - c.x, w.y - c.y) < grab) {
      drag = { kind: 'place', id: e.pointerId };
      return;
    }
    drag = { kind: 'aim', id: e.pointerId, lx: p.x, ly: p.y,
             fine: Math.hypot(w.x - c.x, w.y - c.y) < 0.12 };
    if (!drag.fine) aimAt(p);
  });
  canvas.addEventListener('pointermove', function (e) {
    if (!drag || drag.id !== e.pointerId || !G || !isMyTurn()) return;
    var p = { x: e.clientX, y: e.clientY };
    if (drag.kind === 'power') { G.power = barValue(p); return; }
    if (drag.kind === 'place') {
      var w = s2w(p.x, p.y), c = G.balls[0];
      var nx = clamp(w.x, R, TW - R), ny = clamp(w.y, R, TH - R);
      if (G.kitchen) nx = Math.min(nx, 0.5);
      if (placementOk(G.balls, nx, ny, G.kitchen)) { c.x = nx; c.y = ny; }
      else if (!drag.warned) {
        drag.warned = true;
        say(G.kitchen && w.x > 0.5 ? 'Behind the head string on the break'
          : 'The cue ball does not fit there', '#ffd9a0', 1.2);
      }
      return;
    }
    if (drag.fine) {
      /* drag near the cue ball: sideways movement turns the aim finely */
      var a = s2w(drag.lx, drag.ly), b = s2w(p.x, p.y);
      var dx = (b.x - a.x) * geo.k, dy = (b.y - a.y) * geo.k;
      var perp = -Math.sin(G.aim) * dx + Math.cos(G.aim) * dy;
      G.aim += perp * 0.0016;
      drag.lx = p.x; drag.ly = p.y;
    } else aimAt(p);
  });
  function pointerEnd(e, cancelled) {
    if (!drag || drag.id !== e.pointerId) return;
    var d = drag; drag = null;
    if (!G) return;
    if (d.kind === 'power') {
      if (!cancelled && isMyTurn()) {
        if (G.power > 0.03) shootIntent({ a: G.aim, p: G.power });
        else say('Pull the power bar further to shoot', '#ffd9a0', 1.2);
      }
      G.power = 0;
    } else if (d.kind === 'place' && !cancelled) {
      resetAimKeepPlace();
    }
  }
  function resetAimKeepPlace() {
    var c = G.balls[0];
    G.aim = G.breakShot ? Math.atan2(0.5 - c.y, 1.5 - c.x) : G.aim;
  }
  canvas.addEventListener('pointerup', function (e) { pointerEnd(e, false); });
  canvas.addEventListener('pointercancel', function (e) { pointerEnd(e, true); });

  document.addEventListener('keydown', function (e) {
    var k = e.key.toLowerCase();
    if (e.key === 'Escape' || k === 'p') {
      if (e.key === 'Escape' && fsElement()) return; /* Esc esce dal fullscreen, niente pausa */
      if (panelOpen && panelKind === 'pause') { hidePanel(); e.preventDefault(); return; }
      if (playing && !panelOpen) { pauseGame(); e.preventDefault(); }
      return;
    }
    if (k === 'm' && playing) { toggleSound(); return; }
    if (!playing || !G || panelOpen || paused) return;
    keys[e.key] = true;
    if (e.key === ' ') {
      e.preventDefault();
      if ((G.phase === 'roll' || G.phase === 'replay') && G.roll) G.roll.fast = true;
      else if (isMyTurn() && !e.repeat && !G.charging) { G.charging = true; G.power = 0; }
      return;
    }
    if (!isMyTurn()) return;
    var st = e.shiftKey ? 0.002 : 0.012;
    if (e.key === 'ArrowLeft') { G.aim -= st; e.preventDefault(); }
    if (e.key === 'ArrowRight') { G.aim += st; e.preventDefault(); }
    if (e.key === 'ArrowUp') { G.aim -= st * 0.2; e.preventDefault(); }
    if (e.key === 'ArrowDown') { G.aim += st * 0.2; e.preventDefault(); }
    if (G.inHand && 'wasd'.indexOf(k) >= 0) {
      var step = e.shiftKey ? 0.006 : 0.025, c = G.balls[0];
      var nx = c.x + (k === 'a' ? -step : k === 'd' ? step : 0);
      var ny = c.y + (k === 'w' ? -step : k === 's' ? step : 0);
      if (placementOk(G.balls, nx, ny, G.kitchen)) { c.x = nx; c.y = ny; resetAimKeepPlace(); }
      else say(G.kitchen && nx > 0.5 ? 'Behind the head string on the break'
        : 'The cue ball does not fit there', '#ffd9a0', 1.1);
    }
  });
  document.addEventListener('keyup', function (e) {
    keys[e.key] = false;
    if (e.key === ' ' && G && G.charging) {
      G.charging = false;
      if (isMyTurn()) {
        if (G.power > 0.03) shootIntent({ a: G.aim, p: G.power });
        else say('Hold Space longer to charge the shot', '#ffd9a0', 1.2);
      }
      G.power = 0;
    }
  });

  /* fullscreen: pulsante rosso dentro il gioco, anche in menu.
     Safari iPhone non ha il fullscreen degli elementi: nascosto.
     Se la richiesta viene rifiutata (iframe) si nasconde. */
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    var el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  btnFs.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    try {
      var pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        var el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(function () { btnFs.classList.add('hidden'); });
    } catch (err) { btnFs.classList.add('hidden'); }
  });
  function segGroup(selector, attr, current, apply) {
    document.querySelectorAll(selector).forEach(function (b) {
      var val = +b.dataset[attr];
      b.setAttribute('aria-pressed', String(val === current));
      b.classList.toggle('on', val === current);
      b.addEventListener('click', function () {
        apply(val); sClick();
        document.querySelectorAll(selector).forEach(function (x) {
          var xv = +x.dataset[attr];
          x.classList.toggle('on', xv === val);
          x.setAttribute('aria-pressed', String(xv === val));
        });
        b.blur();
      });
    });
  }
  segGroup('.seg-btn.lvl', 'level', level, function (v) { level = v; store('level', v); });
  document.getElementById('btn-cpu').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick(); startLocal(0);
  });
  document.getElementById('btn-duo').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick(); startLocal(2);
  });
  document.getElementById('btn-practice').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick(); startLocal(1);
  });
  continueBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    var s = store('save');
    if (s) startLocal(s.mode, s);
  });
  document.getElementById('btn-online').addEventListener('click', function (e) {
    e.currentTarget.blur(); sClick();
    if (!window.PewPlayLobby) return;
    window.PewPlayLobby.open({ game: GAME_ID, max: 2, title: 'Play online',
      gameTitle: 'Pool', onReady: startOnline, onCancel: openMenu });
  });
  document.getElementById('btn-pause').addEventListener('click', function (e) {
    e.currentTarget.blur(); pauseGame();
  });
  var soundBtn = document.getElementById('btn-sound');
  function syncSound() {
    soundBtn.setAttribute('aria-pressed', String(!muted));
    soundBtn.setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  }
  function toggleSound() {
    muted = !muted; store('muted', muted); syncSound();
    if (!muted) sClick();
  }
  soundBtn.addEventListener('click', function (e) {
    e.currentTarget.blur(); toggleSound();
  });
  syncSound(); updateRecord(); syncContinue();

  document.addEventListener('visibilitychange', function () {
    if (document.hidden) {
      hiddenSince = performance.now();
      if (playing && mode !== 3 && !panelOpen && !(G && G.over)) pauseGame();
    } else hiddenSince = 0;
  });
  window.addEventListener('pagehide', leaveOnline);

  /* ---------- update loop ---------- */
  function update(dt) {
    if (!G) return;
    G.msgT -= dt;
    fxParts = fxParts.filter(function (f) {
      f.t += dt; f.x += f.vx * dt; f.y += f.vy * dt; f.vy += 260 * dt;
      return f.t < f.life;
    });
    if (G.phase === 'roll' || G.phase === 'replay') { stepRoll(dt); return; }
    G.balls.forEach(function (b) { if (b.in) b.sink = Math.min(1, b.sink + dt * 4); });
    if (G.phase === 'over') {
      if (G.overT > 0) {
        G.overT -= dt;
        if (G.overT <= 0 && !panelOpen) gameOverPanel();
      }
      return;
    }
    if (G.phase !== 'aim') return;
    if (isCpuTurn()) {
      if (!G.cpuPlan) {
        var S = stateS();
        G.cpuPlan = cpuIntent(S, G.balls, level, Math.random);
        G.balls[0].x = G.cpuPlan.cx; G.balls[0].y = G.cpuPlan.cy;
        G.balls[0].in = false;
        if (G.msgT <= 0) say('CPU at the table', '#9fd3ff', 0.9);
      }
      G.cpuT -= dt;
      if (G.cpuT <= 0) {
        var plan = G.cpuPlan; G.cpuPlan = null;
        shootIntent({ a: plan.a, p: plan.p });
      }
      return;
    }
    if (isMyTurn() && G.charging) G.power = clamp(G.power + dt * 0.8, 0, 1);
  }
  var last = performance.now();
  function frame(now) {
    requestAnimationFrame(frame);
    var dt = Math.min(0.05, (now - last) / 1000); last = now;
    if (playing && (!paused || mode === 3) && (!panelOpen || mode === 3)) update(dt);
    if (mode === 3 && room && playing) {
      pingTimer -= dt;
      if (pingTimer <= 0) {
        pingTimer = 2;
        if (room.netStats) room.netStats().then(function (st) {
          pingRtt = st && st.rtt ? st.rtt : 0;
        }).catch(function () { pingRtt = 0; });
      }
      beatTimer -= dt;
      if (beatTimer <= 0) { beatTimer = 2; try { room.setMine({ t: Date.now() }); } catch (e) {} }
      var silent = (now - lastPeerSeen) / 1000;
      if (silent > 30 && G && !G.over) {
        leftAlone('Your rival lost the connection or closed the game.');
        lastPeerSeen = now;
      } else if (silent > 9 && !panelOpen && G && !G.over && !waitingShown) {
        waitingShown = true;
        showPanel('Online', 'Waiting…', 'Waiting for your rival…',
          'Keep waiting', hidePanel, 'Leave game', openMenu, 'waiting');
      }
      if (silent <= 9) waitingShown = false;
      if (hiddenSince && now - hiddenSince > 15000) openMenu();
    }
    draw(now / 1000);
  }

  /* Screenshot/test hook: arrange(n) puts a live scene on screen
     (0 vs Computer mid-rack, 1 duo stripes to shoot, 2 practice on the 8). */
  function arrange(n) {
    var keepSave = store('save');
    mode = n === 0 ? 0 : n === 1 ? 2 : 1;
    playing = true; paused = false;
    startEl.classList.add('hidden');
    hidePanel();
    newMatch(0, 20261215);
    var gone, pos;
    if (n === 0) {
      gone = [2, 5, 9, 12, 14, 3];
      pos = { 0: [0.62, 0.58], 1: [1.38, 0.36], 4: [1.74, 0.82], 6: [0.9, 0.2],
              7: [1.62, 0.55], 8: [1.25, 0.72], 10: [0.38, 0.3], 11: [1.86, 0.18],
              13: [0.55, 0.86], 15: [1.12, 0.48] };
      G.groups = ['solids', 'stripes']; G.shots = [9, 8];
    } else if (n === 1) {
      gone = [1, 4, 6, 10, 13];
      pos = { 0: [0.55, 0.42], 2: [1.7, 0.25], 3: [0.35, 0.8], 5: [1.15, 0.62],
              7: [1.85, 0.78], 8: [1.45, 0.45], 9: [1.3, 0.3], 11: [0.85, 0.72],
              12: [1.62, 0.66], 14: [0.7, 0.18], 15: [1.05, 0.5] };
      G.groups = ['solids', 'stripes']; G.cur = 1; G.shots = [7, 7];
    } else {
      gone = [1, 2, 3, 4, 5, 6, 7, 9, 11, 12, 14, 15];
      pos = { 0: [1.05, 0.6], 8: [1.68, 0.32], 10: [0.55, 0.3], 13: [0.8, 0.82] };
      G.shots = [17, 0];
    }
    G.balls.forEach(function (b) {
      if (gone.indexOf(b.n) >= 0) { b.in = true; b.sink = 1; }
      if (pos[b.n]) { b.x = pos[b.n][0]; b.y = pos[b.n][1]; }
    });
    G.breakShot = false; G.inHand = false; G.kitchen = false; G.phase = 'aim';
    if (n === 2) {
      var e = ballN(G.balls, 8);
      G.aim = Math.atan2(e.y - G.balls[0].y, e.x - G.balls[0].x) - 0.03;
      say('Last balls — clear the table!', '#ffd23f', 99);
    } else {
      var t = n === 0 ? ballN(G.balls, 1) : ballN(G.balls, 9);
      var pk = POCKETS[2];
      var d = Math.hypot(pk[0] - t.x, pk[1] - t.y);
      var gx = t.x - (pk[0] - t.x) / d * 2 * R, gy = t.y - (pk[1] - t.y) / d * 2 * R;
      G.aim = Math.atan2(gy - G.balls[0].y, gx - G.balls[0].x);
      G.msgT = 0;
    }
    G.power = 0.55;
    if (keepSave) store('save', keepSave); else store('save', null);
    syncContinue();
    draw(performance.now() / 1000);
  }
  window.__pool = {
    arrange: arrange,
    state: function () {
      return G ? {
        mode: mode, phase: G.phase, cur: G.cur, groups: G.groups.slice(),
        over: G.over, winner: G.winner, inHand: G.inHand, kitchen: G.kitchen,
        breakShot: G.breakShot, shots: G.shots.slice(), extra: G.extra,
        aim: G.aim, power: G.power, panel: panelKind, mySlot: mySlot, msg: G.msg,
        balls: G.balls.map(function (b) {
          return { n: b.n, x: b.x, y: b.y, in: b.in };
        })
      } : null;
    },
    shoot: function (a, p) {
      if (!G || G.phase !== 'aim') return false;
      shootIntent({ a: a, p: p });
      return true;
    },
    cpuNow: function () {
      if (!isCpuTurn()) return false;
      G.cpuT = 0; update(0.01);
      if (G.cpuPlan) { var plan = G.cpuPlan; G.cpuPlan = null; shootIntent({ a: plan.a, p: plan.p }); }
      return true;
    },
    fastForward: function () {
      var guard = 0;
      while (G && (G.phase === 'roll' || G.phase === 'replay') && guard++ < 4000) stepRoll(0.25);
      if (G && G.phase === 'over' && G.overT > 0) { G.overT = 0.001; update(0.01); }
      return guard;
    },
    simulateShot: simulateShot,
    cpuMatch: cpuMatch,
    setLevel: function (v) { level = v; },
    debugSet: function (o) {
      if (!G) return;
      if (o.pos) Object.keys(o.pos).forEach(function (n) {
        var b = ballN(G.balls, +n);
        b.x = o.pos[n][0]; b.y = o.pos[n][1]; b.in = false; b.sink = 0;
      });
      if (o.gone) o.gone.forEach(function (n) {
        var b = ballN(G.balls, n); b.in = true; b.sink = 1;
      });
      if (o.groups) G.groups = o.groups;
      if (o.cur !== undefined) G.cur = o.cur;
      if (o.inHand !== undefined) G.inHand = o.inHand;
      if (o.kitchen !== undefined) G.kitchen = o.kitchen;
      if (o.breakShot !== undefined) G.breakShot = o.breakShot;
      if (o.aim !== undefined) G.aim = o.aim;
      G.over = false; G.phase = (mode === 3 && G.cur !== mySlot) ? 'waitpeer' : 'aim';
      G.cpuPlan = null; G.cpuT = 1.05;
      resetAim();
      if (o.aim !== undefined) G.aim = o.aim;
    }
  };

  resize();
  mode = clamp(store('mode') === null ? 0 : store('mode'), 0, 2);
  newMatch(0, 20261215);
  G.msgT = 0;
  playing = false;
  requestAnimationFrame(frame);
})();
