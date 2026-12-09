// Paste a block from Excel (ID, Z, depth …): map columns to fields, match rows on borehole ID, preview, apply as one undoable edit.
import { app, el, dialog, edit, toast, fmt, num } from './state.js';
import { field, fieldKeys, natCmp } from './borehole.js';

const norm = (s) => String(s ?? '').replace(/\s+/g, '').toUpperCase();
const GUESS = [[/^(id|borhull|borpunkt|punkt|hull|nr\.?|navn)/i, 'id'], [/myr|torv/i, 'peat'], [/^z$|kote|terreng|høyde|hoyde/i, 'Z'], [/dybde|stopp|boret|lengde/i, 'depth:*']];

export function parseBlock(text) {
  const lines = text.replace(/\r/g, '').split('\n').filter((l) => l.trim());
  const sep = lines.some((l) => l.includes('\t')) ? '\t' : lines.some((l) => l.includes(';')) ? ';' : /\s{2,}|\s/;
  return lines.map((l) => l.split(sep).map((c) => c.trim()));
}

export async function pasteDialog() {
  const area = el('textarea', { rows: 5, placeholder: 'Lim inn her (Ctrl+V) – f.eks. kolonnene ID, Z og dybde fra Excel', class: 'paste-area' });
  const header = el('input', { type: 'checkbox' });
  const overwrite = el('input', { type: 'checkbox', checked: true });
  const maps = el('div', { class: 'row paste-maps' }), preview = el('div', { class: 'review-list' }), summary = el('div', { class: 'note' });
  let rows = [], cols = [];
  const keys = ['', 'id', ...fieldKeys()];
  const name = (k) => (k === '' ? 'Ignorer' : k === 'id' ? 'Borpunkt-ID' : field(k).label);

  const parse = () => {
    rows = parseBlock(area.value);
    const n = Math.max(0, ...rows.map((r) => r.length));
    const first = rows[0] ?? [];
    header.checked = first.length > 1 && first.slice(1).some((c) => c && num(c) == null) && rows.length > 1;
    cols = Array.from({ length: n }, (_, i) => {
      const h = header.checked ? first[i] ?? '' : '';
      return GUESS.find(([re]) => re.test(h))?.[1] ?? (header.checked ? '' : ['id', 'Z', 'depth:*'][i] ?? '');
    });
    build();
  };
  const build = () => {
    maps.replaceChildren(...cols.map((k, i) => el('label', {}, `Kolonne ${i + 1}${header.checked && rows[0]?.[i] ? ` «${rows[0][i]}»` : ''}`,
      el('select', { onchange: (e) => { cols[i] = e.target.value; build(); } }, keys.map((x) => el('option', { value: x, selected: x === k }, name(x)))))));
    const plan = makePlan(rows.slice(header.checked ? 1 : 0), cols, overwrite.checked);
    const shown = cols.map((k, i) => [k, i]).filter(([k]) => k && k !== 'id');
    preview.replaceChildren(el('table', { class: 'paste-preview' },
      el('thead', {}, el('tr', {}, el('th', {}, 'ID'), el('th', {}, 'Treff'), shown.map(([k]) => el('th', { class: 'num' }, field(k).label)))),
      el('tbody', {}, plan.rows.map((r) => el('tr', { class: r.point ? '' : 'unknown' }, el('td', {}, r.id || '–'), el('td', {}, r.status),
        shown.map(([k]) => { const c = r.cells[k]; return el('td', { class: `num ${c?.kind ?? ''}`, title: c?.title ?? '' }, c?.text ?? ''); }))))));
    summary.replaceChildren(...[
      !cols.includes('id') ? el('div', { class: 'note err' }, 'Velg hvilken kolonne som er borpunkt-ID.') : null,
      el('div', {}, `${plan.rows.length} rader · ${plan.matched} matchet · ${plan.set} verdier legges inn, `, el('span', { class: 'overwrite' }, `${plan.over} overskrives`)),
      plan.unknown.length ? el('div', { class: 'note warn' }, `ID-er som ikke finnes: ${plan.unknown.join(', ')}`) : null,
      plan.ambiguous.length ? el('div', { class: 'note warn' }, `ID-er som finnes flere ganger (hoppes over): ${plan.ambiguous.join(', ')}`) : null].filter(Boolean));
    return plan;
  };
  area.addEventListener('input', parse);
  header.addEventListener('change', build);
  overwrite.addEventListener('change', build);
  const body = el('div', {}, area, el('div', { class: 'row' }, el('label', { class: 'row' }, header, 'Første rad er overskrift'), el('label', { class: 'row' }, overwrite, 'Overskriv eksisterende verdier')),
    maps, summary, preview);
  if (!(await dialog({ title: 'Lim inn fra Excel', body, wide: true, buttons: [{ label: 'Avbryt', value: false }, { label: 'Legg inn', value: true, primary: true }] }))) return;
  const plan = makePlan(rows.slice(header.checked ? 1 : 0), cols, overwrite.checked);
  if (!plan.ops.length) return toast('Ingenting å legge inn', 'warn');
  edit(() => plan.ops.forEach(({ p, k, v }) => field(k).set(p, v)));
  toast(`${plan.ops.length} verdier lagt inn på ${plan.matched} punkt (Ctrl+Z angrer)`, 'ok', 5000);
}

// Match rows on ID and list what each value does: new, overwrite (old → new), same, or skipped.
export function makePlan(rows, cols, overwrite = true) {
  const idCol = cols.indexOf('id'), index = new Map();
  for (const p of app.doc.points) if (p.id) index.set(norm(p.id), [...(index.get(norm(p.id)) ?? []), p]);
  const out = { rows: [], ops: [], matched: 0, set: 0, over: 0, unknown: [], ambiguous: [] };
  for (const r of rows) {
    const id = idCol >= 0 ? r[idCol] ?? '' : '', hits = index.get(norm(id)) ?? [], p = hits.length === 1 ? hits[0] : null;
    const row = { id, point: p, cells: {}, status: !id ? 'mangler ID' : hits.length > 1 ? 'flere treff' : p ? '✓' : 'finnes ikke' };
    if (id && !hits.length) out.unknown.push(id);
    if (hits.length > 1) out.ambiguous.push(id);
    if (p) out.matched++;
    cols.forEach((k, i) => {
      if (!k || k === 'id') return;
      const t = r[i] ?? '', v = num(t);
      if (!t) return;
      if (v == null) return (row.cells[k] = { text: t, kind: 'bad', title: 'Ikke et tall – hoppes over' });
      if (!p) return (row.cells[k] = { text: fmt(v), kind: 'skip' });
      const old = field(k).get(p);
      if (Number.isFinite(old) && Math.abs(old - v) < 1e-9) return (row.cells[k] = { text: fmt(v), kind: 'same', title: 'Samme verdi' });
      if (Number.isFinite(old) && !overwrite) return (row.cells[k] = { text: `${fmt(old)} (beholdes)`, kind: 'skip' });
      row.cells[k] = Number.isFinite(old) ? { text: `${fmt(old)} → ${fmt(v)}`, kind: 'over', title: 'Overskrives' } : { text: fmt(v), kind: 'new' };
      out.ops.push({ p, k, v });
      out.set++;
      if (Number.isFinite(old)) out.over++;
    });
    out.rows.push(row);
  }
  out.rows.sort((a, b) => natCmp(a.id, b.id));
  return out;
}
