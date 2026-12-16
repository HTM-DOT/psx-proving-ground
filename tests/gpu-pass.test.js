import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import * as THREE from 'three';
import VehicleModels from '../src/vehicle/vehicle_models.js';
import { generateRegion } from '../src/world/open/region.js';
import { buildStreetLevel } from '../src/world/open/street_mesh.js';
import { installShadowSubset } from '../src/render/shadow_subset.js';

function onMainLayer(o) { return (o.layers.mask & 1) !== 0; }
function find(root, name) { let hit = null; root.traverse((o) => { if (!hit && o.name === name) hit = o; }); return hit; }
function meshesUnder(g) { const out = []; g.traverse((o) => { if (o.isMesh) out.push(o); }); return out; }

// the car paints a few small canvas textures; a do-nothing canvas is enough here
function fakeCanvas() {
  const noop = () => {};
  const ctx = new Proxy({}, {
    get: (t, k) => (k in t ? t[k] : (k === 'createLinearGradient' || k === 'createRadialGradient' || k === 'createPattern')
      ? () => ({ addColorStop: noop })
      : (k === 'getImageData' || k === 'createImageData') ? (x, y, w, h) => ({ data: new Uint8ClampedArray(Math.max(1, (w || x || 1) * (h || y || 1) * 4)), width: w || x, height: h || y })
        : (k === 'measureText') ? () => ({ width: 10 }) : noop),
    set: (t, k, v) => { t[k] = v; return true; },
  });
  return { width: 1, height: 1, style: {}, getContext: () => ctx, toDataURL: () => '' };
}

describe('player car: parts nothing can see are not drawn', () => {
  beforeAll(() => { if (typeof globalThis.document === 'undefined') vi.stubGlobal('document', { createElement: () => fakeCanvas() }); });
  afterAll(() => vi.unstubAllGlobals());
  function car() {
    const v = VehicleModels.buildVehicleVisuals('sedan90', null, { enableSpotlights: false });
    v.root.updateMatrixWorld(true);
    return v;
  }
  it('hides the engine bay under a shut hood and the underbody seen from above', () => {
    const v = car();
    const engine = meshesUnder(find(v.root, 'internal_engineBlock'));
    const frame = meshesUnder(find(v.root, 'internal_frame'));
    expect(engine.length).toBeGreaterThan(0);
    expect(frame.length).toBeGreaterThan(0);
    v.cullHiddenInternals({ x: 0, y: 3, z: 6 }); // chase camera, behind and above
    expect(engine.every(onMainLayer)).toBe(false);
    expect(frame.every(onMainLayer)).toBe(false);
    // the cabin is still drawn
    expect(meshesUnder(find(v.root, 'internal_interior')).some(onMainLayer)).toBe(true);
  });
  it('shows the underbody from low down and everything once the hood comes off', () => {
    const v = car();
    const engine = meshesUnder(find(v.root, 'internal_engineBlock'));
    const frame = meshesUnder(find(v.root, 'internal_frame'));
    v.cullHiddenInternals({ x: 0, y: 3, z: 6 });
    v.cullHiddenInternals({ x: 4, y: -0.6, z: 0 }); // camera below the sills
    expect(frame.every(onMainLayer)).toBe(true);
    expect(engine.every(onMainLayer)).toBe(false);
    v.detachPanel('hood');
    v.cullHiddenInternals({ x: 0, y: 3, z: 6 });
    expect(engine.every(onMainLayer)).toBe(true);
    expect(frame.every(onMainLayer)).toBe(true);
  });
  it('puts parts back before an engine is thrown out, so the debris is drawn', () => {
    const v = car();
    v.cullHiddenInternals({ x: 0, y: 3, z: 6 });
    const debris = v.ejectEngine();
    expect(debris).toBeTruthy();
    expect(meshesUnder(debris).every(onMainLayer)).toBe(true);
  });
});

describe('street furniture: only tall props cast shadows', () => {
  it('puts casters first in the index and draws only them in the shadow pass', () => {
    const region = generateRegion(1234, 'low');
    const mats = new Proxy({}, { get: (t, k) => (typeof k === 'string' && !k.startsWith('_') ? (t[k] ||= new THREE.MeshBasicMaterial()) : undefined) });
    const g = new THREE.Group();
    buildStreetLevel(region, 0, 0, 0, mats, g);
    const props = g.children.find((m) => m.name === 'street-props');
    const total = props.geometry.index.count;
    const casters = props.geometry.userData.shadowIndexCount;
    expect(props.castShadow).toBe(true);
    expect(casters).toBeGreaterThan(0);
    expect(casters).toBeLessThan(total * 0.6);
    // the wrapper limits the draw range only while the shadow map renders
    let seen = -1;
    const renderer = { shadowMap: { render() { seen = props.geometry.drawRange.count; } } };
    installShadowSubset(renderer);
    renderer.shadowMap.render([], null, null);
    expect(seen).toBe(casters);
    expect(props.geometry.drawRange.count).toBe(Infinity);
  });
});
