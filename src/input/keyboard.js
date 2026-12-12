import { clamp } from '../shared/math.js';

// Digital keys -> smooth analog inputs. Called every frame from the main loop (src/main.js).

/**
 * Steering from A/D or arrows. `raw` is -1, 0 or 1; `speedMs` is horizontal speed in m/s.
 * Ramps towards a lock that shrinks with speed, recentres on release, reverses quickly.
 */
export function kbSteerStep(current, raw, speedMs, dt) {
  const spd = clamp(speedMs / 34, 0, 1);
  if (raw === 0) {
    const rate = (6 + spd * 4) * dt;
    return Math.abs(current) <= rate ? 0 : current - Math.sign(current) * rate;
  }
  const lock = 1 - spd * 0.6; // 1.0 parked, 0.4 at ~120 km/h
  const opposing = current !== 0 && Math.sign(raw) !== Math.sign(current);
  const rate = (opposing ? 9 : 3.5 - spd * 1.6) * dt;
  const target = raw * lock;
  if (Math.abs(target - current) <= rate) return target;
  return current + Math.sign(target - current) * rate;
}

/** Throttle from W/up: short ramp in (~0.14 s), quick release (~0.08 s). */
export function kbThrottleStep(current, raw, dt) {
  if (raw > 0) return Math.min(1, current + 7 * dt);
  return Math.max(0, current - 12 * dt);
}
