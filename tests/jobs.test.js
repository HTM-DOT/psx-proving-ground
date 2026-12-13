import { describe, it, expect } from 'vitest';
import { PARCELS, offersWork, pickDropoff, makeJob, payFor, deliveredLine, fineFor, cashText, clockText, createWallet, MIN_DROP, MAX_DROP, GIVE_UP, START_CASH } from '../src/game/jobs.js';

const doors = [];
for (let i = 0; i < 60; i++) {
  const a = i * 0.7, r = 40 + i * 14;
  doors.push({ id: i, x: Math.cos(a) * r, z: Math.sin(a) * r, use: i % 5 === 0 ? 'shop' : 'home' });
}
const shop = { id: 999, x: 0, z: 0, use: 'shop' };

describe('deliveries from shop counters', () => {
  it('only shops with something to send out give work', () => {
    expect(offersWork('grocery')).toBe(true);
    expect(offersWork('diner')).toBe(true);
    expect(offersWork('bar')).toBe(false);
    expect(offersWork('home')).toBe(false);
    for (const k in PARCELS) expect(PARCELS[k].lines.length).toBeGreaterThan(0);
  });

  it('sends the parcel to a home a few blocks away, the same one for the same k', () => {
    for (let k = 0; k < 40; k++) {
      const d = pickDropoff(doors, shop, k);
      expect(d.use).toBe('home');
      const r = Math.hypot(d.x, d.z);
      expect(r).toBeGreaterThanOrEqual(MIN_DROP);
      expect(r).toBeLessThanOrEqual(MAX_DROP);
      expect(pickDropoff(doors.slice().reverse(), shop, k)).toBe(d);
    }
    expect(pickDropoff(doors.filter((d) => d.use === 'shop'), shop, 1)).toBe(null);
  });

  it('pays more and gives more time for a longer trip; hot food pays more but waits less', () => {
    const near = makeJob('grocery', shop, { x: 200, z: 0 }, 0), far = makeJob('grocery', shop, { x: 600, z: 0 }, 0);
    expect(far.pay).toBeGreaterThan(near.pay);
    expect(far.limit).toBeGreaterThan(near.limit);
    const hot = makeJob('diner', shop, { x: 600, z: 0 }, 0);
    expect(hot.pay).toBeGreaterThan(far.pay);
    expect(hot.limit).toBeLessThan(far.limit);
    // a car can make it in time: at least 6 m/s average over the straight-line distance plus a start
    expect(far.limit).toBeGreaterThan(far.dist / 9);
  });

  it('tips when quick, pays in full on time, less the later it is', () => {
    const j = makeJob('books', shop, { x: 400, z: 0 }, 0);
    expect(payFor(j, j.limit * 0.3)).toBeGreaterThan(j.pay);
    expect(payFor(j, j.limit)).toBe(j.pay);
    const late = payFor(j, j.limit * 1.5), later = payFor(j, j.limit * GIVE_UP);
    expect(late).toBeLessThan(j.pay);
    expect(later).toBeLessThan(late);
    expect(later).toBeGreaterThan(0);
  });

  it('the customer says something that fits', () => {
    const j = makeJob('cafe', shop, { x: 300, z: 0 }, 0);
    expect(deliveredLine(j, 1, true)).toMatch(/HOT/);
    expect(deliveredLine(j, j.limit * 1.5, true)).toMatch(/COLD/);
    expect(deliveredLine(j, 1, false)).toMatch(/NOBODY/);
  });
});

describe('cash', () => {
  it('starts with a little, keeps what is saved, never goes below zero', () => {
    const mem = new Map();
    const store = { getItem: (k) => (mem.has(k) ? mem.get(k) : null), setItem: (k, v) => mem.set(k, v) };
    const w = createWallet(store);
    expect(w.cash).toBe(START_CASH);
    w.add(30);
    expect(w.take(100)).toBe(START_CASH + 30);
    expect(w.cash).toBe(0);
    w.add(12);
    expect(createWallet(store).cash).toBe(12);
    expect(createWallet(null).cash).toBe(START_CASH);
  });
  it('fines and text', () => {
    expect(fineFor(3)).toBeGreaterThan(fineFor(1));
    expect(cashText(1234)).toBe('$1,234');
    expect(clockText(75)).toBe('1:15');
    expect(clockText(-3)).toBe('0:00');
  });
});
