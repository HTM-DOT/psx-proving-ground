import { describe, it, expect } from 'vitest';
import { createMelee, MELEE } from '../src/game/melee.js';
import { generateRegion } from '../src/world/open/region.js';
import { createPedestrians } from '../src/world/open/pedestrians.js';

const DT = 1 / 60;
function runUntilHit(m, max = 60) {
  for (let i = 0; i < max; i++) { const h = m.step(DT); if (h) return { ...h }; }
  return null;
}

describe('punching: a three-punch combo', () => {
  it('lands after a short wind-up, then left, right and a heavier hook when chained', () => {
    const m = createMelee();
    m.press();
    const h1 = runUntilHit(m);
    expect(h1).toMatchObject({ combo: 0, heavy: false, side: -1 });
    m.press(); // pressed during the strike: queued
    const h2 = runUntilHit(m);
    expect(h2).toMatchObject({ combo: 1, heavy: false, side: 1 });
    m.press();
    const h3 = runUntilHit(m);
    expect(h3).toMatchObject({ combo: 2, heavy: true });
    expect(h3.damage).toBeGreaterThan(h1.damage);
  });

  it('starts over after a pause, and keeps the fists up for a moment after the last punch', () => {
    const m = createMelee();
    m.press(); runUntilHit(m);
    for (let i = 0; i < 40; i++) m.step(DT);
    expect(m.busy()).toBe(false);
    expect(m.pose().guard).toBeGreaterThan(0.5);
    for (let i = 0; i < 200; i++) m.step(DT);
    expect(m.pose().guard).toBe(0);
    m.press();
    expect(runUntilHit(m).combo).toBe(0);
  });
});

const region = generateRegion(1234, 'low');
function street() {
  const P = createPedestrians(region, null);
  for (let f = 0; f < 10; f++) P.update(0, 30, 1 / 30, 9 * 60, [], null);
  return P;
}
function faceTo(px, pz, a) { return Math.atan2(-(a.x - px), -(a.z - pz)); }
const traits = (a) => a.res.personality || { temper: 0.5, courage: 0.5 };

describe('a fight on the street', () => {
  it('a punch hurts, a few drop the person and enough knock them out', () => {
    const P = street();
    const a = P.people().find((p) => p.mode === 'walk' && !p.officer);
    const px = a.x + 1, pz = a.z;
    const r1 = P.strikeFromPlayer(px, a.gy, pz, faceTo(px, pz, a), MELEE.REACH, MELEE.DAMAGE[0], false);
    expect(r1.hit).toBe(true);
    expect(a.hp).toBeLessThan(100);
    expect(a.state).toBe('stagger');
    P.strikeFromPlayer(px, a.gy, pz, faceTo(px, pz, a), MELEE.REACH + 2, MELEE.DAMAGE[2], true);
    expect(a.down).toBeGreaterThan(0);
    let r = null;
    for (let i = 0; i < 10 && a.state !== 'unconscious'; i++) r = P.strikeFromPlayer(a.x + 1, a.gy, a.z, faceTo(a.x + 1, a.z, a), MELEE.REACH + 2, MELEE.DAMAGE[2], true);
    expect(a.state).toBe('unconscious');
    expect(r.ko).toBe(true);
  });

  it('misses when nobody is in front', () => {
    const P = street();
    const a = P.people()[0];
    const px = a.x + 1, pz = a.z;
    const away = faceTo(px, pz, a) + Math.PI;
    expect(P.strikeFromPlayer(px, a.gy, pz, away, MELEE.REACH, 14, false).hit).toBe(false);
  });

  it('a hothead punches back, someone timid runs and calls the police', () => {
    let fought = false, called = false;
    for (let tries = 0; tries < 2 && !(fought && called); tries++) {
      const P = street();
      const people = P.people().filter((p) => !p.officer && p.down <= 0);
      const hot = people.find((p) => traits(p).temper > 0.6 && traits(p).courage > 0.6);
      const timid = people.find((p) => traits(p).temper < 0.4 && traits(p).courage < 0.4);
      if (hot) {
        const w = { x: hot.x + 1, y: hot.gy, z: hot.z };
        P.strikeFromPlayer(w.x, w.y, w.z, faceTo(w.x, w.z, hot), MELEE.REACH, 14, false);
        expect(hot.fightT).toBeGreaterThan(0);
        for (let f = 0; f < 240 && !fought; f++) {
          const ev = P.update(0, 30, 1 / 60, 9 * 60, [], w);
          if (ev.some((e) => e.type === 'ped_punch' && e.attackerId === hot.res.id)) fought = true;
        }
      }
      if (timid) {
        const P2 = street();
        const t = P2.people().find((p) => p.res.id === timid.res.id) || timid;
        P2.strikeFromPlayer(t.x + 1, t.gy, t.z, faceTo(t.x + 1, t.z, t), MELEE.REACH, 14, false);
        expect(t.panic).toBeGreaterThan(0);
        for (let f = 0; f < 60 * 12 && !called; f++) {
          const ev = P2.update(0, 30, 1 / 60, 9 * 60, [], null);
          if (ev.some((e) => e.type === 'assault_call')) called = true;
        }
      }
    }
    expect(fought).toBe(true);
    expect(called).toBe(true);
  });

  it('when the fighter has made their point they stop', () => {
    const P = street();
    const hot = P.people().find((p) => !p.officer && traits(p).temper > 0.6 && traits(p).courage > 0.6);
    const w = { x: hot.x + 1, y: hot.gy, z: hot.z };
    P.strikeFromPlayer(w.x, w.y, w.z, faceTo(w.x, w.z, hot), MELEE.REACH, 14, false);
    P.endFightsNear(w.x, w.z, 18);
    expect(hot.fightT).toBe(0);
    expect(hot.confrontT).toBe(0);
  });

  it('turns to whoever stands in front before swinging', () => {
    const P = street();
    const a = P.people()[0];
    const px = a.x + 1.2, pz = a.z;
    const t = P.meleeTargetNear(px, pz, faceTo(px, pz, a) + 0.6, 2.4);
    expect(t).toBeTruthy();
  });
});

describe('an officer on foot nearby', () => {
  it('sees the punch and goes after the player', () => {
    const P = street();
    const walkers = P.people().filter((p) => p.mode === 'walk' && !p.officer && !p.isDriver);
    const a = walkers[0];
    const b = walkers.find((p) => p !== a && Math.hypot(p.x - a.x, p.z - a.z) < 30);
    expect(b).toBeTruthy();
    b.officer = true; b.officerT = 0;
    const px = a.x + 1, pz = a.z;
    const r = P.strikeFromPlayer(px, a.gy, pz, faceTo(px, pz, a), MELEE.REACH, MELEE.DAMAGE[0], false);
    expect(r.hit).toBe(true);
    expect(r.copSaw).toBe(true);
    expect(b.officerT).toBeGreaterThan(0);
  });
});
