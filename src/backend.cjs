'use strict';
// Exam Trainer backend: reads the exam folder, stores attempts, calls the
// configured model for exam generation and grading, keeps weak spots and feeds
// them to the native teacher/prober/practice agents as additive instructions.
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { randomUUID } = require('node:crypto');
const { execFile } = require('node:child_process');
const prompts = require('./prompts.cjs');

const fail = message => { throw new Error(message); };
const DEFAULT_SETTINGS = {
  root: null,
  modelOverride: null,
  thinkingOverride: null,
  feedTeaching: true,
  exportMarkdown: true,
  miniMinutes: 45,
  fullMinutes: 180,
  sheetTheme: 'light',
};
const SOLUTION_RE = /[_\- ]?(l(ö|oe|o)sung(en)?|musterl(ö|oe|o)sung(en)?|solutions?|sol)$/i;
const SCRIPT_RE = /(skript|script|vorlesung|lecture|notes)/i;
const OUTPUT_DIRS = new Set(['Results', 'Ergebnisse', 'Flashcards', 'Karteikarten']);

async function writeJsonAtomic(file, value) {
  await fsp.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  await fsp.writeFile(tmp, JSON.stringify(value), 'utf8');
  await fsp.rename(tmp, file);
}
async function readJson(file, fallback) {
  try { return JSON.parse(await fsp.readFile(file, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return fallback; throw error; }
}
const expandHome = p => (p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);
function isInside(root, target) {
  const rel = path.relative(root, target);
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}
function dataUrlToBuffer(dataUrl) {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=]+)$/.exec(String(dataUrl || ''));
  if (!match) fail('Image must be a JPEG/PNG/WebP data URL.');
  const buffer = Buffer.from(match[2], 'base64');
  if (buffer.length > 12 * 1024 * 1024) fail('Image is too large (max. 12 MB).');
  return { buffer, mimeType: match[1] };
}
const extFor = mime => (mime === 'image/png' ? 'png' : mime === 'image/webp' ? 'webp' : 'jpg');
const mimeForExt = ext => ({ png: 'image/png', webp: 'image/webp' }[ext] || 'image/jpeg');
const safeId = id => { if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(id)) fail('Invalid ID.'); return id; };
const textOf = message => (message.content || []).filter(b => b.type === 'text').map(b => b.text).join('');
function extractJson(text) {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = fenced ? fenced[1] : text;
  const start = body.indexOf('{'), end = body.lastIndexOf('}');
  if (start < 0 || end <= start) fail('The reply contained no JSON object.');
  return JSON.parse(body.slice(start, end + 1));
}
const today = () => new Date().toISOString().slice(0, 10);

exports.activate = function activate(ctx) {
  const dataDir = ctx.dataDirectory;
  const settingsFile = path.join(dataDir, 'settings.json');
  const resetsFile = path.join(dataDir, 'weak-resets.json');
  const prefsFile = path.join(dataDir, 'exam-prefs.json');
  const cardedFile = path.join(dataDir, 'carded.json');
  const notesFile = path.join(dataDir, 'subject-notes.json');
  const timingsFile = path.join(dataDir, 'timings.json');
  const logsDir = path.join(dataDir, 'logs');
  // Mistracker's store, read only: <data>/plugins/mistracker/data/mistracker.json
  const mistrackerFile = path.resolve(dataDir, '..', '..', 'mistracker', 'data', 'mistracker.json');
  const attemptsDir = path.join(dataDir, 'attempts');
  let settings = { ...DEFAULT_SETTINGS };
  let weak = {};
  let unregisterInstructions = null;
  const running = new Map(); // attemptId -> AbortController
  const alive = () => { if (ctx.signal.aborted) fail('The plugin was disabled.'); };
  const emit = (topic, data) => { try { if (!ctx.signal.aborted) ctx.events.emit(topic, data); } catch { /* live hint only */ } };

  // ---------- settings / folder ----------
  const rootDir = () => (settings.root ? path.resolve(expandHome(settings.root)) : null);
  function resolveRel(rel) {
    if (typeof rel !== 'string' || !rel) fail('Path is missing.');
    const root = rootDir();
    if (!root) fail('No exam folder is set. Choose one in the Exam Trainer settings.');
    const full = path.resolve(root, rel);
    if (!isInside(root, full)) fail('Path is outside the exam folder.');
    return full;
  }
  async function listPdfs(dir, depth = 0, out = []) {
    let entries = [];
    try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { return out; }
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const full = path.join(dir, entry.name);
      let isDir = entry.isDirectory(), isFile = entry.isFile();
      if (entry.isSymbolicLink()) { try { const st = await fsp.stat(full); isDir = st.isDirectory(); isFile = st.isFile(); } catch { continue; } }
      if (isDir && depth < 2 && !OUTPUT_DIRS.has(entry.name)) await listPdfs(full, depth + 1, out);
      else if (isFile && /\.pdf$/i.test(entry.name)) out.push(full);
    }
    return out;
  }
  async function scanSubjects() {
    const root = rootDir();
    if (!root) return { rootSet: false, rootExists: false, subjects: [] };
    let entries;
    try { entries = await fsp.readdir(root, { withFileTypes: true }); }
    catch { return { rootSet: true, rootExists: false, subjects: [] }; }
    const subjects = [];
    for (const entry of entries) {
      if (entry.name.startsWith('.')) continue;
      const dir = path.join(root, entry.name);
      let isDir = entry.isDirectory();
      if (entry.isSymbolicLink()) { try { isDir = (await fsp.stat(dir)).isDirectory(); } catch { continue; } }
      if (!isDir) continue;
      const pdfs = await listPdfs(dir);
      const exams = [], solutions = [], scripts = [];
      for (const file of pdfs) {
        const base = path.basename(file, path.extname(file)).normalize('NFC');
        const rel = path.relative(root, file);
        if (SOLUTION_RE.test(base)) solutions.push({ rel, key: base.replace(SOLUTION_RE, '').trim().toLowerCase(), dir: path.dirname(file) });
        else if (SCRIPT_RE.test(base)) scripts.push({ path: rel, name: path.basename(file) });
        else exams.push({ rel, base, dir: path.dirname(file) });
      }
      const examList = exams.map(exam => {
        const key = exam.base.trim().toLowerCase();
        const solution = solutions.find(s => s.key === key && s.dir === exam.dir) || solutions.find(s => s.key === key);
        return { path: exam.rel, name: exam.base, solutionPath: solution ? solution.rel : null };
      }).sort((a, b) => b.name.localeCompare(a.name));
      subjects.push({ name: entry.name, exams: examList, scripts: scripts.sort((a, b) => a.name.localeCompare(b.name)) });
    }
    subjects.sort((a, b) => a.name.localeCompare(b.name));
    return { rootSet: true, rootExists: true, subjects };
  }
  function validateSettings(patch) {
    if (!patch || typeof patch !== 'object') fail('Invalid settings.');
    const next = { ...settings };
    if ('root' in patch) {
      if (patch.root !== null && typeof patch.root !== 'string') fail('Invalid folder path.');
      next.root = patch.root && patch.root.trim() ? patch.root.trim() : null;
    }
    if ('sheetTheme' in patch) { if (!['light', 'dark'].includes(patch.sheetTheme)) fail('Invalid sheet theme.'); next.sheetTheme = patch.sheetTheme; }
    if ('feedTeaching' in patch) next.feedTeaching = !!patch.feedTeaching;
    if ('exportMarkdown' in patch) next.exportMarkdown = !!patch.exportMarkdown;
    for (const key of ['miniMinutes', 'fullMinutes']) if (key in patch) {
      const n = Number(patch[key]); if (!Number.isInteger(n) || n < 5 || n > 600) fail('Duration must be between 5 and 600 minutes.'); next[key] = n;
    }
    if ('modelOverride' in patch) {
      const m = patch.modelOverride;
      if (m !== null && !(m && typeof m.provider === 'string' && typeof m.id === 'string')) fail('Invalid model.');
      next.modelOverride = m ? { provider: m.provider, id: m.id } : null;
    }
    if ('thinkingOverride' in patch) {
      if (patch.thinkingOverride !== null && typeof patch.thinkingOverride !== 'string') fail('Invalid thinking level.');
      next.thinkingOverride = patch.thinkingOverride;
    }
    return next;
  }

  // ---------- model ----------
  async function resolveModel() {
    const catalog = await ctx.inference.catalog(); alive();
    const pin = settings.modelOverride ? { model: settings.modelOverride, thinkingLevel: undefined } : catalog.slots && catalog.slots.strong;
    if (!pin || !pin.model) fail('No model: set up the Strong slot or choose a model in the Exam Trainer settings.');
    const entry = catalog.models.find(m => m.provider === pin.model.provider && m.id === pin.model.id);
    if (!entry) fail('The selected model is not available.');
    let thinkingLevel = settings.thinkingOverride || pin.thinkingLevel;
    if (thinkingLevel && entry.supportedLevels && !entry.supportedLevels.includes(thinkingLevel)) thinkingLevel = undefined;
    return { ...pin.model, ...(thinkingLevel ? { thinkingLevel } : {}) };
  }
  // Progress of running model calls (for the loading bar): phase, start time, estimate from past runs.
  const progressLive = new Map(); // attemptId -> { phase, key, startedAt, estimateMs, estimateKnown, writing }
  const DEFAULT_MS = { 'generation-mini': 3 * 60000, 'generation-full': 7 * 60000, grading: 4 * 60000 };
  async function estimateFor(key) {
    const t = await readJson(timingsFile, {});
    const list = Array.isArray(t[key]) ? t[key].filter(n => Number.isFinite(n) && n > 0) : [];
    if (!list.length) return { ms: DEFAULT_MS[key] || 4 * 60000, known: false };
    const sorted = [...list].sort((x, y) => x - y);
    return { ms: sorted[Math.floor(sorted.length / 2)], known: true };
  }
  // Estimates are learned per subject and size ("generation-mini|Physics"), falling back to all subjects.
  // Thinking time (until the first text) and writing time are learned separately.
  async function estimateChain(keys, prefix) {
    for (const k of keys) { const e = await estimateFor(prefix + k); if (e.known) return e; }
    return { ms: null, known: false };
  }
  async function progressStart(id, phase, key, subject) {
    const keys = subject ? [`${key}|${subject}`, key] : [key];
    const total = await estimateFor(keys[0]).then(e => (e.known ? e : estimateFor(key)));
    const think = await estimateChain(keys, 'think-'), write = await estimateChain(keys, 'write-');
    const chars = await estimateChain(keys, 'chars-');
    const thinkMs = think.known ? think.ms : Math.round(total.ms * 0.5);
    const writeMs = write.known ? write.ms : Math.max(10000, total.ms - thinkMs);
    const p = { phase, key, keys, startedAt: Date.now(), estimateMs: thinkMs + writeMs, estimateKnown: total.known, thinkMs, writeMs, thinking: false, writing: false, writeStartedAt: null, chars: 0, expectedChars: chars.known ? chars.ms : null, items: 0, tail: '', timer: null, retry: false };
    progressLive.set(id, p); emit('progress', publicProgress(id, p));
  }
  function progressThinking(id) {
    const p = progressLive.get(id); if (!p || p.thinking) return;
    p.thinking = true; emit('progress', publicProgress(id, p));
  }
  const publicProgress = (id, p) => ({ id, phase: p.phase, key: p.key, startedAt: p.startedAt, estimateMs: p.estimateMs, estimateKnown: p.estimateKnown, thinkMs: p.thinkMs, writeMs: p.writeMs, thinking: p.thinking, writing: p.writing, writeStartedAt: p.writeStartedAt, chars: p.chars, expectedChars: p.expectedChars, items: p.items, retry: p.retry, firstChars: p.firstChars || null, retryStartedAt: p.retryStartedAt || null, retryReason: p.retryReason || null });
  function progressWriting(id) {
    const p = progressLive.get(id); if (!p || p.writing) return;
    p.writing = true; p.writeStartedAt = Date.now(); emit('progress', publicProgress(id, p));
  }
  // Live reading of the answer stream: characters written and finished items (tasks or graded sub-tasks).
  function progressText(id, delta, attemptNo) {
    const p = progressLive.get(id); if (!p) return;
    if (attemptNo > 0 && !p.retry) { p.retry = true; p.firstChars = p.chars; p.chars = 0; p.items = 0; p.tail = ''; p.retryStartedAt = Date.now(); emit('progress', publicProgress(id, p)); }
    if (!p.writing) { p.writing = true; p.writeStartedAt = Date.now(); emit('progress', publicProgress(id, p)); }
    p.chars += delta.length;
    const marker = p.phase === 'generation' ? '"statement"' : '"status"';
    const scan = p.tail + delta;
    p.items += scan.split(marker).length - 1;
    p.tail = scan.slice(-(marker.length - 1));
    if (!p.timer) p.timer = setTimeout(() => { p.timer = null; if (progressLive.get(id) === p) emit('progress', publicProgress(id, p)); }, 500);
  }
  async function progressEnd(id, ok) {
    const p = progressLive.get(id); if (!p) return;
    progressLive.delete(id); if (p.timer) clearTimeout(p.timer);
    if (!ok) return;
    try {
      const t = await readJson(timingsFile, {});
      const now = Date.now(), push = (k, v) => { t[k] = [...(Array.isArray(t[k]) ? t[k] : []), v].slice(-8); };
      for (const k of p.keys || [p.key]) {
        push(k, now - p.startedAt);
        if (p.writeStartedAt && !p.retry) { push(`think-${k}`, p.writeStartedAt - p.startedAt); push(`write-${k}`, now - p.writeStartedAt); }
        if (p.chars > 200 && !p.retry) push(`chars-${k}`, p.chars);
      }
      await writeJsonAtomic(timingsFile, t);
    } catch { /* estimate only */ }
  }
  async function askJson({ system, content, signal, validate, attemptId }) {
    const model = await resolveModel();
    const messages = [{ role: 'user', content, timestamp: Date.now() }];
    let lastError;
    // Debug log per run (data/logs/), so a slow or failed run can be looked at afterwards.
    const live = attemptId ? progressLive.get(attemptId) : null;
    const parts = Array.isArray(content) ? content : [{ type: 'text', text: String(content) }];
    const log = attemptId ? {
      attemptId, phase: live && live.phase, key: live && live.key, model: model && `${model.provider}/${model.id}`,
      startedAt: new Date().toISOString(), estimateMs: live && live.estimateMs, estimateKnown: live && live.estimateKnown, expectedChars: live && live.expectedChars,
      prompt: { images: parts.filter(c => c.type === 'image').length, textChars: parts.filter(c => c.type === 'text').reduce((n, c) => n + c.text.length, 0), text: parts.filter(c => c.type === 'text').map(c => c.text).join('\n\n').slice(0, 60000) },
      runs: [], result: null,
    } : null;
    const writeLog = async () => {
      if (!log) return;
      try {
        await fsp.mkdir(logsDir, { recursive: true });
        await writeJsonAtomic(path.join(logsDir, `${log.startedAt.replace(/[:.]/g, '-')}-${log.phase || 'run'}.json`), log);
        const files = (await fsp.readdir(logsDir)).filter(f => f.endsWith('.json')).sort();
        for (const f of files.slice(0, Math.max(0, files.length - 30))) await fsp.unlink(path.join(logsDir, f)).catch(() => {});
      } catch { /* debug only */ }
    };
    try {
    for (let attempt = 0; attempt < 2; attempt++) {
      const run = log ? { startedAt: Date.now() - Date.parse(log.startedAt), firstThinkingMs: null, firstTextMs: null, endMs: null, chars: 0, stopReason: null, validationError: null, reply: null } : null;
      if (run) log.runs.push(run);
      const t0 = Date.now();
      const request = { model, purpose: 'user', signal, context: { systemPrompt: system, messages }, options: { timeoutMs: 20 * 60 * 1000, maxRetries: 1 } };
      let reply;
      if (attemptId && typeof ctx.inference.stream === 'function') {
        for await (const event of ctx.inference.stream(request)) {
          if (run && event.type === 'thinking_delta' && run.firstThinkingMs == null) run.firstThinkingMs = Date.now() - t0;
          if (event.type === 'thinking_delta') progressThinking(attemptId);
          if (run && event.type === 'text_delta') { if (run.firstTextMs == null) run.firstTextMs = Date.now() - t0; run.chars += (event.delta || '').length; }
          if (event.type === 'text_delta') progressText(attemptId, event.delta || '', attempt);
          else if (event.type === 'text_start') progressWriting(attemptId);
          else if (event.type === 'done') reply = event.message;
          else if (event.type === 'error') reply = event.error;
        }
        if (!reply) fail('The model stream ended without a reply.');
      } else reply = await ctx.inference.complete(request);
      alive();
      if (run) { run.endMs = Date.now() - t0; run.stopReason = reply.stopReason || null; run.errorMessage = reply.errorMessage || null; run.reply = textOf(reply).slice(0, 200000); run.usage = reply.usage || null; }
      if (reply.stopReason === 'aborted') fail('Cancelled.');
      if (reply.stopReason === 'error') fail(reply.errorMessage || 'The model call failed.');
      const text = textOf(reply);
      try { const value = extractJson(text); validate(value); if (log) log.result = 'ok'; return value; }
      catch (error) {
        lastError = error;
        if (run) run.validationError = String(error.message || error);
        if (attemptId && attempt === 0) { const p = progressLive.get(attemptId); if (p) { p.retryReason = String(error.message || '').slice(0, 160); p.retry = true; p.firstChars = p.chars; p.chars = 0; p.items = 0; p.tail = ''; p.retryStartedAt = Date.now(); emit('progress', publicProgress(attemptId, p)); } }
        messages.push(reply, { role: 'user', content: [{ type: 'text', text: `Your reply was invalid: ${error.message}\nReply again with only the complete JSON object in the requested format.` }], timestamp: Date.now() });
      }
    }
    fail(`Unusable model reply: ${lastError && lastError.message}`);
    } catch (error) {
      if (log && !log.result) log.result = `failed: ${String(error.message || error).slice(0, 300)}`;
      throw error;
    } finally { if (log) { log.totalMs = Date.now() - Date.parse(log.startedAt); await writeLog(); } }
  }

  // ---------- sheet data ----------
  function validImages(images) {
    if (!Array.isArray(images)) fail('Invalid images.');
    return images.slice(0, 60).map(im => {
      if (!im || typeof im !== 'object') fail('Invalid image.');
      const file = path.basename(String(im.file || ''));
      if (!/^img-[A-Za-z0-9]{1,40}\.(jpg|png|webp)$/.test(file)) fail('Invalid image file.');
      const num = v => { const n = Number(v); if (!Number.isFinite(n) || Math.abs(n) > 1e6) fail('Invalid image position.'); return Math.round(n); };
      return { id: String(im.id || '').slice(0, 20), file, kind: im.kind === 'figure' ? 'figure' : 'image', inv: !!im.inv, x: num(im.x), y: num(im.y), w: Math.max(1, num(im.w)), h: Math.max(1, num(im.h)) };
    });
  }
  const hasSheetWork = item => !!((item.ink && Array.isArray(item.ink.strokes) && item.ink.strokes.length) || (item.images && item.images.length));
  const pausedTotal = (a, now = Date.now()) => (a.pausedMs || 0) + (a.pausedAt ? now - Date.parse(a.pausedAt) : 0);

  // ---------- attempts ----------
  const attemptDir = id => path.join(attemptsDir, safeId(id));
  const attemptFile = id => path.join(attemptDir(id), 'attempt.json');
  async function loadAttempt(id) { const a = await readJson(attemptFile(id), null); if (!a) fail('Attempt not found.'); return prompts.upgradeAttempt(a); }
  const locks = new Map();
  function locked(id, fn) {
    const prev = locks.get(id) || Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const tail = next.catch(() => {});
    locks.set(id, tail);
    tail.then(() => { if (locks.get(id) === tail) locks.delete(id); });
    return next;
  }
  async function saveAttempt(a) { a.updatedAt = new Date().toISOString(); await writeJsonAtomic(attemptFile(a.id), a); emit('attempt-changed', { id: a.id, status: a.status }); return a; }
  const summary = a => ({ id: a.id, title: a.title, subject: a.subject, mode: a.mode, status: a.status, createdAt: a.createdAt, startedAt: a.startedAt, submittedAt: a.submittedAt, durationMin: a.durationMin,
    counts: a.grading && a.grading.tasks ? a.grading.tasks.reduce((c, t) => { c[t.status] = (c[t.status] || 0) + 1; return c; }, {}) : null, error: a.error || null });
  async function listAttempts() {
    let ids = [];
    try { ids = await fsp.readdir(attemptsDir); } catch { return []; }
    const out = [];
    for (const id of ids) { try { const a = await readJson(path.join(attemptsDir, id, 'attempt.json'), null); if (a) out.push(summary(prompts.upgradeAttempt(a))); } catch { /* skip broken */ } }
    return out.sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
  }
  function newAttempt(base) {
    const now = new Date().toISOString();
    return { version: 1, id: randomUUID().replace(/-/g, ''), createdAt: now, updatedAt: now, startedAt: null, submittedAt: null, status: 'ready', items: [], grading: null, error: null, ...base };
  }
  function blankItem(label) { return { id: randomUUID().slice(0, 8), kind: 'sheet', label, ink: { strokes: [] }, text: '', photos: [] }; }

  // Recover attempts that were busy when the app closed.
  (async () => {
    let ids = [];
    try { ids = await fsp.readdir(attemptsDir); } catch { return; }
    for (const id of ids) {
      try {
        const a = await readJson(path.join(attemptsDir, id, 'attempt.json'), null);
        if (!a) continue;
        if (a.status === 'grading') { a.status = 'grade-failed'; a.error = 'Grading was interrupted (app closed). Please grade again.'; await saveAttempt(a); }
        if (a.status === 'generating') { a.status = 'generate-failed'; a.error = 'Exam creation was interrupted (app closed).'; await saveAttempt(a); }
      } catch { /* ignore */ }
    }
  })();

  // ---------- weak spots / teaching feedback ----------
  function weakList(subject, limit = 8) {
    const entries = Object.entries(weak[subject] || {}).map(([concept, w]) => ({ concept, ...w }));
    return entries.filter(w => w.wrong > 0 && w.wrong >= w.right)
      .sort((a, b) => (b.wrong - b.right) - (a.wrong - a.right) || String(b.last).localeCompare(String(a.last)))
      .slice(0, limit);
  }
  function instructionText() {
    const lines = [];
    for (const subject of Object.keys(weak).sort()) {
      const list = weakList(subject);
      if (!list.length) continue;
      lines.push(`Subject ${subject}:`);
      for (const w of list) lines.push(`- ${w.concept} (${w.wrong}x wrong, ${w.right}x correct, last ${w.last})${w.notes && w.notes.length ? `: ${w.notes[w.notes.length - 1]}` : ''}`);
    }
    if (!lines.length) return null;
    return [prompts.teachingHeader, ...lines].join('\n');
  }
  function refreshInstructions() {
    if (unregisterInstructions) { try { unregisterInstructions(); } catch { /* ignore */ } unregisterInstructions = null; }
    if (!settings.feedTeaching || ctx.signal.aborted) return;
    const text = instructionText();
    if (!text) return;
    try { unregisterInstructions = ctx.registerInstructions({ agents: ['prober', 'teacher', 'practice'], text }); }
    catch (error) { console.error('[exam-trainer] registerInstructions failed', error); }
  }
  // Weak spots are recomputed from all graded attempts, so re-grading never
  // double-counts. A per-subject reset time hides older attempts.
  function recomputeWeak() {
    let resets = {};
    try { resets = JSON.parse(fs.readFileSync(resetsFile, 'utf8')); } catch { resets = {}; }
    const graded = [];
    let ids = [];
    try { ids = fs.readdirSync(attemptsDir); } catch { ids = []; }
    for (const id of ids) {
      try {
        const a = prompts.upgradeAttempt(JSON.parse(fs.readFileSync(path.join(attemptsDir, id, 'attempt.json'), 'utf8')));
        if (a.status !== 'graded' || !a.grading || !Array.isArray(a.grading.tasks)) continue;
        const when = a.gradedAt || a.updatedAt || '';
        if (resets[a.subject] && when <= resets[a.subject]) continue;
        graded.push({ a, when });
      } catch { /* skip unreadable attempt */ }
    }
    graded.sort((x, y) => x.when.localeCompare(y.when));
    const next = {};
    for (const { a, when } of graded) {
      const subject = a.subject; next[subject] = next[subject] || {};
      for (const task of a.grading.tasks) {
        if (task.status === 'unanswered') continue;
        for (const raw of task.concepts || []) {
          const concept = String(raw).trim().slice(0, 80);
          if (!concept) continue;
          const key = Object.keys(next[subject]).find(k => k.toLowerCase() === concept.toLowerCase()) || concept;
          const w = next[subject][key] || { wrong: 0, right: 0, last: '', notes: [] };
          if (task.status === 'correct') w.right += 1;
          else { w.wrong += 1; if (task.errorLocation) w.notes = [...w.notes, String(task.errorLocation).slice(0, 200)].slice(-3); }
          w.last = when.slice(0, 10);
          next[subject][key] = w;
        }
      }
    }
    weak = next;
    refreshInstructions();
  }
  async function exportMarkdown(attempt) {
    if (!settings.exportMarkdown || !rootDir()) return;
    const subjectDir = path.join(rootDir(), attempt.subject);
    if (!fs.existsSync(subjectDir)) return;
    const icon = s => (s === 'correct' ? '✅' : s === 'wrong' ? '❌' : '⬜');
    const lines = [`# ${attempt.title}`, '', `- Subject: ${attempt.subject}`, `- Date: ${(attempt.submittedAt || '').slice(0, 10)}`,
      `- Mode: ${attempt.mode === 'real' ? 'Real past exam' : 'Generated exam'}${attempt.durationMin ? `, ${attempt.durationMin} min` : ', no time limit'}`];
    if (attempt.usedMinutes != null) lines.push(`- Time used: ${attempt.usedMinutes} min`);
    lines.push('', '## Summary', '', attempt.grading.summary || '', '', '## Tasks', '');
    for (const t of attempt.grading.tasks) {
      lines.push(`### ${icon(t.status)} ${t.task} – ${t.status}`);
      if (t.errorLocation) lines.push('', `**Where it went wrong:** ${t.errorLocation}`);
      if (t.explanation) lines.push('', t.explanation);
      if (t.concepts && t.concepts.length) lines.push('', `Concepts: ${t.concepts.join(', ')}`);
      lines.push('');
    }
    const name = `${(attempt.submittedAt || new Date().toISOString()).slice(0, 10)} ${attempt.title}`.replace(/[\\/:*?"<>|]/g, '-').slice(0, 120);
    await fsp.mkdir(path.join(subjectDir, 'Results'), { recursive: true });
    await fsp.writeFile(path.join(subjectDir, 'Results', `${name}.md`), lines.join('\n'), 'utf8');
    const list = weakList(attempt.subject, 30);
    const weakLines = [`# Weak spots ${attempt.subject}`, '', `Updated automatically by Exam Trainer (${today()}).`, ''];
    if (!list.length) weakLines.push('No open weak spots at the moment.');
    for (const w of list) {
      weakLines.push(`- **${w.concept}** – ${w.wrong}x wrong, ${w.right}x correct (last ${w.last})`);
      for (const n of w.notes || []) weakLines.push(`  - ${n}`);
    }
    await fsp.writeFile(path.join(subjectDir, 'Weak spots.md'), weakLines.join('\n'), 'utf8');
  }

  // ---------- generation ----------
  // Task statements of the learner's earlier generated exams in this subject, newest first.
  async function previousExams(subject, exceptId, limit = 5) {
    let ids = [];
    try { ids = await fsp.readdir(attemptsDir); } catch { return []; }
    const found = [];
    for (const aid of ids) {
      if (aid === exceptId) continue;
      try {
        const a = await readJson(path.join(attemptsDir, aid, 'attempt.json'), null);
        if (!a) continue;
        const up = prompts.upgradeAttempt(a);
        if (up.mode !== 'generated' || up.subject !== subject || !up.exam || !Array.isArray(up.exam.tasks)) continue;
        found.push({ createdAt: up.createdAt, title: up.exam.title || up.title, tasks: up.exam.tasks.map(t => `${t.number || ''}${t.title ? ` (${t.title})` : ''}: ${String(t.statement || '').replace(/\s+/g, ' ').slice(0, 700)}`) });
      } catch { /* skip broken */ }
    }
    return found.sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt))).slice(0, limit);
  }
  async function runGeneration(id, input) {
    const controller = new AbortController(); running.set(id, controller);
    const signal = AbortSignal.any([controller.signal, ctx.signal]);
    try {
      if (input.avoidPrevious) input.previousExams = await previousExams(input.subject, id);
      const content = [{ type: 'text', text: prompts.generationRequest(input) }];
      await progressStart(id, 'generation', `generation-${input.size}`, input.subject);
      const exam = await askJson({ system: prompts.generationSystem, content, signal, validate: exam => prompts.validateExam(exam, input.size), attemptId: id });
      await progressEnd(id, true);
      await locked(id, async () => {
      const a = await loadAttempt(id);
      a.exam = exam;
      a.title = `${input.subject}: ${exam.title || 'Practice exam'}`;
      a.items = exam.tasks.map((task, i) => ({ id: `t${i + 1}`, kind: 'task', label: task.number || `Task ${i + 1}`, taskIndex: i, ink: { strokes: [] }, text: '', mc: [], photos: [] }));
      a.status = 'ready'; a.error = null;
      await saveAttempt(a);
      });
    } catch (error) {
      void progressEnd(id, false);
      try { await locked(id, async () => { const a = await loadAttempt(id); a.status = 'generate-failed'; a.error = error.message; await saveAttempt(a); }); } catch { /* ignore */ }
    } finally { running.delete(id); }
  }

  // ---------- grading ----------
  async function readImage(file) {
    const buffer = await fsp.readFile(file);
    return { type: 'image', data: buffer.toString('base64'), mimeType: mimeForExt(path.extname(file).slice(1)) };
  }
  async function runGrading(id) {
    const controller = new AbortController(); running.set(id, controller);
    const signal = AbortSignal.any([controller.signal, ctx.signal]);
    try {
      const a = await loadAttempt(id);
      const dir = attemptDir(id);
      const content = [];
      const push = text => content.push({ type: 'text', text });
      if (a.mode === 'real') {
        push(prompts.gradingIntroReal(a));
        for (let i = 0; i < a.items.length; i++) {
          const item = a.items[i];
          push(`\n=== ${item.label} (${item.kind === 'page' ? "original exam page with the student's entries" : "student's extra sheet"}) ===`);
          const render = path.join(dir, 'renders', `item-${item.id}.jpg`);
          if (fs.existsSync(render)) content.push(await readImage(render));
          if (item.text && item.text.trim()) push(`Typed answers/notes for ${item.label}:\n${item.text.trim()}`);
          for (const [k, photo] of (item.photos || []).entries()) { push(`Photo ${k + 1} for ${item.label} (student's paper solution):`); content.push(await readImage(path.join(dir, 'photos', photo.file))); }
        }
        const solutionCount = a.solutionRenders || 0;
        if (solutionCount) {
          push('\n=== OFFICIAL MODEL SOLUTION ===');
          for (let i = 0; i < solutionCount; i++) { push(`Model solution page ${i + 1}:`); content.push(await readImage(path.join(dir, 'renders', `solution-${i}.jpg`))); }
        } else push('\nThere is no official model solution. Solve the tasks yourself carefully, then grade.');
      } else {
        push(prompts.gradingIntroGenerated(a));
        for (const item of a.items) {
          if (item.kind === 'task') {
            const task = a.exam.tasks[item.taskIndex];
            push(`\n=== ${item.label}: ${task.title || ''} ===\nTask statement:\n${task.statement}`);
            if (task.type === 'mc') {
              push(`Answer options:\n${task.options.map((o, k) => `${String.fromCharCode(65 + k)}) ${o}`).join('\n')}\nCorrect: ${task.correct.map(k => String.fromCharCode(65 + k)).join(', ')}\nTicked by the student: ${(item.mc || []).length ? item.mc.map(k => String.fromCharCode(65 + k)).join(', ') : 'nothing'}`);
            }
            push(`Model solution (for you only, not from the student):\n${task.solution}`);
          } else push(`\n=== ${item.label} (extra sheet) ===`);
          const render = path.join(dir, 'renders', `item-${item.id}.jpg`);
          if (fs.existsSync(render) && hasSheetWork(item)) { push(`Student's handwritten solution (${item.label}):`); content.push(await readImage(render)); }
          if (item.text && item.text.trim()) push(`Student's typed answer:\n${item.text.trim()}`);
          for (const [k, photo] of (item.photos || []).entries()) { push(`Photo ${k + 1} of the paper solution (${item.label}):`); content.push(await readImage(path.join(dir, 'photos', photo.file))); }
        }
      }
      push(prompts.gradingOutput);
      await progressStart(id, 'grading', 'grading', a.subject);
      const grading = await askJson({ system: prompts.gradingSystem, content, signal, validate: prompts.validateGrading, attemptId: id });
      await progressEnd(id, true);
      const fresh = await locked(id, async () => {
        const f = await loadAttempt(id);
        f.grading = grading; f.status = 'graded'; f.error = null; f.gradedAt = new Date().toISOString();
        return saveAttempt(f);
      });
      recomputeWeak();
      try { await exportMarkdown(fresh); } catch (error) { console.error('[exam-trainer] markdown export failed', error); }
    } catch (error) {
      void progressEnd(id, false);
      try { await locked(id, async () => { const a = await loadAttempt(id); a.status = 'grade-failed'; a.error = error.message; await saveAttempt(a); }); } catch { /* ignore */ }
    } finally { running.delete(id); }
  }

  // ---------- operations ----------
  function handle(name, handler) {
    ctx.handle(name, async (input = {}) => {
      alive();
      if (!input || typeof input !== 'object' || Array.isArray(input)) fail('Invalid input.');
      return handler(input);
    });
  }
  handle('get-state', async () => ({ settings, root: rootDir(), examPrefs: await readJson(prefsFile, {}), subjectNotes: await readJson(notesFile, {}), ...(await scanSubjects()), attempts: await listAttempts(), weak: Object.fromEntries(Object.keys(weak).map(s => [s, weakList(s, 30)])) }));
  handle('get-settings', () => settings);
  handle('get-catalog', () => ctx.inference.catalog());
  handle('save-settings', async patch => { settings = validateSettings(patch); await writeJsonAtomic(settingsFile, settings); refreshInstructions(); return settings; });
  handle('read-pdf', async ({ path: rel }) => {
    const full = resolveRel(rel);
    if (!/\.pdf$/i.test(full)) fail('Only PDF files.');
    const buffer = await fsp.readFile(full);
    if (buffer.length > 80 * 1024 * 1024) fail('PDF is larger than 80 MB.');
    return { base64: buffer.toString('base64'), name: path.basename(full) };
  });
  handle('create-real', async ({ subject, examPath, solutionPath, durationMin, pageCount, title, startPage, solutionStartPage, vizTasks }) => {
    resolveRel(examPath); if (solutionPath) resolveRel(solutionPath);
    if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 200) fail('Invalid page count.');
    const first = startPage == null ? 1 : Number(startPage);
    if (!Number.isInteger(first) || first < 1 || first > pageCount) fail(`"Tasks start on page" must be between 1 and ${pageCount}.`);
    const solFirst = solutionStartPage == null ? 1 : Number(solutionStartPage);
    if (!Number.isInteger(solFirst) || solFirst < 1 || solFirst > 200) fail('"Solution starts on page" is invalid.');
    const a = newAttempt({ mode: 'real', subject: String(subject), title: String(title || path.basename(examPath, '.pdf')), examPath, solutionPath: solutionPath || null, durationMin: durationMin ? Number(durationMin) : null, startPage: first, solutionStartPage: solFirst,
      vizTasks: (Array.isArray(vizTasks) ? vizTasks : []).map(Number).filter(n => Number.isInteger(n) && n >= 1).map(n => Math.min(8, n)).slice(0, 20) });
    a.items = Array.from({ length: pageCount - first + 1 }, (_, i) => ({ id: `p${first + i}`, kind: 'page', page: first + i, label: `Page ${first + i}`, ink: { strokes: [] }, text: '', photos: [] }));
    const prefs = await readJson(prefsFile, {});
    prefs[examPath] = { startPage: first, solutionStartPage: solFirst };
    await writeJsonAtomic(prefsFile, prefs);
    await saveAttempt(a); return a;
  });
  handle('get-progress', async ({ id }) => { const p = progressLive.get(safeId(id)); return p ? publicProgress(id, p) : null; });
  handle('create-generated', async ({ subject, size, durationMin, topics, notes, scriptText, scriptName, examTexts, solutionTexts, avoidPrevious, vizTopics }) => {
    if (!['mini', 'full'].includes(size)) fail('Size must be mini or full.');
    const input = {
      subject: String(subject), size, durationMin: durationMin ? Number(durationMin) : null, topics: String(topics || '').slice(0, 2000), notes: String(notes || '').trim().slice(0, 4000),
      avoidPrevious: avoidPrevious !== false,
      scriptName: scriptName ? String(scriptName) : null, scriptText: String(scriptText || '').slice(0, 220000),
      examTexts: (Array.isArray(examTexts) ? examTexts : []).slice(0, 4).map(e => ({ name: String(e.name), text: String(e.text).slice(0, 60000) })),
      solutionTexts: (Array.isArray(solutionTexts) ? solutionTexts : []).slice(0, 4).map(e => ({ name: String(e.name), text: String(e.text).slice(0, 40000) })),
    };
    if (!input.scriptText.trim() && !input.examTexts.length) fail('Choose at least one set of lecture notes or one past exam as a basis.');
    const allNotes = await readJson(notesFile, {});
    if ((allNotes[input.subject] || '') !== input.notes) {
      if (input.notes) allNotes[input.subject] = input.notes; else delete allNotes[input.subject];
      await writeJsonAtomic(notesFile, allNotes);
    }
    const a = newAttempt({ mode: 'generated', subject: input.subject, title: `${input.subject}: new ${size === 'mini' ? 'mini ' : ''}exam (being created …)`, durationMin: input.durationMin, size, topics: input.topics, status: 'generating',
      vizTopics: (Array.isArray(vizTopics) ? vizTopics : []).map(t => String(t).replace(/\s+/g, ' ').trim().slice(0, 40)).filter(Boolean).slice(0, 10) });
    await saveAttempt(a);
    void runGeneration(a.id, input);
    return a;
  });
  handle('get-attempt', async ({ id }) => loadAttempt(id));
  handle('start-attempt', async ({ id }) => { return locked(id, async () => { const a = await loadAttempt(id); if (a.status !== 'ready') fail('This attempt cannot be started.'); a.status = 'running'; a.startedAt = new Date().toISOString(); a.pausedMs = 0; a.pausedAt = null; return saveAttempt(a); }); });
  handle('save-item', async ({ id, itemId, ink, text, mc, images, figureInserted }) => { return locked(id, async () => {
    const a = await loadAttempt(id);
    if (!['running', 'ready'].includes(a.status)) fail('This attempt has already been submitted.');
    const item = a.items.find(i => i.id === itemId); if (!item) fail('Task/page not found.');
    if (ink !== undefined) { if (!ink || !Array.isArray(ink.strokes)) fail('Invalid drawing.'); item.ink = ink.v === 2 ? { v: 2, strokes: ink.strokes } : { strokes: ink.strokes }; }
    if (images !== undefined) item.images = validImages(images);
    if (figureInserted !== undefined) item.figureInserted = !!figureInserted;
    if (text !== undefined) item.text = String(text).slice(0, 50000);
    if (mc !== undefined) item.mc = (Array.isArray(mc) ? mc : []).filter(Number.isInteger);
    await saveAttempt(a); return { ok: true };
  }); 
  });
  handle('add-sheet', async ({ id }) => { return locked(id, async () => {
    const a = await loadAttempt(id);
    if (!['running', 'ready'].includes(a.status)) fail('This attempt has already been submitted.');
    const count = a.items.filter(i => i.kind === 'sheet').length;
    const item = blankItem(`Extra sheet ${count + 1}`); a.items.push(item);
    await saveAttempt(a); return item;
  }); 
  });
  handle('add-photo', async ({ id, itemId, dataUrl }) => { return locked(id, async () => {
    const a = await loadAttempt(id);
    if (!['running', 'ready'].includes(a.status)) fail('This attempt has already been submitted.');
    const item = a.items.find(i => i.id === itemId); if (!item) fail('Task/page not found.');
    const { buffer, mimeType } = dataUrlToBuffer(dataUrl);
    const photo = { id: randomUUID().slice(0, 8), file: '' }; photo.file = `${photo.id}.${extFor(mimeType)}`;
    await fsp.mkdir(path.join(attemptDir(id), 'photos'), { recursive: true });
    await fsp.writeFile(path.join(attemptDir(id), 'photos', photo.file), buffer);
    item.photos = [...(item.photos || []), photo];
    await saveAttempt(a); return photo;
  }); 
  });
  handle('store-image', async ({ id, dataUrl }) => {
    await loadAttempt(id);
    const { buffer, mimeType } = dataUrlToBuffer(dataUrl);
    const file = `img-${randomUUID().replace(/-/g, '').slice(0, 16)}.${extFor(mimeType)}`;
    await fsp.mkdir(path.join(attemptDir(id), 'photos'), { recursive: true });
    await fsp.writeFile(path.join(attemptDir(id), 'photos', file), buffer);
    return { file };
  });
  handle('remove-photo', async ({ id, itemId, photoId }) => { return locked(id, async () => {
    const a = await loadAttempt(id);
    const item = a.items.find(i => i.id === itemId); if (!item) fail('Task/page not found.');
    const photo = (item.photos || []).find(p => p.id === photoId);
    item.photos = (item.photos || []).filter(p => p.id !== photoId);
    await saveAttempt(a);
    if (photo) await fsp.rm(path.join(attemptDir(id), 'photos', path.basename(photo.file)), { force: true });
    return { ok: true };
  }); 
  });
  handle('get-photo', async ({ id, file }) => {
    const name = path.basename(String(file));
    const buffer = await fsp.readFile(path.join(attemptDir(id), 'photos', name));
    return { dataUrl: `data:${mimeForExt(path.extname(name).slice(1))};base64,${buffer.toString('base64')}` };
  });
  handle('upload-render', async ({ id, name, dataUrl }) => {
    if (typeof name !== 'string' || !/^(item-[A-Za-z0-9_-]+|solution-\d+)$/.test(name)) fail('Invalid render name.');
    const { buffer } = dataUrlToBuffer(dataUrl);
    await fsp.mkdir(path.join(attemptDir(id), 'renders'), { recursive: true });
    await fsp.writeFile(path.join(attemptDir(id), 'renders', `${name}.jpg`), buffer);
    return { ok: true };
  });
  handle('submit', async ({ id, solutionRenders }) => { return locked(id, async () => {
    const a = await loadAttempt(id);
    if (!['running', 'grade-failed', 'ready', 'graded'].includes(a.status)) fail('This attempt cannot be submitted.');
    if (running.has(id)) fail('Already running.');
    if (!a.submittedAt) {
      a.submittedAt = new Date().toISOString();
      if (a.startedAt) a.usedMinutes = Math.round((Date.parse(a.submittedAt) - Date.parse(a.startedAt) - pausedTotal(a, Date.parse(a.submittedAt))) / 60000);
      if (a.pausedAt) { a.pausedMs = pausedTotal(a, Date.parse(a.submittedAt)); a.pausedAt = null; }
    }
    if (Number.isInteger(solutionRenders)) a.solutionRenders = solutionRenders;
    a.status = 'grading'; a.error = null;
    await saveAttempt(a);
    void runGrading(id);
    return summary(a);
  }); 
  });
  handle('pause', async ({ id }) => locked(id, async () => {
    const a = await loadAttempt(id);
    if (a.status !== 'running') fail('Only a running exam can be paused.');
    if (!a.pausedAt) { a.pausedAt = new Date().toISOString(); await saveAttempt(a); }
    return { pausedAt: a.pausedAt, pausedMs: a.pausedMs || 0 };
  }));
  handle('resume', async ({ id }) => locked(id, async () => {
    const a = await loadAttempt(id);
    if (a.pausedAt) { a.pausedMs = pausedTotal(a); a.pausedAt = null; await saveAttempt(a); }
    return { pausedAt: null, pausedMs: a.pausedMs || 0 };
  }));
  handle('choose-folder', async () => {
    if (process.platform !== 'darwin') fail('The folder dialog is only available on macOS. Please enter the path by hand.');
    let start = rootDir() || os.homedir();
    while (!fs.existsSync(start) && path.dirname(start) !== start) start = path.dirname(start);
    const esc = s => s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    const choose = `POSIX path of (choose folder with prompt "Choose the Exam Trainer folder" default location (POSIX file "${esc(start)}"))`;
    // `activate` on osascript itself starts it as a GUI app (~2 s). Asking the
    // already running Finder to show the dialog is fast and brings it to the
    // front; macOS asks once for Automation permission. Without that
    // permission, fall back to the plain dialog (fast, but needs one click).
    const viaFinder = ['-e', 'tell application "Finder"', '-e', 'activate', '-e', `set p to ${choose}`, '-e', 'end tell', '-e', 'return p'];
    const plain = ['-e', choose];
    const run = args => new Promise(resolve => {
      execFile('/usr/bin/osascript', args, { timeout: 10 * 60 * 1000 }, (error, stdout, stderr) => resolve({ error, stdout: String(stdout || ''), stderr: String(stderr || '') }));
    });
    const code = r => { const m = /\((-?\d+)\)\s*$/.exec((r.stderr || (r.error && r.error.message) || '').trim()); return m ? Number(m[1]) : null; };
    let r = await run(viaFinder);
    if (r.error && code(r) !== -128) r = await run(plain);
    if (r.error) {
      if (code(r) === -128) return { cancelled: true };
      fail(`Folder dialog failed: ${(r.stderr || r.error.message).trim()}`);
    }
    const chosen = r.stdout.trim().replace(/\/$/, '');
    return chosen ? { path: chosen } : { cancelled: true };
  });
  handle('export-cards', async ({ id }) => {
    const a = await loadAttempt(id);
    if (a.status !== 'graded' || !a.grading) fail('Only possible after grading.');
    const wrong = a.grading.tasks.filter(t => t.status === 'wrong');
    if (!wrong.length) return { written: false, reason: 'No wrong tasks, nothing to export.' };
    const tasksText = wrong.map(t => {
      const lines = [`### ${t.task}`];
      if (a.exam) { const task = a.exam.tasks.find(x => x.number === t.task); if (task) lines.push(`Task statement: ${task.statement}`, `Model solution: ${task.solution}`); }
      if (t.errorLocation) lines.push(`Where it went wrong: ${t.errorLocation}`);
      if (t.explanation) lines.push(`Explanation: ${t.explanation}`);
      if (t.concepts && t.concepts.length) lines.push(`Concepts: ${t.concepts.join(', ')}`);
      return lines.join('\n');
    }).join('\n\n');
    const result = await askJson({
      system: prompts.cardsSystem,
      content: [{ type: 'text', text: prompts.cardsRequest(a, tasksText) }],
      signal: ctx.signal, validate: prompts.validateCards,
    });
    if (!result.facts.length) return { written: false, reason: 'Only calculation or careless mistakes found, which do not make good flashcards.' };
    if (!rootDir()) fail('No exam folder is set.');
    const subjectDir = path.join(rootDir(), a.subject);
    if (!fs.existsSync(subjectDir)) fail(`Subject folder ${a.subject} not found.`);
    const lines = [`# Flashcards from mistakes: ${a.title}`, '', `Source: Exam Trainer, ${today()}. Only knowledge and understanding mistakes, no calculation mistakes.`, ''];
    for (const f of result.facts) {
      lines.push(`## ${f.name}`, '', f.statement, '');
      for (const k of f.cards) lines.push(`- **Question:** ${k.question}`, `  **Answer:** ${k.answer}`);
      lines.push('');
    }
    const name = `${today()} ${a.title}`.replace(/[\\/:*?"<>|]/g, '-').slice(0, 120);
    const dir = path.join(subjectDir, 'Flashcards');
    await fsp.mkdir(dir, { recursive: true });
    const file = path.join(dir, `${name}.md`);
    await fsp.writeFile(file, lines.join('\n'), 'utf8');
    return { written: true, path: path.relative(rootDir(), file), count: result.facts.length };
  });
  // ---------- mistakes (exam + Mistracker) ----------
  async function examMistakes() {
    let ids = [];
    try { ids = await fsp.readdir(attemptsDir); } catch { return []; }
    const out = [];
    for (const id of ids) {
      let a;
      try { a = prompts.upgradeAttempt(await readJson(path.join(attemptsDir, id, 'attempt.json'), null)); } catch { continue; }
      if (!a || a.status !== 'graded' || !a.grading || !Array.isArray(a.grading.tasks)) continue;
      a.grading.tasks.forEach((t, k) => {
        if (t.status !== 'wrong') return;
        let problem = `${a.title}, ${t.task} (topic: ${(t.concepts && t.concepts[0]) || 'see exam'})`;
        if (a.exam) { const task = a.exam.tasks.find(x => x.number === t.task) || a.exam.tasks.find(x => String(t.task).startsWith(x.number)); if (task) problem = task.statement; }
        out.push({
          id: `exam:${a.id}:${k}`, legacyId: `klausur:${a.id}:${k}`, source: 'exam', subject: a.subject, concept: (t.concepts && t.concepts[0]) || t.task,
          cause: t.cause || '', whyHappened: t.why || t.errorLocation || '', howToAvoid: t.howToAvoid || t.explanation || '',
          errorLocation: t.errorLocation || '', problemStatement: problem, origin: `${a.title} · ${t.task}`, createdAt: a.gradedAt || a.submittedAt || a.createdAt,
        });
      });
    }
    return out;
  }
  async function mistrackerMistakes() {
    let raw;
    try { raw = JSON.parse(await fsp.readFile(mistrackerFile, 'utf8')); }
    catch (error) { return { entries: [], status: error.code === 'ENOENT' ? 'missing' : 'unreadable' }; }
    const entries = Object.values((raw && raw.entries) || {}).filter(e => e && e.status === 'saved').map(e => ({
      id: `mistracker:${e.id}`, source: 'practice', subject: String(e.subject || 'No subject'), concept: String(e.concept || ''), cause: String(e.cause || ''),
      whyHappened: String(e.whyHappened || ''), howToAvoid: String(e.howToAvoid || ''), errorLocation: '', problemStatement: String(e.problemStatement || ''),
      origin: e.sessionTitle ? `Practice: ${e.sessionTitle}` : 'Practice', createdAt: e.createdAt || '',
    }));
    return { entries, status: 'ok' };
  }
  handle('list-mistakes', async () => {
    const [exam, practice, carded] = await Promise.all([examMistakes(), mistrackerMistakes(), readJson(cardedFile, {})]);
    const entries = [...exam, ...practice.entries].map(({ legacyId, ...e }) => ({ ...e, carded: carded[e.id] || (legacyId && carded[legacyId]) || null }))
      .sort((x, y) => String(y.createdAt).localeCompare(String(x.createdAt)));
    return { entries, mistracker: practice.status };
  });
  handle('mark-carded', async ({ id, deckName, propositionId }) => {
    if (typeof id !== 'string' || !/^(exam|klausur|mistracker):[A-Za-z0-9:_-]{1,120}$/.test(id)) fail('Invalid entry.');
    const carded = await readJson(cardedFile, {});
    carded[id] = { at: new Date().toISOString(), deckName: String(deckName || ''), propositionId: String(propositionId || '') };
    await writeJsonAtomic(cardedFile, carded);
    return carded[id];
  });
  handle('cancel', async ({ id }) => { const c = running.get(id); if (c) c.abort(); return { ok: true }; });
  handle('delete-attempt', async ({ id }) => {
    const c = running.get(id); if (c) c.abort();
    await fsp.rm(attemptDir(id), { recursive: true, force: true });
    recomputeWeak();
    emit('attempt-changed', { id, status: 'deleted' }); return { ok: true };
  });
  handle('reset-weak', async ({ subject }) => {
    if (typeof subject !== 'string' || !subject) fail('Subject is missing.');
    const resets = await readJson(resetsFile, {});
    resets[subject] = new Date().toISOString();
    await writeJsonAtomic(resetsFile, resets); recomputeWeak(); return { ok: true };
  });

  // ---------- startup ----------
  const readSync = (file, fallback) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') console.error('[exam-trainer] cannot read', file, error); return fallback; } };
  settings = { ...DEFAULT_SETTINGS, ...readSync(settingsFile, {}) };
  recomputeWeak();

  ctx.cleanup(() => {
    for (const c of running.values()) c.abort();
    if (unregisterInstructions) { try { unregisterInstructions(); } catch { /* ignore */ } }
  });
};
