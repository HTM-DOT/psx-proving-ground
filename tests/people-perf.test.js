import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createPedestrians } from '../src/world/open/pedestrians.js';
import { makeRng } from '../src/world/open/rng.js';

const region = generateRegion(1234, 'low');
const DT = 1 / 30;

describe('crowd cost', () => {
  it('the light ground probe gives the same height, surface and road flag as the full lookup', () => {
    const g = region.ground;
    const rng = makeRng(9);
    let checked = 0;
    for (let k = 0; k < 600; k++) {
      const x = (rng() - 0.5) * 1600, z = (rng() - 0.5) * 1600;
      const lite = g.groundLite(x, z);
      const h = lite.height, s = lite.surface, r = lite.inRoad, gr = lite.grip;
      const full = g.getGroundInfo(x + 1e-3, z); // miss the cache on purpose
      const full2 = g.getGroundInfo(x, z);
      expect(full2.height).toBeCloseTo(h, 9);
      expect(full2.surface).toBe(s);
      expect(full2.inRoad).toBe(r);
      expect(full2.grip).toBe(gr);
      expect(full).toBeTruthy();
      checked++;
    }
    expect(checked).toBe(600);
  });

  it('every walker carries the same fields in the same order, so the crowd stays on one fast object shape', () => {
    const P = createPedestrians(region, null);
    for (let f = 0; f < 120; f++) P.update(0, 30, DT, 9 * 60 + f * 0.05, [], null);
    // scare part of the crowd so the flee/escape fields get used
    P.emitPanicPulse(0, 30, 1, 0, 5, 40);
    for (let f = 0; f < 60; f++) P.update(0, 30, DT, 9 * 60 + 6 + f * 0.05, [], null);
    const people = P.people();
    expect(people.length).toBeGreaterThan(10);
    const shape = Object.keys(people[0]).join(',');
    for (const a of people) expect(Object.keys(a).join(',')).toBe(shape);
  });

  it('after a long move the street fills up again within two seconds, though spawning is spread over frames', () => {
    const P = createPedestrians(region, null);
    for (let f = 0; f < 20; f++) P.update(0, 30, DT, 9 * 60, [], null);
    const before = P.people().length;
    expect(before).toBeGreaterThan(10);
    for (let f = 0; f < 30; f++) P.update(400, 30, DT, 9 * 60 + 1, [], null);
    for (let f = 0; f < 30; f++) P.update(400, 30, DT, 9 * 60 + 1.5, [], null);
    const near = P.people().filter((a) => Math.hypot(a.x - 400, a.z - 30) < 150).length;
    expect(near).toBeGreaterThan(7);
  });
});
