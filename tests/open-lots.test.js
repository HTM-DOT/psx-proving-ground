import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../src/world/open/terrain.js';
import { generateRoads } from '../src/world/open/roads.js';
import { generateLots } from '../src/world/open/lots.js';

const terrain = generateTerrain(1234);
const roads = generateRoads(terrain, 1234);
const lots = generateLots(terrain, roads, 1234, 'high');
const all = (k) => lots.keys().flatMap((key) => { const [cx, cz] = key.split(',').map(Number); return lots.get(cx, cz)[k]; });
const buildings = all('buildings');

function corners(b) {
  const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
  return [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => ({ x: b.x + c * u * b.hx - s * v * b.hz, z: b.z + s * u * b.hx + c * v * b.hz }));
}
function segPointDist(ax, az, bx, bz, px, pz) {
  const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L));
  return Math.hypot(ax + dx * t - px, az + dz * t - pz);
}
function insideObb(b, px, pz) {
  const c = Math.cos(-b.yaw), s = Math.sin(-b.yaw), dx = px - b.x, dz = pz - b.z;
  return Math.abs(c * dx - s * dz) <= b.hx && Math.abs(s * dx + c * dz) <= b.hz;
}

describe('lots', () => {
  it('keeps buildings off the roads', () => {
    const grid = new Map();
    for (const b of buildings) { const k = Math.floor(b.x / 100) + ',' + Math.floor(b.z / 100); if (!grid.has(k)) grid.set(k, []); grid.get(k).push(b); }
    const around = (x, z) => { const out = []; const i = Math.floor(x / 100), j = Math.floor(z / 100); for (let a = -1; a <= 1; a++) for (let c = -1; c <= 1; c++) out.push(...(grid.get((i + a) + ',' + (j + c)) || [])); return out; };
    const bad = [];
    for (const e of roads.edges) {
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1], p = e.pts[i];
        const len = Math.hypot(p.x - a.x, p.z - a.z), n = Math.ceil(len / 80);
        const near = new Set();
        for (let q = 0; q <= n; q++) for (const b of around(a.x + (p.x - a.x) * q / n, a.z + (p.z - a.z) * q / n)) near.add(b);
        for (const b of near) {
          const hit = corners(b).some((q) => segPointDist(a.x, a.z, p.x, p.z, q.x, q.z) <= e.width / 2 + 0.5);
          let inside = false;
          for (let q = 0; q <= len && !inside; q += 2) inside = insideObb(b, a.x + (p.x - a.x) * q / len, a.z + (p.z - a.z) * q / len);
          if (hit || inside) bad.push(b.kind + "@" + b.x.toFixed(0) + "," + b.z.toFixed(0) + " vs " + e.kind);
        }
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  it('keeps cranes and containers off the roads', () => {
    const heavy = all('props').filter((p) => p.kind === 'crane' || p.kind === 'container');
    expect(heavy.length).toBeGreaterThan(0);
    const bad = [];
    for (const p of heavy) {
      const r = p.kind === 'crane' ? 9 : 1.3; // container: its half width
      for (const e of roads.edges) for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1], q = e.pts[i];
        if (segPointDist(a.x, a.z, q.x, q.z, p.x, p.z) < e.width / 2 + r) bad.push(p.kind + ' on ' + e.kind);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  it('never stacks buildings', () => {
    const bad = [];
    for (let i = 0; i < buildings.length; i++) {
      const a = buildings[i];
      for (let j = i + 1; j < buildings.length; j++) {
        const b = buildings[j];
        if (Math.hypot(a.x - b.x, a.z - b.z) > a.hx + a.hz + b.hx + b.hz) continue;
        if (corners(a).some((q) => insideObb(b, q.x, q.z)) || corners(b).some((q) => insideObb(a, q.x, q.z))) bad.push(a.kind + "/" + b.kind);
      }
    }
    expect(bad.slice(0, 5)).toEqual([]);
  });
  it('is tall downtown and low at the edge of the city', () => {
    const mean = (xs) => xs.reduce((s, b) => s + b.h, 0) / xs.length;
    const core = buildings.filter((b) => Math.hypot(b.x, b.z) < 600);
    const edge = buildings.filter((b) => { const r = Math.hypot(b.x, b.z); return r > 1200 && r < 1400; });
    expect(core.length).toBeGreaterThan(20);
    expect(edge.length).toBeGreaterThan(20);
    expect(mean(core)).toBeGreaterThan(2 * mean(edge));
  });
  it('has farms, a port, highway stations and gadget sites', () => {
    const kinds = new Set(buildings.map((b) => b.kind));
    for (const k of ['barn', 'silo', 'station', 'house', 'tower', 'warehouse']) expect(kinds.has(k)).toBe(true);
    expect(all('props').some((p) => p.kind === 'container')).toBe(true);
    expect(all('fields').length).toBeGreaterThan(10);
    const sites = new Set(all('sites').map((s) => s.kind));
    for (const k of ['construction', 'yard', 'plaza']) expect(sites.has(k)).toBe(true);
  });
  it('thins vegetation on low detail', () => {
    const low = generateLots(terrain, roads, 1234, 'low');
    const n = (l) => l.keys().reduce((s, key) => { const [cx, cz] = key.split(',').map(Number); return s + l.get(cx, cz).trees.length; }, 0);
    expect(n(low)).toBeLessThanOrEqual(0.6 * n(lots));
    expect(n(lots)).toBeGreaterThan(1000);
  });
  it('is deterministic', () => {
    const again = generateLots(terrain, roads, 1234, 'high');
    expect(JSON.stringify(again.keys().map((k) => again.get(...k.split(',').map(Number))))).toBe(JSON.stringify(lots.keys().map((k) => lots.get(...k.split(',').map(Number)))));
  });
});
