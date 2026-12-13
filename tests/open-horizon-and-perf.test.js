import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { HORIZON_STYLES, ridgeProfile } from '../src/render/horizon.js';
import { generateRegion } from '../src/world/open/region.js';
import { buildOpenWorldMap } from '../src/world/open/open_world_map.js';
import { createTraffic } from '../src/world/open/traffic.js';

describe('Bloco 5: Directional coastal horizon & atmosphere', () => {
  it('cityCross horizon has mountains to the north and clean open ocean to the south', () => {
    const layer = HORIZON_STYLES.cityCross.layers[0];
    expect(layer.coastalMask).toBe(true);
    const prof = ridgeProfile(layer, 1024);

    // North (-Z) is theta = PI -> index ~512
    let northMax = 0;
    for (let i = 440; i <= 584; i++) if (prof[i] > northMax) northMax = prof[i];
    // South (+Z open ocean) is theta = 0 -> indices near 0 and 1023
    let southMax = 0;
    for (let i = 0; i < 64; i++) if (prof[i] > southMax) southMax = prof[i];
    for (let i = 960; i < 1024; i++) if (prof[i] > southMax) southMax = prof[i];

    expect(northMax).toBeGreaterThan(0.45);
    expect(southMax).toBeLessThan(0.05);
  });

  it('setAtmosphere smoothly modulates urban emissives between day and night', () => {
    const region = generateRegion(1234, 'low');
    const scene = new THREE.Scene();
    const map = buildOpenWorldMap(scene, null, { seed: 1234, detail: 'low', region });

    map.setAtmosphere(0);
    const dayOffice = map.mats.office.emissive.r;
    const dayShop = map.mats.storefront.emissive.r;

    map.setAtmosphere(1);
    const nightOffice = map.mats.office.emissive.r;
    const nightShop = map.mats.storefront.emissive.r;

    expect(nightOffice).toBeGreaterThan(dayOffice + 0.15);
    expect(nightShop).toBeGreaterThan(dayShop + 0.2);
    map.dispose();
  });

  it('zero-allocation streamer & traffic hot loops stay fast over 120 frames', () => {
    const region = generateRegion(1234, 'low');
    const scene = new THREE.Scene();
    const map = buildOpenWorldMap(scene, null, { seed: 1234, detail: 'low', region });
    const traffic = createTraffic(region, scene, { count: 32 });

    // Warm up initial chunks
    for (let i = 0; i < 20; i++) map.update(0, 30, 0);

    const t0 = performance.now();
    for (let i = 0; i < 120; i++) {
      const px = Math.sin(i * 0.05) * 40;
      const pz = 30 + i * 0.5;
      map.update(px, pz, 0);
      traffic.update(px, pz, 1 / 30, null);
    }
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(600);
    traffic.dispose();
    map.dispose();
  });
});
