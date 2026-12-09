// Method palette and symbols, point placement/drag/nudge, the points layer, the loupe and the ID prompt.
import { app, on, emit, edit, beginEdit, endEdit, refresh, $, el, uid, imageById, pointByUid, mapToPixel, methodById, sortMethods, toast } from './state.js';
import { apply, mul } from './georef.js';
import { canvasLayer, screenMatrix, imageAt, drawImages } from './overlay.js';
import { suggestId, nextAutoId } from './ocr.js';
import { labelText, drawLabels, drawUnder, drawOver, labelAt } from './labels.js';

const U = 24;
const symbols = new Map(); // method id -> {path: Path2D, d, rule, box} | {img}
let pointsLayer, idOverlay;

export async function loadMethods() {
  try {
    app.methods = await (await fetch('config/methods.json', { cache: 'no-cache' })).json();
  } catch {
    app.methods = [{ id: 'ANN', name: 'Annet', symbol: 'symbols/ann.svg', order: 99 }];
    toast('config/methods.json kunne ikke leses', 'err');
  }
  app.methods.forEach((m, i) => (m.order ??= i + 1));
  app.activeMethod = app.methods[0]?.id;
  const parser = new DOMParser();
  await Promise.all(app.methods.map(async (m) => {
    try {
      if (/\.svg$/i.test(m.symbol)) {
        const doc = parser.parseFromString(await (await fetch(m.symbol, { cache: 'no-cache' })).text(), 'image/svg+xml');
        const p = doc.getElementById('symbol');
        const box = (doc.documentElement.getAttribute('viewBox') || '0 0 24 24').split(/[\s,]+/).map(Number);
        if (p) return symbols.set(m.id, { d: p.getAttribute('d'), rule: p.getAttribute('fill-rule') || 'nonzero', box, path: new Path2D(p.getAttribute('d')) });
      }
      // Any other image (PNG, SVG without #symbol) is drawn as a bitmap.
      const img = new Image();
      img.src = m.symbol;
      await img.decode();
      symbols.set(m.id, { img });
    } catch {
      console.warn('Symbol mangler for', m.id, m.symbol);
    }
  }));
}

// Inline icon for palette and table.
export function methodIcon(id, cls = 'msym') {
  const s = symbols.get(id);
  if (s?.img) return el('img', { src: s.img.src, class: cls, alt: id });
  if (!s) return el('span', { class: 'badge' }, id);
  const ns = 'http://www.w3.org/2000/svg', svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
  svg.setAttribute('viewBox', s.box.join(' '));
  svg.setAttribute('class', cls);
  path.setAttribute('d', s.d);
  path.setAttribute('fill-rule', s.rule);
  svg.append(path);
  return svg;
}

// Slots as in GeoFeLa: primary on the coordinate (0), others stacked above; "above"/"below" methods take the slots next to it.
export function layout(methods) {
  const list = sortMethods(methods.filter((id) => methodById(id)));
  const above = list.filter((id) => methodById(id).slot === 'above'), below = list.filter((id) => methodById(id).slot === 'below');
  const normal = list.filter((id) => !above.includes(id) && !below.includes(id));
  const special = [...above, ...below];
  const primary = normal.length ? normal.shift() : special.shift();
  if (!primary) return [];
  const out = [{ id: primary, slot: 0 }];
  let up = 1;
  const a = above.filter((x) => x !== primary), b = below.filter((x) => x !== primary);
  a.forEach((id) => out.push({ id, slot: up++ }));
  b.forEach((id, i) => out.push({ id, slot: normal.length || a.length ? -1 - i : up++ }));
  normal.forEach((id) => out.push({ id, slot: up++ }));
  return out;
}

function drawSymbol(ctx, id, x, y, px) {
  const s = symbols.get(id);
  if (!s) {
    ctx.fillStyle = '#111';
    ctx.font = `bold ${px * 0.4}px system-ui`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(id, x + px / 2, y + px / 2);
    return;
  }
  if (s.img) return ctx.drawImage(s.img, x, y, px, px);
  const [bx, by, bw, bh] = s.box;
  ctx.save();
  ctx.translate(x, y);
  ctx.scale(px / bw, px / bh);
  ctx.translate(-bx, -by);
  ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--symbol-color') || '#000';
  ctx.fill(s.path, s.rule === 'evenodd' ? 'evenodd' : 'nonzero');
  ctx.restore();
}

// A stack of method tiles centred on (cx, cy), with a white halo; returns the label anchor.
export function drawStack(ctx, p, cx, cy, px, { tiles = true, selected = false } = {}) {
  const placed = layout(p.methods);
  if (!placed.length) placed.push({ id: null, slot: 0 });
  const top = Math.max(...placed.map((q) => q.slot)), bottom = Math.min(...placed.map((q) => q.slot));
  const left = cx - px / 2, upper = cy - (top + 0.5) * px, height = (top - bottom + 1) * px, rim = (2 * px) / U;
  ctx.fillStyle = 'rgba(17,24,39,.35)';
  ctx.fillRect(left - rim - 0.5, upper - rim - 0.5, px + 2 * rim + 1, height + 2 * rim + 1);
  ctx.fillStyle = '#fff';
  ctx.fillRect(left - rim, upper - rim, px + 2 * rim, height + 2 * rim);
  const css = getComputedStyle(document.documentElement);
  for (const { id, slot } of placed) {
    const ty = upper + (top - slot) * px;
    if (tiles) {
      ctx.fillStyle = css.getPropertyValue(p.verified ? '--tile-verified' : '--tile-unverified').trim();
      ctx.fillRect(left, ty, px, px);
    }
    if (id) drawSymbol(ctx, id, left, ty, px);
    else { ctx.strokeStyle = '#111'; ctx.lineWidth = px / 12; ctx.beginPath(); ctx.arc(cx, cy, px * 0.3, 0, Math.PI * 2); ctx.stroke(); }
  }
  if (selected) {
    const lw = (3 * px) / U;
    ctx.strokeStyle = css.getPropertyValue('--select').trim();
    ctx.lineWidth = lw;
    ctx.strokeRect(left - rim - lw / 2, upper - rim - lw / 2, px + 2 * rim + lw, height + 2 * rim + lw);
  }
  return { x: left + px + rim + 3, y: upper + height / 2, top, bottom };
}

function drawPoints(ctx, fs) {
  const S = screenMatrix(fs), r = fs.pixelRatio, s = app.doc.settings, px = s.symbolSize * r;
  const sel = new Set(app.selection), labels = [];
  ctx.globalAlpha = s.pointOpacity;
  const [w, h] = [ctx.canvas.width, ctx.canvas.height];
  for (const p of app.doc.points) {
    if (!Number.isFinite(p.E)) continue;
    const [x, y] = apply(S, p.E, p.N);
    if (x < -300 || y < -300 || x > w + 300 || y > h + 300) continue;
    drawUnder(ctx, p, x, y, px);
    const a = drawStack(ctx, p, x, y, px, { tiles: s.tiles, selected: sel.has(p.uid) });
    drawOver(ctx, p, x, y, px);
    const text = s.showLabels && labelText(p);
    if (text) labels.push({ p, text, x: a.x, y: a.y, cx: x, cy: y });
  }
  ctx.globalAlpha = 1;
  drawLabels(ctx, labels, r); // after all symbols, so labels stay on top
}

// Hit test in CSS pixels against each symbol stack (topmost first).
export function pointAtPixel(pixel, map = app.map) {
  const size = app.doc.settings.symbolSize;
  let best = null, bestD = Infinity;
  for (const p of app.doc.points) {
    if (!Number.isFinite(p.E)) continue;
    const c = map.getPixelFromCoordinate([p.E, p.N]);
    if (!c) continue;
    const placed = layout(p.methods), top = Math.max(0, ...placed.map((q) => q.slot)), bottom = Math.min(0, ...placed.map((q) => q.slot));
    const dx = pixel[0] - c[0], dy = pixel[1] - c[1];
    if (Math.abs(dx) > size / 2 + 2 || dy < -(top + 0.5) * size - 2 || dy > (0.5 - bottom) * size + 2) continue;
    const d = Math.hypot(dx, dy);
    if (d <= bestD) { best = p; bestD = d; }
  }
  return best;
}

export function initDigitize() {
  pointsLayer = canvasLayer(30, 'pts-layer', drawPoints);
  app.map.addLayer(pointsLayer);
  on('render', () => pointsLayer.changed());
  buildPalette();
  app.map.addInteraction(new ol.interaction.Pointer({ handleDownEvent: down, handleDragEvent: drag, handleUpEvent: up }));
  app.map.on('click', click);
  idOverlay = new ol.Overlay({ element: el('div', { class: 'id-prompt' }), positioning: 'bottom-left', offset: [12, -12], stopEvent: true });
  app.map.addOverlay(idOverlay);
  attachLoupe(app.map, {
    active: () => ['gcp', 'digitize', 'place'].includes(app.mode),
    direct: (ctx, S) => drawImages(ctx, S),
    markers: (ctx, S) => { for (const p of app.doc.points) if (Number.isFinite(p.E)) marker(ctx, apply(S, p.E, p.N), app.selection.includes(p.uid) ? '#1d4ed8' : '#dc2626'); emit('loupe-markers', { ctx, S }); },
  });
}

export function buildPalette() {
  const pal = $('#palette');
  pal.replaceChildren(
    ...app.methods.map((m, i) => el('button', { class: m.id === app.activeMethod ? 'active' : '', title: `${m.name}${i < 10 ? ` (tast ${(i + 1) % 10})` : ''}`, onclick: () => setMethod(m.id) }, methodIcon(m.id), m.id)),
    el('span', { class: 'hint', title: 'Klikk: nytt punkt · Alt+klikk: legg aktiv metode til punktet · Ctrl+klikk: velg flere · Delete sletter · piltaster flytter' }, 'Klikk: nytt punkt · Alt+klikk: legg til'),
  );
}
export function setMethod(id) {
  if (!methodById(id)) return;
  app.activeMethod = id;
  buildPalette();
  emit('method', id);
}

// ---- Placing, selecting and dragging points ----
let dragState = null;

function down(e) {
  // Drag a label aside (stored per point, in screen pixels from its default place).
  const lu = ['pan', 'digitize', 'quick'].includes(app.mode) && !e.originalEvent.altKey && labelAt(e.pixel);
  if (lu) {
    const p = pointByUid(lu);
    dragState = { label: p, before: beginEdit(), moved: false, start: e.pixel, orig: p.labelOffset ?? [0, 0] };
    return true;
  }
  if (!['pan', 'digitize'].includes(app.mode)) return false;
  const p = pointAtPixel(e.pixel);
  if (!p || e.originalEvent.altKey || e.originalEvent.ctrlKey || e.originalEvent.metaKey || e.originalEvent.shiftKey) return !!p;
  dragState = { p, before: beginEdit(), moved: false, offset: [0, 0] };
  const c = app.map.getPixelFromCoordinate([p.E, p.N]);
  dragState.offset = [c[0] - e.pixel[0], c[1] - e.pixel[1]];
  return true;
}
function drag(e) {
  if (!dragState) return;
  dragState.moved = true;
  if (dragState.label) {
    const { label: p, start, orig } = dragState;
    p.labelOffset = [orig[0] + e.pixel[0] - start[0], orig[1] + e.pixel[1] - start[1]];
    return refresh();
  }
  const [ox, oy] = dragState.offset;
  movePointTo(dragState.p, app.map.getCoordinateFromPixel([e.pixel[0] + ox, e.pixel[1] + oy]));
  refresh();
}
function up() {
  if (dragState) {
    if (dragState.moved) { endEdit(dragState.before); if (dragState.p) select([dragState.p.uid]); }
    dragState = null;
  }
  return false;
}

function movePointTo(p, [E, N]) {
  const img = p.sourceImage && imageById(p.sourceImage);
  if (img) [p.px, p.py] = mapToPixel(img, E, N);
  else [p.E, p.N] = [E, N];
}

function click(e) {
  if (!['pan', 'digitize'].includes(app.mode)) return;
  const ev = e.originalEvent, hit = pointAtPixel(e.pixel);
  if (hit) {
    if (ev.altKey && app.mode === 'digitize') {
      if (hit.methods.includes(app.activeMethod)) return toast(`${hit.id || 'Punktet'} har allerede ${app.activeMethod}`);
      edit(() => (hit.methods = sortMethods([...hit.methods, app.activeMethod])));
      return toast(`${app.activeMethod} lagt til ${hit.id || 'punktet'}`, 'ok');
    }
    if (ev.ctrlKey || ev.metaKey || ev.shiftKey) return select(app.selection.includes(hit.uid) ? app.selection.filter((u) => u !== hit.uid) : [...app.selection, hit.uid]);
    return select([hit.uid], true);
  }
  if (app.mode === 'pan') return select([]);
  if (ev.altKey) return;
  placePoint(e.coordinate);
}

export function placePoint(coord, viaImage = null) {
  commitIdPrompt();
  const where = viaImage ?? imageAt(coord);
  const p = { uid: uid(), id: '', methods: [app.activeMethod], surveys: [], strata: [], px: null, py: null, sourceImage: null, E: coord[0], N: coord[1], Z: null, zSource: '', verified: false, note: '', idSuggestion: null };
  if (where) Object.assign(p, { sourceImage: where.img.id, px: where.px, py: where.py });
  edit(() => app.doc.points.push(p));
  select([p.uid]);
  promptId(p);
  return p;
}

export function select(uids, fromMap = false) {
  app.selection = uids;
  emit('selection', { fromMap });
  emit('render');
}

export function deleteSelected() {
  if (!app.selection.length) return;
  const n = app.selection.length, set = new Set(app.selection);
  edit(() => (app.doc.points = app.doc.points.filter((p) => !set.has(p.uid))));
  select([]);
  toast(`${n} punkt slettet (Ctrl+Z angrer)`);
}

// Arrow keys: move selected points by screen pixels.
export function nudge(dx, dy) {
  const pts = app.selection.map(pointByUid).filter(Boolean);
  if (!pts.length) return false;
  edit(() => pts.forEach((p) => {
    const c = app.map.getPixelFromCoordinate([p.E, p.N]);
    movePointTo(p, app.map.getCoordinateFromPixel([c[0] + dx, c[1] + dy]));
  }));
  return true;
}

// ---- ID prompt: proposal pre-filled and highlighted; Enter confirms, typing overwrites ----
let prompting = null;

export function promptId(p) {
  if (!app.doc.settings.askId) return autoSuggest(p);
  const input = el('input', { type: 'text', value: nextAutoId(), title: 'Enter bekrefter, Esc hopper over' });
  const src = el('span', { class: 'src' }, 'auto');
  const box = idOverlay.getElement();
  box.replaceChildren(el('span', {}, 'ID:'), input, src);
  idOverlay.setPosition([p.E, p.N]);
  prompting = { p, input, typed: false };
  input.addEventListener('input', () => (prompting && (prompting.typed = true)));
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Enter') { e.preventDefault(); commitIdPrompt(true); }
    if (e.key === 'Escape') { e.preventDefault(); commitIdPrompt(false); }
  });
  setTimeout(() => { input.focus(); input.select(); }, 0);
  suggestId(p).then((s) => {
    if (!s || prompting?.p !== p || prompting.typed) return;
    input.value = s.id;
    src.textContent = s.source;
    input.select();
  });
}

async function autoSuggest(p) {
  const s = await suggestId(p);
  edit(() => (p.idSuggestion = s?.id ?? nextAutoId()));
}

// Enter: the ID is set. Otherwise (Esc, or the next click) the value stays as an unconfirmed proposal.
export function commitIdPrompt(confirm = false) {
  if (!prompting) return;
  const { p, input } = prompting, v = input.value.trim();
  prompting = null;
  idOverlay.setPosition(undefined);
  if (!pointByUid(p.uid)) return;
  edit(() => {
    if (confirm && v) { p.id = v; p.idSuggestion = null; } else if (v) p.idSuggestion = v;
  });
  app.map.getTargetElement().focus?.();
}

// ---- Loupe (magnifier) with crosshair ----
const FLAG = 'data-loupe';
let loupeOwner = null; // the map the pointer is over; both maps share one loupe canvas
export function attachLoupe(map, { active, direct, markers }) {
  const box = $('#loupe'), canvas = box.querySelector('canvas'), label = box.querySelector('span');
  const R = 200, dpr = window.devicePixelRatio || 1;
  canvas.width = canvas.height = R * dpr;
  canvas.style.width = canvas.style.height = R + 'px';
  let last = null;
  const show = (pixel, client) => {
    const s = app.doc.settings;
    if (!s.loupe || !active()) return (box.hidden = true);
    last = { pixel, client };
    box.hidden = false;
    const x = client[0] + 24 + R > innerWidth ? client[0] - R - 24 : client[0] + 24;
    const y = client[1] + 24 + R > innerHeight ? client[1] - R - 24 : client[1] + 24;
    box.style.left = x + 'px';
    box.style.top = y + 'px';
    label.textContent = `${s.loupeZoom}×`;
    draw(pixel, s.loupeZoom);
  };
  function draw(pixel, Z) {
    const ctx = canvas.getContext('2d'), vp = map.getViewport(), W = vp.clientWidth;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    // map -> loupe canvas: css = A·[E,N,1]; loupe = (css - pixel)·Z·dpr + R/2·dpr
    const c = map.getView().getCenter(), p0 = map.getPixelFromCoordinate(c), p1 = map.getPixelFromCoordinate([c[0] + 1, c[1]]), p2 = map.getPixelFromCoordinate([c[0], c[1] + 1]);
    if (!p0) return;
    const A = [p1[0] - p0[0], p2[0] - p0[0], 0, p1[1] - p0[1], p2[1] - p0[1], 0, 0, 0, 1];
    A[2] = p0[0] - A[0] * c[0] - A[1] * c[1];
    A[5] = p0[1] - A[3] * c[0] - A[4] * c[1];
    const k = Z * dpr, L = [k, 0, R * dpr / 2 - pixel[0] * k, 0, k, R * dpr / 2 - pixel[1] * k, 0, 0, 1];
    const S = mul(L, A);
    for (const cv of vp.querySelectorAll('canvas')) {
      const tag = cv.getAttribute(FLAG) ?? cv.parentElement?.className ?? '';
      if (/pts-layer|gcp-layer|handle-layer/.test(tag) || !cv.width) continue;
      if (/img-layer/.test(tag)) { direct(ctx, S); continue; }
      const ratio = cv.width / W, half = R / (2 * Z);
      ctx.globalAlpha = +(cv.parentElement?.style.opacity || cv.style.opacity || 1);
      ctx.imageSmoothingEnabled = false;
      ctx.drawImage(cv, (pixel[0] - half) * ratio, (pixel[1] - half) * ratio, 2 * half * ratio, 2 * half * ratio, 0, 0, canvas.width, canvas.height);
      ctx.globalAlpha = 1;
    }
    ctx.imageSmoothingEnabled = true;
    markers(ctx, S);
    const m = (R * dpr) / 2;
    ctx.strokeStyle = 'rgba(255,255,255,.9)';
    ctx.lineWidth = 3 * dpr;
    cross(ctx, m, 18 * dpr, 5 * dpr);
    ctx.strokeStyle = '#e11d48';
    ctx.lineWidth = 1 * dpr;
    cross(ctx, m, 18 * dpr, 5 * dpr);
  }
  map.on('pointermove', (e) => { loupeOwner = map; e.dragging ? (box.hidden = true) : show(e.pixel, [e.originalEvent.clientX, e.originalEvent.clientY]); });
  map.getViewport().addEventListener('pointerleave', () => { if (loupeOwner === map) box.hidden = true; });
  map.on('postrender', () => { if (last && !box.hidden && loupeOwner === map) draw(last.pixel, app.doc.settings.loupeZoom); });
}
function cross(ctx, m, len, gap) {
  ctx.beginPath();
  ctx.moveTo(m - len, m); ctx.lineTo(m - gap, m); ctx.moveTo(m + gap, m); ctx.lineTo(m + len, m);
  ctx.moveTo(m, m - len); ctx.lineTo(m, m - gap); ctx.moveTo(m, m + gap); ctx.lineTo(m, m + len);
  ctx.stroke();
}
export function marker(ctx, [x, y], color = '#dc2626', label) {
  const dpr = window.devicePixelRatio || 1;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 3 * dpr;
  ctx.beginPath(); ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2); ctx.stroke();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.5 * dpr;
  ctx.beginPath(); ctx.arc(x, y, 5 * dpr, 0, Math.PI * 2); ctx.moveTo(x - 8 * dpr, y); ctx.lineTo(x + 8 * dpr, y); ctx.moveTo(x, y - 8 * dpr); ctx.lineTo(x, y + 8 * dpr); ctx.stroke();
  if (label) { ctx.font = `700 ${11 * dpr}px system-ui`; ctx.fillStyle = color; ctx.fillText(label, x + 7 * dpr, y - 7 * dpr); }
}
