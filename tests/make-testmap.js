// Generates tests/data/testkart.pdf (vector, 1:2000, A4 landscape) and truth.json. Run: node tests/make-testmap.js
const fs = require('fs');
const path = require('path');

const E0 = 270000, N0 = 7041000, K = 72 / 25.4 / 2; // 1:2000 -> 1 m = 0.5 mm = 1.41732 pt
const OX = 60, OY = 90, PW = 842, PH = 595;
const pt = (E, N) => [OX + (E - E0) * K, OY + (N - N0) * K];
const holes = [
  ['B1', 270062.4, 7041071.8, ['TOT']], ['B2', 270148.9, 7041203.3, ['TOT', 'PRV']], ['B3', 270231.7, 7041121.5, ['CPTU']],
  ['B4', 270305.2, 7041256.1, ['TOT']], ['B5', 270377.6, 7041043.9, ['DRE']], ['B6', 270421.3, 7041188.4, ['TOT', 'PRV']],
  ['B7', 270184.1, 7041037.2, ['ENK']], ['B8', 270466.8, 7041272.6, ['CPTU']],
];

let c = '0 0 0 RG 0 0 0 rg 0.6 w\n';
const line = (a, b) => (c += `${a[0].toFixed(3)} ${a[1].toFixed(3)} m ${b[0].toFixed(3)} ${b[1].toFixed(3)} l S\n`);
const text = (s, [x, y], size = 8) => (c += `BT /F1 ${size} Tf ${x.toFixed(3)} ${y.toFixed(3)} Td (${s}) Tj ET\n`);
const circle = ([x, y], r) => {
  const k = 0.5523 * r;
  c += `${x + r} ${y} m ${x + r} ${y + k} ${x + k} ${y + r} ${x} ${y + r} c ${x - k} ${y + r} ${x - r} ${y + k} ${x - r} ${y} c ${x - r} ${y - k} ${x - k} ${y - r} ${x} ${y - r} c ${x + k} ${y - r} ${x + r} ${y - k} ${x + r} ${y} c S\n`;
};

// Frame, grid crosses every 100 m with labels, a few "buildings" and a road.
const [fx0, fy0] = pt(E0 - 20, N0 - 20), [fx1, fy1] = pt(E0 + 520, N0 + 320);
c += `${fx0} ${fy0} ${fx1 - fx0} ${fy1 - fy0} re S\n`;
for (let E = E0; E <= E0 + 500; E += 100) for (let N = N0; N <= N0 + 300; N += 100) {
  const [x, y] = pt(E, N);
  line([x - 6, y], [x + 6, y]);
  line([x, y - 6], [x, y + 6]);
  if (N === N0) text(String(E), [x - 14, fy0 - 10], 6);
  if (E === E0) text(String(N), [fx0 - 34, y - 2], 6);
}
c += '0.3 w\n';
for (const [e, n, w, h] of [[270090, 7041120, 40, 25], [270250, 7041200, 30, 45], [270340, 7041090, 55, 30]]) {
  const [x, y] = pt(e, n);
  c += `${x} ${y} ${w * K} ${h * K} re S\n`;
}
line(pt(E0 - 20, N0 + 160), pt(E0 + 520, N0 + 175));
line(pt(E0 - 20, N0 + 150), pt(E0 + 520, N0 + 165));
// Boreholes: circle + cross, ID label up-right, a depth note below (must not be chosen as ID).
c += '0.8 w\n';
for (const [id, E, N, m] of holes) {
  const p = pt(E, N);
  circle(p, 4);
  line([p[0] - 4, p[1]], [p[0] + 4, p[1]]);
  if (m.includes('PRV')) circle(p, 2);
  text(id, [p[0] + 6, p[1] + 3], 8);
  text('12,5', [p[0] + 6, p[1] - 9], 5);
}
text('SYNTETISK TESTKART  M 1:2000  EUREF89 UTM33', [OX, 40], 12);
text('Rutenett 100 m. Borpunkter B1-B8.', [OX, 25], 8);

const objs = [
  '<< /Type /Catalog /Pages 2 0 R >>',
  '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
  `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>`,
  `<< /Length ${Buffer.byteLength(c)} >>\nstream\n${c}endstream`,
  '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
];
let pdf = '%PDF-1.4\n';
const offs = [];
objs.forEach((o, i) => { offs.push(Buffer.byteLength(pdf)); pdf += `${i + 1} 0 obj\n${o}\nendobj\n`; });
const xref = Buffer.byteLength(pdf);
pdf += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${offs.map((o) => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;

const dir = path.join(__dirname, 'data');
fs.mkdirSync(dir, { recursive: true });
fs.writeFileSync(path.join(dir, 'testkart.pdf'), pdf, 'latin1');
const crosses = [];
for (let E = E0; E <= E0 + 500; E += 100) for (let N = N0; N <= N0 + 300; N += 100) crosses.push({ E, N, pt: pt(E, N) });
fs.writeFileSync(path.join(dir, 'truth.json'), JSON.stringify({ epsg: 25833, page: [PW, PH], holes: holes.map(([id, E, N, methods]) => ({ id, E, N, methods, pt: pt(E, N) })), crosses }, null, 1));
console.log('wrote', path.join(dir, 'testkart.pdf'));
