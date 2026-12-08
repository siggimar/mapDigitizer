// Imported maps drawn on the map through their transform, plus rough placement (move/rotate/scale handles).
import { app, on, emit, beginEdit, endEdit, refresh, transformOf, imageById, toast } from './state.js';
import { apply, mul, invert } from './georef.js';

let imageLayer, handleLayer;
const HANDLE = 7;

// ol transform [a,b,c,d,e,f] (map -> CSS px) times pixel ratio, as a 3x3 matrix.
export const screenMatrix = (fs, ratio = fs.pixelRatio) => {
  const t = fs.coordinateToPixelTransform;
  return [t[0] * ratio, t[2] * ratio, t[4] * ratio, t[1] * ratio, t[3] * ratio, t[5] * ratio, 0, 0, 1];
};

// Draw a raster with a pixel -> canvas matrix: one setTransform when affine, a triangle mesh when projective.
export function drawRaster(ctx, canvas, P, alpha = 1) {
  ctx.save();
  ctx.globalAlpha = alpha;
  ctx.imageSmoothingQuality = 'high';
  if (Math.abs(P[6]) < 1e-15 && Math.abs(P[7]) < 1e-15) {
    const w = P[8];
    ctx.setTransform(P[0] / w, P[3] / w, P[1] / w, P[4] / w, P[2] / w, P[5] / w);
    ctx.drawImage(canvas, 0, 0);
  } else {
    const n = 12, W = canvas.width, H = canvas.height;
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x0 = (i * W) / n, x1 = ((i + 1) * W) / n, y0 = (j * H) / n, y1 = ((j + 1) * H) / n;
      tri(ctx, canvas, P, [[x0, y0], [x1, y0], [x1, y1]]);
      tri(ctx, canvas, P, [[x0, y0], [x1, y1], [x0, y1]]);
    }
  }
  ctx.restore();
}

function tri(ctx, canvas, P, s) {
  const d = s.map(([x, y]) => apply(P, x, y));
  const cx = (d[0][0] + d[1][0] + d[2][0]) / 3, cy = (d[0][1] + d[1][1] + d[2][1]) / 3;
  const grow = (p) => { const dx = p[0] - cx, dy = p[1] - cy, l = Math.hypot(dx, dy) || 1; return [p[0] + (dx / l) * 0.7, p[1] + (dy / l) * 0.7]; };
  // Affine map from source triangle to destination triangle.
  const [[x0, y0], [x1, y1], [x2, y2]] = s, [[u0, v0], [u1, v1], [u2, v2]] = d;
  const den = x0 * (y1 - y2) + x1 * (y2 - y0) + x2 * (y0 - y1);
  if (!den) return;
  const a = (u0 * (y1 - y2) + u1 * (y2 - y0) + u2 * (y0 - y1)) / den, c = (u0 * (x2 - x1) + u1 * (x0 - x2) + u2 * (x1 - x0)) / den;
  const e = (u0 * (x1 * y2 - x2 * y1) + u1 * (x2 * y0 - x0 * y2) + u2 * (x0 * y1 - x1 * y0)) / den;
  const b = (v0 * (y1 - y2) + v1 * (y2 - y0) + v2 * (y0 - y1)) / den, dd = (v0 * (x2 - x1) + v1 * (x0 - x2) + v2 * (x1 - x0)) / den;
  const f = (v0 * (x1 * y2 - x2 * y1) + v1 * (x2 * y0 - x0 * y2) + v2 * (x0 * y1 - x1 * y0)) / den;
  ctx.save();
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.beginPath();
  d.map(grow).forEach(([x, y], k) => (k ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.clip();
  ctx.setTransform(a, b, c, dd, e, f);
  ctx.drawImage(canvas, 0, 0);
  ctx.restore();
}

// Draw all visible imported maps with a map -> canvas matrix S.
export function drawImages(ctx, S, only = null) {
  for (const img of app.doc.images) {
    const r = app.rasters.get(img.id);
    if (!img.visible || !r || (only && only !== img.id)) continue;
    drawRaster(ctx, r.canvas, mul(S, transformOf(img).M), img.opacity);
  }
}

function canvasLayer(zIndex, className, draw) {
  const canvas = document.createElement('canvas');
  Object.assign(canvas.style, { position: 'absolute', left: 0, top: 0, width: '100%', height: '100%' });
  canvas.setAttribute('data-loupe', className);
  return new ol.layer.Layer({
    zIndex, className,
    render(fs) {
      const [w, h] = fs.size, r = fs.pixelRatio;
      if (canvas.width !== Math.round(w * r) || canvas.height !== Math.round(h * r)) { canvas.width = Math.round(w * r); canvas.height = Math.round(h * r); }
      const ctx = canvas.getContext('2d');
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      draw(ctx, fs);
      return canvas;
    },
  });
}
export { canvasLayer };

export function initOverlay() {
  imageLayer = canvasLayer(10, 'img-layer', (ctx, fs) => drawImages(ctx, screenMatrix(fs)));
  handleLayer = canvasLayer(40, 'handle-layer', drawHandles);
  app.map.addLayer(imageLayer);
  app.map.addLayer(handleLayer);
  app.map.addInteraction(new ol.interaction.Pointer({ handleDownEvent: down, handleDragEvent: drag, handleUpEvent: up, handleMoveEvent: hover }));
  on('render', () => { imageLayer.changed(); handleLayer.changed(); });
}
export const imageLayerRef = () => imageLayer;

// Topmost visible image under a map coordinate (the active image first).
export function imageAt([E, N]) {
  const order = [...app.doc.images].reverse().sort((a, b) => (b.id === app.activeImage) - (a.id === app.activeImage));
  for (const img of order) {
    if (!img.visible || !app.rasters.has(img.id)) continue;
    const t = transformOf(img);
    if (!t.Mi) continue;
    const [px, py] = apply(t.Mi, E, N);
    if (px >= 0 && py >= 0 && px <= img.width && py <= img.height) return { img, px, py };
  }
  return null;
}

// Fit a new image into the current view, north up; zoomed far out, assume 1:1000 at the image DPI instead.
export function initialPlacement(img) {
  const v = app.map.getView(), size = app.map.getSize() ?? [1000, 800], res = v.getResolution();
  let s = Math.min((size[0] * 0.7 * res) / img.width, (size[1] * 0.7 * res) / img.height);
  if (res > 5) s = (1000 * 0.0254) / (img.dpi || 200);
  const [cx, cy] = v.getCenter();
  img.georef.rough = { cx, cy, sx: s, sy: s, rot: (-v.getRotation() * 180) / Math.PI };
}

// ---- Rough placement handles ----
const corners = (img) => [[0, 0], [img.width, 0], [img.width, img.height], [0, img.height]];

function placeable() {
  const img = imageById(app.activeImage);
  if (app.mode !== 'place' || !img || !img.visible) return null;
  return img;
}

function geometry(img) {
  const t = transformOf(img), map = app.map;
  const world = corners(img).map(([x, y]) => apply(t.M, x, y));
  const px = world.map((c) => map.getPixelFromCoordinate(c));
  const top = [(px[0][0] + px[1][0]) / 2, (px[0][1] + px[1][1]) / 2];
  const bottom = [(px[2][0] + px[3][0]) / 2, (px[2][1] + px[3][1]) / 2];
  const dx = top[0] - bottom[0], dy = top[1] - bottom[1], l = Math.hypot(dx, dy) || 1;
  const rotHandle = [top[0] + (dx / l) * 32, top[1] + (dy / l) * 32];
  return { world, px, top, rotHandle };
}

function drawHandles(ctx, fs) {
  const img = placeable();
  if (!img) return;
  const r = fs.pixelRatio, g = geometry(img), editable = !img.locked && ['rough', 'shift'].includes(transformOf(img).type);
  ctx.scale(r, r);
  ctx.lineWidth = 2;
  ctx.strokeStyle = editable ? '#1d4ed8' : '#6b7280';
  ctx.setLineDash(editable ? [] : [6, 4]);
  ctx.beginPath();
  g.px.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.closePath();
  ctx.stroke();
  ctx.setLineDash([]);
  if (!editable) return;
  ctx.beginPath();
  ctx.moveTo(...g.top);
  ctx.lineTo(...g.rotHandle);
  ctx.stroke();
  ctx.fillStyle = '#fff';
  for (const [x, y] of g.px) { ctx.fillRect(x - HANDLE, y - HANDLE, HANDLE * 2, HANDLE * 2); ctx.strokeRect(x - HANDLE, y - HANDLE, HANDLE * 2, HANDLE * 2); }
  ctx.beginPath();
  ctx.arc(...g.rotHandle, HANDLE, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
}

let dragState = null;

function hitHandle(img, pixel) {
  const g = geometry(img), near = (p) => Math.hypot(p[0] - pixel[0], p[1] - pixel[1]) <= HANDLE + 3;
  if (near(g.rotHandle)) return { kind: 'rotate' };
  const k = g.px.findIndex(near);
  if (k >= 0) return { kind: 'scale', k };
  const t = transformOf(img), [px, py] = apply(t.Mi, ...app.map.getCoordinateFromPixel(pixel));
  if (px >= 0 && py >= 0 && px <= img.width && py <= img.height) return { kind: 'move' };
  return null;
}

function down(e) {
  if (app.mode !== 'place') return false;
  let img = placeable();
  let hit = img && hitHandle(img, e.pixel);
  if (!hit) {
    const other = imageAt(e.coordinate);
    if (!other) return false;
    if (other.img.id !== app.activeImage) { emit('set-active-image', other.img.id); img = other.img; hit = { kind: 'move' }; }
    else return false;
  }
  if (img.locked) { toast('Kartet er låst. Lås opp i Lag-fanen for å flytte det.', 'warn'); return false; }
  const type = transformOf(img).type;
  if (!['rough', 'shift'].includes(type)) { toast('Kartet er plassert med kontrollpunkter. Slett/slå av punktene for å grovplassere.', 'warn'); return false; }
  const ro = { ...img.georef.rough }, r = (ro.rot * Math.PI) / 180;
  const ux = [Math.cos(r), Math.sin(r)], uy = [Math.sin(r), -Math.cos(r)]; // image +x and +y (down) in map units
  dragState = { img, hit, start: e.coordinate, ro, ux, uy, before: beginEdit() };
  if (hit.kind === 'scale') {
    const c = corners(img), k = hit.k, a = c[(k + 2) % 4];
    dragState.anchor = apply(transformOf(img).M, ...a);
    dragState.dpx = [c[k][0] - a[0], c[k][1] - a[1]];
  }
  return true;
}

function drag(e) {
  const s = dragState;
  if (!s) return;
  const g = s.img.georef.rough, [E, N] = e.coordinate;
  if (s.hit.kind === 'move') {
    g.cx = s.ro.cx + E - s.start[0];
    g.cy = s.ro.cy + N - s.start[1];
  } else if (s.hit.kind === 'rotate') {
    const a0 = Math.atan2(s.start[1] - s.ro.cy, s.start[0] - s.ro.cx), a1 = Math.atan2(N - s.ro.cy, E - s.ro.cx);
    let rot = s.ro.rot + ((a1 - a0) * 180) / Math.PI;
    if (e.originalEvent.shiftKey) rot = Math.round(rot / 5) * 5;
    g.rot = ((rot + 540) % 360) - 180;
  } else {
    const v = [E - s.anchor[0], N - s.anchor[1]], [dx, dy] = s.dpx;
    const dot = (a, b) => a[0] * b[0] + a[1] * b[1];
    let sx = dot(v, s.ux) / dx, sy = dot(v, s.uy) / dy;
    if (e.originalEvent.shiftKey) {
      const D = [s.ro.sx * dx * s.ux[0] + s.ro.sy * dy * s.uy[0], s.ro.sx * dx * s.ux[1] + s.ro.sy * dy * s.uy[1]];
      const t = dot(v, D) / dot(D, D);
      sx = s.ro.sx * t; sy = s.ro.sy * t;
    }
    sx = Math.max(sx, 1e-6); sy = Math.max(sy, 1e-6);
    g.sx = sx; g.sy = sy;
    g.cx = s.anchor[0] + (sx * dx * s.ux[0] + sy * dy * s.uy[0]) / 2;
    g.cy = s.anchor[1] + (sx * dx * s.ux[1] + sy * dy * s.uy[1]) / 2;
  }
  refresh();
  emit('rough-changed');
}

function up() {
  if (!dragState) return false;
  endEdit(dragState.before);
  dragState = null;
  return false;
}

function hover(e) {
  if (app.mode !== 'place') return;
  const img = placeable(), hit = img && !img.locked && hitHandle(img, e.pixel);
  app.map.getTargetElement().style.cursor = !hit ? '' : hit.kind === 'move' ? 'move' : hit.kind === 'rotate' ? 'grab' : 'nwse-resize';
}

// Matrix that maps image pixels to the map, for callers outside (export).
export const pixelToMapMatrix = (img) => transformOf(img).M;
export const mapToPixelMatrix = (img) => invert(transformOf(img).M);
