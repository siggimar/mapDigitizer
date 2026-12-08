// Import of PDF / raster / (Geo)TIFF / world files, page picker, crop and rotate.
import { app, emit, edit, $, el, uid, toast, dialog, convert } from './state.js';
import { mul, invert, apply, fitAffine, matrixToRough, roughMatrix } from './georef.js';
import { initialPlacement } from './overlay.js';

const RASTER = /\.(jpe?g|png|bmp|webp|gif)$/i, TIFF = /\.tiff?$/i, PDF = /\.pdf$/i, WORLD = /\.(jgw|pgw|tfw|wld|jpgw|pngw|tifw|bpw|bmpw|gfw)$/i;
const MAX_PIXELS = 120e6;
let pdfjs = null;

async function loadPdfjs() {
  if (!pdfjs) {
    pdfjs = await import('../lib/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = new URL('../lib/pdfjs/pdf.worker.min.mjs', import.meta.url).href;
  }
  return pdfjs;
}

export function initImporter() {
  const input = $('#file-import');
  $('#btn-import').addEventListener('click', () => input.click());
  input.addEventListener('change', () => { importFiles([...input.files]); input.value = ''; });
  const zone = $('#dropzone');
  let depth = 0;
  addEventListener('dragenter', (e) => { if (e.dataTransfer?.types.includes('Files')) { depth++; zone.hidden = false; } });
  addEventListener('dragleave', () => { if (--depth <= 0) { depth = 0; zone.hidden = true; } });
  addEventListener('dragover', (e) => e.preventDefault());
  addEventListener('drop', (e) => {
    e.preventDefault();
    depth = 0;
    zone.hidden = true;
    const files = [...(e.dataTransfer?.files ?? [])];
    const project = files.find((f) => /\.(bpdig|zip)$/i.test(f.name));
    if (project) return emit('open-file', project);
    importFiles(files);
  });
}

const base = (n) => n.replace(/\.[^.]+$/, '').toLowerCase();

export async function importFiles(files) {
  const worlds = files.filter((f) => WORLD.test(f.name));
  for (const f of files.filter((f) => !WORLD.test(f.name))) {
    if (!RASTER.test(f.name) && !TIFF.test(f.name) && !PDF.test(f.name)) { toast(`Ukjent filtype: ${f.name}`, 'warn'); continue; }
    try {
      await importOne(f, worlds.find((w) => base(w.name) === base(f.name)));
    } catch (e) {
      console.error(e);
      toast(`Kunne ikke importere ${f.name}: ${e.message}`, 'err', 8000);
    }
  }
}

async function importOne(file, worldFile) {
  const fileRec = { id: uid(), name: file.name, type: file.type || guessType(file.name), size: file.size };
  let picks = [{ page: 1, dpi: null }], prep = false;
  if (PDF.test(file.name)) {
    const pdf = await (await loadPdfjs()).getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const r = await pagePicker(file.name, pdf.numPages, (n, c) => pdfThumb(pdf, n, c), true);
    if (!r) return;
    picks = r.pages.map((page) => ({ page, dpi: r.dpi }));
    prep = r.prep;
  } else if (TIFF.test(file.name)) {
    const buf = await file.arrayBuffer(), pages = tiffPages(buf);
    if (pages.length > 1) {
      const r = await pagePicker(file.name, pages.length, null, false);
      if (!r) return;
      picks = r.pages.map((page) => ({ page, dpi: null }));
      prep = r.prep;
    }
  }
  app.blobs.set(fileRec.id, file);
  const world = worldFile ? parseWorld(await worldFile.text()) : null;
  const added = [];
  for (const pick of picks) {
    toast(`Leser ${file.name}${picks.length > 1 ? ` side ${pick.page}` : ''} …`, 'info', 30000);
    const d = await decode(fileRec, file, pick);
    const img = {
      id: uid(), fileId: fileRec.id, name: picks.length > 1 || d.pages > 1 ? `${file.name} s.${pick.page}` : file.name,
      page: pick.page, dpi: d.dpi, ops: [], width: d.canvas.width, height: d.canvas.height,
      visible: true, opacity: 0.8, locked: false, georef: { rough: null, gcps: [], method: 'auto', source: null },
    };
    app.rasters.set(img.id, { canvas: d.canvas, text: d.text });
    const geo = d.geo ?? (world ? { M: world, epsg: app.doc.epsg, source: 'world file' } : null);
    if (geo) applyFileGeoref(img, geo);
    else initialPlacement(img);
    added.push(img);
  }
  edit(() => { app.doc.files.push(fileRec); app.doc.images.push(...added); });
  emit('file-added', fileRec);
  const last = added.at(-1);
  emit('set-active-image', last.id);
  emit('zoom-image', last.id);
  const geoNote = last.georef.source ? ` Georeferert fra ${last.georef.source}.` : ' Plasser kartet med Grovplassering (M) eller Kontrollpunkt (G).';
  toast(`${file.name} importert (${last.width}×${last.height} px).${geoNote}`, 'ok', 6000);
  if (prep) for (const img of added) await cropRotate(img);
}

const guessType = (n) => (PDF.test(n) ? 'application/pdf' : TIFF.test(n) ? 'image/tiff' : /png$/i.test(n) ? 'image/png' : /webp$/i.test(n) ? 'image/webp' : /bmp$/i.test(n) ? 'image/bmp' : 'image/jpeg');

// Decode a file (page, dpi) into a canvas; used by import and by project open.
export async function decode(fileRec, blob, { page = 1, dpi = null }) {
  if (PDF.test(fileRec.name)) return decodePdf(blob, page, dpi || app.doc.settings.pdfDpi || 200);
  if (TIFF.test(fileRec.name)) return decodeTiff(await blob.arrayBuffer(), page);
  const bmp = await createImageBitmap(blob);
  const canvas = el('canvas', { width: bmp.width, height: bmp.height });
  canvas.getContext('2d').drawImage(bmp, 0, 0);
  bmp.close?.();
  return { canvas, text: null, dpi: null, pages: 1 };
}

async function decodePdf(blob, n, dpi) {
  const lib = await loadPdfjs();
  const pdf = await lib.getDocument({ data: new Uint8Array(await blob.arrayBuffer()) }).promise;
  const page = await pdf.getPage(n);
  let vp = page.getViewport({ scale: dpi / 72 });
  if (vp.width * vp.height > MAX_PIXELS) {
    dpi = Math.floor(dpi * Math.sqrt(MAX_PIXELS / (vp.width * vp.height)));
    vp = page.getViewport({ scale: dpi / 72 });
    toast(`Siden er stor – rendret med ${dpi} DPI`, 'warn', 6000);
  }
  const canvas = el('canvas', { width: Math.floor(vp.width), height: Math.floor(vp.height) });
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  await page.render({ canvasContext: ctx, viewport: vp }).promise;
  // Text items with positions in canvas pixels, split into whitespace-separated tokens.
  const text = [];
  for (const it of (await page.getTextContent()).items) {
    if (!it.str?.trim()) continue;
    const m = lib.Util.transform(vp.transform, it.transform), fh = Math.hypot(m[2], m[3]), W = (it.width * dpi) / 72;
    const len = it.str.length || 1;
    let i = 0;
    for (const tok of it.str.split(/(\s+)/)) {
      if (tok.trim()) text.push({ str: tok, x: m[4] + (W * i) / len, y: m[5] - fh, w: (W * tok.length) / len, h: fh });
      i += tok.length;
    }
  }
  const pages = pdf.numPages;
  pdf.destroy();
  return { canvas, text, dpi, pages };
}

async function pdfThumb(pdf, n, canvas) {
  const page = await pdf.getPage(n), vp0 = page.getViewport({ scale: 1 });
  const vp = page.getViewport({ scale: 160 / Math.max(vp0.width, vp0.height) });
  canvas.width = vp.width;
  canvas.height = vp.height;
  await page.render({ canvasContext: canvas.getContext('2d'), viewport: vp }).promise;
}

const tiffPages = (buf) => UTIF.decode(buf).filter((i) => i.t256 && i.t257 && !(i.t254 && i.t254[0] & 1));

function decodeTiff(buf, n) {
  const ifds = UTIF.decode(buf), pages = ifds.filter((i) => i.t256 && i.t257 && !(i.t254 && i.t254[0] & 1));
  const ifd = pages[n - 1] ?? pages[0];
  UTIF.decodeImage(buf, ifd, ifds);
  const rgba = UTIF.toRGBA8(ifd), w = ifd.width, h = ifd.height;
  const canvas = el('canvas', { width: w, height: h });
  canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, w * h * 4), w, h), 0, 0);
  const res = ifd.t282?.[0], unit = ifd.t296?.[0] ?? 2;
  const dpi = res ? Math.round(unit === 3 ? res * 2.54 : res) : null;
  return { canvas, text: null, dpi: dpi > 10 ? dpi : null, geo: geoTiff(ifd), pages: pages.length };
}

// GeoTIFF tags: ModelTransformation, or ModelTiepoint + ModelPixelScale; CRS from GeoKeyDirectory.
function geoTiff(ifd) {
  const keys = {}, dir = ifd.t34735;
  if (dir) for (let i = 4; i + 3 < dir.length; i += 4) if (dir[i + 1] === 0) keys[dir[i]] = dir[i + 3];
  let M = null;
  if (ifd.t34264?.length >= 16) {
    const t = ifd.t34264;
    M = [t[0], t[1], t[3], t[4], t[5], t[7], 0, 0, 1];
  } else if (ifd.t33922?.length >= 6 && ifd.t33550?.length >= 2) {
    const [i, j, , x, y] = ifd.t33922, [sx, sy] = ifd.t33550;
    M = [sx, 0, x - i * sx, 0, -sy, y + j * sy, 0, 0, 1];
  }
  if (!M) return null;
  if (keys[1025] === 2) M = mul(M, [1, 0, -0.5, 0, 1, -0.5, 0, 0, 1]); // PixelIsPoint
  const epsg = keys[3072] && keys[3072] !== 32767 ? keys[3072] : keys[2048] === 4326 ? 4326 : null;
  return { M, epsg, source: epsg ? `GeoTIFF (EPSG:${epsg})` : 'GeoTIFF (ukjent CRS)' };
}

// World file: A D B E C F, referring to pixel centres.
function parseWorld(text) {
  const v = text.trim().split(/\s+/).map(Number);
  if (v.length < 6 || v.some((x) => !Number.isFinite(x))) return null;
  const [A, D, B, E, C, F] = v;
  return [A, B, C - 0.5 * A - 0.5 * B, D, E, F - 0.5 * D - 0.5 * E, 0, 0, 1];
}

function applyFileGeoref(img, { M, epsg, source }) {
  let src = epsg ?? app.doc.epsg;
  if (!proj4.defs(`EPSG:${src}`)) {
    toast(`Ukjent CRS EPSG:${src} – antar arbeids-CRS`, 'warn', 7000);
    src = app.doc.epsg;
  }
  if (!epsg) toast(`${source}: CRS ikke oppgitt – antar EPSG:${app.doc.epsg}`, 'warn', 7000);
  if (src !== app.doc.epsg) {
    const pts = [[0, 0], [img.width, 0], [0, img.height], [img.width, img.height], [img.width / 2, img.height / 2]];
    M = fitAffine(pts, pts.map(([x, y]) => convert(apply(M, x, y), src, app.doc.epsg))) ?? M;
  }
  img.georef.rough = matrixToRough(M, img.width, img.height);
  img.georef.source = source;
}

// Page picker for PDF / multi-page TIFF; returns {pages, dpi, prep}.
async function pagePicker(name, count, thumb, isPdf) {
  const pages = el('div', { class: 'pages' });
  for (let n = 1; n <= count; n++) {
    const c = el('canvas', { width: 90, height: 120 });
    pages.append(el('label', {}, el('input', { type: 'checkbox', value: n, checked: n === 1 }), thumb && n <= 30 ? c : null, `Side ${n}`));
    if (thumb && n <= 30) thumb(n, c).catch(() => {});
  }
  const dpi = el('select', {}, [150, 200, 300].map((d) => el('option', { value: d, selected: d === (app.doc.settings.pdfDpi || 200) }, `${d} DPI`)));
  const prep = el('input', { type: 'checkbox' });
  const body = el('div', {},
    count > 1 ? el('p', { class: 'note' }, 'Velg én eller flere sider. Hver side blir et eget kart.') : null,
    count > 1 ? pages : null,
    isPdf ? el('div', { class: 'field' }, el('span', {}, 'Oppløsning'), dpi) : null,
    isPdf ? el('p', { class: 'note' }, 'Høyere DPI gir skarpere kart, men bruker mer minne. Punktposisjoner lagres i bildepiksler for valgt DPI.') : null,
    el('label', { class: 'row' }, prep, 'Beskjær / roter etter import'));
  const ok = await dialog({ title: `Importer ${name}`, body, buttons: [{ label: 'Avbryt', value: false }, { label: 'Importer', value: true, primary: true }] });
  if (!ok) return null;
  const sel = [...pages.querySelectorAll('input:checked')].map((i) => +i.value);
  if (isPdf) app.doc.settings.pdfDpi = +dpi.value;
  return { pages: sel.length ? sel : [1], dpi: +dpi.value, prep: prep.checked };
}

// ---- Crop / rotate: a list of steps applied to the decoded raster; pixel data of points and GCPs follow ----
export function stepMatrix(step, w, h) {
  if (step.rot === 90) return { M: [0, -1, h, 1, 0, 0, 0, 0, 1], w: h, h: w };
  if (step.rot === 180) return { M: [-1, 0, w, 0, -1, h, 0, 0, 1], w, h };
  if (step.rot === 270) return { M: [0, 1, 0, -1, 0, w, 0, 0, 1], w: h, h: w };
  const [x, y, cw, ch] = step.crop;
  return { M: [1, 0, -x, 0, 1, -y, 0, 0, 1], w: cw, h: ch };
}

export function applyStep(canvas, step) {
  const { M, w, h } = stepMatrix(step, canvas.width, canvas.height);
  const out = el('canvas', { width: w, height: h }), ctx = out.getContext('2d');
  ctx.setTransform(M[0], M[3], M[1], M[4], M[2], M[5]);
  ctx.drawImage(canvas, 0, 0);
  return out;
}

const transformBox = (M, t) => {
  const c = [[t.x, t.y], [t.x + t.w, t.y], [t.x, t.y + t.h], [t.x + t.w, t.y + t.h]].map(([x, y]) => apply(M, x, y));
  const xs = c.map((p) => p[0]), ys = c.map((p) => p[1]);
  return { ...t, x: Math.min(...xs), y: Math.min(...ys), w: Math.max(...xs) - Math.min(...xs), h: Math.max(...ys) - Math.min(...ys) };
};

export function applySteps(raster, steps) {
  let { canvas, text } = raster;
  for (const s of steps) {
    const { M } = stepMatrix(s, canvas.width, canvas.height);
    canvas = applyStep(canvas, s);
    text = text?.map((t) => transformBox(M, t)).filter((t) => t.x + t.w > 0 && t.y + t.h > 0 && t.x < canvas.width && t.y < canvas.height);
  }
  return { canvas, text };
}

// Interactive crop/rotate of an imported map; keeps its placement, points and control points.
export async function cropRotate(img) {
  const r0 = app.rasters.get(img.id);
  if (!r0) return;
  const steps = [];
  let cur = r0.canvas, crop = null;
  const view = el('canvas', { class: 'prep-canvas' });
  const info = el('span', { class: 'note' });
  const redraw = () => {
    const k = Math.min(900 / cur.width, 560 / cur.height, 1);
    view.width = Math.round(cur.width * k);
    view.height = Math.round(cur.height * k);
    const ctx = view.getContext('2d');
    ctx.drawImage(cur, 0, 0, view.width, view.height);
    if (crop) {
      ctx.fillStyle = 'rgba(0,0,0,.45)';
      const [x, y, w, h] = crop.map((v) => v * k);
      ctx.fillRect(0, 0, view.width, y); ctx.fillRect(0, y + h, view.width, view.height - y - h);
      ctx.fillRect(0, y, x, h); ctx.fillRect(x + w, y, view.width - x - w, h);
      ctx.strokeStyle = '#1d4ed8'; ctx.lineWidth = 2; ctx.strokeRect(x, y, w, h);
    }
    info.textContent = `${cur.width}×${cur.height} px${crop ? ` → beskjæring ${Math.round(crop[2])}×${Math.round(crop[3])}` : ''}`;
    view.dataset.k = k;
  };
  const rotate = (deg) => { if (crop) applyCrop(); steps.push({ rot: deg }); cur = applyStep(cur, { rot: deg }); redraw(); };
  const applyCrop = () => { if (!crop) return; const c = crop.map(Math.round); steps.push({ crop: c }); cur = applyStep(cur, { crop: c }); crop = null; };
  let start = null;
  view.addEventListener('pointerdown', (e) => { const k = +view.dataset.k; start = [e.offsetX / k, e.offsetY / k]; view.setPointerCapture(e.pointerId); });
  view.addEventListener('pointermove', (e) => {
    if (!start) return;
    const k = +view.dataset.k, x = Math.max(0, Math.min(cur.width, e.offsetX / k)), y = Math.max(0, Math.min(cur.height, e.offsetY / k));
    crop = [Math.min(start[0], x), Math.min(start[1], y), Math.abs(x - start[0]), Math.abs(y - start[1])];
    redraw();
  });
  view.addEventListener('pointerup', () => { start = null; if (crop && (crop[2] < 10 || crop[3] < 10)) crop = null; redraw(); });
  redraw();
  const body = el('div', {},
    el('div', { class: 'row' }, el('button', { type: 'button', onclick: () => rotate(270) }, '⟲ 90°'), el('button', { type: 'button', onclick: () => rotate(90) }, '⟳ 90°'),
      el('button', { type: 'button', onclick: () => { steps.length = 0; cur = r0.canvas; crop = null; redraw(); } }, 'Nullstill'), info),
    el('p', { class: 'note' }, 'Dra et rektangel for å beskjære (f.eks. fjerne tegningshode). Plassering, punkter og kontrollpunkter følger med.'), view);
  if (!(await dialog({ title: `Beskjær / roter «${img.name}»`, body, wide: true, buttons: [{ label: 'Avbryt', value: false }, { label: 'Bruk', value: true, primary: true }] }))) return;
  applyCrop();
  if (!steps.length) return;
  // Pixel map old -> new; placement is kept by composing the old transform with its inverse.
  let w = img.width, h = img.height, S = [1, 0, 0, 0, 1, 0, 0, 0, 1];
  for (const s of steps) { const r = stepMatrix(s, w, h); S = mul(r.M, S); w = r.w; h = r.h; }
  const Si = invert(S), oldRough = roughMatrix(img.georef.rough, img.width, img.height);
  app.rasters.set(img.id, applySteps(r0, steps));
  edit(() => {
    img.ops = [...(img.ops ?? []), ...steps];
    img.georef.rough = matrixToRough(mul(oldRough, Si), w, h);
    img.width = w;
    img.height = h;
    for (const g of img.georef.gcps) [g.px, g.py] = apply(S, g.px, g.py);
    for (const p of app.doc.points) if (p.sourceImage === img.id) [p.px, p.py] = apply(S, p.px, p.py);
  });
}

// Rebuild the raster of a saved image (project open / session restore) and check its size.
export async function rebuild(img, fileRec, blob) {
  const d = await decode(fileRec, blob, { page: img.page, dpi: img.dpi });
  const r = applySteps({ canvas: d.canvas, text: d.text }, img.ops ?? []);
  if (r.canvas.width !== img.width || r.canvas.height !== img.height) {
    const k = img.width / r.canvas.width;
    const c = el('canvas', { width: img.width, height: img.height });
    c.getContext('2d').drawImage(r.canvas, 0, 0, img.width, img.height);
    r.text = r.text?.map((t) => ({ ...t, x: t.x * k, y: t.y * k, w: t.w * k, h: t.h * k }));
    r.canvas = c;
    console.warn(`Bildestørrelse avviker for ${img.name}; skalert til lagret størrelse`);
  }
  app.rasters.set(img.id, r);
}
