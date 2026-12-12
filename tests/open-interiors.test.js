import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createOpenMaterials } from '../src/world/open/materials.js';
import { streetscape } from '../src/world/open/streetscape.js';
import { buildInterior, doorNear, POCKET_DEPTH } from '../src/world/open/interiors.js';
import { createOnFoot } from '../src/game/on_foot.js';

const region = generateRegion(1234, 'low');
const mats = createOpenMaterials(null);
const doors = streetscape(region).doors;
const kindOf = (d) => (d.use === 'shop' ? d.shop.type : d.use === 'home' && d.building.kind === 'house' ? 'home' : 'lobby');

describe('interiors', () => {
  it('every kind of door opens onto a closed room below the map', () => {
    const seen = new Set();
    for (const d of doors) {
      const k = kindOf(d);
      if (seen.has(k)) continue;
      seen.add(k);
      const gy = region.ground.sampleHeight(d.x, d.z);
      const I = buildInterior(d, mats, gy);
      expect(I.floorY).toBeCloseTo(gy - POCKET_DEPTH, 5);
      expect(I.colliders.length).toBeGreaterThan(4);
      // the walker arrives inside, clear of every collider, and the exit is by the door
      expect(Math.hypot(I.exit.x - (d.x - d.nx * 0.3), I.exit.z - (d.z - d.nz * 0.3))).toBeLessThan(0.05);
      const F = createOnFoot();
      F.state.active = true;
      Object.assign(F.state.pos, { x: I.spawn.x, y: I.floorY, z: I.spawn.z });
      F.state.yaw = I.spawn.yaw;
      F.step(1 / 60, { x: 0, z: 0, run: false }, I, []);
      expect([k, Math.hypot(F.state.pos.x - I.spawn.x, F.state.pos.z - I.spawn.z) < 0.01]).toEqual([k, true]);
      // walking into the room for a while never leaves it
      for (let k = 0; k < 600; k++) F.step(1 / 60, { x: -Math.sin(I.spawn.yaw + k * 0.01), z: -Math.cos(I.spawn.yaw + k * 0.01), run: true }, I, []);
      const lx = (F.state.pos.x - I.centre.x) * Math.cos(I.yaw) - (F.state.pos.z - I.centre.z) * Math.sin(I.yaw);
      const lz = (F.state.pos.x - I.centre.x) * Math.sin(I.yaw) + (F.state.pos.z - I.centre.z) * Math.cos(I.yaw);
      expect(Math.abs(lx)).toBeLessThan(I.size.W);
      expect(Math.abs(lz)).toBeLessThan(I.size.D);
      I.dispose();
    }
    expect(seen.size).toBeGreaterThanOrEqual(8);
  });
  it('is the same room on every visit', () => {
    const d = doors.find((x) => x.use === 'shop');
    const a = buildInterior(d, mats, 0), b = buildInterior(d, mats, 0);
    expect(a.colliders).toEqual(b.colliders);
  });
  it('finds a door only from the street side, facing it', () => {
    const d = doors[0];
    const out = { x: d.x + d.nx, z: d.z + d.nz };
    expect(doorNear([d], out.x, out.z, Math.atan2(d.nx, d.nz))).toBe(d); // walker faces -normal
    expect(doorNear([d], out.x, out.z, Math.atan2(-d.nx, -d.nz))).toBeNull(); // back to the door
    expect(doorNear([d], d.x - d.nx, d.z - d.nz, Math.atan2(-d.nx, -d.nz))).toBeNull(); // inside the wall
  });
});
