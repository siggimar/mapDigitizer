# Borpunkt-digitalisering

A browser tool for digitizing borehole positions from old site-investigation maps. Import a scanned map or a report drawing (PDF/JPG/PNG/TIFF), place it on a modern Norwegian base map, click the borehole symbols, then export a coordinate list (CSV, Excel, GeoJSON, KOF, DXF). The work is saved in a `.bpdig` project file that opens complete on any other computer.

It is plain HTML/CSS/JavaScript (ES modules). There is no build step and no server-side code. All libraries are vendored in `lib/`, so nothing is fetched from a CDN at runtime. Only the map services and Geonorge APIs are online.

## Running it

Serve the folder with any static web server and open it in Chrome, Edge or Firefox (desktop):

```
python serve.py            # http://localhost:8000/   (recommended)
python -m http.server      # also works
```

`serve.py` is `http.server` with HTTP/1.1 keep-alive and no caching. On Windows, plain `python -m http.server` sometimes resets a connection when the browser loads many files at once. The page then fails to start with "proj4 is not defined"; reloading fixes it.

### Hosted on GitHub Pages

Every push to `main` publishes the site to **https://siggimar.github.io/mapDigitizer/** through `.github/workflows/deploy.yml`. There is no build: the workflow copies the app files as they are. The tool runs entirely in the browser, so imported maps and project files never leave the user's computer; GitHub only serves the static files. One-time setup: repository → Settings → Pages → Source: «GitHub Actions».

**Opening `index.html` directly (file://) does not work.** Browsers block ES modules, `fetch` of the config files, and the pdf.js/Tesseract workers on file:// URLs.

## Workflow

Help in the app is kept to one short line per part; hover over it (or over a mode button) for the details.

| Step | Where | How |
|---|---|---|
| Import | «Importer kart» or drag files onto the map | PDF (page picker, 150/200/300 DPI), JPG, PNG, BMP, WebP, TIFF (multi-page picker). A GeoTIFF with a CRS, or an image dropped together with its world file (`.jgw/.pgw/.tfw/.wld`), is placed automatically. |
| Crop/rotate | ✂ in the «Lag» tab (or tick it in the import dialog) | 90° steps and a crop rectangle, for example to drop the title block. Placement, control points and points follow. |
| Rough placement | **M** | Drag the map to move it, drag a corner to scale (Shift keeps the aspect ratio), drag the round handle to rotate (Shift snaps to 5°). The «Georeferering» tab has numeric fields and «Fra målestokk 1:N + DPI». |
| Control points | **G** | A split view opens: click a feature in the image (left), then the same feature in the map (right). You can also type its coordinates in EUREF89 UTM or NGO1948 axis I–VIII. Optional snapping to Matrikkel boundary points. Residuals (m) and RMS update live. Untick a point to use it as a check point. When the image is placed, **✓ Ferdig** in the split-view header closes it for that image (also while digitizing); **G** or «Åpne delt visning» brings it back. «Synlighet» sets the active image's opacity. |
| Digitize | **D** | Pick a method in the palette (or keys 1–9, 0) and click the centre of each borehole symbol, in the main map or in the split view. Alt+click on an existing point adds the active method to it. An ID proposal appears pre-filled: Enter confirms it, typing overwrites it. |
| Check | «Punkter» tab | Edit any cell inline, including Z, max depth, stop code and peat bottom. Sort (natural: B2 before B10) and filter, renumber («B1, B2…», or selected points in click order), find/replace. «Z fra DTM» fetches terrain heights, «Flytt fra merknad…» moves depths written in notes into fields, «Lim inn fra Excel…» pastes a table matched on ID. Non-blocking warnings (layer depths, missing Z, duplicate IDs) are listed and marked on the rows. |
| Details | Select one point | Two small tables: investigations (method, top, stop depth, stop code) and interpreted layers (from, to, material, certainty). Tab between cells, Enter for the next or a new row. |
| Quick entry | **B** | Opens a field at the first point missing the chosen value (default «Bunn myr»). Type the value, Enter saves and jumps to the next point missing it in natural ID order; an empty Enter skips, Esc stops. The value can also be Z, the stop depth of a method, or the bottom of a material. |
| Labels | «Lag» tab → Borpunkter | Choose what labels show (ID, Z, stop depth, peat bottom, rock level), white outline or box, font size, overlap removal. Drag a label aside with the mouse (saved). Red rings mark points missing the quick-entry value; the status bar counts «Z: 23/41 · Myr: 15/41». Optional colours by peat depth and a Z-vs-DTM deviation check. |
| Export | «Eksport» | Tables for import elsewhere (Excel or CSV, see below), CSV coordinate list (`;` and decimal comma by default), clipboard for Excel, GeoJSON (UTM or WGS84), KOF, DXF R12, and the georeferenced image as PNG + world file. |
| Save | Ctrl+S / Ctrl+Shift+S | A `.bpdig` project file. Chrome/Edge save in place. Firefox downloads a copy. |

Other keys: **H** pan, **Esc** cancel, **Delete** delete the selection, **arrow keys** nudge the selected point or control point by 1 screen pixel (Shift: 10), **L** loupe on/off, **Ctrl+Z / Ctrl+Y** undo/redo (every edit, including placement drags).

**Points live in image pixels.** A point digitized on an imported map stores `px, py` in that image, and its E/N are derived through the current transform. When you improve the georeferencing (add a control point, switch to projective, crop the image), every point on that map moves with it. Points clicked outside any image are stored as fixed E/N.

Transforms: 1 control point shifts the rough placement, 2 give a similarity (Helmert) transform, 3 or more a least-squares affine. Projective (4 or more points) can be chosen for photographed or perspective-distorted maps.

## Map layers: `config/layers.json`

Every service is defined in this file, so you can add or fix a URL without touching the code. On startup the app fetches GetCapabilities for each service. If a service fails, or a layer name is missing, a yellow warning bar shows the service and its URL.

```json
{
  "base": [{
    "id": "topo", "title": "Topografisk (Kartverket)", "type": "wmts",
    "capabilities": "https://cache.kartverket.no/v1/wmts/1.0.0/WMTSCapabilities.xml",
    "fallbackCapabilities": "https://cache.kartverket.no/v1/service?service=WMTS&request=GetCapabilities",
    "layer": "topo",
    "matrixSet": {"25832": "utm32n", "25833": "utm33n", "25835": "utm35n"},
    "attribution": "© Kartverket", "default": true
  }],
  "overlays": [{
    "id": "ok", "title": "Økonomisk kartverk", "type": "wms",
    "url": "https://wms.nibio.no/cgi-bin/ok_raster",
    "layers": {"25832": "ok_raster_data_32", "25833": "ok_raster_data_33", "25835": "ok_raster_data_35"},
    "opacity": 0.8
  }]
}
```

- `type`: `wmts` (read from its capabilities document) or `wms` (WMS 1.3.0, transparent PNG in the working CRS).
- `layer`, `layers` and `matrixSet` can be a plain value or an object keyed by EPSG code; the entry for the active UTM zone is used.
- `token` / `tokenRequired`: for services that need a token (appended as `&token=`). Without a token the layer is shown disabled with its `note`.
- `snapWfs`: the WFS used for boundary-point snapping.

The view uses the selected UTM zone (EPSG:25832/25833/25835), so Kartverket's UTM tile sets are shown without resampling. Switching zones converts every stored coordinate; pixel positions are not touched.

### Service check (2026-12-08)

| Layer | Status |
|---|---|
| Kartverket topo, topograatone, toporaster (WMTS, utm32n/33n/35n) | ✅ Capabilities, tiles and CORS OK. The KVP fallback URL also works. |
| Norge i bilder WMTS `tilecache.norgeibilder.no` | ❌ Answers `Token Required` (code 499). Kept in the list, disabled, with `"token": ""`. |
| Norge i bilder WMS `wms.geonorge.no/skwms1/wms.nib` | ❌ Restricted to authorised IP addresses. Not used. |
| Matrikkelkart WMS: `eiendomsgrense, grensepunkt, teig` | ✅ There is no layer named `matrikkelnummer`; the parcel numbers are layer `teig` («Matrikkelnummer – Teig»). |
| NIBIO `ok_raster_data_32/33/35` | ✅ The layer for the active zone is used. |
| NADAG (NGU) `https://geo.ngu.no/geoserver/nadag/ows`, layer `GBU_metode` | ✅ Open, CORS. Shows boreholes from about 1:15 000. |
| Matrikkel WFS `wfs.matrikkelen-eiendomskart-teig`, `app:Teiggrensepunkt` (snapping) | ✅ WFS 2.0, GML 3.2. GetCapabilities without `version` gives HTTP 500, so the app always sends `version=2.0.0`. |
| Geonorge `adresser/v1/sok` and `stedsnavn/v1/navn` | ✅ (`stedsnavn/v1/sok` does not exist; `/navn` is the search endpoint.) |
| Kartverket `hoydedata/v1/datakilder/dtm1/punkt` (`punkter=[[E,N],…]`, at most 50 per request, CORS `*`) | ✅ (2026-12-09). `/punkt` returns the «best available» height (lake level, sea depth), so the app asks `dtm1` (bare-ground DTM) directly; `dom1` would include roofs and trees. |

**To get aerial photos:** get a token from Norge i bilder (https://services.norgeibilder.no/token, requires a Norge digitalt agreement). Put it in `"token"` for the `nib` entry and fill in `"layer"` from that service's capabilities.

## Borehole methods: `config/methods.json`

```json
[{"id": "TOT", "name": "Totalsondering", "symbol": "symbols/tot.svg", "order": 1},
 {"id": "PRV", "name": "Prøveserie", "symbol": "symbols/prv.svg", "order": 9, "slot": "above"},
 {"id": "POR", "name": "Poretrykksmåler", "symbol": "symbols/por.svg", "order": 20, "slot": "below"}]
```

- `id` is the method code used in exports and as the DXF layer name. `name` is shown in the UI.
- `order` sets which method is the primary symbol (lowest number), drawn on the coordinate; the others stack above it. `slot: "above"/"below"` reserves the tile directly above or below the primary (sample series above, piezometer below), as in GeoFeLa.
- **Symbol files:** an SVG with a path `id="symbol"` is drawn as a crisp vector at any size, in the GeoFeLa format: a 24×24 viewBox, a `#boundary` rect as a drawing aid (not drawn) and a black `#symbol` path. Any other image (PNG, or an SVG without `#symbol`) is drawn as a bitmap.
- The symbols are copied from GeoFeLa (`static/symbols/methods`). `symbols/ann.svg` («Annet») is a placeholder; replace it with the real symbol.
- The tile behind each symbol is yellow (not verified) or green (verified). The colours are the CSS variables `--tile-unverified` and `--tile-verified` in `css/app.css`, and the tiles can be turned off in the «Lag» tab.

## Stop codes and materials: `config/stopcodes.json`, `config/materials.json`

```json
[{"code": "PB", "name": "Påvist berg", "rock": true}, {"code": "FG", "name": "Fast grunn"}]
[{"code": "MYR", "name": "Myr/torv", "color": "#7c4a1e", "role": "peat"}, {"code": "BER", "name": "Berg", "color": "#be185d", "role": "rock"}]
```

Names, codes and colours can be edited. The flags carry the definitions used across the app: **bunn myr** is the largest to-depth of layers with the `peat` material; **bergkote** is Z minus the top of the `rock` layer, or else Z minus the deepest stop depth whose stop code has `"rock": true`. **Maks dybde / stoppkode** come from the investigation with the largest stop depth. **Kote** is Z minus a depth (only where Z is known). The codes are this app's own; they are not NADAG or Field Manager codes.

## Project file `*.bpdig`

A zip file:

```
project.json                 schema version, app version, name, the document
files/<fileId>/<name>        each imported original (PDF, TIFF, JPG …), unchanged
```

`project.json`:

```js
{ "format": "bpdig", "schemaVersion": 2, "appVersion": "1.1.0", "savedAt": "…", "name": "…",
  "doc": {
    "epsg": 25833,
    "files":  [{ "id", "name", "type", "size" }],
    "images": [{ "id", "fileId", "name", "page", "dpi", "ops": [{"rot":90},{"crop":[x,y,w,h]}],
                 "width", "height", "visible", "opacity", "locked", "splitDone",   // splitDone: optional, split view closed with «Ferdig»
                 "georef": { "rough": {"cx","cy","sx","sy","rot"}, "method": "auto|helmert|affine|projective",
                             "gcps": [{ "px","py","E","N","on","input" }], "source" } }],
    "points": [{ "uid", "id", "methods": [], "px", "py", "sourceImage", "E", "N", "Z", "zSource", "zDataset", "zDtm",
                 "surveys": [{ "method", "top", "depth", "stop" }],            // one investigation per method, depths in m below ground
                 "strata": [{ "from", "to", "material", "certainty" }],        // interpreted layers (Sikker/Antatt/Usikker)
                 "labelOffset": [dx, dy],                                      // label dragged aside, screen px
                 "verified", "note", "idSuggestion" }],
    "settings": { … }, "layers": { "base", "overlays" }, "view": { "center", "resolution", "rotation" } } }
```

On open, each image is decoded again from its original file (same page, same DPI, same crop/rotate steps), so pixel coordinates match exactly. `E/N` in `points` are derived values, stored for convenience. Older files are upgraded by the `MIGRATIONS` table in `js/project.js`, keyed by `schemaVersion`, both when a file is opened and when an autosaved session is restored. Version 1 → 2 adds an empty investigation per method and an empty layer list, keeps every note as it is, and then offers «Flytt fra merknad?»: each number found in the notes, with a guessed target field (bunn myr, a method's stop depth or Z). Nothing is moved until you tick rows and press «Flytt valgte»; the move can be undone.

The session is also autosaved to the browser's IndexedDB on every change (debounced) and every 30 s. On startup the app offers «Gjenopprett siste økt?». Recent projects are listed in the «Fil» menu (Chrome/Edge only, because Firefox cannot keep file handles).

## Export formats

- **Tables (Excel / CSV)**: «Excel (.xlsx)…», «Tabeller som CSV…» and «Flat liste…» in the export menu. Sheets/files:
  - `Borehull`: ID, Ø (E), N, Z, Z-kilde, EPSG, Merknad
  - `Undersøkelser`: Borehull-ID, Metodekode, Metode, Dybde topp, Stoppdybde, Stoppkode (one row per method)
  - `Tolkede lag`: Borehull-ID, Fra, Til, Materialkode, Materiale, Sikkerhet, Kote topp, Kote bunn
  - `Flat liste`: one row per borehole with all method codes joined (`TOT+PRV`), max depth, stop code and peat bottom

  CSV files use `;`, decimal comma, UTF-8 with BOM (so Excel shows æøå) and CRLF; several tables are zipped. Rows are in natural ID order. Excel is written with SheetJS (`lib/sheetjs`, loaded on first use); numbers are stored as numbers with the template's number of decimals.
- Every export first lists validation warnings (layer depths, missing Z, duplicate IDs) and asks before going on.

- **CSV**: first line `# Koordinatsystem: EUREF89 UTM33 (EPSG:25833)`, then `ID;Metoder;Ø (E);N;Z;Z-kilde;EPSG;Kildebilde;Verifisert;Merknad`. UTF-8 with BOM, CRLF. Methods are joined with `+`.
- **Clipboard**: the same columns, tab-separated.
- **GeoJSON**: coordinates in the working UTM zone with a `crs` member, or WGS84 (RFC 7946). Properties include `maksDybde`, `stoppkode`, `bunnMyr`, `bergkote`, `undersokelser` (method, top, stop depth, stop code) and `lag` (from, to, material, certainty).
- **KOF**: one `05` record per point. Cols 2–3 `05`, 5–14 point name, 16–23 code (method codes), 25–36 X (north) `F12.3`, 38–48 Y (east) `F11.3`, 50–57 Z `F8.3` (blank if unknown). A `-05 …` template line comes first. Latin-1, CRLF.
- **DXF R12** (AC1009): a POINT and a TEXT label per borehole, on a layer named after the primary method, plus a second, smaller TEXT line with stop depth and peat bottom (`d 12,3 myr 1,8`, each optional). Text height can be set in the export dialog.
- **Georeferenced image**: a zip with a north-up PNG at the image's own resolution, a world file (`.pgw`) and an ESRI `.prj`.

### Slik importerer du

1. Velg **Eksport → Excel (.xlsx)…** (eller **Tabeller som CSV…**). Velg mal, format og hvilke tabeller som skal være med.
2. Excel-filen har ett ark per tabell. CSV-filene åpnes riktig i norsk Excel ved dobbeltklikk (semikolon, desimalkomma, æøå).
3. Importer arkene/filene i mottakersystemet og koble kolonnene der. Borehull-ID binder de tre tabellene sammen; dybder er meter under terreng.

**Lage en mal** (f.eks. én for Field Manager og én for NADAG WebReg): i eksportdialogen trykker du **Ny mal…**. Gi malen et navn, velg desimaltegn og antall desimaler (standard 2), og for hver tabell: kryss av kolonnene som skal være med, skriv nytt kolonnenavn og flytt dem med ▲▼. **Lagre mal**. Malen lagres i prosjektfilen og i nettleseren, og kan velges, redigeres eller slettes ved neste eksport. Formatene til Field Manager og NADAG er ikke lagt inn ennå; maler for dem lages når importmalene foreligger.

## Tests

- `tests/georef.test.html`: open it in the browser (served). It fits Helmert, affine and projective transforms to points generated from known transforms, with and without noise, and checks the fitted parameters and residuals (24 checks).
- `tests/e2e-workflow.js`: the full workflow in headless Chrome, driven through the UI with real mouse clicks (42 checks). It covers:
  - import of a scanned/rotated PNG and a vector PDF
  - control points by clicking, and typed in UTM and NGO
  - rough-placement handles
  - «Ferdig» closing the split view and G reopening it; the opacity slider as one undo step
  - digitizing with OCR and PDF-text ID proposals
  - every export format, checked against the truth to within 0.5 m
  - save, reload/restore and reopen, checked to be identical
  - zone switching, crop/rotate, GeoTIFF in another zone, world file, snapping, DTM and search

  Run it with:

  ```
  npm install --no-save playwright-core
  node tests/e2e-workflow.js
  ```

  No web server is needed: `tests/harness.js` serves the repo to the browser through Playwright routing at `https://bpdig.test/` (no open port). It also runs against the live site: `node tests/e2e-workflow.js https://siggimar.github.io/mapDigitizer/`. The unit tests are at https://siggimar.github.io/mapDigitizer/tests/georef.test.html.
- `tests/e2e-boreholes.js`: borehole data (`node tests/e2e-boreholes.js`): an old schema-1 project is migrated (nothing lost, note proposals shown), 10 peat depths by keyboard in quick mode (natural ID order), detail panel and table editing, a paste from Excel with an unknown ID and an overwrite, labels on the map, every export read back (values, decimal format, æøå), and DTM heights from Kartverket.

  Set `CHROME=<path to chrome.exe>` if Chrome is not in the default location.
- `tests/make-testmap.js` generates the synthetic map `tests/data/testkart.pdf`: 1:2000, UTM33 grid crosses every 100 m, boreholes B1–B8 at known coordinates (`truth.json`). The e2e test makes the scanned PNG version from it. Outputs and screenshots go to `tests/data/out/`.

Last run (2026-12-09): 42/42 workflow checks and 68/68 borehole checks passed (24/24 unit tests on 2026-12-08). Largest position error: 0.011 m on the scanned raster and 0.002 m on the vector PDF. OCR proposed the right ID for 8 of 8 boreholes on the synthetic scan.

## Known limitations

- **NGO1948 → EUREF89** uses proj4 with a single 7-parameter datum shift (`+towgs84=278.3,93,474.5,7.889,0.05,-6.61,6.21`). Expect errors of roughly 1 m or more, varying across the country. Use typed NGO coordinates as control points with that in mind, and check the residuals.
- **OCR** (Tesseract, English model, letters and digits) works on clean, horizontal labels. It struggles with handwriting, rotated text, labels touching lines, and poor scans. Every proposal must be confirmed. Prefer the PDF text layer when the drawing is a vector PDF.
- Proposals from PDF text and OCR pick the nearest token matching the ID pattern within the search radius (default 30 pt on paper). Tokens without the ID prefix count as three times further away, so a depth note such as "12,5" next to the symbol is not picked over "B4".
- World files carry no CRS; they are assumed to be in the working zone (with a warning). A GeoTIFF in a CRS that proj4 does not know falls back to the working CRS (with a warning).
- Rough placement is rotation plus a scale in each image axis, with no shear. GeoTIFFs and world files with shear terms are approximated, and control points override the rough placement.
- Very large PDF pages are rendered at a lower DPI to stay under about 120 megapixels.
- Norge i bilder needs a token (see above). The tile and WMS services are used directly from the browser, so corporate proxies that block them will show the warning bar.
- The DTM height comes from Kartverket's terrain model (`dtm1`, NN2000, bare ground) and is marked `zSource = "terreng (DTM)"`. It is the ground surface today, not necessarily the height at the time of the investigation. The value is always kept in `zDtm`; an existing Z is only replaced after confirmation. Points outside DTM coverage (sea, some lakes) get no value.

## Libraries (in `lib/`, versions in `lib/VERSIONS.txt`)

OpenLayers 10.11.0 · proj4js 2.23.0 · pdf.js 4.10.38 · UTIF.js 3.1.0 (+ pako 2.2.0) · JSZip 3.10.2 · Tesseract.js 5.1.1 (+ core 5.1.1 and the `eng` model, loaded only when OCR is first used) · SheetJS CE 0.20.3 (`xlsx.mini.min.js` from cdn.sheetjs.com, loaded on the first Excel export).

## Code layout

```
index.html, css/app.css
js/main.js      bootstrap, tool modes, menus, keyboard shortcuts
js/state.js     shared state, event bus, undo/redo, CRS definitions, DOM helpers
js/layers.js    map, base/overlay layers from layers.json, service checks, «Lag» panel, UTM zone switch, search
js/importer.js  PDF / raster / (Geo)TIFF / world-file import, page picker, crop/rotate, rebuilding on open
js/georef.js    transform maths only (Helmert, affine, projective, residuals); no DOM, used by the unit test
js/gcp.js       «Georeferering» panel: numeric rough placement, split view, control points, snapping
js/overlay.js   drawing transformed images (canvas layer, triangle mesh for projective), rough-placement handles
js/digitize.js  method palette and symbols, points layer, placing/dragging/nudging, loupe, ID prompt
js/ocr.js       ID proposals: PDF text, Tesseract OCR (lazy), auto-increment, batch review
js/table.js     point list, Z from DTM
js/borehole.js  borehole data: investigations, layers, derived values (bunn myr, maks dybde, bergkote), fields, validation, note parsing
js/details.js   detail panel for one point (investigations and layers)
js/quick.js     quick entry (B)
js/paste.js     paste from Excel, matched on ID
js/notes.js     «Flytt fra merknad?»
js/labels.js    map labels, missing-value rings, peat colours, DTM deviation, status counters
js/tables.js    table export (Excel/CSV), templates, validation warnings before export
js/export.js    CSV, clipboard, GeoJSON, KOF, DXF, georeferenced PNG
js/project.js   .bpdig save/open, IndexedDB autosave, recent projects
```
