import { describe, it, expect } from 'vitest';
import { steerFromDrag, isTouchDevice } from '../src/input/touch.js';

describe('touch steering', () => {
  it('maps horizontal drag distance to steer with a small dead zone', () => {
    expect(steerFromDrag(4, 100)).toBe(0);
    expect(steerFromDrag(50, 100)).toBeGreaterThan(0.3);
    expect(steerFromDrag(-200, 100)).toBe(-1);
    expect(steerFromDrag(100, 100)).toBe(1);
  });
});

describe('touch detection', () => {
  it('starts visible only with a coarse (finger) pointer; touch laptops get it on first touch', () => {
    expect(isTouchDevice({ matchMedia: () => ({ matches: true }), navigator: { maxTouchPoints: 0 } })).toBe(true);
    expect(isTouchDevice({ matchMedia: () => ({ matches: false }), navigator: { maxTouchPoints: 5 } })).toBe(false);
    expect(isTouchDevice({ matchMedia: () => ({ matches: false }), navigator: { maxTouchPoints: 0 } })).toBe(false);
  });
});
