import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createPedestrians } from '../src/world/open/pedestrians.js';
import { routeAt } from '../src/world/open/people.js';

const region = generateRegion(1234, 'low');
const DT = 1 / 30;

// A walker held in place (as by a wall or a parked car) used to keep "walking" on the spot while
// their route progress ran off ahead of them. Progress must stay with them, and they get freed.
describe('walkers held in place', () => {
  it('route progress stays near a held walker and the walker gets freed', () => {
    const P = createPedestrians(region, null);
    let m = 9 * 60;
    for (let f = 0; f < 150; f++) P.update(0, 30, DT, (m += DT / 60), [], null);
    const pick = P.people().find((a) => a.mode === 'walk' && !(a.fleeT > 0) && a.route && a.route.len - a.dist > 30 &&
      Math.hypot(a.x, a.z - 30) > 35 && a.state === 'normal');
    expect(pick).toBeTruthy();
    const hx = pick.x, hz = pick.z;
    const pt = { x: 0, z: 0, i: 0 };
    let worstLag = 0;
    // hold them for 8 s, with the player standing a few metres away (no hopping in view)
    for (let f = 0; f < 240; f++) {
      P.update(hx + 6, hz, DT, (m += DT / 60), [], null);
      if (pick.gone || pick.mode !== 'walk') break;
      pick.x = hx; pick.z = hz;
      const p = routeAt(pick.route, pick.dist, pt);
      worstLag = Math.max(worstLag, Math.hypot(p.x - hx, p.z - hz));
    }
    expect(pick.unstickN).toBeGreaterThan(0);
    // their progress never runs off to the end of the route while they stand still
    expect(pick.route.len - pick.dist).toBeGreaterThan(5);
    expect(worstLag).toBeLessThan(40);
    // let go: they walk on
    const fx = pick.x, fz = pick.z;
    for (let f = 0; f < 60; f++) P.update(hx + 6, hz, DT, (m += DT / 60), [], null);
    if (!pick.gone && pick.mode === 'walk') expect(Math.hypot(pick.x - fx, pick.z - fz)).toBeGreaterThan(0.8);
  });
});

describe('walkers held in place out of the player\'s view', () => {
  it('a walker held far from the player hops along their own route instead of walking on the spot', () => {
    const P = createPedestrians(region, null);
    let m = 9 * 60;
    for (let f = 0; f < 150; f++) P.update(0, 30, DT, (m += DT / 60), [], null);
    const pick = P.people().find((a) => a.mode === 'walk' && !(a.fleeT > 0) && a.route && a.route.len - a.dist > 30 &&
      Math.hypot(a.x, a.z - 30) > 40 && a.state === 'normal');
    expect(pick).toBeTruthy();
    const hx = pick.x, hz = pick.z;
    let hopped = false;
    for (let f = 0; f < 150 && !hopped; f++) {
      const bx = pick.x, bz = pick.z;
      P.update(0, 30, DT, (m += DT / 60), [], null);
      if (pick.gone || pick.mode !== 'walk') break;
      if (Math.hypot(pick.x - bx, pick.z - bz) > 1.0) hopped = true;
      else { pick.x = hx; pick.z = hz; }
    }
    expect(hopped).toBe(true);
  });
});
