// App bootstrap: modules, tool modes, menus, panel and keyboard shortcuts.
import { app, on, emit, $, $$, undo, redo, toast, canUndo, canRedo } from './state.js';
import { loadLayerConfig, initMap, setActiveImage, zoomToImage } from './layers.js';
import { initOverlay } from './overlay.js';
import { loadMethods, initDigitize, deleteSelected, nudge, select, setMethod, commitIdPrompt } from './digitize.js';
import { initGcp, nudgeGcp, cancelPending, deleteSelectedGcp } from './gcp.js';
import { initTable } from './table.js';
import { initImporter, cropRotate } from './importer.js';
import { initProject, save, openDialog, newProject, offerRestore, renderRecent } from './project.js';
import { warmup } from './ocr.js';
import { loadBoreholeConfig } from './borehole.js';
import { initQuick } from './quick.js';
import { initDetails } from './details.js';
import { initLabels } from './labels.js';
import { exportCsv, copyClipboard, exportGeoJson, exportKof, exportDxf, exportGeorefPng } from './export.js';
import { exportTables } from './tables.js';

// [name, short hint on the map, full help in the button tooltip]
const MODES = {
  pan: ['Panorer', 'Klikk for å velge · dra for å flytte', 'Klikk et punkt for å velge det · dra for å flytte det'],
  place: ['Grovplassering', 'Dra, skaler i hjørnene, roter med hanken', 'Dra i kartet for å flytte · hjørner skalerer (Shift: behold forhold) · rund hank roterer (Shift: 5°-trinn)'],
  gcp: ['Kontrollpunkt', 'Klikk i bildet, så i kartet', 'Klikk et punkt i bildet, deretter samme punkt i kartet · dra markørene for å justere · Esc avbryter'],
  digitize: ['Digitaliser', 'Klikk midt på borhullsymbolet', 'Klikk midt på borhullsymbolet · Alt+klikk: legg aktiv metode til punkt · Delete sletter · piltaster flytter'],
  quick: ['Hurtigregistrering', 'Enter lagrer og går til neste · Esc avbryter', 'Klikk et punkt · Enter lagrer og går til neste som mangler · tom Enter hopper over · Esc avbryter'],
};

export function setMode(mode) {
  if (!MODES[mode]) return;
  if (app.mode === 'digitize' && mode !== 'digitize') commitIdPrompt();
  app.mode = mode;
  $$('.modes button').forEach((b) => b.classList.toggle('active', b.dataset.mode === mode));
  $('#map').className = `mode-${mode}`;
  $('#palette').hidden = mode !== 'digitize';
  $('#modehint').textContent = MODES[mode][1];
  $('#st-mode').textContent = MODES[mode][0];
  $('#loupe').hidden = true;
  if (mode === 'gcp' || mode === 'place') showTab('georef');
  if ((mode === 'gcp' || mode === 'place') && !app.doc.images.length) toast('Importer et kart først', 'warn');
  if (mode === 'digitize') warmup();
  emit('mode', mode);
  emit('render');
}

function showTab(name) {
  document.body.classList.remove('panel-collapsed');
  $$('.tabs [data-tab]').forEach((b) => b.classList.toggle('active', b.dataset.tab === name));
  $$('.tab').forEach((t) => t.classList.toggle('active', t.id === `tab-${name}`));
}

const ACTIONS = {
  new: newProject, open: openDialog, save: () => save(false), saveas: () => save(true),
  xlsx: () => exportTables('xlsx'), tablecsv: () => exportTables('csv'), flatcsv: () => exportTables('csv', 'flat'),
  csv: exportCsv, clipboard: copyClipboard, geojson: exportGeoJson, kof: exportKof, dxf: exportDxf, georefpng: exportGeorefPng,
};

function initUi() {
  $$('.modes button').forEach((b) => { b.title += ` · ${MODES[b.dataset.mode][2]}`; b.addEventListener('click', () => setMode(b.dataset.mode)); });
  $$('.tabs [data-tab]').forEach((b) => b.addEventListener('click', () => showTab(b.dataset.tab)));
  $('#panel-toggle').addEventListener('click', () => { document.body.classList.toggle('panel-collapsed'); setTimeout(() => app.map.updateSize(), 0); });
  $('#btn-undo').addEventListener('click', undo);
  $('#btn-redo').addEventListener('click', redo);
  on('change', () => { $('#btn-undo').disabled = !canUndo(); $('#btn-redo').disabled = !canRedo(); });
  // Menus.
  $$('.menu-btn').forEach((b) => b.addEventListener('click', (e) => {
    e.stopPropagation();
    const m = b.parentElement, open = !m.classList.contains('open');
    $$('.menu.open').forEach((x) => x.classList.remove('open'));
    if (open) { m.classList.add('open'); if (m.querySelector('#recent-list')) renderRecent(); }
  }));
  document.addEventListener('click', () => $$('.menu.open').forEach((x) => x.classList.remove('open')));
  $$('[data-action]').forEach((b) => b.addEventListener('click', () => ACTIONS[b.dataset.action]?.()));
  // Panel width.
  const handle = $('#panel-resize');
  handle.addEventListener('pointerdown', (e) => {
    handle.setPointerCapture(e.pointerId);
    const move = (ev) => document.documentElement.style.setProperty('--panel-w', `${Math.max(300, Math.min(innerWidth - 400, innerWidth - ev.clientX))}px`);
    handle.addEventListener('pointermove', move);
    handle.addEventListener('pointerup', () => { handle.removeEventListener('pointermove', move); app.map.updateSize(); }, { once: true });
  });
  on('set-active-image', (id) => setActiveImage(id));
  on('set-mode', (m) => setMode(m));
  on('zoom-image', (id) => { const img = app.doc.images.find((i) => i.id === id); if (img) zoomToImage(img); });
  on('crop-image', (id) => { const img = app.doc.images.find((i) => i.id === id); if (img) cropRotate(img); });
  document.addEventListener('keydown', keydown);
}

function keydown(e) {
  // Shortcuts are off only while typing (text fields, lists); a focused checkbox, slider or button does not block them.
  const typing = e.target.closest?.('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=button]), textarea, select, [contenteditable]');
  const k = e.key, ctrl = e.ctrlKey || e.metaKey;
  if (ctrl && k.toLowerCase() === 's') { e.preventDefault(); return save(e.shiftKey); }
  if (ctrl && k.toLowerCase() === 'o') { e.preventDefault(); return openDialog(); }
  if (typing || document.querySelector('dialog[open]')) return;
  if (ctrl && k.toLowerCase() === 'z') { e.preventDefault(); return e.shiftKey ? redo() : undo(); }
  if (ctrl && k.toLowerCase() === 'y') { e.preventDefault(); return redo(); }
  if (ctrl || e.altKey) return;
  const modeKey = { h: 'pan', m: 'place', g: 'gcp', d: 'digitize', b: 'quick' }[k.toLowerCase()];
  if (modeKey) { e.preventDefault(); return setMode(modeKey); } // no stray character in a field the mode opens
  if (k === 'Escape') {
    if (app.mode === 'gcp' && cancelPending()) return;
    if (app.selection.length) return select([]);
    return setMode('pan');
  }
  if (k === 'Delete' || k === 'Backspace') {
    e.preventDefault();
    if (app.mode === 'gcp' && deleteSelectedGcp()) return;
    return deleteSelected();
  }
  const arrows = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[k];
  if (arrows) {
    const f = e.shiftKey ? 10 : 1;
    if ((app.mode === 'gcp' ? nudgeGcp : nudge)(arrows[0] * f, arrows[1] * f)) e.preventDefault();
    return;
  }
  if (k.toLowerCase() === 'l') { app.doc.settings.loupe = !app.doc.settings.loupe; emit('settings-loaded'); return toast(`Lupe ${app.doc.settings.loupe ? 'på' : 'av'}`); }
  if (app.mode === 'digitize' && /^[0-9]$/.test(k)) setMethod(app.methods[(+k + 9) % 10]?.id);
}

async function boot() {
  await Promise.all([loadLayerConfig(), loadMethods(), loadBoreholeConfig()]);
  initMap();
  initOverlay();
  initDigitize();
  initGcp();
  initTable();
  initDetails();
  initLabels();
  initQuick();
  initImporter();
  initProject();
  initUi();
  setMode('pan');
  emit('change');
  app.dirty = false;
  window.bpdig = { app, setMode }; // for tests and the console
  await offerRestore();
}
boot().catch((e) => { console.error(e); toast('Oppstart feilet: ' + e.message, 'err', 20000); });
