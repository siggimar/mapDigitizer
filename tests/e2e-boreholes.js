// Borehole data in headless Chrome: migration of an old project, notes → fields, quick entry, DTM.
// Usage: node tests/e2e-boreholes.js [baseUrl]  (default: the repo served through Playwright routing, no server)
const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const { ORIGIN, CHROME, serveRepo } = require('./harness');

const BASE = process.argv[2] || ORIGIN;
const OUT = path.join(__dirname, 'data', 'out');
fs.mkdirSync(OUT, { recursive: true });
const results = [];
const check = (name, ok, info = '') => { results.push({ name, ok: !!ok }); console.log(`${ok ? 'OK  ' : 'FAIL'} ${name} ${info}`); };

// A schema-1 project (as saved by version 1.0.0): 12 boreholes in Trondheim, depths written in the notes.
const E0 = 270800, N0 = 7038600;
const NOTES = { B1: '12,3 m', B2: 'bunn myr 1,8', B3: 'kote 34,2', B4: 'TOT 8.5 m stopp', B5: 'befart 1978', B7: 'myr 0,6 m, stopp 4,2 m', B10: 'Z=12.75' };
const legacy = () => ({
  format: 'bpdig', schemaVersion: 1, appVersion: '1.0.0', savedAt: '2026-12-01T10:00:00.000Z', name: 'gammelt',
  doc: {
    epsg: 25833, files: [], images: [],
    points: ['B1', 'B2', 'B3', 'B4', 'B5', 'B6', 'B7', 'B8', 'B9', 'B10', 'B11', 'B12'].map((id, i) => ({
      uid: `u${i}`, id, methods: i % 3 === 0 ? ['TOT', 'PRV'] : ['DRT'], px: null, py: null, sourceImage: null,
      E: E0 + (i % 4) * 40, N: N0 + Math.floor(i / 4) * 40, Z: id === 'B11' ? 20.5 : null, zSource: id === 'B11' ? 'manuell' : '', verified: i < 6, note: NOTES[id] ?? '', idSuggestion: null })),
    settings: { idPrefix: 'B', idStart: 1 }, layers: { base: null, overlays: {} }, view: { center: [E0 + 60, N0 + 40], resolution: 0.4, rotation: 0 },
  },
});

async function newPage(browser) {
  const ctx = await browser.newContext({ viewport: { width: 1500, height: 900 }, acceptDownloads: true });
  if (BASE === ORIGIN) await serveRepo(ctx);
  await ctx.addInitScript(() => { for (const k of ['showSaveFilePicker', 'showOpenFilePicker']) Object.defineProperty(window, k, { value: undefined, configurable: true }); });
  const page = await ctx.newPage();
  page.on('pageerror', (e) => console.log('pageerror:', e.message));
  page.on('console', (m) => m.type() === 'error' && !/favicon|tile|cache\.kartverket|Failed to load resource/.test(m.text()) && console.log('console.error:', m.text()));
  await page.goto(BASE + 'index.html');
  await page.waitForFunction(() => window.bpdig, null, { timeout: 30000 });
  return page;
}
const pts = (page) => page.evaluate(() => bpdig.app.doc.points.map((p) => ({ ...p })));
const byId = (list, id) => list.find((p) => p.id === id);

async function makeLegacyFile(page) {
  const b64 = await page.evaluate(async (json) => { const z = new JSZip(); z.file('project.json', JSON.stringify(json)); return z.generateAsync({ type: 'base64' }); }, legacy());
  const file = path.join(OUT, 'gammelt_v1.bpdig');
  fs.writeFileSync(file, Buffer.from(b64, 'base64'));
  return file;
}
async function openProject(page, file) {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), (async () => { await page.click('.menu-btn:has-text("Fil")'); await page.click('[data-action="open"]'); })()]);
  await chooser.setFiles(file);
}

// 6.1: an old project is migrated, proposals from the notes are shown, nothing is lost.
async function migration(page) {
  console.log('\n== 6.1 Gammelt prosjekt (schema 1) → migrering → «Flytt fra merknad?»');
  await openProject(page, await makeLegacyFile(page));
  const dlg = page.locator('dialog:has(h2:has-text("Flytt fra merknad?"))');
  await dlg.waitFor({ timeout: 10000 });
  const after = await pts(page), before = legacy().doc.points;
  const same = before.every((b) => { const a = after.find((p) => p.uid === b.uid); return a && ['id', 'E', 'N', 'Z', 'zSource', 'verified', 'note'].every((k) => a[k] === b[k]) && a.methods.join() === b.methods.join(); });
  check('Alle punkt, metoder, koordinater og merknader beholdt', after.length === 12 && same);
  check('Undersøkelse per metode opprettet', after.every((p) => p.surveys.length === p.methods.length && p.surveys.every((s) => s.depth == null)) && after.every((p) => Array.isArray(p.strata)));
  const rows = await dlg.locator('tbody tr').evaluateAll((trs) => trs.map((tr) => ({ id: tr.cells[1].textContent, num: tr.cells[3].textContent, target: tr.querySelector('select').value, checked: tr.querySelector('input').checked })));
  const guess = Object.fromEntries(rows.map((r) => [`${r.id} ${r.num}`, r.target]));
  console.log('     forslag:', rows.map((r) => `${r.id} ${r.num}→${r.target || '?'}`).join(', '));
  check('Forslag vist, ingen avkrysset på forhånd', rows.length >= 7 && rows.every((r) => !r.checked), `${rows.length} forslag`);
  check('Årstall (1978) foreslås ikke', !rows.some((r) => r.num.includes('1978')));
  check('Målfelt gjettet der teksten er tydelig', guess['B1 12,30'] === 'depth:TOT' && guess['B2 1,80'] === 'peat' && guess['B3 34,20'] === 'Z' && guess['B4 8,50'] === 'depth:TOT' && guess['B7 0,60'] === 'peat' && guess['B7 4,20'] === 'depth:TOT' && guess['B10 12,75'] === 'Z', JSON.stringify(guess));
  // Tick all with a target except B3; change B1's target to bunn myr to check that the choice is respected.
  await dlg.locator('button:has-text("Kryss av alle med målfelt")').click();
  const row = (id) => dlg.locator('tbody tr').filter({ has: page.locator('td:nth-child(2)', { hasText: new RegExp(`^${id}$`) }) });
  await row('B3').locator('input[type=checkbox]').uncheck();
  await row('B1').locator('select').selectOption('peat');
  const unchanged = await pts(page);
  check('Ingenting flyttet før «Flytt valgte»', unchanged.every((p) => p.surveys.every((s) => s.depth == null) && !p.strata.length && (p.id === 'B11' || p.Z == null)));
  await dlg.locator('button:has-text("Flytt valgte")').click();
  const moved = await page.evaluate(async () => {
    const b = await import(new URL('js/borehole.js', document.baseURI).href);
    return Object.fromEntries(bpdig.app.doc.points.map((p) => [p.id, { peat: b.peatBottom(p), Z: p.Z, tot: b.surveyOf(p, 'TOT')?.depth ?? null, drt: b.surveyOf(p, 'DRT')?.depth ?? null, note: p.note }]));
  });
  check('Valgte verdier flyttet til valgt felt', moved.B1.peat === 12.3 && moved.B2.peat === 1.8 && moved.B4.tot === 8.5 && moved.B7.peat === 0.6 && moved.B7.tot === 4.2 && moved.B10.Z === 12.75, JSON.stringify({ B1: moved.B1, B7: moved.B7 }));
  check('Ikke avkrysset (B3) står urørt', moved.B3.Z == null);
  check('Merknadene er uendret', Object.entries(NOTES).every(([id, n]) => moved[id].note === n));
  await page.keyboard.press('Control+z');
  const undone = await pts(page);
  check('Flyttingen kan angres', undone.every((p) => !p.strata.length));
  await page.keyboard.press('Control+y');
  // Peat from 12,3 on B1 was a deliberate wrong choice; fix via undo-free edit to keep the rest of the test simple.
  await page.evaluate(async () => { const b = await import(new URL('js/borehole.js', document.baseURI).href), s = await import(new URL('js/state.js', document.baseURI).href); s.edit(() => b.setBottom(bpdig.app.doc.points[0], 'MYR', null)); });
}

// 6.2: 10 peat depths from the keyboard only; natural ID order (B2 before B10); labels follow at once.
async function quickEntry(page) {
  console.log('\n== 6.2 Hurtigmodus: 10 myrdybder bare med tastaturet');
  await page.locator('#map').click({ position: { x: 5, y: 5 } }).catch(() => {});
  await page.keyboard.press('Escape');
  await page.keyboard.press('b');
  const prompt = page.locator('.quick-prompt input');
  const seen = [], values = [];
  for (let i = 0; i < 10; i++) {
    await prompt.waitFor({ state: 'visible' });
    seen.push(await page.locator('.quick-prompt strong').innerText());
    const v = (1 + i / 10).toFixed(1);
    values.push(v);
    await page.keyboard.type(i % 2 ? v : v.replace('.', ',')); // both decimal marks
    await page.keyboard.press('Enter');
  }
  console.log('     rekkefølge:', seen.join(' → '));
  const expected = ['B1', 'B3', 'B4', 'B5', 'B6', 'B8', 'B9', 'B10', 'B11', 'B12']; // B2 and B7 already have peat
  check('Hopper i naturlig ID-rekkefølge til neste som mangler (B9 før B10)', seen.join() === expected.join(), seen.join());
  const got = await page.evaluate(async () => {
    const b = await import(new URL('js/borehole.js', document.baseURI).href);
    return Object.fromEntries(bpdig.app.doc.points.map((p) => [p.id, { v: b.peatBottom(p), l: p.strata.find((l) => l.material === 'MYR') }]));
  });
  check('Verdier lagret som lag Myr/torv fra 0, sikkerhet Antatt (komma og punktum)', expected.every((id, i) => got[id].v === +values[i] && got[id].l.from === 0 && got[id].l.certainty === 'Antatt'), JSON.stringify(got.B10));
  check('Ferdig: feltet lukkes når alle har verdi', !(await prompt.isVisible()));
  await page.keyboard.press('Escape');
  await page.keyboard.press('h');
}

// 6.5: DTM heights from Kartverket (dtm1) for some points; existing Z is not overwritten without confirmation.
async function dtm(page) {
  console.log('\n== 6.5 DTM-høyde fra Kartverket (dtm1)');
  await page.evaluate(() => bpdig.app.doc.points.slice(8, 12).map((p) => p.uid)).then((uids) => page.evaluate(async (uids) => (await import(new URL('js/digitize.js', document.baseURI).href)).select(uids), uids));
  await page.click('.tabs [data-tab="points"]');
  await page.click('button:has-text("Z fra DTM (valgte)")');
  const conflict = page.locator('dialog:has(h2:has-text("Overskrive eksisterende Z?"))');
  const error = page.locator('dialog:has(h2:has-text("DTM-høyder kunne ikke hentes"))');
  const which = await Promise.race([conflict.waitFor({ timeout: 30000 }).then(() => 'conflict'), error.waitFor({ timeout: 30000 }).then(() => 'error')]).catch(() => 'none');
  if (which === 'error') return check('DTM: nettverket er blokkert – ingen verdier brukt', false, await error.innerText());
  check('Spør før eksisterende Z overskrives (B10 og B11 har Z)', which === 'conflict', await conflict.locator('tbody, table').first().innerText().catch(() => ''));
  if (which === 'conflict') await conflict.locator('button:has-text("Behold eksisterende Z")').click();
  await page.waitForTimeout(500);
  const r = (await pts(page)).filter((p) => ['B9', 'B10', 'B11', 'B12'].includes(p.id));
  console.log('     ', r.map((p) => `${p.id}: Z=${p.Z} (${p.zSource}) DTM=${p.zDtm}`).join(' · '));
  check('DTM-verdier rimelige for Trondheim (0–250 m)', r.every((p) => p.zDtm > 0 && p.zDtm < 250));
  check('Z satt fra DTM der den manglet, merket «terreng (DTM)»', ['B9', 'B12'].every((id) => byId(r, id).Z === byId(r, id).zDtm && byId(r, id).zSource === 'terreng (DTM)' && byId(r, id).zDataset === 'dtm1'));
  check('Eksisterende Z beholdt', byId(r, 'B10').Z === 12.75 && byId(r, 'B11').Z === 20.5 && byId(r, 'B11').zSource === 'manuell');
}

// 2.3–2.4, 2.6: detail panel and table, keyboard only; warnings appear without blocking.
async function details(page) {
  console.log('\n== 2.3 Detaljpanel og 2.4 tabell (tastatur), 2.6 advarsler');
  await page.click('.tabs [data-tab="points"]');
  await page.locator('#pts-table tr[data-uid="u3"] td.src').click(); // B4: TOT + PRV
  const det = page.locator('#details');
  await det.waitFor();
  check('Detaljpanel vises for ett valgt punkt', (await det.locator('.det-head strong').innerText()) === 'B4');
  // Stop depth TOT: type, Tab to the stop code, pick with the keyboard.
  const depth = det.locator('[data-dkey="u3:s:0:depth"]');
  await depth.click();
  await page.keyboard.press('Control+a');
  await page.keyboard.type('9.75');
  await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => document.activeElement.dataset.dkey);
  check('Tab går til neste celle etter endring', focused === 'u3:s:0:stop', focused);
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); await page.keyboard.press('ArrowDown'); // AUS → AB → PB
  await page.waitForTimeout(100);
  // Enter on the last investigation row adds a new one (next unused method).
  await det.locator('[data-dkey="u3:s:1:depth"]').click();
  await page.keyboard.type('3,2');
  await page.keyboard.press('Enter');
  const after = await page.evaluate(() => { const p = bpdig.app.doc.points.find((q) => q.uid === 'u3'); return { s: p.surveys, focus: document.activeElement.dataset.dkey }; });
  check('Stoppdybde og stoppkode lagret per metode', after.s.find((x) => x.method === 'TOT').depth === 9.75 && after.s.find((x) => x.method === 'TOT').stop === 'PB' && after.s.find((x) => x.method === 'PRV').depth === 3.2, JSON.stringify(after.s.slice(0, 2)));
  check('Enter på siste rad lager ny undersøkelse og fokuserer den', after.s.length === 3 && /^u3:s:\d:method$/.test(after.focus), `${after.s.map((x) => x.method)} fokus ${after.focus}`);
  // Layers: Myr/torv exists from quick mode (0–1,3); Enter on its last cell adds a row starting at its bottom.
  await det.locator('[data-dkey="u3:l:0:certainty"]').focus();
  await page.keyboard.press('Enter');
  await page.keyboard.press('Tab'); // from → to
  await page.keyboard.type('0,9'); // shallower than from: should warn, not block
  await page.keyboard.press('Tab');
  await page.keyboard.press('l'); // material select: type-ahead "Leire"
  await page.waitForTimeout(150);
  const lay = await page.evaluate(() => bpdig.app.doc.points.find((q) => q.uid === 'u3').strata);
  check('Nytt lag med Enter, fra = forrige til, materiale via tastatur', lay.length === 2 && lay[1].from === lay[0].to && lay[1].to === 0.9 && lay[1].material === 'LEI', JSON.stringify(lay[1]));
  await page.waitForTimeout(100);
  const warnTxt = await det.innerText();
  check('Advarsel: til-dybde mindre enn fra-dybde (ikke blokkerende)', /til-dybde 0,90 er mindre enn fra-dybde/.test(warnTxt));
  check('Advarsel: Z mangler, men dybder finnes', /Z mangler/.test(warnTxt));
  await page.locator('#tab-points .pts-warn summary').click();
  check('Advarsler listet i Punkter-fanen', await page.locator('.warn-line', { hasText: 'B4' }).count() >= 2);
  // Table: max depth, stop code and peat edited directly (2.4).
  const cell = page.locator('#pts-table input[data-key="u1:maxd"]'); // B2 (DRT)
  await cell.fill('6,5'); await cell.press('Tab');
  const peat = page.locator('#pts-table input[data-key="u5:peat"]'); // B6
  await peat.fill('2.25'); await peat.press('Tab');
  await page.locator('#pts-table select[data-key="u1:stop"]').selectOption('AB');
  const t = await page.evaluate(async () => { const b = await import(new URL('js/borehole.js', document.baseURI).href), P = (u) => bpdig.app.doc.points.find((q) => q.uid === u); return { d: b.maxDepth(P('u1')), s: b.stopCode(P('u1')), peat: b.peatBottom(P('u5')), cols: [...document.querySelectorAll('#pts-table th')].map((h) => h.textContent.replace(/[▲▼ ]+$/, '')) }; });
  check('Tabellkolonner Z, maks dybde, stoppkode, bunn myr, antall lag', ['Z', 'Maks dybde', 'Stopp', 'Bunn myr', 'Lag'].every((c) => t.cols.includes(c)), t.cols.join('|'));
  check('Enkeltverdier redigert direkte i tabellen', t.d === 6.5 && t.s === 'AB' && t.peat === 2.25, JSON.stringify(t));
  // Natural sort on the ID column.
  await page.locator('#pts-table th', { hasText: 'ID' }).click();
  const order = await page.locator('#pts-table tbody tr td:first-child input').evaluateAll((a) => a.map((i) => i.value));
  check('ID-kolonnen sorteres naturlig (B2 før B10)', order.slice(0, 4).join() === 'B1,B2,B3,B4' && order.indexOf('B9') < order.indexOf('B10'), order.join(','));
  await page.keyboard.press('Escape');
}

// 6.3: paste 5 rows from Excel (one unknown ID, one overwrite), matched on ID; the paste can be undone.
async function paste(page) {
  console.log('\n== 6.3 Lim inn fra Excel');
  const before = await pts(page);
  await page.click('button:has-text("Lim inn fra Excel…")');
  const dlg = page.locator('dialog:has(h2:has-text("Lim inn fra Excel"))');
  const block = ['Borhull\tKote\tDybde', 'B3\t41,5\t7,25', 'b 5\t42.25\t', 'B99\t40\t5', 'B10\t13,1\t11', 'B12\t51,66\t8,4'].join('\r\n');
  await dlg.locator('textarea').fill(block);
  await page.waitForTimeout(150);
  const maps = await dlg.locator('.paste-maps select').evaluateAll((s) => s.map((x) => x.value));
  check('Overskrift gjenkjent og kolonner koblet (ID, Z, dybde)', maps.join() === 'id,Z,depth:*', maps.join());
  const sum = await dlg.locator('.note, div').filter({ hasText: 'rader ·' }).first().innerText();
  const unknown = await dlg.locator('.note.warn').innerText().catch(() => '');
  const over = await dlg.locator('td.over').allInnerTexts();
  console.log('     ', sum.replace(/\n/g, ' '), '|', unknown, '| overskrives:', over.join(', '));
  check('Ukjent ID vist (B99)', /B99/.test(unknown));
  check('Overskriving vist tydelig (B10: 12,75 → 13,10)', over.includes('12,75 → 13,10'));
  check('Samme verdi markeres ikke som overskriving (B12 Z)', (await dlg.locator('tr', { hasText: 'B12' }).locator('td.same').count()) === 1);
  await dlg.locator('button:has-text("Legg inn")').click();
  const after = await page.evaluate(async () => { const b = await import(new URL('js/borehole.js', document.baseURI).href); return Object.fromEntries(bpdig.app.doc.points.map((p) => [p.id, { Z: p.Z, d: b.surveyOf(p, b.primary(p))?.depth ?? null }])); });
  check('Rader matchet på ID (også «b 5» → B5)', after.B3.Z === 41.5 && after.B3.d === 7.25 && after.B5.Z === 42.25 && after.B10.Z === 13.1 && after.B10.d === 11 && after.B12.d === 8.4, JSON.stringify({ B3: after.B3, B5: after.B5, B10: after.B10 }));
  check('Tom celle endrer ingenting (B5 dybde)', after.B5.d == null);
  check('Ingen punkt laget for ukjent ID', (await pts(page)).length === 12);
  await page.keyboard.press('Control+z');
  const undone = await pts(page);
  check('Innlimingen kan angres', JSON.stringify(undone.map((p) => [p.Z, p.surveys])) === JSON.stringify(before.map((p) => [p.Z, p.surveys])));
  await page.keyboard.press('Control+y');
}

// 3.1–3.6: labels on the map follow edits at once; content, style, dragging, overlap removal, missing rings, counters.
async function mapLabels(page) {
  console.log('\n== 3 Etiketter på kartet');
  const L = () => page.evaluate(async () => { const l = await import(new URL('js/labels.js', document.baseURI).href); bpdig.app.map.renderSync(); return l.drawnLabels().map((b) => ({ ...b })); });
  await page.evaluate(() => { const v = bpdig.app.map.getView(); v.cancelAnimations(); v.setCenter([270860, 7038640]); v.setResolution(0.25); });
  await page.click('.tabs [data-tab="layers"]');
  for (const t of ['Z', 'Bunn myr']) await page.locator('#point-style label', { hasText: new RegExp(`^${t}$`) }).locator('input').check();
  let labels = await L();
  const b3 = labels.find((b) => b.uid === 'u2');
  check('Etikett kombinerer valgte verdier («B3 | z 41,5 | myr 1,1»)', b3?.text === 'B3 | z 41,5 | myr 1,1', b3?.text);
  // Quick entry of Z: the label shows the new value at once.
  await page.locator('#point-style label', { hasText: /^Bunn myr$/ }).locator('input').uncheck();
  await page.keyboard.press('b');
  await page.locator('#quickbar select').selectOption('Z');
  await page.locator('.quick-prompt input').waitFor();
  const who = await page.locator('.quick-prompt strong').innerText();
  check('Teller i statuslinja (Z og myr)', /^Z: \d+\/12 · Myr: 12\/12/.test(await page.locator('#st-count').innerText()), await page.locator('#st-count').innerText());
  await page.keyboard.type('33,3');
  await page.keyboard.press('Enter');
  labels = await L();
  const uidWho = await page.evaluate((id) => bpdig.app.doc.points.find((p) => p.id === id).uid, who);
  check('Etiketten oppdateres med en gang verdien legges inn', labels.find((b) => b.uid === uidWho)?.text === `${who} | z 33,3`, labels.find((b) => b.uid === uidWho)?.text);
  check('Teller oppdatert', (await page.locator('#st-count').innerText()).startsWith('Z: '));
  await page.keyboard.press('Escape');
  await page.keyboard.press('h');
  // Drag a label aside with the mouse; it is stored on the point.
  labels = await L();
  const lb = labels.find((b) => b.uid === 'u0'), box = await page.locator('#map').boundingBox();
  await page.mouse.move(box.x + lb.x + 4, box.y + lb.y + lb.h / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + lb.x + 40, box.y + lb.y + lb.h / 2 + 30, { steps: 5 });
  await page.mouse.up();
  const off = await page.evaluate(() => bpdig.app.doc.points[0].labelOffset);
  check('Etikett dratt til side og lagret på punktet', off && Math.abs(off[0] - 36) < 3 && Math.abs(off[1] - 30) < 3, JSON.stringify(off));
  // Overlap removal: zoom out until labels collide.
  await page.evaluate(() => { const v = bpdig.app.map.getView(); v.setResolution(2.5); });
  const crowded = (await L()).length;
  await page.locator('#point-style label', { hasText: 'Fjern overlapp' }).locator('input').uncheck();
  const all = (await L()).length;
  check('Overlappende etiketter fjernes, og kan slås av', crowded < all && all === 12, `${crowded} med / ${all} uten`);
  await page.locator('#point-style label', { hasText: 'Fjern overlapp' }).locator('input').check();
  await page.locator('#point-style select').first().selectOption('box');
  await page.locator('#point-style label', { hasText: 'Farge etter myrdybde' }).locator('input').check();
  check('Tegnforklaring for myrdybde vises', await page.locator('#legend').isVisible());
  await page.evaluate(() => { const v = bpdig.app.map.getView(); v.setResolution(0.25); });
  await page.locator('#point-style label', { hasText: 'Avvik Z mot DTM' }).locator('input').check();
  const dev = await page.locator('#st-count').innerText();
  check('Avvik Z mot DTM (> 2 m) telles som informasjon', /Avvik fra DTM: [1-9]/.test(dev), dev);
  await page.screenshot({ path: path.join(OUT, 'etiketter.png') });
}

// Reload: the autosaved session (schema 2) restores with depths and layers.
async function reload(page) {
  console.log('\n== Sideinnlasting: autolagret økt');
  const before = JSON.stringify((await pts(page)).map(({ uid, surveys, strata, Z, labelOffset }) => ({ uid, surveys, strata, Z, labelOffset })));
  await page.waitForTimeout(2000);
  await page.reload();
  await page.waitForFunction(() => window.bpdig);
  await page.locator('dialog button:has-text("Gjenopprett")').click();
  await page.waitForFunction(() => bpdig.app.doc.points.length === 12);
  const after = JSON.stringify((await pts(page)).map(({ uid, surveys, strata, Z, labelOffset }) => ({ uid, surveys, strata, Z, labelOffset })));
  check('Dybder, lag og Z gjenopprettet identisk', before === after);
  check('Ingen ny «Flytt fra merknad?» etter gjenoppretting av schema 2', !(await page.locator('dialog:has(h2:has-text("Flytt fra merknad?"))').count()));
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  try {
    const page = await newPage(browser);
    await migration(page);
    await quickEntry(page);
    await dtm(page);
    await details(page);
    await paste(page);
    await mapLabels(page);
    await reload(page);
    await page.screenshot({ path: path.join(OUT, 'boreholes.png') });
  } catch (e) {
    console.error(e);
    check('Testen kjørte uten unntak', false, e.message);
  } finally {
    await browser.close();
  }
  const ok = results.filter((r) => r.ok).length;
  console.log(`\n${ok}/${results.length} bestått`);
  process.exit(ok === results.length ? 0 : 1);
})();
