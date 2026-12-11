import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { generateRegion } from '../src/world/open/region.js';
import { createTraffic, laneOffsetPoint } from '../src/world/open/traffic.js';

const region = generateRegion(1234, 'high');
const DT = 1 / 60;

function laneDistance(car) {
  const e = region.roads.edges[car.edgeId];
  let best = Infinity;
  for (let i = 1; i < e.pts.length; i++) {
    const a = laneOffsetPoint(e, i, 0, car.dir), b = laneOffsetPoint(e, i, 1, car.dir);
    const dx = b.x - a.x, dz = b.z - a.z, L = dx * dx + dz * dz || 1;
    const t = Math.max(0, Math.min(1, ((car.x - a.x) * dx + (car.z - a.z) * dz) / L));
    best = Math.min(best, Math.hypot(a.x + dx * t - car.x, a.z + dz * t - car.z));
  }
  return best;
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
        expect(Math.hypot(c.x - px, c.z - pz)).toBeLessThanOrEqual(500);
        if (!seen.has(c.id)) { seen.set(c.id, true); if (f > 0) expect(Math.hypot(c.x - px, c.z - pz)).toBeGreaterThanOrEqual(120); }
        expect(laneDistance(c)).toBeLessThanOrEqual(0.5);
      }
      for (let i = 0; i < cars.length; i++) for (let j = i + 1; j < cars.length; j++) {
        const a = cars[i], b = cars[j];
        if (a.edgeId === b.edgeId && a.dir === b.dir) expect(Math.abs(a.s - b.s)).toBeGreaterThanOrEqual(8);
      }
    }
    expect(t.cars().length).toBeGreaterThan(20);
    expect(t.cars().some((c) => c.speed > 5)).toBe(true);
  });
  it('promotes a car the player touches, or leaves it alone when the pool is full', () => {
    for (const accept of [true, false]) {
      const calls = [];
      const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: (car) => { calls.push(car); return accept; } });
      for (let f = 0; f < 5; f++) t.update(0, 0, DT, null);
      const target = t.cars()[0];
      const player = { pos: { x: target.x, y: 0, z: target.z }, yaw: target.yaw, spec: { halfWidth: 0.9, halfLength: 2.2 } };
      expect(() => t.update(0, 0, DT, player)).not.toThrow();
      expect(calls.length).toBeGreaterThanOrEqual(1);
      expect(typeof calls[0].specKey).toBe('string');
      if (accept) expect(t.cars().find((c) => c.id === target.id)).toBeUndefined();
      else expect(t.cars().find((c) => c.id === target.id)).toBeDefined();
    }
  });
  it('gives every traffic mesh an instance colour from the start (shared material program)', () => {
    const added = [];
    const t = createTraffic(region, { add: (m) => added.push(m), remove() {} }, { count: 16, seed: 9, onPromote: () => false });
    expect(added.length).toBe(3);
    for (const m of added) expect(m.instanceColor).toBeTruthy();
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
    const shapes = added.filter((o) => o.isInstancedMesh).reduce((n, m) => n + m.count, 0);
    expect(shapes).toBe(cars.length - near.length);
    t.dispose();
  });
  it('is deterministic for a seed', () => {
    const run = () => { const t = createTraffic(region, null, { count: 16, seed: 9, onPromote: () => false }); for (let f = 0; f < 120; f++) t.update(f, 0, DT, null); return JSON.stringify(t.cars()); };
    expect(run()).toBe(run());
  });
});
