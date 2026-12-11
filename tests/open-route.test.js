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
    while (Math.hypot(tx - x, tz - z) > 70 && steps < 2000) {
      const w = router.routeToward(key, x, z, tx, tz);
      // every waypoint short of the end is on a road
      if (Math.hypot(tx - w.x, tz - w.z) > 1) { const r = region.ground.nearestRoadPoint(w.x, w.z); expect(Math.hypot(r.x - w.x, r.z - w.z)).toBeLessThan(10); }
      const d = Math.hypot(w.x - x, w.z - z) || 1;
      const s = Math.min(8, d);
      x += ((w.x - x) / d) * s; z += ((w.z - z) / d) * s;
      steps++;
    }
    expect(Math.hypot(tx - x, tz - z)).toBeLessThanOrEqual(70);
    const w = router.routeToward(key, x, z, tx, tz);
    expect(w).toEqual({ x: tx, z: tz });
  });
  it('returns the target itself when it is near', () => {
    expect(router.routeToward({}, 10, 10, 40, 40)).toEqual({ x: 40, z: 40 });
  });
});
