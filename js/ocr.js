// Borehole ID proposals: PDF text near the point, else Tesseract OCR on a crop, else auto-increment.
import { app, edit, el, imageById, dialog, toast, methodById } from './state.js';

const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export function nextAutoId(extra = []) {
  const s = app.doc.settings, prefix = s.idPrefix ?? '';
  const re = new RegExp(`^${esc(prefix)}(\\d+)$`, 'i');
  let max = (s.idStart ?? 1) - 1;
  for (const id of [...app.doc.points.flatMap((p) => [p.id, p.idSuggestion]), ...extra]) {
    const m = id && re.exec(id);
    if (m) max = Math.max(max, +m[1]);
  }
  return prefix + (max + 1);
}

const regex = () => { try { return new RegExp(app.doc.settings.idRegex); } catch { return /^[A-Za-z]{0,3}\d{1,4}[A-Za-z]?$/; } };
const radiusPx = (img) => (app.doc.settings.idRadius ?? 30) * (img.dpi || 200) / 72;
const boxDist = (b, x, y) => Math.hypot(Math.max(b.x - x, 0, x - (b.x + b.w)), Math.max(b.y - y, 0, y - (b.y + b.h)));
// Nearest first; with an ID prefix (e.g. "B") set, tokens without it count as three times as far.
const score = (t) => { const pre = app.doc.settings.idPrefix; return t.d * (pre && !t.id.toUpperCase().startsWith(pre.toUpperCase()) ? 3 : 1); };
const usedIds = (p) => new Set(app.doc.points.filter((q) => q !== p && q.id).map((q) => q.id.toUpperCase()));

export async function suggestId(p) {
  const img = p.sourceImage && imageById(p.sourceImage), r = img && app.rasters.get(img.id);
  if (!r) return null;
  const re = regex(), R = radiusPx(img), used = usedIds(p);
  if (r.text?.length) {
    const hits = r.text.map((t) => ({ id: t.str.trim(), d: boxDist(t, p.px, p.py) }))
      .filter((t) => re.test(t.id) && t.d <= R).sort((a, b) => score(a) - score(b));
    const hit = hits.find((h) => !used.has(h.id.toUpperCase())) ?? hits[0];
    if (hit) return { id: hit.id, source: 'PDF-tekst' };
  }
  if (app.doc.settings.ocr) {
    try {
      const id = await (queue = queue.catch(() => {}).then(() => ocrNear(r.canvas, p.px, p.py, R, re, used)));
      if (id) return { id, source: 'OCR' };
    } catch (e) {
      console.warn('OCR feilet', e);
      toast('OCR feilet: ' + e.message, 'warn');
    }
  }
  return null;
}

// Tesseract is loaded on first use, from lib/tesseract (no CDN); jobs run one at a time.
let workerP = null, queue = Promise.resolve();
function loadScript(src) {
  return new Promise((ok, fail) => document.head.append(el('script', { src, onload: ok, onerror: () => fail(new Error('Kunne ikke laste ' + src)) })));
}
function worker() {
  workerP ??= (async () => {
    if (!window.Tesseract) await loadScript('lib/tesseract/tesseract.min.js');
    const abs = (p) => new URL(p, location.href).href;
    const w = await Tesseract.createWorker('eng', 1, { workerPath: abs('lib/tesseract/worker.min.js'), corePath: abs('lib/tesseract/core'), langPath: abs('lib/tesseract/lang'), gzip: true });
    await w.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-,.' });
    return w;
  })().catch((e) => { workerP = null; throw e; });
  return workerP;
}

async function ocrNear(src, px, py, R, re, used) {
  const k = 3, x0 = Math.max(0, Math.round(px - R)), y0 = Math.max(0, Math.round(py - R));
  const w = Math.min(src.width, Math.round(px + R)) - x0, h = Math.min(src.height, Math.round(py + R)) - y0;
  if (w < 8 || h < 8) return null;
  const c = el('canvas', { width: w * k, height: h * k }), ctx = c.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.drawImage(src, x0, y0, w, h, 0, 0, w * k, h * k);
  // Blank out the symbol itself so its rings are not read as O/0.
  ctx.beginPath();
  ctx.arc((px - x0) * k, (py - y0) * k, R * 0.18 * k, 0, Math.PI * 2);
  ctx.fill();
  // Uniform-block mode reads short labels best; sparse mode is a second try when no candidate has the ID prefix.
  const tw = await worker(), cx = (px - x0) * k, cy = (py - y0) * k, pre = (app.doc.settings.idPrefix || '').toUpperCase();
  let hits = [];
  for (const psm of ['6', '11']) {
    await tw.setParameters({ tessedit_pageseg_mode: psm });
    const { data } = await tw.recognize(c);
    const words = data.words ?? (data.blocks ?? []).flatMap((b) => b.paragraphs.flatMap((pp) => pp.lines.flatMap((l) => l.words)));
    hits.push(...words.map((wd) => ({ id: wd.text.replace(/^[^A-Za-z0-9]+|[^A-Za-z0-9]+$/g, ''), conf: wd.confidence, d: boxDist({ x: wd.bbox.x0, y: wd.bbox.y0, w: wd.bbox.x1 - wd.bbox.x0, h: wd.bbox.y1 - wd.bbox.y0 }, cx, cy) / k }))
      .filter((t) => t.id && re.test(t.id) && t.conf > 35));
    if (!pre || hits.some((t) => t.id.toUpperCase().startsWith(pre))) break;
  }
  hits = hits.sort((a, b) => score(a) - score(b));
  return (hits.find((t) => !used.has(t.id.toUpperCase())) ?? hits[0])?.id ?? null;
}

// Batch: proposals for every point without ID, shown in a review list before anything changes.
export async function batchSuggest() {
  const pts = app.doc.points.filter((p) => !p.id);
  if (!pts.length) return toast('Alle punkter har ID');
  toast(`Finner forslag for ${pts.length} punkt …`, 'info', 60000);
  const rows = [], extra = [];
  for (const p of pts) {
    const s = (await suggestId(p)) ?? { id: p.idSuggestion || nextAutoId(extra), source: p.idSuggestion ? 'tidligere forslag' : 'auto' };
    extra.push(s.id);
    rows.push({ p, ...s });
  }
  toast('Forslag klare', 'ok');
  const body = el('div', { class: 'review-list' }, el('table', {},
    el('thead', {}, el('tr', {}, el('th', {}, 'Bruk'), el('th', {}, 'Metode'), el('th', {}, 'Kilde-bilde'), el('th', {}, 'Forslag'), el('th', {}, 'Kilde'))),
    el('tbody', {}, rows.map((r) => {
      r.cb = el('input', { type: 'checkbox', checked: true });
      r.input = el('input', { type: 'text', value: r.id, class: 'suggest' });
      return el('tr', {}, el('td', {}, r.cb), el('td', {}, r.p.methods.map((m) => methodById(m)?.id ?? m).join('+')),
        el('td', {}, imageById(r.p.sourceImage)?.name ?? 'Kart'), el('td', {}, r.input), el('td', {}, r.source));
    }))));
  if (!(await dialog({ title: `Foreslåtte ID-er (${rows.length})`, body, wide: true, buttons: [{ label: 'Avbryt', value: false }, { label: 'Bruk valgte', value: true, primary: true }] }))) return;
  edit(() => rows.forEach((r) => { if (r.cb.checked && r.input.value.trim()) { r.p.id = r.input.value.trim(); r.p.idSuggestion = null; } }));
}

// Start Tesseract early when digitizing on a raster without a text layer.
export function warmup() {
  const r = app.rasters.get(app.activeImage);
  if (app.doc.settings.ocr && r && !r.text?.length) worker().catch(() => {});
}
