import { describe, it, expect } from 'vitest';
import PSXMapsRegistry from '../src/world/maps_registry.js';

describe('colliders defined only by height', () => {
  it('become solid boxes standing on the ground', () => {
    const [c] = PSXMapsRegistry.normalizeColliders([{ cx: 0, cz: 0, hx: 1, hz: 1, yaw: 0, height: 24 }]);
    expect(c.hy).toBe(12);
    expect(c.cy).toBe(12);
    expect(c.solid).toBe(true);
  });
  it('leave fully specified colliders alone', () => {
    const [c] = PSXMapsRegistry.normalizeColliders([{ cx: 0, cy: 3, cz: 0, hx: 1, hy: 2, hz: 1, solid: false }]);
    expect(c).toEqual({ cx: 0, cy: 3, cz: 0, hx: 1, hy: 2, hz: 1, solid: false });
  });
  for (const id of ['megaRamp', 'cityCross']) {
    it(`${id}: every collider has cy, hy and solid`, () => {
      const built = PSXMapsRegistry.buildMap(id, null, null);
      expect(built.colliders.length).toBeGreaterThan(0);
      for (const c of built.colliders) {
        expect(typeof c.cy).toBe('number');
        expect(typeof c.hy).toBe('number');
        expect(typeof c.solid).toBe('boolean');
      }
    });
  }
});
