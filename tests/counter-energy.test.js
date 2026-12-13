import { describe, it, expect } from 'vitest';
import { createEnergy, sway, HUNGRY } from '../src/game/energy.js';
import { menuFor, tryBuy, served, WARES, hasCounter } from '../src/game/counter.js';
import { SHOP_TYPES } from '../src/world/open/streetscape.js';

const memStore = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)) }; };

describe('energy', () => {
  it('runs down over the hours and faster when running', () => {
    const a = createEnergy(null), b = createEnergy(null);
    for (let i = 0; i < 60; i++) { a.tick(1, 0.25, 'walk'); b.tick(1, 0.25, 'run'); }
    expect(a.value).toBeLessThan(80);
    expect(b.value).toBeLessThan(a.value - 10);
  });
  it('a full stomach lasts most of a game day sitting still', () => {
    const e = createEnergy(null);
    e.set(100);
    e.tick(0, 12 * 60, 'still');
    expect(e.value).toBeGreaterThan(30);
    e.tick(0, 10 * 60, 'still');
    expect(e.value).toBe(0);
  });
  it('slows the run when hungry, never below a brisk walk', () => {
    const e = createEnergy(null);
    e.set(60); expect(e.runFactor()).toBe(1);
    e.set(HUNGRY / 2); expect(e.runFactor()).toBeLessThan(1);
    e.set(0); expect(e.runFactor()).toBeGreaterThan(0.4);
    expect(e.label()).toBe('STARVING');
  });
  it('drink makes you tipsy, it wears off, and it sways the walk', () => {
    const e = createEnergy(null);
    e.set(60, 0);
    e.take({ tipsy: 0.6 });
    expect(e.label()).toBe('DRUNK');
    const s = [0, 1, 2, 3].map((t) => sway(e.tipsy, t).turn);
    expect(Math.max(...s.map(Math.abs))).toBeGreaterThan(0.05);
    e.tick(0, 120, 'still');
    expect(e.tipsy).toBe(0);
    expect(sway(0, 3)).toEqual({ turn: 0, roll: 0 });
  });
  it('is kept between visits', () => {
    const st = memStore();
    const e = createEnergy(st);
    e.set(42, 0.3);
    const f = createEnergy(st);
    expect(f.value).toBe(42);
    expect(f.tipsy).toBeCloseTo(0.3);
  });
});

describe('counter', () => {
  it('every shop on the street has something over the counter', () => {
    for (const k of Object.keys(SHOP_TYPES)) expect(hasCounter(k)).toBe(true);
  });
  it('serves breakfast in the morning and supper later', () => {
    const am = menuFor('diner', 8 * 60).map((w) => w.id), pm = menuFor('diner', 19 * 60).map((w) => w.id);
    expect(am).toContain('pancakes'); expect(am).not.toContain('meatloaf');
    expect(pm).toContain('meatloaf'); expect(pm).not.toContain('pancakes');
    expect(served(WARES.diner[2], 60)).toBe(true); // supper past midnight
    expect(pm[pm.length - 1]).toBe('leave');
    expect(pm).toContain('work');
  });
  it('takes money only when you can pay, and sells one flashlight', () => {
    const torch = WARES.hardware[0];
    expect(tryBuy(torch, 5, new Set()).ok).toBe(false);
    expect(tryBuy(torch, 50, new Set()).ok).toBe(true);
    expect(tryBuy(torch, 50, new Set(['torch'])).ok).toBe(false);
  });
  it('prices are small next to what a delivery pays', () => {
    for (const k in WARES) for (const w of WARES[k]) { expect(w.price).toBeGreaterThan(0); expect(w.price).toBeLessThanOrEqual(15); expect(w.line.length).toBeGreaterThan(5); }
  });
});
