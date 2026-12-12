import { describe, it, expect } from 'vitest';
import { kbSteerStep, kbThrottleStep } from '../src/input/keyboard.js';

const run = (fn, start, frames, ...args) => { let v = start; for (let i = 0; i < frames; i++) v = fn(v, ...args); return v; };

describe('keyboard steering', () => {
  it('ramps in instead of snapping to full lock', () => {
    expect(kbSteerStep(0, 1, 0, 1 / 60)).toBeLessThan(0.2);
    expect(run(kbSteerStep, 0, 30, 1, 0, 1 / 60)).toBeCloseTo(1, 5); // full lock within half a second when parked
  });
  it('caps the lock at speed so a tap at 120 km/h does not spin the car', () => {
    const atSpeed = run(kbSteerStep, 0, 120, 1, 34, 1 / 60);
    expect(atSpeed).toBeLessThan(0.5);
    expect(atSpeed).toBeGreaterThan(0.3);
  });
  it('returns to centre on release, and faster when reversing direction', () => {
    expect(run(kbSteerStep, 1, 12, 0, 0, 1 / 60)).toBe(0);
    const rev = kbSteerStep(0.8, -1, 0, 1 / 60);
    const rel = kbSteerStep(0.8, 0, 0, 1 / 60);
    expect(rev).toBeLessThan(rel);
  });
});

describe('keyboard throttle', () => {
  it('ramps up over a short time and drops fast', () => {
    expect(kbThrottleStep(0, 1, 1 / 60)).toBeGreaterThan(0.1);
    expect(kbThrottleStep(0, 1, 1 / 60)).toBeLessThan(0.3);
    expect(run(kbThrottleStep, 0, 9, 1, 1 / 60)).toBe(1);
    expect(run(kbThrottleStep, 1, 6, 0, 1 / 60)).toBe(0);
  });
});
