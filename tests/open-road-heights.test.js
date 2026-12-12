import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../src/world/open/terrain.js';
import { generateRoads } from '../src/world/open/roads.js';
import { generateLots } from '../src/world/open/lots.js';
import { makeGround } from '../src/world/open/ground.js';

// Critic finding: edges were profiled independently, so the ground jumped 1-4 m at junctions.
const terrain = generateTerrain(1234);
const roads = generateRoads(terrain, 1234);
const ground = makeGround(terrain, roads, generateLots(terrain, roads, 1234, 'high'));

describe('road heights are continuous', () => {
  it('gives every edge meeting at a node the same end height', () => {
    const ends = new Map();
    for (const e of roads.edges) {
      for (const [id, p] of [[e.a, e.pts[0]], [e.b, e.pts[e.pts.length - 1]]]) {
        if (!ends.has(id)) ends.set(id, []);
        ends.get(id).push(p.y);
      }
    }
    let bad = 0;
    for (const ys of ends.values()) if (ys.length > 1 && Math.max(...ys) - Math.min(...ys) > 0.05) bad++;
    expect(bad).toBe(0);
  });
  it('has no step along any lane, junctions included', () => {
    let worst = 0, where = null;
    for (const e of roads.edges) {
      for (const side of [-1, 1]) {
        let prev = null;
        for (let i = 1; i < e.pts.length; i++) {
          const a = e.pts[i - 1], b = e.pts[i];
          const L = Math.hypot(b.x - a.x, b.z - a.z);
          if (L < 1e-6) continue;
          const nx = -(b.z - a.z) / L, nz = (b.x - a.x) / L, off = side * e.width / 4;
          for (let s = 0; s <= L; s += 0.5) {
            const x = a.x + (b.x - a.x) * s / L + nx * off, z = a.z + (b.z - a.z) * s / L + nz * off;
            const h = ground.sampleHeight(x, z);
            if (prev != null && Math.abs(h - prev) > worst) { worst = Math.abs(h - prev); where = [e.id, e.kind, x.toFixed(1), z.toFixed(1)]; }
            prev = h;
          }
        }
      }
    }
    expect(worst, JSON.stringify(where)).toBeLessThanOrEqual(0.35);
  });
});
