import * as THREE from 'three';

// Headlights at night, as the PSX did them: the light a car throws on the road ahead is a
// dithered patch laid on the ground in front of it (vertex lighting can't show a spotlight on a
// big road polygon), and its tail lamps leave a faint red glow on the road behind. One instanced
// mesh of each for every car near the player: their own, the traffic, the AI.

const BAYER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5];
export const BEAM_LEN = 15, BEAM_W = 6.4;
const TAIL_LEN = 1.8, TAIL_W = 2.2;
const MAX = 96;

function dataTex(w, h, fn) {
  const data = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const a = fn((x + 0.5) / w, (y + 0.5) / h);
    const k = Math.floor(Math.min(8, a * 8 + BAYER[(y % 4) * 4 + (x % 4)] / 16)) / 8; // 8 dithered steps
    const i = (y * w + x) * 4;
    data[i] = data[i + 1] = data[i + 2] = Math.round(255 * k); data[i + 3] = 255;
  }
  return data;
}

/**
 * Brightness of the headlight patch: u across (0..1), v away from the car (0 at the bumper).
 * Two lamps' lobes that spread and merge with distance, brightest a few metres out, fading to nothing.
 */
export function beamAt(u, v) {
  const x = u * 2 - 1;
  // at the bumper the light is as wide as the lamps; out on the road it widens to the lane
  const spread = 0.1 + 0.8 * v ** 0.75;
  const lobe = (c) => Math.max(0, 1 - ((x - c * 0.3 * (1 - v)) / spread) ** 2);
  const across = Math.min(1, Math.max(lobe(-1), lobe(1)) * 1.15);
  const t = Math.min(1, v / 0.28), rise = t * t * (3 - 2 * t); // low beams land a few metres out
  const along = rise * (1 - v) ** 1.25;
  return across * along * 1.25;
}
/** A soft oval: the red the tail lamps leave on the road. */
export function tailAt(u, v) {
  const r = Math.hypot((u - 0.5) * 2, (v - 0.5) * 2);
  return Math.max(0, 1 - r) ** 1.8;
}

function tex(w, h, fn) {
  const t = new THREE.DataTexture(dataTex(w, h, fn), w, h, THREE.RGBAFormat);
  t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
  t.needsUpdate = true;
  return t;
}

/** A flat quad lying on the ground, its near edge at the origin and running out along -z (forward). */
function quad(w, len, behind) {
  const g = new THREE.PlaneGeometry(w, len);
  g.rotateX(-Math.PI / 2); // +v now runs to -z
  g.translate(0, 0, behind ? len / 2 : -len / 2);
  return g;
}

/**
 * @param {THREE.Scene} scene
 */
export function createCarLights(scene) {
  const beamMat = new THREE.MeshBasicMaterial({ map: tex(64, 128, beamAt), color: 0x000000, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
  const tailMat = new THREE.MeshBasicMaterial({ map: tex(32, 32, tailAt), color: 0x000000, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -6 });
  const beams = new THREE.InstancedMesh(quad(BEAM_W, BEAM_LEN, false), beamMat, MAX);
  const tails = new THREE.InstancedMesh(quad(TAIL_W, TAIL_LEN, true), tailMat, MAX);
  for (const m of [beams, tails]) { m.count = 0; m.frustumCulled = false; m.renderOrder = 2; scene.add(m); }
  beams.name = 'car-beams'; tails.name = 'car-tails';
  const _m = new THREE.Matrix4(), _p = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ'), _s = new THREE.Vector3(1, 1, 1);

  /** Lay a quad on the ground from (x, z) along the car's heading (dir 1 ahead, -1 behind). */
  function lay(mesh, n, x, z, yaw, len, dir, groundAt, level, wide = 1) {
    const fx = -Math.sin(yaw) * dir, fz = -Math.cos(yaw) * dir;
    const g0 = groundAt(x, z), g1 = groundAt(x + fx * len, z + fz * len);
    if (!Number.isFinite(g0) || !Number.isFinite(g1)) return false;
    _e.set(Math.atan2(g1 - g0, len) * dir, yaw, 0, 'YXZ');
    _q.setFromEuler(_e);
    _m.compose(_p.set(x, g0 + 0.06, z), _q, _s.set(wide, 1, level));
    mesh.setMatrixAt(n, _m);
    return true;
  }

  return {
    beams, tails,
    /**
     * @param {{x:number, z:number, y?:number, yaw:number, hl:number, beam?:number, torch?:boolean}[]} cars beam: headlamp
     *   level 0..1 (one lamp out is half); y: the car's centre height, to leave out cars in the air; torch: someone on
     *   foot with a flashlight, a narrow short beam and no tail lights
     * @param {number} night 0 by day .. 1 at night
     * @param {(x:number, z:number) => number} groundAt road or ground height
     */
    update(cars, night, groundAt) {
      beamMat.color.setRGB(0.46 * night, 0.42 * night, 0.31 * night);
      tailMat.color.setRGB(0.26 * night, 0.02 * night, 0.012 * night);
      let nb = 0, nt = 0;
      if (night > 0.04) {
        for (const c of cars) {
          if (nb >= MAX) break;
          const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
          const gy = groundAt(c.x, c.z);
          if (c.y != null && c.y - gy > 1.8) continue; // in the air: the light isn't on the road
          const level = c.beam == null ? 1 : c.beam;
          if (c.torch) { if (lay(beams, nb, c.x + fx * 0.3, c.z + fz * 0.3, c.yaw, BEAM_LEN, 1, groundAt, 0.42, 0.42)) nb++; continue; }
          if (level > 0.02 && lay(beams, nb, c.x + fx * (c.hl - 0.15), c.z + fz * (c.hl - 0.15), c.yaw, BEAM_LEN, 1, groundAt, 0.55 + 0.45 * level)) nb++;
          if (lay(tails, nt, c.x - fx * (c.hl - 0.6), c.z - fz * (c.hl - 0.6), c.yaw, TAIL_LEN, -1, groundAt, 1)) nt++;
        }
      }
      beams.count = nb; tails.count = nt;
      beams.instanceMatrix.needsUpdate = true; tails.instanceMatrix.needsUpdate = true;
      beams.visible = nb > 0; tails.visible = nt > 0;
    },
    dispose() {
      for (const m of [beams, tails]) { scene.remove(m); m.geometry.dispose(); }
      for (const mt of [beamMat, tailMat]) { if (mt.map) mt.map.dispose(); mt.dispose(); }
    },
  };
}
