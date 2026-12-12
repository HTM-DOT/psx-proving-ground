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
  // cityCross is now the procedural open world; tests/open-world-map.test.js covers it
  const keep = (name, cases) => (name === 'maps' ? cases.filter((c) => c.input[0] !== 'cityCross') : cases);
  for (const name of ['ground', 'maps', 'physics']) {
    it(`${name} outputs are identical`, () => {
      expect(keep(name, out[name])).toEqual(keep(name, golden(name)));
    });
  }
  it('never produces NaN', () => {
    expect(JSON.stringify(out)).not.toContain('null'); // JSON.stringify turns NaN into null
  });
});
