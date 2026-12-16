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
// a spot on the street the crowd uses, with a car facing north (yaw 0) on it
function carSpot(P) {
  const a = P.people().find((p) => p.mode === 'walk' && !p.officer);
  return { x: a.x, z: a.z };
}

describe('carjacking: the driver is pulled out of the car', () => {
  it('comes out of the door the player opened, staggering, and either fights back or runs and calls it in', () => {
    const P = street();
    const c = carSpot(P);
    const v = P.spawnDriver(c.x, c.z, 0, 'jacked', { side: -1, yanked: true });
    expect(v).toBeTruthy();
    expect(v.jacked).toBe(true);
    expect(v.state).toBe('stagger');
    // yaw 0 faces -z, so the left door is at -x
    expect(v.x - c.x).toBeLessThan(-1.5);
    expect(Math.abs(v.z - c.z)).toBeLessThan(0.5);
    const fights = v.fightT > 0;
    const runs = v.panic > 0 && v.copCallT > 0;
    expect(fights !== runs).toBe(true);
    const right = P.spawnDriver(c.x, c.z, 0, 'jacked', { side: 1, yanked: true });
    if (right) expect(right.x - c.x).toBeGreaterThan(1.5);
  });

  it('a victim who runs reports the stolen car to the police', () => {
    // try a few spots until the resident borrowed is one who runs rather than fights
    for (let attempt = 0; attempt < 12; attempt++) {
      const P = street();
      const c = carSpot(P);
      for (let i = 0; i < attempt; i++) P.spawnDriver(c.x, c.z, 0, 'angry');
      const v = P.spawnDriver(c.x, c.z, 0, 'jacked', { side: -1, yanked: true });
      if (!v || v.fightT > 0) continue;
      let call = null;
      for (let f = 0; f < 30 * 6 && !call; f++) {
        const ev = P.update(c.x, c.z, DT, 9 * 60, [], null);
        call = (ev || []).find((e) => e.type === 'assault_call' && e.callerId === v.res.id) || null;
      }
      expect(call).toBeTruthy();
      expect(call.kind).toBe('carjack');
      return;
    }
    throw new Error('no resident who runs');
  });
});

describe('carjacking a police cruiser', () => {
  it('the officer is dazed for a moment instead of arresting the thief on the spot', () => {
    const P = street();
    const c = carSpot(P);
    const o = P.spawnOfficer(c.x, c.z, 0, 1, { yanked: true });
    expect(o).toBeTruthy();
    expect(o.officer).toBe(true);
    // the thief stands right at the door
    const walker = { x: c.x - 1.0, z: c.z, y: o.y, active: true };
    let grabbedEarly = false;
    for (let f = 0; f < 30; f++) {
      const ev = P.update(c.x, c.z, DT, 9 * 60, [], walker);
      if ((ev || []).some((e) => e.type === 'officer_grab')) grabbedEarly = true;
    }
    expect(grabbedEarly).toBe(false);
  });

  it('with the thief gone in their car, they stay on foot rather than vanishing', () => {
    const P = street();
    const c = carSpot(P);
    const o = P.spawnOfficer(c.x, c.z, 0, 1, { yanked: true });
    for (let f = 0; f < 30 * 5; f++) P.update(c.x, c.z, DT, 9 * 60, [], null);
    expect(o.officer).toBe(false);
    expect(o.fadeDir).toBeGreaterThanOrEqual(0);
    expect(P.people().includes(o)).toBe(true);
  });
});
