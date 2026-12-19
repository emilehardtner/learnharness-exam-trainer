// Exam Trainer frontend: start screen, exam view (timer, free navigation,
// drawing, photos, typed answers), grading progress and results.
import { loadPdf, pageAspect, drawPage, extractText } from './pdf.js';
import { mountLoader } from './loader.js';
const countSubtasks = text => (String(text).match(/(^|\n)\s*(\*\*)?\(?[a-h]\)/g) || []).length;
import { createToolState, mountSheet, exportSheet, normalizeInk, PAGE_WIDTH } from './sheet.js';

const A4 = Math.SQRT2;
const STATUS_LABEL = {
  generating: 'Creating …', 'generate-failed': 'Creation failed', ready: 'Ready', running: 'Running',
  grading: 'Grading …', 'grade-failed': 'Grading failed', graded: 'Graded',
};

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text != null) node.textContent = text;
  return node;
}
function button(label, onClick, className = 'et-btn', signal) {
  const b = el('button', className, label); b.type = 'button';
  b.addEventListener('click', onClick, signal ? { signal } : undefined);
  return b;
}
const message = error => (error && error.message) || String(error);
const fmtDate = iso => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' }) : '');
const fmtClock = ms => {
  const neg = ms < 0; ms = Math.abs(ms);
  const s = Math.floor(ms / 1000), h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
  return `${neg ? '−' : ''}${h ? `${h}:` : ''}${String(m).padStart(h ? 2 : 1, '0')}:${String(sec).padStart(2, '0')}`;
};
function parsePages(spec, max) {
  const pages = new Set();
  for (const part of String(spec || '').split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:-(\d+))?$/.exec(part);
    if (!m) throw new Error(`Cannot read page range "${part}" (example: 40-75, 80).`);
    const a = Number(m[1]), b = Number(m[2] || m[1]);
    for (let p = Math.min(a, b); p <= Math.max(a, b); p++) if (p >= 1 && p <= max) pages.add(p);
  }
  return [...pages].sort((x, y) => x - y);
}
function downscaleImage(file, maxSide = 1800, quality = 0.85) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => {
      URL.revokeObjectURL(url);
      const scale = Math.min(1, maxSide / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.round(img.naturalWidth * scale); canvas.height = Math.round(img.naturalHeight * scale);
      const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height);
      c.drawImage(img, 0, 0, canvas.width, canvas.height);
      resolve(canvas.toDataURL('image/jpeg', quality));
    };
    img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name || 'Image'} cannot be read. Please export HEIC photos as JPEG.`)); };
    img.src = url;
  });
}
const svgDataUrl = svg => `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
/** Render a task SVG to a white-background PNG for the drawing sheet. */
async function svgToPng(svg) {
  const img = new Image(); img.src = svgDataUrl(svg);
  await img.decode();
  let w = img.naturalWidth, h = img.naturalHeight;
  const vb = /viewBox\s*=\s*["']\s*[-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)/i.exec(svg);
  if ((!w || !h || (w === 300 && h === 150)) && vb) { w = Number(vb[1]); h = Number(vb[2]); }
  if (!w || !h) { w = 600; h = 400; }
  const scale = Math.min(3, 1400 / Math.max(w, h));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * scale); canvas.height = Math.round(h * scale);
  const c = canvas.getContext('2d'); c.fillStyle = '#fff'; c.fillRect(0, 0, canvas.width, canvas.height);
  c.drawImage(img, 0, 0, canvas.width, canvas.height);
  return { dataUrl: canvas.toDataURL('image/png') };
}

export function activate(ctx) {
  const call = (op, input = {}) => ctx.call(op, input);
  const listeners = new Set();
  ctx.onNotification(event => { for (const l of listeners) l(event); });
  ctx.onResync(() => { for (const l of listeners) l({ topic: 'resync' }); });
  let lastRoute = null; // remembered while the window lives
  const formMemory = { perSubject: {} }; // "New practice exam" form, kept across re-renders
  let activeSheet = null; // drawing sheet of the open exam item, for shortcuts
  let toggleTask = null; // hide/show the task column of the open split view
  let sheetTheme = 'light';
  call('get-settings').then(s => { if (s && s.sheetTheme) sheetTheme = s.sheetTheme; }).catch(() => {});
  // Same shortcuts as the Drawing Pad, rebindable under Settings > Keyboard.
  const sheetAction = (id, name, defaultBinding, run, extraDisabled) => ctx.registerAction({
    id, name, shortcut: { scope: { views: ['trainer'] }, defaultBinding },
    disabled: () => !activeSheet || !activeSheet.canUseShortcuts() || (extraDisabled ? extraDisabled(activeSheet) : false),
    run: () => { if (activeSheet && activeSheet.canUseShortcuts()) run(activeSheet); },
  });
  sheetAction('sheet-undo', 'Exam Trainer: Undo', 'mod+z', s => s.undo(), s => !s.canUndo());
  sheetAction('sheet-toggle-pen-eraser', 'Exam Trainer: Toggle pen/eraser', 'mod+shift+e', s => s.togglePenEraser());
  sheetAction('sheet-hand', 'Exam Trainer: Hand', 'mod+shift+a', s => s.selectHand());
  ctx.registerAction({
    id: 'toggle-task', name: 'Exam Trainer: Hide/show task', shortcut: { scope: { views: ['trainer'] }, defaultBinding: 'mod+shift+s' },
    disabled: () => !toggleTask, run: () => { if (toggleTask) toggleTask(); },
  });

  ctx.registerView({ id: 'trainer', name: 'Exam Trainer', mount: mountTrainer });
  ctx.registerAction({ id: 'open', name: 'Exam Trainer', run: () => ctx.app.openView('trainer') });
  ctx.placeAction({ id: 'sidebar-open', actionId: 'open', location: 'sidebar' });
  ctx.registerSettings(mountSettings);

  // =====================================================================
  function mountTrainer(container, signal) {
    const root = el('div', 'et-root');
    container.append(root);
    let viewController = null;
    const go = route => {
      lastRoute = route;
      if (viewController) viewController.abort();
      viewController = new AbortController();
      const sub = AbortSignal.any([signal, viewController.signal]);
      root.replaceChildren();
      const page = el('div', route.name === 'attempt' ? 'et-page et-page-wide' : 'et-page');
      root.append(page);
      if (route.name === 'attempt') void renderAttempt(page, route.id, sub, go, route.review);
      else if (route.name === 'mistakes') void renderMistakes(page, sub, go);
      else void renderHome(page, sub, go);
    };
    go(lastRoute || { name: 'home' });
    return () => { viewController?.abort(); root.remove(); };
  }

  // =====================================================================
  async function renderHome(page, signal, go) {
    page.append(el('p', 'et-muted', 'Loading …'));
    let state;
    try { state = await call('get-state'); } catch (error) { page.replaceChildren(el('p', 'et-error', message(error))); return; }
    if (signal.aborted) return;
    page.replaceChildren();
    const header = el('div', 'et-head');
    header.append(el('div', 'et-title'), button('Mistakes & flashcards', () => go({ name: 'mistakes' }), 'et-btn', signal), button('Rescan folder', () => go({ name: 'home' }), 'et-btn et-btn-ghost', signal), button('Settings', () => ctx.app.openSettings(), 'et-btn et-btn-ghost', signal));
    page.append(header);

    const banners = el('div', 'et-banners'); page.append(banners);
    const fillBanners = st => {
      banners.replaceChildren();
      const running = st.attempts.filter(a => a.status === 'running' || a.status === 'ready' && a.mode === 'real');
      for (const a of running.slice(0, 3)) {
        const banner = el('div', 'et-banner');
        banner.append(el('span', '', `${a.status === 'running' ? 'Exam in progress' : 'Ready'}: ${a.title}`), button('Continue', () => go({ name: 'attempt', id: a.id }), 'et-btn et-btn-primary', signal));
        banners.append(banner);
      }
    };
    fillBanners(state);

    if (!state.rootExists || !state.subjects.length) {
      const box = el('div', 'et-card');
      box.append(el('h2', '', 'Set up your exam folder'));
      if (!state.rootSet) box.append(el('p', '', 'No exam folder is chosen yet. Pick one in the settings.'));
      else {
        box.append(el('p', '', state.rootExists ? 'The exam folder has no subject folders yet:' : 'The exam folder does not exist:'));
        box.append(el('code', 'et-path', state.root));
      }
      box.append(el('p', '', 'Inside it, create one subfolder per subject, e.g. "Calculus". Put the past exams in it as PDFs (e.g. 2023.pdf), each model solution with the same name plus _solution (2023_solution.pdf), and optionally the lecture notes (file name contains "notes", "script" or "lecture").'));
      box.append(button('Open settings', () => ctx.app.openSettings(), 'et-btn', signal));
      page.append(box);
    } else page.append(newExamCard(state, signal, go));

    // Attempts
    const list = el('div', 'et-card');
    const fillList = st => {
    list.replaceChildren(el('h2', '', 'Previous attempts'));
    if (!st.attempts.length) list.append(el('p', 'et-muted', 'No attempts yet.'));
    for (const a of st.attempts) {
      const row = el('div', 'et-attempt');
      const left = el('button', 'et-attempt-main'); left.type = 'button';
      left.append(el('span', 'et-attempt-title', a.title), el('span', 'et-muted', `${fmtDate(a.createdAt)} · ${a.mode === 'real' ? 'Past exam' : 'Generated exam'}${a.durationMin ? ` · ${a.durationMin} min` : ' · untimed'}`));
      left.addEventListener('click', () => go({ name: 'attempt', id: a.id }), { signal });
      const status = el('span', `et-chip et-chip-${a.status}`, STATUS_LABEL[a.status] || a.status);
      const counts = el('span', 'et-counts');
      if (a.counts) counts.textContent = `✅ ${a.counts.correct || 0}  ❌ ${a.counts.wrong || 0}  ⬜ ${a.counts.unanswered || 0}`;
      const del = button('Delete', async () => {
        if (del.dataset.confirm !== '1') { del.dataset.confirm = '1'; del.textContent = 'Sure?'; setTimeout(() => { del.dataset.confirm = ''; del.textContent = 'Delete'; }, 3000); return; }
        try { await call('delete-attempt', { id: a.id }); row.remove(); } catch (error) { alertInline(list, error); }
      }, 'et-btn et-btn-ghost et-btn-small', signal);
      row.append(left, counts, status, del);
      list.append(row);
    }
    };
    fillList(state);
    page.append(list);

    // Weak spots
    const weakCard = el('div', 'et-card');
    const fillWeak = state => {
    weakCard.replaceChildren(el('h2', '', 'Weak spots'));
    weakCard.append(el('p', 'et-muted', state.settings.feedTeaching ? 'This list is passed to Teaching, Probe and Practice automatically.' : 'Passing weak spots to Teaching is turned off in the settings.'));
    const subjects = Object.keys(state.weak).filter(s => state.weak[s].length);
    if (!subjects.length) weakCard.append(el('p', 'et-muted', 'No weak spots recorded yet.'));
    for (const s of subjects) {
      const block = el('div', 'et-weak');
      const head = el('div', 'et-weak-head');
      head.append(el('h3', '', s), button('Reset', async () => { try { await call('reset-weak', { subject: s }); block.remove(); } catch (error) { alertInline(weakCard, error); } }, 'et-btn et-btn-ghost et-btn-small', signal));
      const ul = el('ul');
      for (const w of state.weak[s]) {
        const li = el('li');
        li.append(el('strong', '', w.concept), document.createTextNode(` · ${w.wrong}× wrong, ${w.right}× correct`));
        if (w.notes && w.notes.length) { const note = el('div', 'et-muted et-md'); li.append(note); ctx.ui.mountMarkdown(note, { text: w.notes[w.notes.length - 1] }, { signal }); }
        ul.append(li);
      }
      block.append(head, ul); weakCard.append(block);
    }
    };
    fillWeak(state);
    page.append(weakCard);

    // Background changes (an exam finished creating/grading, reconnect): refresh only the lists,
    // so a half-filled form is never thrown away.
    const folderKey = st => JSON.stringify([st.rootExists, st.subjects]);
    let shownFolder = folderKey(state), pending = null;
    const unsubscribe = () => listeners.delete(onEvent);
    const onEvent = e => {
      if (e.topic !== 'attempt-changed' && e.topic !== 'resync') return;
      clearTimeout(pending);
      pending = setTimeout(async () => {
        let fresh; try { fresh = await call('get-state'); } catch { return; }
        if (signal.aborted) return;
        if (folderKey(fresh) !== shownFolder) { go({ name: 'home' }); return; }
        fillBanners(fresh); fillList(fresh); fillWeak(fresh);
      }, 400);
    };
    signal.addEventListener('abort', () => clearTimeout(pending), { once: true });
    listeners.add(onEvent);
    signal.addEventListener('abort', unsubscribe, { once: true });
  }

  // =====================================================================
  const CAUSE_LABEL = { Misconception: 'Misconception', 'Mix-up': 'Mix-up', 'Never learned': 'Never learned', Forgot: 'Forgot', "Didn't apply": "Didn't apply", 'Wrong steps': 'Wrong steps', 'Better method': 'Better method', Careless: 'Careless' };
  const EXECUTION = new Set(['Careless', 'Wrong steps']);
  // Another plugin's backend through the app's own plugin route (used for Flashcards).
  async function hostCall(pluginId, operation, input) {
    const response = await fetch(`/api/plugins/${encodeURIComponent(pluginId)}/call`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ operation, ...(input === undefined ? {} : { input }) }) });
    let body = {};
    try { body = await response.json(); } catch { /* keep empty */ }
    if (!response.ok) throw new Error(body.error || `Request failed (${response.status})`);
    return body.result;
  }

  async function renderMistakes(page, signal, go) {
    const head = el('div', 'et-head');
    head.append(button('← Overview', () => go({ name: 'home' }), 'et-btn et-btn-ghost', signal), el('h1', 'et-title', 'Mistakes & flashcards'));
    page.append(head, el('p', 'et-muted', 'Exam mistakes from Exam Trainer and, if you use the Mistracker plugin, your saved Practice mistakes from it (read only, nothing is changed there). "Make card" (experimental) creates a flashcard in the Flashcards deck "Mistakes – <subject>". Calculation and careless mistakes rarely make good cards.'));
    const body = el('div'); page.append(body);
    body.append(el('p', 'et-muted', 'Loading …'));
    let data;
    try { data = await call('list-mistakes'); } catch (error) { body.replaceChildren(el('p', 'et-error', message(error))); return; }
    if (signal.aborted) return;
    body.replaceChildren();
    if (data.mistracker === 'unreadable') body.append(el('p', 'et-banner', 'Mistracker data could not be read. Only exam mistakes are shown.'));
    const filters = el('div', 'et-inline et-filters');
    const subjects = [...new Set(data.entries.map(e => e.subject))].sort((a, b) => a.localeCompare(b));
    const subjectSel = el('select', 'et-input et-input-auto');
    for (const [v, l] of [['', 'All subjects'], ...subjects.map(s => [s, s])]) { const o = el('option', '', l); o.value = v; subjectSel.append(o); }
    const sourceSel = el('select', 'et-input et-input-auto');
    for (const [v, l] of [['', 'Exam + Practice'], ['exam', 'Exam only'], ['practice', 'Practice only']]) { const o = el('option', '', l); o.value = v; sourceSel.append(o); }
    sourceSel.hidden = data.mistracker === 'missing';
    const openOnly = el('input'); openOnly.type = 'checkbox'; openOnly.checked = true;
    const openLabel = el('label', 'et-check'); openLabel.append(openOnly, document.createTextNode(' only without card'));
    const hideExec = el('input'); hideExec.type = 'checkbox';
    const execLabel = el('label', 'et-check'); execLabel.append(hideExec, document.createTextNode(' hide calculation/execution mistakes'));
    filters.append(subjectSel, sourceSel, openLabel, execLabel);
    const list = el('div');
    body.append(filters, list);
    function render() {
      list.replaceChildren();
      const shown = data.entries.filter(e => (!subjectSel.value || e.subject === subjectSel.value) && (!sourceSel.value || e.source === sourceSel.value)
        && (!openOnly.checked || !e.carded) && (!hideExec.checked || !EXECUTION.has(e.cause)));
      if (!shown.length) { list.append(el('p', 'et-muted', data.entries.length ? 'No entries for this filter.' : 'No mistakes collected yet. They appear when an exam is graded.')); return; }
      const bySubject = new Map();
      for (const e of shown) { if (!bySubject.has(e.subject)) bySubject.set(e.subject, []); bySubject.get(e.subject).push(e); }
      for (const [subject, entries] of [...bySubject].sort((a, b) => a[0].localeCompare(b[0]))) {
        const group = el('div', 'et-card');
        group.append(el('h2', '', `${subject} (${entries.length})`));
        for (const e of entries) group.append(mistakeRow(e));
        list.append(group);
      }
    }
    function mistakeRow(e) {
      const row = el('div', 'et-mistake');
      const top = el('div', 'et-mistake-head');
      top.append(el('span', `et-chip ${e.source === 'exam' ? 'et-chip-exam' : 'et-chip-practice'}`, e.source === 'exam' ? 'Exam' : 'Practice'));
      if (e.cause) top.append(el('span', `et-chip${EXECUTION.has(e.cause) ? ' et-chip-exec' : ''}`, CAUSE_LABEL[e.cause] || e.cause));
      top.append(el('strong', 'et-mistake-concept', e.concept || 'No concept'));
      row.append(top, el('div', 'et-muted', `${e.origin}${e.createdAt ? ` · ${fmtDate(e.createdAt)}` : ''}`));
      const text = el('div', 'et-md et-mistake-text');
      ctx.ui.mountMarkdown(text, { text: [e.errorLocation && `**Where it went wrong:** ${e.errorLocation}`, e.whyHappened && e.whyHappened !== e.errorLocation && `**Why:** ${e.whyHappened}`, e.howToAvoid && `**How to avoid:** ${e.howToAvoid}`].filter(Boolean).join('\n\n') || '–' }, { signal });
      row.append(text);
      const actions = el('div', 'et-inline');
      if (e.carded) actions.append(el('span', 'et-chip et-chip-ok', `✓ Card in "${e.carded.deckName || 'Flashcards'}"`));
      else actions.append(button('Make card …', () => openEditor(), 'et-btn et-btn-small', signal));
      row.append(actions);
      function openEditor() {
        actions.hidden = true;
        const editor = el('div', 'et-card-editor');
        const problem = e.problemStatement.length > 700 ? `${e.problemStatement.slice(0, 700)} …` : e.problemStatement;
        const q = el('textarea', 'et-input'); q.rows = 4; q.value = `${problem}\n\nWhat do you need to watch out for?`;
        const a = el('textarea', 'et-input'); a.rows = 3; a.value = `**${e.concept}**: ${e.howToAvoid}`.trim();
        const fq = el('label', 'et-field'); fq.append(el('span', 'et-label', 'Question'), q);
        const fa = el('label', 'et-field'); fa.append(el('span', 'et-label', 'Answer'), a);
        const err = el('p', 'et-error');
        const deckName = `Mistakes – ${e.subject}`;
        const create = button(`Add to deck "${deckName}"`, async () => {
          if (!q.value.trim() || !a.value.trim()) { err.textContent = 'Question and answer must not be empty.'; return; }
          create.disabled = true; err.textContent = '';
          try {
            let state = await hostCall('flashcards', 'get-state');
            let deck = (state.decks || []).find(d => d.name === deckName);
            if (!deck) { state = await hostCall('flashcards', 'create-deck', { name: deckName }); deck = (state.decks || []).find(d => d.name === deckName); }
            if (!deck) throw new Error('Could not create the deck.');
            const requestId = `exam-trainer:${e.id}:${Date.now().toString(36)}`;
            const r = await hostCall('flashcards', 'create-card', { requestId, deckId: deck.id, name: e.concept || 'Mistake', question: q.value.trim(), answer: a.value.trim() });
            e.carded = await call('mark-carded', { id: e.id, deckName, propositionId: r && r.propositionId });
            const fresh = mistakeRow(e); row.replaceWith(fresh);
          } catch (error) {
            err.textContent = /404|not found|unknown plugin/i.test(message(error)) ? `Flashcards is not reachable (is the plugin enabled?): ${message(error)}` : message(error);
            create.disabled = false;
          }
        }, 'et-btn et-btn-primary et-btn-small', signal);
        const cancel = button('Cancel', () => { editor.remove(); actions.hidden = false; }, 'et-btn et-btn-ghost et-btn-small', signal);
        const bar = el('div', 'et-inline'); bar.append(create, cancel);
        editor.append(fq, fa, bar, err);
        row.append(editor);
        q.focus();
      }
      return row;
    }
    for (const c of [subjectSel, sourceSel, openOnly, hideExec]) c.addEventListener('change', render, { signal });
    render();
  }

  // Short topic names for the loading animation: topic focus, template names ("Quiz 14: Jordan form"),
  // chapter headings of the lecture notes. Purely decorative.
  // Topic labels for the loading animation. Only shown when they look like real topic names;
  // otherwise the animation uses unlabeled dots (better no label than a wrong one).
  const TOPIC_STOP = /^(?:was|wie|wo|wann|warum|wieso|welche[rsnm]?|gemäss|gemäß|laut|bestimme[n]?|berechne[n]?|zeige[n]?|skizziere[n]?|gegeben|gesucht|sei|seien|man|wir|es|ist|sind|hier|dies[e]?|nun|also|damit|daher|somit|lösung|loesung|aufgabe|aufg|beispiel|bsp|übung|uebung|serie|bemerkung|definition|satz|lemma|beweis|korollar|inhalt|inhaltsverzeichnis|einleitung|vorwort|literatur|anhang|zusammenfassung|problem|problemanalyse|analyse|lösungsweg|what|how|why|which|find|compute|determine|show|given|let|we|is|are|solution|exercise|example|task|question|contents|introduction|preface|appendix|summary|references|note|remark|proof|theorem)$/i;
  function topicLike(t) {
    if (!t || /[_=+\-−–*/^<>|\\{}\[\]()∫∑√°%$#@?!]/.test(t.replace(/(\p{L})-(\p{L})/gu, '$1$2'))) return false;
    if (/\d/.test(t)) return false;
    const words = t.replace(/(\p{L})-(\p{L})/gu, '$1$2').split(' ').filter(Boolean);
    if (words.length > 5) return false;
    if (!words.some(w => /^\p{L}{5,}$/u.test(w))) return false; // at least one real word ("GmE", "N mg a" out)
    if (words.filter(w => /^\p{L}{1,2}$/u.test(w)).length > 1) return false; // formula fragments like "N mg a cos"
    if (TOPIC_STOP.test(words[0]) || (words.length === 1 && TOPIC_STOP.test(t))) return false;
    if (/\b(?:sin|cos|tan|exp|log|ln|det|max|min)\b/i.test(t)) return false;
    if (!/^\p{Lu}/u.test(t) && !/^\p{Ll}{5,}/u.test(t)) return false;
    return true;
  }
  function topicsForAnimation(focus, templateNames, scriptText, examTexts = []) {
    const out = [], seen = new Set();
    // Same topic in other words: "Lineares Gleichungssystem" = "Lineare Gleichungssysteme", "Determinante" = "Determinanten".
    const norm = t => t.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/-/g, ' ').split(/\s+/).filter(Boolean);
    // hyphen compounds name one thing: "Jordan-Form", "Mögliche Jordan-Normalformen" -> "jordan"
    const heads = t => new Set([...t.matchAll(/(\p{L}{4,})-\p{L}/gu)].map(m => m[1].toLowerCase()));
    const sameTopic = (a, b) => { const ha = heads(a), hb = heads(b); for (const h of ha) if (hb.has(h)) return true; const x = norm(a), y = norm(b); const [sx, lx] = x.length <= y.length ? [x, y] : [y, x]; return sx.every((w, i) => { const v = lx[i]; const [lo, hi] = w.length <= v.length ? [w, v] : [v, w]; return hi.startsWith(lo) && hi.length - lo.length <= 3 && lo.length >= 3; }); };
    const add = (t, preferred = false) => {
      t = String(t).replace(/[\s.:;,]+$/g, '').replace(/\s+/g, ' ').trim(); const k = t.toLowerCase();
      if (t.length < 4 || t.length > 30 || seen.has(k) || !topicLike(t)) return;
      const dup = out.findIndex(o => sameTopic(o, t));
      if (dup >= 0) { if (preferred) { seen.add(k); out[dup] = t; } return; } // keep one; the lecture notes' wording wins
      seen.add(k); out.push(t);
    };
    const split = t => t.split(/\s*(?:,|;|\/|&|\+|\bund\b|\band\b)\s*/i);
    // 1. the user's own topic focus: trusted, only lightly cleaned
    for (const t of split(focus || '')) { const c = t.replace(/\s+/g, ' ').trim(); const k = c.toLowerCase(); if (c.length >= 3 && c.length <= 28 && !seen.has(k)) { seen.add(k); out.push(c); } }
    // 2. past-exam/template names with an explicit topic part ("Quiz 3: Eigenwerte"), never file-name fragments
    for (const name of templateNames) { if (/_/.test(name)) continue; const m = /(?::|\s[–-]\s)\s*(.+)$/.exec(name); if (m) split(m[1]).forEach(add); }
    // 3. task titles in the chosen past exams ("Aufgabe 2: Karnaugh-Diagramme", "Problem 3 (Kinematik)", "Aufgabe 4 – Fachwerk")
    for (const ex of examTexts) {
      const re = /^[ \t]*(?:Teilaufgabe|Teilaufg\.|Aufgabe|Aufg\.|Übung|Uebung|Frage|Problem|Task|Subtask|Exercise|Question|Part|Exercice|Esercizio|Ejercicio)[ \t]*\d{1,2}[ \t]*(?:[:.)–-][ \t]*)?(?:\(([^)\n]{4,40})\)|(\p{L}[^\n]{3,60}))/gimu;
      // LaTeX PDFs give umlauts as "¨ a"; put them back together
      const text = String(ex.text || '').replace(/¨\s*([aouAOU])/g, (_, c) => ({ a: 'ä', o: 'ö', u: 'ü', A: 'Ä', O: 'Ö', U: 'Ü' })[c]);
      let m; while ((m = re.exec(text)) && out.length < 10) {
        const t = (m[1] || m[2] || '').replace(/[([]?\s*\d+(?:[.,]\d+)?\s*(?:Punkte|Pkt\.?|P\.?|points?|pts?\.?)\s*[)\]]?/gi, '').replace(/[\s.:;,(]+$/g, '').trim();
        const short = t.replace(/^(?:\p{L}+\s+)?(?:Entwurf|Analyse|Berechnung|Bestimmung|Umrechnung|Umwandlung|Minimierung|Untersuchung|Design|Analysis|Computation|Calculation|Derivation|Conversion|Minimi[sz]ation)(?:\s+(?:eines|einer|eine|des|der|die|das|von|mit|zwischen|of|the|an?|with|using|for))+\s+/iu, '');
        split(short).map(x => x.replace(/\s*\S+-$/, '')).forEach(x => add(x));
      }
    }
    // 4. chapter headings of the script, only if they form a real numbered sequence 1, 2, 3, ...
    if (scriptText) {
      const re = /^[ \t]*(?:Kapitel\s+|Chapter\s+)?(\d{1,2})\.?[ \t]+(\p{Lu}[\p{L} \t-]{3,38})[ \t]*$/gmu;
      const chain = []; let next = 1, m, guard = 0;
      while ((m = re.exec(scriptText)) && guard++ < 2000) {
        const n = Number(m[1]); const t = m[2].replace(/\s+/g, ' ').trim();
        if (n === next && topicLike(t)) { chain.push(t); next++; }
      }
      if (chain.length >= 3) {
        const want = Math.min(Math.max(10 - out.length, Math.min(4, chain.length)), chain.length);
        for (let i = 0; i < want; i++) add(chain[Math.floor(i * chain.length / want)], true);
      }
    }
    return out.length >= 3 ? out.slice(0, 10) : out.length && String(focus || '').trim() ? out.slice(0, 10) : [];
  }

  // Tasks and their sub-task counts read from a past exam's text ("Aufgabe 3", "Problem 2", then "a)", "(b)", "c."), for the loading animation.
  function taskStructure(pages) {
    const text = pages.map(p => p.text).join('\n');
    const heads = [...text.matchAll(/^\s*(?:Aufgabe|Aufg\.|Problem|Task|Exercise|Frage|Question)\s*(\d{1,2})\b/gimu)];
    const out = [], seen = new Set();
    heads.forEach((m, i) => {
      if (seen.has(m[1])) return; seen.add(m[1]);
      const body = text.slice(m.index, i + 1 < heads.length ? heads[i + 1].index : text.length);
      const letters = new Set([...body.matchAll(/(?:^|\n)\s*\(?([a-h])[).]\s/g)].map(x => x[1]));
      out.push(Math.max(1, Math.min(8, letters.size)));
    });
    return out.slice(0, 20);
  }

  function alertInline(parent, error) {
    let box = parent.querySelector(':scope > .et-error');
    if (!box) { box = el('p', 'et-error'); parent.append(box); }
    box.textContent = message(error);
  }

  // Past exams grouped by semester read from the file name ("HS 2024", "FS24", "Herbst 2023", "WS 22/23",
  // or just a year), newest first; files without one go alphabetically under "Other".
  function semesterOf(name) {
    const m = /(?:^|[^A-Za-zÄÖÜäöü])(HS|FS|WS|SS|Herbst(?:semester)?|Fr(?:ü|ue)hling(?:ssemester)?|Fr(?:ü|ue)hjahr(?:ssemester)?|Winter(?:semester)?|Sommer(?:semester)?|Autumn|Fall|Spring)[\s_-]*(\d{4}|\d{2})(?:\s*[/-]\s*(\d{4}|\d{2}))?(?!\d)/i.exec(name);
    if (m) {
      const w = m[1].toLowerCase();
      const term = /^(hs|herbst|autumn|fall)/.test(w) ? 'HS' : /^(fs|fr|spring)/.test(w) ? 'FS' : /^(ws|winter)/.test(w) ? 'WS' : 'SS';
      const y = n => (n.length === 2 ? 2000 + Number(n) : Number(n));
      const year = y(m[2]);
      const label = term === 'WS' && m[3] ? `WS ${year}/${String(y(m[3])).slice(2)}` : `${term} ${year}`;
      return { label, key: year * 10 + (term === 'HS' || term === 'WS' ? 2 : 1), strip: m[0].replace(/^[^A-Za-zÄÖÜäöü]/, '') };
    }
    const y = /(?:^|\D)((?:19|20)\d{2})(?!\d)/.exec(name);
    if (y) return { label: y[1], key: Number(y[1]) * 10, strip: y[1] };
    return null;
  }
  function groupBySemester(exams) {
    const groups = new Map(), other = [];
    for (const e of exams) { const s = semesterOf(e.name); if (!s) { other.push(e); continue; } if (!groups.has(s.label)) groups.set(s.label, { label: s.label, key: s.key, strip: s.strip, items: [] }); groups.get(s.label).items.push(e); }
    const byName = (a, b) => a.name.localeCompare(b.name, undefined, { numeric: true });
    const out = [...groups.values()].sort((a, b) => b.key - a.key || a.label.localeCompare(b.label));
    out.forEach(g => g.items.sort(byName));
    if (other.length) out.push({ label: 'Other', key: 0, strip: null, items: other.sort(byName) });
    return out;
  }

  function newExamCard(state, signal, go) {
    const card = el('div', 'et-card');
    card.append(el('h2', '', 'New practice exam'));
    const form = el('div', 'et-form');
    card.append(form);
    const mk = (label, control, hint) => { const f = el(control.matches('input, select, textarea') ? 'label' : 'div', 'et-field'); const l = el('span', 'et-label'); if (Array.isArray(label)) l.append(label[0], el('span', 'et-muted et-label-note', label[1])); else l.textContent = label; f.append(l, control); if (hint) f.append(el('span', 'et-muted', hint)); return f; };
    const field = (label, control, hint) => { const f = mk(label, control, hint); form.append(f); return f; };
    const grid = (cls, ...cells) => { const g = el('div', `et-grid ${cls || ''}`); g.append(...cells); return g; };
    const select = (options, value) => { const s = el('select', 'et-input'); for (const o of options) { const opt = el('option', '', o.label); opt.value = o.value; s.append(opt); } if (value != null) s.value = value; return s; };

    const subjectSel = select(state.subjects.map(s => ({ value: s.name, label: s.name })));
    const modeSel = select([{ value: 'generated', label: 'Generate a new exam' }, { value: 'real', label: 'Solve a real past exam' }]);
    form.append(grid('', mk('Subject', subjectSel), mk('Mode', modeSel)));

    // time (moved between the two modes in refresh)
    const timed = el('input'); timed.type = 'checkbox'; timed.checked = true; timed.title = 'Time limit on/off';
    const minutes = el('input', 'et-input et-input-short'); minutes.type = 'number'; minutes.min = '5'; minutes.max = '600';
    const timeRow = el('div', 'et-inline et-nowrap'); timeRow.append(timed, minutes, el('span', 'et-muted', 'min'));
    const timeField = mk('Time limit', timeRow);

    // real
    const examSel = el('select', 'et-input');
    const examField = field('Past exam', examSel);
    const startInput = el('input', 'et-input et-input-short'); startInput.type = 'number'; startInput.min = '1'; startInput.step = '1';
    const solStartInput = el('input', 'et-input et-input-short'); solStartInput.type = 'number'; solStartInput.min = '1'; solStartInput.step = '1';
    const startField = mk('Tasks start on page', startInput, 'Pages before it are hidden. Remembered per exam.');
    const solStartField = mk('Solution starts on page', solStartInput);
    const realGrid = grid('', startField, solStartField); form.append(realGrid);
    const realTimeSlot = el('div', 'et-grid'); form.append(realTimeSlot);
    const prefs = state.examPrefs || {};
    function refreshStart() {
      const exam = subject()?.exams.find(e => e.path === examSel.value);
      const p = exam ? prefs[exam.path] || {} : {};
      startInput.value = String(p.startPage || 1);
      solStartInput.value = String(p.solutionStartPage || 1);
      solStartField.hidden = modeSel.value !== 'real' || !exam || !exam.solutionPath;
      startField.hidden = modeSel.value !== 'real' || !exam;
    }
    examSel.addEventListener('change', refreshStart, { signal });

    // generated: EXAM
    const genBox = el('div', 'et-form'); form.append(genBox);
    genBox.append(el('div', 'et-section', 'Exam'));
    const sizeSel = select([{ value: 'mini', label: 'Mini' }, { value: 'full', label: 'Full' }]); sizeSel.hidden = true;
    const seg = el('div', 'et-seg');
    const segBtns = [['mini', 'Mini · 3–4'], ['full', 'Full']].map(([v, t]) => { const b = el('button', '', t); b.type = 'button'; b.dataset.value = v; b.addEventListener('click', () => { if (sizeSel.value === v) return; sizeSel.value = v; paintSeg(); sizeSel.dispatchEvent(new Event('change', { bubbles: true })); }, { signal }); return b; });
    seg.append(...segBtns, sizeSel);
    const paintSeg = () => segBtns.forEach(b => b.classList.toggle('et-seg-on', b.dataset.value === sizeSel.value));
    const genTimeSlot = el('div');
    genBox.append(grid('', mk('Size', seg), genTimeSlot));
    const topics = el('input', 'et-input'); topics.placeholder = 'e.g. trusses, internal forces';
    genBox.append(mk(['Topic focus', ' (optional)'], topics));

    // generated: MATERIAL
    genBox.append(el('div', 'et-section', 'Material'));
    const scriptSel = el('select', 'et-input');
    const pagesInput = el('input', 'et-input'); pagesInput.placeholder = 'auto'; pagesInput.title = 'e.g. 40-75. Empty = picked automatically (by topic focus, else spread over the whole notes).';
    genBox.append(grid('et-grid-21', mk('Lecture notes', scriptSel), mk('Pages', pagesInput)));
    // templates: chosen ones as chips, "+ Add" opens a searchable list grouped by semester
    let picked = [];
    const tplCount = el('span', 'et-muted et-label-note');
    const chips = el('div', 'et-tpl-chips');
    const tplBox = el('div', 'et-tpl'); tplBox.append(chips);
    const pop = el('div', 'et-tpl-pop'); pop.hidden = true;
    const search = el('input', 'et-tpl-search'); search.placeholder = 'Search, e.g. 2024 or Test 3';
    const list = el('div', 'et-tpl-list');
    pop.append(search, list); tplBox.append(pop);
    const tplLabel = el('span', 'et-label'); tplLabel.append('Past exams as templates', tplCount);
    const examsField = el('div', 'et-field'); examsField.append(tplLabel, tplBox);
    genBox.append(examsField);
    const examByPath = p => subject()?.exams.find(e => e.path === p);
    function drawChips() {
      tplCount.textContent = ` · ${picked.length} of 3`;
      chips.replaceChildren();
      for (const path of picked) {
        const e = examByPath(path); if (!e) continue;
        const c = el('span', 'et-tpl-chip'); c.append(el('span', '', e.name));
        const x = el('button', 'et-tpl-x', '×'); x.type = 'button'; x.title = 'Remove';
        x.addEventListener('click', ev => { ev.stopPropagation(); picked = picked.filter(q => q !== path); drawChips(); drawList(); remember(); }, { signal });
        c.append(x); chips.append(c);
      }
      const s = subject();
      if (!s || !s.exams.length) { chips.append(el('span', 'et-muted', 'No past exams in this folder.')); return; }
      const add = el('button', 'et-tpl-add', '+ Add'); add.type = 'button'; add.disabled = picked.length >= 3;
      add.addEventListener('click', ev => { ev.stopPropagation(); pop.hidden = false; search.value = ''; drawList(); search.focus(); }, { signal });
      chips.append(add);
    }
    function drawList() {
      if (pop.hidden) return;
      const q = search.value.trim().toLowerCase();
      const groups = groupBySemester((subject()?.exams || []).filter(e => !q || e.name.toLowerCase().includes(q)));
      list.replaceChildren();
      if (!groups.length) { list.append(el('div', 'et-tpl-group', 'No match')); return; }
      for (const g of groups) {
        list.append(el('div', 'et-tpl-group', g.label));
        for (const e of g.items) {
          const on = picked.includes(e.path), off = !on && picked.length >= 3;
          const it = el('div', `et-tpl-item${on ? ' et-tpl-on' : ''}${off ? ' et-tpl-off' : ''}`);
          it.append(el('span', '', g.strip ? e.name.replace(g.strip, '').replace(/^[\s_–-]+|[\s_–-]+$/g, '') || e.name : e.name), el('span', '', on ? '✓' : e.solutionPath ? '' : 'no solution'));
          it.title = e.name;
          it.addEventListener('click', ev => { ev.stopPropagation(); if (on) picked = picked.filter(x => x !== e.path); else if (!off) picked.push(e.path); drawChips(); if (picked.length >= 3) pop.hidden = true; else drawList(); remember(); }, { signal });
          list.append(it);
        }
      }
    }
    search.addEventListener('input', drawList, { signal });
    search.addEventListener('keydown', e => { if (e.key === 'Escape') { pop.hidden = true; e.stopPropagation(); } }, { signal });
    pop.addEventListener('click', e => e.stopPropagation(), { signal });
    document.addEventListener('click', () => { pop.hidden = true; }, { signal });

    // generated: more options
    const more = el('details', 'et-more'); more.append(el('summary', '', 'More options'));
    const moreBox = el('div', 'et-form'); more.append(moreBox);
    const notes = el('textarea', 'et-input'); notes.rows = 3; notes.placeholder = 'e.g. only one sample exam, use the exercise sheets as templates too';
    moreBox.append(mk(['Notes for this subject', ' (saved, used every time)'], notes));
    const subjectNotes = { ...(state.subjectNotes || {}) };
    notes.addEventListener('input', () => { subjectNotes[subjectSel.value] = notes.value; }, { signal });
    const avoidPrev = el('input'); avoidPrev.type = 'checkbox'; avoidPrev.checked = true;
    const avoidLabel = el('label', 'et-check'); avoidLabel.append(avoidPrev, document.createTextNode(' Avoid repeating my last 5 exams'));
    moreBox.append(avoidLabel);
    genBox.append(more);

    const status = el('p', 'et-muted'); const error = el('p', 'et-error');
    const startBtn = button('Start', () => void start(), 'et-btn et-btn-primary', signal);
    const actions = el('div', 'et-actions'); actions.append(startBtn);
    card.append(actions, status, error);

    const subject = () => state.subjects.find(s => s.name === subjectSel.value);
    function refresh() {
      const s = subject(), mode = modeSel.value;
      examSel.replaceChildren();
      for (const g of groupBySemester(s.exams)) { const og = el('optgroup'); og.label = g.label; for (const e of g.items) { const o = el('option', '', `${e.name}${e.solutionPath ? '  ✓ solution' : '  (no solution)'}`); o.value = e.path; og.append(o); } examSel.append(og); }
      if (!s.exams.length) { const o = el('option', '', 'No past exams in this folder'); o.value = ''; examSel.append(o); }
      scriptSel.replaceChildren();
      const none = el('option', '', 'No lecture notes'); none.value = ''; scriptSel.append(none);
      for (const sc of s.scripts) { const o = el('option', '', sc.name); o.value = sc.path; scriptSel.append(o); }
      if (s.scripts.length) scriptSel.value = s.scripts[0].path;
      const remembered = (formMemory.perSubject[s.name] || {}).checks || [];
      picked = remembered.filter(p => s.exams.some(e => e.path === p)).slice(0, 3);
      pop.hidden = true; drawChips();
      const real = mode === 'real';
      examField.hidden = !real; realGrid.hidden = !real; realTimeSlot.hidden = !real; genBox.hidden = real;
      (real ? realTimeSlot : genTimeSlot).append(timeField);
      paintSeg();
      notes.value = subjectNotes[s.name] || '';
      minutes.value = String(real || sizeSel.value === 'full' ? state.settings.fullMinutes : state.settings.miniMinutes);
      startBtn.textContent = real ? 'Start exam' : 'Create exam';
      refreshStart();
    }
    function remember() {
      const subj = subjectSel.value; if (!subj) return;
      formMemory.subject = subj; formMemory.mode = modeSel.value; formMemory.size = sizeSel.value;
      formMemory.timed = timed.checked; formMemory.minutes = minutes.value; formMemory.avoidPrev = avoidPrev.checked;
      formMemory.perSubject[subj] = { checks: [...picked], script: scriptSel.value, pages: pagesInput.value, topics: topics.value, exam: examSel.value };
    }
    function restoreSubject() {
      const m = formMemory.perSubject[subjectSel.value]; if (!m) return;
      if (m.script != null && [...scriptSel.options].some(o => o.value === m.script)) scriptSel.value = m.script;
      pagesInput.value = m.pages || ''; topics.value = m.topics || '';
      if (m.exam && [...examSel.options].some(o => o.value === m.exam)) { examSel.value = m.exam; refreshStart(); }
    }
    card.addEventListener('input', remember, { signal }); card.addEventListener('change', remember, { signal });
    subjectSel.addEventListener('change', () => { refresh(); restoreSubject(); remember(); }, { signal });
    modeSel.addEventListener('change', () => { refresh(); restoreSubject(); remember(); }, { signal });
    sizeSel.addEventListener('change', () => { minutes.value = String(sizeSel.value === 'full' ? state.settings.fullMinutes : state.settings.miniMinutes); }, { signal });
    timed.addEventListener('change', () => { minutes.disabled = !timed.checked; }, { signal });
    if (formMemory.subject && state.subjects.some(x => x.name === formMemory.subject)) subjectSel.value = formMemory.subject;
    if (formMemory.mode) modeSel.value = formMemory.mode;
    if (formMemory.size) sizeSel.value = formMemory.size;
    if (!formMemory.mode && !state.subjects.some(x => x.exams.length)) modeSel.value = 'generated';
    refresh(); restoreSubject();
    if (formMemory.timed != null) { timed.checked = formMemory.timed; minutes.disabled = !timed.checked; }
    if (formMemory.minutes) minutes.value = formMemory.minutes;
    if (formMemory.avoidPrev != null) avoidPrev.checked = formMemory.avoidPrev;

    let busy = false;
    async function start() {
      if (busy) return; busy = true; startBtn.disabled = true; error.textContent = '';
      try {
        const durationMin = timed.checked ? Number(minutes.value) : null;
        if (timed.checked && (!Number.isInteger(durationMin) || durationMin < 5)) throw new Error('Please enter a valid duration in minutes.');
        const s = subject();
        if (modeSel.value === 'real') {
          const exam = s.exams.find(e => e.path === examSel.value);
          if (!exam) throw new Error('No past exam selected.');
          status.textContent = 'Loading PDF …';
          const doc = await loadPdf(call, exam.path);
          const startPage = Number(startInput.value || 1), solutionStartPage = Number(solStartInput.value || 1);
          if (!Number.isInteger(startPage) || startPage < 1 || startPage > doc.numPages) throw new Error(`"Tasks start on page" must be between 1 and ${doc.numPages} (the PDF has ${doc.numPages} pages).`);
          if (!Number.isInteger(solutionStartPage) || solutionStartPage < 1) throw new Error('"Model solution starts on page" is invalid.');
          let vizTasks = [];
          try { status.textContent = 'Reading the exam structure …'; vizTasks = taskStructure(await extractText(doc, Array.from({ length: Math.min(doc.numPages - startPage + 1, 40) }, (_, i) => i + startPage))); } catch { /* animation only */ }
          const attempt = await call('create-real', { vizTasks, subject: s.name, examPath: exam.path, solutionPath: exam.solutionPath, durationMin, pageCount: doc.numPages, title: `${s.name} ${exam.name}`, startPage, solutionStartPage });
          go({ name: 'attempt', id: attempt.id });
        } else {
          const chosen = picked.map(examByPath).filter(Boolean).map(e => ({ value: e.path, dataset: { name: e.name, solution: e.solutionPath || '' } }));
          const examTexts = [], solutionTexts = [];
          for (const c of chosen.slice(0, 3)) {
            status.textContent = `Reading ${c.dataset.name} …`;
            const doc = await loadPdf(call, c.value);
            const p0 = Math.min((prefs[c.value] || {}).startPage || 1, doc.numPages);
            const pages = await extractText(doc, Array.from({ length: Math.min(doc.numPages - p0 + 1, 40) }, (_, i) => i + p0));
            examTexts.push({ name: c.dataset.name, text: pages.map(p => `[Page ${p.page}]\n${p.text}`).join('\n\n') });
            if (c.dataset.solution && solutionTexts.length < 2) {
              const sdoc = await loadPdf(call, c.dataset.solution);
              const s0 = Math.min((prefs[c.value] || {}).solutionStartPage || 1, sdoc.numPages);
              const spages = await extractText(sdoc, Array.from({ length: Math.min(sdoc.numPages - s0 + 1, 40) }, (_, i) => i + s0));
              solutionTexts.push({ name: c.dataset.name, text: spages.map(p => `[Page ${p.page}]\n${p.text}`).join('\n\n') });
            }
          }
          let scriptText = '', scriptName = null;
          if (scriptSel.value) {
            scriptName = scriptSel.selectedOptions[0].textContent;
            status.textContent = `Reading lecture notes ${scriptName} …`;
            const doc = await loadPdf(call, scriptSel.value);
            let pages = pagesInput.value.trim() ? parsePages(pagesInput.value, doc.numPages) : null;
            if (!pages) {
              const all = await extractText(doc, Array.from({ length: doc.numPages }, (_, i) => i + 1));
              const words = topics.value.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(w => w.length > 3);
              let picked = all;
              if (words.length && all.length > 60) {
                const scored = all.map(p => ({ p, score: words.reduce((n, w) => n + (p.text.toLowerCase().split(w).length - 1), 0) }));
                picked = scored.filter(x => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 60).map(x => x.p).sort((a, b) => a.page - b.page);
                if (!picked.length) picked = all.slice(0, 60);
              } else if (all.length > 60) picked = Array.from({ length: 60 }, (_, k) => all[Math.floor(k * all.length / 60)]); // spread over the whole script
              scriptText = picked.map(p => `[Notes p. ${p.page}]\n${p.text}`).join('\n\n');
            } else {
              const texts = await extractText(doc, pages);
              scriptText = texts.map(p => `[Notes p. ${p.page}]\n${p.text}`).join('\n\n');
            }
          }
          status.textContent = 'Starting exam creation …';
          const vizTopics = topicsForAnimation(topics.value, chosen.map(c => c.dataset.name), scriptText, examTexts);
          const attempt = await call('create-generated', { vizTopics, subject: s.name, size: sizeSel.value, durationMin, topics: topics.value.trim(), notes: notes.value.trim(), avoidPrevious: avoidPrev.checked, scriptText, scriptName, examTexts, solutionTexts });
          go({ name: 'attempt', id: attempt.id });
        }
      } catch (e) { if (!signal.aborted) { error.textContent = message(e); status.textContent = ''; } }
      finally { busy = false; if (!signal.aborted) startBtn.disabled = false; }
    }
    return card;
  }

  // =====================================================================
  async function renderAttempt(page, id, signal, go, review) {
    let attempt;
    try { attempt = await call('get-attempt', { id }); } catch (error) { page.replaceChildren(el('p', 'et-error', message(error))); return; }
    if (signal.aborted) return;
    const back = button('← Overview', () => go({ name: 'home' }), 'et-btn et-btn-ghost', signal);

    const reloadOnChange = (statuses, before) => {
      let leaving = false;
      const leave = async status => {
        if (leaving) return; leaving = true; listeners.delete(onEvent); clearInterval(timer);
        if (before && status) { try { await before(status); } catch { /* animation only */ } }
        if (!signal.aborted) go({ name: 'attempt', id });
      };
      const onEvent = e => {
        if (e.topic === 'attempt-changed' && e.data && e.data.id === id && !statuses.includes(e.data.status)) void leave(e.data.status);
        else if (e.topic === 'resync') void leave(null);
      };
      listeners.add(onEvent); signal.addEventListener('abort', () => listeners.delete(onEvent), { once: true });
      // Fallback poll in case a live notification was missed.
      const timer = setInterval(async () => {
        try { const a = await call('get-attempt', { id }); if (!signal.aborted && !statuses.includes(a.status)) void leave(a.status); } catch { /* keep polling */ }
      }, 8000);
      signal.addEventListener('abort', () => clearInterval(timer), { once: true });
    };

    if (attempt.status === 'generating' || attempt.status === 'grading') {
      const phase = attempt.status === 'generating' ? 'generation' : 'grading';
      const card = el('div', 'et-card et-busy');
      const host = el('div');
      // Structure shown in the animation: real tasks/sub-tasks when known, otherwise from the mode.
      const rnd = (() => { let a = 7; for (const ch of id) a = (a * 31 + ch.charCodeAt(0)) >>> 0; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; })();
      let tasks;
      if (phase === 'grading' && attempt.exam && Array.isArray(attempt.exam.tasks)) tasks = attempt.exam.tasks.map(t => Math.max(1, Math.min(5, countSubtasks(t.statement || '') || (t.type === 'mc' ? 1 : 2))));
      else if (phase === 'grading' && Array.isArray(attempt.vizTasks) && attempt.vizTasks.length) tasks = attempt.vizTasks.map(k => Math.max(1, Math.min(5, k)));
      else if (phase === 'grading') tasks = attempt.items.filter(it => it.kind === 'page' || it.kind === 'task').slice(0, 10).map(() => 1);
      else tasks = Array.from({ length: attempt.size === 'full' ? 6 : 4 }, () => 2 + Math.floor(rnd() * 3));
      if (!tasks.length) tasks = [2, 2, 2];
      const totalSubs = tasks.reduce((x, y) => x + y, 0);
      const sizeLabel = phase === 'generation' ? (attempt.size === 'full' ? 'Full exam' : 'Mini exam') : `${tasks.length} tasks · ${totalSubs} sub-tasks`;
      const loader = mountLoader(host, {
        kind: phase, seed: id, signal,
        title: phase === 'generation' ? 'Creating exam' : 'Grading exam',
        subtitle: phase === 'generation' ? `${attempt.subject} · ${sizeLabel}` : `${attempt.subject} · ${sizeLabel}`,
        topics: phase === 'generation' ? (attempt.vizTopics || []) : [],
        tasks,
      });
      const foot = el('div', 'et-busy-foot');
      foot.append(el('span', 'et-muted', 'You can leave this view, it keeps running in the background.'),
        button('Cancel', async () => { try { await call('cancel', { id }); } catch (error) { alertInline(card, error); } }, 'et-btn et-btn-ghost', signal));
      card.append(host, foot);
      page.append(back, card);

      let prog = null;
      const mmss = ms => { const sec = Math.max(0, Math.round(ms / 1000)); return `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}`; };
      const n = tasks.length;
      // Progress controller: the bar always moves; only its speed changes. It aims to reach the end
      // when the current best guess of the remaining time runs out (learned duration before the model
      // writes, live writing speed afterwards) and creeps slowly if the guess turns out too short.
      let shown = null, speed = 0, remS = null, lastTick = Date.now();
      const tick = () => {
        if (!prog) { loader.setStep(phase === 'generation' ? 'Starting …' : 'Preparing your submission …'); return; }
        const now = Date.now(), dt = Math.min(2, (now - lastTick) / 1000); lastTick = now;
        const elapsed = now - prog.startedAt, est = Math.max(20000, prog.estimateMs);
        const thinkMs = prog.thinkMs || est * 0.5, writeMs = prog.writeMs || est * 0.5;
        // Phase 1: the model reads and thinks, nothing written yet. The bar stays in the reading part
        // (generation up to 20 %, grading up to 6 %) until the first text really arrives.
        const planning = !prog.writing && !prog.retry;
        const cap = planning ? (phase === 'generation' ? 0.2 : 0.06) : 0.97;
        let rem, overdue = false;
        if (planning) {
          const thinkRem = (thinkMs - elapsed) / 1000;
          overdue = elapsed > thinkMs * 1.15 + 5000;
          rem = Math.max(thinkRem, overdue ? 10 : 3) + writeMs / 1000;
          if (phase !== 'generation') loader.setNote('Reading your answers …');
        } else if (prog.retry && prog.retryStartedAt) {
          // The first answer did not pass the checks (e.g. a mini exam that was too long): the model writes it again.
          const again = (now - prog.retryStartedAt) / 1000;
          const firstWriteS = Math.max(20, (prog.retryStartedAt - (prog.writeStartedAt || prog.startedAt)) / 1000);
          const frac = prog.firstChars ? Math.min(1, prog.chars / prog.firstChars) : Math.min(0.95, again / firstWriteS);
          rem = frac > 0.03 && again > 2 ? again / frac * (1 - frac) : Math.max(5, firstWriteS - again);
          loader.setNote(phase === 'generation' ? 'First draft failed the checks · writing a corrected version …' : 'Answer was incomplete · grading again …');
        } else {
          if (phase !== 'generation') loader.setNote('');
          const writeS = (now - prog.writeStartedAt) / 1000;
          rem = writeMs / 1000 - writeS; // learned writing time
          const itemsTotal = phase === 'generation' ? n : totalSubs;
          const fracChars = prog.expectedChars ? Math.min(1, prog.chars / prog.expectedChars) : 0;
          const fracItems = itemsTotal ? Math.min(1, (prog.items || 0) / itemsTotal) : 0;
          const frac = Math.max(fracChars, fracItems * 0.9);
          if (frac > 0.03 && writeS > 2) {
            const live = writeS / frac * (1 - frac);
            const trust = Math.min(1, frac / 0.25); // the live guess gets more weight as writing goes on
            rem = trust * live + (1 - trust) * Math.max(rem, live * 0.5);
          }
          overdue = rem < 3 && writeS > writeMs / 1000 * 1.15 + 5;
        }
        rem = Math.max(rem, 3); // overdue: keep a few seconds of slow creep instead of stopping
        remS = remS == null ? rem : Math.max(0, remS - dt) + (rem - Math.max(0, remS - dt)) * Math.min(1, dt * 0.6);
        if (shown == null) shown = Math.min(cap, Math.max(0, elapsed / (elapsed + rem * 1000))); // reopened mid-run
        const goal = planning ? cap + 0.005 : 0.985;
        const horizon = planning ? Math.max(3, (thinkMs - elapsed) / 1000) : remS;
        const want = planning && overdue ? Math.max(0, goal - shown) * 0.03 : Math.max(0.002, (goal - shown) / (horizon + 1)); // per second
        speed += (want - speed) * Math.min(1, dt * 0.8);
        shown = Math.min(cap, shown + Math.max(planning ? 0 : 0.0006, speed) * dt * (shown > 0.95 ? 0.3 : 1));
        loader.setTarget(shown);
        const leftMs = remS * 1000;
        loader.setTimes(`ELAPSED ${mmss(elapsed)}`, overdue ? 'TAKING LONGER THAN USUAL' : leftMs > 4000 ? `≈ ${mmss(leftMs)} LEFT${prog.estimateKnown || prog.writing ? '' : ' (rough)'}` : 'ALMOST DONE');
      };
      tick();
      const timer = setInterval(tick, 250); signal.addEventListener('abort', () => clearInterval(timer), { once: true });
      const onProg = e => { if (e.topic !== 'progress' || !e.data || e.data.id !== id || e.data.phase !== phase) return; prog = e.data; tick(); };
      listeners.add(onProg); signal.addEventListener('abort', () => listeners.delete(onProg), { once: true });
      void call('get-progress', { id }).then(p => { if (!signal.aborted && p && p.phase === phase) { prog = p; tick(); } }).catch(() => {});
      reloadOnChange([attempt.status], async status => {
        if (status !== 'ready' && status !== 'graded') return;
        clearInterval(timer); loader.setTimes(`ELAPSED ${mmss(prog ? Date.now() - prog.startedAt : 0)}`, 'DONE');
        await loader.finish();
      });
      return;
    }
    if (attempt.status === 'generate-failed') {
      const card = el('div', 'et-card');
      card.append(el('h2', '', 'Creation failed'), el('p', 'et-error', attempt.error || 'Unknown error'), el('p', 'et-muted', 'Start a new exam from the overview, perhaps with a smaller lecture notes excerpt.'));
      page.append(back, card); return;
    }
    if (attempt.status === 'graded' && !review) { renderResults(page, attempt, signal, go, back); return; }
    if (attempt.status === 'ready' && !review) { renderReady(page, attempt, signal, go, back); return; }
    if (attempt.status === 'grade-failed' && !review) {
      const card = el('div', 'et-card');
      const err = el('p', 'et-error', attempt.error || 'Unknown error');
      card.append(el('h2', '', 'Grading failed'), err);
      const actions = el('div', 'et-actions');
      actions.append(button('Grade again', async () => { try { await call('submit', { id }); go({ name: 'attempt', id }); } catch (error) { err.textContent = message(error); } }, 'et-btn et-btn-primary', signal),
        button('View submission', () => go({ name: 'attempt', id, review: true }), 'et-btn', signal));
      card.append(actions);
      page.append(back, card); return;
    }
    renderExam(page, attempt, signal, go, { readOnly: attempt.status !== 'running' });
  }

  function renderReady(page, attempt, signal, go, back) {
    const card = el('div', 'et-card et-center');
    card.append(el('h2', '', attempt.title));
    const items = attempt.mode === 'real' ? `${attempt.items.length} pages${attempt.startPage > 1 ? ` (from page ${attempt.startPage})` : ''}` : `${attempt.items.filter(i => i.kind === 'task').length} tasks`;
    card.append(el('p', '', `${items} · ${attempt.durationMin ? `${attempt.durationMin} minute time limit` : 'no time limit'}`));
    card.append(el('p', 'et-muted', 'Like in the real exam: no feedback while you work. You can jump freely between tasks and submit everything together at the end. The timer keeps running even if you leave this view. "Pause" stops it.'));
    const err = el('p', 'et-error');
    card.append(button('Start now', async () => { try { await call('start-attempt', { id: attempt.id }); go({ name: 'attempt', id: attempt.id }); } catch (error) { err.textContent = message(error); } }, 'et-btn et-btn-primary et-btn-large', signal), err);
    page.append(back, card);
  }

  // =====================================================================
  function renderExam(page, attempt, signal, go, { readOnly }) {
    const tools = createToolState(sheetTheme);
    const exam = attempt.exam || null;
    let index = 0;
    const pending = new Map(); // itemId -> {timer, patch}
    const saveErrors = el('p', 'et-error');

    // Header with timer and pause
    const header = el('div', 'et-exam-head');
    const title = el('div', 'et-exam-title', attempt.title);
    const clock = el('div', 'et-clock');
    const submitBtn = button('Submit', () => void submit(), 'et-btn et-btn-primary', signal);
    const pauseBtn = button('Pause', () => void togglePause(), 'et-btn', signal);
    const backBtn = button('← Overview', () => go({ name: 'home' }), 'et-btn et-btn-ghost', signal);
    header.append(backBtn, title, clock);
    if (!readOnly && attempt.startedAt) header.append(pauseBtn);
    header.append(readOnly ? button(attempt.status === 'graded' ? 'To results' : 'Back', () => go({ name: 'attempt', id: attempt.id }), 'et-btn', signal) : submitBtn);
    page.append(header, saveErrors);
    const overBanner = el('div', 'et-banner et-banner-danger', 'Time is up. Submit now, like in the real exam. (You can keep writing, but it will be noted.)');
    overBanner.hidden = true; page.append(overBanner);

    const body = el('div', 'et-exam');
    const nav = el('nav', 'et-nav');
    const main = el('div', 'et-main');
    body.append(nav, main);
    const pauseOverlay = el('div', 'et-card et-center et-pause');
    pauseOverlay.append(el('h2', '', 'Paused'), el('p', 'et-muted', 'The clock is stopped. The tasks are hidden until you continue.'),
      button('Continue', () => void togglePause(), 'et-btn et-btn-primary et-btn-large', signal));
    page.append(body, pauseOverlay);

    const pausedTotal = (now = Date.now()) => (attempt.pausedMs || 0) + (attempt.pausedAt ? now - Date.parse(attempt.pausedAt) : 0);
    function tick() {
      if (readOnly || !attempt.startedAt) return;
      const elapsed = Date.now() - Date.parse(attempt.startedAt) - pausedTotal();
      if (attempt.durationMin) {
        const left = attempt.durationMin * 60000 - elapsed;
        clock.textContent = `${attempt.pausedAt ? '⏸' : '⏱'} ${fmtClock(left)}`;
        clock.classList.toggle('et-clock-warn', left < 5 * 60000 && left >= 0);
        clock.classList.toggle('et-clock-over', left < 0);
        overBanner.hidden = left >= 0;
      } else clock.textContent = `${attempt.pausedAt ? '⏸' : '⏱'} ${fmtClock(elapsed)}`;
    }
    function syncPause() {
      const paused = !!attempt.pausedAt;
      body.hidden = paused; pauseOverlay.hidden = !paused;
      pauseBtn.textContent = paused ? 'Resume' : 'Pause';
      submitBtn.disabled = paused;
      tick();
    }
    let pauseBusy = false;
    async function togglePause() {
      if (pauseBusy) return; pauseBusy = true; pauseBtn.disabled = true;
      try {
        if (!attempt.pausedAt) await flushAll();
        const r = await call(attempt.pausedAt ? 'resume' : 'pause', { id: attempt.id });
        attempt.pausedAt = r.pausedAt; attempt.pausedMs = r.pausedMs;
        syncPause();
      } catch (error) { saveErrors.textContent = message(error); }
      finally { pauseBusy = false; pauseBtn.disabled = false; }
    }
    if (!readOnly && attempt.startedAt) {
      const timer = setInterval(tick, 1000); signal.addEventListener('abort', () => clearInterval(timer), { once: true });
    } else if (readOnly) clock.textContent = 'View only';
    syncPause();

    const hasWork = item => (item.ink && item.ink.strokes && item.ink.strokes.length) || (item.images && item.images.length) || (item.text && item.text.trim()) || (item.photos && item.photos.length) || (item.mc && item.mc.length);
    function renderNav() {
      nav.replaceChildren();
      attempt.items.forEach((item, i) => {
        const b = button('', () => select(i), `et-nav-item${i === index ? ' et-nav-active' : ''}`, signal);
        b.append(el('span', `et-dot${hasWork(item) ? ' et-dot-on' : ''}`), el('span', '', item.label));
        nav.append(b);
      });
      if (!readOnly) nav.append(button('+ Extra sheet', async () => {
        try { const item = await call('add-sheet', { id: attempt.id }); attempt.items.push(item); select(attempt.items.length - 1); } catch (error) { saveErrors.textContent = message(error); }
      }, 'et-btn et-btn-ghost et-btn-small', signal));
    }

    function schedule(item, patch, delay = 700) {
      const entry = pending.get(item.id) || { patch: {} };
      Object.assign(entry.patch, patch);
      clearTimeout(entry.timer);
      entry.timer = setTimeout(() => flushItem(item.id), delay);
      pending.set(item.id, entry);
    }
    async function flushItem(itemId) {
      const entry = pending.get(itemId); if (!entry) return;
      pending.delete(itemId); clearTimeout(entry.timer);
      try { await call('save-item', { id: attempt.id, itemId, ...entry.patch }); saveErrors.textContent = ''; }
      catch (error) { saveErrors.textContent = `Saving failed: ${message(error)}`; }
    }
    const flushAll = () => Promise.all([...pending.keys()].map(flushItem));
    signal.addEventListener('abort', () => { void flushAll(); }, { once: true });

    // Sheet background for an item: the original exam page or a blank sheet.
    const blankPage = { endless: true, width: PAGE_WIDTH, height: Math.round(PAGE_WIDTH * A4), draw: (c, w, h, theme) => { c.fillStyle = theme === 'dark' ? '#18181b' : '#ffffff'; c.fillRect(0, 0, w, h); } };
    async function pageFor(item) {
      if (item.kind === 'page') {
        const doc = await loadPdf(call, attempt.examPath);
        const aspect = await pageAspect(doc, item.page);
        return { width: PAGE_WIDTH, height: Math.round(PAGE_WIDTH * aspect), invertInDark: true, draw: (c, w, h) => drawPage(doc, item.page, c, w, h) };
      }
      return blankPage;
    }
    const photoCache = new Map();
    const imageSrc = im => {
      if (!photoCache.has(im.file)) photoCache.set(im.file, call('get-photo', { id: attempt.id, file: im.file }).then(r => r.dataUrl));
      return photoCache.get(im.file);
    };

    let itemController = null;
    let taskHidden = false; // split view: task column collapsed
    function select(i) {
      index = i;
      renderNav();
      itemController?.abort();
      itemController = new AbortController();
      const sub = AbortSignal.any([signal, itemController.signal]);
      main.replaceChildren();
      void renderItem(attempt.items[i], sub);
      main.scrollTop = 0;
    }

    async function renderItem(item, sub) {
      let figure = null;
      // Generated tasks: task on the left, a full-height sheet on the right.
      const split = item.kind === 'task' && !!exam;
      let left = main, right = main;
      if (split) {
        const wrap = el('div', `et-split${taskHidden ? ' et-split-collapsed' : ''}`);
        left = el('div', 'et-split-task'); right = el('div', 'et-split-sheet');
        wrap.append(left, right); main.append(wrap);
      }
      if (item.kind === 'task' && exam) {
        const task = exam.tasks[item.taskIndex];
        const card = el('div', 'et-task');
        card.append(el('h2', '', `${item.label}${task.title ? ` – ${task.title}` : ''}`));
        if (task.figure_svg) {
          const fig = el('div', 'et-figure'); const img = el('img'); img.alt = 'Task figure'; img.src = svgDataUrl(task.figure_svg); fig.append(img); card.append(fig);
          figure = () => svgToPng(task.figure_svg);
        }
        const statement = el('div', 'et-md'); card.append(statement);
        ctx.ui.mountMarkdown(statement, { text: task.statement }, { signal: sub });
        if (task.type === 'mc') {
          const opts = el('div', 'et-mc');
          const chosen = new Set(item.mc || []);
          task.options.forEach((o, k) => {
            const row = el('label', 'et-mc-option');
            const c = el('input'); c.type = 'checkbox'; c.checked = chosen.has(k); c.disabled = readOnly;
            c.addEventListener('change', () => { if (c.checked) chosen.add(k); else chosen.delete(k); item.mc = [...chosen].sort(); schedule(item, { mc: item.mc }, 0); renderNav(); }, { signal: sub });
            const text = el('div', 'et-md'); ctx.ui.mountMarkdown(text, { text: `**${String.fromCharCode(65 + k)})** ${o}` }, { signal: sub });
            row.append(c, text); opts.append(row);
          });
          card.append(opts);
        }
        left.append(card);
        const bar = el('div', 'et-split-bar');
        const toggle = button(taskHidden ? 'Show task ▸' : '◂ Hide task', () => {
          taskHidden = !taskHidden;
          right.parentElement.classList.toggle('et-split-collapsed', taskHidden);
          toggle.textContent = taskHidden ? 'Show task ▸' : '◂ Hide task';
        }, 'et-btn et-btn-ghost et-btn-small', sub);
        toggleTask = () => toggle.click();
        sub.addEventListener('abort', () => { if (toggleTask && toggleTask.button === toggle) toggleTask = null; }, { once: true });
        toggleTask.button = toggle;
        toggle.title = 'Cmd+Shift+S';
        bar.append(el('h3', 'et-sub', task.type === 'mc' ? 'Scratch sheet (optional)' : 'Your solution sheet'), toggle);
        right.append(bar);
      } else if (item.kind === 'sheet') main.append(el('h3', 'et-sub', item.label));

      const sheetHost = el('div', 'et-sheet-host'); right.append(sheetHost);
      try {
        const pg = await pageFor(item);
        if (sub.aborted) return;
        const sheet = mountSheet(sheetHost, {
          ui: ctx.ui, page: pg, strokes: normalizeInk(item.ink), images: item.images || [], tools, readOnly, signal: sub,
          imageSrc, storeImage: dataUrl => call('store-image', { id: attempt.id, dataUrl }),
          figure, autoFigure: !!figure && !item.figureInserted, fitWidth: item.kind !== 'page',
          onChange: d => { item.ink = { v: 2, strokes: d.strokes }; item.images = d.images; schedule(item, { ink: item.ink, images: item.images }); renderNav(); },
          onTheme: t => { sheetTheme = t; call('save-settings', { sheetTheme: t }).catch(() => {}); },
          onFigureInserted: () => { item.figureInserted = true; schedule(item, { figureInserted: true }, 0); },
        });
        activeSheet = sheet;
        sub.addEventListener('abort', () => { if (activeSheet === sheet) activeSheet = null; }, { once: true });
      } catch (error) { sheetHost.append(el('p', 'et-error', `Could not be loaded: ${message(error)}`)); }

      // Typed answer
      const textLabel = item.kind === 'page' ? `Typed answers for ${item.label} (optional, e.g. MC answers or final results)` : 'Typed answer (optional)';
      const textField = el('label', 'et-field');
      const ta = el('textarea', 'et-input'); ta.rows = 3; ta.value = item.text || ''; ta.readOnly = readOnly;
      ta.addEventListener('input', () => { item.text = ta.value; schedule(item, { text: ta.value }); }, { signal: sub });
      ta.addEventListener('blur', () => { if (!readOnly) renderNav(); }, { signal: sub });
      textField.append(el('span', 'et-label', textLabel), ta);
      left.append(textField);

      // Photos of paper solutions
      const photos = el('div', 'et-photos');
      const photoHead = el('div', 'et-inline');
      photoHead.append(el('span', 'et-label', 'Photos of your paper solution'));
      const fileInput = el('input'); fileInput.type = 'file'; fileInput.accept = 'image/*'; fileInput.multiple = true; fileInput.hidden = true;
      if (!readOnly) photoHead.append(button('Add photo', () => fileInput.click(), 'et-btn et-btn-small', sub), el('span', 'et-muted', 'or drop here'));
      const grid = el('div', 'et-photo-grid');
      photos.append(photoHead, fileInput, grid);
      left.append(photos);
      const showPhoto = async photo => {
        const tile = el('div', 'et-photo');
        const img = el('img'); img.alt = 'Photo'; tile.append(img);
        if (!readOnly) tile.append(button('×', async () => {
          try { await call('remove-photo', { id: attempt.id, itemId: item.id, photoId: photo.id }); item.photos = item.photos.filter(p => p.id !== photo.id); tile.remove(); renderNav(); } catch (error) { saveErrors.textContent = message(error); }
        }, 'et-photo-remove', sub));
        img.addEventListener('click', () => window.open(img.src, '_blank'), { signal: sub });
        grid.append(tile);
        try { const { dataUrl } = await call('get-photo', { id: attempt.id, file: photo.file }); if (!sub.aborted) img.src = dataUrl; } catch { tile.classList.add('et-photo-broken'); }
      };
      for (const p of item.photos || []) void showPhoto(p);
      const addFiles = async files => {
        for (const file of files) {
          if (!file.type.startsWith('image/') && !/\.(heic|jpe?g|png|webp)$/i.test(file.name || '')) continue;
          try {
            const dataUrl = await downscaleImage(file);
            const photo = await call('add-photo', { id: attempt.id, itemId: item.id, dataUrl });
            item.photos = [...(item.photos || []), photo];
            if (!sub.aborted) { void showPhoto(photo); renderNav(); }
          } catch (error) { saveErrors.textContent = message(error); }
        }
      };
      if (!readOnly) {
        fileInput.addEventListener('change', () => { void addFiles([...fileInput.files]); fileInput.value = ''; }, { signal: sub });
        photos.addEventListener('dragover', e => { if ([...e.dataTransfer.types].includes('Files')) { e.preventDefault(); photos.classList.add('et-drop'); } }, { signal: sub });
        photos.addEventListener('dragleave', () => photos.classList.remove('et-drop'), { signal: sub });
        photos.addEventListener('drop', e => { e.preventDefault(); photos.classList.remove('et-drop'); void addFiles([...e.dataTransfer.files]); }, { signal: sub });
      }

      // prev / next
      const pager = el('div', 'et-pager');
      const prev = button('← Previous', () => select(index - 1), 'et-btn', sub); prev.disabled = index === 0;
      const next = button('Next →', () => select(index + 1), 'et-btn', sub); next.disabled = index >= attempt.items.length - 1;
      pager.append(prev, el('span', 'et-muted', `${index + 1} / ${attempt.items.length}`), next);
      left.append(pager);
    }

    let submitting = false;
    async function submit() {
      if (submitting || attempt.pausedAt) return;
      if (submitBtn.dataset.confirm !== '1') {
        const empty = attempt.items.filter(i => !hasWork(i)).length;
        submitBtn.dataset.confirm = '1';
        submitBtn.textContent = empty ? `Really submit? (${empty} empty)` : 'Really submit?';
        setTimeout(() => { if (!submitting) { submitBtn.dataset.confirm = ''; submitBtn.textContent = 'Submit'; } }, 4000);
        return;
      }
      submitting = true; submitBtn.disabled = true; pauseBtn.disabled = true;
      try {
        await flushAll();
        let n = 0;
        for (const item of attempt.items) {
          n++;
          submitBtn.textContent = `Preparing submission (${n}/${attempt.items.length}) …`;
          const strokes = normalizeInk(item.ink), images = item.images || [];
          if (item.kind !== 'page' && !strokes.length && !images.length) continue;
          const dataUrl = await exportSheet({ page: await pageFor(item), strokes, images, imageSrc });
          await call('upload-render', { id: attempt.id, name: `item-${item.id}`, dataUrl });
        }
        let solutionRenders = 0;
        if (attempt.mode === 'real' && attempt.solutionPath) {
          const sdoc = await loadPdf(call, attempt.solutionPath);
          const first = Math.min(Math.max(1, attempt.solutionStartPage || 1), sdoc.numPages);
          const last = Math.min(sdoc.numPages, first + 39);
          for (let p = first; p <= last; p++) {
            submitBtn.textContent = `Loading model solution (${p - first + 1}/${last - first + 1}) …`;
            const aspect = await pageAspect(sdoc, p);
            const pg = { width: PAGE_WIDTH, height: Math.round(PAGE_WIDTH * aspect), draw: (c, w, h) => drawPage(sdoc, p, c, w, h) };
            const dataUrl = await exportSheet({ page: pg, strokes: [], images: [], imageSrc });
            await call('upload-render', { id: attempt.id, name: `solution-${solutionRenders}`, dataUrl });
            solutionRenders++;
          }
        }
        await call('submit', { id: attempt.id, solutionRenders });
        go({ name: 'attempt', id: attempt.id });
      } catch (error) {
        saveErrors.textContent = `Submission failed: ${message(error)}`;
        submitting = false; submitBtn.disabled = false; pauseBtn.disabled = false; submitBtn.dataset.confirm = ''; submitBtn.textContent = 'Submit';
      }
    }

    select(0);
  }

  // =====================================================================
  function renderResults(page, attempt, signal, go, back) {
    const g = attempt.grading;
    const head = el('div', 'et-head');
    head.append(back, el('h1', 'et-title', attempt.title));
    page.append(head);
    const counts = g.tasks.reduce((c, t) => { c[t.status] = (c[t.status] || 0) + 1; return c; }, {});
    const meta = el('p', 'et-muted', `${fmtDate(attempt.submittedAt)} · ${attempt.durationMin ? `time limit ${attempt.durationMin} min` : 'no time limit'}${attempt.usedMinutes != null ? ` · used ${attempt.usedMinutes} min` : ''}`);
    const score = el('div', 'et-score');
    score.append(el('span', 'et-chip et-chip-ok', `✅ ${counts.correct || 0} correct`), el('span', 'et-chip et-chip-bad', `❌ ${counts.wrong || 0} wrong`), el('span', 'et-chip', `⬜ ${counts.unanswered || 0} unanswered`));
    page.append(meta, score);
    if (g.summary) { const sum = el('div', 'et-card et-md'); ctx.ui.mountMarkdown(sum, { text: g.summary }, { signal }); page.append(sum); }
    for (const t of g.tasks) {
      const card = el('div', `et-card et-result et-result-${t.status === 'correct' ? 'ok' : t.status === 'wrong' ? 'bad' : 'skip'}`);
      const h = el('div', 'et-result-head');
      h.append(el('h3', '', t.task), el('span', `et-chip ${t.status === 'correct' ? 'et-chip-ok' : t.status === 'wrong' ? 'et-chip-bad' : ''}`, t.status));
      card.append(h);
      if (t.errorLocation) { const f = el('div', 'et-md et-error-location'); ctx.ui.mountMarkdown(f, { text: `**Where it went wrong:** ${t.errorLocation}` }, { signal }); card.append(f); }
      if (t.explanation) { const e = el('div', 'et-md'); ctx.ui.mountMarkdown(e, { text: t.explanation }, { signal }); card.append(e); }
      if (t.concepts && t.concepts.length) card.append(el('div', 'et-muted', `Concepts: ${t.concepts.join(', ')}`));
      page.append(card);
    }
    if (attempt.exam) {
      const sol = el('div', 'et-card');
      sol.append(el('h2', '', 'Model solutions'));
      attempt.exam.tasks.forEach(task => {
        const d = el('details'); const s = el('summary', '', `${task.number}${task.title ? ` – ${task.title}` : ''}`);
        const body = el('div', 'et-md'); d.append(s, body);
        let mounted = false;
        d.addEventListener('toggle', () => { if (d.open && !mounted) { mounted = true; ctx.ui.mountMarkdown(body, { text: task.type === 'mc' ? `Correct: ${task.correct.map(k => String.fromCharCode(65 + k)).join(', ')}\n\n${task.solution}` : task.solution }, { signal }); } }, { signal });
        sol.append(d);
      });
      page.append(sol);
    }
    const actions = el('div', 'et-actions');
    if (counts.wrong) {
      const cardStatus = el('p', 'et-muted');
      const cardsBtn = button('Mistakes as flashcard file', async () => {
        cardsBtn.disabled = true; cardStatus.textContent = 'Creating flashcards from your knowledge mistakes …';
        try {
          const r = await call('export-cards', { id: attempt.id });
          cardStatus.textContent = r.written ? `Saved: ${r.path} (${r.count} facts). Import it in Flashcards with "Generate from file…".` : r.reason;
        } catch (error) { cardStatus.textContent = ''; alertInline(page, error); }
        finally { if (!signal.aborted) cardsBtn.disabled = false; }
      }, 'et-btn', signal);
      cardsBtn.title = 'Only knowledge and understanding mistakes, no calculation mistakes. Writes a Markdown file to <subject>/Flashcards/.';
      actions.append(cardsBtn);
      page.append(actions, cardStatus);
    } else page.append(actions);
    actions.append(button('View submission', () => go({ name: 'attempt', id: attempt.id, review: true }), 'et-btn', signal),
      button('Grade again', async () => { try { await call('submit', { id: attempt.id }); go({ name: 'attempt', id: attempt.id }); } catch (error) { alertInline(page, error); } }, 'et-btn et-btn-ghost', signal));
  }

  // =====================================================================
  function mountSettings(container, hostSignal) {
    const signal = AbortSignal.any([hostSignal, ctx.signal].filter(Boolean));
    const root = el('div', 'et-root et-settings');
    const rowsHost = el('div'), modelHost = el('div', 'et-model'), error = el('p', 'et-error');
    const pickRow = el('div', 'et-inline et-pick-row');
    const pickBtn = button('Choose folder …', async () => {
      pickBtn.disabled = true;
      try { const r = await call('choose-folder'); if (r && r.path) await save({ root: r.path }); }
      catch (e) { error.textContent = message(e); }
      finally { pickBtn.disabled = false; }
    }, 'et-btn', signal);
    pickRow.append(pickBtn, el('span', 'et-muted', 'Opens the folder dialog (macOS). You can also enter the path below.'));
    root.append(pickRow, rowsHost, modelHost, error); container.append(root);
    let settings = null, rowsHandle = null, followHandle = null, modelPicker = null, thinkingPicker = null, catalog = null;
    const save = async patch => {
      try { settings = await call('save-settings', patch); error.textContent = ''; update(); }
      catch (e) { error.textContent = message(e); throw e; }
    };
    const rows = () => [
      { key: 'root', label: 'Exam folder', description: 'One subfolder per subject with past exams (2023.pdf), solutions (2023_solution.pdf) and optionally lecture notes (…notes….pdf).', type: 'text', value: settings.root || '', onChange: v => save({ root: v }) },
      { key: 'feedTeaching', label: 'Pass weak spots to Teaching', description: 'Adds your weak spots as extra text to Probe, Teacher and Practice. The original prompts stay unchanged.', type: 'toggle', value: settings.feedTeaching, onChange: v => save({ feedTeaching: v }) },
      { key: 'exportMarkdown', label: 'Save results as Markdown', description: 'Writes Results/… .md and Weak spots.md into the subject folder (e.g. for a notes app).', type: 'toggle', value: settings.exportMarkdown, onChange: v => save({ exportMarkdown: v }) },
      { key: 'miniMinutes', label: 'Default duration mini exam (min)', type: 'number', min: 5, max: 600, step: 5, value: settings.miniMinutes, onChange: v => save({ miniMinutes: Number(v) }) },
      { key: 'fullMinutes', label: 'Default duration full exam (min)', type: 'number', min: 5, max: 600, step: 5, value: settings.fullMinutes, onChange: v => save({ fullMinutes: Number(v) }) },
    ];
    const followRow = () => ({ key: 'followStrong', label: 'Model for creation and grading', description: 'Use the Strong slot (recommended: a model that reads handwriting well)', type: 'toggle', value: !settings.modelOverride,
      onChange: async follow => {
        if (follow) await save({ modelOverride: null, thinkingOverride: null });
        else if (catalog?.slots?.strong?.model) await save({ modelOverride: catalog.slots.strong.model, thinkingOverride: catalog.slots.strong.thinkingLevel ?? null });
      } });
    const pickers = el('div', 'et-pickers'); const mSlot = el('div'), tSlot = el('div'); pickers.append(mSlot, tSlot);
    const followSlot = el('div'); modelHost.append(followSlot, pickers);
    function update() {
      rowsHandle?.update({ rows: rows() });
      followHandle?.update({ rows: [followRow()] });
      pickers.hidden = !settings.modelOverride;
      modelPicker?.update({ value: settings.modelOverride || undefined });
      thinkingPicker?.update({ model: settings.modelOverride || undefined, value: settings.thinkingOverride ?? undefined, disabled: !settings.modelOverride });
    }
    (async () => {
      try {
        const state = await call('get-state'); if (signal.aborted) return;
        settings = state.settings;
        rowsHandle = ctx.ui.mountSettingsRows(rowsHost, { rows: rows() }, { signal });
        followHandle = ctx.ui.mountSettingsRows(followSlot, { rows: [followRow()] }, { signal });
        modelPicker = ctx.ui.mountModelPicker(mSlot, { value: settings.modelOverride || undefined, onChange: v => save({ modelOverride: v, thinkingOverride: null }) }, { signal });
        thinkingPicker = ctx.ui.mountThinkingPicker(tSlot, { model: settings.modelOverride || undefined, value: settings.thinkingOverride ?? undefined, onChange: v => save({ thinkingOverride: v }) }, { signal });
        update();
        catalog = await call('get-catalog');
      } catch (e) { if (!signal.aborted) error.textContent = message(e); }
    })();
    return () => root.remove();
  }
}
