// Drawing sheet modelled on the Drawing Pad (Images) plugin: a fixed-scale
// viewport onto unrestricted world coordinates with the exam page (or a blank
// sheet) as background, pressure-sensitive pen, whole-stroke eraser (also the
// stylus eraser button), Hand + right-mouse pan, Move image tool with corner
// resize, inserted/pasted/dropped images, image invert, color swatches, Undo
// and Clear. Stroke mechanics follow the Core Drawing Pad (strokes.ts, AGPL).

const icon = paths => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${paths}</svg>`;
export const ICONS = {
  pen: icon('<path d="m16 3 5 5M4 20l4-1L21 6a2.12 2.12 0 0 0-3-3L5 16z"/>'),
  eraser: icon('<path d="m4 13 9-9a2 2 0 0 1 3 0l4 4a2 2 0 0 1 0 3l-9 9H7l-3-3a3 3 0 0 1 0-4Z"/><path d="m9 8 7 7M11 20h10"/>'),
  hand: icon('<path d="M8 13V5a2 2 0 0 1 4 0v7M12 11V3a2 2 0 0 1 4 0v9M16 11V5a2 2 0 0 1 4 0v10c0 4-3 7-7 7h-1c-2 0-4-1-5-3l-4-6a2 2 0 0 1 3-2l2 2"/>'),
  undo: icon('<path d="M3 10h6M3 10V4M3 10a9 9 0 1 1 2 9"/>'),
  image: icon('<rect width="18" height="18" x="3" y="3" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-3.09-3.09a2 2 0 0 0-2.82 0L6 21"/>'),
  move: icon('<path d="M4.04 4.95a.67.67 0 0 1 .9-.9l15.5 6.42a.67.67 0 0 1-.07 1.25l-6.15 1.9a1.33 1.33 0 0 0-.88.88l-1.9 6.15a.67.67 0 0 1-1.25.07z"/>'),
  figure: icon('<path d="M12 2 2 7l10 5 10-5-10-5Z"/><path d="m2 17 10 5 10-5"/><path d="m2 12 10 5 10-5"/>'),
  invert: icon('<circle cx="12" cy="12" r="9"/><path d="M12 3a9 9 0 0 1 0 18z" fill="currentColor"/>'),
  sun: icon('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.93 4.93l1.41 1.41M17.66 17.66l1.41 1.41M2 12h2M20 12h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/>'),
  moon: icon('<path d="M12 3a6 6 0 0 0 9 9 9 9 0 1 1-9-9Z"/>'),
};
export const SWATCHES = [['Auto', 'auto'], ['Red', '#ef4444'], ['Blue', '#3b82f6'], ['Green', '#22c55e'], ['Orange', '#f59e0b']];
export const PAGE_WIDTH = 820; // CSS px of the background page in world units
const INK = { light: '#000000', dark: '#ffffff' };
const CONTACT = 12;

/** Shared per exam view: tool, pen color and sheet theme survive switching items. */
export function createToolState(theme = 'light') { return { tool: 'pen', color: 'auto', theme, zoom: 1 }; }

// ---------- stroke geometry (Core Drawing Pad mechanics) ----------
const widthOf = (a, b) => 1.5 + 3 * (a[2] + b[2]) / 2;
function pointSegment2(p, a, b) {
  const dx = b[0] - a[0], dy = b[1] - a[1], l = dx * dx + dy * dy;
  const t = l === 0 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l));
  return (p[0] - a[0] - t * dx) ** 2 + (p[1] - a[1] - t * dy) ** 2;
}
function segment2(a, b, c, d) {
  const dx = b[0] - a[0], dy = b[1] - a[1], ex = d[0] - c[0], ey = d[1] - c[1], det = dx * ey - dy * ex;
  if (det !== 0) {
    const t = ((c[0] - a[0]) * ey - (c[1] - a[1]) * ex) / det, u = ((c[0] - a[0]) * dy - (c[1] - a[1]) * dx) / det;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(pointSegment2(a, c, d), pointSegment2(b, c, d), pointSegment2(c, a, b), pointSegment2(d, a, b));
}
const boundsCache = new WeakMap();
function strokeBounds(s) {
  let b = boundsCache.get(s);
  if (!b) {
    b = { l: Infinity, t: Infinity, r: -Infinity, btm: -Infinity };
    s.p.forEach((q, i) => { const a = s.p[Math.max(0, i - 1)], w = widthOf(a, q) / 2; b.l = Math.min(b.l, q[0] - w); b.t = Math.min(b.t, q[1] - w); b.r = Math.max(b.r, q[0] + w); b.btm = Math.max(b.btm, q[1] + w); });
    boundsCache.set(s, b);
  }
  return b;
}
function touches(s, c, d) {
  const b = strokeBounds(s), m = CONTACT + 4;
  if (b.l - m > Math.max(c[0], d[0]) || b.r + m < Math.min(c[0], d[0]) || b.t - m > Math.max(c[1], d[1]) || b.btm + m < Math.min(c[1], d[1])) return false;
  for (let i = 0; i < s.p.length; i++) {
    const a = s.p[Math.max(0, i - 1)], q = s.p[i], r = CONTACT + widthOf(a, q) / 2;
    if (segment2(a, q, c, d) <= r * r) return true;
  }
  return false;
}
export function inkColor(stroke, theme) { return stroke.c === 'auto' || !stroke.c ? INK[theme] : stroke.c; }
// A stroke is cached as a few Path2D runs of equal (quarter-pixel) width, so a
// redraw costs a handful of stroke() calls instead of one per segment.
const runCache = new WeakMap();
function strokeRuns(s) {
  const cached = runCache.get(s);
  if (cached && cached.n === s.p.length) return cached.runs;
  const runs = [];
  let run = null;
  s.p.forEach((q, i) => {
    const a = s.p[Math.max(0, i - 1)], w = Math.round(widthOf(a, q) * 4) / 4;
    if (!run || run.w !== w) { run = { w, path: new Path2D(), dots: null }; runs.push(run); }
    if (a[0] === q[0] && a[1] === q[1]) { run.dots = run.dots || new Path2D(); run.dots.moveTo(q[0] + w / 2, q[1]); run.dots.arc(q[0], q[1], w / 2, 0, Math.PI * 2); }
    else { run.path.moveTo(a[0], a[1]); run.path.lineTo(q[0], q[1]); }
  });
  runCache.set(s, { n: s.p.length, runs });
  return runs;
}
export function paintStroke(ctx2d, s, theme) {
  const color = inkColor(s, theme);
  ctx2d.strokeStyle = color; ctx2d.fillStyle = color; ctx2d.lineCap = 'round'; ctx2d.lineJoin = 'round';
  for (const run of strokeRuns(s)) {
    ctx2d.lineWidth = run.w; ctx2d.stroke(run.path);
    if (run.dots) ctx2d.fill(run.dots);
  }
}
/** Paint only points from index `from` on (live pen stroke). */
function paintSegments(ctx2d, s, theme, from) {
  const color = inkColor(s, theme);
  ctx2d.strokeStyle = color; ctx2d.fillStyle = color; ctx2d.lineCap = 'round'; ctx2d.lineJoin = 'round';
  for (let i = Math.max(0, from); i < s.p.length; i++) {
    const a = s.p[Math.max(0, i - 1)], q = s.p[i];
    ctx2d.lineWidth = widthOf(a, q);
    ctx2d.beginPath();
    if (a[0] === q[0] && a[1] === q[1]) { ctx2d.arc(q[0], q[1], ctx2d.lineWidth / 2, 0, Math.PI * 2); ctx2d.fill(); }
    else { ctx2d.moveTo(a[0], a[1]); ctx2d.lineTo(q[0], q[1]); ctx2d.stroke(); }
  }
}
const ZOOM_MIN = 0.25, ZOOM_MAX = 4;

/** Convert v0.1 ink (points relative to the sheet width) to world pixels. */
export function normalizeInk(ink) {
  if (!ink || !Array.isArray(ink.strokes)) return [];
  if (ink.v === 2) return ink.strokes;
  return ink.strokes.map(s => ({ c: s.c || 'auto', p: (s.p || []).map(([x, y, pr]) => [x * PAGE_WIDTH, y * PAGE_WIDTH, pr ?? 0.5]) }));
}

/** Content bounds (page rect + ink + images) in world px. */
function contentBounds(page, strokes, images) {
  // Endless sheets have no page rectangle: crop to what was drawn.
  const empty = !strokes.length && !images.length;
  let l = 0, t = 0, r = page.width, b = page.height;
  if (page.endless && !empty) { l = Infinity; t = Infinity; r = -Infinity; b = -Infinity; }
  for (const s of strokes) { const sb = strokeBounds(s); l = Math.min(l, sb.l); t = Math.min(t, sb.t); r = Math.max(r, sb.r); b = Math.max(b, sb.btm); }
  for (const im of images) { l = Math.min(l, im.x); t = Math.min(t, im.y); r = Math.max(r, im.x + im.w); b = Math.max(b, im.y + im.h); }
  return { l: l - 24, t: t - 24, r: r + 24, b: b + 24 };
}

function loadImage(src) {
  return new Promise((resolve, reject) => { const img = new Image(); img.onload = () => resolve(img); img.onerror = () => reject(new Error('Image could not be loaded.')); img.src = src; });
}
function drawImageObject(ctx2d, img, im, inverted) {
  if (inverted) { ctx2d.save(); ctx2d.filter = 'invert(1) hue-rotate(180deg)'; ctx2d.drawImage(img, im.x, im.y, im.w, im.h); ctx2d.restore(); }
  else ctx2d.drawImage(img, im.x, im.y, im.w, im.h);
}
const imageInverted = (im, theme) => (im.kind === 'figure' ? (theme === 'dark') !== !!im.inv : !!im.inv);

/**
 * Export the sheet (always light theme) as JPEG for grading: crops the union of
 * the page and all visible ink/images, scaled to at most 2000 px per side.
 */
export async function exportSheet({ page, strokes, images, imageSrc, maxSide = 2000, minScale = 1.8 }) {
  const box = contentBounds(page, strokes, images);
  const w = box.r - box.l, h = box.b - box.t;
  const scale = Math.min(minScale, maxSide / w, maxSide / h);
  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.round(w * scale)); canvas.height = Math.max(1, Math.round(h * scale));
  const c = canvas.getContext('2d');
  c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height);
  if (!page.endless) {
    const pageCanvas = document.createElement('canvas');
    pageCanvas.width = Math.round(page.width * scale); pageCanvas.height = Math.round(page.height * scale);
    await page.draw(pageCanvas.getContext('2d'), pageCanvas.width, pageCanvas.height, 'light');
    c.drawImage(pageCanvas, (0 - box.l) * scale, (0 - box.t) * scale);
  }
  c.setTransform(scale, 0, 0, scale, -box.l * scale, -box.t * scale);
  for (const im of images) { try { drawImageObject(c, await loadImage(await imageSrc(im)), im, imageInverted(im, 'light')); } catch { /* skip broken image */ } }
  for (const s of strokes) paintStroke(c, s, 'light');
  return canvas.toDataURL('image/jpeg', 0.82);
}

/**
 * Mount an interactive sheet.
 * opts: { ui, page: {width,height,draw(ctx,w,h,theme)}, strokes, images, tools, readOnly, signal,
 *         imageSrc(im) -> Promise<dataUrl>, storeImage(dataUrl) -> Promise<{file}>,
 *         figure: () => Promise<{dataUrl,width,height}> | null, autoFigure: boolean,
 *         onChange({strokes, images}), onTheme(theme), onFigureInserted() }
 */
export function mountSheet(host, opts) {
  const { ui, page, tools, readOnly, signal } = opts;
  let doc = { strokes: (opts.strokes || []).slice(), images: (opts.images || []).slice() };
  const history = [];
  let selected = null; // image id
  const root = document.createElement('div'); root.className = page.endless ? 'et-pad et-pad-endless' : 'et-pad';
  const viewport = document.createElement('div'); viewport.className = 'et-pad-viewport'; viewport.tabIndex = -1;
  viewport.setAttribute('role', 'group'); viewport.setAttribute('aria-label', 'Drawing sheet');
  const bg = document.createElement('canvas'); bg.className = 'et-pad-bg';
  const imgLayer = document.createElement('div'); imgLayer.className = 'et-pad-images';
  const ink = document.createElement('canvas'); ink.className = 'et-pad-ink';
  const selection = document.createElement('div'); selection.className = 'et-pad-selection'; selection.hidden = true;
  for (const corner of ['nw', 'ne', 'sw', 'se']) { const h = document.createElement('div'); h.className = 'et-pad-handle'; h.dataset.corner = corner; selection.append(h); }
  const toolbar = document.createElement('div'); toolbar.className = 'et-pad-tools'; toolbar.setAttribute('role', 'group');
  const notice = document.createElement('div'); notice.className = 'et-pad-notice'; notice.hidden = true;
  const fileInput = document.createElement('input'); fileInput.type = 'file'; fileInput.accept = 'image/*'; fileInput.hidden = true;
  viewport.append(bg, imgLayer, ink, selection, notice);
  root.append(viewport, toolbar, fileInput);
  host.append(root);

  let pan = { x: 0, y: 16 }, panInit = false, vw = 0, vh = 0, dpr = 1, bgPainted = false, bgScale = 0;
  let zoom = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, tools.zoom || 1));
  let gesture = null; // {kind:'pen'|'eraser'|'pan'|'move'|'resize', ...}
  const imageEls = new Map(); // id -> {el, src}
  const srcCache = new Map(); // file -> dataUrl

  // ----- buttons -----
  const buttons = [];
  const toolButton = (label, onClick, svg, key, title = label) => {
    const slot = document.createElement('span'); slot.dataset.tool = key || label; toolbar.append(slot);
    const handle = ui.mountButton(slot, { label, title, onClick, variant: 'outline', size: svg ? 'icon-sm' : 'sm', ...(svg ? { icon: svg, iconOnly: true } : {}) }, { signal });
    buttons.push(handle); return handle;
  };
  const setTool = tool => { tools.tool = tool; if (tool !== 'select') select(null); renderChrome(); };
  let penBtn, eraserBtn, handBtn, moveBtn, undoBtn, clearBtn, invertBtn, themeBtn, figureBtn;
  const swatchButtons = [];
  if (!readOnly) {
    penBtn = toolButton('Pen', () => setTool('pen'), ICONS.pen, 'pen');
    eraserBtn = toolButton('Eraser', () => setTool('eraser'), ICONS.eraser, 'eraser');
    handBtn = toolButton('Hand', () => setTool('hand'), ICONS.hand, 'hand');
    moveBtn = toolButton('Move image', () => setTool('select'), ICONS.move, 'move');
    undoBtn = toolButton('Undo', () => { undo(); viewport.focus({ preventScroll: true }); }, ICONS.undo, 'undo');
    clearBtn = toolButton('Clear', () => { clear(); viewport.focus({ preventScroll: true }); }, null, 'clear');
    toolButton('Insert image', () => fileInput.click(), ICONS.image, 'image');
    if (opts.figure) figureBtn = toolButton('Insert task figure', () => { void insertFigure(); }, ICONS.figure, 'figure');
    invertBtn = toolButton('Invert image', () => invertImage(), ICONS.invert, 'invert');
    const swatches = document.createElement('span'); swatches.className = 'et-pad-swatches'; swatches.setAttribute('role', 'radiogroup'); swatches.setAttribute('aria-label', 'Pen colour');
    for (const [label, value] of SWATCHES) {
      const b = document.createElement('button'); b.type = 'button'; b.className = 'et-pad-swatch'; b.dataset.color = value; b.title = label === 'Auto' ? 'Auto (theme colour)' : label;
      b.setAttribute('role', 'radio'); b.setAttribute('aria-label', label);
      if (value !== 'auto') b.style.setProperty('--swatch', value);
      b.addEventListener('click', () => { tools.color = value; setTool('pen'); }, { signal });
      swatches.append(b); swatchButtons.push(b);
    }
    toolbar.append(swatches);
  }
  toolButton('−', () => zoomBy(1 / 1.25), null, 'zoom-out', 'Zoom out');
  const zoomBtn = toolButton(`${Math.round(zoom * 100)}%`, () => setZoom(1), null, 'zoom-reset', 'Reset zoom to 100%');
  toolButton('+', () => zoomBy(1.25), null, 'zoom-in', 'Zoom in');
  themeBtn = toolButton(tools.theme === 'dark' ? 'Light sheet' : 'Dark sheet', () => { tools.theme = tools.theme === 'dark' ? 'light' : 'dark'; opts.onTheme?.(tools.theme); if (!page.endless) paintBackground(); renderImages(); renderInk(); renderChrome(); }, tools.theme === 'dark' ? ICONS.sun : ICONS.moon, 'theme');

  function renderChrome() {
    const variant = t => (tools.tool === t ? 'secondary' : 'outline');
    penBtn?.update({ variant: variant('pen') }); eraserBtn?.update({ variant: variant('eraser') });
    handBtn?.update({ variant: variant('hand') }); moveBtn?.update({ variant: variant('select'), disabled: !doc.images.length && tools.tool !== 'select' });
    undoBtn?.update({ disabled: !history.length }); clearBtn?.update({ disabled: !doc.strokes.length && !doc.images.length });
    invertBtn?.update({ disabled: !doc.images.length });
    themeBtn.update({ label: tools.theme === 'dark' ? 'Light sheet' : 'Dark sheet', title: tools.theme === 'dark' ? 'Light sheet' : 'Dark sheet', icon: tools.theme === 'dark' ? ICONS.sun : ICONS.moon });
    zoomBtn.update({ label: `${Math.round(zoom * 100)}%` });
    for (const b of swatchButtons) b.setAttribute('aria-checked', String(tools.tool === 'pen' && tools.color === b.dataset.color));
    root.dataset.theme = tools.theme;
    ink.style.cursor = gesture?.kind === 'pan' ? 'grabbing' : tools.tool === 'hand' ? 'grab' : tools.tool === 'select' ? 'default' : 'crosshair';
    if (readOnly) ink.style.cursor = gesture?.kind === 'pan' ? 'grabbing' : 'grab';
  }

  // ----- history -----
  const commit = next => { history.push(doc); if (history.length > 300) history.shift(); doc = next; afterChange(); };
  // A finished pen stroke is already on screen: skip the full redraw.
  function commitStroke(stroke) {
    history.push(doc); if (history.length > 300) history.shift();
    doc = { strokes: [...doc.strokes, stroke], images: doc.images };
    renderChrome(); opts.onChange?.(doc);
  }
  function afterChange() {
    if (selected && !doc.images.some(i => i.id === selected)) selected = null;
    renderImages(); renderInk(); renderChrome(); opts.onChange?.(doc);
  }
  function undo() { if (readOnly || gesture || !history.length) return; doc = history.pop(); afterChange(); }
  function clear() { if (readOnly || gesture || (!doc.strokes.length && !doc.images.length)) return; commit({ strokes: [], images: [] }); }

  // ----- layout / painting -----
  async function paintBackground() {
    // Render the page sharp for the current zoom, capped to keep memory sane.
    const scale = Math.min(dpr * Math.max(1, zoom), 6000 / page.width, 8000 / page.height);
    bgScale = scale;
    const w = Math.round(page.width * scale), h = Math.round(page.height * scale);
    const off = document.createElement('canvas'); off.width = w; off.height = h;
    try {
      await page.draw(off.getContext('2d'), w, h, tools.theme);
      if (signal.aborted || bgScale !== scale) return;
      bg.width = w; bg.height = h; bg.style.width = `${page.width}px`; bg.style.height = `${page.height}px`;
      bg.getContext('2d').drawImage(off, 0, 0);
    } catch (error) { showNotice(`Page could not be loaded: ${error.message}`); }
    bg.classList.toggle('et-pad-bg-invert', tools.theme === 'dark' && !!page.invertInDark);
  }
  function placeLayers() {
    const t = `translate(${pan.x}px, ${pan.y}px) scale(${zoom})`;
    bg.style.transform = t; imgLayer.style.transform = t;
    placeSelection();
  }
  const inkTransform = c => c.setTransform(dpr * zoom, 0, 0, dpr * zoom, pan.x * dpr, pan.y * dpr);
  /** Redraw the ink layer, or only the given device-pixel rectangles. */
  function renderInk(clips) {
    const c = ink.getContext('2d');
    c.setTransform(1, 0, 0, 1, 0, 0);
    let left = -pan.x / zoom, top = -pan.y / zoom, right = left + vw / zoom, bottom = top + vh / zoom;
    if (clips) {
      clips = clips.map(r => ({ x: Math.max(0, Math.floor(r.x)), y: Math.max(0, Math.floor(r.y)), w: Math.ceil(r.w) + 1, h: Math.ceil(r.h) + 1 }));
      c.save(); c.beginPath();
      for (const r of clips) { c.rect(r.x, r.y, r.w, r.h); c.clearRect(r.x, r.y, r.w, r.h); }
      c.clip();
      const toWorld = (x, y) => [(x / dpr - pan.x) / zoom, (y / dpr - pan.y) / zoom];
      const lt = toWorld(Math.min(...clips.map(r => r.x)), Math.min(...clips.map(r => r.y)));
      const rb = toWorld(Math.max(...clips.map(r => r.x + r.w)), Math.max(...clips.map(r => r.y + r.h)));
      left = Math.max(left, lt[0]); top = Math.max(top, lt[1]); right = Math.min(right, rb[0]); bottom = Math.min(bottom, rb[1]);
    } else c.clearRect(0, 0, ink.width, ink.height);
    inkTransform(c);
    for (const s of doc.strokes) {
      const b = strokeBounds(s);
      if (b.r < left || b.l > right || b.btm < top || b.t > bottom) continue;
      if (gesture?.kind === 'eraser' && gesture.hits.has(s)) continue;
      paintStroke(c, s, tools.theme);
    }
    if (gesture?.kind === 'pen') { paintSegments(c, gesture.stroke, tools.theme, 0); gesture.drawn = gesture.stroke.p.length; }
    if (clips) c.restore();
  }
  /** Device-pixel rectangle covering a world-space box. */
  const deviceRect = b => ({ x: (b.l * zoom + pan.x) * dpr - 2, y: (b.t * zoom + pan.y) * dpr - 2, w: (b.r - b.l) * zoom * dpr + 4, h: (b.btm - b.t) * zoom * dpr + 4 });
  /** Move the view; the ink layer is redrawn once per frame (Path2D runs keep that cheap). */
  function panTo(x, y) {
    pan = { x: Math.round(x * dpr) / dpr, y: Math.round(y * dpr) / dpr };
    placeLayers(); scheduleInk();
  }
  let inkPending = false;
  function scheduleInk() {
    if (inkPending) return;
    inkPending = true;
    requestAnimationFrame(() => { inkPending = false; if (!signal.aborted) renderInk(); });
  }
  let bgTimer = null;
  function setZoom(z, cx = vw / 2, cy = vh / 2) {
    z = Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, Math.round(z * 100) / 100));
    if (z === zoom || !vw) return;
    const wx = (cx - pan.x) / zoom, wy = (cy - pan.y) / zoom;
    zoom = z; tools.zoom = z;
    pan = { x: Math.round((cx - wx * z) * dpr) / dpr, y: Math.round((cy - wy * z) * dpr) / dpr };
    placeLayers(); scheduleInk(); renderChrome();
    // Sharp page render once the zoom gesture settles.
    clearTimeout(bgTimer);
    bgTimer = setTimeout(() => { if (!signal.aborted && !page.endless && Math.abs(bgScale - Math.min(dpr * Math.max(1, zoom), 6000 / page.width, 8000 / page.height)) > 0.01) void paintBackground(); }, 180);
  }
  const zoomBy = (f, cx, cy) => setZoom(zoom * f, cx, cy);
  let lastBox = null;
  function layout() {
    const w = viewport.clientWidth, h = viewport.clientHeight;
    if (!w || !h) return;
    const nextDpr = Math.min(window.devicePixelRatio || 1, 2);
    const sizeChanged = w !== vw || h !== vh || nextDpr !== dpr;
    const dprChanged = nextDpr !== dpr;
    vw = w; vh = h; dpr = nextDpr;
    // Keep the drawing where it is on screen when the sheet grows or shrinks on the left
    // (e.g. task column hidden/shown): shift the pan by how far the viewport edge moved.
    const box = viewport.getBoundingClientRect();
    if (panInit && sizeChanged && lastBox) pan = { x: Math.round((pan.x + lastBox.left - box.left) * dpr) / dpr, y: pan.y };
    lastBox = { left: box.left };
    if (!panInit) {
      panInit = true;
      // Blank sheets start fitted to the available width.
      if (opts.fitWidth) zoom = Math.min(1.5, Math.max(0.5, Math.floor((vw - 24) / page.width * 100) / 100));
      pan = { x: Math.max(12, Math.round((vw - page.width * zoom) / 2)), y: 60 };
      renderChrome();
    }
    if (sizeChanged) { ink.width = Math.round(w * dpr); ink.height = Math.round(h * dpr); ink.style.width = `${w}px`; ink.style.height = `${h}px`; }
    if (!page.endless && (dprChanged || !bgPainted)) { bgPainted = true; void paintBackground(); }
    placeLayers(); renderInk();
  }
  const resize = new ResizeObserver(() => layout());
  resize.observe(viewport);
  signal.addEventListener('abort', () => resize.disconnect(), { once: true });

  // ----- images -----
  async function srcFor(im) {
    if (im.src) return im.src;
    if (!srcCache.has(im.file)) srcCache.set(im.file, opts.imageSrc(im));
    return srcCache.get(im.file);
  }
  function renderImages() {
    const ids = new Set(doc.images.map(i => i.id));
    for (const [id, entry] of imageEls) if (!ids.has(id)) { entry.el.remove(); imageEls.delete(id); }
    doc.images.forEach((im, index) => {
      let entry = imageEls.get(im.id);
      if (!entry) {
        const el = document.createElement('img'); el.className = 'et-pad-image'; el.draggable = false; el.alt = '';
        entry = { el }; imageEls.set(im.id, entry);
        void srcFor(im).then(src => { if (!signal.aborted) el.src = src; }).catch(() => el.classList.add('et-pad-image-broken'));
      }
      const el = entry.el;
      el.style.left = `${im.x}px`; el.style.top = `${im.y}px`; el.style.width = `${im.w}px`; el.style.height = `${im.h}px`; el.style.zIndex = String(index);
      el.classList.toggle('et-pad-image-invert', imageInverted(im, tools.theme));
      if (el.parentElement !== imgLayer || imgLayer.children[index] !== el) imgLayer.insertBefore(el, imgLayer.children[index] || null);
    });
    placeSelection();
  }
  function select(id) { selected = id; placeSelection(); }
  function placeSelection() {
    const im = selected && doc.images.find(i => i.id === selected);
    selection.hidden = !im || readOnly;
    if (!im) return;
    selection.style.left = `${im.x * zoom + pan.x}px`; selection.style.top = `${im.y * zoom + pan.y}px`;
    selection.style.width = `${im.w * zoom}px`; selection.style.height = `${im.h * zoom}px`;
  }
  function showNotice(text, ms = 4000) {
    notice.textContent = text; notice.hidden = false;
    clearTimeout(showNotice.t); showNotice.t = setTimeout(() => { notice.hidden = true; }, ms);
  }
  async function readAsImage(file) {
    const url = URL.createObjectURL(file);
    try { return await loadImage(url); } catch { throw new Error(`${file.name || 'Image'} cannot be read (please export HEIC as JPEG).`); }
    finally { setTimeout(() => URL.revokeObjectURL(url), 1000); }
  }
  async function addImage(source, { kind = 'image', inv = false } = {}) {
    // source: HTMLImageElement; stored downscaled to <= 2000 px.
    const scale = Math.min(1, 2000 / Math.max(source.naturalWidth, source.naturalHeight));
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(source.naturalWidth * scale)); canvas.height = Math.max(1, Math.round(source.naturalHeight * scale));
    const c = canvas.getContext('2d');
    if (kind === 'figure') { c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height); }
    c.drawImage(source, 0, 0, canvas.width, canvas.height);
    const dataUrl = kind === 'figure' ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.86);
    const stored = await opts.storeImage(dataUrl);
    srcCache.set(stored.file, Promise.resolve(dataUrl));
    // Fit at most 720 x 70% of the view; screenshots at on-screen size.
    const natW = source.naturalWidth / (window.devicePixelRatio || 1), natH = source.naturalHeight / (window.devicePixelRatio || 1);
    const fit = Math.min(1, 720 / natW, (vh / zoom * 0.7) / natH);
    const w = Math.max(24, natW * fit), h = Math.max(24, natH * fit);
    const cx = (-pan.x + vw / 2) / zoom, cy = (-pan.y + vh / 2) / zoom;
    // Task figures go to the top of the sheet, other images into the visible center.
    const x = kind === 'figure' ? (page.width - w) / 2 : cx - w / 2, y = kind === 'figure' ? 24 : cy - h / 2;
    const im = { id: Math.random().toString(36).slice(2, 10), file: stored.file, kind, inv, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) };
    commit({ strokes: doc.strokes, images: [...doc.images, im] });
    tools.tool = 'select'; select(im.id); renderChrome();
    return im;
  }
  async function addFiles(files) {
    for (const file of files) {
      if (!file.type.startsWith('image/') && !/\.(jpe?g|png|webp|gif|heic)$/i.test(file.name || '')) continue;
      try { await addImage(await readAsImage(file)); } catch (error) { showNotice(error.message); }
    }
  }
  async function insertFigure(auto = false) {
    try {
      const fig = await opts.figure();
      if (!fig || signal.aborted) return;
      const img = await loadImage(fig.dataUrl);
      await addImage(img, { kind: 'figure' });
      if (auto) { tools.tool = 'pen'; select(null); renderChrome(); }
      opts.onFigureInserted?.();
    } catch (error) { showNotice(error.message); }
  }
  function invertImage() {
    if (readOnly || !doc.images.length) return;
    const target = doc.images.find(i => i.id === selected) || doc.images[doc.images.length - 1];
    commit({ strokes: doc.strokes, images: doc.images.map(i => (i === target ? { ...i, inv: !i.inv } : i)) });
  }
  if (!readOnly) {
    fileInput.addEventListener('change', () => { void addFiles([...fileInput.files]); fileInput.value = ''; }, { signal });
    viewport.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); e.stopPropagation(); root.classList.add('et-pad-drop'); } }, { signal });
    viewport.addEventListener('dragleave', () => root.classList.remove('et-pad-drop'), { signal });
    viewport.addEventListener('drop', e => { e.preventDefault(); e.stopPropagation(); root.classList.remove('et-pad-drop'); void addFiles([...e.dataTransfer.files]); }, { signal });
    // Cmd/Ctrl+V while the pad has focus (never steals a paste from text fields).
    document.addEventListener('paste', e => {
      if (!root.contains(document.activeElement)) return;
      const files = [...(e.clipboardData?.files || [])].filter(f => f.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault(); void addFiles(files);
    }, { signal });
    viewport.addEventListener('keydown', e => {
      if ((e.key === 'Delete' || e.key === 'Backspace') && selected && !gesture) {
        e.preventDefault();
        commit({ strokes: doc.strokes, images: doc.images.filter(i => i.id !== selected) });
      }
    }, { signal });
  }

  // ----- pointer input -----
  const world = e => {
    const r = ink.getBoundingClientRect();
    return [(e.clientX - r.left - pan.x) / zoom, (e.clientY - r.top - pan.y) / zoom, e.pointerType === 'pen' && e.pressure > 0 ? +e.pressure.toFixed(3) : 0.5];
  };
  function hitImage(p) {
    for (let i = doc.images.length - 1; i >= 0; i--) { const im = doc.images[i]; if (p[0] >= im.x && p[0] <= im.x + im.w && p[1] >= im.y && p[1] <= im.y + im.h) return im; }
    return null;
  }
  function hitHandle(p) {
    const im = selected && doc.images.find(i => i.id === selected);
    if (!im) return null;
    const corners = { nw: [im.x, im.y], ne: [im.x + im.w, im.y], sw: [im.x, im.y + im.h], se: [im.x + im.w, im.y + im.h] };
    const tol = 9 / zoom;
    for (const [k, c] of Object.entries(corners)) if (Math.abs(p[0] - c[0]) <= tol && Math.abs(p[1] - c[1]) <= tol) return { im, corner: k };
    return null;
  }
  /** Mark strokes touched by the eraser path and repaint only where they were. */
  function eraseAlong(a, b) {
    const dirty = [];
    for (const s of doc.strokes) if (!gesture.hits.has(s) && touches(s, a, b)) { gesture.hits.add(s); dirty.push(deviceRect(strokeBounds(s))); }
    if (dirty.length) renderInk(dirty);
  }
  ink.addEventListener('pointerdown', e => {
    const right = e.pointerType === 'mouse' && e.button === 2;
    if (gesture || e.pointerType === 'touch' || (e.pointerType !== 'pen' && e.button !== 0 && !right)) return;
    e.preventDefault(); viewport.focus({ preventScroll: true });
    ink.setPointerCapture(e.pointerId);
    if (right || tools.tool === 'hand' || readOnly) { gesture = { kind: 'pan', id: e.pointerId, x: e.clientX, y: e.clientY, pan: { ...pan }, right }; renderChrome(); return; }
    const p = world(e);
    if (tools.tool === 'select') {
      const h = hitHandle(p);
      if (h) { gesture = { kind: 'resize', id: e.pointerId, start: doc, im: h.im, corner: h.corner }; return; }
      const im = hitImage(p);
      select(im ? im.id : null); renderChrome();
      if (im) gesture = { kind: 'move', id: e.pointerId, start: doc, im, from: p };
      return;
    }
    if (e.pointerType === 'pen' && e.pressure <= 0) return;
    const erasing = tools.tool === 'eraser' || (e.buttons & 32) !== 0;
    if (erasing) { gesture = { kind: 'eraser', id: e.pointerId, last: p, hits: new Set() }; eraseAlong(p, p); return; }
    gesture = { kind: 'pen', id: e.pointerId, stroke: { c: tools.color, p: [p] }, drawn: 0 };
    drawLivePen();
  }, { signal });
  ink.addEventListener('pointermove', e => {
    if (!gesture || gesture.id !== e.pointerId) return;
    if (gesture.kind === 'pan') {
      if (gesture.right && (e.buttons & 2) === 0) { endGesture(e); return; }
      panTo(gesture.pan.x + e.clientX - gesture.x, gesture.pan.y + e.clientY - gesture.y); return;
    }
    const p = world(e);
    if (gesture.kind === 'move') {
      const dx = p[0] - gesture.from[0], dy = p[1] - gesture.from[1], im = gesture.im;
      doc = { strokes: doc.strokes, images: gesture.start.images.map(i => (i.id === im.id ? { ...i, x: Math.round(im.x + dx), y: Math.round(im.y + dy) } : i)) };
      renderImages(); return;
    }
    if (gesture.kind === 'resize') {
      const im = gesture.im, ratio = im.w / im.h;
      const fx = gesture.corner.includes('w') ? im.x + im.w : im.x, fy = gesture.corner.includes('n') ? im.y + im.h : im.y;
      let w = Math.max(24, Math.abs(p[0] - fx)), h = w / ratio;
      if (Math.abs(p[1] - fy) * ratio > w) { h = Math.max(24 / ratio, Math.abs(p[1] - fy)); w = h * ratio; }
      const x = gesture.corner.includes('w') ? fx - w : fx, y = gesture.corner.includes('n') ? fy - h : fy;
      doc = { strokes: doc.strokes, images: gesture.start.images.map(i => (i.id === im.id ? { ...i, x: Math.round(x), y: Math.round(y), w: Math.round(w), h: Math.round(h) } : i)) };
      renderImages(); return;
    }
    const samples = e.getCoalescedEvents ? e.getCoalescedEvents() : [e];
    for (const s of samples.length ? samples : [e]) {
      const q = world(s);
      if (gesture.kind === 'eraser') { eraseAlong(gesture.last, q); gesture.last = q; }
      else if (s.pointerType === 'pen' && s.pressure <= 0) continue;
      else gesture.stroke.p.push(q);
    }
    if (gesture.kind === 'pen') drawLivePen();
  }, { signal });
  /** Draw only the new segments of the stroke being written. */
  function drawLivePen() {
    if (inkPending) return; // a full redraw is queued and will include the stroke
    const c = ink.getContext('2d');
    inkTransform(c);
    paintSegments(c, gesture.stroke, tools.theme, gesture.drawn);
    gesture.drawn = gesture.stroke.p.length;
  }
  function endGesture(e) {
    if (!gesture || (e && gesture.id !== e.pointerId)) return;
    const g = gesture; gesture = null;
    if (e && ink.hasPointerCapture(e.pointerId)) ink.releasePointerCapture(e.pointerId);
    if (g.kind === 'pen' && g.stroke.p.length) commitStroke(g.stroke);
    else if (g.kind === 'eraser' && g.hits.size) commit({ strokes: doc.strokes.filter(s => !g.hits.has(s)), images: doc.images });
    else if ((g.kind === 'move' || g.kind === 'resize') && doc !== g.start) { const next = doc; doc = g.start; commit(next); }
    else { renderInk(); renderChrome(); }
  }
  for (const name of ['pointerup', 'pointercancel', 'lostpointercapture']) ink.addEventListener(name, endGesture, { signal });
  ink.addEventListener('contextmenu', e => e.preventDefault(), { signal });
  // Trackpad two-finger scroll / mouse wheel pans; pinch (ctrl+wheel) or
  // Cmd/Ctrl+scroll zooms around the pointer.
  viewport.addEventListener('wheel', e => {
    e.preventDefault();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? vh : 1;
    if (e.ctrlKey || e.metaKey) {
      const r = viewport.getBoundingClientRect();
      zoomBy(Math.exp(-e.deltaY * unit * (e.ctrlKey && !e.metaKey ? 0.01 : 0.002)), e.clientX - r.left, e.clientY - r.top);
      return;
    }
    panTo(pan.x - e.deltaX * unit, pan.y - e.deltaY * unit);
  }, { signal, passive: false });

  renderChrome(); renderImages();
  requestAnimationFrame(() => { if (!signal.aborted) layout(); });
  if (opts.autoFigure && opts.figure && !readOnly) requestAnimationFrame(() => { if (!signal.aborted) setTimeout(() => void insertFigure(true), 50); });

  return {
    root,
    canUseShortcuts() {
      if (readOnly || gesture || signal.aborted) return false;
      const f = document.activeElement;
      return !(f instanceof HTMLElement && f.closest('input,textarea,select,[contenteditable="true"],[contenteditable=""]'));
    },
    canUndo: () => !readOnly && history.length > 0,
    undo, togglePenEraser() { setTool(tools.tool === 'pen' ? 'eraser' : 'pen'); }, selectHand() { setTool('hand'); },
    focus() { viewport.focus({ preventScroll: true }); },
    snapshot: () => doc,
  };
}
