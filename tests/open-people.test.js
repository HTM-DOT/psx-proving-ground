import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { makeCurbQuery } from '../src/world/open/streetscape.js';
import { walkRoute, residentsNear, daySchedule, stateAt, DAY } from '../src/world/open/people.js';
import { createPedestrians } from '../src/world/open/pedestrians.js';

const region = generateRegion(1234, 'low');
const residents = residentsNear(region, 0, 30, 300, new Map());

describe('residents and their days', () => {
  it('a day is the same every time it is worked out, and different on another day', () => {
    const r = residents[3];
    const a = daySchedule(region, r, 0), b = daySchedule(region, r, 0), c = daySchedule(region, r, 1);
    expect(a.map((s) => s.until)).toEqual(b.map((s) => s.until));
    expect(a.map((s) => s.until)).not.toEqual(c.map((s) => s.until));
  });

  it('everyone sleeps at home, goes out in the day and is back at night', () => {
    let out = 0;
    for (const r of residents) {
      const acts = daySchedule(region, r, 0);
      for (let k = 1; k < acts.length; k++) expect(acts[k].until).toBeGreaterThan(acts[k - 1].until);
      expect(acts[0].place).toBe(r.home);
      expect(acts[acts.length - 1].place).toBe(r.home);
      expect(acts[acts.length - 1].until).toBeGreaterThan(DAY);
      expect(stateAt(acts, 3 * 60).k).toBe(0);
      if (stateAt(acts, 11 * 60).k > 0) out++;
    }
    expect(out / residents.length).toBeGreaterThan(0.8);
  });

  it('most workers are at work in the middle of the morning', () => {
    const workers = residents.filter((r) => r.role === 'worker');
    let atWork = 0;
    for (const r of workers) {
      const acts = daySchedule(region, r, 0), st = stateAt(acts, 10.5 * 60), p = acts[st.k].place;
      if (p.kind === 'door' && p !== r.home && (p.door.use === 'shop' || p.door.use === 'offices')) atWork++;
    }
    expect(atWork / workers.length).toBeGreaterThan(0.6);
  });

  it('walks follow the sidewalks and cross roads only between corners', () => {
    const curb = makeCurbQuery(region.roads);
    let legs = 0, off = 0, total = 0;
    for (const r of residents.slice(0, 60)) {
      const acts = daySchedule(region, r, 0);
      for (let k = 1; k < acts.length; k++) {
        const w = walkRoute(region, acts[k - 1].place, acts[k].place, 0.1);
        expect(w).not.toBeNull();
        legs++;
        expect(Math.hypot(w.pts[0].x - acts[k - 1].place.x, w.pts[0].z - acts[k - 1].place.z)).toBeLessThan(0.01);
        for (let q = 2; q < w.pts.length - 1; q++) {
          const P = w.pts[q], Q = w.pts[q - 1];
          if (P.cross) { expect(Math.hypot(P.x - Q.x, P.z - Q.z)).toBeLessThan(40); continue; }
          expect(Math.hypot(P.x - Q.x, P.z - Q.z)).toBeLessThan(31);
          total++;
          if (!(curb((P.x + Q.x) / 2, (P.z + Q.z) / 2, false) > 0)) off++;
        }
      }
    }
    expect(legs).toBeGreaterThan(100);
    expect(off / total).toBeLessThan(0.03);
  });
});

describe('people on the street', () => {
  it('fills the sidewalks near the player in the morning and keeps them clear at night', () => {
    const P = createPedestrians(region, null);
    for (let f = 0; f < 30; f++) P.update(0, 30, 1 / 30, 8.5 * 60 + f / 120, [], null);
    const day = P.people().length;
    expect(day).toBeGreaterThan(15);
    const Q = createPedestrians(region, null);
    for (let f = 0; f < 30; f++) Q.update(0, 30, 1 / 30, 3 * 60, [], null);
    expect(Q.people().length).toBeLessThan(day / 5);
  });

  it('a fast car knocks a person down and they get back up', () => {
    const P = createPedestrians(region, null);
    P.update(0, 30, 1 / 30, 9 * 60, [], null);
    const a = P.people().find((p) => p.mode === 'walk');
    expect(a).toBeTruthy();
    const car = { x: a.x, z: a.z + 1, yaw: 0, hw: 0.9, hl: 2.2, vx: 0, vz: -12, player: true };
    const ev = P.update(0, 30, 1 / 30, 9 * 60, [car], null);
    expect(ev.some((e) => e.type === 'hit' && e.player)).toBe(true);
    expect(a.down).toBeGreaterThan(0);
    for (let f = 0; f < 150; f++) P.update(0, 30, 1 / 30, 9 * 60, [], null);
    expect(a.down).toBeLessThanOrEqual(0);
  });

  it('people jump out of the way of a car coming at them', () => {
    const P = createPedestrians(region, null);
    P.update(0, 30, 1 / 30, 9 * 60, [], null);
    const a = P.people().find((p) => p.mode === 'walk');
    const x0 = a.x, z0 = a.z;
    const car = { x: x0, z: z0 + 9, yaw: 0, hw: 0.9, hl: 2.2, vx: 0, vz: -12 };
    P.update(0, 30, 1 / 30, 9 * 60, [car], null);
    // a short human reaction first, then the leap: they are moving within a fifth of a second
    let f = 0;
    for (; f < 6 && !(a.dodge > 0); f++) P.update(0, 30, 1 / 30, 9 * 60, [], null);
    expect(a.dodge).toBeGreaterThan(0);
    for (; f < 12; f++) P.update(0, 30, 1 / 30, 9 * 60, [], null);
    expect(Math.abs(a.x - x0)).toBeGreaterThan(1);
  });

  // like GTA: shove someone twice and a hothead shoves back, a timid person runs and calls the police
  for (const [label, temper, courage, wantType] of [['hothead', 0.9, 0.9, 'ped_shove'], ['timid', 0.2, 0.2, 'assault_call']]) {
    it(`a ${label} shoved twice on foot answers with ${wantType}`, () => {
      const P = createPedestrians(region, null);
      P.update(0, 30, 1 / 30, 9 * 60, [], null);
      const a = P.people().find((p) => p.mode === 'walk');
      a.res.personality = { ...(a.res.personality || {}), temper, courage };
      const seen = [];
      for (let shove = 0; shove < 2; shove++) {
        const walker = { x: a.x + 0.3, y: a.y, z: a.z, speed: 5 };
        for (const e of P.update(walker.x, walker.z, 1 / 30, 9 * 60, [], walker)) seen.push(e.type);
        // the player stands still a few metres away while the person recovers
        const idle = { x: a.x + 3, y: a.y, z: a.z, speed: 0 };
        for (let f = 0; f < 30; f++) for (const e of P.update(idle.x, idle.z, 1 / 30, 9 * 60, [], idle)) seen.push(e.type);
      }
      const near = { x: a.x + 2.5, y: a.y, z: a.z, speed: 0 };
      for (let f = 0; f < 30 * 8 && !seen.includes(wantType); f++) {
        for (const e of P.update(near.x, near.z, 1 / 30, 9 * 60, [], near)) seen.push(e.type);
      }
      expect(seen).toContain(wantType);
    });
  }

  // like GTA: an explosion sends the street running, not just the people right next to it
  it('a blast makes most people in earshot run', () => {
    const P = createPedestrians(region, null);
    P.update(0, 30, 1 / 30, 9 * 60, [], null);
    const crowd = P.people().filter((p) => p.mode === 'walk' && p.down <= 0);
    expect(crowd.length).toBeGreaterThan(5);
    const c = crowd[0];
    const near = (p) => Math.hypot(p.x - c.x, p.z - c.z) < 40;
    const ids = new Set(P.people().filter(near).map((p) => p.res.id));
    P.notifyBlast(c.x, c.z, 1);
    const ran = new Set();
    for (let f = 0; f < 30 * 4; f++) {
      P.update(c.x, c.z, 1 / 30, 9 * 60, [], null);
      for (const p of P.people()) if (ids.has(p.res.id) && (p.panic > 0 || p.fleeT > 0 || p._threat.active)) ran.add(p.res.id);
    }
    expect(ran.size / ids.size).toBeGreaterThan(0.6);
  });

  // like GTA: hit a car and its driver gets out, either to argue at your car or to run and call the police
  for (const [mood, wantType] of [['angry', 'driver_bang'], ['scared', 'assault_call']]) {
    it(`an ${mood} driver gets out after a crash and answers with ${wantType}`, () => {
      const P = createPedestrians(region, null);
      P.update(0, 30, 1 / 30, 9 * 60, [], null);
      const before = P.people().length;
      const car = { x: 4, z: 30 };
      const d = P.spawnDriver(car.x, car.z, 0, mood);
      expect(d).toBeTruthy();
      expect(d.isDriver).toBe(true);
      expect(Math.hypot(d.x - car.x, d.z - car.z)).toBeLessThan(2);
      expect(P.people().length).toBe(before + 1);
      // the player sits in their car a few metres away
      const env = { playerPos: { x: car.x + 6, z: car.z } };
      const seen = [];
      for (let f = 0; f < 30 * 10 && !seen.includes(wantType); f++) {
        for (const e of P.update(car.x, car.z, 1 / 30, 9 * 60, [], null, undefined, env)) seen.push(e.type);
      }
      expect(seen).toContain(wantType);
    });
  }
});
