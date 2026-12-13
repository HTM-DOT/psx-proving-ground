import { describe, it, expect } from 'vitest';
import { skyAt } from '../src/world/open/daylight.js';
import { paintFacadeNight, paintFacadeSheet, paintLightPool, SHEET_X, SHEET_Y } from '../src/world/open/materials.js';

describe('the sky keeps the city clock', () => {
  it('is day at noon, golden before sunset and night after dark', () => {
    expect(skyAt(12 * 60).dayT).toBe(0);
    expect(skyAt(12 * 60).dark).toBe(0);
    const dusk = skyAt(18.9 * 60).dayT;
    expect(dusk).toBeGreaterThan(0.4);
    expect(dusk).toBeLessThan(0.55);
    expect(skyAt(23 * 60).dayT).toBe(1);
    expect(skyAt(2 * 60).dark).toBe(1);
    expect(skyAt((24 + 2) * 60).dayT).toBe(skyAt(2 * 60).dayT); // any day
  });
  it('gets darker through the evening and lighter through the dawn, without jumps', () => {
    let last = -1;
    for (let m = 16 * 60; m <= 21 * 60; m += 5) { const t = skyAt(m).dayT; expect(t).toBeGreaterThanOrEqual(last); expect(t - Math.max(0, last)).toBeLessThan(0.08); last = t; }
    last = 2;
    for (let m = 4 * 60; m <= 8 * 60; m += 5) { const t = skyAt(m).dayT; expect(t).toBeLessThanOrEqual(last); last = t; }
  });
  it('moves the sun from the east in the morning to the west in the evening', () => {
    expect(Math.cos(skyAt(7 * 60).sunAz)).toBeGreaterThan(0.5);
    expect(Math.cos(skyAt(18 * 60).sunAz)).toBeLessThan(-0.5);
  });
});

describe('night windows', () => {
  const lit = (img, x0, y0, w, h) => { let n = 0; for (let y = y0; y < y0 + h; y++) for (let x = x0; x < x0 + w; x++) { const i = (y * img.w + x) * 4; if (img.data[i] + img.data[i + 1] + img.data[i + 2] > 60) n++; } return n; };
  it('lights some rooms and not others, and never the wall between them', () => {
    for (const kind of ['office-lit', 'house', 'brick', 'glass']) {
      const img = paintFacadeNight(kind);
      expect(img.w).toBe(64 * SHEET_X);
      expect(img.h).toBe(64 * SHEET_Y);
      let on = 0;
      for (let by = 0; by < SHEET_Y; by++) for (let bx = 0; bx < SHEET_X; bx++) if (lit(img, bx * 64, by * 64, 64, 64) > 40) on++;
      expect(on).toBeGreaterThan(3);
      if (kind !== 'glass') expect(on).toBeLessThan(SHEET_X * SHEET_Y); // some homes and offices stay dark
      if (kind === 'house') for (let by = 0; by < SHEET_Y; by++) for (let bx = 0; bx < SHEET_X; bx++) expect(lit(img, bx * 64, by * 64 + 50, 64, 14)).toBe(0); // the siding under the window
    }
  });
  it('lines the day facade up with the night map, bay for bay', () => {
    const day = paintFacadeSheet('brick');
    expect([day.w, day.h]).toEqual([64 * SHEET_X, 64 * SHEET_Y]);
    const a = (x, y) => day.data[(y * day.w + x) * 4];
    for (let x = 0; x < 64; x += 7) expect(a(x, 30)).toBe(a(x + 64 * 3, 30 + 64 * 2));
  });
  it('a lamp throws a pool of light that fades out to its edge', () => {
    const p = paintLightPool(64), v = (x, y) => p.data[(y * 64 + x) * 4];
    expect(v(32, 32)).toBeGreaterThan(200);
    expect(v(1, 32)).toBe(0);
    expect(v(2, 2)).toBe(0);
  });
});
