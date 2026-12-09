// Table export for import elsewhere (Field Manager, NADAG …): Borehull, Undersøkelser, Tolkede lag, Flat liste.
// Excel (.xlsx, SheetJS loaded on first use) or CSV (semicolon, UTF-8 with BOM). Named templates rename, reorder and pick columns.
import { app, el, dialog, download, toast, methodById, sortMethods } from './state.js';
import { label, maxDepth, stopCode, peatBottom, rockLevel, level, stopByCode, materialByCode, validate, idOrder } from './borehole.js';

const methodName = (id) => methodById(id)?.name ?? id;
// [key, default header, type (t text, n number, i integer), in the default template]
export const TABLES = {
  borehull: { title: 'Borehull', cols: [['id', 'ID', 't', 1], ['E', 'Ø (E)', 'n', 1], ['N', 'N', 'n', 1], ['Z', 'Z', 'n', 1], ['zSource', 'Z-kilde', 't', 1], ['epsg', 'EPSG', 'i', 1], ['note', 'Merknad', 't', 1],
    ['methods', 'Metoder', 't'], ['maxDepth', 'Maks dybde', 'n'], ['stopCode', 'Stoppkode', 't'], ['peat', 'Bunn myr', 'n'], ['rock', 'Bergkote', 'n'], ['verified', 'Verifisert', 't']],
    rows: (pts) => pts.map((p) => ({ ...hole(p), note: p.note ?? '', verified: p.verified ? 'ja' : 'nei' })) },
  undersokelser: { title: 'Undersøkelser', cols: [['id', 'Borehull-ID', 't', 1], ['method', 'Metodekode', 't', 1], ['methodName', 'Metode', 't', 1], ['top', 'Dybde topp', 'n', 1], ['depth', 'Stoppdybde', 'n', 1], ['stop', 'Stoppkode', 't', 1],
    ['stopName', 'Stoppkode navn', 't'], ['levelStop', 'Kote stopp', 'n']],
    rows: (pts) => pts.flatMap((p) => p.surveys.map((s) => ({ id: label(p), method: s.method, methodName: methodName(s.method), top: s.top, depth: s.depth, stop: s.stop, stopName: stopByCode(s.stop)?.name ?? '', levelStop: level(p, s.depth) }))) },
  lag: { title: 'Tolkede lag', cols: [['id', 'Borehull-ID', 't', 1], ['from', 'Fra (m)', 'n', 1], ['to', 'Til (m)', 'n', 1], ['material', 'Materialkode', 't', 1], ['materialName', 'Materiale', 't', 1], ['certainty', 'Sikkerhet', 't', 1], ['levelTop', 'Kote topp', 'n', 1], ['levelBottom', 'Kote bunn', 'n', 1]],
    rows: (pts) => pts.flatMap((p) => p.strata.map((l) => ({ id: label(p), from: l.from, to: l.to, material: l.material, materialName: materialByCode(l.material)?.name ?? '', certainty: l.certainty, levelTop: level(p, l.from), levelBottom: level(p, l.to) }))) },
  flat: { title: 'Flat liste', cols: [['id', 'ID', 't', 1], ['E', 'Ø (E)', 'n', 1], ['N', 'N', 'n', 1], ['Z', 'Z', 'n', 1], ['methods', 'Metoder', 't', 1], ['maxDepth', 'Maks dybde', 'n', 1], ['stopCode', 'Stoppkode', 't', 1], ['peat', 'Bunn myr', 'n', 1],
    ['rock', 'Bergkote', 'n'], ['nLayers', 'Antall lag', 'i'], ['zSource', 'Z-kilde', 't']],
    rows: (pts) => pts.map((p) => ({ ...hole(p), nLayers: p.strata.length })) },
};
const hole = (p) => ({ id: label(p), E: p.E, N: p.N, Z: p.Z, zSource: p.zSource ?? '', epsg: app.doc.epsg, methods: sortMethods(p.methods).join('+'), maxDepth: maxDepth(p), stopCode: stopCode(p), peat: peatBottom(p), rock: rockLevel(p) });

// ---- Templates: {name, dec, decimals, tables: {key: {on, cols: [{key, header}]}}} in the project and in this browser ----
export function standardTemplate() {
  return { name: 'Standard', dec: ',', decimals: 2, tables: Object.fromEntries(Object.entries(TABLES).map(([k, t]) => [k, { on: k !== 'flat', cols: t.cols.filter((c) => c[3]).map(([key, header]) => ({ key, header })) }])) };
}
export function templates() {
  const local = JSON.parse(localStorage.getItem('bpdig:templates') || '[]'), mine = app.doc.settings.templates ?? [];
  const byName = new Map([...local, ...mine].map((t) => [t.name, t]));
  return [standardTemplate(), ...[...byName.values()].filter((t) => t.name !== 'Standard')];
}
function storeTemplate(t, remove = false) {
  const put = (list) => [...list.filter((x) => x.name !== t.name), ...(remove ? [] : [t])];
  app.doc.settings.templates = put(app.doc.settings.templates ?? []);
  localStorage.setItem('bpdig:templates', JSON.stringify(put(JSON.parse(localStorage.getItem('bpdig:templates') || '[]'))));
}

// ---- Building the tables ----
export function buildTables(tpl, points = app.doc.points) {
  const pts = points.filter((p) => Number.isFinite(p.E)).sort(idOrder);
  return Object.entries(tpl.tables).filter(([k, t]) => t.on && TABLES[k]).map(([k, t]) => {
    const types = Object.fromEntries(TABLES[k].cols.map(([key, , type]) => [key, type]));
    const cols = t.cols.filter((c) => types[c.key]);
    return { key: k, title: TABLES[k].title, cols: cols.map((c) => ({ ...c, type: types[c.key] })), rows: TABLES[k].rows(pts).map((r) => cols.map((c) => r[c.key] ?? null)) };
  });
}
const round = (v, d) => (Number.isFinite(v) ? Math.round(v * 10 ** d) / 10 ** d : null);
export function formatTableCsv(table, tpl) {
  const q = (s) => { s = String(s ?? ''); return /[;"\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const cell = (v, type) => (type === 'n' ? (Number.isFinite(v) ? v.toFixed(tpl.decimals).replace('.', tpl.dec) : '') : type === 'i' ? (v ?? '') : q(v));
  return '﻿' + [table.cols.map((c) => q(c.header)).join(';'), ...table.rows.map((r) => r.map((v, i) => cell(v, table.cols[i].type)).join(';'))].join('\r\n') + '\r\n';
}

async function loadXlsx() {
  if (window.XLSX) return window.XLSX;
  await new Promise((ok, fail) => document.head.append(el('script', { src: 'lib/sheetjs/xlsx.mini.min.js', onload: ok, onerror: () => fail(new Error('lib/sheetjs mangler')) })));
  return window.XLSX;
}
export async function xlsxBlob(tables, tpl) {
  const X = await loadXlsx(), wb = X.utils.book_new(), fmt = tpl.decimals ? `0.${'0'.repeat(tpl.decimals)}` : '0';
  for (const t of tables) {
    const ws = X.utils.aoa_to_sheet([t.cols.map((c) => c.header), ...t.rows.map((r) => r.map((v, i) => (t.cols[i].type === 'n' ? round(v, tpl.decimals) : v ?? '')))]);
    t.rows.forEach((r, ri) => t.cols.forEach((c, ci) => { const a = ws[X.utils.encode_cell({ r: ri + 1, c: ci })]; if (c.type === 'n' && a?.t === 'n') a.z = fmt; }));
    ws['!cols'] = t.cols.map((c, i) => ({ wch: Math.min(40, Math.max(c.header.length, ...t.rows.map((r) => String(r[i] ?? '').length)) + 2) }));
    X.utils.book_append_sheet(wb, ws, t.title.slice(0, 31));
  }
  return new Blob([X.write(wb, { type: 'array', bookType: 'xlsx', compression: true })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
}

// ---- Validation warnings before any export (4.5) ----
export async function confirmWarnings(points = app.doc.points) {
  const w = validate(points);
  if (!w.length) return true;
  const list = el('div', { class: 'review-list warn-list' }, w.slice(0, 40).map((x) => el('div', {}, el('strong', {}, x.id), ' ', x.msg)), w.length > 40 ? el('div', { class: 'note' }, `… og ${w.length - 40} til`) : null);
  return dialog({ title: `⚠ ${w.length} valideringsadvarsel${w.length > 1 ? 'er' : ''}`, body: el('div', {}, el('p', {}, 'Dataene har advarsler som blir med i eksporten:'), list),
    buttons: [{ label: 'Avbryt', value: false }, { label: 'Eksporter likevel', value: true, primary: true }] });
}

// ---- Export dialog ----
const stamp = () => new Date().toISOString().slice(0, 10);
const baseName = () => (app.projectName || 'borpunkter').replace(/\.bpdig$/i, '').replace(/[^\wæøåÆØÅ.-]+/g, '_');
export async function exportTables(format = 'xlsx', only = null) {
  if (!app.doc.points.some((p) => Number.isFinite(p.E))) return toast('Ingen punkter å eksportere', 'warn');
  const all = templates(), s = app.doc.settings;
  let tpl = structuredClone(all.find((t) => t.name === s.exportTemplate) ?? all[0]);
  if (only) Object.keys(tpl.tables).forEach((k) => (tpl.tables[k].on = k === only));
  const pick = el('select', { onchange: (e) => { tpl = structuredClone(templates().find((t) => t.name === e.target.value)); if (only) Object.keys(tpl.tables).forEach((k) => (tpl.tables[k].on = k === only)); sync(); } });
  const fmtSel = el('select', {}, [['xlsx', 'Excel (.xlsx)'], ['csv', 'CSV (semikolon, UTF-8)']].map(([v, t]) => el('option', { value: v, selected: v === format }, t)));
  const boxes = el('div', { class: 'row' }), warn = el('div');
  const sync = () => {
    pick.replaceChildren(...templates().map((t) => el('option', { value: t.name, selected: t.name === tpl.name }, t.name)));
    boxes.replaceChildren(...Object.entries(TABLES).map(([k, t]) => el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: !!tpl.tables[k]?.on, onchange: (e) => (tpl.tables[k].on = e.target.checked) }), t.title)));
  };
  sync();
  const n = validate().length;
  if (n) warn.append(el('div', { class: 'note warn' }, `⚠ ${n} valideringsadvarsel${n > 1 ? 'er' : ''} – se listen i Punkter-fanen.`));
  const body = el('div', {},
    el('div', { class: 'field' }, el('span', {}, 'Mal'), el('div', { class: 'row' }, pick,
      el('button', { type: 'button', class: 'small', onclick: async () => { const t = await editTemplate(tpl); if (t) { tpl = t; sync(); } } }, 'Rediger…'),
      el('button', { type: 'button', class: 'small', onclick: async () => { const t = await editTemplate({ ...structuredClone(tpl), name: '' }); if (t) { tpl = t; sync(); } } }, 'Ny mal…'))),
    el('div', { class: 'field' }, el('span', {}, 'Format'), fmtSel),
    el('div', { class: 'field' }, el('span', {}, 'Tabeller'), boxes),
    el('p', { class: 'note', title: 'Excel: ett ark per tabell. CSV: én fil per tabell (zip hvis flere).' }, `Desimaltegn «${tpl.dec}», ${tpl.decimals} desimaler · sortert på ID.`), warn);
  if (!(await dialog({ title: 'Eksporter tabeller', body, buttons: [{ label: 'Avbryt', value: false }, { label: n ? 'Eksporter likevel' : 'Eksporter', value: true, primary: true }] }))) return;
  s.exportTemplate = tpl.name;
  const tables = buildTables(tpl);
  if (!tables.length) return toast('Ingen tabeller valgt', 'warn');
  const name = `${baseName()}_${tpl.name === 'Standard' ? '' : tpl.name.replace(/[^\wæøåÆØÅ-]+/g, '_') + '_'}${stamp()}`;
  if (fmtSel.value === 'xlsx') return download(await xlsxBlob(tables, tpl), `${name}.xlsx`);
  if (tables.length === 1) return download(new Blob([formatTableCsv(tables[0], tpl)], { type: 'text/csv;charset=utf-8' }), `${name}_${tables[0].key}.csv`);
  const zip = new JSZip();
  tables.forEach((t) => zip.file(`${name}_${t.key}.csv`, formatTableCsv(t, tpl)));
  download(await zip.generateAsync({ type: 'blob' }), `${name}_csv.zip`);
}

// ---- Template editor: name, decimal mark, decimals; per table: columns on/off, header text, order ----
async function editTemplate(base) {
  const t = structuredClone(base);
  const name = el('input', { type: 'text', value: t.name === 'Standard' ? '' : t.name, placeholder: 'f.eks. Field Manager' });
  const dec = el('select', {}, [[',', 'Komma'], ['.', 'Punktum']].map(([v, l]) => el('option', { value: v, selected: t.dec === v }, l)));
  const decimals = el('input', { type: 'text', size: 2, value: String(t.decimals) });
  const sections = el('div', { class: 'tpl-tables' });
  const draw = () => sections.replaceChildren(...Object.entries(TABLES).map(([k, def]) => {
    t.tables[k] ??= { on: false, cols: [] };
    const on = t.tables[k].cols, rest = def.cols.filter(([key]) => !on.some((c) => c.key === key));
    const move = (i, d) => { const j = i + d; if (j < 0 || j >= on.length) return; [on[i], on[j]] = [on[j], on[i]]; draw(); };
    return el('fieldset', {}, el('legend', {}, def.title),
      ...on.map((c, i) => el('div', { class: 'row tpl-col' },
        el('input', { type: 'checkbox', checked: true, title: 'Ta med', onchange: () => { on.splice(i, 1); draw(); } }),
        el('span', { class: 'note', style: 'width:90px' }, c.key),
        el('input', { type: 'text', value: c.header, title: 'Kolonnenavn', oninput: (e) => (c.header = e.target.value) }),
        el('button', { type: 'button', class: 'small', title: 'Flytt opp', onclick: () => move(i, -1) }, '▲'),
        el('button', { type: 'button', class: 'small', title: 'Flytt ned', onclick: () => move(i, 1) }, '▼'))),
      ...rest.map(([key, header]) => el('div', { class: 'row tpl-col off' },
        el('input', { type: 'checkbox', title: 'Ta med', onchange: () => { on.push({ key, header }); draw(); } }), el('span', { class: 'note', style: 'width:90px' }, key), el('span', { class: 'note' }, header))));
  }));
  draw();
  const body = el('div', {}, el('div', { class: 'field' }, el('span', {}, 'Navn på mal'), name),
    el('div', { class: 'field' }, el('span', {}, 'Desimaltegn / antall'), el('div', { class: 'row' }, dec, decimals)), sections);
  const v = await dialog({ title: 'Eksportmal', body, wide: true, buttons: [{ label: 'Avbryt', value: null }, ...(base.name && base.name !== 'Standard' ? [{ label: 'Slett mal', value: 'delete' }] : []), { label: 'Lagre mal', value: 'save', primary: true }] });
  if (v === 'delete') { storeTemplate(base, true); toast(`Malen «${base.name}» er slettet`); return standardTemplate(); }
  if (v !== 'save') return null;
  t.name = name.value.trim();
  if (!t.name || t.name === 'Standard') { toast('Gi malen et eget navn', 'warn'); return null; }
  t.dec = dec.value;
  t.decimals = Math.max(0, Math.min(6, parseInt(decimals.value, 10) || 0));
  storeTemplate(t);
  toast(`Malen «${t.name}» er lagret`, 'ok');
  return t;
}
