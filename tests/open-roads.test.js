import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../src/world/open/terrain.js';
import { generateRoads } from '../src/world/open/roads.js';

const terrain = generateTerrain(1234);
const net = generateRoads(terrain, 1234);

describe('road network', () => {
  it('is connected', () => {
    const adj = new Map(net.nodes.map((n) => [n.id, []]));
    for (const e of net.edges) { adj.get(e.a).push(e.b); adj.get(e.b).push(e.a); }
    const seen = new Set([net.nodes[0].id]); const q = [net.nodes[0].id];
    while (q.length) for (const m of adj.get(q.pop())) if (!seen.has(m)) { seen.add(m); q.push(m); }
    expect(seen.size).toBe(net.nodes.length);
  });
  it('reaches every settlement', () => {
    for (const s of net.settlements) {
      expect(net.nodes.some((n) => Math.hypot(n.x - s.x, n.z - s.z) <= s.radius)).toBe(true);
    }
  });
  it('stays on land', () => {
    for (const e of net.edges) for (const p of e.pts) expect(terrain.sample(p.x, p.z)).toBeGreaterThanOrEqual(0.5);
  });
  it('keeps highway grades at or under 8%', () => {
    for (const e of net.edges.filter((x) => x.kind === 'highway')) {
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1], b = e.pts[i];
        const d = Math.hypot(b.x - a.x, b.z - a.z);
        if (d > 0.5) expect(Math.abs(b.y - a.y) / d).toBeLessThanOrEqual(0.0801);
      }
    }
  });
  it('has villages and a dense city grid', () => {
    expect(net.settlements.filter((s) => s.kind === 'village').length).toBeGreaterThanOrEqual(3);
    expect(net.edges.filter((e) => e.kind === 'street' && Math.hypot(e.pts[0].x, e.pts[0].z) < 1500).length).toBeGreaterThanOrEqual(150);
    for (const k of ['highway', 'ring', 'avenue', 'street', 'rural', 'dirt']) expect(net.edges.some((e) => e.kind === k)).toBe(true);
  });
  it('edge endpoints match their nodes', () => {
    const byId = new Map(net.nodes.map((n) => [n.id, n]));
    for (const e of net.edges) {
      const a = byId.get(e.a), b = byId.get(e.b), p0 = e.pts[0], p1 = e.pts[e.pts.length - 1];
      expect(Math.hypot(p0.x - a.x, p0.z - a.z)).toBeLessThan(0.01);
      expect(Math.hypot(p1.x - b.x, p1.z - b.z)).toBeLessThan(0.01);
    }
  });
  it('is deterministic', () => {
    const again = generateRoads(generateTerrain(1234), 1234);
    expect(JSON.stringify(again)).toBe(JSON.stringify(net));
  });
  it('names places in unique plain English', () => {
    const names = net.settlements.map((s) => s.name);
    expect(new Set(names).size).toBe(names.length);
    for (const n of names) expect(n).toMatch(/^[A-Za-z ]+$/);
  });
});
