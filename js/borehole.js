// Borehole data (NADAG-like): one investigation per method (stop depth, stop code) and interpreted layers; derived values.
import { app, toast, fmt, methodById, sortMethods } from './state.js';

export const CERTAINTY = ['Sikker', 'Antatt', 'Usikker'];
const coll = new Intl.Collator('nb', { numeric: true, sensitivity: 'base' });
export const natCmp = (a, b) => coll.compare(String(a ?? ''), String(b ?? ''));
export const label = (p) => p.id || p.idSuggestion || '';
// Natural ID order; points without an ID come last.
export const idOrder = (a, b) => (!label(a) - !label(b)) || natCmp(label(a), label(b));

export async function loadBoreholeConfig() {
  const get = async (url, fallback) => {
    try { return await (await fetch(url, { cache: 'no-cache' })).json(); } catch { toast(`${url} kunne ikke leses`, 'err'); return fallback; }
  };
  [app.stopCodes, app.materials] = await Promise.all([
    get('config/stopcodes.json', [{ code: 'UKJ', name: 'Ukjent' }]),
    get('config/materials.json', [{ code: 'UKJ', name: 'Ukjent', color: '#d1d5db' }]),
  ]);
}
export const stopByCode = (c) => app.stopCodes.find((s) => s.code === c);
export const materialByCode = (c) => app.materials.find((m) => m.code === c);
export const peatCode = () => app.materials.find((m) => m.role === 'peat')?.code ?? 'MYR';
const rockCode = () => app.materials.find((m) => m.role === 'rock')?.code ?? 'BER';

// Keeps one investigation per method in step with p.methods (the symbol list); called from derive().
export function normalize(p) {
  p.strata ??= [];
  p.surveys ??= [];
  const have = new Map(p.surveys.map((s) => [s.method, s]));
  if (p.surveys.length !== p.methods.length || p.methods.some((m) => !have.has(m)))
    p.surveys = sortMethods(p.methods).map((m) => have.get(m) ?? { method: m, top: null, depth: null, stop: '' });
}

// ---- Derived values ----
const finite = Number.isFinite;
export const primary = (p) => sortMethods(p.methods)[0] ?? null;
export const surveyOf = (p, m) => p.surveys?.find((s) => s.method === m);
export const deepest = (p) => (p.surveys ?? []).reduce((b, s) => (finite(s.depth) && (!b || s.depth > b.depth) ? s : b), null);
export const maxDepth = (p) => deepest(p)?.depth ?? null;
export const stopCode = (p) => deepest(p)?.stop || '';
export const bottomOf = (p, mat) => (p.strata ?? []).reduce((v, l) => (l.material === mat && finite(l.to) ? Math.max(v ?? -Infinity, l.to) : v), null);
export const peatBottom = (p) => bottomOf(p, peatCode());
export const level = (p, d) => (finite(p.Z) && finite(d) ? p.Z - d : null);
// Rock level: Z minus top of the Berg layer, else Z minus the deepest stop depth coded as (assumed/proven) rock.
export function rockLevel(p) {
  const tops = (p.strata ?? []).filter((l) => l.material === rockCode() && finite(l.from)).map((l) => l.from);
  if (tops.length) return level(p, Math.min(...tops));
  const rock = (p.surveys ?? []).filter((s) => stopByCode(s.stop)?.rock && finite(s.depth));
  return rock.length ? level(p, Math.max(...rock.map((s) => s.depth))) : null;
}

// ---- Setters (call inside edit()) ----
export function setZ(p, v, source = 'manuell') {
  p.Z = v;
  p.zSource = v == null ? '' : source;
  p.zDataset = null;
}
export function setDepth(p, method, v) {
  if (!method) return;
  if (!p.methods.includes(method)) p.methods = sortMethods([...p.methods, method]);
  normalize(p);
  surveyOf(p, method).depth = v;
}
// Bottom of a material: update its deepest layer, or add one below the layers above (from 0 when there are none).
export function setBottom(p, mat, v, certainty = 'Antatt') {
  p.strata ??= [];
  const own = p.strata.filter((l) => l.material === mat).sort((a, b) => (b.to ?? -1) - (a.to ?? -1))[0];
  if (v == null) { if (own) p.strata.splice(p.strata.indexOf(own), 1); return; }
  if (own) own.to = v;
  else p.strata.push({ from: Math.max(0, ...p.strata.filter((l) => finite(l.to) && l.to <= v).map((l) => l.to)), to: v, material: mat, certainty });
  sortStrata(p);
}
export const sortStrata = (p) => p.strata.sort((a, b) => (a.from ?? 0) - (b.from ?? 0));

// ---- Value fields shared by quick mode, the table, paste, labels and counters ----
// key: 'Z' | 'peat' | 'depth:*' (primary method) | 'depth:TOT' | 'bottom:LEI'
export function field(key) {
  const [kind, arg] = key.split(':');
  if (kind === 'Z') return { key, label: 'Z', short: 'Z', unit: 'm', get: (p) => p.Z, set: (p, v) => setZ(p, v), applies: () => true };
  if (kind === 'peat') return { key, label: 'Bunn myr', short: 'Myr', unit: 'm', get: peatBottom, set: (p, v) => setBottom(p, peatCode(), v), applies: () => true };
  if (kind === 'depth' && arg === '*') return { key, label: 'Stoppdybde (primærmetode)', short: 'Dybde', unit: 'm', get: (p) => surveyOf(p, primary(p))?.depth, set: (p, v) => setDepth(p, primary(p), v), applies: (p) => !!primary(p) };
  if (kind === 'depth') return { key, label: `Stoppdybde ${arg}`, short: arg, unit: 'm', get: (p) => surveyOf(p, arg)?.depth, set: (p, v) => setDepth(p, arg, v), applies: (p) => p.methods.includes(arg) };
  if (kind === 'bottom') { const m = materialByCode(arg); return { key, label: `Bunn ${m?.name ?? arg}`, short: m?.name ?? arg, unit: 'm', get: (p) => bottomOf(p, arg), set: (p, v) => setBottom(p, arg, v), applies: () => true }; }
  return null;
}
export const fieldKeys = () => ['Z', 'peat', 'depth:*', ...app.methods.map((m) => `depth:${m.id}`), ...app.materials.filter((m) => m.role !== 'peat').map((m) => `bottom:${m.code}`)];

// ---- Validation (non-blocking warnings) ----
export function validate(points = app.doc.points) {
  const out = [], seen = new Map();
  for (const p of points) if (p.id) seen.set(p.id.toUpperCase(), (seen.get(p.id.toUpperCase()) ?? 0) + 1);
  for (const p of points) {
    const w = (msg) => out.push({ uid: p.uid, id: label(p) || '(uten ID)', msg });
    if (p.id && seen.get(p.id.toUpperCase()) > 1) w('ID-en er brukt flere ganger');
    const L = (p.strata ?? []).filter((l) => finite(l.from) && finite(l.to)).sort((a, b) => a.from - b.from);
    for (const l of p.strata ?? []) if (finite(l.from) && finite(l.to) && l.to < l.from) w(`Lag ${matName(l)}: til-dybde ${fmt(l.to)} er mindre enn fra-dybde ${fmt(l.from)}`);
    for (let i = 1; i < L.length; i++) if (L[i].from < L[i - 1].to - 1e-9) w(`Lag ${matName(L[i - 1])} og ${matName(L[i])} overlapper`);
    const md = maxDepth(p), deep = Math.max(...L.map((l) => l.to));
    if (finite(md) && L.length && deep > md + 1e-9) w(`Lag går til ${fmt(deep)} m, dypere enn borhullet (${fmt(md)} m)`);
    if (!finite(p.Z) && (finite(md) || L.length)) w('Z mangler, men dybder er lagt inn');
  }
  return out;
}
const matName = (l) => materialByCode(l.material)?.name ?? l.material ?? '?';

// ---- Numbers in free-text notes (from older projects): proposals only, nothing is moved automatically ----
export function noteProposals(points = app.doc.points) {
  const out = [];
  const re = /(?<![\w.,])(\d{1,4}(?:[.,]\d{1,3})?)(?![\w]|[.,]\d)/g;
  for (const p of points) {
    for (const m of String(p.note ?? '').matchAll(re)) {
      const value = parseFloat(m[1].replace(',', '.')), after = p.note.slice(m.index + m[1].length, m.index + m[1].length + 6).toLowerCase();
      if (!m[1].match(/[.,]/) && value >= 1900 && value <= 2100) continue; // a year
      // Only the clause before the number counts ("myr 0,6 m, stopp 4,2 m"); the nearest keyword wins.
      const before = p.note.slice(Math.max(0, m.index - 30), m.index).toLowerCase().split(/[;,]\s+|\.\s+|\n/).pop();
      const last = (re) => Math.max(-1, ...[...before.matchAll(re)].map((x) => x.index));
      const code = p.methods.map((c) => [c, last(new RegExp(`\\b${c.toLowerCase()}\\b`, 'g'))]).sort((a, b) => b[1] - a[1])[0];
      const hits = [['peat', last(/myr|torv/g)], ['Z', Math.max(last(/kote|\bz\b|moh|terreng|\bk\s*=|\+/g), /^\s*moh/.test(after) ? 99 : -1)],
        [code?.[1] >= 0 ? `depth:${code[0]}` : `depth:${primary(p)}`, Math.max(code?.[1] ?? -1, last(/dybde|stopp|boret|sondert|fjell|berg/g))]];
      let [target, at] = hits.sort((a, b) => b[1] - a[1])[0];
      if (at < 0) target = /^\s*m\b/.test(after) && p.methods.length ? `depth:${primary(p)}` : null;
      out.push({ uid: p.uid, id: label(p), note: p.note, start: m.index, text: m[1], value, target });
    }
  }
  return out.sort((a, b) => natCmp(a.id, b.id));
}
export const methodName = (id) => methodById(id)?.name ?? id;
