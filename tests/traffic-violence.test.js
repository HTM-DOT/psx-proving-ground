import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createTraffic } from '../src/world/open/traffic.js';

const region = generateRegion(1234, 'high');
const DT = 1 / 60;

describe('traffic and a fight next to the road', () => {
  it('drivers close by get away from it, and those far off carry on', () => {
    const metro = region.roads.settlements.find((s) => s.kind === 'metro');
    const t = createTraffic(region, null, { count: 56, seed: 3, onPromote: () => false });
    const view = { x: 0, z: -1 };
    for (let f = 0; f < 600; f++) t.update(metro.x, metro.z, DT, null, null, null, view);
    const cars = t.cars().filter((c) => !c.police && !c.turning && c.postCrashState === 'NORMAL');
    cars.sort((a, b) => Math.hypot(a.x - metro.x, a.z - metro.z) - Math.hypot(b.x - metro.x, b.z - metro.z));
    const near = cars[0];
    expect(near).toBeTruthy();
    const far = cars.find((c) => Math.hypot(c.x - near.x, c.z - near.z) > 80);
    // cars() hands out snapshots that are reused every frame: look cars up again by id
    const nearId = near.id, farId = far ? far.id : -1;
    const byId = (id) => t.cars().find((c) => c.id === id);
    t.notifyViolence(near.x, near.z);
    for (let f = 0; f < 10; f++) t.update(metro.x, metro.z, DT, null, null, null, view);
    expect(byId(nearId).postCrashState).toBe('FLEE_PANIC');
    if (far && byId(farId)) expect(byId(farId).postCrashState).toBe('NORMAL');
    // it passes: after a few seconds they drive normally again
    for (let f = 0; f < 60 * 12; f++) t.update(metro.x, metro.z, DT, null, null, null, view);
    if (byId(nearId)) expect(byId(nearId).postCrashState).toBe('NORMAL');
  });
});
