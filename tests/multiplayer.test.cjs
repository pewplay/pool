// Automated multiplayer test (two simulated remote users, relay path).
// Run: node tests/multiplayer.test.cjs [--delay ms] [--jitter ms] [--duplicate 0..1] [--seed n]
// See tests/README.md.
// pool online relay, finto Firebase semantica RTDB vera, diretto off.
// Rack completo + rivincita doppio consenso (ospite accetta per primo, breaker scambiato) giocata fino in fondo.
// Bot: ricerca esatta con simulateShot deterministico (ghost-ball + verifica simulata).
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), http = require('http');
const root = path.join(__dirname, '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p === '/') p = '/index.html';
  fs.readFile(path.join(root, p), (e, d) => { if (e) { res.writeHead(404); res.end(); } else { res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'text/plain' }); res.end(d); } });
});
const sleep = ms => new Promise(r => setTimeout(r, ms));
const logs = [];
let errCount = 0;
function logErr(s) { errCount++; if (logs.length < 25) logs.push(s); }

(async () => {
  await new Promise(r => server.listen(0, r));
  const url = 'http://127.0.0.1:' + server.address().port + '/index.html';
  const browser = await chromium.launch();
  const ctx = await browser.newContext({ viewport: { width: 900, height: 640 }, reducedMotion: 'reduce' });
  const fake = fs.readFileSync(path.join(__dirname, 'fake-firebase.js'), 'utf8');
  await ctx.addInitScript(() => {
    delete window.RTCPeerConnection;
    try { localStorage.setItem('pool:muted', 'true'); } catch (e) {}
  });
  const __arg=(n,d)=>{const i=process.argv.indexOf('--'+n);return i>=0?+process.argv[i+1]:d;};
  await ctx.addInitScript(o=>{window.__FAKE_FB__=o;},{delay:__arg('delay',0),jitter:__arg('jitter',0),duplicate:__arg('duplicate',0),seed:__arg('seed',12345)});
  await ctx.route('https://www.gstatic.com/firebasejs/**', r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fake }));
  async function mkPage(name) {
    const p = await ctx.newPage();
    p.on('console', m => { if ((m.type() === 'error' || m.type() === 'warning') && !/AudioContext/.test(m.text())) logErr(name + ' console.' + m.type() + ': ' + m.text()); });
    p.on('pageerror', e => logErr(name + ' PAGEERROR: ' + e.message + (e.stack ? ' | ' + e.stack.split('\n').slice(0, 3).join(' ') : '')));
    await p.goto(url);
    return p;
  }
  const host = await mkPage('HOST'), guest = await mkPage('GUEST');
  await sleep(500);
  await host.click('#btn-online');
  await host.waitForSelector('.ppl-btn.primary', { timeout: 20000 });
  await host.click('.ppl-btn.primary');
  await host.waitForSelector('.ppl-code', { timeout: 30000 });
  const code = (await host.$eval('.ppl-code', e => e.textContent)).trim();
  console.log('CODE', code);
  await guest.click('#btn-online');
  await guest.waitForSelector('.ppl-box .ppl-btn', { timeout: 20000 });
  const btns = await guest.$$('.ppl-box .ppl-btn');
  await btns[1].click();
  await guest.fill('.ppl-input', code);
  await guest.keyboard.press('Enter');
  await sleep(2500);

  const dom = p => p.evaluate(() => {
    let st = null, stErr = null;
    try { st = window.__pool ? window.__pool.state() : null; } catch (e) { stErr = e.message; }
    return {
      sr: document.getElementById('sr-status').textContent,
      panel: !document.getElementById('overlay').classList.contains('hidden'),
      panelName: document.getElementById('ov-name').textContent,
      panelText: document.getElementById('ov-text').textContent,
      st, stErr,
    };
  });
  const slim = d => JSON.stringify({ sr: d.sr, panel: d.panel, panelName: d.panelName, stErr: d.stErr,
    st: d.st && { phase: d.st.phase, cur: d.st.cur, groups: d.st.groups, over: d.st.over, winner: d.st.winner,
      shots: d.st.shots, mySlot: d.st.mySlot, panelKind: d.st.panel, in: d.st.balls.filter(b => b.in).map(b => b.n) } });
  console.log('join HOST', slim(await dom(host)));
  console.log('join GUEST', slim(await dom(guest)));
  console.log('errors at join', errCount); logs.slice(0, 5).forEach(l => console.log(l));

  // Bot esatto: candidati ghost-ball prefiltati, verificati con simulateShot (fisica deterministica).
  const botShoot = () => {
    const P = window.__pool, st = P.state();
    if (!st || st.phase !== 'aim' || st.cur !== st.mySlot || st.over) return false;
    const R = 0.028;
    const POCKETS = [[-0.012, -0.012], [1, -0.032], [2.012, -0.012], [-0.012, 1.012], [1, 1.032], [2.012, 1.012]];
    const balls = st.balls.map(b => ({ n: b.n, x: b.x, y: b.y, vx: 0, vy: 0, in: b.in, sink: b.in ? 1 : 0, px: 0, py: 0, spot: [0, 0, 1], axis: [1, 0, 0] }));
    const cue = balls[0], group = st.groups[st.cur];
    const isSolid = n => n >= 1 && n <= 7, isStripe = n => n >= 9;
    const ownLeft = group ? balls.filter(b => !b.in && (group === 'solids' ? isSolid(b.n) : isStripe(b.n))).length : 7;
    const onEight = !!group && ownLeft === 0;
    const targets = balls.filter(b => !b.in && b.n && (onEight ? b.n === 8
      : b.n !== 8 && (!group || (group === 'solids' ? isSolid(b.n) : isStripe(b.n)))));
    const segBlocked = (x0, y0, x1, y1, skipN) => balls.some(b => {
      if (b.in || b.n === 0 || b.n === skipN) return false;
      const dx = x1 - x0, dy = y1 - y0, L2 = dx * dx + dy * dy || 1;
      let t = ((b.x - x0) * dx + (b.y - y0) * dy) / L2; t = Math.max(0, Math.min(1, t));
      return Math.hypot(b.x - (x0 + dx * t), b.y - (y0 + dy * t)) < 2 * R * 0.98;
    });
    let combos = [];
    targets.forEach(b => POCKETS.forEach(pk => {
      const d = Math.hypot(pk[0] - b.x, pk[1] - b.y);
      const gx = b.x - (pk[0] - b.x) / d * 2 * R, gy = b.y - (pk[1] - b.y) / d * 2 * R;
      const dc = Math.hypot(gx - cue.x, gy - cue.y);
      const cut = Math.abs(Math.atan2(gy - cue.y, gx - cue.x) - Math.atan2(pk[1] - b.y, pk[0] - b.x));
      const blocked = segBlocked(cue.x, cue.y, gx, gy, b.n) || segBlocked(b.x, b.y, pk[0], pk[1], b.n);
      combos.push({ a: Math.atan2(gy - cue.y, gx - cue.x), h: (blocked ? 100 : 0) + dc + d + cut });
    }));
    combos.sort((x, y) => x.h - y.h);
    combos = combos.slice(0, 22);
    let cands = [];
    if (st.breakShot) {
      const base = Math.atan2(0.5 - cue.y, 1.5 - cue.x);
      [-0.012, -0.006, 0, 0.006, 0.012].forEach(da => [0.85, 0.95, 1].forEach(p => cands.push({ a: base + da, p })));
    }
    combos.forEach(c => [0, -0.005, 0.005].forEach(da => [0.35, 0.5, 0.68].forEach(p => cands.push({ a: c.a + da, p }))));
    targets.forEach(b => cands.push({ a: Math.atan2(b.y - cue.y, b.x - cue.x), p: 0.22 }));
    let best = null, bestScore = -1e18;
    for (const c of cands) {
      const sim = P.simulateShot(balls, { a: c.a, p: c.p, cx: cue.x, cy: cue.y });
      const pot = sim.shot.potted;
      let score = 0;
      const ownPot = pot.filter(n => n !== 8 && (!group || (group === 'solids' ? isSolid(n) : isStripe(n)))).length;
      const oppPot = pot.filter(n => n !== 8 && group && (group === 'solids' ? isStripe(n) : isSolid(n))).length;
      score += ownPot * 100 - oppPot * 60;
      if (pot.indexOf(8) >= 0) score += onEight && !sim.shot.scratch ? 10000 : (st.breakShot ? -50 : -10000);
      if (sim.shot.scratch) score -= onEight ? 5000 : 180;
      const first = sim.shot.first;
      const firstLegal = first !== null && (onEight ? first === 8
        : group ? (group === 'solids' ? isSolid(first) : isStripe(first)) : first !== 8);
      if (!firstLegal) score -= 250;
      score -= c.p * 2;
      if (score > bestScore) { bestScore = score; best = c; }
    }
    return best ? P.shoot(best.a, best.p) : false;
  };

  async function playMatch(label, timeoutMs) {
    const t0 = Date.now();
    let shots = 0, firstShooter = null, stuck = 0, lastSig = '';
    while (Date.now() - t0 < timeoutMs) {
      await host.evaluate(() => window.__pool.fastForward()).catch(() => {});
      await guest.evaluate(() => window.__pool.fastForward()).catch(() => {});
      const h = await dom(host), g = await dom(guest);
      if (h.st && g.st && h.st.over && g.st.over && h.panel && g.panel) {
        console.log(label, 'ms', Date.now() - t0, 'shots', shots, 'firstShooter slot', firstShooter);
        console.log(label, 'HOST', slim(h), '|', h.panelText.replace(/\n/g, ' / '));
        console.log(label, 'GUEST', slim(g), '|', g.panelText.replace(/\n/g, ' / '));
        return { h, g, shots, firstShooter };
      }
      const hAim = h.st && !h.st.over && h.st.phase === 'aim' && h.st.cur === h.st.mySlot && !h.panel;
      const gAim = g.st && !g.st.over && g.st.phase === 'aim' && g.st.cur === g.st.mySlot && !g.panel;
      if (hAim || gAim) {
        const page = hAim ? host : guest;
        const ok = await page.evaluate(botShoot).catch(e => { console.log(label, 'bot err', e.message); return false; });
        if (ok) {
          if (firstShooter === null) firstShooter = hAim ? 0 : 1;
          shots++;
          if (shots % 10 === 0) console.log(label, 'shot', shots, 'HOST sr:', h.sr, '|| GUEST sr:', g.sr, 'errors', errCount);
        }
      }
      const sig = JSON.stringify([h.st && [h.st.phase, h.st.cur, h.st.shots, h.st.balls.filter(b => b.in).length],
        g.st && [g.st.phase, g.st.cur], g.stErr, h.panel, g.panel]);
      if (sig === lastSig) { if (++stuck > 100) { console.log(label, 'STUCK shots', shots, slim(h), slim(g)); return null; } }
      else { stuck = 0; lastSig = sig; }
      await sleep(150);
    }
    console.log(label, 'TIMEOUT shots', shots, slim(await dom(host)), slim(await dom(guest)));
    return null;
  }

  const m1 = await playMatch('match1', 300000);
  let m2 = null, rematchStarted = false;
  if (m1) {
    // guest may still be replaying the last shot behind a Waiting panel:
    // only click once both panels are the real Rematch panel.
    for (let i = 0; i < 100; i++) {
      const h = await dom(host), g = await dom(guest);
      if (h.panel && g.panel && h.st.panelKind === 'over' && g.st.panelKind === 'over') break;
      await sleep(300);
    }
    await guest.click('#ov-primary'); // guest accepts first
    await sleep(800);
    const gWait = await dom(guest);
    console.log('rematch guest waiting panel:', gWait.panel, '|', gWait.panelName);
    await host.click('#ov-primary');
    for (let i = 0; i < 80 && !rematchStarted; i++) {
      const h = await dom(host), g = await dom(guest);
      rematchStarted = !h.panel && !g.panel && h.st && g.st && !h.st.over && !g.st.over
        && g.st.cur === 1 && g.st.phase === 'aim'
        && JSON.stringify(g.st.shots) === '[0,0]'
        && JSON.stringify(g.st.groups) === '[null,null]'
        && g.st.balls.every(b => !b.in);
      if (!rematchStarted) await sleep(300);
    }
    console.log('rematch started (guest breaks, 0-0, groups open):', rematchStarted,
      slim(await dom(host)), slim(await dom(guest)), 'errors', errCount);
    if (rematchStarted) m2 = await playMatch('match2', 300000);
  }

  const mirrored = m => m && m.h.st.winner === m.g.st.winner
    && JSON.stringify(m.h.st.shots) === JSON.stringify(m.g.st.shots)
    && JSON.stringify(m.h.st.groups) === JSON.stringify(m.g.st.groups)
    && JSON.stringify(m.h.st.balls.filter(b => b.in).map(b => b.n).sort((a, b) => a - b))
       === JSON.stringify(m.g.st.balls.filter(b => b.in).map(b => b.n).sort((a, b) => a - b));
  const ok = !!(m1 && m2 && rematchStarted && mirrored(m1) && mirrored(m2)
    && m1.firstShooter === 0 && m2.firstShooter === 1);
  console.log('mirrored complete:', ok,
    'm1 winner', m1 && m1.h.st.winner, 'shots', m1 && JSON.stringify(m1.h.st.shots), 'groups', m1 && JSON.stringify(m1.h.st.groups),
    'm2 winner', m2 && m2.h.st.winner, 'shots', m2 && JSON.stringify(m2.h.st.shots), 'groups', m2 && JSON.stringify(m2.h.st.groups));
  console.log('ERRORS', errCount);
  logs.slice(0, 20).forEach(l => console.log(l));
  await browser.close();
  server.close();
  process.exit(ok && errCount === 0 ? 0 : 1);
})().catch(e => { console.error('FATAL', e); logs.slice(0, 20).forEach(l => console.log(l)); process.exit(2); });
