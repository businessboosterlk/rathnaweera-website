#!/usr/bin/env node
/* THE WORLD MAP DATA for "We send people worldwide". Run by hand when the map must change:
     node scripts/build-map.mjs
   Reads world-atlas (Natural Earth, public domain) through topojson-client and d3-geo, projects the whole world with
   Natural Earth and writes src/data/world-map.json: the land as one shape (without Antarctica), a fine graticule,
   Sri Lanka, the point each continent's pin stands on with the box the camera aims at, and one arc from Sri Lanka to
   each continent. Nothing here is drawn by hand: every coordinate comes from the atlas or from a longitude and
   latitude below. src/lib/worldmap.js turns this file into svg markup at build time. */
import { readFileSync, writeFileSync } from 'node:fs';
import { feature } from 'topojson-client';
import { geoNaturalEarth1, geoPath, geoGraticule } from 'd3-geo';

const atlas = f => JSON.parse(readFileSync(new URL(`../node_modules/world-atlas/${f}`, import.meta.url)));
const land50 = atlas('land-50m.json'), c50 = atlas('countries-50m.json');
const landAll = feature(land50, land50.objects.land);
const polys = (landAll.features ?? [landAll]).flatMap(f => f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.coordinates);
const land = { type: 'MultiPolygon', coordinates: polys.filter(p => p[0].some(([, lat]) => lat > -60)) };
const countries = feature(c50, c50.objects.countries).features;

/* Each continent, and the Middle East on its own: where its pin stands, the box [west, south, east, north] the camera frames and how far its line bows
   (a share of its length; above 0 bows north, below 0 south, over open sea). */
const CONTINENTS = {
  'middle-east': { at: [46, 24], box: [32, 12, 62, 40], bow: 0.2 },
  asia: { at: [104, 38], box: [60, 5, 140, 60], bow: 0.22 },
  europe: { at: [15, 50], box: [-10, 36, 40, 66], bow: 0.2 },
  africa: { at: [20, 4], box: [-17, -34, 50, 36], bow: 0.16 },
  australia: { at: [134, -25], box: [112, -44, 155, -10], bow: 0.22 },
  'north-america': { at: [-100, 42], box: [-125, 12, -60, 65], bow: 0.27 },
  'south-america': { at: [-59, -11], box: [-80, -54, -36, 12], bow: -0.24 },
};
const SRI_LANKA = '144';

/* Projection: the world 1000 units wide, cut in the Bering Strait so no land is split. */
const W = 1000;
const proj = geoNaturalEarth1().rotate([-11, 0]).scale(1).translate([0, 0]);
const edge = proj([-168.99, 0])[0];
proj.scale(W / (-2 * edge)).translate([W / 2, 0]);
const yTop = proj([11, 80])[1], yBot = proj([11, -56])[1];
proj.translate([W / 2, -yTop]);
const H = Math.round(yBot - yTop);
proj.clipExtent([[-20, -120], [W + 20, H + 120]]);

/* collect projected rings through a path context */
const rings = geo => {
  const out = []; let cur = null;
  geoPath(proj, {
    moveTo(x, y) { cur = [[x, y]]; out.push(cur); },
    lineTo(x, y) { cur.push([x, y]); },
    closePath() {}, arc() {},
  })(geo);
  return out;
};

/* Douglas Peucker on one ring */
const dp = (pts, tol) => {
  if (pts.length < 4) return new Uint8Array(pts.length).fill(1);
  const keep = new Uint8Array(pts.length); keep[0] = keep[pts.length - 1] = 1;
  const st = [[0, pts.length - 1]];
  while (st.length) {
    const [a, b] = st.pop(); let md = 0, mi = -1;
    const [ax, ay] = pts[a], [bx, by] = pts[b], dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
    /* a ring cut by the map's edge comes back with its first point repeated at the end: there is no line to
       measure from, so measure from the point itself, or the whole continent collapses to nothing */
    for (let i = a + 1; i < b; i++) { const d = L > 1e-6 ? Math.abs(dy * pts[i][0] - dx * pts[i][1] + bx * ay - by * ax) / L : Math.hypot(pts[i][0] - ax, pts[i][1] - ay); if (d > md) { md = d; mi = i; } }
    if (md > tol) { keep[mi] = 1; st.push([a, mi], [mi, b]); }
  }
  return keep;
};
const area = r => { let s = 0; for (let i = 0; i < r.length; i++) { const [x1, y1] = r[i], [x2, y2] = r[(i + 1) % r.length]; s += x1 * y2 - x2 * y1; } return Math.abs(s / 2); };

/* compact path: absolute points rounded, then written as relative steps so nothing drifts */
const fmt = n => { const s = (Math.round(n * 10) / 10).toString(); return s.replace(/^(-?)0\./, '$1.'); };
const encode = (rs, { tol = 0.35, minArea = 1, closed = true } = {}) => rs.map(r => {
  const keep = dp(r, tol);
  let p = r.filter((q, i) => keep[i]).map(q => q.map(v => Math.round(v * 10) / 10));
  p = p.filter((q, i, a) => !i || q[0] !== a[i - 1][0] || q[1] !== a[i - 1][1]);
  if (closed && (p.length < 3 || area(p) < minArea)) return '';
  let d = `M${fmt(p[0][0])} ${fmt(p[0][1])}`, prev = p[0], body = '';
  for (let i = 1; i < p.length; i++) {
    const dx = fmt(p[i][0] - prev[0]), dy = fmt(p[i][1] - prev[1]);
    const part = (dx.startsWith('-') || !body ? dx : ' ' + dx) + (dy.startsWith('-') ? dy : ' ' + dy);
    body += part; prev = p[i];
  }
  return d + 'l' + body + (closed ? 'z' : '');
}).join('');

const byId = id => countries.find(c => c.id === id);
const path = geoPath(proj);
const r1 = v => Math.round(v * 10) / 10;
const shape = f => ({ d: encode(rings(f), { tol: 0.05, minArea: 0 }), c: path.centroid(f).map(r1), b: path.bounds(f).flat().map(r1) });

const sl = shape(byId(SRI_LANKA));
const out = { w: W, h: H, land: encode(rings(land)), grat: '', sl, continents: {}, arcs: {} };
/* graticule every 15 degrees, as open lines */
out.grat = encode(rings(geoGraticule().step([15, 15]).extent([[-168.9, -75], [190.9, 84]])()), { tol: 0.6, closed: false });

for (const [k, { at, box: [w, so, e, n], bow }] of Object.entries(CONTINENTS)) {
  const c = proj(at).map(r1), mid = (w + e) / 2;
  out.continents[k] = { c, b: [proj([w, (so + n) / 2])[0], proj([mid, n])[1], proj([e, (so + n) / 2])[0], proj([mid, so])[1]].map(r1) };
  const [ax, ay] = sl.c, [bx, by] = c, mx = (ax + bx) / 2, my = (ay + by) / 2, dx = bx - ax, dy = by - ay, L = Math.hypot(dx, dy);
  let nx = -dy / L, ny = dx / L; if (ny > 0) { nx = -nx; ny = -ny; }
  out.arcs[k] = `M${r1(ax)} ${r1(ay)}Q${r1(mx + nx * bow * L)} ${r1(my + ny * bow * L)} ${r1(bx)} ${r1(by)}`;
}

const json = JSON.stringify(out);
writeFileSync(new URL('../src/data/world-map.json', import.meta.url), json + '\n');
console.log(`world-map.json ${(json.length / 1024).toFixed(1)} KB, ${W}x${H}, land ${(out.land.length / 1024).toFixed(1)} KB, graticule ${(out.grat.length / 1024).toFixed(1)} KB`);
for (const [k, s] of Object.entries(out.continents)) console.log(`  ${k.padEnd(14)} pin ${s.c.join(',')}  box ${s.b.join(',')}`);
console.log(`  sri lanka centre ${sl.c.join(',')}`);
