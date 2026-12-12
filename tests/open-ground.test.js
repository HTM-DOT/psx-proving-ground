import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../src/world/open/terrain.js';
import { generateRoads } from '../src/world/open/roads.js';
import { generateLots } from '../src/world/open/lots.js';
import { makeRng } from '../src/world/open/rng.js';
import { makeGround } from '../src/world/open/ground.js';

const terrain = generateTerrain(1234);
const roads = generateRoads(terrain, 1234);
const ground = makeGround(terrain, roads, generateLots(terrain, roads, 1234, 'high'));
const mid = (e) => e.pts[Math.floor(e.pts.length / 2)];

describe('open-world ground', () => {
  it('paves highways and leaves dirt roads as dirt', () => {
    const hw = roads.edges.find((e) => e.kind === 'highway' && e.pts.length > 4);
    const dirt = roads.edges.find((e) => e.kind === 'dirt' && e.pts.length > 4);
    expect(ground.sampleSurface(mid(hw).x, mid(hw).z)).toBe('asphalt');
    expect(ground.sampleSurface(mid(dirt).x, mid(dirt).z)).toBe('dirt');
    expect(ground.getGroundInfo(mid(hw).x, mid(hw).z).grip).toBe(1.0);
  });
  it('blends road edges without steps', () => {
    const rng = makeRng(5);
    let worst = 0;
    for (let k = 0; k < 200; k++) {
      const e = roads.edges[Math.floor(rng() * roads.edges.length)];
      const i = 1 + Math.floor(rng() * (e.pts.length - 1));
      const a = e.pts[i - 1], b = e.pts[i];
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      if (len < 1) continue;
      const nx = -(b.z - a.z) / len, nz = (b.x - a.x) / len;
      const cx = (a.x + b.x) / 2, cz = (a.z + b.z) / 2;
      let prev = ground.sampleHeight(cx, cz);
      for (let s = 0.5; s <= e.width / 2 + 10; s += 0.5) {
        const h = ground.sampleHeight(cx + nx * s, cz + nz * s);
        worst = Math.max(worst, Math.abs(h - prev));
        prev = h;
      }
    }
    expect(worst).toBeLessThanOrEqual(0.35);
  });
  it('has sand on the beach and water in the sea', () => {
    let beach = null;
    for (let x = 3000; x < 4400; x += 5) {
      const h = terrain.sample(x, 0);
      if (h > 0.4 && h < 2.6) { beach = x; break; }
    }
    expect(beach).not.toBeNull();
    expect(ground.sampleSurface(beach, 0)).toBe('sand');
    expect(ground.sampleSurface(4400, 0)).toBe('water');
    expect(ground.getGroundInfo(4400, 0).grip).toBe(0.3);
  });
  it('returns unit normals', () => {
    const rng = makeRng(9);
    for (let k = 0; k < 300; k++) {
      const n = ground.getGroundInfo(rng() * 8000 - 4000, rng() * 8000 - 4000).normal;
      expect(Math.hypot(n.x, n.y, n.z)).toBeCloseTo(1, 5);
      expect(n.y).toBeGreaterThan(0);
    }
  });
  it('finds a road on land from the sea', () => {
    const p = ground.nearestRoadPoint(4400, 300);
    expect(terrain.sample(p.x, p.z)).toBeGreaterThan(0.5);
    expect(Math.hypot(p.x - 4400, p.z - 300)).toBeLessThan(2000);
    expect(Number.isFinite(p.yaw)).toBe(true);
    expect(roads.edges[p.edgeId]).toBeDefined();
  });
  it('answers 100k queries in under 400 ms', () => {
    const rng = makeRng(3);
    const xs = Array.from({ length: 100000 }, () => [rng() * 3000 - 1500, rng() * 3000 - 1500]);
    // best of two runs: the suite runs files in parallel, so one run can lose the CPU
    let best = Infinity;
    for (let k = 0; k < 2; k++) {
      const t0 = performance.now();
      for (const [x, z] of xs) ground.getGroundInfo(x, z);
      best = Math.min(best, performance.now() - t0);
    }
    expect(best).toBeLessThan(400);
  });
});
