import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createPedestrians } from '../src/world/open/pedestrians.js';

const region = generateRegion(1234, 'low');
const DT = 1 / 30;
function street() {
  const P = createPedestrians(region, null);
  for (let f = 0; f < 10; f++) P.update(0, 30, DT, 9 * 60, [], null);
  return P;
}
function spot(P) {
  const a = P.people().find((p) => p.mode === 'walk' && !p.officer);
  return { x: a.x, z: a.z };
}

describe('officers walking up to a suspect who stopped in the car', () => {
  it('get out of the cruiser, reach the driver door and make the arrest there', () => {
    const P = street();
    const c = spot(P);
    const o = P.spawnOfficer(c.x, c.z, 0, 1);
    expect(o).toBeTruthy();
    // the suspect's car is 8 m away; nobody is on foot (walker null)
    const env = { suspectDoor: { x: o.x + 8, z: o.z }, suspectCarSpeed: 0 };
    let grab = null;
    for (let f = 0; f < 30 * 5 && !grab; f++) {
      const ev = P.update(c.x, c.z, DT, 9 * 60, [], null, null, env);
      grab = (ev || []).find((e) => e.type === 'officer_grab') || null;
    }
    expect(grab).toBeTruthy();
    expect(Math.hypot(o.x - env.suspectDoor.x, o.z - env.suspectDoor.z)).toBeLessThan(1.5);
  });

  it('let a suspect who drives off go, and head back to the cruiser instead of running after the car', () => {
    const P = street();
    const c = spot(P);
    const o = P.spawnOfficer(c.x, c.z, 0, 1);
    const env = { suspectDoor: { x: o.x + 8, z: o.z }, suspectCarSpeed: 12 };
    let grabbed = false;
    for (let f = 0; f < 30 * 2; f++) {
      const ev = P.update(c.x, c.z, DT, 9 * 60, [], null, null, env);
      if ((ev || []).some((e) => e.type === 'officer_grab')) grabbed = true;
    }
    expect(grabbed).toBe(false);
    expect(o.officer).toBe(false);
  });
});
