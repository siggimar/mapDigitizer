// Map labels (ID, Z, stop depth, peat bottom, rock level), readability options, label dragging, missing-value rings,
// colour by peat depth with a legend, Z-vs-DTM deviation and the status-bar counters.
import { app, on, $, el, fmt } from './state.js';
import { label, maxDepth, peatBottom, rockLevel, field } from './borehole.js';

export const LABEL_FIELDS = [['id', 'ID'], ['Z', 'Z'], ['depth', 'Stoppdybde'], ['peat', 'Bunn myr'], ['rock', 'Bergkote']];
export const PEAT_CLASSES = [[0.5, '#fde68a', '< 0,5 m'], [1, '#f59e0b', '0,5–1 m'], [2, '#b45309', '1–2 m'], [3, '#78350f', '2–3 m'], [Infinity, '#3b1d06', '≥ 3 m']];
const DTM_SOURCE = 'terreng (DTM)';
let boxes = []; // last drawn label boxes in CSS px, for hit tests

// Short number: at most two decimals, no trailing zeros ("34,2").
const short = (v) => fmt(v, 2).replace(/,?0+$/, '');
export function dtmDeviation(p) {
  const s = app.doc.settings;
  if (!s.dtmCompare || !Number.isFinite(p.Z) || !Number.isFinite(p.zDtm) || p.zSource === DTM_SOURCE) return null;
  const d = p.Z - p.zDtm;
  return Math.abs(d) > (s.dtmLimit ?? 2) ? d : null;
}
export function labelText(p) {
  const parts = [], f = app.doc.settings.labelFields ?? ['id'];
  const add = (key, prefix, v) => f.includes(key) && Number.isFinite(v) && parts.push(`${prefix} ${short(v)}`);
  if (f.includes('id') && label(p)) parts.push(p.id || `${p.idSuggestion}?`);
  add('Z', 'z', p.Z);
  add('depth', 'd', maxDepth(p));
  add('peat', 'myr', peatBottom(p));
  add('rock', 'berg', rockLevel(p));
  const dev = dtmDeviation(p);
  if (dev != null) parts.push(`Δ${dev > 0 ? '+' : ''}${short(dev)}`);
  return parts.join(' | ');
}

export const peatColor = (v) => (v == null ? null : v <= 0 ? '#e5e7eb' : PEAT_CLASSES.find(([max]) => v < max)[1]);
// The value being worked on (quick-entry field) is missing on this point.
export function missingWork(p) {
  const s = app.doc.settings, fd = field(s.quickField ?? 'peat');
  return (app.mode === 'quick' || s.markMissing) && fd?.applies(p) && !Number.isFinite(fd.get(p));
}

// Under the symbol: peat colour disc. Over it: red ring (missing value), orange diamond (DTM deviation).
export function drawUnder(ctx, p, x, y, px) {
  if (!app.doc.settings.peatColors) return;
  const c = peatColor(peatBottom(p));
  if (!c) return;
  ctx.beginPath(); ctx.arc(x, y, px * 0.95, 0, Math.PI * 2);
  ctx.fillStyle = c; ctx.fill();
  ctx.lineWidth = px / 14; ctx.strokeStyle = '#fff'; ctx.stroke();
}
export function drawOver(ctx, p, x, y, px) {
  if (missingWork(p)) {
    ctx.lineWidth = px / 7;
    ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.arc(x, y, px * 0.9, 0, Math.PI * 2); ctx.stroke();
    ctx.lineWidth = px / 11; ctx.strokeStyle = '#dc2626'; ctx.stroke();
  }
  if (dtmDeviation(p) != null) {
    const r = px * 1.05;
    ctx.beginPath(); ctx.moveTo(x, y - r); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r); ctx.lineTo(x - r, y); ctx.closePath();
    ctx.lineWidth = px / 12; ctx.strokeStyle = '#ea580c'; ctx.setLineDash([px / 5, px / 8]); ctx.stroke(); ctx.setLineDash([]);
  }
}

// Labels after all symbols: optional overlap removal (selected first, then natural ID order), halo or box, leader line when moved.
export function drawLabels(ctx, items, r) {
  const s = app.doc.settings, size = (s.labelSize ?? 12) * r, pad = 3 * r, placed = [];
  boxes = [];
  ctx.font = `700 ${size}px system-ui, sans-serif`;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const sel = new Set(app.selection);
  items.sort((a, b) => (sel.has(b.p.uid) - sel.has(a.p.uid)) || (!!b.p.labelOffset - !!a.p.labelOffset));
  for (const it of items) {
    const w = ctx.measureText(it.text).width, [ox, oy] = (it.p.labelOffset ?? [0, 0]).map((v) => v * r);
    const x = it.x + ox, y = it.y + oy, box = [x - pad, y - size / 2 - pad, w + 2 * pad, size + 2 * pad];
    if (s.declutter && placed.some((b) => b[0] < box[0] + box[2] && box[0] < b[0] + b[2] && b[1] < box[1] + box[3] && box[1] < b[1] + b[3])) continue;
    placed.push(box);
    if (Math.hypot(ox, oy) > 20 * r) { // leader line back to the symbol
      ctx.strokeStyle = 'rgba(17,24,39,.7)'; ctx.lineWidth = r;
      ctx.beginPath(); ctx.moveTo(it.cx, it.cy); ctx.lineTo(Math.max(box[0], Math.min(it.cx, box[0] + box[2])), Math.max(box[1], Math.min(it.cy, box[1] + box[3]))); ctx.stroke();
    }
    if (s.labelStyle === 'box') {
      ctx.fillStyle = 'rgba(255,255,255,.92)'; ctx.fillRect(...box);
      ctx.strokeStyle = sel.has(it.p.uid) ? '#1d4ed8' : 'rgba(17,24,39,.45)'; ctx.lineWidth = r; ctx.strokeRect(...box);
    } else {
      ctx.lineJoin = 'round'; ctx.lineWidth = size / 3.2; ctx.strokeStyle = '#fff'; ctx.strokeText(it.text, x, y);
    }
    ctx.fillStyle = it.p.id ? '#111' : '#b45309';
    ctx.fillText(it.text, x, y);
    boxes.push({ uid: it.p.uid, text: it.text, x: box[0] / r, y: box[1] / r, w: box[2] / r, h: box[3] / r });
  }
}
export const drawnLabels = () => boxes;
export const labelAt = ([x, y]) => [...boxes].reverse().find((b) => x >= b.x && x <= b.x + b.w && y >= b.y && y <= b.y + b.h)?.uid ?? null;

// Status bar: "Z: 23/41 · Myr: 15/41" (+ the quick-entry field when it is something else).
function counters() {
  const pts = app.doc.points, out = [];
  if (pts.length) {
    const count = (fd) => { const a = pts.filter(fd.applies); return `${fd.short}: ${a.filter((p) => Number.isFinite(fd.get(p))).length}/${a.length}`; };
    out.push(count(field('Z')), count(field('peat')));
    const q = app.doc.settings.quickField;
    if (q && q !== 'Z' && q !== 'peat') out.push(count(field(q)));
    const dev = app.doc.settings.dtmCompare ? pts.filter((p) => dtmDeviation(p) != null).length : 0;
    if (dev) out.push(`Avvik fra DTM: ${dev}`);
  }
  $('#st-count').textContent = out.join(' · ');
}
function legend() {
  const box = $('#legend');
  box.hidden = !app.doc.settings.peatColors;
  if (!box.hidden) box.replaceChildren(el('strong', {}, 'Bunn myr'), ...PEAT_CLASSES.map(([, c, t]) => el('div', {}, el('i', { style: `background:${c}` }), t)), el('div', {}, el('i', { style: 'background:#e5e7eb' }), 'ingen myr (0)'));
}
export function initLabels() {
  for (const ev of ['change', 'settings', 'settings-loaded', 'quick-field', 'mode']) on(ev, () => { counters(); legend(); });
}
