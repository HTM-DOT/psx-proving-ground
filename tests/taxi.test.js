import { describe, it, expect } from 'vitest';
import { pickHail, rideTargets, pickDestination, placeName, makeRide, payRide, rideLine, bumpLine, isBump, HAIL_MIN, HAIL_MAX, RIDE_MIN, RIDE_MAX, QUIT } from '../src/game/taxi.js';

const grid = [];
let id = 0;
for (let x = -1500; x <= 1500; x += 30) for (let z = -1500; z <= 1500; z += 30) grid.push({ id: id++, x, z, use: id % 4 ? 'home' : 'shop', label: id % 4 ? 'HOUSE' : 'BOB\'S DINER', shop: id % 4 ? null : { type: 'diner' } });

describe('fares who wave the car down', () => {
  it('picks someone ahead of the car, never behind it or far to the side', () => {
    const pos = { x: 0, z: 0 }, fwd = { x: 0, z: -1 };
    const d = pickHail(grid, pos, fwd);
    expect(d).toBeTruthy();
    const ahead = -(d.z - pos.z);
    expect(ahead).toBeGreaterThanOrEqual(HAIL_MIN);
    expect(ahead).toBeLessThanOrEqual(HAIL_MAX);
    expect(Math.abs(d.x)).toBeLessThanOrEqual(40);
    expect(pickHail(grid.filter((q) => q.z > 0), pos, fwd)).toBeNull();
  });

  it('goes somewhere a ride away, and the same place for the same k', () => {
    const from = grid[Math.floor(grid.length / 2)];
    for (let k = 0; k < 40; k++) {
      let to = null;
      for (const t of rideTargets(from, k)) { to = pickDestination(grid, from, t); if (to) break; }
      expect(to).toBeTruthy();
      const r = Math.hypot(to.x - from.x, to.z - from.z);
      expect(r).toBeGreaterThanOrEqual(RIDE_MIN);
      expect(r).toBeLessThanOrEqual(RIDE_MAX);
      expect(to.id).not.toBe(from.id);
      expect(pickDestination(grid, from, rideTargets(from, k)[0])).toEqual(pickDestination(grid, from, rideTargets(from, k)[0]));
    }
  });

  it('never picks a door in the building they came out of', () => {
    const b = {};
    const from = { id: 1, x: 0, z: 0, building: b };
    const same = { id: 2, x: 500, z: 0, building: b, use: 'home' };
    const other = { id: 3, x: 520, z: 0, building: {}, use: 'home' };
    expect(pickDestination([same, other], from, { x: 500, z: 0 })).toBe(other);
  });

  it('names the place the way a passenger would', () => {
    expect(placeName({ shop: { type: 'diner' }, label: "BOB'S DINER", use: 'shop' })).toBe("BOB'S DINER");
    expect(placeName({ use: 'offices', label: 'OFFICES' })).toBe('THE OFFICES');
    expect(placeName({ use: 'home', label: 'HOUSE' })).toBe('MY PLACE');
    expect(placeName({ use: 'home', label: 'APARTMENTS' })).toBe('MY BUILDING');
  });
});

describe('what a ride pays', () => {
  const ride = makeRide({ x: 0, z: 0 }, { x: 800, z: 0, use: 'shop', label: 'X', shop: {} }, 3);

  it('pays and allows more for longer rides', () => {
    const short = makeRide({ x: 0, z: 0 }, { x: 350, z: 0, use: 'home', label: 'HOUSE' }, 1);
    expect(ride.fare).toBeGreaterThan(short.fare);
    expect(ride.limit).toBeGreaterThan(short.limit);
    expect(ride.line.length).toBeGreaterThan(4);
    // about city speed: 800 m in a bit under two minutes
    expect(ride.limit).toBeGreaterThan(60);
    expect(ride.limit).toBeLessThan(160);
  });

  it('tips a quick smooth ride and takes off for knocks, down to a floor', () => {
    expect(payRide(ride, ride.limit * 0.5, 0)).toBeGreaterThan(ride.fare);
    expect(payRide(ride, ride.limit * 0.9, 0)).toBe(ride.fare);
    expect(payRide(ride, ride.limit * 0.5, 1)).toBeLessThan(ride.fare);
    expect(payRide(ride, ride.limit * 0.5, 10)).toBe(Math.round(ride.fare * 0.4));
  });

  it('pays less the later it is, half at the point they would quit', () => {
    expect(payRide(ride, ride.limit * 1.5, 0)).toBeLessThan(ride.fare);
    expect(payRide(ride, ride.limit * QUIT, 0)).toBe(Math.round(ride.fare * 0.5));
    expect(payRide(ride, ride.limit * 9, 9)).toBeGreaterThanOrEqual(1);
  });

  it('says something that fits the ride', () => {
    expect(rideLine(ride, ride.limit * 0.5, 0)).toMatch(/KEEP THE CHANGE/);
    expect(rideLine(ride, ride.limit * 1.4, 0)).toMatch(/LATE/);
    expect(rideLine(ride, ride.limit * 0.5, 4)).toMatch(/MANIAC/);
    expect(bumpLine(1)).not.toBe(bumpLine(2));
    expect(bumpLine(9)).toBe(bumpLine(4));
  });
});

describe('telling a knock from braking', () => {
  it('counts a sudden stop as a knock, and hard braking as not', () => {
    const dt = 1 / 60;
    expect(isBump(14, 6, dt)).toBe(true);
    expect(isBump(14, 14 - 10 * dt, dt)).toBe(false); // ten m/s² of braking
    expect(isBump(2, 0, dt)).toBe(false); // already crawling
  });
});

describe('talk on the way', () => {
  it('passes the time with lines that fit the hour, and does not repeat straight away', async () => {
    const { chatLine } = await import('../src/game/taxi.js');
    expect(chatLine(0, 5, 2 * 60)).not.toBe(chatLine(0, 5, 12 * 60));
    expect(chatLine(0, 5, 12 * 60)).not.toBe(chatLine(1, 5, 12 * 60));
    for (let n = 0; n < 10; n++) expect(chatLine(n, n * 7, n * 150).length).toBeGreaterThan(8);
  });
});

describe('where fares wait', () => {
  it('stands them on the curb in front of nearly every door, on the door side of the street', async () => {
    const { generateRegion } = await import('../src/world/open/region.js');
    const { streetscape, curbPoint } = await import('../src/world/open/streetscape.js');
    const region = generateRegion(1234, 'low');
    const S = streetscape(region);
    const doors = [];
    for (const key of region.lots.keys()) { const [cx, cz] = key.split(',').map(Number); doors.push(...S.chunk(cx, cz).doors); }
    let ok = 0;
    for (const d of doors) {
      const c = curbPoint(S.layout, d);
      if (!c) continue;
      ok++;
      const r = Math.hypot(c.x - d.x, c.z - d.z);
      expect(r).toBeLessThanOrEqual(14);
      // out in front of the door, not behind it
      expect((c.x - d.x) * d.nx + (c.z - d.z) * d.nz).toBeGreaterThan(0);
      expect(Math.hypot(c.tx, c.tz)).toBeCloseTo(1, 5);
    }
    expect(ok / doors.length).toBeGreaterThan(0.95);
  });
});
