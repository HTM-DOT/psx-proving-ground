import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { obstacleGrid } from '../src/world/open/people.js';

// The obstacle grid keeps at most 64 chunks loaded and drops the least recently used one. It tracks
// use with a stamp instead of reordering its Map, so the answers must not depend on that.
describe('obstacle grid chunk cache', () => {
  const region = generateRegion(1234, 'low');
  const sz = region.lots.size;
  const pts = [];
  for (let i = -5; i <= 5; i++) for (let j = -5; j <= 5; j++) pts.push([i * sz + sz * 0.5, j * sz + sz * 0.5]);
  const snap = (list) => (list ? list.map((o) => `${o.x.toFixed(2)},${o.z.toFixed(2)}`).sort().join('|') : '');

  it('answers the same after many chunks were loaded and dropped', () => {
    const fresh = obstacleGrid(region);
    const want = pts.map(([x, z]) => snap(fresh.near(x, z)));
    const g = obstacleGrid(region);
    for (let r = 0; r < 3; r++) for (const [x, z] of pts) g.near(x, z); // 121 chunks: well past 64
    const got = pts.map(([x, z]) => snap(g.near(x, z)));
    expect(got).toEqual(want);
    expect(want.some((s) => s.length > 0)).toBe(true);
  });

  it('keeps a chunk that is used all the time while others come and go', () => {
    const g = obstacleGrid(region);
    const [hx, hz] = pts[60];
    const home = snap(g.near(hx, hz));
    for (const [x, z] of pts) { g.near(x, z); g.near(hx, hz); }
    expect(snap(g.near(hx, hz))).toBe(home);
  });
});
