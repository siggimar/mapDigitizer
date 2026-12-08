// Pure transform maths: image pixel (px, py; y down) -> map (E, N). Matrices are flat 3x3, row-major. No DOM.

export const MIN_POINTS = { shift: 1, helmert: 2, affine: 3, projective: 4 };

export function apply(M, x, y) {
  const w = M[6] * x + M[7] * y + M[8];
  return [(M[0] * x + M[1] * y + M[2]) / w, (M[3] * x + M[4] * y + M[5]) / w];
}

export function mul(A, B) {
  const C = new Array(9).fill(0);
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) C[i * 3 + j] += A[i * 3 + k] * B[k * 3 + j];
  return C;
}

export function invert(M) {
  const [a, b, c, d, e, f, g, h, i] = M;
  const A = e * i - f * h, B = -(d * i - f * g), C = d * h - e * g;
  const det = a * A + b * B + c * C;
  if (!det) return null;
  return [A, -(b * i - c * h), b * f - c * e, B, a * i - c * g, -(a * f - c * d), C, -(a * h - b * g), a * e - b * d].map((v) => v / det);
}

// Gaussian elimination with partial pivoting; returns null if singular.
export function solve(A, b) {
  const n = b.length, M = A.map((r, i) => [...r, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    if (Math.abs(M[p][c]) < 1e-12) return null;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) {
      if (r === c) continue;
      const k = M[r][c] / M[c][c];
      for (let j = c; j <= n; j++) M[r][j] -= k * M[c][j];
    }
  }
  return M.map((r, i) => r[n] / r[i]);
}

function lsq(rows, rhs) {
  const n = rows[0].length, AtA = [...Array(n)].map(() => new Array(n).fill(0)), Atb = new Array(n).fill(0);
  rows.forEach((r, k) => {
    for (let i = 0; i < n; i++) {
      Atb[i] += r[i] * rhs[k];
      for (let j = 0; j < n; j++) AtA[i][j] += r[i] * r[j];
    }
  });
  return solve(AtA, Atb);
}

// Centroid shift + scale to mean distance sqrt(2), for numerically stable fits with UTM-size numbers.
function normaliser(pts) {
  const mx = pts.reduce((s, p) => s + p[0], 0) / pts.length, my = pts.reduce((s, p) => s + p[1], 0) / pts.length;
  const d = pts.reduce((s, p) => s + Math.hypot(p[0] - mx, p[1] - my), 0) / pts.length;
  const s = d > 0 ? Math.SQRT2 / d : 1;
  return { T: [s, 0, -s * mx, 0, s, -s * my, 0, 0, 1], Ti: [1 / s, 0, mx, 0, 1 / s, my, 0, 0, 1], f: (p) => [(p[0] - mx) * s, (p[1] - my) * s] };
}

// Fit in normalised space, return the matrix in real coordinates.
function fitNormalised(src, dst, fitter) {
  const ns = normaliser(src), nd = normaliser(dst);
  const M = fitter(src.map(ns.f), dst.map(nd.f));
  return M && mul(nd.Ti, mul(M, ns.T));
}

// Similarity (shift, rotation, uniform scale) with the y-flip between image and map built in.
export function fitHelmert(src, dst) {
  return fitNormalised(src, dst, (s, d) => {
    const rows = [], rhs = [];
    s.forEach(([x, y], i) => {
      rows.push([x, y, 1, 0], [-y, x, 0, 1]);
      rhs.push(d[i][0], d[i][1]);
    });
    const p = lsq(rows, rhs);
    return p && [p[0], p[1], p[2], p[1], -p[0], p[3], 0, 0, 1];
  });
}

export function fitAffine(src, dst) {
  return fitNormalised(src, dst, (s, d) => {
    const rows = s.map(([x, y]) => [x, y, 1]);
    const pe = lsq(rows, d.map((p) => p[0])), pn = lsq(rows, d.map((p) => p[1]));
    return pe && pn && [...pe, ...pn, 0, 0, 1];
  });
}

export function fitProjective(src, dst) {
  return fitNormalised(src, dst, (s, d) => {
    const rows = [], rhs = [];
    s.forEach(([x, y], i) => {
      const [E, N] = d[i];
      rows.push([x, y, 1, 0, 0, 0, -E * x, -E * y], [0, 0, 0, x, y, 1, -N * x, -N * y]);
      rhs.push(E, N);
    });
    let p = lsq(rows, rhs);
    // Gauss-Newton on the geometric error, starting from the algebraic (DLT) solution.
    for (let it = 0; p && it < 10; it++) {
      const J = [], r = [];
      s.forEach(([x, y], i) => {
        const w = p[6] * x + p[7] * y + 1, E = (p[0] * x + p[1] * y + p[2]) / w, N = (p[3] * x + p[4] * y + p[5]) / w;
        J.push([x / w, y / w, 1 / w, 0, 0, 0, (-E * x) / w, (-E * y) / w], [0, 0, 0, x / w, y / w, 1 / w, (-N * x) / w, (-N * y) / w]);
        r.push(d[i][0] - E, d[i][1] - N);
      });
      const dp = lsq(J, r);
      if (!dp) break;
      p = p.map((v, k) => v + dp[k]);
      if (Math.max(...dp.map(Math.abs)) < 1e-12) break;
    }
    return p && [...p, 1];
  });
}

// Rough placement {cx, cy, sx, sy, rot (deg, ccw)} about the image centre -> matrix, and back.
export function roughMatrix({ cx, cy, sx, sy, rot }, w, h) {
  const r = (rot * Math.PI) / 180, c = Math.cos(r), s = Math.sin(r);
  return [c * sx, s * sy, cx - (c * sx * w) / 2 - (s * sy * h) / 2, s * sx, -c * sy, cy - (s * sx * w) / 2 + (c * sy * h) / 2, 0, 0, 1];
}

export function matrixToRough(M, w, h) {
  const [a, b, c, d, e, f] = M;
  return { cx: (a * w) / 2 + (b * h) / 2 + c, cy: (d * w) / 2 + (e * h) / 2 + f, sx: Math.hypot(a, d), sy: Math.hypot(b, e), rot: (Math.atan2(d, a) * 180) / Math.PI };
}

// Current transform of an image: control points if there are enough, else the rough placement (shifted by one point).
export function solveImage(geo, w, h) {
  const rough = roughMatrix(geo.rough, w, h);
  const on = geo.gcps.filter((g) => g.on && Number.isFinite(g.E) && Number.isFinite(g.N));
  const n = on.length;
  let type = geo.method && geo.method !== 'auto' ? geo.method : n >= 3 ? 'affine' : n === 2 ? 'helmert' : n === 1 ? 'shift' : 'rough';
  const order = ['projective', 'affine', 'helmert', 'shift', 'rough'];
  while (type !== 'rough' && n < MIN_POINTS[type]) type = order[order.indexOf(type) + 1];
  const src = on.map((g) => [g.px, g.py]), dst = on.map((g) => [g.E, g.N]);
  let M = rough;
  if (type === 'shift') {
    const [e, nn] = apply(rough, src[0][0], src[0][1]);
    M = [...rough];
    M[2] += dst[0][0] - e;
    M[5] += dst[0][1] - nn;
  } else if (type !== 'rough') {
    M = { helmert: fitHelmert, affine: fitAffine, projective: fitProjective }[type](src, dst) || rough;
  }
  const residuals = geo.gcps.map((g) => {
    if (!Number.isFinite(g.E) || !Number.isFinite(g.N)) return null;
    const [e, nn] = apply(M, g.px, g.py);
    return { dE: e - g.E, dN: nn - g.N, r: Math.hypot(e - g.E, nn - g.N) };
  });
  const act = geo.gcps.map((g, i) => (g.on ? residuals[i] : null)).filter(Boolean);
  const dof = n - (MIN_POINTS[type] || n);
  const rms = act.length && type !== 'rough' ? Math.sqrt(act.reduce((s, r) => s + r.r * r.r, 0) / act.length) : null;
  return { type, M, Mi: invert(M), residuals, rms, dof };
}

// Describe a similarity/affine matrix: scale (m/px), rotation (deg ccw), shear indicator.
export function describe(M) {
  const sx = Math.hypot(M[0], M[3]), sy = Math.hypot(M[1], M[4]);
  return { sx, sy, rot: (Math.atan2(M[3], M[0]) * 180) / Math.PI };
}
