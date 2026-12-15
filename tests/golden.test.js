import { describe, it, expect, afterAll } from 'vitest';
import fs from 'node:fs';
import { scenarios } from './golden-scenarios.js';
import ProvingGround from '../src/world/proving_ground.js';
import PSXMapsRegistry from '../src/world/maps_registry.js';
import '../src/vehicle/vehicle_models.js'; // vehicle_physics resolves specs through the registry
import VehiclePhysics from '../src/vehicle/vehicle_physics.js';

const golden = (name) => JSON.parse(fs.readFileSync(new URL(`./golden/${name}.json`, import.meta.url), 'utf8')).cases;
const realRandom = Math.random;
afterAll(() => { Math.random = realRandom; });

const skipped = [];
const out = scenarios(
  { ProvingGround, PSXMapsRegistry, VehiclePhysics },
  (what, err) => skipped.push(`${what}: ${err.message}`),
  (fn) => { Math.random = fn; },
);

describe('split modules match the original game', () => {
  it('runs every scenario the original ran', () => {
    expect(skipped).toEqual([]);
  });
  // cityCross is now the procedural open world; tests/open-world-map.test.js covers it.
  // The touge terrain and the straight-line drive were retuned on purpose after the split
  // (patch rounds 1 to 5: smoother touge normals, a new drivetrain), so they can no longer
  // match the original; they are pinned to tests/golden/retuned.json instead, which
  // `node tools/capture-golden.mjs --retuned` rewrites from the current modules.
  const retuned = (name, c) => (name === 'maps' && c.input[0] === 'touge') || (name === 'physics' && c.input[0] === 'drive');
  const keep = (name, cases) => cases.filter((c) => !(name === 'maps' && c.input[0] === 'cityCross') && !retuned(name, c));
  for (const name of ['ground', 'maps', 'physics']) {
    it(`${name} outputs are identical`, () => {
      // the split modules may report fields the original never had (roadDecalLift, ...):
      // every value the original produced must still come out the same
      expect(keep(name, out[name])).toMatchObject(keep(name, golden(name)));
    });
  }
  it('retuned touge terrain and drivetrain match their pinned values', () => {
    const pinned = JSON.parse(fs.readFileSync(new URL('./golden/retuned.json', import.meta.url), 'utf8'));
    for (const name of ['maps', 'physics']) {
      const now = out[name].filter((c) => retuned(name, c));
      expect(now.length).toBeGreaterThan(0);
      expect(now).toEqual(pinned[name]);
    }
  });
  it('never produces NaN', () => {
    expect(JSON.stringify(out)).not.toContain('null'); // JSON.stringify turns NaN into null
  });
});
