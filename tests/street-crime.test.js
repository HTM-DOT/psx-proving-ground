import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createPedestrians } from '../src/world/open/pedestrians.js';

const region = generateRegion(1234, 'low');
const DT = 1 / 30;
const PX = 0, PZ = 30;

function street() {
  const P = createPedestrians(region, null);
  for (let f = 0; f < 10; f++) P.update(PX, PZ, DT, 9 * 60, [], null);
  return P;
}
function stepUntil(P, fn, frames, walker = null) {
  const seen = [];
  for (let f = 0; f < frames; f++) {
    const ev = P.update(PX, PZ, DT, 9 * 60 + f * 0.01, [], walker);
    for (const e of ev || []) seen.push({ ...e });
    if (fn(seen)) return seen;
  }
  return seen;
}
const byId = (P, id) => P.people().find((p) => p.res.id === id);

describe('street crime: a bag snatch on the pavement', () => {
  it('a thief runs to someone nearby, grabs the bag and runs off; the victim shouts for help', () => {
    let done = false;
    for (let attempt = 0; attempt < 6 && !done; attempt++) {
      const P = street();
      for (let f = 0; f < attempt * 20; f++) P.update(PX, PZ, DT, 9 * 60, [], null);
      const thief = P.startStreetCrime(PX, PZ, 0, -1);
      if (!thief) continue;
      const victim = thief.thiefVictim;
      expect(victim).toBeTruthy();
      const seen = stepUntil(P, (s) => s.some((e) => e.type === 'street_crime'), 400);
      const crime = seen.find((e) => e.type === 'street_crime');
      if (!crime) continue;
      expect(crime.thiefId).toBe(thief.res.id);
      expect(crime.victimId).toBe(victim.res.id);
      expect(thief.thiefPhase).toBe(2);
      expect(victim.robbedBy).toBe(thief);
      expect(seen.some((e) => e.type === 'bark' && e.kind === 'robbed')).toBe(true);
      // it never counts against the player: no call to the police about them
      expect(seen.some((e) => e.type === 'assault_call' || e.type === 'wanted_alert' || e.type === 'officer_grab')).toBe(false);
      // and the thief gets away from the victim at a run
      const x0 = thief.x, z0 = thief.z;
      for (let f = 0; f < 60; f++) P.update(PX, PZ, DT, 9 * 60 + 5, [], null);
      if (!thief.gone && byId(P, thief.res.id)) expect(Math.hypot(thief.x - x0, thief.z - z0)).toBeGreaterThan(4);
      done = true;
    }
    expect(done).toBe(true);
  });

  it('a punch that drops the thief stops the snatch, the victim thanks the player, and nobody calls the police', () => {
    let done = false;
    for (let attempt = 0; attempt < 6 && !done; attempt++) {
      const P = street();
      for (let f = 0; f < attempt * 20; f++) P.update(PX, PZ, DT, 9 * 60, [], null);
      const thief = P.startStreetCrime(PX, PZ, 0, -1);
      if (!thief) continue;
      const seen = stepUntil(P, (s) => s.some((e) => e.type === 'street_crime'), 400);
      if (!seen.some((e) => e.type === 'street_crime')) continue;
      // the player stands right behind the running thief and swings until they go down
      let res = null;
      const during = [];
      for (let k = 0; k < 6 && thief.down <= 0 && !thief.gone; k++) {
        const yaw = thief.yaw;
        const px = thief.x + Math.sin(yaw) * 0.6, pz = thief.z + Math.cos(yaw) * 0.6; // behind (forward is -sin, -cos)
        res = P.strikeFromPlayer(px, thief.gy, pz, yaw, 1.4, 60, true);
        if (res.hit) expect(res.thief).toBe(true);
        expect(res.copSaw).toBe(false);
        for (const e of P.update(PX, PZ, DT, 9 * 60 + 6, [], null) || []) during.push({ ...e });
      }
      if (thief.down <= 0) continue;
      const after = during.concat(stepUntil(P, (s) => s.some((e) => e.type === 'thief_stopped'), 30));
      const stop = after.find((e) => e.type === 'thief_stopped');
      expect(stop).toBeTruthy();
      expect(stop.byPlayer).toBe(true);
      expect(thief.thiefPhase).toBe(3);
      expect(after.some((e) => e.type === 'assault_call' || e.type === 'wanted_alert')).toBe(false);
      done = true;
    }
    expect(done).toBe(true);
  });

  it('a foot officer sent after the thief catches them and never goes for the player', () => {
    let done = false;
    for (let attempt = 0; attempt < 8 && !done; attempt++) {
      const P = street();
      for (let f = 0; f < attempt * 20; f++) P.update(PX, PZ, DT, 9 * 60, [], null);
      const thief = P.startStreetCrime(PX, PZ, 0, -1);
      if (!thief) continue;
      const walker = { x: PX, z: PZ, active: true };
      const seen = stepUntil(P, (s) => s.some((e) => e.type === 'thief_stopped' || e.type === 'officer_grab'), 1400, walker);
      expect(seen.some((e) => e.type === 'officer_grab')).toBe(false);
      const cop = P.people().find((p) => p.officer || p.chaseTarget === thief);
      const stop = seen.find((e) => e.type === 'thief_stopped');
      if (!stop || stop.byPlayer) continue;
      expect(cop || stop).toBeTruthy();
      done = true;
    }
    expect(done).toBe(true);
  });
});
