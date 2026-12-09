// Export: CSV, clipboard (TSV), GeoJSON, KOF, DXF R12, georeferenced PNG + world file.
import { app, el, dialog, download, toast, convert, ZONES, imageById, methodById, sortMethods, transformOf } from './state.js';
import { apply, mul, describe } from './georef.js';
import { drawRaster } from './overlay.js';
import { label, maxDepth, stopCode, peatBottom, rockLevel, idOrder, stopByCode, materialByCode } from './borehole.js';
import { confirmWarnings } from './tables.js';

const crsName = (epsg) => `${ZONES[epsg] ?? 'EPSG'} (EPSG:${epsg})`;
const codes = (p) => sortMethods(p.methods).join('+');
const srcName = (p) => (p.sourceImage ? imageById(p.sourceImage)?.name ?? '' : 'kart');
const latin1 = (s) => new Uint8Array([...s].map((c) => (c.charCodeAt(0) < 256 ? c.charCodeAt(0) : 63)));
const exportable = () => app.doc.points.filter((p) => Number.isFinite(p.E) && Number.isFinite(p.N)).sort(idOrder);
const short = (v) => (Number.isFinite(v) ? v.toFixed(2).replace(/\.?0+$/, '').replace('.', ',') : '');
const nameOf = (p, i) => p.id || p.idSuggestion || `P${i + 1}`;
const stamp = () => new Date().toISOString().slice(0, 10);
const baseName = () => (app.projectName || 'borpunkter').replace(/\.bpdig$/i, '').replace(/[^\wæøåÆØÅ.-]+/g, '_');

export function formatCsv(points, { sep = ';', dec = ',', epsg = app.doc.epsg } = {}) {
  const n = (v, d) => (Number.isFinite(v) ? v.toFixed(d).replace('.', dec) : '');
  const q = (s) => { s = String(s ?? ''); return s.includes(sep) || /["\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
  const lines = [`# Koordinatsystem: ${crsName(epsg)}`, ['ID', 'Metoder', 'Ø (E)', 'N', 'Z', 'Z-kilde', 'EPSG', 'Kildebilde', 'Verifisert', 'Merknad'].join(sep)];
  for (const p of points) lines.push([q(p.id), q(codes(p)), n(p.E, 3), n(p.N, 3), n(p.Z, 2), q(p.zSource), epsg, q(srcName(p)), p.verified ? 'ja' : 'nei', q(p.note)].join(sep));
  return lines.join('\r\n') + '\r\n';
}

export function formatTsv(points, dec = app.doc.settings.csvDecimal) {
  const n = (v, d) => (Number.isFinite(v) ? v.toFixed(d).replace('.', dec) : '');
  const clean = (s) => String(s ?? '').replace(/[\t\r\n]+/g, ' ');
  return [['ID', 'Metoder', 'Ø (E)', 'N', 'Z', 'Z-kilde', 'EPSG', 'Kildebilde', 'Verifisert', 'Merknad'].join('\t'),
    ...points.map((p) => [clean(p.id), codes(p), n(p.E, 3), n(p.N, 3), n(p.Z, 2), clean(p.zSource), app.doc.epsg, clean(srcName(p)), p.verified ? 'ja' : 'nei', clean(p.note)].join('\t'))].join('\r\n');
}

export function formatGeoJson(points, wgs84 = false) {
  const epsg = app.doc.epsg;
  const fc = {
    type: 'FeatureCollection',
    name: baseName(),
    features: points.map((p) => {
      const xy = wgs84 ? convert([p.E, p.N], epsg, 4326).map((v) => +v.toFixed(8)) : [+p.E.toFixed(3), +p.N.toFixed(3)];
      return { type: 'Feature', geometry: { type: 'Point', coordinates: Number.isFinite(p.Z) ? [...xy, p.Z] : xy },
        properties: { id: p.id || null, metoder: sortMethods(p.methods), metodenavn: sortMethods(p.methods).map((m) => methodById(m)?.name ?? m), z: p.Z ?? null, zKilde: p.zSource || null,
          maksDybde: maxDepth(p), stoppkode: stopCode(p) || null, bunnMyr: peatBottom(p), bergkote: rockLevel(p),
          undersokelser: (p.surveys ?? []).map((s) => ({ metode: s.method, metodenavn: methodById(s.method)?.name ?? s.method, dybdeTopp: s.top ?? null, stoppdybde: s.depth ?? null, stoppkode: s.stop || null, stoppkodeNavn: stopByCode(s.stop)?.name ?? null })),
          lag: (p.strata ?? []).map((l) => ({ fra: l.from ?? null, til: l.to ?? null, materiale: l.material || null, materialnavn: materialByCode(l.material)?.name ?? null, sikkerhet: l.certainty || null })),
          kildebilde: srcName(p), bildeX: p.px ?? null, bildeY: p.py ?? null, verifisert: !!p.verified, merknad: p.note || null } };
    }),
  };
  if (!wgs84) fc.crs = { type: 'name', properties: { name: `urn:ogc:def:crs:EPSG::${epsg}` } };
  return JSON.stringify(fc, null, 1);
}

// KOF 05 record: cols 2-3 "05", 5-14 name, 16-23 code, 25-36 X (north), 38-48 Y (east), 50-57 Z.
export function formatKof(points) {
  const pad = (s, n) => String(s ?? '').slice(0, n).padEnd(n);
  const num = (v, w) => { const s = v.toFixed(3); if (s.length > w) throw new Error(`Tallet ${s} er for bredt for KOF`); return s.padStart(w); };
  const lines = ['-05 PPPPPPPPPP KKKKKKKK XXXXXXXX.XXX YYYYYYY.YYY ZZZZ.ZZZ'];
  points.forEach((p, i) => lines.push(` 05 ${pad(nameOf(p, i), 10)} ${pad(codes(p), 8)} ${num(p.N, 12)} ${num(p.E, 11)} ${Number.isFinite(p.Z) ? num(p.Z, 8) : ''}`.trimEnd()));
  return lines.join('\r\n') + '\r\n';
}

const DXF_COLORS = [1, 3, 5, 6, 4, 2, 30, 140, 200, 7, 8, 9, 10, 50, 90, 170, 210, 240, 31, 151];
// Second text line under the ID: stop depth and peat bottom (Norwegian decimal comma).
const depthText = (p, opt) => [opt.depth && Number.isFinite(maxDepth(p)) ? `d ${short(maxDepth(p))}` : '', opt.peat && Number.isFinite(peatBottom(p)) ? `myr ${short(peatBottom(p))}` : ''].filter(Boolean).join(' ');
export function formatDxf(points, textHeight = 1, opt = { depth: true, peat: true }) {
  const layer = (p) => (sortMethods(p.methods)[0] ?? 'UKJENT').replace(/[^A-Za-z0-9_-]/g, '_');
  const layers = [...new Set(points.map(layer))];
  const g = (code, v) => `${code}\n${v}\n`;
  let s = g(0, 'SECTION') + g(2, 'HEADER') + g(9, '$ACADVER') + g(1, 'AC1009') + g(9, '$DWGCODEPAGE') + g(3, 'ANSI_1252') + g(0, 'ENDSEC');
  s += g(0, 'SECTION') + g(2, 'TABLES');
  s += g(0, 'TABLE') + g(2, 'LTYPE') + g(70, 1) + g(0, 'LTYPE') + g(2, 'CONTINUOUS') + g(70, 0) + g(3, 'Solid line') + g(72, 65) + g(73, 0) + g(40, '0.0') + g(0, 'ENDTAB');
  s += g(0, 'TABLE') + g(2, 'LAYER') + g(70, layers.length);
  layers.forEach((l, i) => (s += g(0, 'LAYER') + g(2, l) + g(70, 0) + g(62, DXF_COLORS[app.methods.findIndex((m) => m.id === l)] ?? DXF_COLORS[i % DXF_COLORS.length]) + g(6, 'CONTINUOUS')));
  s += g(0, 'ENDTAB') + g(0, 'ENDSEC') + g(0, 'SECTION') + g(2, 'ENTITIES');
  points.forEach((p, i) => {
    const z = Number.isFinite(p.Z) ? p.Z.toFixed(3) : '0.0', l = layer(p);
    s += g(0, 'POINT') + g(8, l) + g(10, p.E.toFixed(3)) + g(20, p.N.toFixed(3)) + g(30, z);
    s += g(0, 'TEXT') + g(8, l) + g(10, (p.E + textHeight * 0.6).toFixed(3)) + g(20, (p.N + textHeight * 0.3).toFixed(3)) + g(30, z) + g(40, textHeight) + g(1, nameOf(p, i));
    const dt = depthText(p, opt);
    if (dt) s += g(0, 'TEXT') + g(8, l) + g(10, (p.E + textHeight * 0.6).toFixed(3)) + g(20, (p.N - textHeight * 1.0).toFixed(3)) + g(30, z) + g(40, (textHeight * 0.8).toFixed(3)) + g(1, dt);
  });
  return s + g(0, 'ENDSEC') + g(0, 'EOF');
}

async function checkIds(points) {
  const missing = points.filter((p) => !p.id).length;
  if (!points.length) { toast('Ingen punkter å eksportere', 'warn'); return false; }
  if (!(await confirmWarnings(points))) return false;
  if (!missing) return true;
  return dialog({ title: 'Punkter uten ID', body: `<p>${missing} av ${points.length} punkt har ikke bekreftet ID. Eksportere likevel?</p>`, buttons: [{ label: 'Avbryt', value: false }, { label: 'Eksporter', value: true, primary: true }] });
}

export async function exportCsv() {
  const pts = exportable();
  if (!(await checkIds(pts))) return;
  const s = app.doc.settings;
  const sep = el('select', {}, [[';', 'Semikolon ;'], [',', 'Komma ,'], ['\t', 'Tabulator']].map(([v, l]) => el('option', { value: v, selected: s.csvSep === v }, l)));
  const dec = el('select', {}, [[',', 'Komma (norsk Excel)'], ['.', 'Punktum']].map(([v, l]) => el('option', { value: v, selected: s.csvDecimal === v }, l)));
  const body = el('div', {}, el('div', { class: 'field' }, el('span', {}, 'Skilletegn'), sep), el('div', { class: 'field' }, el('span', {}, 'Desimaltegn'), dec),
    el('p', { class: 'note' }, `Koordinater i ${crsName(app.doc.epsg)}. Første linje angir koordinatsystemet.`));
  if (!(await dialog({ title: 'Eksporter CSV', body, buttons: [{ label: 'Avbryt', value: false }, { label: 'Last ned', value: true, primary: true }] }))) return;
  if (sep.value === dec.value) return toast('Skilletegn og desimaltegn kan ikke være like', 'err');
  s.csvSep = sep.value; s.csvDecimal = dec.value;
  download(new Blob(['﻿' + formatCsv(pts, { sep: sep.value, dec: dec.value })], { type: 'text/csv;charset=utf-8' }), `${baseName()}_${stamp()}.csv`);
}

export async function copyClipboard() {
  const pts = exportable();
  if (!pts.length) return toast('Ingen punkter', 'warn');
  try {
    await navigator.clipboard.writeText(formatTsv(pts));
    toast(`${pts.length} punkt kopiert – lim inn i Excel`, 'ok');
  } catch (e) {
    toast('Kunne ikke skrive til utklippstavlen: ' + e.message, 'err');
  }
}

export async function exportGeoJson() {
  const pts = exportable();
  if (!(await checkIds(pts))) return;
  const v = await dialog({ title: 'Eksporter GeoJSON', body: `<p>Koordinatsystem for filen:</p>`, buttons: [{ label: 'Avbryt', value: null }, { label: 'WGS84 (lengde/bredde)', value: 'wgs' }, { label: crsName(app.doc.epsg), value: 'utm', primary: true }] });
  if (!v) return;
  download(new Blob([formatGeoJson(pts, v === 'wgs')], { type: 'application/geo+json' }), `${baseName()}_${v === 'wgs' ? 'wgs84' : app.doc.epsg}_${stamp()}.geojson`);
}

export async function exportKof() {
  const pts = exportable();
  if (!(await checkIds(pts))) return;
  try {
    download(new Blob([latin1(formatKof(pts))], { type: 'text/plain' }), `${baseName()}_${app.doc.epsg}_${stamp()}.kof`);
  } catch (e) {
    toast(e.message, 'err');
  }
}

export async function exportDxf() {
  const pts = exportable();
  if (!(await checkIds(pts))) return;
  const h = el('input', { type: 'text', value: '1,0' });
  const dep = el('input', { type: 'checkbox', checked: true }), peat = el('input', { type: 'checkbox', checked: true });
  const body = el('div', {}, el('div', { class: 'field' }, el('span', {}, 'Teksthøyde (m)'), h),
    el('div', { class: 'field' }, el('span', {}, 'Tekst under ID'), el('div', { class: 'row' }, el('label', { class: 'row' }, dep, 'Stoppdybde'), el('label', { class: 'row' }, peat, 'Bunn myr'))),
    el('p', { class: 'note', title: 'POINT + TEXT per borpunkt, ett lag per primærmetode.' }, 'Koordinater i ' + crsName(app.doc.epsg) + '.'));
  if (!(await dialog({ title: 'Eksporter DXF (R12)', body, buttons: [{ label: 'Avbryt', value: false }, { label: 'Last ned', value: true, primary: true }] }))) return;
  const th = parseFloat(h.value.replace(',', '.')) || 1;
  download(new Blob([latin1(formatDxf(pts, th, { depth: dep.checked, peat: peat.checked }))], { type: 'application/dxf' }), `${baseName()}_${app.doc.epsg}_${stamp()}.dxf`);
}

// The active map rendered north-up at its own resolution, zipped with a world file and .prj.
export async function exportGeorefPng() {
  const img = imageById(app.activeImage), r = img && app.rasters.get(img.id);
  if (!r) return toast('Velg et kart i Lag-fanen først', 'warn');
  const t = transformOf(img), d = describe(t.M);
  let res = Math.sqrt(d.sx * d.sy);
  const corners = [[0, 0], [img.width, 0], [img.width, img.height], [0, img.height]].map(([x, y]) => apply(t.M, x, y));
  const minE = Math.min(...corners.map((c) => c[0])), maxE = Math.max(...corners.map((c) => c[0]));
  const minN = Math.min(...corners.map((c) => c[1])), maxN = Math.max(...corners.map((c) => c[1]));
  let W = Math.ceil((maxE - minE) / res), H = Math.ceil((maxN - minN) / res);
  const k = Math.max(1, Math.sqrt((W * H) / 80e6));
  if (k > 1) { res *= k; W = Math.ceil((maxE - minE) / res); H = Math.ceil((maxN - minN) / res); }
  const canvas = el('canvas', { width: W, height: H }), ctx = canvas.getContext('2d');
  const S = [1 / res, 0, -minE / res, 0, -1 / res, maxN / res, 0, 0, 1];
  drawRaster(ctx, r.canvas, mul(S, t.M), 1);
  const png = await new Promise((ok) => canvas.toBlob(ok, 'image/png'));
  const name = img.name.replace(/\.[^.]+$/, '').replace(/[^\wæøåÆØÅ.-]+/g, '_');
  const world = [res, 0, 0, -res, minE + res / 2, maxN - res / 2].map((v) => v.toFixed(6)).join('\r\n') + '\r\n';
  const zone = app.doc.epsg % 100;
  const prj = `PROJCS["ETRS_1989_UTM_Zone_${zone}N",GEOGCS["GCS_ETRS_1989",DATUM["D_ETRS_1989",SPHEROID["GRS_1980",6378137.0,298.257222101]],PRIMEM["Greenwich",0.0],UNIT["Degree",0.0174532925199433]],PROJECTION["Transverse_Mercator"],PARAMETER["False_Easting",500000.0],PARAMETER["False_Northing",0.0],PARAMETER["Central_Meridian",${zone * 6 - 183}.0],PARAMETER["Scale_Factor",0.9996],PARAMETER["Latitude_Of_Origin",0.0],UNIT["Meter",1.0]]`;
  const zip = new JSZip();
  zip.file(`${name}.png`, png);
  zip.file(`${name}.pgw`, world);
  zip.file(`${name}.prj`, prj);
  download(await zip.generateAsync({ type: 'blob' }), `${name}_georeferert_${app.doc.epsg}.zip`);
  toast(`Eksportert ${W}×${H} px, ${res.toFixed(3)} m/px${t.type === 'projective' ? ' (projektiv transformasjon resamplet)' : ''}`, 'ok');

}
