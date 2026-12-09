// Point list: inline editing, two-way selection, sort/filter, renumbering, find/replace, warnings, Z from DTM.
import { app, on, emit, edit, $, el, fmt, num, toast, dialog, imageById, mapToPixel, methodById, sortMethods } from './state.js';
import { moveFromNotes } from './notes.js';
import { pasteDialog } from './paste.js';
import { deepest, surveyOf, primary, maxDepth, stopCode, peatBottom, peatCode, setBottom, natCmp, validate } from './borehole.js';
import { methodIcon, select, deleteSelected } from './digitize.js';
import { batchSuggest } from './ocr.js';

const COLS = [['id', 'ID'], ['methods', 'Metode'], ['E', 'Ø', 1], ['N', 'N', 1], ['Z', 'Z', 1], ['maxd', 'Maks dybde', 1], ['stop', 'Stopp'], ['peat', 'Bunn myr', 1], ['nlay', 'Lag', 1], ['source', 'Kilde'], ['verified', 'Verif.'], ['note', 'Merknad']];
const DERIVED = { maxd: maxDepth, stop: stopCode, peat: peatBottom, nlay: (p) => p.strata?.length ?? 0 };
let warnsByUid = new Map();
export const warningsOf = (uid) => warnsByUid.get(uid) ?? [];
let sort = { key: null, dir: 1 }, filter = { method: '', source: '', text: '' }, anchor = null;
const ui = {};

export function initTable() {
  const tab = $('#tab-points'), s = app.doc.settings;
  ui.method = el('select', { onchange: (e) => { filter.method = e.target.value; render(); } });
  ui.source = el('select', { onchange: (e) => { filter.source = e.target.value; render(); } });
  ui.text = el('input', { type: 'search', placeholder: 'Søk ID/merknad', oninput: (e) => { filter.text = e.target.value.toLowerCase(); render(); } });
  ui.prefix = el('input', { type: 'text', value: s.idPrefix, size: 4, onchange: (e) => (app.doc.settings.idPrefix = e.target.value) });
  ui.start = el('input', { type: 'text', value: String(s.idStart), size: 4, onchange: (e) => (app.doc.settings.idStart = num(e.target.value) ?? 1) });
  ui.find = el('input', { type: 'text', placeholder: 'Finn', size: 8 });
  ui.repl = el('input', { type: 'text', placeholder: 'Erstatt med', size: 8 });
  ui.regex = el('input', { type: 'text', value: s.idRegex, onchange: (e) => (app.doc.settings.idRegex = e.target.value) });
  ui.radius = el('input', { type: 'text', value: String(s.idRadius), size: 4, onchange: (e) => (app.doc.settings.idRadius = num(e.target.value) ?? 30) });
  ui.ocr = el('input', { type: 'checkbox', checked: s.ocr, onchange: (e) => (app.doc.settings.ocr = e.target.checked) });
  ui.ask = el('input', { type: 'checkbox', checked: s.askId, onchange: (e) => (app.doc.settings.askId = e.target.checked) });
  ui.warn = el('div', { class: 'pts-warn' });
  ui.table = el('table', { id: 'pts-table' });
  ui.wrap = el('div', { class: 'table-wrap' }, ui.table);
  ui.table.addEventListener('change', () => { cellChange = true; setTimeout(() => (cellChange = false), 0); }, true);
  tab.append(
    el('div', { class: 'pts-tools' },
      el('div', { class: 'row' }, 'Metode', ui.method, 'Kilde', ui.source, ui.text),
      el('div', { class: 'row' },
        el('button', { class: 'small', onclick: () => batchSuggest(), title: 'PDF-tekst / OCR / autonummer, med gjennomgang før noe endres' }, 'Foreslå ID for alle punkter uten ID'),
        el('button', { class: 'small', onclick: () => dtm(true) }, 'Z fra DTM (valgte)'),
        el('button', { class: 'small', onclick: () => dtm(false) }, 'Z fra DTM (alle)'),
        el('button', { class: 'small', title: 'Finn dybder og høyder skrevet i merknadene og flytt dem til riktige felt', onclick: () => moveFromNotes() }, 'Flytt fra merknad…'),
        el('button', { class: 'small', title: 'Lim inn en tabell (ID, Z, dybde …) fra Excel; radene matches på borpunkt-ID', onclick: () => pasteDialog() }, 'Lim inn fra Excel…')),
      el('details', {}, el('summary', {}, 'Nummerering og søk/erstatt'),
        el('div', { class: 'row' }, 'Prefiks', ui.prefix, 'Start', ui.start,
          el('button', { class: 'small', onclick: () => renumber(false), title: 'Alle synlige punkt, i tabellrekkefølge' }, 'Nummerer alle'),
          el('button', { class: 'small', onclick: () => renumber(true), title: 'Valgte punkt, i den rekkefølgen de ble klikket' }, 'Nummerer valgte i klikkrekkefølge')),
        el('div', { class: 'row' }, ui.find, ui.repl, el('button', { class: 'small', onclick: findReplace }, 'Erstatt i ID'))),
      el('details', {}, el('summary', {}, 'ID-gjenkjenning'),
        el('div', { class: 'field' }, el('span', {}, 'Mønster (regex)'), ui.regex),
        el('div', { class: 'field' }, el('span', {}, 'Søkeradius (pt)'), ui.radius),
        el('label', { class: 'row' }, ui.ocr, 'OCR (Tesseract) på rasterbilder'),
        el('label', { class: 'row' }, ui.ask, 'Spør om ID for hvert nytt punkt'),
        el('p', { class: 'note' }, 'Vektor-PDF: nærmeste tekst som passer mønsteret. Raster: OCR rundt punktet. Ellers neste nummer. Forslag er bare forslag – Enter bekrefter.')),
      el('div', { class: 'row' },
        el('button', { class: 'small', onclick: () => setVerified(true) }, 'Merk valgte verifisert'),
        el('button', { class: 'small', onclick: () => setVerified(false) }, 'Fjern verifisert'),
        el('button', { class: 'small danger', onclick: deleteSelected }, 'Slett valgte'),
        el('span', { class: 'note', id: 'sel-count' })),
      ui.warn),
    ui.wrap,
  );
  on('change', () => render());
  on('selection', ({ fromMap }) => { markSelection(); if (fromMap) scrollToSelection(); });
  on('settings-loaded', syncSettings);
  render();
}

function syncSettings() {
  const s = app.doc.settings;
  ui.prefix.value = s.idPrefix; ui.start.value = String(s.idStart); ui.regex.value = s.idRegex; ui.radius.value = String(s.idRadius);
  ui.ocr.checked = s.ocr; ui.ask.checked = s.askId;
}

const sourceName = (p) => (p.sourceImage ? imageById(p.sourceImage)?.name ?? '?' : 'Kart');

function visible() {
  let pts = app.doc.points.filter((p) =>
    (!filter.method || p.methods.includes(filter.method)) &&
    (!filter.source || (filter.source === '_map' ? !p.sourceImage : p.sourceImage === filter.source)) &&
    (!filter.text || `${p.id} ${p.idSuggestion ?? ''} ${p.note}`.toLowerCase().includes(filter.text)));
  if (sort.key) {
    const val = (p) => (sort.key === 'methods' ? sortMethods(p.methods).join('+') : sort.key === 'source' ? sourceName(p) : DERIVED[sort.key] ? DERIVED[sort.key](p) ?? '' : p[sort.key] ?? '');
    pts = [...pts].sort((a, b) => {
      const x = val(a), y = val(b);
      return sort.dir * (typeof x === 'number' && typeof y === 'number' ? x - y : natCmp(x, y)); // natural: B2 before B10
    });
  }
  return pts;
}

let timer = 0, cellChange = false;
function render(opts = {}) {
  if (!ui.table) return;
  // A cell has focus or just changed (Tab after an edit): rebuild after the focus has moved, then restore it by key.
  if (!opts.now && (cellChange || ui.table.contains(document.activeElement))) { clearTimeout(timer); timer = setTimeout(() => render({ now: true }), 0); return; }
  $('#point-count').textContent = app.doc.points.length ? `(${app.doc.points.length})` : '';
  const keep = document.activeElement?.dataset?.key;
  ui.method.replaceChildren(el('option', { value: '' }, 'Alle'), ...app.methods.map((m) => el('option', { value: m.id, selected: filter.method === m.id }, m.id)));
  ui.source.replaceChildren(el('option', { value: '' }, 'Alle'), el('option', { value: '_map', selected: filter.source === '_map' }, 'Kart (direkte)'),
    ...app.doc.images.map((i) => el('option', { value: i.id, selected: filter.source === i.id }, i.name)));
  // Warnings (non-blocking): duplicate IDs, layer depths, missing Z; each line selects its point.
  const count = new Map();
  app.doc.points.forEach((p) => p.id && count.set(p.id.toUpperCase(), (count.get(p.id.toUpperCase()) ?? 0) + 1));
  const dups = [...count].filter(([, n]) => n > 1).map(([id]) => id);
  const missing = app.doc.points.filter((p) => !p.id).length, warns = validate();
  warnsByUid = new Map();
  warns.forEach((w) => warnsByUid.set(w.uid, [...(warnsByUid.get(w.uid) ?? []), w.msg]));
  ui.warn.replaceChildren(...(missing ? [el('div', {}, `⚠ ${missing} punkt uten bekreftet ID`)] : []),
    ...(warns.length ? [el('details', { open: ui.warnOpen, ontoggle: (e) => (ui.warnOpen = e.target.open) }, el('summary', {}, `⚠ ${warns.length} advarsel${warns.length > 1 ? 'er' : ''} (${warnsByUid.size} punkt)`),
      [...warns].sort((a, b) => natCmp(a.id, b.id)).map((w) => el('div', { class: 'warn-line', onclick: () => select([w.uid], true) }, el('strong', {}, w.id), ' ', w.msg)))] : []));
  const pts = visible();
  ui.table.replaceChildren(
    el('thead', {}, el('tr', {}, COLS.map(([k, label, isNum]) => el('th', { class: `sortable${isNum ? ' num' : ''}`, onclick: () => { sort = { key: k, dir: sort.key === k ? -sort.dir : 1 }; render(); } }, label + (sort.key === k ? (sort.dir > 0 ? ' ▲' : ' ▼') : ''))))),
    el('tbody', {}, pts.map((p) => row(p, dups))),
  );
  if (keep) ui.table.querySelector(`[data-key="${CSS.escape(keep)}"]`)?.focus();
  markSelection();
}

function row(p, dups) {
  const input = (key, value, opts = {}) => el('input', { type: 'text', value: value ?? '', 'data-key': `${p.uid}:${key}`, ...opts });
  const idIn = input('id', p.id || p.idSuggestion || '', {
    class: !p.id && p.idSuggestion ? 'suggest' : !p.id ? 'missing' : dups.includes(p.id.toUpperCase()) ? 'dup' : '',
    title: !p.id && p.idSuggestion ? 'Forslag – trykk Enter for å bekrefte' : '',
    onkeydown: (e) => { if (e.key === 'Enter') { e.preventDefault(); setId(p, e.target.value); } },
    onchange: (e) => setId(p, e.target.value),
  });
  const coord = (key) => input(key, fmt(p[key], key === 'Z' ? 2 : 2), { onchange: (e) => setCoord(p, key, e.target.value) });
  const w = warnsByUid.get(p.uid);
  return el('tr', { 'data-uid': p.uid, class: w ? 'has-warn' : '', title: w ? '⚠ ' + w.join('\n⚠ ') : '', onclick: (e) => rowClick(e, p) },
    el('td', {}, idIn),
    el('td', {}, el('div', { class: 'methods-cell', title: p.methods.map((m) => methodById(m)?.name ?? m).join(', ') + ' (klikk for å endre)', onclick: (e) => methodPopover(e, p) }, sortMethods(p.methods).map((m) => methodIcon(m)), el('span', {}, sortMethods(p.methods).join('+')))),
    el('td', { class: 'num' }, coord('E')), el('td', { class: 'num' }, coord('N')),
    el('td', { class: 'num z', title: [p.zSource, p.zDataset].filter(Boolean).join(' – ') }, coord('Z')),
    el('td', { class: 'num z' }, input('maxd', fmt(maxDepth(p)), { title: 'Stoppdybde for undersøkelsen med størst dybde', onchange: (e) => setNum(p, e.target, (v) => { const s = deepest(p) ?? surveyOf(p, primary(p)); if (s) s.depth = v; }) })),
    el('td', {}, el('select', { 'data-key': `${p.uid}:stop`, class: 'stop', title: 'Stoppkode for undersøkelsen med størst dybde', onchange: (e) => setStop(p, e.target.value) },
      [['', '–'], ...app.stopCodes.map((c) => [c.code, c.code])].map(([v, t]) => el('option', { value: v, selected: v === stopCode(p), title: app.stopCodes.find((c) => c.code === v)?.name }, t)))),
    el('td', { class: 'num z' }, input('peat', fmt(peatBottom(p)), { title: 'Bunn av lag Myr/torv (m under terreng)', onchange: (e) => setNum(p, e.target, (v) => setBottom(p, peatCode(), v)) })),
    el('td', { class: 'num' }, String(p.strata?.length ?? 0)),
    el('td', { class: 'src', title: (p.sourceImage ? `${sourceName(p)}: x ${fmt(p.px, 1)}, y ${fmt(p.py, 1)}` : 'Plassert direkte i kartet') }, sourceName(p)),
    el('td', {}, el('input', { type: 'checkbox', checked: p.verified, onchange: (e) => edit(() => (p.verified = e.target.checked)) })),
    el('td', { class: 'note' }, input('note', p.note, { onchange: (e) => edit(() => (p.note = e.target.value)) })));
}

function setId(p, v) {
  v = v.trim();
  if (v === p.id && !p.idSuggestion) return;
  edit(() => { p.id = v; p.idSuggestion = null; });
}

// Number cell: empty clears, invalid text is refused.
function setNum(p, input, set) {
  const t = input.value.trim(), v = num(t);
  if (t && v == null) { toast('Ugyldig tall', 'warn'); return render({ now: true }); }
  edit(() => set(v));
}
function setStop(p, code) {
  const s = deepest(p) ?? surveyOf(p, primary(p));
  if (!s) return toast('Punktet har ingen metode', 'warn');
  edit(() => (s.stop = code));
}

function setCoord(p, key, v) {
  const x = num(v);
  if (key === 'Z') return edit(() => { p.Z = x; p.zSource = x == null ? '' : 'manuell'; p.zDataset = null; });
  if (x == null) return render();
  edit(() => {
    const E = key === 'E' ? x : p.E, N = key === 'N' ? x : p.N, img = p.sourceImage && imageById(p.sourceImage);
    if (img) [p.px, p.py] = mapToPixel(img, E, N);
    else [p.E, p.N] = [E, N];
  });
}

function rowClick(e, p) {
  if (e.target.closest('input,select,.methods-cell')) return;
  if (e.shiftKey && anchor) {
    const pts = visible(), a = pts.findIndex((q) => q.uid === anchor), b = pts.findIndex((q) => q.uid === p.uid);
    const range = pts.slice(Math.min(a, b), Math.max(a, b) + 1).map((q) => q.uid);
    return select([...new Set([...app.selection, ...range])]);
  }
  anchor = p.uid;
  if (e.ctrlKey || e.metaKey) return select(app.selection.includes(p.uid) ? app.selection.filter((u) => u !== p.uid) : [...app.selection, p.uid]);
  select([p.uid]);
  if (app.mode === 'quick') return emit('quick-open', p.uid);
  const v = app.map.getView();
  if (Number.isFinite(p.E)) v.animate({ center: [p.E, p.N], resolution: Math.min(v.getResolution(), 0.5), duration: 300 });
}

function markSelection() {
  const s = new Set(app.selection);
  ui.table.querySelectorAll('tbody tr').forEach((tr) => tr.classList.toggle('sel', s.has(tr.dataset.uid)));
  $('#sel-count').textContent = app.selection.length ? `${app.selection.length} valgt` : '';
}
function scrollToSelection() {
  if (!app.selection.length) return;
  document.querySelector('.tabs [data-tab="points"]')?.classList.contains('active') &&
    ui.table.querySelector(`tr[data-uid="${CSS.escape(app.selection.at(-1))}"]`)?.scrollIntoView({ block: 'nearest' });
}

function methodPopover(e, p) {
  e.stopPropagation();
  document.querySelector('.popover')?.remove();
  const pop = el('div', { class: 'popover' }, app.methods.map((m) => el('label', {},
    el('input', { type: 'checkbox', checked: p.methods.includes(m.id), onchange: (ev) => edit(() => { p.methods = ev.target.checked ? sortMethods([...p.methods, m.id]) : p.methods.filter((x) => x !== m.id); }) }),
    methodIcon(m.id), `${m.id} – ${m.name}`)));
  document.body.append(pop);
  const r = e.currentTarget.getBoundingClientRect();
  pop.style.left = Math.min(r.left, innerWidth - pop.offsetWidth - 8) + 'px';
  pop.style.top = Math.min(r.bottom + 2, innerHeight - pop.offsetHeight - 8) + 'px';
  setTimeout(() => document.addEventListener('pointerdown', function close(ev) { if (!pop.contains(ev.target)) { pop.remove(); document.removeEventListener('pointerdown', close); } }), 0);
}

function renumber(selectedOnly) {
  const s = app.doc.settings, prefix = ui.prefix.value, start = num(ui.start.value) ?? 1;
  s.idPrefix = prefix; s.idStart = start;
  const pts = selectedOnly ? app.selection.map((u) => app.doc.points.find((p) => p.uid === u)).filter(Boolean) : visible();
  if (!pts.length) return toast(selectedOnly ? 'Velg punkter først (Ctrl+klikk i rekkefølge)' : 'Ingen punkter', 'warn');
  edit(() => pts.forEach((p, i) => { p.id = `${prefix}${start + i}`; p.idSuggestion = null; }));
  toast(`${pts.length} punkt nummerert ${prefix}${start}–${prefix}${start + pts.length - 1}`, 'ok');
}

function findReplace() {
  const f = ui.find.value;
  if (!f) return toast('Skriv tekst å finne', 'warn');
  let n = 0;
  edit(() => visible().forEach((p) => { if (p.id?.includes(f)) { p.id = p.id.split(f).join(ui.repl.value); n++; } }));
  toast(`${n} ID endret`, n ? 'ok' : 'info');
}

function setVerified(v) {
  const s = new Set(app.selection);
  if (!s.size) return toast('Ingen punkter valgt', 'warn');
  edit(() => app.doc.points.forEach((p) => s.has(p.uid) && (p.verified = v)));
}

// Kartverket DTM (dtm1: bare ground, no vegetation or roofs), 50 points per request, one request at a time.
// The value is kept in zDtm; Z is only set where it is empty, unless the user confirms overwriting.
const DTM_URL = 'https://ws.geonorge.no/hoydedata/v1/datakilder/dtm1/punkt';
export const DTM_SOURCE = 'terreng (DTM)';
export async function dtm(selectedOnly) {
  const pts = (selectedOnly ? app.doc.points.filter((p) => app.selection.includes(p.uid)) : app.doc.points).filter((p) => Number.isFinite(p.E));
  if (!pts.length) return toast(selectedOnly ? 'Ingen punkter valgt' : 'Ingen punkter', 'warn');
  const res = new Map();
  try {
    for (let i = 0; i < pts.length; i += 50) {
      const batch = pts.slice(i, i + 50);
      toast(`Henter DTM-høyder … ${i + batch.length}/${pts.length}`, 'info', 15000);
      const q = encodeURIComponent(JSON.stringify(batch.map((p) => [+p.E.toFixed(2), +p.N.toFixed(2)])));
      const r = await fetch(`${DTM_URL}?koordsys=${app.doc.epsg}&punkter=${q}&geojson=false`);
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      (await r.json()).punkter.forEach((h, k) => res.set(batch[k].uid, h.z));
    }
  } catch (e) {
    const blocked = e instanceof TypeError; // fetch gives TypeError for CORS, proxy and network failures
    return dialog({ title: 'DTM-høyder kunne ikke hentes', body: el('p', {}, blocked ? 'Nettleseren fikk ikke kontakt med Kartverkets høydetjeneste (ws.geonorge.no). Kallet kan være blokkert av CORS, en brannmur/proxy eller nettverket.' : `Høydetjenesten svarte med feil: ${e.message}`) });
  }
  const got = pts.filter((p) => Number.isFinite(res.get(p.uid))), miss = pts.length - got.length;
  const r2 = (v) => Math.round(v * 100) / 100;
  const conflict = got.filter((p) => Number.isFinite(p.Z) && p.zSource !== DTM_SOURCE && Math.abs(p.Z - r2(res.get(p.uid))) > 0.005);
  let overwrite = false;
  if (conflict.length) {
    const list = el('table', {}, el('tr', {}, el('th', {}, 'ID'), el('th', { class: 'num' }, 'Z nå'), el('th', { class: 'num' }, 'DTM')),
      conflict.slice(0, 15).map((p) => el('tr', {}, el('td', {}, p.id || '?'), el('td', { class: 'num' }, fmt(p.Z)), el('td', { class: 'num' }, fmt(r2(res.get(p.uid)))))));
    const v = await dialog({ title: 'Overskrive eksisterende Z?', body: el('div', {}, el('p', {}, `${conflict.length} punkt har allerede en annen Z.`), list, conflict.length > 15 ? el('p', { class: 'note' }, `… og ${conflict.length - 15} til`) : null),
      buttons: [{ label: 'Avbryt', value: null }, { label: `Overskriv ${conflict.length}`, value: 'all' }, { label: 'Behold eksisterende Z', value: 'keep', primary: true }] });
    if (!v) return;
    overwrite = v === 'all';
  }
  let n = 0;
  edit(() => got.forEach((p) => {
    const z = r2(res.get(p.uid));
    p.zDtm = z;
    if (!Number.isFinite(p.Z) || p.zSource === DTM_SOURCE || overwrite) { p.Z = z; p.zSource = DTM_SOURCE; p.zDataset = 'dtm1'; n++; }
  }));
  toast(`DTM hentet for ${got.length} punkt, Z satt for ${n}${miss ? ` · ${miss} utenfor dekning` : ''}`, miss ? 'warn' : 'ok', 6000);
}
export { render as renderTable };

