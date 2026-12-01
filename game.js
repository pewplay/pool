// ================================================================
//  POOL — PewPlay
//  @bg #10161a
//  @accent #2fbf71
//  @files art.js
//  Biliardo americano a 8 palle contro la CPU (o pratica in solitario)
//  visto dall'alto: panno, sponde in legno, palle lucide che rotolano
//  davvero (il numero gira con la palla). Mira toccando il tavolo,
//  forza con la barra laterale.
// ================================================================
(function () {
  'use strict';
  const { clamp, sfx, store, lerp, rand } = PP;
  const A = PP.art;
  const GAME_ID = 'pool';

  const TW = 2, TH = 1, R = 0.028, MU = 0.75, MAXV = 5.2;
  const POCKETS = [[-0.012, -0.012, 0.058], [1, -0.032, 0.05], [2.012, -0.012, 0.058], [-0.012, 1.012, 0.058], [1, 1.032, 0.05], [2.012, 1.012, 0.058]];
  const COLORS = ['#f4f1e8', '#f2c12e', '#1f4fb5', '#d0302a', '#5b2a86', '#f07a1a', '#1d7a3e', '#7a1e1e', '#141414', '#f2c12e', '#1f4fb5', '#d0302a', '#5b2a86', '#f07a1a', '#1d7a3e', '#7a1e1e'];
  const LEVELS = [{ label: 'Casual', s: 0.03 }, { label: 'Regular', s: 0.014 }, { label: 'Shark', s: 0.005 }];

  let mode = 0, level = 1, auto = false, frozen = false;
  let balls, G, geo = {};

  // ── PALLE ───────────────────────────────────────
  function mkBall(n, x, y) {
    const a = rand(0, 7), b = rand(-1, 1);
    const spot = [Math.cos(a) * Math.sqrt(1 - b * b), Math.sin(a) * Math.sqrt(1 - b * b), b];
    let ax = [-spot[1], spot[0], 0]; const l = Math.hypot(...ax) || 1; ax = ax.map(v => v / l);
    return { n, x, y, vx: 0, vy: 0, in: false, sink: 0, px: 0, py: 0, spot, axis: ax };
  }
  function rack() {
    balls = [mkBall(0, 0.5, 0.5)];
    const order = PP.shuffle([1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13, 14, 15].filter(n => n !== 1));
    // vertice: 1; centro della terza fila: 8; angoli dell'ultima: una piena e una rigata
    const solids = order.filter(n => n < 8), stripes = order.filter(n => n > 8);
    const cA = solids.pop(), cB = stripes.pop(), rest = PP.shuffle(solids.concat(stripes));
    const d = R * 2.005;
    for (let r = 0; r < 5; r++) for (let i = 0; i <= r; i++) {
      let n;
      if (r === 0) n = 1; else if (r === 2 && i === 1) n = 8; else if (r === 4 && i === 0) n = cA; else if (r === 4 && i === 4) n = cB; else n = rest.pop();
      balls.push(mkBall(n, 1.5 + r * d * 0.866, 0.5 + (i - r / 2) * d + rand(-0.0004, 0.0004)));
    }
  }
  const cue = () => balls[0];
  const ballN = n => balls.find(b => b.n === n);

  function newGame() {
    rack();
    G = {
      players: mode === 0 ? [{ name: 'You', group: null }, { name: 'CPU', group: null, cpu: true }] : [{ name: 'You', group: null }],
      cur: 0, phase: 'aim', aim: 0, power: 0, charging: false, inHand: true, kitchen: true, shot: null,
      shots: 0, msg: '', msgT: 0, msgCol: '#fff', cpuT: 0, over: false, breakShot: true,
    };
  }
  function prep() { newGame(); }
  function start() { prep(); store.set('played', store.get('played', 0) + 1); }
  const P = () => G.players[G.cur];
  const opp = () => G.players[1 - G.cur];
  function say(t, c = '#fff', d = 1.6) { G.msg = t; G.msgT = d; G.msgCol = c; }

  const isSolid = n => n >= 1 && n <= 7, isStripe = n => n >= 9;
  function remaining(group) { return balls.filter(b => !b.in && (group === 'solids' ? isSolid(b.n) : isStripe(b.n))).length; }
  function legalTargets(pl) {
    if (mode === 1) return balls.filter(b => !b.in && b.n && (b.n !== 8 || balls.filter(x => !x.in && x.n && x.n !== 8).length === 0));
    if (!pl.group) return balls.filter(b => !b.in && b.n && b.n !== 8);
    if (remaining(pl.group) === 0) return [ballN(8)];
    return balls.filter(b => !b.in && (pl.group === 'solids' ? isSolid(b.n) : isStripe(b.n)));
  }

  // ── FISICA ──────────────────────────────────────
  function shoot(angle, power) {
    const c = cue(), v = power * MAXV;
    c.vx = Math.cos(angle) * v; c.vy = Math.sin(angle) * v;
    G.phase = 'roll'; G.inHand = false; G.shots += G.cur === 0 ? 1 : 0;
    G.shot = { first: null, potted: [], scratch: false, rails: 0 };
    sfx.noise(0.05 + power * 0.1, 0.03 + power * 0.04, 1600);
  }
  function rotSpot(b, dx, dy) {
    const d = Math.hypot(dx, dy); if (d < 1e-7) return;
    const ang = d / R, ax = -dy / d, ay = dx / d, c = Math.cos(ang), s = Math.sin(ang);
    // rotazione di Rodrigues attorno all'asse (ax, ay, 0)
    const rot = ([x, y, z]) => { const dot = ax * x + ay * y, cx = ay * z, cy = -ax * z, cz = ax * y - ay * x; return [x * c + cx * s + ax * dot * (1 - c), y * c + cy * s + ay * dot * (1 - c), z * c + cz * s]; };
    b.spot = rot(b.spot); b.axis = rot(b.axis);
  }
  function step(h) {
    for (const b of balls) {
      if (b.in) { b.sink = Math.min(1, b.sink + h * 5); continue; }
      const sp = Math.hypot(b.vx, b.vy);
      if (sp > 0) { const ns = Math.max(0, sp - MU * h); b.vx *= ns / sp; b.vy *= ns / sp; if (ns < 0.01) b.vx = b.vy = 0; }
      const dx = b.vx * h, dy = b.vy * h; b.x += dx; b.y += dy; rotSpot(b, dx, dy);
      // buche
      for (const [px, py, pr] of POCKETS) if (Math.hypot(b.x - px, b.y - py) < pr) { pot(b, px, py); break; }
      if (b.in) continue;
      cushions(b);
    }
    for (let i = 0; i < balls.length; i++) for (let j = i + 1; j < balls.length; j++) {
      const a = balls[i], b = balls[j]; if (a.in || b.in) continue;
      const dx = b.x - a.x, dy = b.y - a.y, d2 = dx * dx + dy * dy;
      if (d2 >= 4 * R * R || d2 === 0) continue;
      const d = Math.sqrt(d2), nx = dx / d, ny = dy / d, ov = 2 * R - d;
      a.x -= nx * ov / 2; a.y -= ny * ov / 2; b.x += nx * ov / 2; b.y += ny * ov / 2;
      const rv = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
      if (rv <= 0) continue;
      const j2 = rv * 0.965;
      a.vx -= j2 * nx; a.vy -= j2 * ny; b.vx += j2 * nx; b.vy += j2 * ny;
      if (G.shot && G.shot.first === null && (a.n === 0 || b.n === 0)) G.shot.first = a.n === 0 ? b.n : a.n;
      if (rv > 0.05) sfx.tone(1800 + rand(-200, 200), 0.025, 'sine', clamp(rv * 0.06, 0.01, 0.15));
    }
  }
  function cushions(b) {
    const gapC = 0.07, gapS = 0.055;
    const nearCornerX = b.x < gapC || b.x > TW - gapC, nearCornerY = b.y < gapC || b.y > TH - gapC, nearSide = Math.abs(b.x - 1) < gapS;
    const e = 0.78;
    if (b.y < R && !nearCornerX && !nearSide) { b.y = R; if (b.vy < 0) { b.vy = -b.vy * e; b.vx *= 0.96; rail(b); } }
    if (b.y > TH - R && !nearCornerX && !nearSide) { b.y = TH - R; if (b.vy > 0) { b.vy = -b.vy * e; b.vx *= 0.96; rail(b); } }
    if (b.x < R && !nearCornerY) { b.x = R; if (b.vx < 0) { b.vx = -b.vx * e; b.vy *= 0.96; rail(b); } }
    if (b.x > TW - R && !nearCornerY) { b.x = TW - R; if (b.vx > 0) { b.vx = -b.vx * e; b.vy *= 0.96; rail(b); } }
    // punte delle buche (le "ganasce")
    for (const [jx, jy] of [[gapC, 0], [0, gapC], [TW - gapC, 0], [TW, gapC], [gapC, TH], [0, TH - gapC], [TW - gapC, TH], [TW, TH - gapC], [1 - gapS, 0], [1 + gapS, 0], [1 - gapS, TH], [1 + gapS, TH]]) {
      const dx = b.x - jx, dy = b.y - jy, d = Math.hypot(dx, dy);
      if (d < R && d > 0) { const nx = dx / d, ny = dy / d, vn = b.vx * nx + b.vy * ny; b.x = jx + nx * R; b.y = jy + ny * R; if (vn < 0) { b.vx -= 1.7 * vn * nx; b.vy -= 1.7 * vn * ny; rail(b); } }
    }
    // rete di sicurezza: nessuna palla esce dal tavolo
    b.x = clamp(b.x, -0.05, TW + 0.05); b.y = clamp(b.y, -0.05, TH + 0.05);
  }
  function rail(b) { const s = Math.hypot(b.vx, b.vy); if (s > 0.1) sfx.tone(140, 0.04, 'sine', clamp(s * 0.04, 0.01, 0.12)); if (G.shot) G.shot.rails++; }
  function pot(b, px, py) {
    b.in = true; b.px = px; b.py = py; b.vx = b.vy = 0; b.sink = 0;
    sfx.tone(110, 0.12, 'sine', 0.2); sfx.noise(0.08, 0.05, 400);
    if (G.shot) { if (b.n === 0) G.shot.scratch = true; else G.shot.potted.push(b.n); }
    if (b.n && geo.k) { const s = w2s(px, py); PP.burst(s.x, s.y, COLORS[b.n], 8, 90, 3, 0.4, 0); }
  }

  function update(dt) {
    if (!G) return;
    G.msgT -= dt;
    if (frozen) return;
    dt = Math.min(dt, 1 / 30);
    if (G.phase === 'roll') {
      const n = 8; for (let i = 0; i < n; i++) step(dt / n);
      for (const b of balls) if (b.in) b.sink = Math.min(1, b.sink + dt * 4);
      if (balls.every(b => b.in || (b.vx === 0 && b.vy === 0))) resolve();
      return;
    }
    if (G.over) return;
    if (G.phase === 'aim' && (P().cpu || auto)) { G.cpuT -= dt; if (G.cpuT <= 0) cpuShot(); }
    if (G.charging) G.power = clamp(G.power + dt * 0.8, 0, 1);
  }

  // ── REGOLE ──────────────────────────────────────
  function resolve() {
    const s = G.shot, pl = P(); G.phase = 'aim'; G.shot = null;
    const potted = s.potted, eight = potted.includes(8);
    const wasCleared = pl.group && remaining(pl.group) === 0 && !potted.some(n => n !== 8 && (pl.group === 'solids' ? isSolid(n) : isStripe(n)));
    const legal = s.first !== null && legalTargets(pl).some(b => b.n === s.first) || (s.first !== null && potted.includes(s.first) && (wasCleared ? s.first === 8 : s.first !== 8 && (!pl.group || (pl.group === 'solids' ? isSolid(s.first) : isStripe(s.first)))));
    let foul = s.scratch || s.first === null || !legal;
    if (mode === 1) {
      if (s.scratch) { say('Scratch: +1 shot', '#ff8a7a'); G.shots++; respot(); }
      if (eight && balls.some(b => b.n && b.n !== 8 && !b.in)) { const e = ballN(8); e.in = false; e.x = 1.5; e.y = 0.5; e.sink = 0; clearSpot(e); say('8 back on the spot', '#ffd23f'); }
      if (balls.every(b => !b.n || b.in)) return finish(true);
      G.breakShot = false; G.cpuT = 1; return;
    }
    if (eight) {
      if (G.breakShot) { const e = ballN(8); e.in = false; e.x = 1.5; e.y = 0.5; e.sink = 0; clearSpot(e); say('8 on the break: re-spotted', '#ffd23f'); }
      else { const sw = wasCleared && !foul; return finish(pl.cpu ? !sw : sw); }
    }
    // assegnazione dei gruppi a tavolo aperto
    if (!pl.group && !foul && !G.breakShot) {
      const f = potted.find(n => n !== 8);
      if (f) { pl.group = isSolid(f) ? 'solids' : 'stripes'; if (G.players[1 - G.cur]) opp().group = pl.group === 'solids' ? 'stripes' : 'solids'; say(`${pl.name === 'You' ? 'You are' : 'CPU is'} ${pl.group}`, '#9fe8ff'); }
    }
    const own = potted.some(n => n !== 8 && (!pl.group || (pl.group === 'solids' ? isSolid(n) : isStripe(n))));
    G.breakShot = false;
    if (foul) {
      say(s.scratch ? 'Scratch! Ball in hand' : s.first === null ? 'Foul: no ball hit' : 'Foul: wrong ball first', '#ff8a7a');
      if (s.scratch) respot();
      G.cur = 1 - G.cur; G.inHand = true; G.kitchen = false;
    } else if (!own) { G.cur = 1 - G.cur; }
    G.cpuT = 1.1; G.aim = Math.atan2(0.5 - cue().y, 1.5 - cue().x);
    if (P().cpu && G.msgT <= 0) say('CPU at the table', '#9fd3ff', 0.9);
  }
  function respot() { const c = cue(); c.in = false; c.sink = 0; c.vx = c.vy = 0; c.x = 0.5; c.y = 0.5; clearSpot(c); }
  function clearSpot(b) {
    for (let k = 0; k < 60 && balls.some(o => o !== b && !o.in && Math.hypot(o.x - b.x, o.y - b.y) < 2 * R + 0.002); k++) b.x += (b.n === 0 ? -1 : 1) * 0.012;
  }
  function finish(won) {
    G.over = true; G.phase = 'done';
    let rec = false;
    if (mode === 0) { if (won) store.set('wins', store.get('wins', 0) + 1); }
    else { const b = store.get('bestShots', 0); if (!b || G.shots < b) { store.set('bestShots', G.shots); rec = b > 0; } }
    won ? sfx.win() : sfx.lose();
    PP.game.overDelay = 1100;
    const left = mode === 0 ? (G.players[0].group ? remaining(G.players[0].group) : 7) : 0;
    PP.result({
      title: mode === 1 ? 'Table cleared!' : won ? 'You sank the 8!' : 'The CPU wins this rack',
      score: G.shots, label: 'shots', record: rec,
      stats: mode === 0 ? [{ label: 'Your group', value: G.players[0].group || 'open' }, { label: 'Balls left', value: left }] : [],
    });
  }

  // ── CPU ─────────────────────────────────────────
  function pathClear(x0, y0, x1, y1, skip) {
    const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy;
    for (const b of balls) {
      if (b.in || skip.includes(b)) continue;
      const t = clamp(((b.x - x0) * dx + (b.y - y0) * dy) / L2, 0, 1), px = x0 + dx * t, py = y0 + dy * t;
      if (Math.hypot(b.x - px, b.y - py) < 2 * R * 0.98) return false;
    }
    return true;
  }
  function cpuShot() {
    const pl = P(), c = cue(), targets = legalTargets(pl);
    if (G.inHand) {
      // con la palla in mano la CPU si mette in posizione per il tiro più facile
      let bestPos = null, bestS = -1e9;
      for (let k = 0; k < 60; k++) {
        const x = rand(0.1, 1.9), y = rand(0.1, 0.9);
        if (balls.some(b => b !== c && !b.in && Math.hypot(b.x - x, b.y - y) < 3 * R)) continue;
        c.x = x; c.y = y; const p = planShot(targets); if (p && p.score > bestS) { bestS = p.score; bestPos = [x, y]; }
      }
      if (bestPos) [c.x, c.y] = bestPos; else { c.x = 0.5; c.y = 0.5; clearSpot(c); }
      G.inHand = false;
    }
    let plan = planShot(targets);
    if (G.breakShot) plan = { ang: Math.atan2(0.5 - c.y, 1.5 - c.x) + rand(-0.01, 0.01), pow: 1 };
    if (!plan) { const t = targets.sort((a, b) => Math.hypot(a.x - c.x, a.y - c.y) - Math.hypot(b.x - c.x, b.y - c.y))[0]; plan = { ang: Math.atan2(t.y - c.y, t.x - c.x), pow: 0.45 }; }
    const s = auto ? 0.004 : LEVELS[level].s;
    G.aim = plan.ang;
    shoot(plan.ang + (Math.random() + Math.random() - 1) * s, plan.pow);
  }
  function planShot(targets) {
    const c = cue(); let best = null;
    for (const b of targets) for (const [px, py] of POCKETS) {
      const tx = px - b.x, ty = py - b.y, td = Math.hypot(tx, ty), nx = tx / td, ny = ty / td;
      const gx = b.x - nx * 2 * R, gy = b.y - ny * 2 * R;
      const ax = gx - c.x, ay = gy - c.y, ad = Math.hypot(ax, ay), cos = (ax * nx + ay * ny) / ad;
      if (cos < 0.3 || gx < R || gx > TW - R || gy < R || gy > TH - R) continue;
      if (!pathClear(c.x, c.y, gx, gy, [c, b]) || !pathClear(b.x, b.y, px, py, [b])) continue;
      const score = cos * 2 - ad * 0.5 - td * 0.7;
      if (!best || score > best.score) best = { score, ang: Math.atan2(ay, ax), pow: clamp(Math.sqrt(2 * MU * (ad + td / (cos * cos) + 0.2)) / MAXV * 1.15, 0.22, 0.95) };
    }
    return best;
  }

  // ── TRASFORMAZIONI ──────────────────────────────
  function layout() {
    const W = PP.W, H = PP.H, rot = H > W * 1.05, hud = 56, bar = 64;
    const availW = rot ? W - 24 : W - bar - 24, availH = rot ? H - hud - bar - 20 : H - hud - 16;
    const tw = TW + 0.24, th = TH + 0.24; // con le sponde
    const k = rot ? Math.min(availW / th, availH / tw) : Math.min(availW / tw, availH / th);
    const cx = rot ? W / 2 : 12 + availW / 2, cy = hud + 4 + availH / 2;
    geo = { W, H, rot, k, cx, cy, hud, bar };
    geo.barRect = rot ? { x: 30, y: H - bar + 10, w: W - 60, h: 40 } : { x: W - bar + 4, y: hud + 20, w: 40, h: H - hud - 40 };
  }
  function w2s(x, y) { const dx = (x - 1) * geo.k, dy = (y - 0.5) * geo.k; return geo.rot ? { x: geo.cx - dy, y: geo.cy + dx } : { x: geo.cx + dx, y: geo.cy + dy }; }
  function s2w(sx, sy) { const dx = sx - geo.cx, dy = sy - geo.cy; return geo.rot ? { x: 1 + dy / geo.k, y: 0.5 - dx / geo.k } : { x: 1 + dx / geo.k, y: 0.5 + dy / geo.k }; }
  function worldT(ctx) { ctx.translate(geo.cx, geo.cy); if (geo.rot) ctx.rotate(Math.PI / 2); ctx.scale(geo.k, geo.k); ctx.translate(-1, -0.5); }

  // ── DISEGNO ─────────────────────────────────────
  function tableSprite(c, w, h) {
    // disegnato orizzontale in un canvas: legno, sponde, panno, buche, diamanti
    const k = w / (TW + 0.24), o = 0.12 * k;
    const X = x => o + x * k, Y = y => o + y * k;
    c.fillStyle = '#4a2410'; c.beginPath(); c.roundRect(0, 0, w, h, 0.05 * k); c.fill();
    c.fillStyle = A.pat(c, 'wood', { color: '#6b3418', scale: 0.6, rings: 0.4, warp: 0.4, contrast: 0.7 }); c.beginPath(); c.roundRect(0, 0, w, h, 0.05 * k); c.fill();
    const lg = c.createLinearGradient(0, 0, 0, h); lg.addColorStop(0, 'rgba(255,220,180,.18)'); lg.addColorStop(0.08, 'rgba(255,220,180,0)'); lg.addColorStop(0.92, 'rgba(0,0,0,0)'); lg.addColorStop(1, 'rgba(0,0,0,.35)');
    c.fillStyle = lg; c.beginPath(); c.roundRect(0, 0, w, h, 0.05 * k); c.fill();
    // panno
    const felt = '#1f7a5a';
    c.fillStyle = felt; c.fillRect(X(-0.035), Y(-0.035), (TW + 0.07) * k, (TH + 0.07) * k);
    c.fillStyle = A.pat(c, 'felt', { color: felt, scale: 0.5 }); c.fillRect(X(-0.035), Y(-0.035), (TW + 0.07) * k, (TH + 0.07) * k);
    // sponde in gomma (più scure, con smusso)
    c.fillStyle = A.shade(felt, -0.22);
    const cs = 0.035;
    for (const [x0, y0, x1, y1] of [[0.07, -cs, 1 - 0.055, 0], [1 + 0.055, -cs, TW - 0.07, 0], [0.07, TH, 1 - 0.055, TH + cs], [1 + 0.055, TH, TW - 0.07, TH + cs], [-cs, 0.07, 0, TH - 0.07], [TW, 0.07, TW + cs, TH - 0.07]]) c.fillRect(X(x0), Y(y0), (x1 - x0) * k, (y1 - y0) * k);
    c.fillStyle = 'rgba(255,255,255,.06)'; c.fillRect(X(0.07), Y(-0.004), (1 - 0.125) * k, 0.004 * k);
    // luce sopra il tavolo
    const g = c.createRadialGradient(X(1), Y(0.5), 0, X(1), Y(0.5), k * 1.2); g.addColorStop(0, 'rgba(255,255,220,.16)'); g.addColorStop(1, 'rgba(0,0,0,.25)');
    c.fillStyle = g; c.fillRect(X(-0.035), Y(-0.035), (TW + 0.07) * k, (TH + 0.07) * k);
    // linea di testa e acchito
    c.strokeStyle = 'rgba(255,255,255,.18)'; c.lineWidth = 1; c.beginPath(); c.moveTo(X(0.5), Y(0)); c.lineTo(X(0.5), Y(TH)); c.stroke();
    c.fillStyle = 'rgba(255,255,255,.35)'; c.beginPath(); c.arc(X(1.5), Y(0.5), 0.006 * k, 0, 7); c.fill();
    // buche
    for (const [px, py, pr] of POCKETS) {
      c.fillStyle = '#2a1a0c'; c.beginPath(); c.arc(X(px), Y(py), (pr + 0.014) * k, 0, 7); c.fill();
      const pg = c.createRadialGradient(X(px), Y(py), 0, X(px), Y(py), pr * k); pg.addColorStop(0, '#000'); pg.addColorStop(0.8, '#0a0a0a'); pg.addColorStop(1, '#262626');
      c.fillStyle = pg; c.beginPath(); c.arc(X(px), Y(py), pr * k, 0, 7); c.fill();
    }
    // diamanti in madreperla
    for (let i = 1; i < 8; i++) if (i !== 4) for (const y of [-0.08, TH + 0.08]) diamond(c, X(i * 0.25), Y(y), 0.012 * k);
    for (let i = 1; i < 4; i++) for (const x of [-0.08, TW + 0.08]) diamond(c, X(x), Y(i * 0.25), 0.012 * k);
  }
  function diamond(c, x, y, s) { const g = c.createLinearGradient(x - s, y - s, x + s, y + s); g.addColorStop(0, '#fffef6'); g.addColorStop(1, '#b8c4c8'); c.fillStyle = g; c.beginPath(); c.moveTo(x, y - s); c.lineTo(x + s * 0.7, y); c.lineTo(x, y + s); c.lineTo(x - s * 0.7, y); c.closePath(); c.fill(); }

  function drawBallW(ctx, b, x, y, r) {
    const col = COLORS[b.n];
    A.ball(ctx, x, y, r, col, { light: 0.55, spec: false });
    const [sx, sy, sz] = b.spot;
    ctx.save(); ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.clip();
    if (b.n >= 9 && b.axis) {
      // calotte bianche delle rigate, proiettate correttamente sulla sfera
      const wg = ctx.createRadialGradient(x - r * 0.35, y - r * 0.4, r * 0.05, x, y, r);
      wg.addColorStop(0, '#ffffff'); wg.addColorStop(0.45, '#efeadc'); wg.addColorStop(1, '#8c887c');
      ctx.fillStyle = wg;
      for (const sg of [1, -1]) cap(ctx, x, y, r, b.axis[0] * sg, b.axis[1] * sg, b.axis[2] * sg);
    }
    if (b.n > 0 && sz > -0.15) {
      const qx = x + sx * r * 0.82, qy = y + sy * r * 0.82, f = Math.max(0.15, sz);
      ctx.save(); ctx.translate(qx, qy); ctx.rotate(Math.atan2(sy, sx)); ctx.scale(0.35 + 0.65 * f, 1);
      ctx.fillStyle = '#f7f4ea'; ctx.beginPath(); ctx.arc(0, 0, r * 0.44, 0, 7); ctx.fill();
      ctx.restore();
      if (sz > 0.35) { ctx.fillStyle = '#111'; ctx.font = `800 ${r * 0.56}px ${PP.FONT}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.save(); ctx.translate(qx, qy); if (geo.rot) ctx.rotate(-Math.PI / 2); ctx.fillText(b.n, 0, r * 0.03); ctx.restore(); }
    } else if (b.n === 0 && sz > 0) { ctx.fillStyle = 'rgba(200,40,40,.55)'; ctx.beginPath(); ctx.arc(x + sx * r * 0.8, y + sy * r * 0.8, r * 0.1 * (0.4 + sz), 0, 7); ctx.fill(); }
    ctx.restore();
    // riflesso fisso della lampada
    ctx.save(); ctx.translate(x - r * 0.35, y - r * 0.4); ctx.scale(1, 0.7);
    const s = ctx.createRadialGradient(0, 0, 0, 0, 0, r * 0.4); s.addColorStop(0, 'rgba(255,255,255,.85)'); s.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = s; ctx.beginPath(); ctx.arc(0, 0, r * 0.4, 0, 7); ctx.fill(); ctx.restore();
  }
  const CAP = 0.5, CAPR = Math.sqrt(1 - CAP * CAP);
  function cap(ctx, x, y, r, ax, ay, az) {
    const L = Math.hypot(ax, ay);
    const ell = () => { if (L < 1e-4) { ctx.arc(x, y, CAPR * r, 0, 7); return; } const ang = Math.atan2(ay, ax); ctx.ellipse(x + ax * CAP * r, y + ay * CAP * r, CAPR * r * Math.abs(az) + 0.01, CAPR * r, ang, 0, 7); };
    if (L <= CAP) { if (az > 0) { ctx.beginPath(); ell(); ctx.fill(); } return; }
    const ux = ax / L, uy = ay / L, d = CAP / L * r, px = -uy, py = ux;
    const half = () => { ctx.moveTo(x + ux * d + px * 2 * r, y + uy * d + py * 2 * r); ctx.lineTo(x + ux * 2 * r + px * 2 * r, y + uy * 2 * r + py * 2 * r); ctx.lineTo(x + ux * 2 * r - px * 2 * r, y + uy * 2 * r - py * 2 * r); ctx.lineTo(x + ux * d - px * 2 * r, y + uy * d - py * 2 * r); ctx.closePath(); };
    if (az >= 0) { ctx.beginPath(); ell(); ctx.fill(); ctx.beginPath(); half(); ctx.fill(); }
    else { ctx.save(); ctx.beginPath(); half(); ctx.clip(); ctx.beginPath(); half(); ell(); ctx.fill('evenodd'); ctx.restore(); }
  }
  function rayCast() {
    // traiettoria di mira: prima palla colpita o sponda
    const c = cue(), dx = Math.cos(G.aim), dy = Math.sin(G.aim);
    let tBest = 9, hit = null;
    for (const b of balls) {
      if (b.in || b === c) continue;
      const fx = c.x - b.x, fy = c.y - b.y, bq = fx * dx + fy * dy, cq = fx * fx + fy * fy - 4 * R * R, disc = bq * bq - cq;
      if (disc < 0) continue; const t = -bq - Math.sqrt(disc); if (t > 0 && t < tBest) { tBest = t; hit = b; }
    }
    const walls = [dx > 0 ? (TW - R - c.x) / dx : dx < 0 ? (R - c.x) / dx : 9, dy > 0 ? (TH - R - c.y) / dy : dy < 0 ? (R - c.y) / dy : 9];
    const tw = Math.min(...walls);
    if (tw < tBest) { tBest = tw; hit = null; }
    return { t: tBest, hit, gx: c.x + dx * tBest, gy: c.y + dy * tBest };
  }
  function draw(ctx, W, H) {
    if (!G) prep();
    layout();
    // pavimento della sala
    const bg = ctx.createRadialGradient(W / 2, H / 2, 0, W / 2, H / 2, Math.max(W, H) * 0.7); bg.addColorStop(0, '#2a2d33'); bg.addColorStop(1, '#0b0c0f');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, H);
    const tw = (TW + 0.24) * geo.k, th = (TH + 0.24) * geo.k;
    ctx.save(); ctx.translate(geo.cx, geo.cy); if (geo.rot) ctx.rotate(Math.PI / 2);
    ctx.shadowColor = 'rgba(0,0,0,.6)'; ctx.shadowBlur = 30; ctx.shadowOffsetY = 12;
    ctx.drawImage(A.sprite('table', Math.round(tw), Math.round(th), tableSprite), -tw / 2, -th / 2, tw, th);
    ctx.restore();
    ctx.save(); worldT(ctx);
    // ombre
    for (const b of balls) if (!b.in) A.shadow(ctx, b.x + R * 0.25 * (geo.rot ? -1 : 1), b.y + R * 0.3, R * 1.05, R * 0.75, 0.4);
    const aiming = G.phase === 'aim' && !G.over && PP.state === 'playing' && !frozen && (!P().cpu && !auto || frozen);
    if ((aiming || (frozen && G.phase === 'aim')) && !cue().in) {
      const c = cue(), rc = rayCast();
      ctx.strokeStyle = 'rgba(255,255,255,.65)'; ctx.lineWidth = 0.004; ctx.setLineDash([0.015, 0.012]);
      ctx.beginPath(); ctx.moveTo(c.x, c.y); ctx.lineTo(rc.gx, rc.gy); ctx.stroke(); ctx.setLineDash([]);
      ctx.strokeStyle = 'rgba(255,255,255,.7)'; ctx.lineWidth = 0.003; ctx.beginPath(); ctx.arc(rc.gx, rc.gy, R, 0, 7); ctx.stroke();
      if (rc.hit) {
        const nx = rc.hit.x - rc.gx, ny = rc.hit.y - rc.gy, nd = Math.hypot(nx, ny), ok = legalTargets(P()).includes(rc.hit);
        ctx.strokeStyle = ok ? 'rgba(255,255,255,.55)' : 'rgba(255,90,80,.8)'; ctx.lineWidth = 0.004;
        ctx.beginPath(); ctx.moveTo(rc.hit.x, rc.hit.y); ctx.lineTo(rc.hit.x + nx / nd * 0.16, rc.hit.y + ny / nd * 0.16); ctx.stroke();
        if (!ok) { ctx.beginPath(); ctx.moveTo(rc.gx - R * 0.6, rc.gy - R * 0.6); ctx.lineTo(rc.gx + R * 0.6, rc.gy + R * 0.6); ctx.moveTo(rc.gx + R * 0.6, rc.gy - R * 0.6); ctx.lineTo(rc.gx - R * 0.6, rc.gy + R * 0.6); ctx.stroke(); }
      }
    }
    for (const b of balls) {
      if (b.in) { if (b.sink < 1) { const r = R * (1 - b.sink * 0.5); ctx.globalAlpha = 1 - b.sink; drawBallW(ctx, b, lerp(b.x, b.px, b.sink), lerp(b.y, b.py, b.sink), r); ctx.globalAlpha = 1; } continue; }
      drawBallW(ctx, b, b.x, b.y, R);
    }
    // stecca
    if ((aiming || (frozen && G.phase === 'aim')) && !cue().in && !G.inHandDrag) drawCue(ctx, cue(), G.aim, G.power);
    if (G.inHand && aiming) { ctx.strokeStyle = 'rgba(255,255,255,.8)'; ctx.lineWidth = 0.004; ctx.setLineDash([0.01, 0.008]); ctx.beginPath(); ctx.arc(cue().x, cue().y, R * 1.6, 0, 7); ctx.stroke(); ctx.setLineDash([]); }
    ctx.restore();
    drawHud(ctx);
    if (aiming || frozen) drawBar(ctx);
    PP.drawFx();
    if (G.msgT > 0) { ctx.globalAlpha = clamp(G.msgT * 2, 0, 1); A.panel(ctx, W / 2 - 160, geo.cy - 26, 320, 52, 14, '#14181e', { depth: 3 }); PP.text(G.msg, W / 2, geo.cy, 20, G.msgCol, 'center', 850); ctx.globalAlpha = 1; }
    if (aiming && G.shots === 0 && G.cur === 0) PP.text(G.inHand ? 'Drag the cue ball to place it · tap the table to aim · drag the power bar to shoot' : 'Tap or drag on the table to aim · pull the power bar and release to shoot', W / 2, geo.hud - 6, 12, 'rgba(255,255,255,.8)', 'center', 700);
  }
  function drawCue(ctx, c, ang, pow) {
    ctx.save(); ctx.translate(c.x, c.y); ctx.rotate(ang + Math.PI);
    const off = R * 1.6 + pow * 0.18, L = 1.45;
    ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fillRect(off + 0.01, 0.01, L, 0.012);
    const g = (a, b, col1, col2) => { const lg = ctx.createLinearGradient(0, -0.012, 0, 0.012); lg.addColorStop(0, col1); lg.addColorStop(0.45, A.shade(col1, 0.3)); lg.addColorStop(1, col2); ctx.fillStyle = lg; ctx.beginPath(); ctx.moveTo(off + a, -(0.0045 + a * 0.006)); ctx.lineTo(off + b, -(0.0045 + b * 0.006)); ctx.lineTo(off + b, 0.0045 + b * 0.006); ctx.lineTo(off + a, 0.0045 + a * 0.006); ctx.closePath(); ctx.fill(); };
    g(0, 0.008, '#4d7cc4', '#1a3460'); // cuoio blu col gesso
    g(0.008, 0.03, '#f4f0e6', '#a8a294'); // ghiera
    g(0.03, 0.95, '#e2c08a', '#8a6538'); // acero
    g(0.95, 1.2, '#3a1c0e', '#120804'); // impugnatura
    g(1.2, L, '#24150b', '#0a0503');
    ctx.strokeStyle = 'rgba(255,255,255,.12)'; ctx.lineWidth = 0.002; for (let x = 0.97; x < 1.18; x += 0.012) { ctx.beginPath(); ctx.moveTo(off + x, -0.011); ctx.lineTo(off + x + 0.006, 0.011); ctx.stroke(); }
    ctx.restore();
  }
  function drawHud(ctx) {
    const { W } = geo;
    const pl = G.players;
    pl.forEach((p, i) => {
      const pw = Math.min(250, (W - 130) / 2), x = mode === 1 ? 12 : i === 0 ? 12 : W - 108 - pw, w = mode === 1 ? Math.min(300, W - 130) : pw;
      A.panel(ctx, x, 6, w, 42, 12, i === G.cur && !G.over ? '#25303c' : '#171c22', { depth: 3 });
      if (i === G.cur && !G.over) { ctx.strokeStyle = '#2fbf71'; ctx.lineWidth = 2; ctx.beginPath(); ctx.roundRect(x + 1, 7, w - 2, 40, 11); ctx.stroke(); }
      PP.text(mode === 1 ? `Shots: ${G.shots}` : p.name, x + 14, 27, 15, '#fff', 'left', 850);
      // palle del gruppo
      const grp = p.group ? (p.group === 'solids' ? [1, 2, 3, 4, 5, 6, 7] : [9, 10, 11, 12, 13, 14, 15]) : [];
      const list = mode === 1 ? balls.filter(b => b.n && !b.in).map(b => b.n) : grp;
      const rr = Math.min(8, (w - (mode === 1 ? 150 : 70)) / 16.5);
      list.slice(0, mode === 1 ? 15 : 7).forEach((n, j) => {
        const b = ballN(n), bx = x + (mode === 1 ? 92 : 56) + rr + j * rr * 2.3, by = 27;
        if (mode === 1 && j > 6) return;
        ctx.globalAlpha = b.in ? 0.2 : 1; A.ball(ctx, bx, by, rr, COLORS[n], { light: 0.5 }); if (n >= 9) { ctx.fillStyle = '#f4f1e8'; ctx.fillRect(bx - rr * 0.7, by - rr * 0.9, rr * 1.4, rr * 0.45); ctx.fillRect(bx - rr * 0.7, by + rr * 0.45, rr * 1.4, rr * 0.45); } ctx.globalAlpha = 1;
      });
      if (!p.group && mode === 0 && w > 150) PP.text('open table', x + w - 12, 27, 12, 'rgba(255,255,255,.55)', 'right', 700);
      if (mode === 1) PP.text(`${balls.filter(b => b.n && !b.in).length} left`, x + w - 12, 27, 12, 'rgba(255,255,255,.7)', 'right', 700);
    });
  }
  function drawBar(ctx) {
    const b = geo.barRect, horiz = geo.rot;
    A.panel(ctx, b.x, b.y, b.w, b.h, 12, '#1a1f26', { depth: 3 });
    const p = G.power;
    const g = horiz ? ctx.createLinearGradient(b.x, 0, b.x + b.w, 0) : ctx.createLinearGradient(0, b.y, 0, b.y + b.h);
    g.addColorStop(0, '#2fbf71'); g.addColorStop(0.6, '#f2c12e'); g.addColorStop(1, '#e8423a');
    ctx.save(); ctx.beginPath(); ctx.roundRect(b.x + 6, b.y + 6, b.w - 12, b.h - 12, 8); ctx.clip();
    ctx.fillStyle = 'rgba(0,0,0,.4)'; ctx.fillRect(b.x, b.y, b.w, b.h);
    ctx.fillStyle = g; if (horiz) ctx.fillRect(b.x + 6, b.y + 6, (b.w - 12) * p, b.h - 12); else ctx.fillRect(b.x + 6, b.y + 6, b.w - 12, (b.h - 12) * p);
    ctx.restore();
    if (!p) PP.text(horiz ? 'POWER  ▸  drag →' : 'POWER', b.x + b.w / 2, horiz ? b.y + b.h / 2 : b.y + 22, 11, 'rgba(255,255,255,.6)', 'center', 800);
    if (!horiz && !p) PP.text('▼', b.x + b.w / 2, b.y + 42, 12, 'rgba(255,255,255,.5)', 'center', 800);
  }

  // ── INPUT ───────────────────────────────────────
  let drag = null;
  const myTurn = () => G && G.phase === 'aim' && !G.over && !P().cpu && !auto && !frozen;
  function inBar(p) { const b = geo.barRect; return p.x >= b.x - 10 && p.x <= b.x + b.w + 10 && p.y >= b.y - 10 && p.y <= b.y + b.h + 10; }
  function barValue(p) { const b = geo.barRect; return geo.rot ? clamp((p.x - b.x - 6) / (b.w - 12), 0, 1) : clamp((p.y - b.y - 6) / (b.h - 12), 0, 1); }
  function aimAt(p) { const w = s2w(p.x, p.y), c = cue(); if (Math.hypot(w.x - c.x, w.y - c.y) > R * 1.2) G.aim = Math.atan2(w.y - c.y, w.x - c.x); }
  function pointerDown(p) {
    if (!myTurn()) return;
    if (inBar(p)) { drag = { kind: 'power' }; G.power = 0; return; }
    const w = s2w(p.x, p.y), c = cue();
    if (G.inHand && Math.hypot(w.x - c.x, w.y - c.y) < R * 3) { drag = { kind: 'place' }; G.inHandDrag = true; return; }
    drag = { kind: 'aim', lx: p.x, ly: p.y, fine: Math.hypot(w.x - c.x, w.y - c.y) < 0.12 }; if (!drag.fine) aimAt(p);
  }
  function pointerMove(p) {
    if (!drag || !myTurn()) return;
    if (drag.kind === 'power') G.power = barValue(p);
    else if (drag.kind === 'place') {
      const w = s2w(p.x, p.y), c = cue(), nx = clamp(w.x, R, TW - R), ny = clamp(w.y, R, TH - R);
      if (!balls.some(b => b !== c && !b.in && Math.hypot(b.x - nx, b.y - ny) < 2 * R)) { c.x = nx; c.y = ny; }
    } else if (drag.fine) { G.aim += ((p.x - drag.lx) - (p.y - drag.ly) * 0) * 0.002 * (geo.rot ? 1 : 1); drag.lx = p.x; drag.ly = p.y; }
    else aimAt(p);
  }
  function pointerUp() {
    if (!drag) return;
    const d = drag; drag = null; G.inHandDrag = false;
    if (d.kind === 'power' && myTurn()) { if (G.power > 0.03) shoot(G.aim, G.power); G.power = 0; }
  }
  function keyDown(code, e) {
    if (!myTurn()) return;
    const st = e && e.shiftKey ? 0.002 : 0.012;
    if (code === 'ArrowLeft') G.aim -= st; if (code === 'ArrowRight') G.aim += st;
    if (code === 'ArrowUp') G.aim -= st * 0.2; if (code === 'ArrowDown') G.aim += st * 0.2;
    if (code === 'Space' && !G.charging) { G.charging = true; G.power = 0; }
  }
  function keyUp(code) { if (code === 'Space' && G && G.charging) { G.charging = false; if (myTurn() && G.power > 0.03) shoot(G.aim, G.power); G.power = 0; } }

  function demo(n) {
    mode = 0; start(); frozen = false;
    if (n === 1) {
      // metà partita: alcune palle in buca, il giocatore prende la mira
      const gone = [2, 5, 9, 12, 14, 3];
      balls.forEach(b => { if (gone.includes(b.n)) { b.in = true; b.sink = 1; } });
      const pos = { 0: [0.62, 0.58], 1: [1.38, 0.36], 4: [1.74, 0.82], 6: [0.9, 0.2], 7: [1.62, 0.55], 8: [1.25, 0.72], 10: [0.38, 0.3], 11: [1.86, 0.18], 13: [0.55, 0.86], 15: [1.12, 0.48] };
      balls.forEach(b => { if (pos[b.n]) [b.x, b.y] = pos[b.n]; });
      G.players[0].group = 'solids'; G.players[1].group = 'stripes'; G.breakShot = false; G.inHand = false; G.shots = 9;
      const t = ballN(1), [px, py] = [POCKETS[2][0], POCKETS[2][1]], d = Math.hypot(px - t.x, py - t.y);
      const gx = t.x - (px - t.x) / d * 2 * R, gy = t.y - (py - t.y) / d * 2 * R; G.aim = Math.atan2(gy - cue().y, gx - cue().x); G.power = 0.55;
      for (let k = 0; k < 20; k++) { const h = rayCast().hit; if (!h || h === t) break; h.y += 0.12; if (h.y > 0.95) h.y -= 0.7; }
      frozen = true;
    } else if (n === 2) {
      G.inHand = false; cue().x = 0.45; cue().y = 0.53; shoot(Math.atan2(0.5 - 0.53, 1.5 - 0.45), 1);
      for (let i = 0; i < 300; i++) step(1 / 480);
      frozen = true;
    } else if (n === 3) {
      balls.forEach(b => { if (b.n && b.n !== 8 && b.n !== 13 && b.n !== 10) { b.in = true; b.sink = 1; } });
      cue().x = 1.2; cue().y = 0.62; const e = ballN(8); e.x = 1.7; e.y = 0.3; ballN(13).x = 0.4; ballN(13).y = 0.7; ballN(10).x = 0.8; ballN(10).y = 0.15;
      G.players[0].group = 'solids'; G.players[1].group = 'stripes'; G.breakShot = false; G.inHand = false;
      G.aim = Math.atan2(e.y + (e.y - POCKETS[2][1]) * 0.0 - cue().y, e.x - cue().x) - 0.035; G.power = 0.4; say('Now the 8-ball!', '#ffd23f', 99);
      frozen = true;
    }
  }

  function icon(c, S) {
    const saved = geo;
    c.fillStyle = '#1f7a5a'; c.fillRect(0, 0, S, S);
    c.fillStyle = A.pat(c, 'felt', { color: '#1f7a5a', scale: 0.5 }); c.fillRect(0, 0, S, S);
    A.vignette(c, S, S, 0.6);
    geo = { rot: false };
    const r = S * 0.17, pos = [[0.5, 0.36, 8], [0.3, 0.68, 1], [0.7, 0.68, 11]];
    for (const [x, y, n] of pos) { A.shadow(c, x * S + r * 0.2, y * S + r * 0.3, r * 1.05, r * 0.7, 0.45); drawBallW(c, { n, spot: [0, 0.1, 0.99], axis: [0.95, 0, -0.3] }, x * S, y * S, r); }
    geo = saved;
  }

  PP.run({
    id: GAME_ID,
    title: 'Pool',
    intro: 'Eight-ball pool on a real-feel table: solids against stripes, then sink the 8.\nTap the table to aim and pull the power bar to shoot.',
    stats: () => [{ label: 'Wins', value: store.get('wins', 0), hi: true }, { label: 'Best clear', value: store.get('bestShots', 0) ? `${store.get('bestShots')} shots` : '—' }, { label: 'Racks', value: store.get('played', 0) }],
    choices: () => [
      { label: 'Game', style: 'cards', value: mode, onChange: i => { mode = i; PP.showMain(); },
        options: [{ label: '8-Ball', desc: 'Solids or stripes against the CPU' }, { label: 'Practice', desc: 'Clear the whole table in as few shots as you can' }] },
      ...(mode === 0 ? [{ label: 'Opponent', options: LEVELS.map(l => l.label), value: level, onChange: i => { level = i; PP.showMain(); }, descs: ['Misses plenty of easy pots', 'Pots what you leave open', 'Rarely misses a clear shot'] }] : []),
    ],
    playLabel: 'Break',
    pauseText: () => (mode === 1 ? `${G.shots} shots so far` : G.players[0].group ? `You are on ${G.players[0].group}` : 'Open table'),
    init() { mode = store.get('mode', 0); level = store.get('level', 1); },
    start() { auto = false; frozen = false; store.set('mode', mode); store.set('level', level); start(); },
    update, draw, pointerDown, pointerMove, pointerUp, keyDown, keyUp, demo, icon,
  });
})();
