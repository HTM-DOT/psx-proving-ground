import { describe, it, expect } from 'vitest';
import { makeRng, hash2i, valueNoise2, fbm2 } from '../src/world/open/rng.js';

describe('seeded random', () => {
  it('repeats for the same seed and differs between seeds', () => {
    const a = makeRng(42), b = makeRng(42), c = makeRng(43);
    const sa = Array.from({ length: 1000 }, a), sb = Array.from({ length: 1000 }, b);
    expect(sa).toEqual(sb);
    expect(sa.slice(0, 5)).not.toEqual(Array.from({ length: 5 }, c));
    for (const v of sa) { expect(v).toBeGreaterThanOrEqual(0); expect(v).toBeLessThan(1); }
  });
  it('hash2i is a uint32 and depends on all inputs', () => {
    const h = hash2i(3, 4, 9);
    expect(Number.isInteger(h) && h >= 0 && h < 2 ** 32).toBe(true);
    expect(hash2i(4, 3, 9)).not.toBe(h);
    expect(hash2i(3, 4, 10)).not.toBe(h);
  });
});

describe('noise', () => {
  it('value noise is continuous and in 0..1', () => {
    const r = makeRng(1);
    for (let i = 0; i < 1000; i++) {
      const x = r() * 500 - 250, z = r() * 500 - 250;
      const f = valueNoise2(x, z, 5);
      expect(f).toBeGreaterThanOrEqual(0); expect(f).toBeLessThanOrEqual(1);
      expect(Math.abs(f - valueNoise2(x + 0.001, z, 5))).toBeLessThan(0.01);
    }
  });
  it('fbm averages near the middle', () => {
    let s = 0;
    for (let i = 0; i < 200; i++) for (let j = 0; j < 200; j++) s += fbm2(i * 0.37, j * 0.37, 11, 4);
    const mean = s / 40000;
    expect(mean).toBeGreaterThan(0.35); expect(mean).toBeLessThan(0.65);
  });
});
