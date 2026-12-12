import { describe, it, expect } from 'vitest';
import { worldToMap } from '../src/ui/minimap.js';

describe('minimap projection', () => {
  it('maps the ±4500 m region onto the canvas', () => {
    expect(worldToMap(-4500, -4500, 512)).toEqual({ u: 0, v: 0 });
    expect(worldToMap(4500, 4500, 512)).toEqual({ u: 512, v: 512 });
    expect(worldToMap(0, 0, 512)).toEqual({ u: 256, v: 256 });
  });
  it('grows with x and z', () => {
    let last = worldToMap(-4000, -4000, 512);
    for (let k = -3000; k <= 4000; k += 1000) {
      const p = worldToMap(k, k, 512);
      expect(p.u).toBeGreaterThan(last.u);
      expect(p.v).toBeGreaterThan(last.v);
      last = p;
    }
  });
});
