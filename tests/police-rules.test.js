import { describe, it, expect } from 'vitest';
import AIFleet from '../src/game/ai_fleet.js';

describe('wanted level rules', () => {
  it('turns heat points into stars at a fixed step, capped at five', () => {
    const step = AIFleet.HEAT_PER_STAR;
    expect(AIFleet.starsForPoints(1)).toBe(1);
    expect(AIFleet.starsForPoints(step - 1)).toBe(1);
    expect(AIFleet.starsForPoints(step)).toBe(2);
    expect(AIFleet.starsForPoints(step * 2 + 5)).toBe(3);
    expect(AIFleet.starsForPoints(99999)).toBe(5);
  });
  it('a single witness call (100 points) is one star, not two', () => {
    expect(AIFleet.starsForPoints(100)).toBe(1);
  });
  it('more stars mean a longer escape and a bigger search area', () => {
    for (let s = 1; s < 5; s++) {
      expect(AIFleet.evadeSecondsForStars(s + 1)).toBeGreaterThan(AIFleet.evadeSecondsForStars(s));
      expect(AIFleet.searchRadiusForStars(s + 1)).toBeGreaterThan(AIFleet.searchRadiusForStars(s));
    }
  });
});

describe('ray against a rotated box', () => {
  const box = { cx: 0, cz: 20, hx: 30, hz: 2, yaw: 0 };
  it('hits a long thin wall straight ahead at its near face', () => {
    const t = AIFleet.rayHitsCollider(0, 0, 0, 1, 50, box, 0);
    expect(t).toBeCloseTo(18, 3);
  });
  it('misses when driving parallel beside a long building (no fake circle around it)', () => {
    // 4 m beside the wall face, heading along it: the old circle test saw a 30 m blob here
    const t = AIFleet.rayHitsCollider(-25, 26, 1, 0, 40, box, 0.5);
    expect(t).toBe(-1);
  });
  it('respects the box rotation', () => {
    const rotated = { cx: 0, cz: 20, hx: 30, hz: 2, yaw: Math.PI / 2 };
    // turned 90 degrees the wall runs along z (from z = -10 to 50), so from z = -20 it is 10 m away
    expect(AIFleet.rayHitsCollider(0, -20, 0, 1, 80, rotated, 0)).toBeCloseTo(10, 3);
    expect(AIFleet.rayHitsCollider(0, -20, 0, 1, 80, box, 0)).toBeCloseTo(38, 3);
  });
  it('stops at maxT', () => {
    expect(AIFleet.rayHitsCollider(0, 0, 0, 1, 10, box, 0)).toBe(-1);
  });
});

describe('what a patrol officer sees', () => {
  // yaw 0 faces -z in this game
  it('sees anything right beside the car, even behind it', () => {
    expect(AIFleet.patrolViewCovers(0, 0, 0, 0, 10)).toBe(true);
    expect(AIFleet.patrolViewCovers(0, 0, 0, 9, 0)).toBe(true);
  });
  it('sees ahead through the windscreen out to 60 m', () => {
    expect(AIFleet.patrolViewCovers(0, 0, 0, 0, -55)).toBe(true);
    expect(AIFleet.patrolViewCovers(0, 0, 0, 30, -30)).toBe(true);
  });
  it('misses what happens behind it or too far away', () => {
    expect(AIFleet.patrolViewCovers(0, 0, 0, 0, 30)).toBe(false);
    expect(AIFleet.patrolViewCovers(0, 0, 0, 40, 5)).toBe(false);
    expect(AIFleet.patrolViewCovers(0, 0, 0, 0, -70)).toBe(false);
  });
  it('turns with the car', () => {
    // facing +x (yaw -90 degrees): a point 40 m to +x is ahead, 40 m to -x is behind
    expect(AIFleet.patrolViewCovers(0, 0, -Math.PI / 2, 40, 0)).toBe(true);
    expect(AIFleet.patrolViewCovers(0, 0, -Math.PI / 2, -40, 0)).toBe(false);
  });
});

describe('where a unit can pull up beside a stopped suspect', () => {
  // a building wall running along x at z = 10..14, as track.collidersNear would return it
  const wall = { cx: 0, cz: 12, hx: 20, hz: 2, yaw: 0, solid: true };
  const track = { collidersNear: () => [wall, { cx: 0, cz: -30, hx: 2, hz: 2, solid: false }] };
  it('rejects a spot inside the building next to the player', () => {
    expect(AIFleet.spotBlocked(track, 0, 11, 1.2)).toBe(true);
    expect(AIFleet.spotBlocked(track, 0, 9.2, 1.2)).toBe(true); // too close for a car's width
  });
  it('accepts the open side of the street and ignores colliders that are not solid', () => {
    expect(AIFleet.spotBlocked(track, 0, 4, 1.2)).toBe(false);
    expect(AIFleet.spotBlocked(track, 0, -30, 1.2)).toBe(false);
  });
  it('treats a map without colliders as open', () => {
    expect(AIFleet.spotBlocked(null, 0, 0, 1.2)).toBe(false);
  });
});
