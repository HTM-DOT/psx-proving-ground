import { describe, it, expect } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { buildOpenWorldMap } from '../src/world/open/open_world_map.js';

const region = generateRegion(1234, 'high');
const FIELDS = ['mapId', 'mapBounds', 'getGroundInfo', 'sampleHeight', 'sampleSurface', 'colliders', 'zones', 'spawns', 'targetPath', 'propSpawns', 'gadgetSpawns', 'group', 'dispose', 'update', 'respawnPoint', 'isOutOfBounds'];

describe('open-world map', () => {
  const track = buildOpenWorldMap(null, null, { seed: 1234, detail: 'high', region });
  it('exposes the whole map interface', () => {
    for (const f of FIELDS) expect(track[f], f).toBeDefined();
    expect(track.mapId).toBe('cityCross');
    expect(track.mapBounds).toEqual({ minX: -4400, maxX: 4400, minZ: -4400, maxZ: 4400 });
    expect(track.zones.length).toBe(region.roads.settlements.length);
    for (const z of track.zones) { expect(typeof z.name).toBe('string'); expect(z.radius).toBeGreaterThan(0); }
  });
  it('spawns the player on asphalt in the city', () => {
    const p = track.spawns.player;
    expect(track.sampleSurface(p.x, p.z)).toBe('asphalt');
    expect(Math.hypot(p.x, p.z)).toBeLessThan(200);
    expect(p.y).toBeGreaterThan(track.sampleHeight(p.x, p.z));
  });
  it('puts AI spawns on roads 150-400 m from the player after an update', () => {
    const before = track.spawns.aiSpawns;
    track.update(800, 300, 0, 0.016);
    expect(track.spawns.aiSpawns).toBe(before);
    expect(track.spawns.aiSpawns.length).toBe(8); // two per quadrant, for more pursuit units
    for (const s of track.spawns.aiSpawns) {
      const d = Math.hypot(s.x - 800, s.z - 300);
      expect(d).toBeGreaterThanOrEqual(150);
      expect(d).toBeLessThanOrEqual(400);
      expect(['asphalt', 'dirt']).toContain(track.sampleSurface(s.x, s.z));
    }
    let len = 0;
    for (let i = 1; i < track.targetPath.length; i++) len += Math.hypot(track.targetPath[i].x - track.targetPath[i - 1].x, track.targetPath[i].z - track.targetPath[i - 1].z);
    expect(len).toBeGreaterThan(1500);
    // the target route is laid once from the start, not rebuilt every time the player moves
    const p0 = track.spawns.player;
    expect(Math.hypot(track.targetPath[0].x - p0.x, track.targetPath[0].z - p0.z)).toBeLessThan(300);
  });
  it('respawns from the sea onto a paved road on land', () => {
    const r = track.respawnPoint(4300, 0);
    expect(track.sampleSurface(r.x, r.z)).toBe('asphalt');
    expect(region.terrain.sample(r.x, r.z)).toBeGreaterThan(0.5);
    expect(Number.isFinite(r.yaw)).toBe(true);
    expect(r.y).toBeGreaterThan(track.sampleHeight(r.x, r.z));
  });
  it('knows when the player is out of bounds', () => {
    expect(track.isOutOfBounds(4300, -5, 0)).toBe(true);
    expect(track.isOutOfBounds(-4000, 300, 0)).toBe(true);
    expect(track.isOutOfBounds(0, 4500 + 0, 4500)).toBe(true);
    const p = track.spawns.player;
    expect(track.isOutOfBounds(p.x, p.y, p.z)).toBe(false);
  });
  it('puts gadgets, props and hazards at the generated sites', () => {
    const sites = region.lots.keys().flatMap((k) => region.lots.get(...k.split(',').map(Number)).sites);
    const near = (p) => sites.some((s) => Math.hypot(p.x - s.x, p.z - s.z) <= s.radius + 2);
    expect(new Set(track.gadgetSpawns.map((g) => g.kind))).toEqual(new Set(['pendulum', 'crusher', 'launcher']));
    expect(track.propSpawns.length).toBeGreaterThanOrEqual(8);
    expect(track.hazardLayout.length).toBeGreaterThanOrEqual(3);
    expect(track.extrasLayout.length).toBeGreaterThanOrEqual(4);
    for (const p of [...track.gadgetSpawns, ...track.propSpawns, ...track.hazardLayout, ...track.extrasLayout]) expect(near(p)).toBe(true);
  });
  it('disposes cleanly and builds again from the same region', () => {
    track.update(0, 0, 0, 0.016);
    track.dispose();
    expect(track.group.children.length).toBe(0);
    expect(track.colliders.length).toBe(0);
    const again = buildOpenWorldMap(null, null, { seed: 1234, detail: 'high', region });
    again.update(0, 0, 0, 0.016);
    expect(again.colliders.length).toBeGreaterThan(0);
    again.dispose();
  });
});
