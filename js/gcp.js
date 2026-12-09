// Georeferencing panel: numeric rough placement, control points (split view, typed UTM/NGO, snapping), residual table.
import { app, on, emit, edit, beginEdit, endEdit, refresh, $, el, fmt, num, toast, convert, transformOf, imageById, pixelToMap, NGO_AXES } from './state.js';
import { apply, mul, MIN_POINTS } from './georef.js';
import { canvasLayer, screenMatrix, drawRaster, initialPlacement } from './overlay.js';
import { attachLoupe, marker, drawStack, placePoint, select, layout } from './digitize.js';
import { snapConfig } from './layers.js';

const FLIP = [1, 0, 0, 0, -1, 0, 0, 0, 1]; // image pixel -> split-view coordinates (y up)
const pending = { px: null, py: null, E: null, N: null };
let imgMap = null, imgViewId = null, sel = null, lastView = 'map', snapBroken = false;
const ui = {};
const TYPES = { auto: 'Automatisk', helmert: 'Helmert (2+ punkt)', affine: 'Affin (3+ punkt)', projective: 'Projektiv (4+ punkt)' };
const TYPE_NAME = { rough: 'Grovplassering', shift: 'Grovplassering + 1 punkt (forskyvning)', helmert: 'Helmert (likedannet)', affine: 'Affin', projective: 'Projektiv' };

const active = () => imageById(app.activeImage);
const resClass = (r, rms) => (r == null ? '' : r > Math.max(2 * (rms ?? 0), 1) ? 'res-bad' : r > Math.max(rms ?? 0, 0.5) ? 'res-mid' : '');

export function initGcp() {
  buildTab();
  const gcpLayer = canvasLayer(35, 'gcp-layer', drawMainMarkers);
  app.map.addLayer(gcpLayer);
  on('render', () => { gcpLayer.changed(); imgMap?.render(); updateFields(); });
  on('change', renderTable);
  on('active-image', () => { clearPending(); sel = null; renderTab(); syncSplit(); });
  on('mode', (m) => { if (m === 'gcp' && active()?.splitDone) delete active().splitDone; syncSplit(); }); // G reopens the split view
  $('#imgview-done').onclick = splitDone;
  on('rough-changed', updateFields);
  on('loupe-markers', ({ ctx, S }) => { if (app.mode === 'gcp') gcpMarkersMap(ctx, S, true); });
  app.map.on('click', (e) => app.mode === 'gcp' && mapClick(e));
  app.map.addInteraction(new ol.interaction.Pointer({ handleDownEvent: (e) => gcpDown(e, 'map'), handleDragEvent: gcpDrag, handleUpEvent: gcpUp }));
  renderTab();
}

// ---- Panel ----
function buildTab() {
  const tab = $('#tab-georef');
  const s = app.doc.settings;
  ui.imageSel = el('select', { onchange: (e) => emit('set-active-image', e.target.value) });
  ui.status = el('div', { class: 'box' });
  const f = (key, step) => (ui[key] = el('input', { type: 'text', inputmode: 'decimal', title: step, onchange: () => setRough(key) }));
  ui.lock = el('input', { type: 'checkbox', checked: true });
  ui.scaleDen = el('input', { type: 'text', value: '1000', inputmode: 'numeric' });
  ui.scanDpi = el('input', { type: 'text', value: '200', inputmode: 'numeric' });
  ui.method = el('select', { onchange: (e) => withImage((img) => edit(() => (img.georef.method = e.target.value))) }, Object.entries(TYPES).map(([k, v]) => el('option', { value: k }, v)));
  ui.inputCrs = el('select', { onchange: renderPending },
    el('option', { value: 'utm' }, 'EUREF89 UTM (arbeids-CRS)'),
    NGO_AXES.map((_, i) => el('option', { value: 27391 + i }, `NGO1948 akse ${['I', 'II', 'III', 'IV', 'V', 'VI', 'VII', 'VIII'][i]} (EPSG:${27391 + i})`)));
  ui.snap = el('input', { type: 'checkbox', checked: s.snap, onchange: (e) => { s.snap = e.target.checked; snapBroken = false; } });
  let opBefore = null; // snapshot from the first move, so the whole drag is one undo step
  ui.opacity = el('input', { type: 'range', min: 0, max: 100, title: 'Gjennomsiktighet for aktivt kart', oninput: (e) => { const img = active(); if (img) { opBefore ??= beginEdit(); img.opacity = e.target.value / 100; ui.opVal.textContent = `${e.target.value} %`; emit('render'); } }, onchange: () => { if (opBefore) endEdit(opBefore); opBefore = null; } });
  ui.opVal = el('span', { class: 'note' });
  ui.reopen = el('button', { class: 'small', hidden: true, title: 'Viser bildet ved siden av kartet igjen (samme som G)', onclick: () => { delete active()?.splitDone; emit('set-mode', 'gcp'); } }, 'Åpne delt visning');
  ui.split = el('input', { type: 'checkbox', checked: s.split ?? true, onchange: (e) => { s.split = e.target.checked; syncSplit(); } });
  ui.pending = el('div', { class: 'box' });
  ui.table = el('table', { id: 'gcp-table' });
  tab.append(
    el('div', { class: 'field' }, el('strong', {}, 'Aktivt kart'), ui.imageSel),
    el('div', { class: 'field' }, el('span', {}, 'Synlighet'), el('div', { class: 'row opacity-row' }, ui.opacity, ui.opVal)),
    ui.status,
    el('h3', {}, 'Grovplassering'),
    (ui.roughNote = el('div', { class: 'note warn', title: 'Grovplasseringen brukes igjen hvis kontrollpunktene slås av.' })),
    el('div', { class: 'field' }, el('span', {}, 'Senter Ø / N'), el('div', { class: 'row' }, f('cx', 'Øst (m)'), f('cy', 'Nord (m)'))),
    el('div', { class: 'field' }, el('span', {}, 'Skala X / Y'), el('div', { class: 'row' }, f('sx', 'm per bildepiksel'), f('sy', 'm per bildepiksel'), el('span', { class: 'note' }, 'm/px'))),
    el('label', { class: 'row note' }, ui.lock, 'Lås forholdet mellom X og Y'),
    el('div', { class: 'field' }, el('span', {}, 'Rotasjon (°)'), f('rot', 'Grader mot klokka')),
    el('div', { class: 'field' }, el('span', {}, 'Fra målestokk'), el('div', { class: 'row' }, '1:', ui.scaleDen, 'DPI', ui.scanDpi, el('button', { class: 'small', onclick: scaleFromMap }, 'Sett skala'))),
    el('div', { class: 'row', title: 'I kartet (Grovplassering): dra for å flytte, hjørner skalerer (Shift = behold forhold), rund hank roterer.' },
      el('button', { class: 'small', onclick: () => withImage((img) => edit(() => initialPlacement(img))) }, 'Tilpass til kartvinduet'), el('span', { class: 'note' }, 'eller dra i kartet')),
    el('h3', {}, 'Kontrollpunkter'),
    el('div', { class: 'field' }, el('span', {}, 'Transformasjon'), ui.method),
    el('div', { class: 'field', title: 'NGO1948 → EUREF89 regnes om med proj4 (7-parameter) og er tilnærmet (typisk ~1 m).' }, el('span', {}, 'Koordinater i'), ui.inputCrs),
    el('div', { class: 'row' }, el('label', { class: 'row' }, ui.split, 'Delt visning (bilde | kart)'), ui.reopen),
    el('label', { class: 'row' }, ui.snap, 'Fest kartklikk til grensepunkt (Matrikkel)'),
    ui.pending,
    el('div', { style: 'overflow:auto' }, ui.table),
    el('p', { class: 'note', title: 'Et punkt uten kryss er bare kontrollpunkt: residualen vises, men det påvirker ikke tilpasningen. Piltaster flytter valgt punkt 1 skjermpiksel (Shift: 10).' }, 'Uten kryss: bare kontroll · piltaster flytter'),
  );
}

function withImage(fn) {
  const img = active();
  if (!img) return toast('Importer eller velg et kart først', 'warn');
  if (img.locked) return toast('Kartet er låst', 'warn');
  fn(img);
}

function setRough(key) {
  withImage((img) => {
    const v = num(ui[key].value);
    if (v == null || ((key === 'sx' || key === 'sy') && v <= 0)) return updateFields(true);
    edit(() => {
      const r = img.georef.rough, ratio = r.sy / r.sx;
      r[key] = v;
      if (ui.lock.checked && key === 'sx') r.sy = v * ratio;
      if (ui.lock.checked && key === 'sy') r.sx = v / ratio;
    });
  });
}

function scaleFromMap() {
  withImage((img) => {
    const den = num(ui.scaleDen.value), dpi = num(ui.scanDpi.value);
    if (!den || !dpi) return toast('Oppgi målestokk og DPI', 'warn');
    const s = (den * 0.0254) / dpi;
    edit(() => Object.assign(img.georef.rough, { sx: s, sy: s }));
    toast(`Skala satt til ${fmt(s, 4)} m/px`, 'ok');
  });
}

function updateFields(force = false) {
  const img = active();
  if (!img || !ui.cx) return;
  const r = img.georef.rough, over = !['rough', 'shift'].includes(transformOf(img).type);
  for (const [k, d] of [['cx', 2], ['cy', 2], ['sx', 5], ['sy', 5], ['rot', 3]]) {
    if (force || document.activeElement !== ui[k]) ui[k].value = fmt(r[k], d);
    ui[k].disabled = over || img.locked;
  }
  ui.roughNote.textContent = over ? 'Overstyrt av kontrollpunktene.' : img.locked ? 'Kartet er låst.' : '';
}

function renderTab() {
  const imgs = app.doc.images;
  ui.imageSel.replaceChildren(...(imgs.length ? imgs.map((i) => el('option', { value: i.id, selected: i.id === app.activeImage }, i.name)) : [el('option', {}, '(ingen kart)')]));
  const img = active();
  if (img) {
    ui.method.value = img.georef.method ?? 'auto';
    if (img.dpi) ui.scanDpi.value = String(img.dpi);
  }
  updateFields(true);
  renderTable();
  renderPending();
}
on('change', () => { if (ui.imageSel && ui.imageSel.options.length !== Math.max(1, app.doc.images.length)) renderTab(); });

function renderTable() {
  if (!ui.table) return;
  const img = active();
  ui.opacity.disabled = !img;
  ui.opacity.value = String(Math.round((img?.opacity ?? 1) * 100));
  ui.opVal.textContent = img ? `${ui.opacity.value} %` : '';
  if (!img) {
    ui.status.replaceChildren(el('span', { class: 'note' }, 'Ingen kart valgt.'));
    return ui.table.replaceChildren();
  }
  const t = transformOf(img), g = img.georef, nOn = g.gcps.filter((c) => c.on).length;
  const need = g.method !== 'auto' && nOn < MIN_POINTS[g.method] ? el('div', { class: 'note warn' }, `${TYPES[g.method]} trenger flere aktive punkt – bruker ${TYPE_NAME[t.type]}.`) : null;
  ui.status.replaceChildren(
    el('div', { class: 'row' }, el('strong', {}, TYPE_NAME[t.type]), t.rms != null ? el('span', { class: 'rms' }, `RMS ${fmt(t.rms, 3)} m`) : null,
      t.dof === 0 && t.type !== 'rough' && t.type !== 'shift' ? el('span', { class: 'badge warn' }, 'ingen overbestemmelse') : null),
    el('div', { class: 'note' }, `${nOn} aktive av ${g.gcps.length} kontrollpunkt${g.source ? ` · fra ${g.source}` : ''}${img.locked ? ' · låst' : ''}`), ...(need ? [need] : []));
  ui.table.replaceChildren(
    el('thead', {}, el('tr', {}, ['#', 'På', 'Bilde x', 'Bilde y', 'Ø', 'N', 'dØ', 'dN', 'Res (m)', ''].map((h, i) => el('th', { class: i >= 2 && i <= 8 ? 'num' : '' }, h)))),
    el('tbody', {}, g.gcps.map((c, i) => {
      const r = t.residuals[i];
      const cell = (key) => el('input', { type: 'text', value: fmt(c[key], key === 'px' || key === 'py' ? 1 : 3), onchange: (e) => { const v = num(e.target.value); if (v != null) edit(() => (c[key] = v)); } });
      return el('tr', { class: `${sel?.index === i && sel?.img === img.id ? 'sel' : ''} ${c.on ? '' : 'off'}`, onclick: (e) => { if (e.target.closest('input,button')) return; sel = { img: img.id, index: i }; renderTable(); emit('render'); } },
        el('td', {}, String(i + 1)),
        el('td', {}, el('input', { type: 'checkbox', checked: c.on, onchange: (e) => edit(() => (c.on = e.target.checked)) })),
        el('td', { class: 'num' }, cell('px')), el('td', { class: 'num' }, cell('py')), el('td', { class: 'num' }, cell('E')), el('td', { class: 'num' }, cell('N')),
        el('td', { class: 'num' }, r ? fmt(r.dE, 3) : ''), el('td', { class: 'num' }, r ? fmt(r.dN, 3) : ''),
        el('td', { class: `num ${resClass(r?.r, t.rms)}` }, r ? fmt(r.r, 3) : ''),
        el('td', {}, el('button', { class: 'small danger', title: 'Slett', onclick: () => edit(() => g.gcps.splice(i, 1)) }, '✕')));
    })),
  );
}

function renderPending() {
  if (!ui.pending) return;
  const img = active(), ngo = ui.inputCrs.value !== 'utm';
  if (!img) return ui.pending.replaceChildren(el('span', { class: 'note' }, 'Importer et kart for å legge inn kontrollpunkter.'));
  const e = el('input', { type: 'text', placeholder: ngo ? 'Y (øst)' : 'Ø', inputmode: 'decimal' });
  const n = el('input', { type: 'text', placeholder: ngo ? 'X (nord)' : 'N', inputmode: 'decimal' });
  if (Number.isFinite(pending.E) && !ngo) { e.value = fmt(pending.E, 3); n.value = fmt(pending.N, 3); }
  const add = () => {
    const a = num(e.value), b = num(n.value);
    if (a == null || b == null) return toast('Skriv inn begge koordinatene', 'warn');
    const [E, N] = ngo ? convert([a, b], +ui.inputCrs.value, app.doc.epsg) : [a, b];
    pending.E = E; pending.N = N;
    pending.input = ngo ? { epsg: +ui.inputCrs.value, x: b, y: a } : null;
    tryCommit(true);
  };
  [e, n].forEach((i) => i.addEventListener('keydown', (ev) => ev.key === 'Enter' && (ev.preventDefault(), add())));
  const msg = pending.px != null
    ? `Bildepunkt (x ${fmt(pending.px, 1)}, y ${fmt(pending.py, 1)}): klikk i kartet eller skriv Ø/N`
    : Number.isFinite(pending.E) ? `Kartpunkt (Ø ${fmt(pending.E, 2)}, N ${fmt(pending.N, 2)}): klikk samme sted i bildet` : app.mode === 'gcp' ? 'Klikk et kjent punkt i bildet, så i kartet' : 'Trykk G for å legge inn punkter';
  ui.pending.replaceChildren(el('div', { class: 'note' }, msg),
    ...(pending.px != null ? [el('div', { class: 'row' }, e, n, el('button', { class: 'small primary', onclick: add }, 'Legg til'), el('button', { class: 'small', onclick: () => { clearPending(); emit('render'); } }, 'Avbryt'))] : []));
}

function clearPending() {
  Object.assign(pending, { px: null, py: null, E: null, N: null, input: null });
  renderPending();
}
export function cancelPending() {
  const had = pending.px != null || Number.isFinite(pending.E);
  clearPending();
  emit('render');
  return had;
}

function tryCommit(typed = false) {
  const img = active();
  if (!img || pending.px == null || !Number.isFinite(pending.E)) return renderPending();
  if (img.locked) { clearPending(); return toast('Kartet er låst', 'warn'); }
  const c = { px: pending.px, py: pending.py, E: pending.E, N: pending.N, on: true, input: pending.input ?? null, typed };
  edit(() => img.georef.gcps.push(c));
  sel = { img: img.id, index: img.georef.gcps.length - 1 };
  clearPending();
  const t = transformOf(img);
  toast(`Kontrollpunkt ${img.georef.gcps.length} lagt til · ${TYPE_NAME[t.type]}${t.rms != null ? ` · RMS ${fmt(t.rms, 2)} m` : ''}`, 'ok');
}

// ---- Map side ----
async function mapClick(e) {
  if (hitGcp(e.pixel, 'map') != null) return;
  const img = active();
  if (!img) return toast('Importer et kart først', 'warn');
  let [E, N] = e.coordinate;
  if (app.doc.settings.snap) {
    const s = await snapToBoundaryPoint(E, N);
    if (s) { [E, N] = s; toast('Festet til grensepunkt', 'ok', 1500); }
  }
  // Without split view, a click on the image itself picks the image point first.
  if (pending.px == null && !app.doc.settings.split) {
    const t = transformOf(img), [px, py] = apply(t.Mi, ...e.coordinate);
    if (px >= 0 && py >= 0 && px <= img.width && py <= img.height) { Object.assign(pending, { px, py }); renderPending(); return emit('render'); }
  }
  Object.assign(pending, { E, N, input: null });
  tryCommit();
  emit('render');
}

async function snapToBoundaryPoint(E, N) {
  const cfg = snapConfig();
  if (!cfg || snapBroken) return null;
  const tol = 12 * app.map.getView().getResolution(), crs = `urn:ogc:def:crs:EPSG::${app.doc.epsg}`;
  const url = `${cfg.url}?service=WFS&version=2.0.0&request=GetFeature&typeNames=${cfg.typeName}&srsName=${crs}&bbox=${E - tol},${N - tol},${E + tol},${N + tol},${crs}&count=200`;
  try {
    const xml = new DOMParser().parseFromString(await (await fetch(url)).text(), 'application/xml');
    if (xml.getElementsByTagName('ows:Exception').length) throw new Error('WFS-feil');
    let best = null, bd = tol;
    for (const p of xml.getElementsByTagNameNS('http://www.opengis.net/gml/3.2', 'pos')) {
      const [x, y] = p.textContent.trim().split(/\s+/).map(Number), d = Math.hypot(x - E, y - N);
      if (d < bd) { bd = d; best = [x, y]; }
    }
    return best;
  } catch (err) {
    snapBroken = true;
    toast('Grensepunkt-tjenesten svarer ikke – snapping hoppes over', 'warn', 6000);
    console.warn(err);
    return null;
  }
}

function gcpMarkersMap(ctx, S, loupe = false) {
  const img = active();
  if (!img) return;
  const t = transformOf(img), dpr = loupe ? window.devicePixelRatio || 1 : 1;
  img.georef.gcps.forEach((c, i) => {
    if (!Number.isFinite(c.E)) return;
    const a = apply(S, c.E, c.N), b = apply(S, ...apply(t.M, c.px, c.py));
    ctx.strokeStyle = '#dc2626';
    ctx.lineWidth = 2 * dpr;
    ctx.beginPath(); ctx.moveTo(...a); ctx.lineTo(...b); ctx.stroke();
    const isSel = sel?.img === img.id && sel.index === i;
    marker(ctx, a, !c.on ? '#6b7280' : isSel ? '#1d4ed8' : '#16a34a', loupe ? null : `${i + 1}${t.residuals[i] ? ` (${fmt(t.residuals[i].r, 2)} m)` : ''}`);
  });
  if (Number.isFinite(pending.E)) marker(ctx, apply(S, pending.E, pending.N), '#f59e0b', loupe ? null : 'ny');
  if (pending.px != null && !app.doc.settings.split) marker(ctx, apply(S, ...apply(t.M, pending.px, pending.py)), '#f59e0b', loupe ? null : 'bilde');
}

function drawMainMarkers(ctx, fs) {
  if (app.mode !== 'gcp') return;
  const S = screenMatrix(fs, 1);
  ctx.scale(fs.pixelRatio, fs.pixelRatio);
  gcpMarkersMap(ctx, S);
}

// ---- Dragging control points (map: E/N, split view: px/py) ----
let dragGcp = null;
function hitGcp(pixel, where) {
  const img = active();
  if (!img || app.mode !== 'gcp') return null;
  const map = where === 'map' ? app.map : imgMap;
  const i = img.georef.gcps.findIndex((c) => {
    const coord = where === 'map' ? [c.E, c.N] : [c.px, -c.py];
    const p = Number.isFinite(coord[0]) && map.getPixelFromCoordinate(coord);
    return p && Math.hypot(p[0] - pixel[0], p[1] - pixel[1]) < 9;
  });
  return i >= 0 ? i : null;
}
function gcpDown(e, where) {
  lastView = where;
  const i = hitGcp(e.pixel, where), img = active();
  if (i == null || img.locked) return false;
  sel = { img: img.id, index: i };
  dragGcp = { i, where, before: beginEdit(), map: e.map };
  renderTable();
  emit('render');
  return true;
}
function gcpDrag(e) {
  if (!dragGcp) return;
  const c = active().georef.gcps[dragGcp.i];
  if (dragGcp.where === 'map') [c.E, c.N] = e.coordinate;
  else [c.px, c.py] = [e.coordinate[0], -e.coordinate[1]];
  refresh();
}
function gcpUp() {
  if (dragGcp) { endEdit(dragGcp.before); dragGcp = null; }
  return false;
}

export function nudgeGcp(dx, dy) {
  const img = active();
  if (!img || !sel || sel.img !== img.id || img.locked) return false;
  const c = img.georef.gcps[sel.index];
  if (!c) return false;
  edit(() => {
    if (lastView === 'img' && imgMap) {
      const p = imgMap.getPixelFromCoordinate([c.px, -c.py]), q = imgMap.getCoordinateFromPixel([p[0] + dx, p[1] + dy]);
      [c.px, c.py] = [q[0], -q[1]];
    } else {
      const p = app.map.getPixelFromCoordinate([c.E, c.N]);
      [c.E, c.N] = app.map.getCoordinateFromPixel([p[0] + dx, p[1] + dy]);
    }
  });
  return true;
}
export function deleteSelectedGcp() {
  const img = active();
  if (!img || !sel || sel.img !== img.id || !img.georef.gcps[sel.index]) return false;
  edit(() => img.georef.gcps.splice(sel.index, 1));
  sel = null;
  return true;
}

// ---- Split view: the active image in its own pixel space ----
// «Ferdig»: close the split view for this image (kept in the project); G or «Åpne delt visning» reopens it.
function splitDone() {
  const img = active();
  if (!img) return;
  img.splitDone = true;
  app.dirty = true;
  if (app.mode === 'gcp') emit('set-mode', 'pan'); else syncSplit();
  toast('Delt visning lukket. Trykk G for å åpne den igjen.', 'ok');
}

function syncSplit() {
  const img = active(), show = !!img && app.doc.settings.split && (app.mode === 'gcp' || (app.mode === 'digitize' && !img.splitDone)) && app.rasters.has(img?.id);
  $('#imgview').hidden = !show;
  if (ui.reopen) ui.reopen.hidden = !img?.splitDone || !app.doc.settings.split;
  if (show) {
    ensureImgMap();
    if (imgViewId !== img.id) {
      imgViewId = img.id;
      const proj = new ol.proj.Projection({ code: `pix-${img.id}`, units: 'pixels', extent: [0, -img.height, img.width, 0] });
      imgMap.setView(new ol.View({ projection: proj, constrainResolution: false, maxResolution: 64, minResolution: 1 / 32 }));
      setTimeout(() => { imgMap.updateSize(); imgMap.getView().fit([0, -img.height, img.width, 0], { padding: [10, 10, 10, 10] }); }, 0);
    }
    $('#imgview-title').textContent = img.name;
  }
  setTimeout(() => { app.map.updateSize(); imgMap?.updateSize(); }, 0);
}

function ensureImgMap() {
  if (imgMap) return;
  const raster = canvasLayer(10, 'img-layer', (ctx, fs) => {
    const img = active(), r = img && app.rasters.get(img.id);
    if (r) drawRaster(ctx, r.canvas, mul(screenMatrix(fs), FLIP), 1);
  });
  const marks = canvasLayer(30, 'gcp-layer', (ctx, fs) => { ctx.scale(fs.pixelRatio, fs.pixelRatio); imgMarkers(ctx, screenMatrix(fs, 1), false); });
  app.imgMap = imgMap = new ol.Map({ target: 'imgmap', layers: [raster, marks], controls: [new ol.control.Zoom()], interactions: ol.interaction.defaults.defaults({ doubleClickZoom: false }) });
  imgMap.addInteraction(new ol.interaction.Pointer({ handleDownEvent: (e) => gcpDown(e, 'img'), handleDragEvent: gcpDrag, handleUpEvent: gcpUp }));
  imgMap.on('click', imgClick);
  attachLoupe(imgMap, {
    active: () => ['gcp', 'digitize'].includes(app.mode),
    direct: (ctx, S) => { const img = active(), r = img && app.rasters.get(img.id); if (r) drawRaster(ctx, r.canvas, mul(S, FLIP), 1); },
    markers: (ctx, S) => imgMarkers(ctx, S, true),
  });
  imgMap.on('pointermove', (e) => { $('#st-coord').textContent = `Bilde x ${fmt(e.coordinate[0], 1)}  y ${fmt(-e.coordinate[1], 1)}`; });
}

function imgMarkers(ctx, S, loupe) {
  const img = active();
  if (!img) return;
  const dpr = loupe ? window.devicePixelRatio || 1 : 1, P = mul(S, FLIP);
  if (app.mode === 'digitize' && !loupe) {
    const sz = app.doc.settings.symbolSize;
    for (const p of app.doc.points) if (p.sourceImage === img.id) {
      const [x, y] = apply(P, p.px, p.py);
      drawStack(ctx, p, x, y, sz, { tiles: app.doc.settings.tiles, selected: app.selection.includes(p.uid) });
      const text = p.id || (p.idSuggestion ? p.idSuggestion + '?' : '');
      if (text && app.doc.settings.showLabels) { ctx.font = '700 12px system-ui'; ctx.lineWidth = 3; ctx.strokeStyle = '#fff'; ctx.strokeText(text, x + sz / 2 + 5, y + 4); ctx.fillStyle = '#111'; ctx.fillText(text, x + sz / 2 + 5, y + 4); }
    }
  } else if (loupe) {
    for (const p of app.doc.points) if (p.sourceImage === img.id) marker(ctx, apply(P, p.px, p.py), '#dc2626');
  }
  if (app.mode === 'gcp') {
    img.georef.gcps.forEach((c, i) => marker(ctx, apply(P, c.px, c.py), !c.on ? '#6b7280' : sel?.img === img.id && sel.index === i ? '#1d4ed8' : '#16a34a', loupe ? null : String(i + 1)));
    if (pending.px != null) marker(ctx, apply(P, pending.px, pending.py), '#f59e0b', loupe ? null : 'ny');
  }
  void dpr;
}

function imgClick(e) {
  const img = active();
  if (!img) return;
  const [px, py] = [e.coordinate[0], -e.coordinate[1]];
  if (px < 0 || py < 0 || px > img.width || py > img.height) return;
  lastView = 'img';
  if (app.mode === 'gcp') {
    if (hitGcp(e.pixel, 'img') != null) return;
    Object.assign(pending, { px, py });
    tryCommit();
    emit('render');
  } else if (app.mode === 'digitize') {
    const sz = app.doc.settings.symbolSize;
    const hit = app.doc.points.find((p) => {
      if (p.sourceImage !== img.id) return false;
      const q = imgMap.getPixelFromCoordinate([p.px, -p.py]), pl = layout(p.methods), top = Math.max(0, ...pl.map((s) => s.slot));
      return Math.abs(q[0] - e.pixel[0]) < sz / 2 + 2 && e.pixel[1] - q[1] < sz / 2 + 2 && q[1] - e.pixel[1] < (top + 0.5) * sz + 2;
    });
    if (hit) {
      if (e.originalEvent.altKey) { if (!hit.methods.includes(app.activeMethod)) edit(() => hit.methods.push(app.activeMethod)); return; }
      return select(e.originalEvent.ctrlKey ? [...app.selection, hit.uid] : [hit.uid], true);
    }
    placePoint(pixelToMap(img, px, py), { img, px, py });
  }
}
