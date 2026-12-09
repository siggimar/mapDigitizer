// Shared state, event bus, undo/redo, CRS definitions and small DOM helpers.
import { apply, solveImage } from './georef.js';
import { normalize } from './borehole.js';

export const SCHEMA_VERSION = 2;
export const APP_VERSION = '1.1.0';
export const ZONES = { 25832: 'EUREF89 UTM32', 25833: 'EUREF89 UTM33', 25835: 'EUREF89 UTM35' };

// CRS: EUREF89 UTM, WGS84 UTM (GeoTIFF), NGO1948 axes I–VIII (Oslo meridian; approximate datum shift).
for (const z of [32, 33, 35]) {
  proj4.defs(`EPSG:258${z}`, `+proj=utm +zone=${z} +ellps=GRS80 +towgs84=0,0,0,0,0,0,0 +units=m +no_defs`);
  proj4.defs(`EPSG:326${z}`, `+proj=utm +zone=${z} +datum=WGS84 +units=m +no_defs`);
}
export const NGO_AXES = [-4.666666666666667, -2.333333333333333, 0, 2.5, 6.166666666666667, 10.16666666666667, 14.16666666666667, 18.33333333333333];
NGO_AXES.forEach((lon, i) =>
  proj4.defs(`EPSG:${27391 + i}`, `+proj=tmerc +lat_0=58 +lon_0=${lon} +k=1 +x_0=0 +y_0=0 +a=6377492.018 +rf=299.1528128 +towgs84=278.3,93,474.5,7.889,0.05,-6.61,6.21 +pm=oslo +units=m +no_defs`),
);
ol.proj.proj4.register(proj4);

export const convert = (xy, from, to) => (from === to ? [...xy] : proj4(`EPSG:${from}`, `EPSG:${to}`, xy));

export function newDoc(epsg = 25833) {
  return {
    epsg,
    files: [], // {id, name, type, size}
    images: [], // {id, fileId, name, page, dpi, ops, width, height, visible, opacity, locked, georef:{rough, gcps, method}}
    points: [], // {uid, id, methods, surveys:[{method, top, depth, stop}], strata:[{from, to, material, certainty}], px, py, sourceImage, E, N, Z, zSource, zDtm, verified, note, idSuggestion, labelOffset}
    settings: {
      idPrefix: 'B', idStart: 1, idRegex: '^[A-Za-z]{0,3}\\d{1,4}[A-Za-z]?$', idRadius: 30, ocr: true, askId: true,
      csvSep: ';', csvDecimal: ',', symbolSize: 22, pointOpacity: 1, showLabels: true, tiles: true,
      loupe: true, loupeZoom: 6, snap: false, split: true, pdfDpi: 200,
      labelFields: ['id'], labelStyle: 'halo', labelSize: 12, declutter: true, markMissing: false, quickField: 'peat',
      peatColors: false, dtmCompare: false, dtmLimit: 2,
    },
    layers: { base: null, overlays: {} },
    view: null,
  };
}

export const app = {
  map: null,
  doc: newDoc(),
  mode: 'pan',
  rasters: new Map(), // image id -> {canvas, text:[{str,x,y,w,h}]}
  blobs: new Map(), // file id -> original Blob
  selection: [], // point uids in click order
  activeImage: null,
  methods: [],
  stopCodes: [],
  materials: [],
  activeMethod: null,
  dirty: false,
  fileHandle: null,
  projectName: 'Uten navn',
  savedAt: null,
};

const bus = new EventTarget();
export const on = (name, fn) => bus.addEventListener(name, (e) => fn(e.detail));
export const emit = (name, detail) => bus.dispatchEvent(new CustomEvent(name, { detail }));

// Undo/redo: JSON snapshots of the editable parts of the document.
const undoStack = [], redoStack = [];
const snap = () => JSON.stringify({ epsg: app.doc.epsg, files: app.doc.files, images: app.doc.images, points: app.doc.points });

export function edit(fn) {
  const before = snap();
  const result = fn();
  endEdit(before);
  return result;
}
export const beginEdit = snap;
export function endEdit(before) {
  if (before === snap()) return refresh();
  undoStack.push(before);
  if (undoStack.length > 300) undoStack.shift();
  redoStack.length = 0;
  changed();
}

function restore(s) {
  const prevEpsg = app.doc.epsg;
  Object.assign(app.doc, JSON.parse(s));
  const uids = new Set(app.doc.points.map((p) => p.uid));
  app.selection = app.selection.filter((u) => uids.has(u));
  if (!imageById(app.activeImage)) app.activeImage = app.doc.images.at(-1)?.id ?? null;
  if (prevEpsg !== app.doc.epsg) emit('zone', { from: prevEpsg, to: app.doc.epsg });
  changed();
}
export function undo() {
  if (!undoStack.length) return toast('Ingenting å angre');
  redoStack.push(snap());
  restore(undoStack.pop());
}
export function redo() {
  if (!redoStack.length) return toast('Ingenting å gjøre om');
  undoStack.push(snap());
  restore(redoStack.pop());
}
export function resetHistory() {
  undoStack.length = redoStack.length = 0;
}
export const canUndo = () => undoStack.length > 0;
export const canRedo = () => redoStack.length > 0;

export function changed() {
  app.dirty = true;
  derive();
  emit('change');
  emit('render');
}
export function refresh() {
  derive();
  emit('render');
}

// Transforms are cached per image on the georef JSON; point E/N are derived from pixel positions.
const tcache = new Map();
export function transformOf(img) {
  const key = JSON.stringify(img.georef) + img.width + 'x' + img.height;
  const c = tcache.get(img.id);
  if (c?.key === key) return c.t;
  const t = solveImage(img.georef, img.width, img.height);
  tcache.set(img.id, { key, t });
  return t;
}
export const imageById = (id) => app.doc.images.find((i) => i.id === id);
export const pointByUid = (uid) => app.doc.points.find((p) => p.uid === uid);

export function derive() {
  for (const p of app.doc.points) {
    normalize(p);
    const img = p.sourceImage && imageById(p.sourceImage);
    if (img) [p.E, p.N] = apply(transformOf(img).M, p.px, p.py);
  }
}
export const pixelToMap = (img, px, py) => apply(transformOf(img).M, px, py);
export const mapToPixel = (img, E, N) => apply(transformOf(img).Mi, E, N);

export const uid = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);

// DOM helpers.
export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
export function el(tag, attrs = {}, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v == null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'class') e.className = v;
    else if (k === 'html') e.innerHTML = v;
    else if (k in e && typeof v !== 'string') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c != null && c !== false) e.append(c instanceof Node ? c : String(c));
  return e;
}

// Norwegian number formatting/parsing (comma decimal, accepts both).
export const fmt = (v, d = 2) => (Number.isFinite(v) ? v.toFixed(d).replace('.', ',') : '');
export const num = (s) => {
  const v = parseFloat(String(s ?? '').trim().replace(/\s/g, '').replace(',', '.'));
  return Number.isFinite(v) ? v : null;
};

let toastTimer;
export function toast(msg, kind = 'info', ms = 3500) {
  const t = $('#toast');
  t.textContent = msg;
  t.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), ms);
}

// Modal dialog; resolves with the clicked button's value (or null on Esc/close).
export function dialog({ title, body, buttons = [{ label: 'OK', value: true, primary: true }], wide = false }) {
  return new Promise((resolve) => {
    const d = el('dialog', { class: wide ? 'wide' : '' });
    const form = el('form', { method: 'dialog' });
    const content = typeof body === 'string' ? el('div', { html: body }) : body;
    const foot = el('footer', {}, buttons.map((b) => el('button', { type: 'button', class: b.primary ? 'primary' : '', onclick: () => close(b.value) }, b.label)));
    form.append(el('h2', {}, title), content, foot);
    d.append(form);
    document.body.append(d);
    const close = (v) => { d.close(); d.remove(); resolve(v); };
    d.addEventListener('cancel', (e) => { e.preventDefault(); close(null); });
    form.addEventListener('submit', (e) => { e.preventDefault(); close(buttons.find((b) => b.primary)?.value ?? true); });
    d.showModal();
    content.querySelector('input,select,textarea')?.focus();
  });
}

export function download(blob, name) {
  const a = el('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1000);
}

export const methodById = (id) => app.methods.find((m) => m.id === id);
export const sortMethods = (ids) => [...ids].sort((a, b) => (methodById(a)?.order ?? 99) - (methodById(b)?.order ?? 99));
