// Players' saved survival records live under this exact key; renaming it would wipe them.
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import SurvivalAndPhoto from '../src/game/survival_and_photomode.js';

const KEY = 'psx_pg_survival_best';

function fakeStorage(initial) {
  const data = new Map(Object.entries(initial));
  return {
    getItem: (k) => (data.has(k) ? data.get(k) : null),
    setItem: (k, v) => data.set(k, String(v)),
    data,
  };
}

describe('survival record', () => {
  let saved;
  beforeEach(() => { saved = globalThis.localStorage; });
  afterEach(() => { globalThis.localStorage = saved; });

  it('loads an existing record from psx_pg_survival_best', () => {
    globalThis.localStorage = fakeStorage({ [KEY]: JSON.stringify({ wave: 7, kills: 23 }) });
    const mgr = SurvivalAndPhoto.createSurvivalAndPhotoManager();
    expect(mgr.survival.bestWave).toBe(7);
    expect(mgr.survival.bestKills).toBe(23);
  });

  it('writes a better run back to the same key', () => {
    const store = fakeStorage({ [KEY]: JSON.stringify({ wave: 1, kills: 0 }) });
    globalThis.localStorage = store;
    const mgr = SurvivalAndPhoto.createSurvivalAndPhotoManager();
    mgr.startSurvival();
    const wrecked = { exploded: true };
    mgr.updateSurvival(0.016, {}, [wrecked]);
    expect(JSON.parse(store.data.get(KEY))).toEqual({ wave: 1, kills: 1 });
  });

  it('survives a corrupt record', () => {
    globalThis.localStorage = fakeStorage({ [KEY]: '{not json' });
    const mgr = SurvivalAndPhoto.createSurvivalAndPhotoManager();
    expect(mgr.survival.bestWave).toBe(1);
  });
});
