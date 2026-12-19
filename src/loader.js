// Loading screen for exam creation and grading: a canvas animation driven by an estimated progress.
// Generation: subject topics appear, light points fly from 2-3 topics to each new task, sub-tasks grow
// out of it (zig-zag path), then a light point runs along the path and ticks the tasks off.
// Grading: zig-zag path of the real tasks with branching sub-tasks; a light point with a short trail
// visits every sub-task and ticks the tasks off.

function rng(seedText) {
  let h = 1779033703 ^ seedText.length;
  for (let i = 0; i < seedText.length; i++) { h = Math.imul(h ^ seedText.charCodeAt(i), 3432918353); h = (h << 13) | (h >>> 19); }
  let a = h >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v));

function palette(node) {
  const cs = getComputedStyle(node);
  const v = (name, fb) => (cs.getPropertyValue(name) || '').trim() || fb;
  const card = v('--card', '#1c1c1c');
  const probe = document.createElement('canvas').getContext('2d');
  probe.fillStyle = card; const hex = probe.fillStyle; // normalised #rrggbb when possible
  let light = false;
  if (/^#[0-9a-f]{6}$/i.test(hex)) { const n = parseInt(hex.slice(1), 16); light = (0.299 * (n >> 16) + 0.587 * ((n >> 8) & 255) + 0.114 * (n & 255)) > 150; }
  return light
    ? { light, card: hex, fg: v('--foreground', '#1a1a1a'), muted: v('--muted-foreground', '#6b6b6b'), line: 'rgba(90,92,140,.28)', branch: 'rgba(90,92,140,.2)', node: '#9497a8', accent: '#6d70d8', accentSoft: '109,112,216', glow: '109,112,216', check: '#ffffff' }
    : { light, card: hex, fg: v('--foreground', '#e6e6e6'), muted: v('--muted-foreground', '#8d8d8d'), line: '#3a3c56', branch: '#34364f', node: '#4a4d6c', accent: '#b7bbf7', accentSoft: '201,204,255', glow: '240,241,255', check: '#1f2033' };
}

export function mountLoader(host, opts) {
  // opts: { kind: 'generation'|'grading', title, subtitle, seed, topics: [string], tasks: [subCount], signal }
  const wrap = document.createElement('div'); wrap.className = 'et-load';
  const head = document.createElement('div'); head.className = 'et-load-head';
  const title = document.createElement('div'); title.className = 'et-load-title'; title.textContent = opts.title;
  const sub = document.createElement('div'); sub.className = 'et-load-sub'; sub.textContent = opts.subtitle || '';
  head.append(title, sub);
  const canvas = document.createElement('canvas'); canvas.className = 'et-load-canvas';
  const lbl = document.createElement('div'); lbl.className = 'et-load-lbl';
  const step = document.createElement('span'); const pct = document.createElement('span'); pct.className = 'et-load-pct'; pct.textContent = '0%';
  lbl.append(step, pct);
  const row = document.createElement('div'); row.className = 'et-load-row';
  const elapsedEl = document.createElement('span'); const leftEl = document.createElement('span');
  row.append(elapsedEl, leftEl);
  const bar = document.createElement('div'); bar.className = 'et-load-bar'; const fill = document.createElement('div'); fill.className = 'et-load-fill'; bar.append(fill);
  wrap.append(head, canvas, lbl, bar, row);
  host.append(wrap);

  const x = canvas.getContext('2d');
  const gen = opts.kind === 'generation';
  const H = gen ? 250 : 190;
  let W = 600, dpr = 1, P = null; // palette is read once the card is in the document
  const R = rng(opts.seed || 'x');
  let target = 0, dv = 0, finishing = false, finishResolve = null, started = false, note = '';
  let layout = null;

  function build() {
    const sx = W / 1180;
    const n = Math.max(1, opts.tasks.length);
    const L = { topics: [], tasks: [], path: [], cum: [0], total: 0 };
    const names = opts.topics && opts.topics.length ? opts.topics.slice(0, 10) : null;
    if (gen) {
      const nt = names ? names.length : 8;
      for (let i = 0; i < nt; i++) L.topics.push({ x: (70 + i * (1040 / Math.max(1, nt - 1))) * sx, y: 46 + (i % 2) * 26, t: names ? names[i] : '', a: 0 });
    }
    const baseY = gen ? 165 : 95;
    for (let i = 0; i < n; i++) {
      const X = n === 1 ? W / 2 : (90 + i * (1000 / (n - 1))) * sx;
      const Y = baseY + (i % 2 ? -1 : 1) * (gen ? 18 + R() * 10 : 20 + R() * 14);
      const k = Math.max(1, Math.min(5, opts.tasks[i] || 1));
      const dir = i % 2 ? -1 : 1, subs = [];
      const spread = Math.min(0.6, 1.9 / k);
      for (let j = 0; j < k; j++) { const ang = dir * Math.PI / 2 + (j - (k - 1) / 2) * spread, r = 38 + R() * 8; subs.push({ x: X + Math.cos(ang) * r, y: Y + Math.sin(ang) * r, a: 0, on: 0 }); }
      const src = [];
      if (L.topics.length) { // 2-3 nearby topics, so the links stay tidy
        const nt = L.topics.length, c = n === 1 ? (nt - 1) / 2 : i * (nt - 1) / (n - 1);
        const near = Array.from({ length: nt }, (_, q) => q).sort((a, b) => Math.abs(a - c) - Math.abs(b - c)).slice(0, Math.min(nt, 3));
        const want = Math.min(near.length, 2 + (R() * 2 | 0));
        while (src.length < want) { const q = near[R() * near.length | 0]; if (!src.includes(q)) src.push(q); }
      }
      L.tasks.push({ x: X, y: Y, subs, src, a: gen ? 0 : 1, on: 0, fired: 0 });
    }
    // grading path: task -> each sub-task -> back to task -> next task
    const wp = [];
    L.tasks.forEach((q, i) => {
      wp.push({ x: q.x, y: q.y, t: i });
      if (!gen) q.subs.forEach(sb => { wp.push({ x: sb.x, y: sb.y, sb, t: i }); wp.push({ x: q.x, y: q.y, t: i }); });
      wp[wp.length - 1].main = q;
    });
    L.path = wp;
    for (let i = 1; i < wp.length; i++) L.cum.push(L.cum[i - 1] + Math.hypot(wp[i].x - wp[i - 1].x, wp[i].y - wp[i - 1].y));
    L.total = L.cum[L.cum.length - 1] || 1;
    // Time per path segment: visiting a sub-task counts fully, moving on to the next task is quick.
    L.cumW = [0];
    for (let i = 1; i < wp.length; i++) L.cumW.push(L.cumW[i - 1] + (wp[i - 1].t !== wp[i].t ? 0.35 : 1));
    L.totalW = L.cumW[L.cumW.length - 1] || 1;
    L.pops = []; L.fly = []; L.trail = [];
    return L;
  }
  function resize() {
    if (!wrap.isConnected) return;
    const w = Math.round(canvas.clientWidth || wrap.clientWidth || 600);
    const d = Math.min(window.devicePixelRatio || 1, 2);
    if (w === W && d === dpr && layout) return;
    W = w; dpr = d;
    canvas.width = Math.round(W * dpr); canvas.height = Math.round(H * dpr); canvas.style.height = `${H}px`;
    const old = layout; layout = build();
    if (old) { // keep what was already shown
      layout.topics.forEach((t, i) => { if (old.topics[i]) t.a = old.topics[i].a; });
      layout.tasks.forEach((t, i) => { const o = old.tasks[i]; if (!o) return; t.a = o.a; t.on = o.on; t.fired = o.fired; t.subs.forEach((s, j) => { if (o.subs[j]) { s.a = o.subs[j].a; s.on = o.subs[j].on; } }); });
    }
  }
  const ro = new ResizeObserver(resize); ro.observe(wrap);
  const mo = new MutationObserver(() => { if (!wrap.isConnected) return; P = palette(wrap); fill.style.background = P.accent; });
  mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'style'] });

  function at(d) {
    const { path, cum } = layout;
    for (let i = 1; i < cum.length; i++) if (cum[i] >= d) { const f = (d - cum[i - 1]) / ((cum[i] - cum[i - 1]) || 1); return { x: path[i - 1].x + (path[i].x - path[i - 1].x) * f, y: path[i - 1].y + (path[i].y - path[i - 1].y) * f, i }; }
    const last = path[path.length - 1]; return { x: last.x, y: last.y, i: path.length };
  }
  // position after a share f (0..1) of the weighted path: returns the same shape as at() plus the distance
  function atW(f) {
    const { path, cumW, cum } = layout, w = clamp(f) * layout.totalW;
    for (let i = 1; i < cumW.length; i++) if (cumW[i] >= w) { const q = (w - cumW[i - 1]) / ((cumW[i] - cumW[i - 1]) || 1); return { x: path[i - 1].x + (path[i].x - path[i - 1].x) * q, y: path[i - 1].y + (path[i].y - path[i - 1].y) * q, i, d: cum[i - 1] + (cum[i] - cum[i - 1]) * q }; }
    const last = path[path.length - 1]; return { x: last.x, y: last.y, i: path.length, d: layout.total };
  }
  const line = (a, b, col, w) => { x.strokeStyle = col; x.lineWidth = w; x.beginPath(); x.moveTo(a.x, a.y); x.lineTo(b.x, b.y); x.stroke(); };
  const glowDot = (px, py, r) => { const g = x.createRadialGradient(px, py, 0, px, py, r); g.addColorStop(0, `rgba(${P.glow},1)`); g.addColorStop(0.35, `rgba(${P.accentSoft},.6)`); g.addColorStop(1, `rgba(${P.accentSoft},0)`); x.fillStyle = g; x.beginPath(); x.arc(px, py, r, 0, 7); x.fill(); };
  const check = (cx, cy) => { x.strokeStyle = P.check; x.lineWidth = 3.2; x.beginPath(); x.moveTo(cx - 6, cy); x.lineTo(cx - 1.5, cy + 5); x.lineTo(cx + 7, cy - 5); x.stroke(); };
  const pop = (px, py, small) => layout.pops.push({ x: px, y: py, s: 0, m: small });

  function drawTaskNode(q, i, active, t) {
    const r = 15 * (gen ? q.a : 1);
    if (r < 0.5) return;
    x.fillStyle = q.on ? P.accent : P.card;
    x.strokeStyle = q.on ? P.accent : active ? `rgba(${P.accentSoft},${0.5 + 0.5 * Math.sin(t * 5)})` : (gen ? `rgba(${P.accentSoft},${q.a})` : P.node);
    x.lineWidth = 2.4; x.beginPath(); x.arc(q.x, q.y, r, 0, 7); x.fill(); x.stroke();
    if (q.on) check(q.x, q.y);
    else { x.fillStyle = active ? P.fg : P.muted; x.globalAlpha = gen ? q.a : 1; x.font = '15px ui-monospace, SFMono-Regular, Menlo, monospace'; x.textAlign = 'center'; x.fillText(String(i + 1), q.x, q.y + 5); x.globalAlpha = 1; }
  }

  let raf = 0, last = performance.now(); const t0 = last / 1000;
  function frame(now) {
    raf = requestAnimationFrame(frame);
    if (!wrap.isConnected) return;
    if (!P) { P = palette(wrap); fill.style.background = P.accent; }
    if (!layout) resize();
    if (!layout) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    const t = now / 1000;
    const ease = finishing ? 1 - Math.pow(0.0005, dt) : 1 - Math.pow(0.2, dt); // smooth catch-up, fast when finishing
    dv += (target - dv) * ease;
    if (finishing && target - dv < 0.002) { dv = 1; }
    if (!finishing) dv = Math.min(dv, 0.985);
    x.setTransform(dpr, 0, 0, dpr, 0, 0); x.clearRect(0, 0, W, H); x.lineCap = 'round';
    const L = layout, n = L.tasks.length;

    // One phase logic drives both the picture and the step text, derived only from the shown progress dv,
    // so they can never disagree. Live data only changes how fast dv moves.
    const sm = q => { q = clamp(q); return q * q * (3 - 2 * q); };
    let stepText = '';
    if (gen) {
      const R0 = 0.22, C0 = 0.84, nt = L.topics.length;
      const reading = dv < R0, checking = dv >= C0;
      const wp = clamp((dv - R0) / (C0 - R0)) * n, k = checking ? n : Math.min(n - 1, Math.floor(wp)), sp = checking ? 1 : wp - k;
      const ck = clamp((dv - C0) / (0.985 - C0));
      // topics appear one after another while reading
      L.topics.forEach((p, i) => { p.a = sm(clamp(dv / R0) * nt - i); });
      // per task: how far its creation is (0 = not started, 1 = done)
      const stage = i => (dv < R0 ? 0 : i < k ? 1 : i > k ? 0 : sp);
      L.tasks.forEach((tk, i) => {
        const s = stage(i);
        tk.flight = s; tk.a = sm((s - 0.3) / 0.2);
        const m = tk.subs.length; tk.subs.forEach((sb, j) => { sb.a = sm((s - 0.45 - j * (0.45 / m)) / (0.45 / m + 0.05)); });
        if (tk.a > 0.05 && !tk.popped) { tk.popped = 1; pop(tk.x, tk.y); }
      });
      // topic chain + links topic -> task (finished part of each flight)
      for (let i = 0; i < nt - 1; i++) { const A = L.topics[i], B = L.topics[i + 1], al = Math.min(A.a, B.a); if (al > 0.02) line(A, B, `rgba(${P.accentSoft},${0.28 * al})`, 1.5); }
      L.tasks.forEach(tk => tk.src.forEach((si, j) => {
        const q = sm((tk.flight - j * 0.08) / 0.32); if (q <= 0) return;
        const A = L.topics[si], px = A.x + (tk.x - A.x) * q, py = A.y + (tk.y - A.y) * q;
        line(A, { x: px, y: py }, `rgba(${P.accentSoft},${q < 1 ? 0.22 : 0.1})`, q < 1 ? 1.5 : 1.2);
        if (q < 1) glowDot(px, py, 11);
      }));
      for (let i = 0; i < n - 1; i++) { const B = L.tasks[i + 1]; if (B.a > 0.02) { const A = L.tasks[i]; line(A, { x: A.x + (B.x - A.x) * B.a, y: A.y + (B.y - A.y) * B.a }, P.line, 3); } }
      // reading: a light point scans along the topics
      const visible = L.topics.filter(p => p.a > 0.5);
      if (reading && visible.length > 1) {
        const segs = visible.length - 1, ph = (t * 0.35) % 2, u = ph < 1 ? ph : 2 - ph;
        const f = u * segs, si = Math.min(segs - 1, Math.floor(f)), r0 = f - si, A = visible[si], B = visible[si + 1], e = sm(r0);
        glowDot(A.x + (B.x - A.x) * e, A.y + (B.y - A.y) * e, 10);
      }
      // checking: a light point runs along the finished tasks and ticks them
      if (checking) {
        const h = at(ck * L.total);
        x.strokeStyle = P.accent; x.lineWidth = 3; x.beginPath(); x.moveTo(L.path[0].x, L.path[0].y);
        for (let i = 1; i < h.i && i < L.path.length; i++) x.lineTo(L.path[i].x, L.path[i].y);
        x.lineTo(h.x, h.y); x.stroke();
        L.tasks.forEach((tk, i) => { if (L.cum[i] <= ck * L.total + 0.5 && !tk.on) { tk.on = 1; pop(tk.x, tk.y); } });
        L.trail.push({ x: h.x, y: h.y }); if (L.trail.length > 16) L.trail.shift();
        L.trail.forEach((p, j) => { const a = j / L.trail.length; x.fillStyle = `rgba(${P.accentSoft},${a * 0.35})`; x.beginPath(); x.arc(p.x, p.y, 3 + a * 5, 0, 7); x.fill(); });
        if (dv < 0.999) glowDot(h.x, h.y, 17);
      }
      L.topics.forEach(p => {
        if (p.a < 0.02) return;
        x.fillStyle = `rgba(${P.accentSoft},${0.15 * p.a})`; x.beginPath(); x.arc(p.x, p.y, 10, 0, 7); x.fill();
        x.fillStyle = P.accent; x.globalAlpha = p.a; x.beginPath(); x.arc(p.x, p.y, 4.2, 0, 7); x.fill(); x.globalAlpha = 1;
        if (p.t) {
          x.font = '12px ui-monospace, SFMono-Regular, Menlo, monospace'; x.textAlign = 'center'; x.fillStyle = P.muted; x.globalAlpha = 0.9 * p.a;
          const label = p.t.length > 15 ? `${p.t.slice(0, 14)}…` : p.t, hw = x.measureText(label).width / 2;
          x.fillText(label, clamp(p.x, hw + 2, W - hw - 2), p.y - 13); x.globalAlpha = 1;
        }
      });
      L.tasks.forEach(tk => tk.subs.forEach(sb => {
        if (sb.a < 0.02) return;
        const px = tk.x + (sb.x - tk.x) * sb.a, py = tk.y + (sb.y - tk.y) * sb.a;
        line(tk, { x: px, y: py }, `rgba(${P.accentSoft},${0.35 * sb.a})`, 2);
        x.fillStyle = tk.on ? P.accent : `rgba(${P.accentSoft},${sb.a})`; x.beginPath(); x.arc(px, py, 5, 0, 7); x.fill();
      }));
      drawPops(dt);
      L.tasks.forEach((tk, i) => drawTaskNode(tk, i, !reading && !checking && i === k, t));
      stepText = dv >= 0.999 ? 'Exam ready' : reading ? 'Reading the material and planning the tasks …' : checking ? 'Checking length and solutions …' : `Writing task ${k + 1} of ${n} …`;
    } else {
      const G0 = 0.8, feedback = dv >= G0;
      const pf = clamp(dv / G0), hp = atW(pf), d = hp.d;
      let h = hp;
      if (feedback && dv < 0.999) { const ph = (t * 0.12) % 2, u = ph < 1 ? ph : 2 - ph; h = at(sm(u) * L.total); }
      L.path.forEach((w, i) => {
        if (L.cum[i] <= d + 0.5) {
          if (w.sb && !w.sb.on) { w.sb.on = 1; pop(w.x, w.y, true); }
          if (w.main && !w.main.on && (i < L.path.length - 1 || feedback)) { w.main.on = 1; pop(w.x, w.y); }
        }
      });
      for (let i = 0; i < n - 1; i++) line(L.tasks[i], L.tasks[i + 1], P.line, 3);
      L.tasks.forEach(q => q.subs.forEach(sb => line(q, sb, P.branch, 2)));
      x.strokeStyle = P.accent; x.lineWidth = 3; x.beginPath(); x.moveTo(L.path[0].x, L.path[0].y);
      for (let i = 1; i < hp.i && i < L.path.length; i++) x.lineTo(L.path[i].x, L.path[i].y);
      x.lineTo(hp.x, hp.y); x.stroke();
      L.trail.push({ x: h.x, y: h.y }); if (L.trail.length > 18) L.trail.shift();
      L.trail.forEach((p, j) => { const a = j / L.trail.length; x.fillStyle = `rgba(${P.accentSoft},${a * 0.35})`; x.beginPath(); x.arc(p.x, p.y, 3 + a * 5, 0, 7); x.fill(); });
      drawPops(dt);
      const cur = feedback ? -1 : L.path[Math.min(hp.i, L.path.length - 1)].t;
      L.tasks.forEach((q, i) => {
        q.subs.forEach(sb => { x.fillStyle = sb.on ? P.accent : P.card; x.strokeStyle = sb.on ? P.accent : P.node; x.lineWidth = 2; x.beginPath(); x.arc(sb.x, sb.y, 5.5, 0, 7); x.fill(); x.stroke(); });
        drawTaskNode(q, i, cur === i && !q.on, t);
      });
      if (dv < 0.999) glowDot(h.x, h.y, 17);
      stepText = dv >= 0.999 ? 'Grading done' : feedback ? 'All tasks checked · writing the feedback …' : `Checking task ${cur + 1} of ${n} …`;
    }
    if (started) step.textContent = note || stepText;
    wrap.dataset.state = L.tasks.map(q => (q.on ? 'v' : q.a > 0.99 ? 'F' : q.a > 0.01 ? 'p' : '_')).join('');
    pct.textContent = `${Math.round(dv * 100)}%`;
    fill.style.transform = `scaleX(${dv.toFixed(4)})`;
    if (finishing && dv >= 1 && finishResolve) { const r = finishResolve; finishResolve = null; setTimeout(r, 450); }
  }
  function drawPops(dt) {
    layout.pops = layout.pops.filter(o => { o.s += dt * 1.8; x.strokeStyle = `rgba(${P.accentSoft},${Math.max(0, 1 - o.s)})`; x.lineWidth = 2; x.beginPath(); x.arc(o.x, o.y, (o.m ? 7 : 15) + o.s * (o.m ? 14 : 22), 0, 7); x.stroke(); return o.s < 1; });
  }
  resize();
  raf = requestAnimationFrame(frame);
  const stop = () => { cancelAnimationFrame(raf); ro.disconnect(); mo.disconnect(); };
  if (opts.signal) opts.signal.addEventListener('abort', stop, { once: true });

  return {
    // p: 0..1, never 1 while working (the caller caps it)
    setTarget(p) { started = true; if (!finishing) target = Math.max(target, clamp(p, 0, 0.985)); },
    setStep(text) { step.textContent = text; },
    setNote(text) { note = text || ''; if (note) step.textContent = note; },
    setTimes(elapsedText, leftText) { elapsedEl.textContent = elapsedText; leftEl.textContent = leftText; },
    finish() {
      finishing = true; started = true; target = 1;
      return new Promise(res => { finishResolve = res; setTimeout(() => { if (finishResolve) { finishResolve = null; res(); } }, 2500); });
    },
    destroy: stop,
  };
}
