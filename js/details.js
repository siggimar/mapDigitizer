// Detail panel for one selected point: investigations (method, top, stop depth, stop code) and interpreted layers.
// Keyboard: Tab between cells; Enter goes to the next row, or adds a row on the last one.
import { app, on, edit, $, el, fmt, num, toast, pointByUid, sortMethods } from './state.js';
import { CERTAINTY, label, maxDepth, stopCode, peatBottom, rockLevel, validate } from './borehole.js';
import { dtmDeviation } from './labels.js';

const ui = {};
let timer = 0, cellChange = false;

export function initDetails() {
  ui.box = el('section', { id: 'details', hidden: true });
  $('#tab-points .table-wrap').before(ui.box);
  // Chrome fires 'change' while focus is already leaving the cell; mark it so the rebuild waits for the Tab move.
  ui.box.addEventListener('change', () => { cellChange = true; setTimeout(() => (cellChange = false), 0); }, true);
  on('selection', () => render());
  on('change', () => render());
}

// While a cell has focus the panel is rebuilt after the focus move (Tab), then focus is put back by key.
function render(opts = {}) {
  const p = app.selection.length === 1 ? pointByUid(app.selection[0]) : null;
  if (!opts.now && p && (cellChange || ui.box.contains(document.activeElement))) {
    clearTimeout(timer);
    timer = setTimeout(() => render({ now: true, focus: ui.box.contains(document.activeElement) ? document.activeElement.dataset.dkey : null }), 0);
    return;
  }
  ui.box.hidden = !p;
  if (!p) return ui.box.replaceChildren();
  const sum = [Number.isFinite(p.Z) ? `Z ${fmt(p.Z)}` : 'Z –', `maks dybde ${fmt(maxDepth(p)) || '–'}${stopCode(p) ? ` (${stopCode(p)})` : ''}`, `bunn myr ${fmt(peatBottom(p)) || '–'}`, Number.isFinite(rockLevel(p)) ? `bergkote ${fmt(rockLevel(p))}` : ''].filter(Boolean).join(' · ');
  ui.box.replaceChildren(...[
    el('div', { class: 'det-head' }, el('strong', {}, label(p) || '(uten ID)'), el('span', { class: 'note' }, sum)),
    ...validate([p]).map((w) => el('div', { class: 'note warn' }, '⚠ ' + w.msg)),
    dtmDeviation(p) != null ? el('div', { class: 'note', title: 'Kan skyldes fylling eller utgraving – bare til informasjon' }, `ℹ Z avviker ${fmt(dtmDeviation(p))} m fra DTM (${fmt(p.zDtm)})`) : null,
    el('table', { class: 'det' }, el('thead', {}, el('tr', {}, th('Undersøkelse'), th('Topp', 1), th('Stoppdybde', 1), th('Stoppkode'), th(''))),
      el('tbody', {}, p.surveys.map((s, i) => surveyRow(p, s, i)))),
    p.surveys.length ? null : el('button', { class: 'small', onclick: () => addSurvey(p) }, '+ Undersøkelse'),
    el('table', { class: 'det' }, el('thead', {}, el('tr', {}, th('Fra', 1), th('Til', 1), th('Materiale'), th('Sikkerhet'), th(''))),
      el('tbody', {}, p.strata.map((l, i) => layerRow(p, l, i)))),
    p.strata.length ? null : el('button', { class: 'small', onclick: () => addLayer(p) }, '+ Tolket lag'),
  ].filter(Boolean));
  if (opts.focus) { const t = ui.box.querySelector(`[data-dkey="${CSS.escape(opts.focus)}"]`); t?.focus(); t?.select?.(); }
}
const th = (t, isNum) => el('th', { class: isNum ? 'num' : '' }, t);
const key = (p, kind, i, col) => `${p.uid}:${kind}:${i}:${col}`;

// A number cell; empty clears, invalid text is refused.
function numCell(p, kind, i, col, value, set) {
  const commit = (e) => {
    const t = e.target.value.trim(), v = num(t);
    if (t && v == null) { toast('Ugyldig tall', 'warn'); e.target.value = fmt(value); return false; }
    if (v !== (value ?? null)) edit(() => set(v));
    return true;
  };
  return el('td', { class: 'num' }, el('input', { type: 'text', inputmode: 'decimal', value: fmt(value), 'data-dkey': key(p, kind, i, col), onchange: commit,
    onkeydown: (e) => e.key === 'Enter' && (e.preventDefault(), commit(e) && enter(p, kind, i, col)) }));
}
function selectCell(p, kind, i, col, value, options, set) {
  return el('td', {}, el('select', { 'data-dkey': key(p, kind, i, col), onchange: (e) => set(e.target.value), onkeydown: (e) => e.key === 'Enter' && (e.preventDefault(), enter(p, kind, i, col)) },
    options.map(([v, t]) => el('option', { value: v, selected: v === value }, t))));
}

function surveyRow(p, s, i) {
  const methods = app.methods.filter((m) => m.id === s.method || !p.methods.includes(m.id)).map((m) => [m.id, `${m.id} – ${m.name}`]);
  return el('tr', {},
    selectCell(p, 's', i, 'method', s.method, methods, (v) => edit(() => { const old = s.method; s.method = v; p.methods = sortMethods(p.methods.map((m) => (m === old ? v : m))); })),
    numCell(p, 's', i, 'top', s.top, (v) => (s.top = v)),
    numCell(p, 's', i, 'depth', s.depth, (v) => (s.depth = v)),
    selectCell(p, 's', i, 'stop', s.stop, [['', '–'], ...app.stopCodes.map((c) => [c.code, c.name])], (v) => edit(() => (s.stop = v))),
    el('td', {}, el('button', { class: 'small danger', title: `Fjern ${s.method} fra punktet`, onclick: () => edit(() => (p.methods = p.methods.filter((m) => m !== s.method))) }, '✕')));
}

function layerRow(p, l, i) {
  return el('tr', {},
    numCell(p, 'l', i, 'from', l.from, (v) => (l.from = v)),
    numCell(p, 'l', i, 'to', l.to, (v) => (l.to = v)),
    selectCell(p, 'l', i, 'material', l.material, [['', '–'], ...app.materials.map((m) => [m.code, m.name])], (v) => edit(() => (l.material = v))),
    selectCell(p, 'l', i, 'certainty', l.certainty, CERTAINTY.map((c) => [c, c]), (v) => edit(() => (l.certainty = v))),
    el('td', {}, el('button', { class: 'small danger', title: 'Slett laget', onclick: () => edit(() => p.strata.splice(i, 1)) }, '✕')));
}

// Enter: same column on the next row; on the last row a new row is added and its first cell focused.
function enter(p, kind, i, col) {
  const n = kind === 's' ? p.surveys.length : p.strata.length;
  if (i < n - 1) return render({ now: true, focus: key(p, kind, i + 1, col) });
  const j = kind === 's' ? addSurvey(p) : addLayer(p);
  if (j != null) render({ now: true, focus: key(p, kind, j, kind === 's' ? 'method' : 'from') });
}
function addSurvey(p) {
  const m = app.methods.find((x) => !p.methods.includes(x.id));
  if (!m) { toast('Alle metoder er allerede lagt til'); return null; }
  edit(() => (p.methods = sortMethods([...p.methods, m.id])));
  return p.surveys.findIndex((s) => s.method === m.id);
}
function addLayer(p) {
  const prev = p.strata.at(-1);
  edit(() => p.strata.push({ from: prev?.to ?? 0, to: null, material: '', certainty: 'Antatt' }));
  return p.strata.length - 1;
}
