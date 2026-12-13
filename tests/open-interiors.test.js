import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createOpenMaterials } from '../src/world/open/materials.js';
import { streetscape } from '../src/world/open/streetscape.js';
import { buildInterior, doorNear, seatOccupants, POCKET_DEPTH, isOpen, opensAtText } from '../src/world/open/interiors.js';
import { residentsNear, daySchedule } from '../src/world/open/people.js';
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

describe('house interiors', () => {
  const houses = doors.filter((d) => kindOf(d) === 'home').slice(0, 40);
  it('splits a house into a living room, a kitchen and a third room, each with its own cameras', () => {
    expect(houses.some((d) => d.building.storeys === 2) && houses.some((d) => d.building.storeys === 1)).toBe(true);
    for (const d of houses) {
      const I = buildInterior(d, mats, 0);
      expect(I.rooms.length).toBe(3);
      expect(I.roomAt(I.spawn.x, I.spawn.z)).toBe(0);
      for (const r of I.rooms) {
        expect(r.cams.length).toBeGreaterThanOrEqual(3);
        for (const c of r.cams) expect(I.roomAt(c.x, c.z)).toBe(I.rooms.indexOf(r));
      }
      I.dispose();
    }
  });
  it('lets the walker through both doorways from the front door', () => {
    for (const d of houses) {
      const I = buildInterior(d, mats, 0);
      const cs = Math.cos(I.yaw), sn = Math.sin(I.yaw);
      const tw = (x, z) => ({ x: I.centre.x + x * cs + z * sn, z: I.centre.z - x * sn + z * cs });
      for (const ri of [1, 2]) {
        const r = I.rooms[ri], gx = (r.x0 + r.x1) / 2;
        const F = createOnFoot();
        F.state.active = true;
        Object.assign(F.state.pos, { x: I.spawn.x, y: I.floorY, z: I.spawn.z });
        // walk to the doorway's front, then straight through it
        for (const [tx, tz] of [[gx, r.z1 + 0.6], [gx, r.z1 - 0.8]]) {
          const t = tw(tx, tz);
          for (let k = 0; k < 400 && Math.hypot(t.x - F.state.pos.x, t.z - F.state.pos.z) > 0.15; k++) {
            const dx = t.x - F.state.pos.x, dz = t.z - F.state.pos.z, l = Math.hypot(dx, dz);
            F.step(1 / 60, { x: dx / l, z: dz / l, run: false }, I, []);
          }
        }
        expect([d.id, ri, I.roomAt(F.state.pos.x, F.state.pos.z)]).toEqual([d.id, ri, ri]);
      }
      I.dispose();
    }
  });
});

describe('people at home', () => {
  const fam = (n, why = 'home') => Array.from({ length: n }, (_, k) => ({ res: { id: 100 + k }, why, look: k }));
  const house = (storeys) => buildInterior(doors.find((d) => kindOf(d) === 'home' && d.building.storeys === storeys), mats, 0);
  it('has the family in the kitchen at breakfast, on the sofa in the evening and in bed at night', () => {
    const I = house(1);
    expect(seatOccupants(I, fam(2), 7 * 60).map((o) => o.spot.kind)).toEqual(['kitchen', 'kitchen']);
    expect(seatOccupants(I, fam(2), 19 * 60).every((o) => ['sofa', 'seat', 'kitchen'].includes(o.spot.kind))).toBe(true);
    const night = seatOccupants(I, fam(3), 2 * 60);
    expect(night.map((o) => o.spot.kind)).toEqual(['bed', 'bed', 'sofa']);
    expect(night.every((o) => o.asleep)).toBe(true);
    // a two-storey family sleeps upstairs, out of sight; a visitor sits down
    expect(seatOccupants(house(2), fam(2), 2 * 60)).toEqual([]);
    expect(seatOccupants(I, fam(1, 'friend'), 15 * 60)[0].spot.kind).toBe('sofa');
  });
  it('seats diners at the tables and spreads shoppers among the shelves', () => {
    const diner = buildInterior(doors.find((d) => kindOf(d) === 'diner'), mats, 0);
    expect(seatOccupants(diner, fam(3, 'eat'), 12.5 * 60).every((o) => o.spot.kind === 'seat' && o.spot.sit)).toBe(true);
    const shop = buildInterior(doors.find((d) => kindOf(d) === 'grocery'), mats, 0);
    const placed = seatOccupants(shop, fam(4, 'errand'), 11 * 60);
    expect(placed.length).toBe(4);
    expect(new Set(placed.map((o) => o.spot)).size).toBe(4);
    for (const o of placed) for (const c of shop.colliders) {
      if (c.yaw === shop.yaw) {
        const lx = Math.abs((o.spot.x - c.cx) * Math.cos(c.yaw) - (o.spot.z - c.cz) * Math.sin(c.yaw));
        const lz = Math.abs((o.spot.x - c.cx) * Math.sin(c.yaw) + (o.spot.z - c.cz) * Math.cos(c.yaw));
        expect(lx < c.hx + 0.3 && lz < c.hz + 0.3).toBe(false); // not standing inside a shelf
      }
    }
    // of the eight who work there, one is out stacking shelves; the rest are in the back
    expect(seatOccupants(shop, fam(8, 'work'), 11 * 60).length).toBe(1);
  });
});

describe('opening hours', () => {
  const shop = (type) => doors.find((d) => d.use === 'shop' && d.shop.type === type);
  it('shops shut at night and say when they open; bars open late; homes never shut', () => {
    const g = shop('grocery') || shop('pharmacy'), bar = shop('bar');
    expect(isOpen(g, 12 * 60)).toBe(true);
    expect(isOpen(g, 3 * 60)).toBe(false);
    expect(opensAtText(g)).toMatch(/^\d{1,2} AM$/);
    if (bar) {
      expect(isOpen(bar, 12 * 60)).toBe(false);
      expect(isOpen(bar, 23 * 60)).toBe(true);
      expect(isOpen(bar, 2 * 60)).toBe(true); // after midnight
      expect(opensAtText(bar)).toBe('4 PM');
    }
    const home = doors.find((d) => d.use === 'home');
    for (let h = 0; h < 24; h++) expect(isOpen(home, h * 60)).toBe(true);
  });

  it("nobody's day has them shopping or eating behind a shut door", () => {
    const byId = new Map(doors.map((d) => [d.id, d]));
    let visits = 0, shut = 0;
    for (const r of residentsNear(region, 0, 30, 400, new Map()).slice(0, 300)) {
      const acts = daySchedule(region, r, 2);
      for (let k = 1; k < acts.length; k++) {
        const a = acts[k], d = a.place.door && byId.get(a.place.door.id);
        if (!d || d.use !== 'shop' || a.why === 'work') continue;
        visits++;
        if (!isOpen(d, Math.max(acts[k - 1].until + 5, a.until - 5))) shut++;
      }
    }
    expect(visits).toBeGreaterThan(20);
    expect(shut / visits).toBeLessThan(0.03);
  });
});

describe('the people who work there', () => {
  it('greet you for the kind of place and the hour, and have more to say if you stay', async () => {
    const { keeperGreeting, keeperMore, minutesToClose } = await import('../src/game/shop_talk.js');
    expect(keeperGreeting('bar', 21 * 60, 0)).toMatch(/WHAT|EVENING/);
    expect(keeperGreeting('diner', 8 * 60, 0)).toBe('MORNING! COFFEE?');
    expect(keeperGreeting('grocery', 22 * 60 + 40, 1)).toMatch(/^WE CLOSE IN/);
    expect(keeperGreeting('lobby', 2 * 60, 1)).toBe("BIT LATE, ISN'T IT?");
    expect(keeperGreeting('laundry', 12 * 60, 0)).toBe(null); // nobody behind a counter there
    expect(minutesToClose('bar', 2 * 60)).toBe(120);
    expect(minutesToClose('lobby', 2 * 60)).toBe(Infinity);
    const said = new Set([0, 1, 2, 3].map((k) => keeperMore('video', k)));
    expect(said.size).toBeGreaterThan(2);
    expect([...said].every((l) => l && l.length > 5)).toBe(true);
  });
});
