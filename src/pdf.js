// PDF loading/rendering with a bundled pdf.js running on the main thread.
// A real worker would need its own authorised request in the desktop app, so
// the worker module is bundled and registered as pdf.js' "fake worker".
import * as pdfjs from 'pdfjs-dist/build/pdf.mjs';
import * as pdfWorker from 'pdfjs-dist/build/pdf.worker.mjs';

const ASSETS = '/api/plugins/exam-trainer/assets/';
const cache = new Map();

function ensureWorker() {
  if (!globalThis.pdfjsWorker) globalThis.pdfjsWorker = pdfWorker;
}
function base64ToBytes(base64) {
  const bin = atob(base64), bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/** Load (and cache) a PDF from the exam folder by its relative path. */
export function loadPdf(call, rel) {
  if (!cache.has(rel)) {
    const promise = (async () => {
      ensureWorker();
      const { base64 } = await call('read-pdf', { path: rel });
      const origin = globalThis.location?.origin || '';
      const task = pdfjs.getDocument({
        data: base64ToBytes(base64),
        useWorkerFetch: false,
        isEvalSupported: false,
        standardFontDataUrl: `${origin}${ASSETS}standard_fonts/`,
        cMapUrl: `${origin}${ASSETS}cmaps/`,
        cMapPacked: true,
        wasmUrl: `${origin}${ASSETS}wasm/`,
      });
      return task.promise;
    })();
    promise.catch(() => cache.delete(rel));
    cache.set(rel, promise);
  }
  return cache.get(rel);
}

/** Page aspect ratio height/width (page numbers start at 1). */
export async function pageAspect(doc, pageNo) {
  const page = await doc.getPage(pageNo);
  const vp = page.getViewport({ scale: 1 });
  return vp.height / vp.width;
}

/** Draw a page onto a 2D context of the given pixel size (white background). */
export async function drawPage(doc, pageNo, ctx2d, width, height) {
  const page = await doc.getPage(pageNo);
  const base = page.getViewport({ scale: 1 });
  const viewport = page.getViewport({ scale: width / base.width });
  ctx2d.save();
  ctx2d.fillStyle = '#fff';
  ctx2d.fillRect(0, 0, width, height);
  ctx2d.restore();
  // Passing the context (and canvas: null) keeps rendering on this canvas instead of an offscreen worker.
  await page.render({ canvasContext: ctx2d, canvas: null, viewport }).promise;
}

/** Extract plain text of selected pages (1-based page numbers). */
export async function extractText(doc, pages) {
  const out = [];
  for (const n of pages) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    let text = '';
    for (const item of content.items) { if ('str' in item) text += item.str + (item.hasEOL ? '\n' : ' '); }
    out.push({ page: n, text: text.replace(/[ \t]+/g, ' ').trim() });
  }
  return out;
}
