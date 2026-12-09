// «Flytt fra merknad?»: numbers found in notes, each with a guessed target field; only ticked rows are moved.
import { app, el, dialog, edit, toast, fmt, pointByUid } from './state.js';
import { noteProposals, field } from './borehole.js';

export async function moveFromNotes({ auto = false } = {}) {
  const props = noteProposals(app.doc.points);
  if (!props.length) return auto || toast('Fant ingen tall i merknadene');
  const rows = props.map((pr) => {
    const p = pointByUid(pr.uid);
    const keys = ['Z', 'peat', ...p.methods.map((m) => `depth:${m}`)];
    const cb = el('input', { type: 'checkbox', title: 'Flytt denne' });
    const cur = el('span', { class: 'note' });
    const sel = el('select', {}, el('option', { value: '' }, '– velg felt –'), keys.map((k) => el('option', { value: k, selected: k === pr.target }, field(k).label)));
    const show = () => {
      const v = sel.value ? field(sel.value).get(p) : null;
      cur.textContent = Number.isFinite(v) ? (Math.abs(v - pr.value) < 1e-9 ? 'samme verdi' : `erstatter ${fmt(v)}`) : '';
    };
    sel.addEventListener('change', () => { cb.checked = !!sel.value; show(); });
    show();
    const note = el('span', {}, pr.note.slice(0, pr.start), el('mark', {}, pr.text), pr.note.slice(pr.start + pr.text.length));
    return { pr, p, sel, cb, tr: el('tr', {}, el('td', {}, cb), el('td', {}, pr.id || '(uten ID)'), el('td', { class: 'note-text' }, note), el('td', { class: 'num' }, fmt(pr.value)), el('td', {}, sel, ' ', cur)) };
  });
  const tick = (label, fn) => el('button', { type: 'button', class: 'small', onclick: () => rows.forEach(fn) }, label);
  const body = el('div', {},
    el('p', { class: 'note', title: 'Målfeltet er gjettet ut fra teksten rundt tallet. Merknaden beholdes uendret.' }, `${props.length} tall i merknadene. Kryss av og velg målfelt – ingenting flyttes før du trykker «Flytt valgte».`),
    el('div', { class: 'row' }, tick('Kryss av alle med målfelt', (r) => (r.cb.checked = !!r.sel.value)), tick('Fjern alle kryss', (r) => (r.cb.checked = false))),
    el('div', { class: 'review-list' }, el('table', { class: 'note-moves' }, el('thead', {}, el('tr', {}, ['', 'ID', 'Merknad', 'Tall', 'Målfelt'].map((h) => el('th', {}, h)))), el('tbody', {}, rows.map((r) => r.tr)))));
  if (!(await dialog({ title: 'Flytt fra merknad?', body, wide: true, buttons: [{ label: 'Ikke nå', value: false }, { label: 'Flytt valgte', value: true, primary: true }] }))) return;
  const chosen = rows.filter((r) => r.cb.checked && r.sel.value);
  if (!chosen.length) return toast('Ingenting valgt');
  edit(() => chosen.forEach((r) => field(r.sel.value).set(r.p, r.pr.value)));
  toast(`${chosen.length} verdi${chosen.length > 1 ? 'er' : ''} flyttet fra merknad (Ctrl+Z angrer)`, 'ok');
}
