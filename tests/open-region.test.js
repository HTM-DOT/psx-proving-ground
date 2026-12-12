import { describe, it, expect } from 'vitest';
import { normalizeSeed, generateRegion, loadRegion, serializeRegion, regionCacheSize } from '../src/world/open/region.js';

describe('seed normalization', () => {
  it('hashes words stably and clamps numbers to uint32', () => {
    expect(normalizeSeed('abc')).toBe(normalizeSeed('abc'));
    expect(normalizeSeed('abc')).not.toBe(normalizeSeed('abd'));
    expect(normalizeSeed('42')).toBe(42);
    for (const v of [-5, 1.7, '', 2 ** 40, NaN, undefined, 'abc']) {
      const s = normalizeSeed(v);
      expect(Number.isInteger(s)).toBe(true);
      expect(s).toBeGreaterThanOrEqual(0);
      expect(s).toBeLessThan(2 ** 32);
    }
    expect(normalizeSeed('')).toBe(1);
    expect(normalizeSeed(NaN)).toBe(1);
  });
});

describe('region', () => {
  it('generates in under 3 s with a stable hash per seed', () => {
    // best of two runs: the suite runs files in parallel, so one run can lose the CPU
    let t0 = performance.now();
    const a = generateRegion(1234, 'high');
    let best = performance.now() - t0;
    t0 = performance.now();
    const b = generateRegion(1234, 'high');
    best = Math.min(best, performance.now() - t0);
    expect(best).toBeLessThan(3000);
    expect(b.hash).toBe(a.hash);
    expect(generateRegion(1235, 'high').hash).not.toBe(a.hash);
    expect(typeof a.ground.getGroundInfo).toBe('function');
  });
  it('drops results that arrive for an outdated request', async () => {
    let n = 0;
    const makeWorker = () => {
      const delay = n++ === 0 ? 60 : 5; // the first request answers last
      const w = {
        onmessage: null,
        postMessage(msg) {
          const data = serializeRegion(generateRegion(msg.seed, msg.detail));
          setTimeout(() => w.onmessage && w.onmessage({ data }), delay);
        },
        terminate() {},
      };
      return w;
    };
    const first = loadRegion(11, 'low', { makeWorker, cache: false });
    const second = loadRegion(12, 'low', { makeWorker, cache: false });
    const [r1, r2] = await Promise.all([first, second]);
    expect(r1).toBeNull();
    expect(r2.seed).toBe(12);
    expect(r2.ground.sampleHeight(0, 0)).toBe(generateRegion(12, 'low').ground.sampleHeight(0, 0));
  });
  it('terminates the worker of a request that was superseded', async () => {
    const made = [];
    const makeWorker = () => {
      const w = { onmessage: null, onerror: null, terminated: false, postMessage() {}, terminate() { w.terminated = true; } };
      made.push(w);
      return w;
    };
    const first = loadRegion(21, 'low', { makeWorker, cache: false });
    loadRegion(22, 'low', { makeWorker, cache: false });
    expect(made[0].terminated).toBe(true);
    expect(await first).toBeNull();
    made[1].terminate();
  });
  it('keeps at most two regions cached', async () => {
    for (const seed of [31, 32, 33, 34, 35]) await loadRegion(seed, 'low');
    expect(regionCacheSize()).toBeLessThanOrEqual(2);
  });
  it('generates on the main thread when the worker fails', async () => {
    const makeWorker = () => {
      const w = { onmessage: null, onerror: null, postMessage() { setTimeout(() => w.onerror && w.onerror(new Error('no module workers')), 0); }, terminate() {} };
      return w;
    };
    const r = await loadRegion(41, 'low', { makeWorker, cache: false });
    expect(r.seed).toBe(41);
  });
  it('falls back to generating on the main thread without workers', async () => {
    const r = await loadRegion(77, 'low');
    expect(r.seed).toBe(77);
    expect(await loadRegion(77, 'low')).toBe(r); // cached for the session
  });
});
