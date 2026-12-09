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

// 6.4: every export variant; the CSV files are read back here and checked for values, decimal format and æøå.
async function exports(page) {
  console.log('\n== 6.4 Eksport (Excel, CSV, flat liste, mal, GeoJSON, DXF, KOF) og innlesing av CSV');
  await page.evaluate(async () => { const s = await import(new URL('js/state.js', document.baseURI).href); s.edit(() => (bpdig.app.doc.points[0].note = 'Myr ved bekk; æøå ÆØÅ')); });
  const doc = await page.evaluate(async () => {
    const b = await import(new URL('js/borehole.js', document.baseURI).href);
    return bpdig.app.doc.points.map((p) => ({ id: p.id, E: p.E, N: p.N, Z: p.Z, note: p.note, md: b.maxDepth(p), peat: b.peatBottom(p), surveys: p.surveys, strata: p.strata }));
  });
  const D = (id) => doc.find((p) => p.id === id);
  const save = async (action, setup) => {
    const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 20000 }), (async () => {
      await page.click('.menu-btn:has-text("Eksport")');
      await page.click(`[data-action="${action}"]`);
      if (setup) await setup();
    })()]);
    const file = path.join(OUT, dl.suggestedFilename());
    await dl.saveAs(file);
    return file;
  };
  // Validation warnings (B4: til < fra) come first; «Eksporter likevel» goes on.
  const passWarnings = async () => {
    const w = page.locator('dialog:has(h2:has-text("valideringsadvarsel"))');
    await w.waitFor({ timeout: 5000 });
    check('Eksport advarer om valideringsfeil først', /B4/.test(await w.innerText()));
    await w.locator('button:has-text("Eksporter likevel")').click();
  };
  const readCsv = (file) => {
    const buf = fs.readFileSync(file), text = buf.toString('utf8');
    return { bom: buf[0] === 0xef && buf[1] === 0xbb && buf[2] === 0xbf, crlf: text.includes('\r\n'), rows: text.replace(/^\uFEFF/, '').trimEnd().split('\r\n').map((l) => splitCsv(l)) };
  };
  const splitCsv = (l) => { const out = []; let cur = '', q = false; for (const ch of l) { if (ch === '"') q = !q; else if (ch === ';' && !q) { out.push(cur); cur = ''; } else cur += ch; } out.push(cur); return out; };
  const n = (s) => (s === '' ? null : +s.replace(',', '.'));

  // Excel with the standard template: three sheets.
  const xlsx = await save('xlsx', async () => { await page.locator('dialog:has(h2:has-text("Eksporter tabeller")) button:has-text("Eksporter likevel")').click(); });
  const wb = await page.evaluate(async (b64) => {
    const X = window.XLSX, w = X.read(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)), { type: 'array', cellNF: true });
    return { names: w.SheetNames, hull: X.utils.sheet_to_json(w.Sheets.Borehull, { header: 1 }), lag: X.utils.sheet_to_json(w.Sheets['Tolkede lag'], { header: 1 }), fmt: w.Sheets.Borehull.D2?.z };
  }, fs.readFileSync(xlsx).toString('base64'));
  check('Excel: arkene Borehull, Undersøkelser, Tolkede lag', wb.names.join() === 'Borehull,Undersøkelser,Tolkede lag', wb.names.join());
  check('Excel: tall som tall med 2 desimaler, æøå i tekst', wb.hull[1][0] === 'B1' && wb.hull[1][3] === D('B1').Z && wb.fmt === '0.00' && wb.hull[1][6] === 'Myr ved bekk; æøå ÆØÅ', JSON.stringify(wb.hull[1]));
  check('Excel: kote topp/bunn = Z − dybde', wb.lag.slice(1).every((r) => { const p = D(r[0]); return p.Z == null ? r[6] == null : Math.abs(r[6] - (p.Z - r[1])) < 0.006; }));

  // CSV of all tables (zip): read back and compare.
  const zipFile = await save('tablecsv', async () => { await page.locator('dialog:has(h2:has-text("Eksporter tabeller")) button:has-text("Eksporter likevel")').click(); });
  const files = await page.evaluate(async (b64) => { const z = await JSZip.loadAsync(b64, { base64: true }), out = {}; for (const f of Object.values(z.files)) out[f.name] = await f.async('base64'); return out; }, fs.readFileSync(zipFile).toString('base64'));
  for (const [name, b] of Object.entries(files)) fs.writeFileSync(path.join(OUT, name), Buffer.from(b, 'base64'));
  const csv = Object.fromEntries(Object.keys(files).map((f) => [f.match(/_(\w+)\.csv$/)[1], readCsv(path.join(OUT, f))]));
  check('CSV: én fil per tabell (borehull, undersokelser, lag)', Object.keys(csv).sort().join() === 'borehull,lag,undersokelser', Object.keys(csv).join());
  check('CSV: UTF-8 med BOM, CRLF, semikolon', Object.values(csv).every((c) => c.bom && c.crlf && c.rows[0].length > 4));
  const H = csv.borehull.rows, hdr = H[0], col = (k) => hdr.indexOf(k);
  check('CSV Borehull: kolonner ID, Ø (E), N, Z, Z-kilde, EPSG, Merknad', hdr.join('|') === 'ID|Ø (E)|N|Z|Z-kilde|EPSG|Merknad', hdr.join('|'));
  const rowB1 = H.find((r) => r[0] === 'B1'), rowB10 = H.find((r) => r[0] === 'B10');
  check('CSV: desimalkomma med 2 desimaler', /^\d+,\d\d$/.test(rowB10[col('Z')]) && /^\d+,\d\d$/.test(rowB1[col('Ø (E)')]), `${rowB10[col('Z')]} ${rowB1[col('Ø (E)')]}`);
  check('CSV: æøå og semikolon i tekst bevart', rowB1[col('Merknad')] === 'Myr ved bekk; æøå ÆØÅ');
  check('CSV: verdier stemmer med prosjektet', H.slice(1).every((r) => { const p = D(r[0]); return Math.abs(n(r[1]) - p.E) < 0.006 && Math.abs(n(r[2]) - p.N) < 0.006 && (p.Z == null ? r[3] === '' : Math.abs(n(r[3]) - p.Z) < 0.006); }));
  check('CSV: sortert naturlig på ID', H.slice(1).map((r) => r[0]).join() === 'B1,B2,B3,B4,B5,B6,B7,B8,B9,B10,B11,B12');
  const U = csv.undersokelser.rows, nSurveys = doc.reduce((a, p) => a + p.surveys.length, 0);
  check('CSV Undersøkelser: én rad per metode med stoppdybde og stoppkode', U.length - 1 === nSurveys && U.some((r) => r[0] === 'B4' && r[1] === 'TOT' && r[4] === '9,75' && r[5] === 'PB') && U.some((r) => r[2] === 'Prøveserie'), `${U.length - 1} rader`);
  const Lr = csv.lag.rows;
  check('CSV Tolkede lag: Myr/torv med fra/til og sikkerhet', Lr.some((r) => r[0] === 'B2' && r[1] === '0,00' && r[2] === '1,80' && r[3] === 'MYR' && r[4] === 'Myr/torv' && r[5] === 'Antatt'), Lr[1]?.join(';'));

  // Flat list: one row per borehole.
  const flat = readCsv(await save('flatcsv', async () => { await page.locator('dialog:has(h2:has-text("Eksporter tabeller")) button:has-text("Eksporter likevel")').click(); }));
  const f4 = flat.rows.find((r) => r[0] === 'B4');
  check('Flat liste: metodekoder samlet, maks dybde og bunn myr', flat.rows.length === 13 && flat.rows[0].join('|') === 'ID|Ø (E)|N|Z|Metoder|Maks dybde|Stoppkode|Bunn myr' && f4[4] === 'TOT+DRT+PRV' && f4[5] === '9,75' && f4[7] === '1,20', f4?.join(';'));

  // Template: rename, reorder, drop a column, decimal point and 3 decimals; saved under a name.
  const tplCsv = await save('flatcsv', async () => {
    const dlg = page.locator('dialog:has(h2:has-text("Eksporter tabeller"))');
    await dlg.locator('button:has-text("Ny mal…")').click();
    const ed = page.locator('dialog:has(h2:has-text("Eksportmal"))');
    await ed.locator('.field input[type=text]').first().fill('Testmal');
    await ed.locator('.field select').selectOption('.');
    await ed.locator('.field input[size="2"]').fill('3');
    const fs4 = ed.locator('fieldset', { hasText: 'Flat liste' });
    await fs4.locator('.tpl-col', { hasText: 'id' }).first().locator('input[type=text]').fill('Hull');
    await fs4.locator('.tpl-col:has(span:text-is("Z"))').locator('button:has-text("▲")').click();
    await fs4.locator('.tpl-col:has(span:text-is("stopCode"))').locator('input[type=checkbox]').uncheck();
    await ed.locator('button:has-text("Lagre mal")').click();
    await dlg.locator('button:has-text("Eksporter likevel")').click();
  });
  const T = readCsv(tplCsv), t4 = T.rows.find((r) => r[0] === 'B4');
  check('Mal: nytt kolonnenavn, ny rekkefølge, kolonne fjernet', T.rows[0].join('|') === 'Hull|Ø (E)|Z|N|Metoder|Maks dybde|Bunn myr', T.rows[0].join('|'));
  check('Mal: desimalpunktum og 3 desimaler', t4[5] === '9.750' && /^\d+\.\d{3}$/.test(t4[1]), t4.join(';'));
  check('Mal lagret i prosjektet og nettleseren', await page.evaluate(() => (bpdig.app.doc.settings.templates ?? []).some((t) => t.name === 'Testmal') && localStorage.getItem('bpdig:templates').includes('Testmal')));

  // GeoJSON with investigations and layers; DXF with depth text; KOF unchanged.
  const gj = JSON.parse(fs.readFileSync(await save('geojson', async () => { await passWarnings(); await page.locator('dialog button:has-text("UTM")').click(); }), 'utf8'));
  const g4 = gj.features.find((f) => f.properties.id === 'B4').properties;
  check('GeoJSON: undersøkelser og lag med', g4.undersokelser.length === 3 && g4.undersokelser[0].stoppdybde === 9.75 && g4.undersokelser[0].stoppkode === 'PB' && g4.lag[0].materiale === 'MYR' && g4.maksDybde === 9.75 && g4.bunnMyr === 1.2, JSON.stringify(g4.undersokelser[0]));
  const dxf = fs.readFileSync(await save('dxf', async () => { await passWarnings(); await page.locator('dialog button:has-text("Last ned")').click(); }), 'latin1');
  check('DXF: tekst med dybde og myrdybde', dxf.includes('\n1\nd 9,75 myr 1,2\n') && dxf.includes('\n1\nmyr 1,8\n'), (dxf.match(/\n1\n(d [^\n]*|myr [^\n]*)/g) ?? []).slice(0, 3).join(' '));
  const kof = fs.readFileSync(await save('kof', passWarnings), 'latin1').split('\r\n');
  check('KOF som før: én 05-post per punkt', kof.filter((l) => l.startsWith(' 05 ')).length === 12 && kof[0].startsWith('-05'));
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
    await exports(page);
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
