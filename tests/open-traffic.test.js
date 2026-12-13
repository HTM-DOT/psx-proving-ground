import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import { generateRegion } from '../src/world/open/region.js';
import { createTraffic, laneOffsetPoint, SPAWN_MIN, SPAWN_FILL, DESPAWN } from '../src/world/open/traffic.js';

const region = generateRegion(1234, 'high');
const DT = 1 / 60;

function laneLen(c) {
  const e = region.roads.edges[c.edgeId];
  let L = 0;
  for (let i = 1; i < e.pts.length; i++) L += Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z);
  return L;
}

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
        expect(Math.hypot(c.x - px, c.z - pz)).toBeLessThanOrEqual(DESPAWN);
        if (!seen.has(c.id)) {
          seen.set(c.id, true);
          // the first frames fill the streets around a fresh player; after that new cars appear far ahead
          expect(Math.hypot(c.x - px, c.z - pz)).toBeGreaterThanOrEqual(f < 20 ? SPAWN_FILL : SPAWN_MIN - 1);
        }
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
  it('keeps the streets around a player in town busy', () => {
    const metro = region.roads.settlements.find((s) => s.kind === 'metro');
    const t = createTraffic(region, null, { count: 56, seed: 3, onPromote: () => false });
    const counts = [];
    for (let f = 0; f < 60 * 40; f++) {
      t.update(metro.x, metro.z, DT, null);
      if (f % 300 === 299) counts.push(t.cars().filter((c) => Math.hypot(c.x - metro.x, c.z - metro.z) < 120).length);
    }
    // every 5 s for 40 s there are several cars within 120 m, not one now and then
    expect(Math.min(...counts)).toBeGreaterThanOrEqual(3);
  });
  it('keeps flowing through junctions instead of freezing in front of them', () => {
    const metro = region.roads.settlements.find((s) => s.kind === 'metro');
    const t = createTraffic(region, null, { count: 56, seed: 3, onPromote: () => false });
    for (let f = 0; f < 60 * 60; f++) t.update(metro.x, metro.z, DT, null);
    const cars = t.cars();
    expect(cars.filter((c) => c.speed > 1).length).toBeGreaterThan(cars.length * 0.6);
  });
  it('brakes behind a car parked in its lane, honks, then goes round it', () => {
    let promoted = 0;
    const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: () => { promoted++; return true; } });
    // a car on a long enough stretch, with the player stopped 25 m ahead in its lane
    const ok = (c) => c.speed > 5 && region.roads.edges[c.edgeId].kind !== 'highway' && laneLen(c) - c.s > 90;
    let c0 = null;
    for (let f = 0; f < 600 && !c0; f++) { t.update(0, 0, DT, null); c0 = t.cars().find(ok); }
    const fx = -Math.sin(c0.yaw), fz = -Math.cos(c0.yaw);
    const player = { pos: { x: c0.x + fx * 25, y: 0, z: c0.z + fz * 25 }, yaw: c0.yaw, spec: { halfWidth: 0.9, halfLength: 2.2 } };
    const honks = [];
    let maxOff = 0;
    for (let f = 0; f < 60 * 4; f++) honks.push(...(t.update(player.pos.x, player.pos.z, DT, player) || []).filter((e) => e.id === c0.id));
    const held = t.cars().find((c) => c.id === c0.id);
    expect(held.speed).toBeLessThan(0.5); // stopped behind it instead of ramming it
    expect(honks.length).toBeGreaterThan(0);
    expect(honks[0].at).toBe('playercar');
    for (let f = 0; f < 60 * 16; f++) {
      honks.push(...(t.update(player.pos.x, player.pos.z, DT, player) || []).filter((e) => e.id === c0.id));
      const c = t.cars().find((q) => q.id === c0.id);
      if (!c) break;
      maxOff = Math.max(maxOff, laneDistance(c));
    }
    const after = t.cars().find((c) => c.id === c0.id);
    expect(after).toBeDefined(); // never touched the player, so never promoted
    expect(promoted).toBe(0);
    expect(maxOff).toBeGreaterThan(2.5); // pulled out into the other lane
    expect((after.x - player.pos.x) * fx + (after.z - player.pos.z) * fz).toBeGreaterThan(5); // and got past
    expect(laneDistance(after)).toBeLessThan(0.3); // back in its own lane
    expect(honks.length).toBeLessThanOrEqual(4);
  });
  it('waits a few seconds for someone crossing before honking', () => {
    const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: () => false });
    for (let f = 0; f < 5; f++) t.update(0, 0, DT, null);
    const c0 = t.cars().find((c) => c.speed > 5 && region.roads.edges[c.edgeId].kind !== 'highway');
    const fx = -Math.sin(c0.yaw), fz = -Math.cos(c0.yaw);
    const w = { x: c0.x + fx * 20, z: c0.z + fz * 20 };
    const first = (who) => { let at = -1; for (let f = 0; f < 60 * 6 && at < 0; f++) if ((t.update(w.x, w.z, DT, null, [], [who]) || []).some((e) => e.id === c0.id)) at = f / 60; return at; };
    const npc = first(w);
    expect(npc).toBeGreaterThan(3); // a pedestrian gets some grace
    const t2 = createTraffic(region, null, { count: 40, seed: 5, onPromote: () => false });
    for (let f = 0; f < 5; f++) t2.update(0, 0, DT, null);
    let at = -1, kind = null;
    for (let f = 0; f < 60 * 6 && at < 0; f++) { const ev = (t2.update(w.x, w.z, DT, null, [], [{ ...w, player: true }]) || []).find((e) => e.id === c0.id); if (ev) { at = f / 60; kind = ev.at; } }
    expect(at).toBeGreaterThan(0);
    expect(at).toBeLessThan(npc); // the player standing there gets honked at sooner
    expect(kind).toBe('player');
  });
  it('slows and pulls over toward the curb for a police car coming up behind with its siren on', () => {
    const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: () => false });
    for (let f = 0; f < 5; f++) t.update(0, 0, DT, null);
    const c0 = t.cars().find((c) => c.speed > 5 && region.roads.edges[c.edgeId].kind !== 'highway' && c.len - c.s > 60);
    expect(c0).toBeTruthy();
    const fx = -Math.sin(c0.yaw), fz = -Math.cos(c0.yaw), rx = Math.cos(c0.yaw), rz = -Math.sin(c0.yaw);
    const x0 = c0.x, z0 = c0.z;
    let c = c0;
    for (let f = 0; f < 60 * 2; f++) {
      // the siren follows 20 m behind it, closing in
      const siren = { x: c.x - fx * 20, z: c.z - fz * 20, vx: fx * 15, vz: fz * 15 };
      t.update(0, 0, DT, null, [], [], [siren]);
      c = t.cars().find((o) => o.id === c0.id);
    }
    expect(c.yielding).toBe(true);
    expect(c.speed).toBeLessThan(3);
    expect(c.pull).toBeGreaterThan(0.9);
    // shifted to its right of where its lane would put it
    expect((c.x - x0) * rx + (c.z - z0) * rz).toBeGreaterThan(0.5);
    // once the siren has gone it carries on
    for (let f = 0; f < 60 * 6; f++) t.update(0, 0, DT, null);
    c = t.cars().find((o) => o.id === c0.id);
    expect(c.yielding).toBe(false);
    expect(c.pull).toBeLessThan(0.05);
    expect(c.speed).toBeGreaterThan(4);
  });

  it('ignores a police car driving away from it', () => {
    const t = createTraffic(region, null, { count: 40, seed: 5, onPromote: () => false });
    for (let f = 0; f < 5; f++) t.update(0, 0, DT, null);
    const c0 = t.cars().find((c) => c.speed > 5 && region.roads.edges[c.edgeId].kind !== 'highway');
    const fx = -Math.sin(c0.yaw), fz = -Math.cos(c0.yaw);
    for (let f = 0; f < 30; f++) t.update(0, 0, DT, null, [], [], [{ x: c0.x + fx * 15, z: c0.z + fz * 15, vx: fx * 15, vz: fz * 15 }]);
    expect(t.cars().find((o) => o.id === c0.id).yielding).toBe(false);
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
    const bodies = added.filter((m) => !m.name.startsWith('traffic-lamps'));
    expect(bodies.length).toBe(3);
    for (const m of bodies) expect(m.instanceColor).toBeTruthy();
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
    const shapes = added.filter((o) => o.isInstancedMesh && !o.name.startsWith('traffic-lamps')).reduce((n, m) => n + m.count, 0);
    expect(shapes).toBe(cars.length - near.length);
    t.dispose();
  });
  it('is deterministic for a seed', () => {
    const run = () => { const t = createTraffic(region, null, { count: 16, seed: 9, onPromote: () => false }); for (let f = 0; f < 120; f++) t.update(f, 0, DT, null); return JSON.stringify(t.cars()); };
    expect(run()).toBe(run());
  });
});
