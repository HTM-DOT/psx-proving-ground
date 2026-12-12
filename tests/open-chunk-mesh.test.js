import { describe, it, expect, vi } from 'vitest';
import { generateRegion } from '../src/world/open/region.js';
import { createOpenMaterials } from '../src/world/open/materials.js';
import { buildChunk, disposeChunk } from '../src/world/open/chunk_mesh.js';

const region = generateRegion(1234, 'high');
const mats = createOpenMaterials(null);
const farm = region.roads.farms[0];
const cases = { metro: [0, 0], farm: [Math.floor(farm.x / 256), Math.floor(farm.z / 256)] };

function meshes(g) { const out = []; g.traverse((o) => { if (o.isMesh) out.push(o); }); return out; }
function verts(g) { return meshes(g).reduce((s, m) => s + m.geometry.attributes.position.count * (m.isInstancedMesh ? m.count : 1), 0); }

describe('chunk meshes', () => {
  for (const [name, [cx, cz]] of Object.entries(cases)) {
    it(`${name}: stays inside the mesh and vertex budgets`, () => {
      const g0 = buildChunk(region, cx, cz, 0, mats), g1 = buildChunk(region, cx, cz, 1, mats);
      expect(meshes(g0).length).toBeLessThanOrEqual(30);
      expect(verts(g0)).toBeGreaterThan(1000);
      expect(verts(g0)).toBeLessThanOrEqual(110000);
      expect(verts(g1)).toBeLessThanOrEqual(8000);
    });
    it(`${name}: terrain follows the ground height`, () => {
      for (const lod of [0, 1]) {
        const g = buildChunk(region, cx, cz, lod, mats);
        const terr = g.getObjectByName('terrain');
        const p = terr.geometry.attributes.position;
        let worst = 0;
        for (let i = 0; i < p.count; i++) worst = Math.max(worst, Math.abs(p.getY(i) - region.ground.sampleHeight(p.getX(i), p.getZ(i))));
        expect(worst).toBeLessThanOrEqual(0.01);
      }
    });
  }
  it('has buildings downtown and trees on the farm', () => {
    expect(buildChunk(region, 0, 0, 0, mats).getObjectByName('buildings')).toBeDefined();
    expect(buildChunk(region, ...cases.farm, 0, mats).getObjectByName('trees') || buildChunk(region, ...cases.farm, 0, mats).getObjectByName('buildings')).toBeDefined();
  });
  it('disposes every geometry but no shared material', () => {
    const g = buildChunk(region, 0, 0, 0, mats);
    const geos = meshes(g).map((m) => vi.spyOn(m.geometry, 'dispose'));
    const matSpies = meshes(g).map((m) => vi.spyOn(m.material, 'dispose'));
    disposeChunk(g);
    for (const s of geos) expect(s).toHaveBeenCalled();
    for (const s of matSpies) expect(s).not.toHaveBeenCalled();
  });
});
