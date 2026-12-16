import { describe, it, expect, vi } from 'vitest';
import * as THREE from 'three';
import { generateRegion } from '../src/world/open/region.js';
import { createOpenMaterials } from '../src/world/open/materials.js';
import { createStreamer } from '../src/world/open/streamer.js';

const region = generateRegion(1234, 'high');
const mats = createOpenMaterials(null);
const lodOf = (parent) => new Map(parent.children.map((g) => { const m = g.name.match(/chunk (-?\d+),(-?\d+) lod(\d)/); return [m[1] + ',' + m[2], +m[3]]; }));
const validCollider = (c) => Number.isFinite(c.cy) && Number.isFinite(c.hy) && c.hy > 0 && typeof c.solid === 'boolean' && Number.isFinite(c.yaw);

// colliders come from whole chunks within COLLIDER_RADIUS (480 m), so police sight lines stay solid;
// a chunk ring that size reaches ~650 m at its corners, still nowhere near the whole map
describe('chunk streamer', () => {
  it('fills colliders around the player before any mesh exists', () => {
    const parent = new THREE.Group();
    const s = createStreamer(region, parent, mats);
    s.update(0, 0, 0);
    expect(s.colliders.length).toBeGreaterThan(50);
    for (const c of s.colliders) { expect(Math.hypot(c.cx, c.cz)).toBeLessThan(700); expect(validCollider(c)).toBe(true); }
    // buildings and parked cars stop cars; benches and bins only stop people
    expect(s.colliders.filter((c) => c.label === 'parked').every((c) => c.solid)).toBe(true);
    expect(s.colliders.filter((c) => c.label === 'bench').every((c) => !c.solid)).toBe(true);
    expect(s.colliders.some((c) => c.label === 'tree')).toBe(true);
  });
  it('builds a bounded number of chunks per update, nearest first, until LOD0 surrounds the player', () => {
    const parent = new THREE.Group();
    const add = vi.spyOn(parent, 'add');
    const s = createStreamer(region, parent, mats, { buildsPerUpdate: 2 });
    let calls = 0;
    for (let i = 0; i < 80; i++) { const before = add.mock.calls.length; s.update(0, 0, 0); expect(add.mock.calls.length - before).toBeLessThanOrEqual(2); calls++; }
    const lods = lodOf(parent);
    for (let cx = -3; cx <= 3; cx++) for (let cz = -3; cz <= 3; cz++) {
      if (Math.hypot((cx + 0.5) * 256, (cz + 0.5) * 256) < 320) expect(lods.get(cx + ',' + cz)).toBe(0);
    }
    expect(s.loadedCount()).toBe(parent.children.length);
    expect(calls).toBe(80);
  });
  it('builds the first chunk under the player, then ahead before behind', () => {
    const parent = new THREE.Group();
    const s = createStreamer(region, parent, mats, { buildsPerUpdate: 1 });
    s.update(128, 128, Math.PI);
    expect(parent.children[0].name).toMatch(/chunk 0,0 /);
    for (let i = 0; i < 3; i++) s.update(128, 128, Math.PI);
    const names = parent.children.map((g) => g.name);
    expect(names.some((n) => /chunk 0,1 /.test(n))).toBe(true); // cars face (-sin yaw, -cos yaw): yaw PI looks toward +z
    expect(names.some((n) => /chunk 0,-1 /.test(n))).toBe(false);
  });
  it('keeps the same collider array across a teleport and refills it at once', () => {
    const parent = new THREE.Group();
    const s = createStreamer(region, parent, mats);
    const list = s.colliders;
    s.update(0, 0, 0);
    s.update(1500, 0, 0);
    expect(s.colliders).toBe(list);
    expect(list.length).toBeGreaterThan(0);
    for (const c of list) { expect(Math.hypot(c.cx - 1500, c.cz)).toBeLessThan(700); expect(validCollider(c)).toBe(true); }
  });
  it('dispose empties the parent and the colliders', () => {
    const parent = new THREE.Group();
    const s = createStreamer(region, parent, mats);
    for (let i = 0; i < 5; i++) s.update(0, 0, 0);
    s.dispose();
    expect(parent.children.length).toBe(0);
    expect(s.colliders.length).toBe(0);
  });
});
