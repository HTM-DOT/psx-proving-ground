import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { generateRegion } from '../src/world/open/region.js';
import { createTraffic, laneOffsetPoint, laneOffset, SPAWN_MIN, SPAWN_FILL, DESPAWN } from '../src/world/open/traffic.js';
import { computePedestrianSwerveSteer } from '../src/game/ai_fleet.js';
import { VEHICLE_SPECS, VEHICLE_ORDER } from '../src/vehicle/vehicle_models.js';

const region = generateRegion(1234, 'high');
const DT = 1 / 60;

function distToLaneLine(e, dir, off, x, z) {
  let best = Infinity;
  for (let i = 1; i < e.pts.length; i++) {
    const a = laneOffsetPoint(e, i, 0, dir, off), b = laneOffsetPoint(e, i, 1, dir, off);
    const dx = b.x - a.x, dz = b.z - a.z, L = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / L));
    best = Math.min(best, Math.hypot(a.x + dx * t - x, a.z + dz * t - z));
  }
  return best;
}

/** How far a car is outside its side of the road: 0 when it sits on a lane line or between its
 *  side's lanes (avenues have two lanes each way and cars change lanes smoothly). */
function laneDistance(car) {
  const e = region.roads.edges[car.edgeId];
  const o0 = laneOffset(e, 0), o1 = laneOffset(e, 1);
  const d0 = distToLaneLine(e, car.dir, o0, car.x, car.z);
  if (Math.abs(o1 - o0) < 1e-3) return d0;
  const d1 = distToLaneLine(e, car.dir, o1, car.x, car.z);
  return Math.max(0, (d0 + d1 - Math.abs(o1 - o0)) / 2);
}

describe('ambient traffic', () => {
  it('drives on its lane, stays near the player and keeps its distance', () => {
    const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: () => false });
    let px = 0, pz = 0;
    const seen = new Map();
    for (let f = 0; f < 600; f++) {
      px += 0.2; // the player drives east slowly
      t.update(px, pz, DT, null);
      const cars = t.cars();
      for (const c of cars) {
        expect(Math.hypot(c.x - px, c.z - pz)).toBeLessThanOrEqual(DESPAWN);
        if (!seen.has(c.id)) {
          seen.set(c.id, true);
          // the first frames fill the streets around a fresh player; after that new cars appear far ahead
          expect(Math.hypot(c.x - px, c.z - pz)).toBeGreaterThanOrEqual(f < 20 ? SPAWN_FILL : SPAWN_MIN - 1);
        }
        // cars crossing a junction follow a curve between two edges, not a lane line
        if (!c.turning) expect(laneDistance(c)).toBeLessThanOrEqual(0.5);
      }
      for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
        const a = cars[i], b = cars[j];
        // a queue standing at a red light packs to about 8 m centre to centre (a ~3.4 m bumper gap)
        if (a.edgeId === b.edgeId && a.dir === b.dir) expect(Math.abs(a.s - b.s)).toBeGreaterThanOrEqual(7.5);
      }
    }
    expect(t.cars().length).toBeGreaterThan(20);
    expect(t.cars().some((c) => c.speed > 5)).toBe(true);
  });
  it('keeps the streets around a player in town busy', () => {
    const metro = region.roads.settlements.find((s) => s.kind === 'metro');
    const t = createTraffic(region, null, { count: 56, seed: 3, onPromote: () => false });
    const counts = [];
    // the game always passes the camera's facing, so cars can also appear out of view behind
    const view = { x: 0, z: -1 };
    for (let f = 0; f < 60 * 40; f++) {
      t.update(metro.x, metro.z, DT, null, null, null, view);
      if (f % 300 === 299) counts.push(t.cars().filter((c) => Math.hypot(c.x - metro.x, c.z - metro.z) < 120).length);
    }
    // every 5 s for 40 s there are several cars within 120 m, not one now and then; traffic is a
    // chaotic system, so one passing lull to 2 cars is allowed, an empty street is not
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(2);
    expect(counts.filter((n) => n < 3).length).toBeLessThanOrEqual(1);
  });
  it('keeps flowing through junctions instead of freezing in front of them', () => {
    const metro = region.roads.settlements.find((s) => s.kind === 'metro');
    const t = createTraffic(region, null, { count: 56, seed: 3, onPromote: () => false });
    for (let f = 0; f < 60 * 60; f++) t.update(metro.x, metro.z, DT, null);
    const cars = t.cars();
    expect(cars.filter((c) => c.speed > 1).length).toBeGreaterThan(cars.length * 0.6);
  });
  it('brakes behind a car parked in its lane instead of ramming it', () => {
    const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: () => true });
    for (let f = 0; f < 5; f++) t.update(0, 0, DT, null);
    // a car on a long enough stretch, with the player stopped 25 m ahead in its lane
    // cars() hands out reused view objects, so keep the id, not the object
    const c0 = { ...t.cars().find((c) => c.speed > 5) };
    const fx = -Math.sin(c0.yaw), fz = -Math.cos(c0.yaw);
    const player = { pos: { x: c0.x + fx * 25, y: 0, z: c0.z + fz * 25 }, yaw: c0.yaw, spec: { halfWidth: 0.9, halfLength: 2.2 } };
    for (let f = 0; f < 60 * 8; f++) t.update(player.pos.x, player.pos.z, DT, player);
    const after = t.cars().find((c) => c.id === c0.id);
    expect(after).toBeDefined(); // never touched the player, so never promoted
    expect(after.speed).toBeLessThan(0.5);
  });
  it('promotes a car the player touches, or leaves it alone when the pool is full', () => {
    for (const accept of [true, false]) {
      const calls = [];
      const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: (car) => { calls.push(car); return accept; } });
      for (let f = 0; f < 5; f++) t.update(0, 0, DT, null);
      const target = { ...t.cars()[0] }; // a copy: cars() reuses its view objects
      const player = { pos: { x: target.x, y: 0, z: target.z }, yaw: target.yaw, spec: { halfWidth: 0.9, halfLength: 2.2 } };
      expect(() => t.update(0, 0, DT, player)).not.toThrow();
      expect(calls.length).toBeGreaterThanOrEqual(1);
      expect(typeof calls[0].specKey).toBe('string');
      if (accept) expect(t.cars().find((c) => c.id === target.id)).toBeUndefined();
      else expect(t.cars().find((c) => c.id === target.id)).toBeDefined();
    }
  });
  it('gives every traffic body mesh an instance colour from the start (4 sculpted archetypes + wheels/lights/shadows)', () => {
    const added = [];
    const t = createTraffic(region, { add: (m) => added.push(m), remove() {} }, { count: 16, seed: 9, onPromote: () => false });
    const bodyMeshes = added.filter((m) => m.name && m.name.startsWith('traffic-') && !['traffic-wheels', 'traffic-lights', 'traffic-brakelights', 'traffic-shadows'].includes(m.name));
    expect(bodyMeshes.length).toBe(4);
    for (const m of bodyMeshes) expect(m.instanceColor).toBeTruthy();
    expect(added.some((m) => m.name === 'traffic-wheels')).toBe(true);
    expect(added.some((m) => m.name === 'traffic-brakelights')).toBe(true);
    expect(added.some((m) => m.name === 'traffic-shadows')).toBe(true);
    t.dispose();
  });
  it('draws the nearest cars with full vehicle models, the rest as simple shapes', () => {
    const added = [];
    const scene = { add: (o) => added.push(o), remove() {} };
    let built = 0;
    const build = () => { built++; const root = new THREE.Group(); return { root, shadow: new THREE.Object3D(), spec: { halfHeight: 0.6, restLength: 0.3 }, setPaintColor() {} }; };
    const t = createTraffic(region, scene, { count: 40, seed: 5, onPromote: () => false, near: { count: 4, radius: 90, build } });
    for (let f = 0; f < 5; f++) t.update(0, 0, DT, null);
    const c0 = t.cars()[0];
    const px = c0.x + 10, pz = c0.z; // stand next to a car
    for (let f = 0; f < 3; f++) t.update(px, pz, DT, null);
    const cars = t.cars();
    const near = cars.map((c) => ({ c, d: Math.hypot(c.x - px, c.z - pz) })).filter((o) => o.d <= 90).sort((a, b) => a.d - b.d).slice(0, 4);
    expect(near.length).toBeGreaterThan(0);
    const roots = added.filter((o) => o.isGroup);
    expect(built).toBeLessThanOrEqual(4 * 3); // a fixed pool, never one model per car
    for (const { c } of near) {
      expect(roots.some((r) => r.visible && Math.hypot(r.position.x - c.x, r.position.z - c.z) < 0.5), 'model for car ' + c.id).toBe(true);
    }
    expect(roots.filter((r) => r.visible).length).toBe(near.length);
    const shapes = added.filter((o) => o.isInstancedMesh && ['traffic-sedan', 'traffic-hatch', 'traffic-van', 'traffic-pickup'].includes(o.name)).reduce((n, m) => n + m.count, 0);
    expect(shapes).toBe(cars.length - near.length);
    t.dispose();
  });
  it('is deterministic for a seed', () => {
    const run = () => { const t = createTraffic(region, null, { count: 16, seed: 9, onPromote: () => false }); for (let f = 0; f < 120; f++) t.update(f, 0, DT, null); return JSON.stringify(t.cars()); };
    expect(run()).toBe(run());
  });

  it('PROP-82: swerves AWAY from a pedestrian ahead, monotonically increasing lateral separation', () => {
    // Engine forward is (-sin yaw, -cos yaw) = (0, -1) at yaw=0. +steer turns right (+X), -steer turns left (-X).
    const resLeft = computePedestrianSwerveSteer({ pos: { x: 0, z: 0 }, yaw: 0 }, { x: -1.2, z: -8 }, 0);
    expect(resLeft.signedLat).toBeGreaterThan(0);
    expect(resLeft.steer).toBeGreaterThan(0); // walker on left -> steer right (+X)
    const resRight = computePedestrianSwerveSteer({ pos: { x: 0, z: 0 }, yaw: 0 }, { x: 1.2, z: -8 }, 0);
    expect(resRight.signedLat).toBeLessThan(0);
    expect(resRight.steer).toBeLessThan(0); // walker on right -> steer left (-X)
    for (const side of [1, -1]) {
      const sim = { pos: { x: 0, z: 0 }, yaw: 0 };
      const walker = { x: side * 1.5, z: -8 };
      let prevSep = Math.abs(walker.x - sim.pos.x);
      for (let step = 0; step < 10; step++) {
        const res = computePedestrianSwerveSteer(sim, walker, 0);
        sim.pos.x += res.steer * 0.2;
        const sep = Math.abs(walker.x - sim.pos.x);
        expect(sep).toBeGreaterThan(prevSep);
        prevSep = sep;
      }
    }
  });
  it('PROP-84: all 8 VEHICLE_SPECS keep yHoodFront above tire top (yHub + wheelRadius)', () => {
    for (const key of VEHICLE_ORDER) {
      const spec = VEHICLE_SPECS[key];
      expect(spec.bodyStations).toBeDefined();
      const yHub = -spec.halfHeight + spec.wheelRadius;
      const tireTop = yHub + spec.wheelRadius;
      expect(spec.bodyStations.yHoodFront).toBeGreaterThan(tireTop);
      if (key === 'monster99') {
        expect(spec.bodyStations.yHoodFront).toBeGreaterThan(tireTop + 0.18);
      }
    }
  });
});
