import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createRouter } from '../src/world/open/route.js';

const region = generateRegion(1234, 'high');

describe('road router for AI pursuit', () => {
  const router = createRouter(region.roads);
  it('leads a car along roads until it is close, then straight to the target', () => {
    const key = {};
    let x = -82, z = -163; // an AI spawn point in the city
    const tx = 600, tz = 500;
    let steps = 0;
    while (Math.hypot(tx - x, tz - z) > 30 && steps < 2000) {
      const w = router.routeToward(key, x, z, tx, tz);
      // every waypoint short of the end is on a road
      if (Math.hypot(tx - w.x, tz - w.z) > 1) { const r = region.ground.nearestRoadPoint(w.x, w.z); expect(Math.hypot(r.x - w.x, r.z - w.z)).toBeLessThan(10); }
      const d = Math.hypot(w.x - x, w.z - z) || 1;
      const s = Math.min(8, d);
      x += ((w.x - x) / d) * s; z += ((w.z - z) / d) * s;
      steps++;
    }
    expect(Math.hypot(tx - x, tz - z)).toBeLessThanOrEqual(30);
    const w = router.routeToward(key, x, z, tx, tz);
    expect(w).toEqual({ x: tx, z: tz });
  });
  it('drives down the target\'s own street instead of cutting through the block', () => {
    // a target in the middle of a long, bent street: its nearest junction is far away
    let best = null, bl = 0;
    for (const e of region.roads.edges) {
      if (e.pts.length < 4) continue;
      let L = 0; for (let i = 1; i < e.pts.length; i++) L += Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z);
      if (L > bl && Math.hypot(e.pts[0].x + 82, e.pts[0].z + 163) < 2500) { bl = L; best = e; }
    }
    const mid = best.pts[Math.floor(best.pts.length / 2)];
    const key = {};
    let x = -82, z = -163, steps = 0;
    while (Math.hypot(mid.x - x, mid.z - z) > 30 && steps < 3000) {
      const w = router.routeToward(key, x, z, mid.x, mid.z);
      expect(w).not.toEqual({ x: mid.x, z: mid.z }); // never straight at it from afar
      const r = region.ground.nearestRoadPoint(w.x, w.z);
      expect(Math.hypot(r.x - w.x, r.z - w.z)).toBeLessThan(10);
      const d = Math.hypot(w.x - x, w.z - z) || 1, s = Math.min(8, d);
      x += ((w.x - x) / d) * s; z += ((w.z - z) / d) * s;
      steps++;
    }
    expect(Math.hypot(mid.x - x, mid.z - z)).toBeLessThanOrEqual(30);
  });
  it('returns the target itself when it is near', () => {
    expect(router.routeToward({}, 10, 10, 25, 30)).toEqual({ x: 25, z: 30 });
  });
});
