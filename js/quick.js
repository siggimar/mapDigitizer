// Quick entry (B): click a point, type a value, Enter saves and jumps to the next point missing it (natural ID order).
import { app, on, emit, edit, $, el, fmt, num, toast, pointByUid } from './state.js';
import { field, fieldKeys, natCmp, label } from './borehole.js';
import { pointAtPixel, select } from './digitize.js';

let overlay, current = null;
export const quickField = () => field(app.doc.settings.quickField ?? 'peat') ?? field('peat');
// Natural ID order; points without an ID come last.
export const idOrder = (a, b) => (!label(a) - !label(b)) || natCmp(label(a), label(b));

export function initQuick() {
  overlay = new ol.Overlay({ element: el('div', { class: 'quick-prompt' }), positioning: 'bottom-left', offset: [14, -14], stopEvent: true });
  app.map.addOverlay(overlay);
  app.map.on('click', (e) => {
    if (app.mode !== 'quick') return;
    const p = pointAtPixel(e.pixel);
    p ? open(p) : close();
  });
  // Entering the mode opens the first point missing a value, so the whole round can be done from the keyboard.
  on('mode', (m) => { $('#quickbar').hidden = m !== 'quick'; if (m !== 'quick') return close(); renderBar(); if (app.doc.points.length) next(null); });
  on('change', () => app.mode === 'quick' && renderBar());
  on('quick-open', (uid) => pointByUid(uid) && open(pointByUid(uid)));
  on('settings-loaded', () => app.mode === 'quick' && renderBar());
}

function renderBar() {
  const s = app.doc.settings, fd = quickField();
  const sel = el('select', { title: 'Feltet du fyller inn', onchange: (e) => { s.quickField = e.target.value; close(); renderBar(); emit('render'); emit('quick-field'); next(null); } },
    fieldKeys().map((k) => el('option', { value: k, selected: k === fd.key }, field(k).label)));
  const pts = app.doc.points.filter(fd.applies), done = pts.filter((p) => Number.isFinite(fd.get(p))).length;
  $('#quickbar').replaceChildren(el('span', {}, 'Fyll inn'), sel, el('span', { class: 'note' }, `${done}/${pts.length}`),
    el('button', { class: 'small', title: 'Gå til første punkt som mangler verdi', onclick: () => next(null) }, 'Start ▸'));
}

export function open(p) {
  const fd = quickField();
  if (!fd.applies(p)) return toast(`${label(p) || 'Punktet'}: ${fd.label} gjelder ikke dette punktet`, 'warn');
  current = p;
  select([p.uid], true);
  const v = fd.get(p);
  const input = el('input', { type: 'text', inputmode: 'decimal', value: Number.isFinite(v) ? fmt(v, 2) : '', title: 'Enter lagrer og går videre · Esc avbryter' });
  overlay.getElement().replaceChildren(el('strong', {}, label(p) || '(uten ID)'), el('span', {}, `${fd.label} (${fd.unit})`), input);
  overlay.setPosition([p.E, p.N]);
  input.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') { e.preventDefault(); close(); }
    if (e.key === 'Enter') { e.preventDefault(); commit(input.value); }
  });
  ensureVisible(p);
  // Focus at once so fast typing is not lost; again after the overlay is laid out.
  const focus = () => { if (document.activeElement !== input) { input.focus(); input.select(); } };
  focus();
  requestAnimationFrame(focus);
}

// Empty input skips the point without changing it.
function commit(text) {
  const p = current, fd = quickField();
  if (text.trim()) {
    const v = num(text);
    if (v == null || (v < 0 && fd.key !== 'Z')) return toast('Ugyldig tall', 'warn');
    if (v !== fd.get(p)) edit(() => fd.set(p, v));
  }
  next(p);
}

function next(from) {
  const fd = quickField(), list = app.doc.points.filter((q) => fd.applies(q) && Number.isFinite(q.E)).sort(idOrder);
  const i = from ? list.indexOf(from) : -1;
  const todo = [...list.slice(i + 1), ...list.slice(0, Math.max(i, 0))].filter((q) => q !== from && !Number.isFinite(fd.get(q)));
  if (!todo.length) { close(); return toast(`Alle punkt har ${fd.label.toLowerCase()}`, 'ok'); }
  open(todo[0]);
}

export function close() {
  if (!current) return;
  current = null;
  overlay.setPosition(undefined);
  app.map.getTargetElement().focus?.();
}

function ensureVisible(p) {
  const px = app.map.getPixelFromCoordinate([p.E, p.N]), [w, h] = app.map.getSize();
  if (!px || px[0] < 80 || px[1] < 80 || px[0] > w - 200 || px[1] > h - 80) app.map.getView().animate({ center: [p.E, p.N], duration: 200 });
}
