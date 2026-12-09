// Map, base/overlay layers from config/layers.json, service checks, layer panel, UTM zone switch and search.
import { app, on, emit, edit, beginEdit, endEdit, $, el, toast, convert, ZONES, fmt, num, changed, dialog, transformOf } from './state.js';
import { matrixToRough, roughMatrix, apply, fitAffine } from './georef.js';
import { LABEL_FIELDS } from './labels.js';

let config = { base: [], overlays: [] };
const entries = new Map(); // id -> {cfg, layer, error, kind}
const capsCache = new Map();
const baseGroup = new ol.layer.Group({ zIndex: 0 });
const overlayGroup = new ol.layer.Group({ zIndex: 20 });

const forZone = (v, epsg = app.doc.epsg) => (v && typeof v === 'object' ? v[epsg] : v);
const withToken = (url, token) => (token ? url + (url.includes('?') ? '&' : '?') + 'token=' + encodeURIComponent(token) : url);

export async function loadLayerConfig() {
  try {
    config = await (await fetch('config/layers.json', { cache: 'no-cache' })).json();
  } catch (e) {
    warn('config/layers.json kunne ikke leses', e.message);
  }
  return config;
}
export const snapConfig = () => config.snapWfs;

export function initMap() {
  const saved = JSON.parse(localStorage.getItem('bpdig:layers') || 'null');
  if (!app.doc.layers.base) app.doc.layers = saved ?? { base: config.base.find((b) => b.default)?.id ?? config.base[0]?.id, overlays: {} };
  app.map = new ol.Map({
    target: 'map',
    layers: [baseGroup, overlayGroup],
    view: makeView(app.doc.epsg),
    controls: ol.control.defaults.defaults({ attributionOptions: { collapsible: true } }).extend([new ol.control.ScaleLine({ units: 'metric' })]),
    interactions: ol.interaction.defaults.defaults({ doubleClickZoom: false }),
    keyboardEventTarget: undefined,
  });
  app.map.on('pointermove', (e) => {
    const [x, y] = e.coordinate;
    $('#st-coord').textContent = `Ø ${fmt(x, 1)}  N ${fmt(y, 1)}`;
  });
  app.map.on('moveend', () => {
    const res = app.map.getView().getResolution();
    $('#st-scale').textContent = `1:${Math.round((res * 96) / 0.0254).toLocaleString('nb-NO')}`;
  });
  buildLayers();
  checkServices();
  initZoneSelect();
  initSearch();
  renderLayerPanel();
  on('change', renderImageList);
  on('zone', ({ from, to }) => applyZone(from, to));
}

function makeView(epsg, center, resolution, rotation = 0) {
  return new ol.View({
    projection: `EPSG:${epsg}`,
    center: center ?? convert([10.75, 63.0], 4326, epsg),
    resolution: resolution ?? 1500,
    rotation,
    maxResolution: 20000,
    minResolution: 0.002,
    constrainResolution: false,
  });
}

// One WMTS capabilities document per URL; falls back to the KVP URL if the RESTful one fails.
async function capabilities(cfg) {
  const urls = [withToken(cfg.capabilities, cfg.token), cfg.fallbackCapabilities && withToken(cfg.fallbackCapabilities, cfg.token)].filter(Boolean);
  let lastErr;
  for (const url of urls) {
    if (!capsCache.has(url)) {
      capsCache.set(url, fetch(url).then(async (r) => {
        const text = await r.text();
        if (!r.ok || !text.includes('Capabilities')) throw new Error(`HTTP ${r.status}: ${text.slice(0, 120)}`);
        return new ol.format.WMTSCapabilities().read(text);
      }));
    }
    try {
      return { caps: await capsCache.get(url), url };
    } catch (e) {
      capsCache.delete(url);
      lastErr = e;
    }
  }
  throw lastErr;
}

async function wmtsLayer(cfg) {
  if (cfg.tokenRequired && !cfg.token) throw new Error(cfg.note || 'Krever token');
  const { caps } = await capabilities(cfg);
  const layerId = cfg.layer || caps.Contents.Layer[0]?.Identifier;
  const matrixSet = forZone(cfg.matrixSet) || forZone(cfg.matrixSet, 25833);
  const ms = caps.Contents.TileMatrixSet.find((m) => m.Identifier === matrixSet);
  if (!ms) throw new Error(`Matrisesett «${matrixSet}» finnes ikke`);
  const projection = /utm(\d\d)n/.test(matrixSet) ? `EPSG:258${matrixSet.match(/utm(\d\d)n/)[1]}` : ms.SupportedCRS.includes('3857') ? 'EPSG:3857' : `EPSG:${app.doc.epsg}`;
  const opts = ol.source.WMTS.optionsFromCapabilities(caps, { layer: layerId, matrixSet, projection, crossOrigin: 'anonymous' });
  if (!opts) throw new Error(`Laget «${layerId}» finnes ikke i capabilities`);
  if (cfg.token) opts.urls = opts.urls.map((u) => withToken(u, cfg.token));
  opts.attributions = cfg.attribution;
  return new ol.layer.Tile({ source: new ol.source.WMTS(opts), properties: { id: cfg.id } });
}

function wmsLayer(cfg) {
  return new ol.layer.Image({
    opacity: app.doc.layers.overlays[cfg.id]?.opacity ?? cfg.opacity ?? 1,
    visible: !!app.doc.layers.overlays[cfg.id]?.on,
    properties: { id: cfg.id },
    source: new ol.source.ImageWMS({
      url: cfg.url,
      params: { LAYERS: forZone(cfg.layers), TRANSPARENT: true, FORMAT: 'image/png', VERSION: '1.3.0' },
      crossOrigin: 'anonymous',
      ratio: 1,
      attributions: cfg.attribution,
    }),
  });
}

function buildLayers() {
  baseGroup.getLayers().clear();
  overlayGroup.getLayers().clear();
  for (const cfg of config.base) {
    const entry = { cfg, kind: 'base', layer: null, error: entries.get(cfg.id)?.error ?? null };
    entries.set(cfg.id, entry);
    wmtsLayer(cfg)
      .then((layer) => {
        entry.layer = layer;
        entry.error = null;
        layer.setVisible(app.doc.layers.base === cfg.id);
        baseGroup.getLayers().push(layer);
        renderLayerPanel();
      })
      .catch((e) => {
        entry.error = e.message;
        renderLayerPanel();
      });
  }
  for (const cfg of [...config.overlays].reverse()) {
    const layer = wmsLayer(cfg);
    entries.set(cfg.id, { cfg, kind: 'overlay', layer, error: entries.get(cfg.id)?.error ?? null });
    overlayGroup.getLayers().push(layer);
  }
}

// GetCapabilities for every service: a clear warning (with URL) if it fails or a layer name is missing.
async function checkServices() {
  for (const cfg of config.base) {
    if (cfg.tokenRequired && !cfg.token) continue;
    try {
      const { caps } = await capabilities(cfg);
      if (cfg.layer && !caps.Contents.Layer.some((l) => l.Identifier === cfg.layer)) warn(`${cfg.title}: laget «${cfg.layer}» finnes ikke`, cfg.capabilities);
    } catch (e) {
      warn(`${cfg.title}: GetCapabilities feilet (${e.message})`, cfg.capabilities);
    }
  }
  for (const cfg of config.overlays) {
    const url = `${cfg.url}${cfg.url.includes('?') ? '&' : '?'}service=WMS&request=GetCapabilities`;
    try {
      const r = await fetch(url);
      const text = await r.text();
      if (!r.ok || !text.includes('WMS_Capabilities') && !text.includes('WMT_MS_Capabilities')) throw new Error(`HTTP ${r.status}`);
      const names = new Set([...text.matchAll(/<Name>([^<]+)<\/Name>/g)].map((m) => m[1]));
      const wanted = Object.values(typeof cfg.layers === 'object' ? cfg.layers : { x: cfg.layers }).flatMap((l) => l.split(','));
      const missing = wanted.filter((n) => !names.has(n));
      if (missing.length) {
        entries.get(cfg.id).error = `Mangler lag: ${missing.join(', ')}`;
        warn(`${cfg.title}: laget ${missing.join(', ')} finnes ikke i capabilities`, url);
      }
    } catch (e) {
      entries.get(cfg.id).error = 'Tjenesten svarer ikke';
      warn(`${cfg.title}: GetCapabilities feilet (${e.message})`, url);
    }
  }
  renderLayerPanel();
}

export function warn(msg, url) {
  const box = $('#warnings');
  box.append(el('div', {}, el('strong', {}, '⚠ ' + msg), url ? el('code', {}, url) : null, el('span', { class: 'note' }, 'Rett URL i config/layers.json og last siden på nytt.'),
    el('button', { class: 'small close', onclick: (e) => e.target.parentElement.remove() }, '×')));
}

function persistLayers() {
  localStorage.setItem('bpdig:layers', JSON.stringify(app.doc.layers));
}

export function applyLayerState() {
  for (const [id, e] of entries) {
    if (!e.layer) continue;
    if (e.kind === 'base') e.layer.setVisible(app.doc.layers.base === id);
    else {
      const s = app.doc.layers.overlays[id] ?? {};
      e.layer.setVisible(!!s.on);
      e.layer.setOpacity(s.opacity ?? e.cfg.opacity ?? 1);
    }
  }
  renderLayerPanel();
}

export function renderLayerPanel() {
  const tab = $('#tab-layers');
  if (!tab.querySelector('#base-list')) {
    tab.append(
      el('h3', {}, 'Bakgrunnskart'), el('div', { id: 'base-list' }),
      el('h3', {}, 'Overlegg'), el('div', { id: 'overlay-list' }),
      el('h3', {}, 'Importerte kart', el('span', { class: 'spacer' }), el('button', { class: 'small', onclick: () => $('#file-import').click() }, '+ Importer')),
      el('div', { id: 'image-list' }),
      el('h3', {}, 'Borpunkter'), el('div', { id: 'point-style' }),
    );
    renderPointStyle();
  }
  const base = $('#base-list');
  base.replaceChildren(
    ...config.base.map((cfg) => {
      const e = entries.get(cfg.id);
      return el('label', { class: `layer-item${e?.error ? ' disabled' : ''}`, title: e?.error ?? '' },
        el('input', { type: 'radio', name: 'base', checked: app.doc.layers.base === cfg.id, disabled: !!e?.error && !e?.layer, onchange: () => { app.doc.layers.base = cfg.id; persistLayers(); applyLayerState(); } }),
        el('span', { class: 'title' }, cfg.title),
        e?.error ? el('span', { class: 'err' }, e.error.length > 60 ? e.error.slice(0, 60) + '…' : e.error) : null);
    }),
    el('label', { class: 'layer-item' }, el('input', { type: 'radio', name: 'base', checked: !app.doc.layers.base, onchange: () => { app.doc.layers.base = null; persistLayers(); applyLayerState(); } }), el('span', { class: 'title' }, 'Ingen')),
  );
  $('#overlay-list').replaceChildren(
    ...config.overlays.map((cfg) => {
      const e = entries.get(cfg.id), s = app.doc.layers.overlays[cfg.id] ?? {};
      const op = s.opacity ?? cfg.opacity ?? 1;
      return el('div', { class: 'layer-item', title: [cfg.note, e?.error].filter(Boolean).join(' – ') },
        el('input', { type: 'checkbox', id: `ov-${cfg.id}`, checked: !!s.on, onchange: (ev) => { app.doc.layers.overlays[cfg.id] = { ...s, opacity: op, on: ev.target.checked }; persistLayers(); applyLayerState(); } }),
        el('label', { class: 'title', for: `ov-${cfg.id}` }, cfg.title),
        e?.error ? el('span', { class: 'err' }, e.error) : null,
        el('input', { type: 'range', min: 0, max: 100, value: String(Math.round(op * 100)), title: 'Gjennomsiktighet', oninput: (ev) => { app.doc.layers.overlays[cfg.id] = { ...app.doc.layers.overlays[cfg.id], on: app.doc.layers.overlays[cfg.id]?.on ?? false, opacity: ev.target.value / 100 }; e.layer.setOpacity(ev.target.value / 100); persistLayers(); } }));
    }),
  );
  renderImageList();
}

function renderPointStyle() {
  const s = app.doc.settings;
  const set = (k, v) => { s[k] = v; emit('render'); emit('settings'); };
  $('#point-style').replaceChildren(
    el('div', { class: 'field' }, el('span', {}, 'Symbolstørrelse'), el('input', { type: 'range', min: 10, max: 44, value: String(s.symbolSize), oninput: (e) => set('symbolSize', +e.target.value) })),
    el('div', { class: 'field' }, el('span', {}, 'Synlighet'), el('input', { type: 'range', min: 0, max: 100, value: String(Math.round(s.pointOpacity * 100)), oninput: (e) => set('pointOpacity', e.target.value / 100) })),
    el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: s.showLabels, onchange: (e) => set('showLabels', e.target.checked) }), 'Vis etiketter'),
    el('div', { class: 'row', title: 'Velg hva etiketten ved punktet viser, f.eks. «B12 | z 34,2 | myr 1,8»' }, el('span', { class: 'note' }, 'Etikett:'),
      LABEL_FIELDS.map(([k, t]) => el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: s.labelFields.includes(k), onchange: (e) => set('labelFields', LABEL_FIELDS.map(([x]) => x).filter((x) => (x === k ? e.target.checked : s.labelFields.includes(x)))) }), t))),
    el('div', { class: 'row' },
      el('select', { title: 'Hvit kant (halo) eller hvit boks bak teksten', onchange: (e) => set('labelStyle', e.target.value) }, [['halo', 'Hvit kant'], ['box', 'Hvit boks']].map(([v, t]) => el('option', { value: v, selected: s.labelStyle === v }, t))),
      el('input', { type: 'range', min: 8, max: 24, value: String(s.labelSize), title: 'Skriftstørrelse', oninput: (e) => set('labelSize', +e.target.value) }),
      el('label', { class: 'row', title: 'Skjul etiketter som overlapper andre (valgte og flyttede etiketter prioriteres)' }, el('input', { type: 'checkbox', checked: s.declutter, onchange: (e) => set('declutter', e.target.checked) }), 'Fjern overlapp'),
      el('button', { class: 'small', title: 'Etiketter kan dras til side med musa. Denne knappen legger alle tilbake.', onclick: () => edit(() => app.doc.points.forEach((p) => delete p.labelOffset)) }, 'Nullstill flyttede')),
    el('label', { class: 'row', title: 'Hul rød ring rundt punkt som mangler feltet valgt i hurtigmodus (vises alltid i hurtigmodus)' }, el('input', { type: 'checkbox', checked: s.markMissing, onchange: (e) => set('markMissing', e.target.checked) }), 'Marker punkt som mangler verdi'),
    el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: s.peatColors, onchange: (e) => set('peatColors', e.target.checked) }), 'Farge etter myrdybde'),
    el('div', { class: 'row', title: 'Markerer punkt der Z avviker fra Kartverkets DTM (hent DTM i Punkter-fanen). Avvik kan skyldes fylling eller utgraving – bare til informasjon.' },
      el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: s.dtmCompare, onchange: (e) => set('dtmCompare', e.target.checked) }), 'Avvik Z mot DTM over'),
      el('input', { type: 'text', size: 3, value: fmt(s.dtmLimit, 1), onchange: (e) => set('dtmLimit', num(e.target.value) ?? 2) }), 'm'),
    el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: s.tiles, onchange: (e) => set('tiles', e.target.checked) }), el('span', { title: 'Gult = ikke verifisert, grønt = verifisert' }, 'Fargefelt bak symbolene')),
    el('h3', {}, 'Lupe'),
    el('div', { class: 'row' }, el('label', { class: 'row' }, el('input', { type: 'checkbox', checked: s.loupe, onchange: (e) => set('loupe', e.target.checked) }), 'Vis lupe (L)'),
      el('select', { onchange: (e) => set('loupeZoom', +e.target.value) }, [3, 4, 6, 8, 12].map((z) => el('option', { value: z, selected: z === s.loupeZoom }, `${z}×`)))),
  );
}
on('settings-loaded', () => { if ($('#point-style')) renderPointStyle(); });

// Imported maps: name, visibility, opacity, lock, z-order (list order: top of the list is drawn on top).
let opBefore = null; // opacity drag: snapshot from the first move, one undo step on release
function renderImageList() {
  const list = $('#image-list');
  if (!list) return;
  const imgs = [...app.doc.images].reverse();
  if (!imgs.length) return list.replaceChildren(el('div', { class: 'note' }, 'Ingen kart importert. Bruk «Importer kart» eller dra filer inn på kartet.'));
  list.replaceChildren(
    ...imgs.map((img) => {
      const t = transformOf(img);
      const npts = app.doc.points.filter((p) => p.sourceImage === img.id).length;
      const active = app.activeImage === img.id;
      return el('div', { class: `img-item${active ? ' active' : ''}`, onclick: (e) => { if (e.target.closest('button,input')) return; setActiveImage(img.id); } },
        el('div', { class: 'top' },
          el('button', { class: `iconbtn${img.visible ? ' on' : ''}`, title: img.visible ? 'Skjul' : 'Vis', onclick: () => edit(() => (img.visible = !img.visible)) }, img.visible ? '👁' : '–'),
          el('input', { type: 'text', value: img.name, title: 'Navn', onchange: (e) => edit(() => (img.name = e.target.value.trim() || img.name)) }),
          el('button', { class: `iconbtn${img.locked ? ' on' : ''}`, title: img.locked ? 'Låst (klikk for å låse opp)' : 'Lås plassering', onclick: () => edit(() => (img.locked = !img.locked)) }, img.locked ? '🔒' : '🔓'),
          el('button', { class: 'iconbtn', title: 'Flytt opp (tegnes over)', onclick: () => move(img, 1) }, '▲'),
          el('button', { class: 'iconbtn', title: 'Flytt ned', onclick: () => move(img, -1) }, '▼'),
          el('button', { class: 'iconbtn', title: 'Zoom til', onclick: () => zoomToImage(img) }, '⌖'),
          el('button', { class: 'iconbtn', title: 'Beskjær / roter', onclick: () => emit('crop-image', img.id) }, '✂'),
          el('button', { class: 'iconbtn danger', title: 'Fjern kartet', onclick: () => removeImage(img) }, '✕')),
        el('div', { class: 'bottom' },
          el('span', { title: 'Gjennomsiktighet: 0 % = usynlig, 100 % = helt dekkende' }, 'Synlighet'),
          el('input', { type: 'range', title: `${Math.round(img.opacity * 100)} %`, min: 0, max: 100, value: String(Math.round(img.opacity * 100)), oninput: (e) => { opBefore ??= beginEdit(); img.opacity = e.target.value / 100; emit('render'); }, onchange: () => { if (opBefore) endEdit(opBefore); opBefore = null; } }),
          el('span', { class: 'badge' + (t.type === 'rough' ? '' : ' ok'), title: 'Transformasjon' }, { rough: 'grov', shift: '1 pkt', helmert: 'Helmert', affine: 'affin', projective: 'projektiv' }[t.type]),
          el('span', {}, `${npts} pkt`)));
    }),
  );
}

export function setActiveImage(id) {
  app.activeImage = id;
  renderImageList();
  emit('active-image');
  emit('render');
}

function move(img, dir) {
  edit(() => {
    const a = app.doc.images, i = a.indexOf(img), j = i + dir;
    if (j < 0 || j >= a.length) return;
    [a[i], a[j]] = [a[j], a[i]];
  });
}

export function zoomToImage(img) {
  const t = transformOf(img);
  const corners = [[0, 0], [img.width, 0], [img.width, img.height], [0, img.height]].map(([x, y]) => apply(t.M, x, y));
  app.map.getView().fit(ol.extent.boundingExtent(corners), { padding: [40, 40, 40, 40], duration: 300 });
}

async function removeImage(img) {
  const pts = app.doc.points.filter((p) => p.sourceImage === img.id);
  let keep = true;
  if (pts.length) {
    const v = await dialog({ title: `Fjerne «${img.name}»?`, body: `<p>${pts.length} punkt er digitalisert på dette kartet.</p>`, buttons: [{ label: 'Avbryt', value: null }, { label: 'Slett punktene også', value: 'delete' }, { label: 'Behold punktene (fast posisjon)', value: 'keep', primary: true }] });
    if (!v) return;
    keep = v === 'keep';
  } else if (!(await dialog({ title: `Fjerne «${img.name}»?`, body: '<p>Kartet og kontrollpunktene fjernes fra prosjektet.</p>', buttons: [{ label: 'Avbryt', value: false }, { label: 'Fjern', value: true, primary: true }] }))) return;
  edit(() => {
    app.doc.points = app.doc.points.filter((p) => p.sourceImage !== img.id || keep);
    for (const p of app.doc.points) if (p.sourceImage === img.id) Object.assign(p, { sourceImage: null, px: null, py: null });
    app.doc.images = app.doc.images.filter((i) => i !== img);
    if (!app.doc.images.some((i) => i.fileId === img.fileId)) app.doc.files = app.doc.files.filter((f) => f.id !== img.fileId);
  });
  if (app.activeImage === img.id) setActiveImage(app.doc.images.at(-1)?.id ?? null);
}

// UTM zone switch: every stored map coordinate is converted; pixel positions are untouched.
function initZoneSelect() {
  const sel = $('#zone');
  sel.value = String(app.doc.epsg);
  sel.addEventListener('change', () => {
    const to = +sel.value, from = app.doc.epsg;
    if (to === from) return;
    edit(() => convertDoc(from, to));
    applyZone(from, to);
    toast(`Arbeids-CRS: ${ZONES[to]} (EPSG:${to})`, 'ok');
  });
}

export function convertDoc(from, to) {
  for (const img of app.doc.images) {
    const g = img.georef, R = roughMatrix(g.rough, img.width, img.height);
    const src = [[0, 0], [img.width, 0], [0, img.height], [img.width, img.height]];
    const A = fitAffine(src, src.map(([x, y]) => convert(apply(R, x, y), from, to)));
    if (A) g.rough = matrixToRough(A, img.width, img.height);
    for (const c of g.gcps) if (Number.isFinite(c.E)) [c.E, c.N] = convert([c.E, c.N], from, to);
  }
  for (const p of app.doc.points) if (!p.sourceImage && Number.isFinite(p.E)) [p.E, p.N] = convert([p.E, p.N], from, to);
  app.doc.epsg = to;
}

function applyZone(from, to) {
  const v = app.map.getView();
  const center = convert(v.getCenter(), from, to);
  app.map.setView(makeView(to, center, v.getResolution(), v.getRotation()));
  $('#zone').value = String(to);
  $('#st-crs').textContent = `${ZONES[to]} (EPSG:${to})`;
  buildLayers();
  applyLayerState();
  changed();
}
export function resetView(epsg, view) {
  app.map.setView(makeView(epsg, view?.center, view?.resolution, view?.rotation));
  $('#zone').value = String(epsg);
  $('#st-crs').textContent = `${ZONES[epsg]} (EPSG:${epsg})`;
  buildLayers();
  applyLayerState();
}

// Search: Geonorge addresses + place names, or a typed coordinate "E N" in the working CRS.
function initSearch() {
  const input = $('#search'), out = $('#search-results');
  let timer, seq = 0;
  const close = () => out.classList.remove('open');
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => run(input.value.trim()), 300);
  });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') { close(); input.blur(); }
    if (e.key === 'Enter') out.querySelector('button')?.click();
  });
  document.addEventListener('click', (e) => { if (!e.target.closest('.search')) close(); });
  async function run(q) {
    const my = ++seq;
    if (q.length < 2) return close();
    const coord = q.match(/^(-?\d+(?:[.,]\d+)?)[\s;,]+(-?\d+(?:[.,]\d+)?)$/);
    const items = [];
    if (coord) {
      let [a, b] = [num(coord[1]), num(coord[2])];
      if (a > 1e6 && b < 1e6) [a, b] = [b, a]; // N E order
      items.push({ label: `Koordinat Ø ${fmt(a, 1)} N ${fmt(b, 1)}`, sub: `EPSG:${app.doc.epsg}`, xy: [a, b], zoom: 0.5 });
    }
    const epsg = app.doc.epsg, enc = encodeURIComponent(q);
    const [adr, sted] = await Promise.allSettled([
      fetch(`https://ws.geonorge.no/adresser/v1/sok?sok=${enc}&fuzzy=true&treffPerSide=6&utkoordsys=${epsg}`).then((r) => r.json()),
      fetch(`https://ws.geonorge.no/stedsnavn/v1/navn?sok=${encodeURIComponent(q + '*')}&fuzzy=true&treffPerSide=6&utkoordsys=${epsg}`).then((r) => r.json()),
    ]);
    if (my !== seq) return;
    for (const a of adr.value?.adresser ?? []) {
      const p = a.representasjonspunkt;
      if (p) items.push({ label: a.adressetekst, sub: `${a.postnummer} ${a.poststed} · adresse · gnr/bnr ${a.gardsnummer}/${a.bruksnummer}`, xy: [p.lon, p.lat], zoom: 0.25 });
    }
    for (const n of sted.value?.navn ?? []) {
      const p = n.representasjonspunkt;
      if (p) items.push({ label: n.skrivemåte, sub: `${n.navneobjekttype} · ${n.kommuner?.map((k) => k.kommunenavn).join(', ') ?? ''}`, xy: [p.øst, p.nord], zoom: 2 });
    }
    if (adr.status === 'rejected' && sted.status === 'rejected' && !coord) items.push({ label: 'Søketjenesten svarer ikke', sub: 'ws.geonorge.no' });
    out.replaceChildren(...(items.length ? items : [{ label: 'Ingen treff' }]).map((it) => el('button', { onclick: () => {
      if (!it.xy) return;
      app.map.getView().animate({ center: it.xy, resolution: it.zoom, duration: 400 });
      close();
    } }, it.label, it.sub ? el('br') : null, it.sub ? el('small', {}, it.sub) : null)));
    out.classList.add('open');
  }
}
