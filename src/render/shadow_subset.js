/**
 * R10: shadow subsets. A merged mesh can put its shadow-casting triangles first in the index; the shadow pass
 * then draws only that prefix while the main pass draws the whole mesh. Saves shadow triangles without an extra
 * draw call or a second copy of the vertices.
 */
const subsets = new Set();

function onDispose(e) {
  subsets.delete(e.target);
  e.target.removeEventListener('dispose', onDispose);
}

/**
 * @param {import('three').BufferGeometry} geometry
 * @param {number} indexCount how many indices, from the start, cast shadows
 */
export function setShadowSubset(geometry, indexCount) {
  if (!geometry || !(indexCount > 0)) return;
  geometry.userData.shadowIndexCount = indexCount;
  if (!subsets.has(geometry)) {
    subsets.add(geometry);
    geometry.addEventListener('dispose', onDispose);
  }
}

export function shadowSubsetCount() { return subsets.size; }

/** Wraps the renderer's shadow pass so registered geometries draw only their casters there. */
export function installShadowSubset(renderer) {
  const sm = renderer && renderer.shadowMap;
  if (!sm || sm.__shadowSubset) return;
  const orig = sm.render;
  sm.render = function (lights, scene, camera) {
    for (const g of subsets) g.drawRange.count = g.userData.shadowIndexCount;
    try {
      return orig.call(this, lights, scene, camera);
    } finally {
      for (const g of subsets) g.drawRange.count = Infinity;
    }
  };
  sm.__shadowSubset = true;
}
