import { describe, it, expect } from 'vitest';
import { ridgeProfile, HORIZON_STYLES } from '../src/render/horizon.js';

describe('horizon silhouette profile', () => {
  for (const mapId of Object.keys(HORIZON_STYLES)) {
    for (let layer = 0; layer < HORIZON_STYLES[mapId].layers.length; layer++) {
      it(`${mapId} layer ${layer} wraps without a seam and stays in 0..1`, () => {
        const p = ridgeProfile(HORIZON_STYLES[mapId].layers[layer], 512);
        expect(p.length).toBe(512);
        for (const h of p) {
          expect(h).toBeGreaterThanOrEqual(0);
          expect(h).toBeLessThanOrEqual(1);
        }
        // the ring closes: last sample flows into the first like any neighbour pair
        const jump = Math.abs(p[511] - p[0]);
        let maxStep = 0;
        for (let i = 1; i < 512; i++) maxStep = Math.max(maxStep, Math.abs(p[i] - p[i - 1]));
        // a seam would be an unrelated jump; a cliff that crosses the seam stays near the local slope
        expect(jump).toBeLessThanOrEqual(maxStep * 1.5);
      });
    }
  }

  it('covers all five maps', () => {
    expect(Object.keys(HORIZON_STYLES).sort()).toEqual(['cityCross', 'derby', 'megaRamp', 'proving', 'touge']);
  });
});
