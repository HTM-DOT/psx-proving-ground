import { describe, it, expect } from 'vitest';
import { generateTerrain } from '../src/world/open/terrain.js';

const t7 = generateTerrain(7);

describe('terrain', () => {
  it('is finite everywhere', () => {
    for (let i = 0; i < 100; i++) for (let j = 0; j < 100; j++) {
      expect(Number.isFinite(t7.sample(-4500 + i * 90, -4500 + j * 90))).toBe(true);
    }
  });
  it('has sea on the east and south, a ridge on the west and north', () => {
    expect(t7.sample(4300, 0)).toBeLessThan(0);
    expect(t7.sample(0, 4300)).toBeLessThan(0);
    expect(t7.sample(-4300, 0)).toBeGreaterThan(150);
    expect(t7.sample(0, -4300)).toBeGreaterThan(150);
  });
  it('has a flat basin for the city', () => {
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < 60; i++) for (let j = 0; j < 60; j++) {
      const x = -1200 + i * 40, z = -1200 + j * 40;
      if (Math.hypot(x, z) > 1200) continue;
      const h = t7.sample(x, z); lo = Math.min(lo, h); hi = Math.max(hi, h);
    }
    expect(hi - lo).toBeLessThanOrEqual(6);
  });
  it('is deterministic and changes with the seed', () => {
    const again = generateTerrain(7), t8 = generateTerrain(8);
    let diff = 0;
    for (let i = 0; i < 50; i++) {
      const x = -3000 + i * 60, z = 2000 - i * 40;
      expect(again.sample(x, z)).toBe(t7.sample(x, z));
      diff = Math.max(diff, Math.abs(t8.sample(x, z) - t7.sample(x, z)));
    }
    expect(diff).toBeGreaterThan(2);
  });
});
