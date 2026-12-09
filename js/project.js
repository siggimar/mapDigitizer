// Project file *.bpdig (zip: project.json + original files), Save/Save As, open, IndexedDB autosave, recent list.
import { app, on, emit, $, el, toast, dialog, download, newDoc, resetHistory, changed, SCHEMA_VERSION, APP_VERSION } from './state.js';
import { rebuild } from './importer.js';
import { resetView, applyLayerState } from './layers.js';
import { moveFromNotes } from './notes.js';

const TYPES = [{ description: 'Borpunkt-prosjekt', accept: { 'application/zip': ['.bpdig'] } }];
// Keyed by the version being upgraded from; each step returns the next version.
const MIGRATIONS = {
  // 1 → 2: one investigation per method (depth + stop code) and interpreted layers; notes are kept as they are.
  1: (j) => {
    for (const p of j.doc.points ?? []) {
      p.surveys ??= (p.methods ?? []).map((m) => ({ method: m, top: null, depth: null, stop: '' }));
      p.strata ??= [];
    }
    j.migratedFrom ??= 1;
    j.schemaVersion = 2;
    return j;
  },
};

// ---- IndexedDB ----
let dbP;
const db = () => (dbP ??= new Promise((ok, fail) => {
  const r = indexedDB.open('bpdig', 1);
  r.onupgradeneeded = () => { r.result.createObjectStore('kv'); r.result.createObjectStore('files'); };
  r.onsuccess = () => ok(r.result);
  r.onerror = () => fail(r.error);
}));
async function idb(store, mode, fn) {
  const d = await db();
  return new Promise((ok, fail) => {
    const tx = d.transaction(store, mode), req = fn(tx.objectStore(store));
    tx.oncomplete = () => ok(req?.result);
    tx.onerror = () => fail(tx.error);
  });
}
const kvGet = (k) => idb('kv', 'readonly', (s) => s.get(k));
const kvSet = (k, v) => idb('kv', 'readwrite', (s) => s.put(v, k));
const fileSet = (k, v) => idb('files', 'readwrite', (s) => s.put(v, k));
const fileGet = (k) => idb('files', 'readonly', (s) => s.get(k));
const fileKeys = () => idb('files', 'readonly', (s) => s.getAllKeys());
const fileDel = (k) => idb('files', 'readwrite', (s) => s.delete(k));

// ---- Serialisation ----
function currentView() {
  const v = app.map?.getView();
  return v ? { center: v.getCenter(), resolution: v.getResolution(), rotation: v.getRotation() } : null;
}
export function projectJson() {
  app.doc.view = currentView();
  return { format: 'bpdig', schemaVersion: SCHEMA_VERSION, appVersion: APP_VERSION, savedAt: new Date().toISOString(), name: app.projectName, doc: app.doc };
}
export function migrate(j) {
  if (j.format !== 'bpdig') throw new Error('Ikke en Borpunkt-prosjektfil');
  if (j.schemaVersion > SCHEMA_VERSION) toast('Prosjektet er laget med en nyere versjon – noe kan mangle', 'warn', 8000);
  while (MIGRATIONS[j.schemaVersion]) j = MIGRATIONS[j.schemaVersion](j);
  return j;
}
const filePath = (f) => `files/${f.id}/${f.name}`;

export async function buildZip() {
  const zip = new JSZip();
  zip.file('project.json', JSON.stringify(projectJson(), null, 1));
  for (const f of app.doc.files) {
    const b = app.blobs.get(f.id);
    if (b) zip.file(filePath(f), b, { compression: 'STORE' });
  }
  return zip.generateAsync({ type: 'blob', compression: 'DEFLATE', mimeType: 'application/zip' });
}

async function applyProject(json, blobs, { name, handle = null, dirty = false } = {}) {
  const d = json.doc, fresh = newDoc(d.epsg);
  app.doc = { ...fresh, ...d, settings: { ...fresh.settings, ...d.settings }, layers: d.layers ?? fresh.layers };
  app.blobs = blobs;
  app.rasters.clear();
  app.selection = [];
  app.projectName = name ?? json.name ?? 'Uten navn';
  app.fileHandle = handle;
  resetView(app.doc.epsg, d.view);
  applyLayerState();
  let missing = 0;
  for (const img of app.doc.images) {
    const f = app.doc.files.find((x) => x.id === img.fileId), b = blobs.get(img.fileId);
    if (!f || !b) { missing++; continue; }
    toast(`Leser ${img.name} …`, 'info', 30000);
    try { await rebuild(img, f, b); } catch (e) { missing++; console.error(e); }
  }
  app.activeImage = app.doc.images.at(-1)?.id ?? null;
  resetHistory();
  emit('settings-loaded');
  changed();
  emit('active-image');
  app.dirty = dirty;
  updateSaved();
  toast(missing ? `${app.projectName} åpnet – ${missing} kart mangler originalfil` : `${app.projectName} åpnet`, missing ? 'warn' : 'ok');
  if (json.migratedFrom) { toast(`${app.projectName} oppgradert fra versjon ${json.migratedFrom}`, 'ok'); moveFromNotes({ auto: true }); }
}

// ---- Save / open ----
export async function save(as = false) {
  try {
    const blob = await buildZip();
    if (!as && app.fileHandle) {
      if ((await app.fileHandle.queryPermission?.({ mode: 'readwrite' })) !== 'granted' && (await app.fileHandle.requestPermission?.({ mode: 'readwrite' })) !== 'granted') throw new Error('Mangler skrivetilgang');
      await write(app.fileHandle, blob);
    } else if (window.showSaveFilePicker) {
      const handle = await showSaveFilePicker({ suggestedName: fileName(), types: TYPES });
      await write(handle, blob);
      app.fileHandle = handle;
      app.projectName = handle.name;
    } else {
      download(blob, fileName());
    }
    app.dirty = false;
    app.savedAt = new Date();
    updateSaved();
    await addRecent();
    toast(`Lagret ${app.projectName}`, 'ok');
  } catch (e) {
    if (e.name !== 'AbortError') toast('Lagring feilet: ' + e.message, 'err');
  }
}
const fileName = () => (/\.bpdig$/i.test(app.projectName) ? app.projectName : `${app.projectName === 'Uten navn' ? 'borpunkter' : app.projectName}.bpdig`);
async function write(handle, blob) {
  const w = await handle.createWritable();
  await w.write(blob);
  await w.close();
}

async function confirmDiscard() {
  if (!app.dirty || (!app.doc.points.length && !app.doc.images.length)) return true;
  const v = await dialog({ title: 'Ulagrede endringer', body: '<p>Prosjektet har endringer som ikke er lagret til fil.</p>', buttons: [{ label: 'Avbryt', value: null }, { label: 'Forkast', value: 'discard' }, { label: 'Lagre først', value: 'save', primary: true }] });
  if (v === 'save') { await save(); return !app.dirty; }
  return v === 'discard';
}

export async function openDialog() {
  if (!(await confirmDiscard())) return;
  if (window.showOpenFilePicker) {
    try {
      const [handle] = await showOpenFilePicker({ types: TYPES, excludeAcceptAllOption: false });
      return openFile(await handle.getFile(), handle);
    } catch (e) { if (e.name !== 'AbortError') toast(e.message, 'err'); return; }
  }
  const input = $('#file-open');
  input.onchange = () => { if (input.files[0]) openFile(input.files[0]); input.value = ''; };
  input.click();
}

export async function openFile(file, handle = null, skipConfirm = false) {
  if (!skipConfirm && !handle && !(await confirmDiscard())) return;
  try {
    const zip = await JSZip.loadAsync(file);
    const entry = zip.file('project.json');
    if (!entry) throw new Error('project.json mangler');
    const json = migrate(JSON.parse(await entry.async('string')));
    const blobs = new Map();
    for (const f of json.doc.files ?? []) {
      const z = zip.file(filePath(f)) ?? zip.file(new RegExp(`^files/${f.id}/`))[0];
      if (z) blobs.set(f.id, new Blob([await z.async('arraybuffer')], { type: f.type }));
    }
    await applyProject(json, blobs, { name: handle?.name ?? file.name, handle });
    for (const [id, b] of blobs) await fileSet(id, b);
    await autosave(true);
    if (handle) await addRecent();
  } catch (e) {
    console.error(e);
    toast(`Kunne ikke åpne ${file.name}: ${e.message}`, 'err', 8000);
  }
}

export async function newProject() {
  if (!(await confirmDiscard())) return;
  const epsg = app.doc.epsg;
  await applyProject({ doc: { ...newDoc(epsg), layers: app.doc.layers, view: currentView() } }, new Map(), { name: 'Uten navn' });
  await autosave(true);
}

// ---- Recent projects (file handles where the browser supports it) ----
async function addRecent() {
  if (!app.fileHandle) return;
  const list = ((await kvGet('recent')) ?? []).filter((r) => r.name !== app.fileHandle.name);
  list.unshift({ name: app.fileHandle.name, at: new Date().toISOString(), handle: app.fileHandle });
  await kvSet('recent', list.slice(0, 8)).catch(() => kvSet('recent', list.slice(0, 8).map(({ handle, ...r }) => r)));
}
export async function renderRecent() {
  const box = $('#recent-list'), list = (await kvGet('recent').catch(() => null)) ?? [];
  box.replaceChildren(...(list.length ? list.map((r) => el('button', { disabled: !r.handle, title: r.handle ? '' : 'Nettleseren støtter ikke gjenåpning – bruk Åpne', onclick: async () => {
    if (!(await confirmDiscard())) return;
    try {
      if ((await r.handle.queryPermission({ mode: 'readwrite' })) !== 'granted') await r.handle.requestPermission({ mode: 'readwrite' });
      openFile(await r.handle.getFile(), r.handle);
    } catch (e) { toast('Kunne ikke åpne: ' + e.message, 'err'); }
  } }, r.name, el('small', {}, new Date(r.at).toLocaleDateString('nb-NO')))) : [el('div', { class: 'empty' }, 'Ingen')]));
}

// ---- Autosave to IndexedDB: debounced on change and every 30 s ----
let timer, pendingAuto = false;
export async function autosave(force = false) {
  if (!force && !pendingAuto) return;
  pendingAuto = false;
  try {
    await kvSet('session', { json: JSON.stringify(projectJson()), name: app.projectName, at: new Date().toISOString(), dirty: app.dirty });
    const keep = new Set(app.doc.files.map((f) => f.id));
    for (const k of await fileKeys()) if (!keep.has(k)) await fileDel(k);
  } catch (e) {
    console.warn('Autolagring feilet', e);
  }
}

export async function offerRestore() {
  const s = await kvGet('session').catch(() => null);
  if (!s) return;
  const json = JSON.parse(s.json);
  const n = json.doc.points.length, m = json.doc.images.length;
  if (!n && !m) return;
  const ok = await dialog({ title: 'Gjenopprett siste økt?', body: `<p><strong>${s.name}</strong> – ${m} kart og ${n} punkt, autolagret ${new Date(s.at).toLocaleString('nb-NO')}.</p>`,
    buttons: [{ label: 'Start nytt', value: false }, { label: 'Gjenopprett', value: true, primary: true }] });
  if (!ok) return;
  const blobs = new Map();
  for (const f of json.doc.files) { const b = await fileGet(f.id); if (b) blobs.set(f.id, b); }
  await applyProject(migrate(json), blobs, { name: s.name, dirty: s.dirty });
}

function updateSaved() {
  const st = $('#st-saved');
  st.textContent = app.dirty ? 'Ulagrede endringer' : app.savedAt ? `Lagret ${app.savedAt.toLocaleTimeString('nb-NO', { hour: '2-digit', minute: '2-digit' })}` : 'Ingen endringer';
  st.classList.toggle('dirty', app.dirty);
  document.title = `${app.dirty ? '• ' : ''}${app.projectName} – Borpunkt-digitalisering`;
}

export function initProject() {
  on('change', () => {
    updateSaved();
    pendingAuto = true;
    clearTimeout(timer);
    timer = setTimeout(() => autosave(), 1500);
  });
  on('file-added', (f) => fileSet(f.id, app.blobs.get(f.id)).catch((e) => console.warn(e)));
  on('open-file', (file) => openFile(file));
  setInterval(() => autosave(), 30000);
  addEventListener('beforeunload', (e) => {
    if (!app.dirty || (!app.doc.points.length && !app.doc.images.length)) return;
    autosave(true);
    e.preventDefault();
    e.returnValue = '';
  });
  updateSaved();
}
