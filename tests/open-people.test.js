import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { makeCurbQuery } from '../src/world/open/streetscape.js';
import { walkRoute, residentsNear, daySchedule, stateAt, DAY } from '../src/world/open/people.js';
import { createPedestrians, hasUmbrella } from '../src/world/open/pedestrians.js';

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
    expect(a.dodge).toBeGreaterThan(0);
    for (let f = 0; f < 12; f++) P.update(0, 30, 1 / 30, 9 * 60, [], null);
    expect(Math.abs(a.x - x0)).toBeGreaterThan(1);
  });
});

describe('people talking on the street', () => {
  it('two people who meet on the sidewalk sometimes stop for a word, face each other, then carry on', () => {
    const P = createPedestrians(region, null);
    let pair = null;
    for (let f = 0; f < 30 * 60 && !pair; f++) {
      P.update(0, 30, 1 / 30, 9 * 60 + f / 120, [], null);
      const a = P.people().find((p) => p.chat > 2 && p.chatWith);
      if (a) pair = [a, a.chatWith];
    }
    expect(pair).toBeTruthy();
    const [a, b] = pair;
    expect(b.chatWith).toBe(a);
    for (let f = 0; f < 45; f++) P.update(0, 30, 1 / 30, 9 * 60 + 15, [], null);
    expect(a.speed).toBeLessThan(0.2);
    expect(b.speed).toBeLessThan(0.2);
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(2);
    const facing = (p, q) => { const d = Math.atan2(-(q.x - p.x), -(q.z - p.z)) - p.yaw; return Math.abs(Math.atan2(Math.sin(d), Math.cos(d))); };
    expect(facing(a, b)).toBeLessThan(0.4);
    expect(facing(b, a)).toBeLessThan(0.4);
    expect(a.talk + b.talk).toBeGreaterThan(0.5); // one of them is talking with their hands
    // walk up to them and you hear what they are saying
    const me = { x: (a.x + b.x) / 2 + 2, z: (a.z + b.z) / 2 };
    let heard = null;
    for (let f = 0; f < 30 * 3 && !heard; f++) heard = P.update(0, 30, 1 / 30, 9 * 60 + 15, [], me).find((e) => e.type === 'say' && e.kind === 'chat');
    expect(heard).toBeTruthy();
    for (let f = 0; f < 30 * 10; f++) P.update(0, 30, 1 / 30, 9 * 60 + 15, [], null);
    expect(a.chat).toBe(0);
    expect(a.chatCool).toBeGreaterThan(0); // and won't stop again straight away
    expect(a.speed > 0.5 || a.mode !== 'walk' || a.gone).toBe(true);
  });

  it('someone the player walks into stops, turns round and says something, but only once in a while', () => {
    const P = createPedestrians(region, null);
    P.update(0, 30, 1 / 30, 9 * 60, [], null);
    const a = P.people().find((p) => p.mode === 'walk' && !p.onRoad && p.panic <= 0);
    expect(a).toBeTruthy();
    const me = { x: a.x - Math.sin(a.yaw) * 0.5, z: a.z - Math.cos(a.yaw) * 0.5 }; // right in front of them
    const ev = P.update(0, 30, 1 / 30, 9 * 60, [], me);
    const line = ev.find((e) => e.type === 'say' && e.kind === 'bump');
    expect(line).toBeTruthy();
    expect(line.text.length).toBeGreaterThan(3);
    expect(a.chat).toBeGreaterThan(0);
    for (let f = 0; f < 20; f++) expect(P.update(0, 30, 1 / 30, 9 * 60, [], me).some((e) => e.kind === 'bump')).toBe(false);
  });

  it('people turn their heads to look at the player walking past', () => {
    const P = createPedestrians(region, null);
    for (let f = 0; f < 30; f++) P.update(0, 30, 1 / 30, 9 * 60, [], null);
    const a = P.people().find((p) => p.mode === 'walk' && !p.onRoad && p.panic <= 0 && p.chat <= 0 && p.speed > 0.8);
    const right = { x: a.x - Math.sin(a.yaw) * 2.2 + Math.cos(a.yaw) * 1.8, z: a.z - Math.cos(a.yaw) * 2.2 - Math.sin(a.yaw) * 1.8 }; // ahead, off to their right
    for (let f = 0; f < 8; f++) P.update(0, 30, 1 / 30, 9 * 60, [], right);
    expect(Math.abs(a.headYaw)).toBeGreaterThan(0.4);
  });
});

describe('people in the rain', () => {
  it('most put up an umbrella and walk on, the rest hurry; the umbrellas come down when it stops', () => {
    const P = createPedestrians(region, null);
    for (let f = 0; f < 60; f++) P.update(0, 30, 1 / 30, 9 * 60, [], null, undefined, { rain: true });
    const walking = P.people().filter((p) => p.mode === 'walk' && p.panic <= 0 && p.down <= 0 && !p.onRoad && p.chat <= 0 && p.wait <= 0);
    const up = walking.filter((p) => p.umb > 0.9), none = walking.filter((p) => p.umb === 0);
    expect(up.length).toBeGreaterThan(walking.length * 0.4);
    expect(none.length).toBeGreaterThan(walking.length * 0.2);
    expect(up.every(hasUmbrella)).toBe(true);
    const avg = (l) => l.reduce((t, p) => t + p.speed / p.res.speed, 0) / l.length;
    expect(avg(none)).toBeGreaterThan(avg(up) * 1.15); // without one they hurry
    for (let f = 0; f < 60; f++) P.update(0, 30, 1 / 30, 9 * 60, [], null, undefined, { rain: false });
    expect(P.people().every((p) => p.umb < 0.05)).toBe(true);
  });
});

describe('people behind doors', () => {
  it('finds a family at home at night and the same people gone to work by mid-morning', () => {
    const P = createPedestrians(region, null);
    const homeDoors = [...new Map(residents.map((r) => [r.home.door.id, r.home.door])).values()].slice(0, 12);
    let night = 0, morning = 0;
    for (const d of homeDoors) {
      const n = P.insideAt(d, 3 * 60);
      expect(n.every((o) => o.why === 'home')).toBe(true);
      night += n.length;
      morning += P.insideAt(d, 10.5 * 60).length;
    }
    expect(night).toBeGreaterThan(12);
    expect(morning).toBeLessThan(night);
  });
  it('knows why each stay happens', () => {
    const whys = new Set();
    for (const r of residents.slice(0, 60)) for (const a of daySchedule(region, r, 0)) whys.add(a.why);
    for (const w of ['home', 'work', 'eat']) expect(whys.has(w)).toBe(true);
  });

  it('people go in and out through their front doors, and the door stands open while they do', () => {
    const P = createPedestrians(region, null);
    let out = 0, inn = 0, opened = 0;
    const entering = new Set();
    for (let f = 0; f < 1800; f++) {
      const minute = 7 * 60 + f / 30;
      P.update(0, 30, 1 / 30, minute, [], null);
      if (P.openDoors().length) opened++;
      for (const a of P.people()) {
        if (a.mode !== 'door') continue;
        if (a.doorOut) out++;
        else entering.add(a);
      }
    }
    for (const a of entering) if (!P.people().includes(a)) inn++;
    expect(opened).toBeGreaterThan(0);
    expect(out).toBeGreaterThan(0);
    expect(inn).toBeGreaterThan(0);
  });
  it('some stay out past midnight and walk home in the small hours, and the streets empty by three', () => {
    const P = createPedestrians(region, null);
    for (let f = 0; f < 60; f++) P.update(0, 30, 1 / 30, DAY + 45 + f / 120, [], null);
    const out = P.people();
    expect(out.length).toBeGreaterThan(5);
    expect(out.some((a) => a.s.day === 0)).toBe(true); // still living last night's plan
    const Q = createPedestrians(region, null);
    for (let f = 0; f < 60; f++) Q.update(0, 30, 1 / 30, DAY + 3 * 60 + f / 120, [], null);
    expect(Q.people().length).toBeLessThan(out.length);
  });
  it('a few work nights, and are at work behind their door at two in the morning', () => {
    const P = createPedestrians(region, null);
    const shift = residents.map((r) => ({ r, acts: daySchedule(region, r, 0) })).filter(({ acts }) => acts.some((a) => a.why === 'work' && a.until > DAY));
    expect(shift.length).toBeGreaterThan(5);
    expect(shift.length).toBeLessThan(residents.length / 8);
    const { r, acts } = shift[0];
    const job = acts.find((a) => a.why === 'work' && a.until > DAY).place;
    expect(P.insideAt(job.door, DAY + 2 * 60).some((o) => o.res.id === r.id && o.why === 'work')).toBe(true);
    expect(P.insideAt(r.home.door, DAY + 2 * 60).some((o) => o.res.id === r.id)).toBe(false);
  });
});

describe('a car on fire in the street', () => {
  it('people stop at a distance to watch it, nobody walks right up to it, some get their phones out', () => {
    const P = createPedestrians(region, null);
    for (let f = 0; f < 30; f++) P.update(0, 30, 1 / 30, 13 * 60, [], null);
    const a = P.people().find((p) => p.mode === 'walk' && !p.onRoad && p.panic <= 0 && p.chat <= 0 && p.speed > 0.8);
    expect(a).toBeTruthy();
    const fire = { x: a.x - Math.sin(a.yaw) * 12, z: a.z - Math.cos(a.yaw) * 12 }; // 12 m ahead of them
    let closest = Infinity, gawkers = new Set(), phones = new Set();
    const first = new Map(), last = new Map(); // anyone already standing by it when it caught backs off
    for (let f = 0; f < 30 * 25; f++) {
      P.update(0, 30, 1 / 30, 13 * 60 + f / 120, [], null, undefined, { fires: [fire] });
      for (const p of P.people()) {
        const d = Math.hypot(p.x - fire.x, p.z - fire.z);
        if (!first.has(p)) first.set(p, d);
        last.set(p, d);
        if (!p.onRoad && p.mode === 'walk' && p.down <= 0 && first.get(p) > 7) closest = Math.min(closest, d);
        if (p.gawk > 3) gawkers.add(p);
        if (p.phone > 0.9) phones.add(p);
      }
    }
    expect(a.gawk).toBeGreaterThan(5); // still stood there watching
    expect(a.speed).toBeLessThan(0.3);
    const ang = Math.atan2(-(fire.x - a.x), -(fire.z - a.z)) - a.yaw;
    expect(Math.abs(Math.atan2(Math.sin(ang), Math.cos(ang)))).toBeLessThan(0.3); // facing it
    expect(closest).toBeGreaterThan(5.5);
    for (const [p, d0] of first) if (d0 < 6 && last.has(p) && p.down <= 0) expect(last.get(p)).toBeGreaterThan(d0);
    expect(gawkers.size).toBeGreaterThan(1);
    expect(phones.size).toBeGreaterThan(0);
    // a crowd near the player calls out
    const lines = [];
    for (let f = 0; f < 30 * 6; f++) for (const e of P.update(0, 30, 1 / 30, 13 * 60 + 10, [], { x: a.x + 1, z: a.z }, undefined, { fires: [fire] })) if (e.type === 'say') lines.push(e.kind);
    expect(lines).toContain('fire');
  });

  it('when it blows up the people close by are knocked off their feet and the rest run', () => {
    const P = createPedestrians(region, null);
    for (let f = 0; f < 30; f++) P.update(0, 30, 1 / 30, 13 * 60, [], null);
    const a = P.people().find((p) => p.mode === 'walk' && p.down <= 0);
    const blast = { x: a.x + 4, z: a.z };
    P.update(0, 30, 1 / 30, 13 * 60, [], null, undefined, { blast, fires: [blast] });
    expect(a.down).toBeGreaterThan(0);
    expect(a.vx).toBeLessThan(0); // thrown away from it
    const far = P.people().filter((p) => { const d = Math.hypot(p.x - blast.x, p.z - blast.z); return d > 12 && d < 35 && p.down <= 0 && !p.stray; });
    expect(far.length).toBeGreaterThan(0);
    expect(far.every((p) => p.panic > 0 || p.mode === 'door')).toBe(true);
  });
});
