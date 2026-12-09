// End-to-end workflow in headless Chrome: import → georeference → digitize → export → save → reload/reopen.
// Needs playwright-core. Usage: node tests/e2e-workflow.js [baseUrl] (default: the repo served through Playwright routing, no server).
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const { ORIGIN, CHROME, serveRepo } = require('./harness');

const BASE = process.argv[2] || ORIGIN;
const DATA = path.join(__dirname, 'data'), OUT = path.join(DATA, 'out');
fs.mkdirSync(OUT, { recursive: true });
const truth = JSON.parse(fs.readFileSync(path.join(DATA, 'truth.json'), 'utf8'));
const PH = truth.page[1];
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${info}`); };
const f3 = (v) => v.toFixed(3);

async function boot(page) {
  await page.goto(BASE + 'index.html');
  await page.waitForFunction(() => window.bpdig, null, { timeout: 30000 });
}
// Fresh context with the File System Access API hidden, so Save/Open use the download/upload fallback.
async function newPage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
  if (BASE === ORIGIN) await serveRepo(ctx);
  await ctx.addInitScript(() => { for (const k of ['showSaveFilePicker', 'showOpenFilePicker']) Object.defineProperty(window, k, { value: undefined, configurable: true }); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  page.on('console', (m) => m.type() === 'error' && !/favicon|tile|cache\.kartverket/.test(m.text()) && console.log('console.error:', m.text()));
  return page;
}

// Mode switches open/resize the split view and fit it (deferred): let the layout settle before scripted clicks.
const pressMode = async (page, key) => { await page.keyboard.press(key); await page.waitForTimeout(600); };
async function clickAt(page, which, coord, res) {
  const px = await page.evaluate(([which, coord, res]) => new Promise((ok) => {
    const m = which === 'map' ? bpdig.app.map : bpdig.app.imgMap, v = m.getView();
    v.cancelAnimations(); v.setCenter(coord); v.setResolution(res); m.renderSync();
    ok(m.getPixelFromCoordinate(coord));
  }), [which, coord, res]);
  const box = await page.locator(which === 'map' ? '#map' : '#imgmap').boundingBox();
  await page.mouse.move(box.x + px[0] - 3, box.y + px[1] - 3);
  await page.mouse.click(box.x + px[0], box.y + px[1]);
}
const clickMap = (page, E, N, res = 0.05) => clickAt(page, 'map', [E, N], res);
const clickImg = (page, px, py, res = 0.2) => clickAt(page, 'img', [px, -py], res);
const mapOfPixel = (page, px, py) => page.evaluate(async ([px, py]) => {
  const s = await import(new URL('js/state.js', document.baseURI).href);
  return s.pixelToMap(s.app.doc.images[0], px, py);
}, [px, py]);
const setMethod = (page, id) => page.evaluate(async (id) => (await import(new URL('js/digitize.js', document.baseURI).href)).setMethod(id), id);

async function confirmId(page, id) {
  const input = page.locator('.id-prompt input');
  await input.waitFor({ state: 'visible' });
  const t0 = Date.now();
  let src = 'auto';
  while (Date.now() - t0 < 20000 && (src = await page.locator('.id-prompt .src').innerText()) === 'auto') await page.waitForTimeout(150);
  const proposal = { value: await input.inputValue(), src };
  if (proposal.value !== id) await input.fill(id);
  await input.press('Enter');
  return proposal;
}

async function exportVia(page, action, button) {
  const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }).catch(async (e) => { await page.screenshot({ path: path.join(OUT, `feil-${action}.png`) }); throw e; }), (async () => {
    await page.click('.menu-btn:has-text("Eksport")');
    await page.click(`[data-action="${action}"]`);
    if (button) await page.click(`dialog button:has-text("${button}")`);
  })()]);
  const p = path.join(OUT, dl.suggestedFilename());
  await dl.saveAs(p);
  return p;
}

let georefZip = null;
const snapshot = (page) => page.evaluate(() => JSON.stringify({ epsg: bpdig.app.doc.epsg, points: bpdig.app.doc.points, images: bpdig.app.doc.images, files: bpdig.app.doc.files }));

function compareHoles(points, label) {
  let worst = 0;
  for (const h of truth.holes) {
    const p = points.find((q) => q.id === h.id);
    if (!p) { check(`${label}: ${h.id} finnes`, false); continue; }
    const d = Math.hypot(p.E - h.E, p.N - h.N);
    worst = Math.max(worst, d);
    const mOk = h.methods.every((m) => p.methods.includes(m)) && p.methods.length === h.methods.length;
    if (!mOk) check(`${label}: metoder ${h.id}`, false, `${p.methods} ≠ ${h.methods}`);
  }
  check(`${label}: alle 8 borpunkt innen 0,5 m`, worst < 0.5, `største avvik ${f3(worst)} m`);
  return worst;
}

// Raster test map: the vector PDF rendered at 150 DPI and rotated 2.5° (like a skewed scan); no text layer.
async function makePng(page) {
  const r = await page.evaluate(async () => {
    const lib = await import(new URL('lib/pdfjs/pdf.min.mjs', document.baseURI).href);
    lib.GlobalWorkerOptions.workerSrc = new URL('lib/pdfjs/pdf.worker.min.mjs', document.baseURI).href;
    const pdf = await lib.getDocument('tests/data/testkart.pdf').promise, pg = await pdf.getPage(1), vp = pg.getViewport({ scale: 150 / 72 });
    const src = document.createElement('canvas');
    src.width = Math.floor(vp.width); src.height = Math.floor(vp.height);
    const s = src.getContext('2d');
    s.fillStyle = '#fff'; s.fillRect(0, 0, src.width, src.height);
    await pg.render({ canvasContext: s, viewport: vp }).promise;
    const th = (2.5 * Math.PI) / 180, out = document.createElement('canvas');
    out.width = src.width + 200; out.height = src.height + 200;
    const c = out.getContext('2d');
    c.fillStyle = '#f3efe2'; c.fillRect(0, 0, out.width, out.height);
    c.translate(out.width / 2, out.height / 2); c.rotate(th); c.translate(-src.width / 2, -src.height / 2);
    c.drawImage(src, 0, 0);
    return { data: out.toDataURL('image/png'), W0: src.width, H0: src.height, W1: out.width, H1: out.height, th };
  });
  fs.writeFileSync(path.join(DATA, 'testkart_skannet.png'), Buffer.from(r.data.split(',')[1], 'base64'));
  const { W0, H0, W1, H1, th } = r;
  return ([x, y]) => {
    const dx = (x * 150) / 72 - W0 / 2, dy = ((PH - y) * 150) / 72 - H0 / 2;
    return [W1 / 2 + Math.cos(th) * dx - Math.sin(th) * dy, H1 / 2 + Math.sin(th) * dx + Math.cos(th) * dy];
  };
}

async function rasterWorkflow(browser) {
  console.log('\n== Raster (PNG, skannet og rotert): import → kontrollpunkt → digitalisering med OCR → eksport → lagre → gjenåpne');
  let page = await newPage(browser);
  await boot(page);
  const toPx = await makePng(page);
  await page.setInputFiles('#file-import', path.join(DATA, 'testkart_skannet.png'));
  await page.waitForFunction(() => bpdig.app.doc.images.length === 1 && bpdig.app.rasters.size === 1);
  await page.waitForTimeout(500);
  check('PNG importert', true);

  await pressMode(page, 'g');
  await page.locator('#imgview').waitFor({ state: 'visible' });
  const gcps = truth.crosses.filter((c) => [270000, 270200, 270500].includes(c.E) && [7041000, 7041300].includes(c.N));
  for (const c of gcps) {
    const [px, py] = toPx(c.pt);
    await clickImg(page, px, py);
    await clickMap(page, c.E, c.N);
  }
  const fit = await page.evaluate(async () => { const s = await import(new URL('js/state.js', document.baseURI).href); const t = s.transformOf(s.app.doc.images[0]); return { type: t.type, rms: t.rms, n: s.app.doc.images[0].georef.gcps.length }; });
  check('6 kontrollpunkt → affin transformasjon', fit.n === 6 && fit.type === 'affine', `type=${fit.type}`);
  check('RMS < 0,25 m', fit.rms < 0.25, `RMS=${f3(fit.rms)} m`);
  await page.screenshot({ path: path.join(OUT, '1-kontrollpunkt.png') });

  await pressMode(page, 'd');
  let ocrHits = 0;
  for (const [i, h] of truth.holes.entries()) {
    const [px, py] = toPx(h.pt);
    await setMethod(page, h.methods[0]);
    if (i % 2 === 0) { const [E, N] = await mapOfPixel(page, px, py); await clickMap(page, E, N); } else await clickImg(page, px, py);
    const prop = await confirmId(page, h.id);
    if (prop.value === h.id && prop.src === 'OCR') ocrHits++;
    console.log(`     ${h.id}: forslag «${prop.value}» (${prop.src})`);
    for (const m of h.methods.slice(1)) {
      await setMethod(page, m);
      const [E, N] = await mapOfPixel(page, px, py);
      await page.keyboard.down('Alt');
      await clickMap(page, E, N);
      await page.keyboard.up('Alt');
    }
  }
  check('OCR foreslo riktig ID (informativt)', true, `${ocrHits}/8 riktige OCR-forslag`);
  await page.evaluate(() => bpdig.app.map.getView().fit([269980, 7040980, 270520, 7041320]));
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, '2-digitalisert.png') });
  let pts = await page.evaluate(() => bpdig.app.doc.points);
  check('8 punkt digitalisert', pts.length === 8, `${pts.length}`);
  check('Alle punkt knyttet til bildet (pikselposisjon)', pts.every((p) => p.sourceImage && Number.isFinite(p.px)));
  compareHoles(pts, 'Raster');

  // 5.1 «Ferdig» closes the split view (kept per image); G reopens it. 5.2 opacity slider for the active image.
  const vis = () => page.evaluate(() => !document.querySelector('#imgview').hidden);
  const v0 = await vis();
  await page.click('#imgview-done');
  const v1 = await vis(), done = await page.evaluate(() => bpdig.app.doc.images[0].splitDone === true && bpdig.app.mode === 'digitize');
  await page.keyboard.press('g');
  const v2 = await vis();
  await page.keyboard.press('d');
  check('«Ferdig» lukker delt visning, G åpner den igjen', v0 && !v1 && done && v2 && (await vis()), `${v0}/${v1}/${done}/${v2}`);
  await page.evaluate(() => { const r = document.querySelector('#tab-georef .opacity-row input'); r.value = '40'; r.dispatchEvent(new Event('input')); r.dispatchEvent(new Event('change')); });
  const op = await page.evaluate(() => [bpdig.app.doc.images[0].opacity, document.querySelector('#tab-georef .opacity-row .note').textContent]);
  await page.keyboard.press('Control+z');
  const opUndo = await page.evaluate(() => [bpdig.app.doc.images[0].opacity, document.querySelector('#tab-georef .opacity-row input').value, bpdig.app.doc.points.every((p) => p.id)]);
  check('Gjennomsiktighet per bilde (slider, ett angresteg)', op[0] === 0.4 && op[1] === '40 %' && opUndo[1] === String(Math.round(opUndo[0] * 100)) && opUndo[0] !== 0.4 && opUndo[2], `${op} → ${opUndo}`);

  // Undo/redo of a deletion.
  await page.evaluate(async () => (await import(new URL('js/digitize.js', document.baseURI).href)).select([bpdig.app.doc.points[0].uid]));
  await page.keyboard.press('Delete');
  const afterDel = await page.evaluate(() => bpdig.app.doc.points.length);
  await page.keyboard.press('Control+z');
  const afterUndo = await page.evaluate(() => bpdig.app.doc.points.length);
  await page.keyboard.press('Control+y');
  const afterRedo = await page.evaluate(() => bpdig.app.doc.points.length);
  await page.keyboard.press('Control+z');
  check('Slett + angre + gjør om', afterDel === 7 && afterUndo === 8 && afterRedo === 7, `${afterDel}/${afterUndo}/${afterRedo}`);

  // Exports through the UI.
  const csv = fs.readFileSync(await exportVia(page, 'csv', 'Last ned'), 'utf8').replace(/^\ufeff/, '').trim().split(/\r\n/);
  check('CSV: CRS-linje og overskrift', csv[0].includes('EPSG:25833') && csv[1].startsWith('ID;Metoder;Ø (E);N;Z'), csv[0]);
  const csvPts = csv.slice(2).map((l) => { const c = l.split(';'); return { id: c[0], methods: c[1].split('+'), E: +c[2].replace(',', '.'), N: +c[3].replace(',', '.') }; });
  compareHoles(csvPts, 'CSV (komma-desimal)');
  const kof = fs.readFileSync(await exportVia(page, 'kof'), 'latin1').split(/\r\n/).filter((l) => l.startsWith(' 05'));
  const kofPts = kof.map((l) => ({ id: l.slice(4, 14).trim(), methods: l.slice(15, 23).trim().split('+'), N: +l.slice(24, 36), E: +l.slice(37, 48) }));
  check('KOF: 8 05-poster, faste kolonner', kof.length === 8 && kof.every((l) => l[1] === '0' && l[2] === '5' && l[14] === ' ' && l[23] === ' ' && l[36] === ' ' && l[32] === '.' && l[44] === '.'), kof[0]);
  compareHoles(kofPts, 'KOF');
  const gj = JSON.parse(fs.readFileSync(await exportVia(page, 'geojson', 'EPSG:25833'), 'utf8'));
  check('GeoJSON: 8 features + CRS', gj.features.length === 8 && gj.crs?.properties.name.endsWith('25833'));
  const dxf = fs.readFileSync(await exportVia(page, 'dxf', 'Last ned'), 'latin1');
  check('DXF R12: 8 POINT + 8 TEXT, lag per metode', (dxf.match(/\n0\nPOINT\n/g) || []).length === 8 && (dxf.match(/\n0\nTEXT\n/g) || []).length === 8 && dxf.includes('AC1009') && /\n2\nCPTU\n/.test(dxf));
  const zip = (georefZip = await exportVia(page, 'georefpng'));
  check('Georeferert PNG + world file', fs.statSync(zip).size > 10000, path.basename(zip));

  // Save (download fallback), then reload → restore session, then reopen the file.
  const [dl] = await Promise.all([page.waitForEvent('download'), page.keyboard.press('Control+s')]);
  const bpdig = path.join(OUT, dl.suggestedFilename());
  await dl.saveAs(bpdig);
  check('Prosjekt lagret som .bpdig', /\.bpdig$/.test(bpdig) && fs.statSync(bpdig).size > 1000, `${path.basename(bpdig)} ${fs.statSync(bpdig).size} B`);
  const snap = await snapshot(page);
  await page.waitForTimeout(2000); // autosave debounce
  await page.reload();
  await page.waitForFunction(() => window.bpdig);
  await page.click('dialog button:has-text("Gjenopprett")');
  await page.waitForFunction(() => bpdig.app.doc.points.length === 8 && bpdig.app.rasters.size === 1, null, { timeout: 30000 });
  check('Etter sideinnlasting: økten gjenopprettet identisk', (await snapshot(page)) === snap);
  await page.screenshot({ path: path.join(OUT, '3-gjenopprettet.png') });

  await page.click('.menu-btn:has-text("Fil")');
  await page.click('[data-action="new"]');
  if (await page.locator('dialog button:has-text("Forkast")').count()) await page.click('dialog button:has-text("Forkast")');
  await page.waitForFunction(() => bpdig.app.doc.points.length === 0);
  await page.click('.menu-btn:has-text("Fil")');
  const [fc] = await Promise.all([page.waitForEvent('filechooser'), page.click('[data-action="open"]')]);
  await fc.setFiles(bpdig);
  await page.waitForFunction(() => bpdig.app.doc.points.length === 8 && bpdig.app.rasters.size === 1, null, { timeout: 30000 });
  check('Åpnet .bpdig: identisk med lagret prosjekt', (await snapshot(page)) === snap);
  const raster = await page.evaluate(() => { const i = bpdig.app.doc.images[0], r = bpdig.app.rasters.get(i.id); return [i.width, i.height, r.canvas.width, r.canvas.height]; });
  check('Originalbildet gjenoppbygd i samme størrelse', raster[0] === raster[2] && raster[1] === raster[3], raster.join('×'));

  // Zone switch round trip (all stored coordinates convert; pixel positions stay).
  await page.selectOption('#zone', '25832');
  const p32 = await page.evaluate(() => bpdig.app.doc.points.map((p) => [p.E, p.N]));
  await page.selectOption('#zone', '25833');
  const back = await page.evaluate(() => bpdig.app.doc.points);
  const p33 = JSON.parse(snap).points;
  const rt = Math.max(...back.map((p, i) => Math.hypot(p.E - p33[i].E, p.N - p33[i].N)));
  check('Sonebytte UTM33 → UTM32 → UTM33', Math.abs(p32[0][0] - p33[0].E) > 1000 && rt < 0.01, `tur/retur-avvik ${f3(rt)} m`);
  await page.context().close();
}

async function pdfWorkflow(browser) {
  console.log('\n== Vektor-PDF: sidevalg/DPI → skrevne koordinater (UTM + NGO) → ID fra PDF-tekst');
  const page = await newPage(browser);
  await boot(page);
  await page.setInputFiles('#file-import', path.join(DATA, 'testkart.pdf'));
  await page.click('dialog button:has-text("Importer")');
  await page.waitForFunction(() => bpdig.app.rasters.size === 1);
  const info = await page.evaluate(() => { const i = bpdig.app.doc.images[0]; return { dpi: i.dpi, w: i.width, text: bpdig.app.rasters.get(i.id).text.length }; });
  check('PDF rendret med 200 DPI og tekstlag', info.dpi === 200 && info.text > 20, `${info.w} px bred, ${info.text} tekstbiter`);
  const toPx = ([x, y]) => [(x * 200) / 72, ((PH - y) * 200) / 72];

  // Rough placement: scale from 1:2000 + 200 DPI, then drag (move), rotate handle and Shift+corner (uniform scale).
  await pressMode(page, 'm');
  await page.fill('#tab-georef .field:has-text("Fra målestokk") input >> nth=0', '2000');
  await page.fill('#tab-georef .field:has-text("Fra målestokk") input >> nth=1', '200');
  await page.click('button:has-text("Sett skala")');
  const rough = () => page.evaluate(() => ({ ...bpdig.app.doc.images[0].georef.rough }));
  const r0 = await rough();
  check('Skala fra målestokk 1:2000 og 200 DPI', Math.abs(r0.sx - 0.254) < 1e-9 && Math.abs(r0.sy - 0.254) < 1e-9, `${r0.sx} m/px`);
  const screenOf = (E, N) => page.evaluate(([E, N]) => { const m = bpdig.app.map; m.getView().cancelAnimations(); m.renderSync(); return m.getPixelFromCoordinate([E, N]); }, [E, N]);
  await page.evaluate(([E, N]) => { const v = bpdig.app.map.getView(); v.setCenter([E, N]); v.setResolution(1.2); }, [r0.cx, r0.cy]);
  await page.waitForTimeout(300);
  const box = await page.locator('#map').boundingBox();
  let c = await screenOf(r0.cx, r0.cy);
  await page.mouse.move(box.x + c[0], box.y + c[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + c[0] + 60, box.y + c[1] - 40, { steps: 5 });
  await page.mouse.up();
  const r1 = await rough();
  check('Grovplassering: dra flytter kartet', Math.abs(r1.cx - r0.cx - 72) < 1.3 && Math.abs(r1.cy - r0.cy - 48) < 1.3, `ΔØ ${f3(r1.cx - r0.cx)} ΔN ${f3(r1.cy - r0.cy)} (forventet 72 / 48)`);
  const handles = await page.evaluate(async () => { const s = await import(new URL('js/state.js', document.baseURI).href); const img = s.app.doc.images[0], M = s.transformOf(img).M, m = s.app.map;
    const ap = (x, y) => m.getPixelFromCoordinate([M[0] * x + M[1] * y + M[2], M[3] * x + M[4] * y + M[5]]);
    const tl = ap(0, 0), tr = ap(img.width, 0), br = ap(img.width, img.height), bl = ap(0, img.height);
    const top = [(tl[0] + tr[0]) / 2, (tl[1] + tr[1]) / 2], bot = [(bl[0] + br[0]) / 2, (bl[1] + br[1]) / 2], l = Math.hypot(top[0] - bot[0], top[1] - bot[1]);
    return { br, rot: [top[0] + (top[0] - bot[0]) / l * 32, top[1] + (top[1] - bot[1]) / l * 32], centre: m.getPixelFromCoordinate([s.app.doc.images[0].georef.rough.cx, s.app.doc.images[0].georef.rough.cy]) }; });
  await page.mouse.move(box.x + handles.rot[0], box.y + handles.rot[1]);
  await page.mouse.down();
  const ang = (10 * Math.PI) / 180, dx = handles.rot[0] - handles.centre[0], dy = handles.rot[1] - handles.centre[1];
  await page.mouse.move(box.x + handles.centre[0] + dx * Math.cos(ang) - dy * Math.sin(ang), box.y + handles.centre[1] + dx * Math.sin(ang) + dy * Math.cos(ang), { steps: 5 });
  await page.mouse.up();
  const r2 = await rough();
  check('Grovplassering: rund hank roterer', Math.abs(r2.rot - (r1.rot - 10)) < 0.5, `rot ${f3(r2.rot)}° (forventet ${f3(r1.rot - 10)}°)`);
  const h2 = await page.evaluate(async () => { const s = await import(new URL('js/state.js', document.baseURI).href); const img = s.app.doc.images[0], M = s.transformOf(img).M; return s.app.map.getPixelFromCoordinate([M[0] * img.width + M[1] * img.height + M[2], M[3] * img.width + M[4] * img.height + M[5]]); });
  await page.keyboard.down('Shift');
  await page.mouse.move(box.x + h2[0], box.y + h2[1]);
  await page.mouse.down();
  await page.mouse.move(box.x + h2[0] + 80, box.y + h2[1] + 60, { steps: 5 });
  await page.mouse.up();
  await page.keyboard.up('Shift');
  const r3 = await rough();
  check('Grovplassering: Shift+hjørne skalerer med samme forhold', r3.sx > r2.sx * 1.05 && Math.abs(r3.sx / r3.sy - r2.sx / r2.sy) < 1e-9, `sx ${f3(r3.sx)} sy ${f3(r3.sy)}`);
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  await page.keyboard.press('Control+z');
  const r4 = await rough();
  check('Angre tre grovplasseringer', Math.abs(r4.cx - r0.cx) < 1e-9 && Math.abs(r4.rot - r0.rot) < 1e-9 && r4.sx === r0.sx);

  await pressMode(page, 'g');
  const typed =truth.crosses.filter((c) => (c.E === 270000 && c.N === 7041000) || (c.E === 270500 && c.N === 7041000) || (c.E === 270500 && c.N === 7041300));
  for (const c of typed) {
    await clickImg(page, ...toPx(c.pt));
    await page.fill('#tab-georef input[placeholder="Ø"]', String(c.E));
    await page.fill('#tab-georef input[placeholder="N"]', String(c.N));
    await page.press('#tab-georef input[placeholder="N"]', 'Enter');
  }
  const ngoCross = truth.crosses.find((c) => c.E === 270000 && c.N === 7041300);
  const [y, x] = await page.evaluate(([E, N]) => proj4('EPSG:25833', 'EPSG:27393', [E, N]), [ngoCross.E, ngoCross.N]);
  await page.evaluate(() => { const s = [...document.querySelectorAll('#tab-georef select')].find((x) => [...x.options].some((o) => o.value === '27393')); s.value = '27393'; s.dispatchEvent(new Event('change')); });
  await clickImg(page, ...toPx(ngoCross.pt));
  await page.fill('#tab-georef input[placeholder="Y (øst)"]', String(y.toFixed(3)).replace('.', ','));
  await page.fill('#tab-georef input[placeholder="X (nord)"]', String(x.toFixed(3)).replace('.', ','));
  await page.press('#tab-georef input[placeholder="X (nord)"]', 'Enter');
  const fit = await page.evaluate(async () => { const s = await import(new URL('js/state.js', document.baseURI).href); const img = s.app.doc.images[0], t = s.transformOf(img); return { type: t.type, rms: t.rms, ngo: img.georef.gcps[3]?.input, gcps: img.georef.gcps.map((g, i) => [g.px, g.py, g.E, g.N, t.residuals[i]?.r]) }; });
  if (process.env.DEBUG) console.log(JSON.stringify(fit.gcps));
  check('3 UTM + 1 NGO-punkt skrevet inn → affin', fit.type === 'affine' && fit.ngo?.epsg === 27393, `RMS=${f3(fit.rms)} m, NGO ${fit.ngo ? `X ${f3(fit.ngo.x)} Y ${f3(fit.ngo.y)}` : '-'}`);

  await pressMode(page, 'd');
  let pdfHits = 0;
  for (const h of truth.holes) {
    await setMethod(page, h.methods[0]);
    await clickImg(page, ...toPx(h.pt));
    const prop = await confirmId(page, h.id);
    if (prop.value === h.id && prop.src === 'PDF-tekst') pdfHits++;
    for (const m of h.methods.slice(1)) {
      await setMethod(page, m);
      const [E, N] = await mapOfPixel(page, ...toPx(h.pt));
      await page.keyboard.down('Alt');
      await clickMap(page, E, N);
      await page.keyboard.up('Alt');
    }
  }
  check('ID fra PDF-tekst foreslått riktig for alle 8', pdfHits === 8, `${pdfHits}/8`);
  compareHoles(await page.evaluate(() => bpdig.app.doc.points), 'PDF');
  await page.evaluate(() => bpdig.app.map.getView().fit([269980, 7040980, 270520, 7041320]));
  await page.waitForTimeout(800);
  await page.screenshot({ path: path.join(OUT, '4-pdf.png') });

  // Batch proposals: clear IDs, ask for proposals for all, accept.
  await page.evaluate(async () => { const s = await import(new URL('js/state.js', document.baseURI).href); s.edit(() => s.app.doc.points.forEach((p) => (p.id = ''))); });
  await page.click('.tabs [data-tab="points"]');
  await page.click('button:has-text("Foreslå ID for alle punkter uten ID")');
  await page.click('dialog button:has-text("Bruk valgte")');
  const ids = await page.evaluate(() => bpdig.app.doc.points.map((p) => p.id).sort().join(','));
  check('Batch «Foreslå ID» med gjennomgang', ids === 'B1,B2,B3,B4,B5,B6,B7,B8', ids);
  const scale = await page.evaluate(async () => { const s = await import(new URL('js/state.js', document.baseURI).href); const M = s.transformOf(s.app.doc.images[0]).M; return Math.hypot(M[0], M[3]); });
  check('Tilpasset skala stemmer med 1:2000 / 200 DPI', Math.abs(scale - 0.254) < 0.001, `${scale.toFixed(5)} m/px`);
  await page.context().close();
}

// Minimal uncompressed RGB GeoTIFF with tiepoint + pixel scale in the given EPSG.
function geoTiff(w, h, epsg, [E0, N0], res) {
  const px = Buffer.alloc(w * h * 3, 255);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x % 50 === 0 || y % 50 === 0) px.fill(0, (y * w + x) * 3, (y * w + x) * 3 + 3);
  const tags = [[256, 3, [w]], [257, 3, [h]], [258, 3, [8, 8, 8]], [259, 3, [1]], [262, 3, [2]], [273, 4, [0]], [277, 3, [3]], [278, 4, [h]], [279, 4, [px.length]], [284, 3, [1]],
    [33550, 12, [res, res, 0]], [33922, 12, [0, 0, 0, E0, N0, 0]], [34735, 3, [1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg]]];
  const size = { 3: 2, 4: 4, 12: 8 }, ifdLen = 2 + tags.length * 12 + 4;
  let extra = 8 + ifdLen;
  const ext = [];
  const entries = tags.map(([tag, type, vals]) => { const bytes = size[type] * vals.length; const e = { tag, type, vals, off: bytes > 4 ? extra : null }; if (bytes > 4) { extra += bytes; ext.push(e); } return e; });
  const dataOff = extra;
  entries.find((e) => e.tag === 273).vals = [dataOff];
  const buf = Buffer.alloc(dataOff + px.length);
  buf.write('II', 0); buf.writeUInt16LE(42, 2); buf.writeUInt32LE(8, 4); buf.writeUInt16LE(tags.length, 8);
  const put = (type, vals, at) => vals.forEach((v, i) => (type === 3 ? buf.writeUInt16LE(v, at + i * 2) : type === 4 ? buf.writeUInt32LE(v, at + i * 4) : buf.writeDoubleLE(v, at + i * 8)));
  entries.forEach((e, i) => { const at = 10 + i * 12; buf.writeUInt16LE(e.tag, at); buf.writeUInt16LE(e.type, at + 2); buf.writeUInt32LE(e.vals.length, at + 4); if (e.off == null) put(e.type, e.vals, at + 8); else { buf.writeUInt32LE(e.off, at + 8); put(e.type, e.vals, e.off); } });
  px.copy(buf, dataOff);
  return buf;
}

async function extrasWorkflow(browser, georefZip) {
  console.log('\n== Ekstra: GeoTIFF (annen sone), world file, grensepunkt-snapping, DTM, søk');
  const page = await newPage(browser);
  await boot(page);
  // GeoTIFF in UTM32 while working in UTM33.
  const E0 = 569500, N0 = 7043500, res = 0.5;
  fs.writeFileSync(path.join(OUT, 'test_utm32.tif'), geoTiff(400, 300, 25832, [E0, N0], res));
  await page.setInputFiles('#file-import', path.join(OUT, 'test_utm32.tif'));
  await page.waitForFunction(() => bpdig.app.rasters.size === 1);
  const g = await page.evaluate(async ([E0, N0, res]) => {
    const s = await import(new URL('js/state.js', document.baseURI).href), img = s.app.doc.images[0];
    return [[0, 0], [200, 150], [400, 300]].map(([x, y]) => { const m = s.pixelToMap(img, x, y), t = s.convert([E0 + x * res, N0 - y * res], 25832, 25833); return Math.hypot(m[0] - t[0], m[1] - t[1]); }).concat(img.georef.source);
  }, [E0, N0, res]);
  check('GeoTIFF (EPSG:25832) georeferert automatisk i UTM33', g[3].includes('25832') && Math.max(...g.slice(0, 3)) < 0.5, `avvik ${g.slice(0, 3).map(f3).join(' / ')} m, ${g[3]}`);

  // World file: the exported PNG + .pgw from the raster workflow, re-imported.
  if (georefZip) {
    const r = await page.evaluate(async (zipB64) => {
      const zip = await JSZip.loadAsync(zipB64, { base64: true });
      const png = Object.keys(zip.files).find((n) => n.endsWith('.png')), pgw = png.replace(/\.png$/, '.pgw');
      const files = [new File([await zip.file(png).async('blob')], png, { type: 'image/png' }), new File([await zip.file(pgw).async('string')], pgw)];
      const w = (await zip.file(pgw).async('string')).trim().split(/\s+/).map(Number);
      await (await import(new URL('js/importer.js', document.baseURI).href)).importFiles(files);
      const s = await import(new URL('js/state.js', document.baseURI).href), img = s.app.doc.images.at(-1);
      const c = s.pixelToMap(img, 0.5, 0.5); // centre of the upper-left pixel = C, F in the world file
      return { d: Math.hypot(c[0] - w[4], c[1] - w[5]), src: img.georef.source };
    }, fs.readFileSync(georefZip).toString('base64'));
    check('World file (.pgw) brukt ved import', r.src === 'world file' && r.d < 1e-6, `avvik ${r.d.toExponential(1)} m`);
  }

  // Boundary-point snapping (network): click 3 px from a known Matrikkel point.
  const P = [269965.46, 7041100.413];
  await page.evaluate(() => { const cb = [...document.querySelectorAll('#tab-georef label')].find((l) => l.textContent.includes('grensepunkt')).querySelector('input'); cb.checked = true; cb.dispatchEvent(new Event('change')); });
  await pressMode(page, 'g');
  await page.evaluate(() => { bpdig.app.activeImage = bpdig.app.doc.images[0].id; });
  await clickImg(page, 100, 100);
  await clickAt(page, 'map', P, 0.1).catch(() => {});
  const box = await page.locator('#map').boundingBox();
  const pix = await page.evaluate((P) => bpdig.app.map.getPixelFromCoordinate(P), P);
  await page.mouse.click(box.x + pix[0] + 3, box.y + pix[1] - 2);
  await page.waitForTimeout(2500);
  const snapped = await page.evaluate(() => bpdig.app.doc.images[0].georef.gcps.map((c) => [c.E, c.N]));
  const last = snapped.at(-1);
  check('Klikk festes til Matrikkel-grensepunkt (WFS)', last && Math.hypot(last[0] - P[0], last[1] - P[1]) < 0.01, last ? `Ø ${f3(last[0])} N ${f3(last[1])}` : 'ingen punkt');

  // Terrain height and search (network).
  await pressMode(page, 'd');
  const dtm = await page.evaluate(async () => {
    const d = await import(new URL('js/digitize.js', document.baseURI).href);
    d.placePoint([270000, 7034500]);
    d.commitIdPrompt(true);
    document.querySelector('.tabs [data-tab="points"]').click();
    [...document.querySelectorAll('button')].find((b) => b.textContent === 'Z fra DTM (alle)').click();
    await new Promise((r) => setTimeout(r, 3000));
    const p = bpdig.app.doc.points.at(-1);
    return [p.Z, p.zSource];
  });
  check('Z fra Kartverkets høyde-API, merket som DTM', Math.abs(dtm[0] - 117.67) < 0.05 && dtm[1] === 'terreng (DTM)', `Z=${dtm[0]} «${dtm[1]}»`);
  await page.fill('#search', 'Munkegata 1 Trondheim');
  await page.waitForSelector('#search-results.open button', { timeout: 10000 }).catch(() => {});
  const hits = await page.$$eval('#search-results button', (b) => b.map((x) => x.innerText.split('\n')[0]));
  check('Adressesøk (Geonorge)', hits.some((h) => /Munkegata 1/.test(h)), hits.slice(0, 3).join(' | '));
  await page.fill('#search', 'Nidarosdomen');
  await page.waitForTimeout(1500);
  const hits2 = await page.$$eval('#search-results button', (b) => b.map((x) => x.innerText.split('\n')[0]));
  check('Stedsnavnsøk (Geonorge)', hits2.includes('Nidarosdomen'), hits2.slice(0, 3).join(' | '));
  await page.keyboard.press('Escape');

  // Direct map point (outside every image) and arrow-key nudge (1 screen px = view resolution).
  const nud = await page.evaluate(async () => {
    const d = await import(new URL('js/digitize.js', document.baseURI).href), v = bpdig.app.map.getView();
    v.setCenter([100000, 6600000]); v.setResolution(0.5); bpdig.app.map.renderSync();
    const p = d.placePoint([100000, 6600000]);
    d.commitIdPrompt(true);
    d.select([p.uid]);
    return { src: p.sourceImage, E: p.E };
  });
  await page.locator('#map').click({ position: { x: 5, y: 5 }, modifiers: ['Alt'] }).catch(() => {});
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Shift+ArrowRight');
  const nE = await page.evaluate(() => bpdig.app.doc.points.at(-1).E);
  check('Punkt direkte i kartet (uten kildebilde) + piltast-nudge', nud.src === null && Math.abs(nE - nud.E - 5.5) < 1e-6, `ΔØ ${f3(nE - nud.E)} m (forventet 5,5)`);

  // Crop + rotate the GeoTIFF: placement, control points and points stay put, also after a reload.
  const before = await page.evaluate(async () => {
    const s = await import(new URL('js/state.js', document.baseURI).href), d = await import(new URL('js/digitize.js', document.baseURI).href), img = s.app.doc.images[0];
    s.app.activeImage = img.id;
    const [E, N] = s.pixelToMap(img, 120, 80);
    d.placePoint([E, N]); d.commitIdPrompt(true);
    const p = s.app.doc.points.at(-1);
    return { uid: p.uid, E: p.E, N: p.N, gcp: img.georef.gcps.map((g) => s.pixelToMap(img, g.px, g.py)) };
  });
  await page.click('.tabs [data-tab="layers"]');
  await page.click('.img-item:last-child button[title="Beskjær / roter"]');
  await page.click('dialog button:has-text("⟳ 90°")');
  const cv = await page.locator('dialog canvas').boundingBox();
  await page.mouse.move(cv.x + 10, cv.y + 10); await page.mouse.down(); await page.mouse.move(cv.x + cv.width * 0.8, cv.y + cv.height * 0.9, { steps: 4 }); await page.mouse.up();
  await page.click('dialog button:has-text("Bruk")');
  const after = await page.evaluate(async (uid) => {
    const s = await import(new URL('js/state.js', document.baseURI).href), img = s.app.doc.images[0], p = s.app.doc.points.find((q) => q.uid === uid);
    return { E: p.E, N: p.N, w: img.width, h: img.height, ops: img.ops.length, gcp: img.georef.gcps.map((g) => s.pixelToMap(img, g.px, g.py)) };
  }, before.uid);
  const moved = Math.max(Math.hypot(after.E - before.E, after.N - before.N), ...after.gcp.map((g, i) => Math.hypot(g[0] - before.gcp[i][0], g[1] - before.gcp[i][1])));
  check('Beskjær/roter: kart, punkt og kontrollpunkt blir liggende', after.ops === 2 && after.w !== 400 && moved < 1e-6, `${after.w}×${after.h} px, avvik ${moved.toExponential(1)} m`);
  const snapX = await snapshot(page);
  await page.waitForTimeout(2200);
  await page.reload();
  await page.waitForFunction(() => window.bpdig);
  await page.click('dialog button:has-text("Gjenopprett")');
  await page.waitForFunction(() => bpdig.app.rasters.size === 2, null, { timeout: 30000 });
  const rs = await page.evaluate(() => { const i = bpdig.app.doc.images[0]; return [i.width, i.height, bpdig.app.rasters.get(i.id).canvas.width, bpdig.app.rasters.get(i.id).canvas.height]; });
  check('Beskjært kart gjenoppbygges likt etter sideinnlasting', (await snapshot(page)) === snapX && rs[0] === rs[2] && rs[1] === rs[3], rs.join('×'));
  await page.click('.tabs [data-tab="points"]');
  await page.screenshot({ path: path.join(OUT, '5-punkter.png') });
  await page.context().close();
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    await rasterWorkflow(browser);
    await pdfWorkflow(browser);
    await extrasWorkflow(browser, georefZip);
  } catch (e) {
    console.error(e);
    check('Uventet feil', false, e.message);
  } finally {
    await browser.close();
  }
  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} bestått`);
  process.exit(failed ? 1 : 0);
})();
