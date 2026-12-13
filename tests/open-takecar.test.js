import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { makeCurbQuery } from '../src/world/open/streetscape.js';
import { createTraffic } from '../src/world/open/traffic.js';
import { createPedestrians } from '../src/world/open/pedestrians.js';
import { bailRoute } from '../src/world/open/bailout.js';

const region = generateRegion(1234, 'low');
const DT = 1 / 60;

function streetTraffic() {
  const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: () => false });
  for (let f = 0; f < 120; f++) t.update(0, 30, DT, null);
  return t;
}

describe('taking a car off the street', () => {
  it('a car taken out of the traffic leaves it, and says what it was and where it stood', () => {
    const t = streetTraffic();
    const before = t.cars(), c = before[0];
    const got = t.take(c.id);
    expect(got).toMatchObject({ id: c.id, x: c.x, z: c.z, yaw: c.yaw, edge: c.edgeId });
    expect(typeof got.specKey).toBe('string');
    expect(got.hx).toBeGreaterThan(0.5);
    expect(t.cars().some((o) => o.id === c.id)).toBe(false);
    expect(t.take(c.id)).toBe(null);
    for (let f = 0; f < 60; f++) t.update(0, 30, DT, null); // traffic carries on without it
    expect(t.cars().some((o) => o.id === c.id)).toBe(false);
  });

  it('the driver gets out of the driver door, goes round the back and off along the sidewalk behind the car', () => {
    const t = streetTraffic();
    const curb = makeCurbQuery(region.roads);
    let checked = 0;
    for (const c of t.cars()) {
      const car = t.take(c.id);
      const r = bailRoute(region, car);
      const fx = -Math.sin(car.yaw), fz = -Math.cos(car.yaw), rx = Math.cos(car.yaw), rz = -Math.sin(car.yaw);
      const p0 = r.pts[0], end = r.pts[r.pts.length - 1];
      // out on the left, by the driver's seat
      expect((p0.x - car.x) * rx + (p0.z - car.z) * rz).toBeLessThan(-car.hx);
      expect(r.len).toBeGreaterThan(8);
      if (!(curb(end.x, end.z, false) > 0)) continue; // a road with no sidewalk: just away from the car
      checked++;
      expect(r.len).toBeGreaterThan(20);
      // nowhere along the way through the car itself
      for (let s = 0; s <= r.len; s += 0.25) {
        let i = 1;
        while (i < r.pts.length - 1 && r.cum[i] < s) i++;
        const a = r.pts[i - 1], b = r.pts[i], L = r.cum[i] - r.cum[i - 1] || 1, u = Math.max(0, Math.min(1, (s - r.cum[i - 1]) / L));
        const x = a.x + (b.x - a.x) * u - car.x, z = a.z + (b.z - a.z) * u - car.z;
        const inBox = Math.abs(x * rx + z * rz) < car.hx + 0.1 && Math.abs(x * fx + z * fz) < car.hz + 0.1;
        expect(inBox).toBe(false);
      }
      // the last stretch is up on the sidewalk, not on the road
      const before = r.pts[r.pts.length - 2];
      expect(curb((end.x + before.x) / 2, (end.z + before.z) / 2, false)).toBeGreaterThan(0);
    }
    expect(checked).toBeGreaterThan(3);
  });

  it('they stand and stare, then run, and are still standing at the end of their run while you are near', () => {
    const t = streetTraffic();
    const curb = makeCurbQuery(region.roads);
    const ped = createPedestrians(region, null, {});
    const onSidewalk = (c) => { const e = bailRoute(region, c).pts.at(-1); return curb(e.x, e.z, false) > 0; };
    const car = t.cars().map((c) => t.take(c.id)).find(onSidewalk);
    const route = bailRoute(region, car);
    const a = ped.addStray({ route, look: 7, faceX: car.x, faceZ: car.z, startle: 1.4 });
    const minute = 12 * 60;
    for (let f = 0; f < 60; f++) ped.update(car.x, car.z, DT, minute, [], null);
    expect(Math.hypot(a.x - route.pts[0].x, a.z - route.pts[0].z)).toBeLessThan(0.4); // still standing there
    expect(ped.inRoad().length).toBeGreaterThan(0); // in the road, so traffic stops for them
    let fastest = 0;
    for (let f = 0; f < 60 * 40; f++) { ped.update(car.x, car.z, DT, minute, [], null); fastest = Math.max(fastest, a.speed); }
    expect(fastest).toBeGreaterThan(3.5); // they ran
    expect(ped.people()).toContain(a);
    const end = route.pts[route.pts.length - 1];
    expect(Math.hypot(a.x - end.x, a.z - end.z)).toBeLessThan(2.5); // steering round street furniture
    expect(a.mode).toBe('rest');
    expect(a.onRoad).toBe(false);
  });
});
