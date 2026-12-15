import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, smoothstep } from '../shared/math.js';
import { buildOpenWorldMap } from './open/open_world_map.js';
import { generateRegion } from './open/region.js';

/**
 * PSX Maps Registry — Selectable Maps (Campo de Provas, Serra Touge, Arena Demolicao)
 * Analytical heightfields, surface classification, sculpted PSX geometry (+Y upward winding),
 * static OBB colliders, AI waypoints, and curated prop/gadget spawn layouts.
 * Works in pure Node (scene: null, texFactory: null) and Three.js browser runtime.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXMapsRegistry = api;
  }
})(registry, function () {
  'use strict';

  const MAP_LIST = [
    { id: 'proving', name: 'PROVING GROUND', shortName: 'PROVING' },
    { id: 'touge', name: 'MOUNTAIN TOUGE', shortName: 'MOUNTAIN' },
    { id: 'derby', name: 'DEMOLITION ARENA', shortName: 'ARENA' },
    { id: 'megaRamp', name: 'VERTICAL MEGA RAMP', shortName: 'RAMP' },
    { id: 'cityCross', name: 'OPEN REGION', shortName: 'REGION' }
  ];

  function makeMat(opts) {
    const g = registry;
    if (g.PSXPipeline && typeof g.PSXPipeline.makePSXMaterial === 'function') {
      return g.PSXPipeline.makePSXMaterial(opts);
    }
    return new THREE.MeshLambertMaterial(opts || {});
  }

  function disposeGroup(group, scene) {
    if (!group) return;
    if (scene && typeof scene.remove === 'function') {
      scene.remove(group);
    }
    const disposedGeos = new Set();
    const disposedMats = new Set();
    const disposedTex = new Set();
    if (typeof group.traverse === 'function') {
      group.traverse(function (obj) {
        if (obj.geometry && typeof obj.geometry.dispose === 'function' && !disposedGeos.has(obj.geometry)) {
          disposedGeos.add(obj.geometry);
          obj.geometry.dispose();
        }
        if (obj.material) {
          const list = Array.isArray(obj.material) ? obj.material : [obj.material];
          for (let i = 0; i < list.length; i++) {
            const m = list[i];
            if (m && typeof m.dispose === 'function' && !disposedMats.has(m)) {
              disposedMats.add(m);
              for (const tk of ['map', 'emissiveMap', 'alphaMap']) {
                const tex = m[tk];
                if (tex && tex.userData && tex.userData.disposable && typeof tex.dispose === 'function' && !disposedTex.has(tex)) {
                  disposedTex.add(tex);
                  tex.dispose();
                }
              }
              m.dispose();
            }
          }
        }
      });
    }
  }

  function getTiledTex(tf, key, rx, ry) {
    if (!tf || !tf[key]) return null;
    if (typeof tf.cloneTiled === 'function') {
      const t = tf.cloneTiled(tf[key], rx, ry);
      if (t) t.userData = Object.assign({}, t.userData, { disposable: true });
      return t;
    }
    return tf[key];
  }

  /**
   * Builds a vertex-colored displaced BufferGeometry terrain grid with guaranteed
   * +Y upward triangle winding: (a, c, b) and (b, c, d) for ix->+X, iz->+Z.
   */
  function buildTerrainGridMesh(xMin, xMax, zMin, zMax, segX, segZ, heightFn, colorFn, tex, uvRepeatX, uvRepeatZ) {
    const vertsX = segX + 1;
    const vertsZ = segZ + 1;
    const count = vertsX * vertsZ;
    const positions = new Float32Array(count * 3);
    const colors = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    const indices = [];

    let pPtr = 0;
    let cPtr = 0;
    let uPtr = 0;
    const tmpCol = [1, 1, 1];

    for (let iz = 0; iz <= segZ; iz++) {
      const tz = iz / segZ;
      const wz = zMin + tz * (zMax - zMin);
      for (let ix = 0; ix <= segX; ix++) {
        const tx = ix / segX;
        const wx = xMin + tx * (xMax - xMin);
        const h = heightFn(wx, wz);
        positions[pPtr++] = wx;
        positions[pPtr++] = h;
        positions[pPtr++] = wz;

        colorFn(wx, wz, h, tmpCol);
        colors[cPtr++] = tmpCol[0];
        colors[cPtr++] = tmpCol[1];
        colors[cPtr++] = tmpCol[2];

        uvs[uPtr++] = tx * uvRepeatX;
        uvs[uPtr++] = tz * uvRepeatZ;
      }
    }

    for (let iz = 0; iz < segZ; iz++) {
      for (let ix = 0; ix < segX; ix++) {
        const a = iz * vertsX + ix;
        const b = a + 1;
        const c = (iz + 1) * vertsX + ix;
        const d = c + 1;
        // (c - a) x (b - a) = (+Z) x (+X) = +Y upward normal
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = makeMat({
      map: tex || null,
      vertexColors: true,
      color: 0xffffff
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * Builds a sculpted low-poly PSX pine tree using LatheGeometry tiered cones + trunk.
   */
  function createPineTree(trunkMat, foliageMat, scale) {
    const s = scale || 1.0;
    const g = new THREE.Group();
    const trunkPts = [
      new THREE.Vector2(0.24 * s, 0),
      new THREE.Vector2(0.18 * s, 1.6 * s),
      new THREE.Vector2(0.12 * s, 2.6 * s)
    ];
    const trunk = new THREE.Mesh(new THREE.LatheGeometry(trunkPts, 6), trunkMat);
    trunk.castShadow = true;
    trunk.receiveShadow = true;
    g.add(trunk);

    const canopyPts = [
      new THREE.Vector2(0.12 * s, 1.8 * s),
      new THREE.Vector2(1.95 * s, 2.0 * s),
      new THREE.Vector2(0.75 * s, 4.1 * s),
      new THREE.Vector2(1.55 * s, 4.0 * s),
      new THREE.Vector2(0.55 * s, 6.2 * s),
      new THREE.Vector2(1.10 * s, 6.1 * s),
      new THREE.Vector2(0.02 * s, 8.6 * s)
    ];
    const canopy = new THREE.Mesh(new THREE.LatheGeometry(canopyPts, 7), foliageMat);
    canopy.castShadow = true;
    canopy.receiveShadow = true;
    g.add(canopy);
    return g;
  }

  /**
   * Builds a sculpted faceted cliff boulder via LatheGeometry.
   */
  function createRockBoulder(mat, radius, height) {
    const r = radius || 2.2;
    const h = height || 1.8;
    const pts = [
      new THREE.Vector2(r * 0.85, 0),
      new THREE.Vector2(r * 1.05, h * 0.32),
      new THREE.Vector2(r * 0.88, h * 0.72),
      new THREE.Vector2(r * 0.42, h * 0.96),
      new THREE.Vector2(0.02, h)
    ];
    const geo = new THREE.LatheGeometry(pts, 7);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * Builds a Jersey-profile concrete guardrail segment along length L (aligned along Z).
   */
  function createJerseyGuardrailGeo(length) {
    const shape = new THREE.Shape();
    shape.moveTo(-0.32, 0);
    shape.lineTo(0.32, 0);
    shape.lineTo(0.24, 0.28);
    shape.lineTo(0.14, 0.88);
    shape.lineTo(-0.14, 0.88);
    shape.lineTo(-0.24, 0.28);
    shape.closePath();
    const geo = new THREE.ExtrudeGeometry(shape, { depth: length, bevelEnabled: false });
    geo.translate(0, 0, -length * 0.5);
    return geo;
  }

  /**
   * Helper to build an industrial PSX sign board on twin steel posts.
   */
  function createSignBoard(tf, label, bgHex, fgHex, accentHex) {
    const g = new THREE.Group();
    const postMat = makeMat({ map: tf && tf.gantrySteel ? tf.gantrySteel : null, color: 0x6c747c });
    for (let s = -1; s <= 1; s += 2) {
      const curve = new THREE.LineCurve3(new THREE.Vector3(s * 0.9, 0, 0), new THREE.Vector3(s * 0.9, 3.1, 0));
      const post = new THREE.Mesh(new THREE.TubeGeometry(curve, 2, 0.08, 6, false), postMat);
      post.castShadow = true;
      post.receiveShadow = true;
      g.add(post);
    }
    const signTex = tf && typeof tf.makeSignTexture === 'function'
      ? tf.makeSignTexture(label, bgHex || '#1e2328', fgHex || '#f0ead6', accentHex || '#e8a838')
      : null;
    if (signTex) signTex.userData = Object.assign({}, signTex.userData, { disposable: true });
    const plateShape = new THREE.Shape();
    plateShape.moveTo(-1.35, -0.58);
    plateShape.lineTo(1.35, -0.58);
    plateShape.lineTo(1.35, 0.58);
    plateShape.lineTo(-1.35, 0.58);
    plateShape.closePath();
    const plateGeo = new THREE.ExtrudeGeometry(plateShape, { depth: 0.08, bevelEnabled: false });
    const plateMat = makeMat({ map: signTex, color: 0xffffff });
    const plate = new THREE.Mesh(plateGeo, plateMat);
    plate.position.set(0, 2.65, -0.04);
    plate.castShadow = true;
    plate.receiveShadow = true;
    g.add(plate);
    return g;
  }

  // ===========================================================================
  // MAP 1: CAMPO DE PROVAS (Delegated to proving_ground.js + props & gadgets)
  // ===========================================================================
  function buildProvingMap(scene, texFactory) {
    const g = registry;
    let pg = g.PSXProvingGround || g.ProvingGround || null;
    if (!pg || typeof pg.buildTrack !== 'function') {
      throw new Error('ProvingGround module not loaded');
    }

    const track = pg.buildTrack(scene, texFactory);
    const sp = track.spawns || {};
    const targetSpawn = sp.targetParked || { x: 0, y: 0.65, z: -24, yaw: Math.PI * 0.5 };

    track.mapId = 'proving';
    track.mapBounds = { minX: -125, maxX: 125, minZ: -125, maxZ: 125 };
    track.spawns = {
      player: sp.player || { x: 0, y: 0.65, z: 62, yaw: 0 },
      target: targetSpawn,
      targetParked: targetSpawn,
      targetPath: sp.targetPath || [],
      aiSpawns: [
        targetSpawn,
        { x: -106.0, y: 0.65, z: 0.0, yaw: 0.0 },
        { x: 106.0, y: 0.65, z: 0.0, yaw: Math.PI },
        { x: 0.0, y: 0.65, z: 106.0, yaw: -Math.PI * 0.5 }
      ]
    };
    track.targetPath = track.spawns.targetPath;

    track.propSpawns = [
      // Explosive barrel cluster near impact zone approach
      { kind: 'barrel_explosive', x: -4.2, z: -42.0 },
      { kind: 'barrel_explosive', x: -3.2, z: -42.6 },
      { kind: 'barrel_explosive', x: -3.7, z: -41.3 },
      { kind: 'barrel_explosive', x: 4.4, z: -72.0 },
      { kind: 'barrel_explosive', x: 5.2, z: -72.8 },
      // Oil drums & crates on concrete apron
      { kind: 'barrel_oil', x: 9.5, z: 24.0 },
      { kind: 'barrel_oil', x: 10.4, z: 24.7 },
      { kind: 'crate', x: -9.5, z: 14.0 },
      { kind: 'crate', x: -10.8, z: 14.2 },
      { kind: 'crate', x: -10.1, z: 15.4 },
      { kind: 'crate', x: 8.5, z: -14.0 },
      { kind: 'crate', x: 9.7, z: -14.5 },
      // Striped road barriers along test lane shoulder
      { kind: 'barrier', x: -8.0, z: -2.0, yaw: 0.15 },
      { kind: 'barrier', x: -8.0, z: -6.0, yaw: 0.15 },
      { kind: 'barrier', x: 8.2, z: 42.0, yaw: -0.1 },
      // Breakaway track light poles along straight
      { kind: 'pole', x: -11.6, z: 32.0 },
      { kind: 'pole', x: 11.6, z: 32.0 },
      { kind: 'pole', x: -11.6, z: -18.0 },
      { kind: 'pole', x: 11.6, z: -18.0 }
    ];

    track.gadgetSpawns = [
      { kind: 'pendulum', x: 0.0, z: -60.0, yaw: 0.0 },
      { kind: 'crusher', x: -16.5, z: -38.0, yaw: 0.0 },
      { kind: 'launcher', x: 16.5, z: 34.0, yaw: 0.0 }
    ];

    track.dispose = function () {
      disposeGroup(track.group, scene);
    };

    return track;
  }

  // ===========================================================================
  // MAP 2: SERRA TOUGE (Mountain Switchback Pass + Tunnel + Dirt Rally Shortcut)
  // ===========================================================================
  const TOUGE_CONTROL_PTS = [
    // Valley base straight (y = 0)
    { x: -18, z: 102, y: 0.0, hw: 7.5, bank: 0.0, dirt: false },
    { x: 24, z: 96, y: 1.5, hw: 7.2, bank: 0.25, dirt: false },
    // Climb East (SUBIDA)
    { x: 68, z: 72, y: 4.5, hw: 7.0, bank: 0.45, dirt: false },
    { x: 84, z: 32, y: 7.5, hw: 6.8, bank: 0.55, dirt: false },
    // Switchback 1 (GRAMPO SUL) sweeping back West
    { x: 42, z: 12, y: 9.8, hw: 6.8, bank: -0.35, dirt: false },
    { x: -14, z: 22, y: 11.4, hw: 6.8, bank: 0.20, dirt: false },
    { x: -64, z: 4, y: 12.8, hw: 6.8, bank: -0.55, dirt: false },
    // Switchback 2 into Concrete Mountain Tunnel (TUNEL)
    { x: -58, z: -36, y: 14.5, hw: 6.8, bank: 0.35, dirt: false },
    { x: -4, z: -42, y: 15.8, hw: 7.0, bank: 0.0, dirt: false },
    { x: 54, z: -48, y: 17.0, hw: 7.0, bank: 0.45, dirt: false },
    // Switchback 3 up to Summit Lookout Plateau (MIRANTE, y = 18m)
    { x: 62, z: -88, y: 18.0, hw: 7.5, bank: 0.20, dirt: false },
    { x: 8, z: -102, y: 18.0, hw: 8.5, bank: 0.0, dirt: false },
    { x: -46, z: -96, y: 16.5, hw: 7.4, bank: -0.30, dirt: false },
    // Steep Dirt Rally Shortcut descending West mountain flank (ATALHO TERRA)
    { x: -92, z: -64, y: 12.2, hw: 7.2, bank: -0.45, dirt: true },
    { x: -100, z: -6, y: 7.2, hw: 7.2, bank: -0.25, dirt: true },
    { x: -88, z: 54, y: 2.8, hw: 7.2, bank: -0.35, dirt: true },
    { x: -58, z: 92, y: 0.4, hw: 7.4, bank: -0.20, dirt: true }
  ];

  function catmullRom(p0, p1, p2, p3, t) {
    const t2 = t * t;
    const t3 = t2 * t;
    return 0.5 * (
      (2 * p1) +
      (-p0 + p2) * t +
      (2 * p0 - 5 * p1 + 4 * p2 - p3) * t2 +
      (-p0 + 3 * p1 - 3 * p2 + p3) * t3
    );
  }

  function buildTougeSplineSamples() {
    const pts = TOUGE_CONTROL_PTS;
    const n = pts.length;
    const subdiv = 8;
    const raw = [];

    for (let i = 0; i < n; i++) {
      const p0 = pts[(i - 1 + n) % n];
      const p1 = pts[i];
      const p2 = pts[(i + 1) % n];
      const p3 = pts[(i + 2) % n];
      for (let s = 0; s < subdiv; s++) {
        const t = s / subdiv;
        raw.push({
          x: catmullRom(p0.x, p1.x, p2.x, p3.x, t),
          z: catmullRom(p0.z, p1.z, p2.z, p3.z, t),
          y: clamp(catmullRom(p0.y, p1.y, p2.y, p3.y, t), 0.0, 18.5),
          hw: p1.hw + (p2.hw - p1.hw) * t,
          bank: p1.bank + (p2.bank - p1.bank) * t,
          dirt: t < 0.5 ? p1.dirt : p2.dirt
        });
      }
    }

    const total = raw.length;
    for (let i = 0; i < total; i++) {
      const prev = raw[(i - 1 + total) % total];
      const next = raw[(i + 1) % total];
      const dx = next.x - prev.x;
      const dz = next.z - prev.z;
      const len = Math.hypot(dx, dz) || 1.0;
      raw[i].tx = dx / len;
      raw[i].tz = dz / len;
      // Right-hand perpendicular in XZ
      raw[i].nx = -raw[i].tz;
      raw[i].nz = raw[i].tx;
    }
    return raw;
  }

  const TOUGE_SAMPLES = buildTougeSplineSamples();

  // B09: Coarse 2D spatial grid (16 m cells, 1-cell margin) over TOUGE_SAMPLES
  const TOUGE_GRID_CELL = 16.0;
  const TOUGE_GRID_MIN = -144.0;
  const TOUGE_GRID_DIM = 18; // [-144 .. +144]
  const TOUGE_GRID = (function buildTougeGrid(samples) {
    const dim = TOUGE_GRID_DIM;
    const buckets = new Array(dim * dim);
    for (let k = 0; k < buckets.length; k++) buckets[k] = [];
    const n = samples.length;
    for (let i = 0; i < n; i++) {
      const a = samples[i];
      const b = samples[(i + 1) % n];
      const minX = a.x < b.x ? a.x : b.x;
      const maxX = a.x > b.x ? a.x : b.x;
      const minZ = a.z < b.z ? a.z : b.z;
      const maxZ = a.z > b.z ? a.z : b.z;
      const ix0 = Math.max(0, Math.floor((minX - TOUGE_GRID_MIN) / TOUGE_GRID_CELL) - 1);
      const ix1 = Math.min(dim - 1, Math.floor((maxX - TOUGE_GRID_MIN) / TOUGE_GRID_CELL) + 1);
      const iz0 = Math.max(0, Math.floor((minZ - TOUGE_GRID_MIN) / TOUGE_GRID_CELL) - 1);
      const iz1 = Math.min(dim - 1, Math.floor((maxZ - TOUGE_GRID_MIN) / TOUGE_GRID_CELL) + 1);
      for (let iz = iz0; iz <= iz1; iz++) {
        const row = iz * dim;
        for (let ix = ix0; ix <= ix1; ix++) {
          buckets[row + ix].push(i);
        }
      }
    }
    return buckets.map(function (arr) { return arr.length ? new Uint16Array(arr) : null; });
  })(TOUGE_SAMPLES);

  function queryTougeRoad(x, z, out) {
    const samples = TOUGE_SAMPLES;
    const n = samples.length;
    let bestDistSq = Infinity;
    let bestIdx = 0;
    let bestT = 0;

    const ix = Math.floor((x - TOUGE_GRID_MIN) / TOUGE_GRID_CELL);
    const iz = Math.floor((z - TOUGE_GRID_MIN) / TOUGE_GRID_CELL);
    const bucket = (ix >= 0 && ix < TOUGE_GRID_DIM && iz >= 0 && iz < TOUGE_GRID_DIM)
      ? TOUGE_GRID[iz * TOUGE_GRID_DIM + ix]
      : null;

    if (bucket) {
      for (let k = 0; k < bucket.length; k++) {
        const i = bucket[k];
        const a = samples[i];
        const b = samples[(i + 1) % n];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const abLenSq = abx * abx + abz * abz || 1.0;
        let t = ((x - a.x) * abx + (z - a.z) * abz) / abLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const px = a.x + abx * t;
        const pz = a.z + abz * t;
        const dx = x - px;
        const dz = z - pz;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
          bestT = t;
        }
      }
    } else {
      for (let i = 0; i < n; i++) {
        const a = samples[i];
        const b = samples[(i + 1) % n];
        const abx = b.x - a.x;
        const abz = b.z - a.z;
        const abLenSq = abx * abx + abz * abz || 1.0;
        let t = ((x - a.x) * abx + (z - a.z) * abz) / abLenSq;
        if (t < 0) t = 0;
        else if (t > 1) t = 1;
        const px = a.x + abx * t;
        const pz = a.z + abz * t;
        const dx = x - px;
        const dz = z - pz;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
          bestT = t;
        }
      }
    }

    const a = samples[bestIdx];
    const b = samples[(bestIdx + 1) % n];
    const px = a.x + (b.x - a.x) * bestT;
    const pz = a.z + (b.z - a.z) * bestT;
    const nx = a.nx + (b.nx - a.nx) * bestT;
    const nz = a.nz + (b.nz - a.nz) * bestT;
    const nLen = Math.hypot(nx, nz) || 1.0;
    const signedLat = ((x - px) * nx + (z - pz) * nz) / nLen;

    out.dist = Math.sqrt(bestDistSq);
    out.signedLat = signedLat;
    out.y = a.y + (b.y - a.y) * bestT;
    out.hw = a.hw + (b.hw - a.hw) * bestT;
    out.bank = a.bank + (b.bank - a.bank) * bestT;
    out.dirt = bestT < 0.5 ? a.dirt : b.dirt;
    out.idx = bestIdx;
    return out;
  }

  const _tougeQuery = { dist: 0, signedLat: 0, y: 0, hw: 7, bank: 0, dirt: false, idx: 0 };

  function tougeMountainBase(x, z) {
    // North mountain massif rising toward z = -110, valley in the south (z = +100)
    const northSlope = smoothstep(105.0, -108.0, z) * 19.5;
    const ridge = Math.sin(x * 0.032) * Math.cos(z * 0.028) * 3.8 +
                  Math.sin((x - z) * 0.055) * 1.9;
    // Open cliff drop-off carved on outer east/west flanks
    const cliffDrop = smoothstep(78.0, 125.0, Math.abs(x)) * 5.2;
    return Math.max(-2.5, northSlope + ridge - cliffDrop);
  }

  function tougeSampleHeight(x, z) {
    const px = Number.isFinite(x) ? x : 0;
    const pz = Number.isFinite(z) ? z : 0;
    const q = queryTougeRoad(px, pz, _tougeQuery);

    // Summit lookout plateau around (x = 8, z = -102, y = 18.0)
    const distSummit = Math.hypot(px - 8.0, pz + 102.0);
    const summitBlend = smoothstep(20.0, 11.0, distSummit);

    const latFrac = clamp(q.signedLat / q.hw, -1.0, 1.0);
    const roadH = q.y + latFrac * q.bank;
    const baseH = tougeMountainBase(px, pz);

    let h;
    if (q.dist <= q.hw) {
      h = roadH;
    } else if (q.dist < q.hw + 16.0) {
      const blend = smoothstep(q.hw, q.hw + 16.0, q.dist);
      h = roadH + (baseH - roadH) * blend;
    } else {
      h = baseH;
    }

    if (summitBlend > 0.0) {
      h = h + (18.0 - h) * summitBlend;
    }
    return h;
  }

  function tougeSurfaceFromQuery(px, pz, q) {
    if (Math.hypot(px - 8.0, pz + 102.0) < 12.5) {
      return { surface: 'concrete', grip: 0.98, roughness: 0.035 };
    }
    if (q.dist <= q.hw + 0.6) {
      if (q.dirt) {
        return { surface: 'dirt', grip: 0.72, roughness: 0.22 };
      }
      return { surface: 'asphalt', grip: 1.04, roughness: 0.025 };
    }
    return { surface: 'dirt', grip: 0.60, roughness: 0.30 };
  }

  function tougeSampleSurface(x, z) {
    const px = Number.isFinite(x) ? x : 0;
    const pz = Number.isFinite(z) ? z : 0;
    if (Math.hypot(px - 8.0, pz + 102.0) < 12.5) {
      return { surface: 'concrete', grip: 0.98, roughness: 0.035 };
    }
    const q = queryTougeRoad(px, pz, _tougeQuery);
    return tougeSurfaceFromQuery(px, pz, q);
  }

  function tougeGetGroundInfo(x, z) {
    const px = Number.isFinite(x) ? x : 0;
    const pz = Number.isFinite(z) ? z : 0;
    const height = tougeSampleHeight(px, pz);
    // Reuse _tougeQuery already populated by tougeSampleHeight(px, pz)
    const surf = tougeSurfaceFromQuery(px, pz, _tougeQuery);
    const roadDecalLift = (_tougeQuery.dist <= _tougeQuery.hw + 0.6) ? 0.09 : 0.0;
    const eps = 0.35;
    const hL = tougeSampleHeight(px - eps, pz);
    const hR = tougeSampleHeight(px + eps, pz);
    const hD = tougeSampleHeight(px, pz - eps);
    const hU = tougeSampleHeight(px, pz + eps);
    const nx = hL - hR;
    const ny = 2.0 * eps;
    const nz = hD - hU;
    const invLen = 1.0 / (Math.hypot(nx, ny, nz) || 1.0);
    return {
      height: height,
      roadDecalLift: roadDecalLift,
      normal: { x: nx * invLen, y: ny * invLen, z: nz * invLen },
      surface: surf.surface,
      grip: surf.grip,
      roughness: surf.roughness
    };
  }

  function buildTougeMap(scene, texFactory) {
    const tf = texFactory || {};
    const samples = TOUGE_SAMPLES;
    const colliders = [];

    // Perimeter safety bounds
    colliders.push(
      { id: 'touge_bound_n', type: 'barrier', cx: 0, cy: 12, cz: -136, hx: 140, hy: 22, hz: 2, yaw: 0, solid: true },
      { id: 'touge_bound_s', type: 'barrier', cx: 0, cy: 8, cz: 136, hx: 140, hy: 18, hz: 2, yaw: 0, solid: true },
      { id: 'touge_bound_e', type: 'barrier', cx: 136, cy: 12, cz: 0, hx: 2, hy: 22, hz: 140, yaw: 0, solid: true },
      { id: 'touge_bound_w', type: 'barrier', cx: -136, cy: 12, cz: 0, hx: 2, hy: 22, hz: 140, yaw: 0, solid: true }
    );

    // Tunnel side walls at (-4, -42) aligned to road tangent with 8.8m inner portal clearance
    const tunnelY = tougeSampleHeight(-4, -42);
    const tunnelQ = queryTougeRoad(-4, -42, _tougeQuery);
    const tunnelSp = samples[tunnelQ.idx % samples.length];
    const tunnelYaw = Math.atan2(-tunnelSp.tz, tunnelSp.tx);
    const tunnelWallOffset = 9.6; // inner wall at +-8.8m (hz=0.8), clearing 7.0m asphalt half-width
    colliders.push(
      { id: 'touge_tunnel_n', type: 'structure', cx: -4 - tunnelSp.nx * tunnelWallOffset, cy: tunnelY + 2.8, cz: -42 - tunnelSp.nz * tunnelWallOffset, hx: 14.0, hy: 3.2, hz: 0.8, yaw: tunnelYaw, solid: true },
      { id: 'touge_tunnel_s', type: 'structure', cx: -4 + tunnelSp.nx * tunnelWallOffset, cy: tunnelY + 2.8, cz: -42 + tunnelSp.nz * tunnelWallOffset, hx: 14.0, hy: 3.2, hz: 0.8, yaw: tunnelYaw, solid: true }
    );

    // Summit lookout north cliff barrier
    colliders.push(
      { id: 'touge_summit_wall', type: 'barrier', cx: 8.0, cy: 18.7, cz: -115.5, hx: 14.0, hy: 1.2, hz: 0.6, yaw: 0, solid: true }
    );

    // Key switchback guardrails (leaving outer cliff drop-offs open on alternate sections!)
    const guardrailDefs = [
      { idx: 18, side: 1, len: 14 },
      { idx: 26, side: 1, len: 14 },
      { idx: 48, side: -1, len: 14 },
      { idx: 82, side: 1, len: 14 }
    ];
    for (let i = 0; i < guardrailDefs.length; i++) {
      const gd = guardrailDefs[i];
      const sp = samples[gd.idx % samples.length];
      const gx = sp.x + sp.nx * (sp.hw + 0.65) * gd.side;
      const gz = sp.z + sp.nz * (sp.hw + 0.65) * gd.side;
      const gy = tougeSampleHeight(gx, gz);
      const yaw = Math.atan2(sp.tx, sp.tz);
      colliders.push({
        id: 'touge_guardrail_' + i,
        type: 'barrier',
        cx: gx, cy: gy + 0.55, cz: gz,
        hx: 0.42, hy: 0.75, hz: gd.len * 0.5,
        yaw: yaw, solid: true
      });
    }

    // Scenic cliff boulders with colliders
    const boulderDefs = [
      { x: 34, z: 46, r: 3.0, h: 2.8 },
      { x: -34, z: -12, r: 2.8, h: 2.4 },
      { x: 30, z: -72, r: 3.2, h: 3.0 },
      { x: -70, z: -20, r: 2.6, h: 2.4 }
    ];
    for (let i = 0; i < boulderDefs.length; i++) {
      const b = boulderDefs[i];
      const by = tougeSampleHeight(b.x, b.z);
      colliders.push({
        id: 'touge_boulder_' + i,
        type: 'pillar',
        cx: b.x, cy: by + b.h * 0.5, cz: b.z,
        hx: b.r * 0.78, hy: b.h * 0.65, hz: b.r * 0.78,
        yaw: 0, solid: true
      });
    }

    const zones = [
      { id: 'vale', name: 'VALLEY', x: -10, z: 98, radius: 34 },
      { id: 'subida', name: 'CLIMB', x: 64, z: 62, radius: 34 },
      { id: 'grampo_sul', name: 'SOUTH HAIRPIN', x: 18, z: 16, radius: 36 },
      { id: 'tunel', name: 'TUNNEL', x: -4, z: -42, radius: 30 },
      { id: 'mirante', name: 'LOOKOUT', x: 8, z: -100, radius: 34 },
      { id: 'atalho_terra', name: 'DIRT SHORTCUT', x: -94, z: -4, radius: 44 }
    ];

    // Spawns & closed AI waypoint loop
    function makeRoadSpawn(sampleIdx) {
      const sp = samples[sampleIdx % samples.length];
      // Yaw = 0 faces -Z; forward vector is (-sin(yaw), -cos(yaw)) = (tx, tz)
      const yaw = Math.atan2(-sp.tx, -sp.tz);
      return { x: sp.x, y: tougeSampleHeight(sp.x, sp.z) + 0.72, z: sp.z, yaw: yaw };
    }

    const playerSpawn = makeRoadSpawn(0);
    const targetSpawn = makeRoadSpawn(6);
    const aiSpawns = [
      makeRoadSpawn(6),
      makeRoadSpawn(28),
      makeRoadSpawn(66),
      makeRoadSpawn(102)
    ];

    const targetPath = [];
    const wpStep = Math.max(1, Math.floor(samples.length / 24));
    for (let i = 0; i < samples.length; i += wpStep) {
      const sp = samples[i];
      targetPath.push({
        x: sp.x,
        z: sp.z,
        targetSpeed: sp.dirt ? 17.0 : 21.0
      });
    }

    const propSpawns = [
      { kind: 'barrel_explosive', x: samples[8].x + 1.8, z: samples[8].z },
      { kind: 'barrel_explosive', x: samples[8].x + 2.7, z: samples[8].z - 0.6 },
      { kind: 'barrel_explosive', x: samples[8].x + 2.2, z: samples[8].z + 0.7 },
      { kind: 'barrel_oil', x: samples[24].x - 2.2, z: samples[24].z },
      { kind: 'barrel_oil', x: samples[24].x - 3.1, z: samples[24].z + 0.5 },
      { kind: 'crate', x: 10.5, z: -104.0 },
      { kind: 'crate', x: 11.7, z: -104.3 },
      { kind: 'crate', x: 11.1, z: -103.0 },
      { kind: 'barrier', x: samples[44].x, z: samples[44].z, yaw: Math.atan2(-samples[44].tx, -samples[44].tz) },
      { kind: 'barrier', x: samples[86].x + 2.0, z: samples[86].z, yaw: 0.4 },
      { kind: 'pole', x: samples[4].x + samples[4].nx * 8.0, z: samples[4].z + samples[4].nz * 8.0 },
      { kind: 'pole', x: samples[14].x + samples[14].nx * 8.0, z: samples[14].z + samples[14].nz * 8.0 },
      { kind: 'pole', x: samples[64].x + samples[64].nx * 8.0, z: samples[64].z + samples[64].nz * 8.0 },
      { kind: 'barrel_explosive', x: samples[110].x - 1.5, z: samples[110].z },
      { kind: 'barrel_explosive', x: samples[110].x - 2.3, z: samples[110].z + 0.8 }
    ];

    const sPend = samples[58];
    const sCrush = samples[90];
    const sLaunch = samples[118];
    const gadgetSpawns = [
      { kind: 'pendulum', x: sPend.x, z: sPend.z, yaw: Math.atan2(-sPend.tx, -sPend.tz) },
      { kind: 'crusher', x: sCrush.x, z: sCrush.z, yaw: Math.atan2(-sCrush.tx, -sCrush.tz) },
      { kind: 'launcher', x: sLaunch.x, z: sLaunch.z, yaw: Math.atan2(-sLaunch.tx, -sLaunch.tz) }
    ];

    let group = null;
    if (scene && typeof THREE !== 'undefined') {
      group = new THREE.Group();
      group.name = 'map_serra_touge';

      // 1. Displaced Mountain Terrain Mesh (+Y upward winding)
      const terrainMesh = buildTerrainGridMesh(
        -140, 140, -140, 140, 76, 76,
        tougeSampleHeight,
        function (wx, wz, h, out) {
          const surf = tougeSampleSurface(wx, wz);
          if (surf.surface === 'asphalt') {
            out[0] = 0.42; out[1] = 0.44; out[2] = 0.46;
          } else if (surf.surface === 'concrete') {
            out[0] = 0.72; out[1] = 0.72; out[2] = 0.68;
          } else if (h > 13.5) {
            // Rocky alpine summit slate
            out[0] = 0.56; out[1] = 0.54; out[2] = 0.50;
          } else if (h > 5.0) {
            // Mountain pine forest slope
            out[0] = 0.34; out[1] = 0.45; out[2] = 0.30;
          } else {
            // Valley floor grass/earth
            out[0] = 0.44; out[1] = 0.50; out[2] = 0.33;
          }
        },
        getTiledTex(tf, 'dirt', 18, 18),
        1, 1
      );
      terrainMesh.name = 'touge_terrain';
      group.add(terrainMesh);

      // 2. Dedicated Sculpted Asphalt & Dirt Road Ribbon + Apex Curbs (+Y upward winding)
      const asphaltPos = [];
      const asphaltUv = [];
      const dirtPos = [];
      const dirtUv = [];
      const curbPos = [];
      const curbUv = [];
      let accumDist = 0;

      for (let i = 0; i < samples.length; i++) {
        const p0 = samples[i];
        const p1 = samples[(i + 1) % samples.length];
        const segLen = Math.hypot(p1.x - p0.x, p1.z - p0.z);
        const v0 = accumDist / 10.0;
        const v1 = (accumDist + segLen) / 10.0;
        accumDist += segLen;

        const x0L = p0.x - p0.nx * p0.hw, z0L = p0.z - p0.nz * p0.hw;
        const x0R = p0.x + p0.nx * p0.hw, z0R = p0.z + p0.nz * p0.hw;
        const x1L = p1.x - p1.nx * p1.hw, z1L = p1.z - p1.nz * p1.hw;
        const x1R = p1.x + p1.nx * p1.hw, z1R = p1.z + p1.nz * p1.hw;

        const y0L = tougeSampleHeight(x0L, z0L) + 0.09;
        const y0R = tougeSampleHeight(x0R, z0R) + 0.09;
        const y1L = tougeSampleHeight(x1L, z1L) + 0.09;
        const y1R = tougeSampleHeight(x1R, z1R) + 0.09;

        const tPos = p0.dirt ? dirtPos : asphaltPos;
        const tUv = p0.dirt ? dirtUv : asphaltUv;
        // Verify +Y winding: (p1L - p0L) x (p0R - p0L) = (+T) x (+N). Since N = (-tz, tx),
        // T x N = (tx, 0, tz) x (-tz, 0, tx) = (0, -(tx^2 + tz^2), 0) = -Y!
        // Therefore (p0L, p0R, p1R) and (p0L, p1R, p1L) => (N) x (T) = +Y UPWARD!
        tPos.push(
          x0L, y0L, z0L, x0R, y0R, z0R, x1R, y1R, z1R,
          x0L, y0L, z0L, x1R, y1R, z1R, x1L, y1L, z1L
        );
        tUv.push(
          0, v0, 1, v0, 1, v1,
          0, v0, 1, v1, 0, v1
        );

        // Red/white apex curbs on banked asphalt switchbacks
        if (!p0.dirt && Math.abs(p0.bank) >= 0.30) {
          const sSide = p0.bank > 0 ? -1 : 1;
          const cw0 = p0.hw;
          const cw1 = p0.hw + 0.9;
          const c0aX = p0.x + p0.nx * cw0 * sSide, c0aZ = p0.z + p0.nz * cw0 * sSide;
          const c0bX = p0.x + p0.nx * cw1 * sSide, c0bZ = p0.z + p0.nz * cw1 * sSide;
          const c1aX = p1.x + p1.nx * cw0 * sSide, c1aZ = p1.z + p1.nz * cw0 * sSide;
          const c1bX = p1.x + p1.nx * cw1 * sSide, c1bZ = p1.z + p1.nz * cw1 * sSide;
          const cy0a = tougeSampleHeight(c0aX, c0aZ) + 0.09;
          const cy0b = tougeSampleHeight(c0bX, c0bZ) + 0.12;
          const cy1a = tougeSampleHeight(c1aX, c1aZ) + 0.09;
          const cy1b = tougeSampleHeight(c1bX, c1bZ) + 0.12;
          if (sSide > 0) {
            curbPos.push(
              c0aX, cy0a, c0aZ, c0bX, cy0b, c0bZ, c1bX, cy1b, c1bZ,
              c0aX, cy0a, c0aZ, c1bX, cy1b, c1bZ, c1aX, cy1a, c1aZ
            );
          } else {
            curbPos.push(
              c0bX, cy0b, c0bZ, c0aX, cy0a, c0aZ, c1aX, cy1a, c1aZ,
              c0bX, cy0b, c0bZ, c1aX, cy1a, c1aZ, c1bX, cy1b, c1bZ
            );
          }
          curbUv.push(0, v0 * 2, 1, v0 * 2, 1, v1 * 2, 0, v0 * 2, 1, v1 * 2, 0, v1 * 2);
        }
      }

      function addRibbon(posArr, uvArr, tex, colorHex, name) {
        if (posArr.length === 0) return;
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
        geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
        geo.computeVertexNormals();
        const mesh = new THREE.Mesh(geo, makeMat({
          map: tex,
          color: colorHex,
          polygonOffset: true,
          polygonOffsetFactor: -3,
          polygonOffsetUnits: -6
        }));
        mesh.name = name;
        mesh.receiveShadow = true;
        group.add(mesh);
      }

      addRibbon(asphaltPos, asphaltUv, getTiledTex(tf, 'asphalt', 1, 1), 0xd8dce0, 'touge_asphalt_road');
      addRibbon(dirtPos, dirtUv, getTiledTex(tf, 'dirt', 1, 1), 0xc8a47c, 'touge_dirt_shortcut');
      addRibbon(curbPos, curbUv, getTiledTex(tf, 'curbRedWhite', 1, 1), 0xffffff, 'touge_apex_curbs');

      // 3. Concrete Mountain Tunnel / Portal Arch at (-4, -42) aligned to road tangent
      const tunnelShape = new THREE.Shape();
      tunnelShape.moveTo(-10.4, 0);
      tunnelShape.lineTo(-10.4, 5.8);
      tunnelShape.lineTo(-7.0, 7.8);
      tunnelShape.lineTo(7.0, 7.8);
      tunnelShape.lineTo(10.4, 5.8);
      tunnelShape.lineTo(10.4, 0);
      tunnelShape.lineTo(8.8, 0);
      tunnelShape.lineTo(8.8, 5.0);
      tunnelShape.lineTo(5.8, 6.4);
      tunnelShape.lineTo(-5.8, 6.4);
      tunnelShape.lineTo(-8.8, 5.0);
      tunnelShape.lineTo(-8.8, 0);
      tunnelShape.closePath();
      const tunnelGeo = new THREE.ExtrudeGeometry(tunnelShape, { depth: 28.0, bevelEnabled: false });
      tunnelGeo.rotateY(Math.PI * 0.5);
      tunnelGeo.translate(-14.0, 0, 0);
      const tunnelMat = makeMat({ map: getTiledTex(tf, 'concreteBarrier', 4, 2), color: 0xb2b4ac });
      const tunnelMesh = new THREE.Mesh(tunnelGeo, tunnelMat);
      tunnelMesh.position.set(-4.0, tunnelY - 0.5, -42.0);
      tunnelMesh.rotation.y = tunnelYaw;
      tunnelMesh.castShadow = true;
      tunnelMesh.receiveShadow = true;
      group.add(tunnelMesh);

      // 4. Concrete Guardrails on Switchbacks & Summit Lookout Wall
      const grMat = makeMat({ map: getTiledTex(tf, 'concreteBarrier', 3, 1), color: 0xc2c4bc });
      for (let i = 0; i < guardrailDefs.length; i++) {
        const gd = guardrailDefs[i];
        const sp = samples[gd.idx % samples.length];
        const gx = sp.x + sp.nx * (sp.hw + 0.65) * gd.side;
        const gz = sp.z + sp.nz * (sp.hw + 0.65) * gd.side;
        const gy = tougeSampleHeight(gx, gz);
        const rail = new THREE.Mesh(createJerseyGuardrailGeo(gd.len), grMat);
        rail.position.set(gx, gy - 0.1, gz);
        rail.rotation.y = Math.atan2(sp.tx, sp.tz);
        rail.castShadow = true;
        rail.receiveShadow = true;
        group.add(rail);
      }

      const summitWall = new THREE.Mesh(createJerseyGuardrailGeo(28.0), grMat);
      summitWall.position.set(8.0, 17.9, -115.5);
      summitWall.rotation.y = Math.PI * 0.5;
      summitWall.castShadow = true;
      summitWall.receiveShadow = true;
      group.add(summitWall);

      // 5. Sculpted Cliff Boulders & Low-Poly PSX Pine Trees
      const rockMat = makeMat({ map: getTiledTex(tf, 'concreteBarrier', 2, 2), color: 0x6b675e });
      for (let i = 0; i < boulderDefs.length; i++) {
        const b = boulderDefs[i];
        const rock = createRockBoulder(rockMat, b.r, b.h);
        rock.position.set(b.x, tougeSampleHeight(b.x, b.z) - 0.25, b.z);
        group.add(rock);
      }

      const trunkMat = makeMat({ color: 0x523b28 });
      const foliageMat = makeMat({ color: 0x2a4f34 });
      const treeCoords = [
        [-48, 66], [-32, 48], [14, 52], [44, 42], [94, 54], [104, 8],
        [14, -14], [-34, -16], [-86, -24], [-116, -42], [-116, 26],
        [-106, 78], [76, -24], [88, -74], [-22, -74], [38, -114]
      ];
      for (let i = 0; i < treeCoords.length; i++) {
        const tx = treeCoords[i][0];
        const tz = treeCoords[i][1];
        const q = queryTougeRoad(tx, tz, _tougeQuery);
        if (q.dist < q.hw + 3.2) continue;
        const tree = createPineTree(trunkMat, foliageMat, 0.85 + (i % 4) * 0.18);
        tree.position.set(tx, tougeSampleHeight(tx, tz) - 0.2, tz);
        group.add(tree);
      }

      // 6. Touge Route Signboards
      const signSummit = createSignBoard(tf, 'LOOKOUT 18M', '#1e2328', '#f0ead6', '#e8a838');
      signSummit.position.set(8.0, 18.0, -113.5);
      group.add(signSummit);

      const signDirt = createSignBoard(tf, 'DIRT SHORTCUT', '#2c2218', '#f0ead6', '#d87a24');
      signDirt.position.set(-64.0, tougeSampleHeight(-64.0, -86.0), -86.0);
      signDirt.rotation.y = 0.65;
      group.add(signDirt);

      scene.add(group);
    }

    return {
      mapId: 'touge',
      mapBounds: { minX: -136, maxX: 136, minZ: -136, maxZ: 136 },
      getGroundInfo: tougeGetGroundInfo,
      sampleHeight: tougeSampleHeight,
      sampleSurface: tougeSampleSurface,
      colliders: colliders,
      zones: zones,
      spawns: {
        player: playerSpawn,
        target: targetSpawn,
        targetParked: targetSpawn,
        targetPath: targetPath,
        aiSpawns: aiSpawns
      },
      targetPath: targetPath,
      propSpawns: propSpawns,
      gadgetSpawns: gadgetSpawns,
      group: group,
      dispose: function () {
        disposeGroup(group, scene);
      }
    };
  }

  // ===========================================================================
  // MAP 3: ARENA DEMOLICAO (Sunken Demolition Stadium + X-Crossover Ramp)
  // ===========================================================================
  function derbySampleHeight(x, z) {
    const px = Number.isFinite(x) ? x : 0;
    const pz = Number.isFinite(z) ? z : 0;

    // Raised banked perimeter stadium rim (r from 58m to 75m -> y = 0 to 4.6m)
    const r = Math.hypot(px, pz);
    let rimH = 0.0;
    if (r > 56.0) {
      const t = clamp((r - 56.0) / 18.0, 0.0, 1.0);
      rimH = t * t * 4.6;
    }

    // Central Figure-8 X-Crossover Ramp Bridge (|x| <= 7.5 or |z| <= 7.5, span +-24m, peak 2.6m)
    let rampH = 0.0;
    const absX = Math.abs(px);
    const absZ = Math.abs(pz);

    if (absX <= 8.2 && absZ <= 24.5) {
      const edgeX = smoothstep(8.2, 6.8, absX);
      const profileZ = absZ <= 6.0 ? 1.0 : smoothstep(24.5, 6.0, absZ);
      rampH = Math.max(rampH, 2.6 * profileZ * edgeX);
    }
    if (absZ <= 8.2 && absX <= 24.5) {
      const edgeZ = smoothstep(8.2, 6.8, absZ);
      const profileX = absX <= 6.0 ? 1.0 : smoothstep(24.5, 6.0, absX);
      rampH = Math.max(rampH, 2.6 * profileX * edgeZ);
    }

    return Math.max(rimH, rampH);
  }

  function derbySampleSurface(x, z) {
    const px = Number.isFinite(x) ? x : 0;
    const pz = Number.isFinite(z) ? z : 0;
    const absX = Math.abs(px);
    const absZ = Math.abs(pz);
    if ((absX <= 7.5 && absZ <= 24.0) || (absZ <= 7.5 && absX <= 24.0)) {
      return { surface: 'concrete', grip: 1.0, roughness: 0.04 };
    }
    if (Math.hypot(px, pz) < 34.0) {
      return { surface: 'concrete', grip: 0.94, roughness: 0.06 };
    }
    return { surface: 'dirt', grip: 0.74, roughness: 0.22 };
  }

  function derbyGetGroundInfo(x, z) {
    const px = Number.isFinite(x) ? x : 0;
    const pz = Number.isFinite(z) ? z : 0;
    const height = derbySampleHeight(px, pz);
    const eps = 0.30;
    const hL = derbySampleHeight(px - eps, pz);
    const hR = derbySampleHeight(px + eps, pz);
    const hD = derbySampleHeight(px, pz - eps);
    const hU = derbySampleHeight(px, pz + eps);
    const nx = hL - hR;
    const ny = 2.0 * eps;
    const nz = hD - hU;
    const invLen = 1.0 / (Math.hypot(nx, ny, nz) || 1.0);
    const surf = derbySampleSurface(px, pz);
    return {
      height: height,
      normal: { x: nx * invLen, y: ny * invLen, z: nz * invLen },
      surface: surf.surface,
      grip: surf.grip,
      roughness: surf.roughness
    };
  }

  function buildDerbyMap(scene, texFactory) {
    const tf = texFactory || {};
    const colliders = [
      // 4 perimeter stadium walls
      { id: 'derby_wall_n', type: 'barrier', cx: 0, cy: 5.2, cz: -75.0, hx: 75.0, hy: 4.5, hz: 1.5, yaw: 0, solid: true },
      { id: 'derby_wall_s', type: 'barrier', cx: 0, cy: 5.2, cz: 75.0, hx: 75.0, hy: 4.5, hz: 1.5, yaw: 0, solid: true },
      { id: 'derby_wall_e', type: 'barrier', cx: 75.0, cy: 5.2, cz: 0, hx: 1.5, hy: 4.5, hz: 75.0, yaw: 0, solid: true },
      { id: 'derby_wall_w', type: 'barrier', cx: -75.0, cy: 5.2, cz: 0, hx: 1.5, hy: 4.5, hz: 75.0, yaw: 0, solid: true },
      // 4 stout concrete stadium pillars
      { id: 'derby_pillar_nw', type: 'pillar', cx: -28.0, cy: 3.5, cz: -28.0, hx: 1.7, hy: 3.5, hz: 1.7, yaw: 0, solid: true },
      { id: 'derby_pillar_ne', type: 'pillar', cx: 28.0, cy: 3.5, cz: -28.0, hx: 1.7, hy: 3.5, hz: 1.7, yaw: 0, solid: true },
      { id: 'derby_pillar_sw', type: 'pillar', cx: -28.0, cy: 3.5, cz: 28.0, hx: 1.7, hy: 3.5, hz: 1.7, yaw: 0, solid: true },
      { id: 'derby_pillar_se', type: 'pillar', cx: 28.0, cy: 3.5, cz: 28.0, hx: 1.7, hy: 3.5, hz: 1.7, yaw: 0, solid: true }
    ];

    const zones = [
      { id: 'rampa_x', name: 'RAMP X', x: 0, z: 0, radius: 22 },
      { id: 'centro', name: 'CENTER', x: 0, z: 0, radius: 42 },
      { id: 'borda_norte', name: 'NORTH EDGE', x: 0, z: -58, radius: 28 },
      { id: 'borda_sul', name: 'SOUTH EDGE', x: 0, z: 58, radius: 28 },
      { id: 'arquibancada', name: 'GRANDSTAND', x: 56, z: 56, radius: 32 }
    ];

    const playerSpawn = { x: 0.0, y: 0.72, z: 44.0, yaw: 0.0 };
    const targetSpawn = { x: 0.0, y: 0.72, z: -44.0, yaw: Math.PI };
    const aiSpawns = [
      { x: 0.0, y: 0.72, z: -44.0, yaw: Math.PI },
      { x: 44.0, y: 0.72, z: 0.0, yaw: Math.PI * 0.5 },
      { x: -44.0, y: 0.72, z: 0.0, yaw: -Math.PI * 0.5 },
      { x: 32.0, y: 0.72, z: 32.0, yaw: Math.PI * 0.25 }
    ];

    // Figure-8 / oval demolition derby path crossing the central X-ramp
    const targetPath = [
      { x: 0, z: -38, targetSpeed: 22 },
      { x: 36, z: -38, targetSpeed: 20 },
      { x: 42, z: 0, targetSpeed: 24 },
      { x: 0, z: 0, targetSpeed: 26 },
      { x: -42, z: 0, targetSpeed: 24 },
      { x: -36, z: 38, targetSpeed: 20 },
      { x: 0, z: 40, targetSpeed: 22 },
      { x: 0, z: 0, targetSpeed: 26 }
    ];

    const propSpawns = [
      // Explosive barrel clusters surrounding the central X-ramp
      { kind: 'barrel_explosive', x: -12.0, z: -12.0 },
      { kind: 'barrel_explosive', x: -13.0, z: -12.5 },
      { kind: 'barrel_explosive', x: -12.4, z: -11.2 },
      { kind: 'barrel_explosive', x: 12.0, z: -12.0 },
      { kind: 'barrel_explosive', x: 13.0, z: -12.4 },
      { kind: 'barrel_explosive', x: 12.0, z: 12.0 },
      { kind: 'barrel_explosive', x: 12.9, z: 12.5 },
      { kind: 'barrel_explosive', x: -12.0, z: 12.0 },
      { kind: 'barrel_explosive', x: -12.8, z: 12.6 },
      // Crates & oil drums around arena quadrants
      { kind: 'crate', x: -18.0, z: 22.0 },
      { kind: 'crate', x: -19.2, z: 22.3 },
      { kind: 'crate', x: 18.0, z: -22.0 },
      { kind: 'crate', x: 19.2, z: -22.2 },
      { kind: 'barrel_oil', x: 20.0, z: 18.0 },
      { kind: 'barrel_oil', x: 21.0, z: 18.5 },
      { kind: 'barrel_oil', x: -20.0, z: -18.0 },
      // Striped road barriers & breakaway poles
      { kind: 'barrier', x: -4.0, z: 30.0, yaw: 0.0 },
      { kind: 'barrier', x: 4.0, z: -30.0, yaw: 0.0 },
      { kind: 'pole', x: -14.0, z: 34.0 },
      { kind: 'pole', x: 14.0, z: 34.0 },
      { kind: 'pole', x: -14.0, z: -34.0 },
      { kind: 'pole', x: 14.0, z: -34.0 }
    ];

    const gadgetSpawns = [
      { kind: 'pendulum', x: 0.0, z: -18.0, yaw: 0.0 },
      { kind: 'crusher', x: -36.0, z: 0.0, yaw: Math.PI * 0.5 },
      { kind: 'launcher', x: 36.0, z: 0.0, yaw: Math.PI * 0.5 }
    ];

    let group = null;
    if (scene && typeof THREE !== 'undefined') {
      group = new THREE.Group();
      group.name = 'map_arena_demolicao';

      // 1. Displaced 150m x 150m Stadium Bowl + Central X-Crossover Ramp (+Y upward winding)
      const bowlMesh = buildTerrainGridMesh(
        -76, 76, -76, 76, 68, 68,
        derbySampleHeight,
        function (wx, wz, h, out) {
          const absX = Math.abs(wx);
          const absZ = Math.abs(wz);
          const onRamp = (absX <= 7.8 && absZ <= 24.2) || (absZ <= 7.8 && absX <= 24.2);
          if (onRamp) {
            out[0] = 0.78; out[1] = 0.76; out[2] = 0.70;
          } else if (Math.hypot(wx, wz) > 56.0) {
            out[0] = 0.62; out[1] = 0.46; out[2] = 0.34;
          } else if (Math.hypot(wx, wz) < 34.0) {
            out[0] = 0.64; out[1] = 0.62; out[2] = 0.58;
          } else {
            out[0] = 0.56; out[1] = 0.44; out[2] = 0.34;
          }
        },
        getTiledTex(tf, 'dirt', 14, 14),
        1, 1
      );
      bowlMesh.name = 'derby_bowl_terrain';
      group.add(bowlMesh);

      // 2. Four Radial Concrete Stadium Walls + Tire-Stack Buffers
      const wallMat = makeMat({ map: getTiledTex(tf, 'concreteBarrier', 16, 1), color: 0x9fa29c });
      const tireMat = makeMat({ map: tf.tireTread || null, color: 0x26282c });
      const tirePts = [
        new THREE.Vector2(0.28, 0),
        new THREE.Vector2(0.55, 0.08),
        new THREE.Vector2(0.58, 0.34),
        new THREE.Vector2(0.55, 0.62),
        new THREE.Vector2(0.28, 0.70)
      ];
      const tireStackGeo = new THREE.LatheGeometry(tirePts, 10);

      const wallDirs = [
        { x: 0, z: -74.5, yaw: Math.PI * 0.5 },
        { x: 0, z: 74.5, yaw: Math.PI * 0.5 },
        { x: 74.5, z: 0, yaw: 0 },
        { x: -74.5, z: 0, yaw: 0 }
      ];
      const wallGeo = createJerseyGuardrailGeo(148.0);
      wallGeo.scale(2.8, 3.2, 1.0);
      for (let i = 0; i < wallDirs.length; i++) {
        const wd = wallDirs[i];
        const wall = new THREE.Mesh(wallGeo, wallMat);
        wall.position.set(wd.x, 3.8, wd.z);
        wall.rotation.y = wd.yaw;
        wall.castShadow = true;
        wall.receiveShadow = true;
        group.add(wall);

        // Tire-stack buffers spaced along each wall
        for (let k = -48; k <= 48; k += 24) {
          const tx = wd.z !== 0 ? k : (wd.x > 0 ? 71.5 : -71.5);
          const tz = wd.x !== 0 ? k : (wd.z > 0 ? 71.5 : -71.5);
          const stack = new THREE.Mesh(tireStackGeo, tireMat);
          stack.position.set(tx, derbySampleHeight(tx, tz), tz);
          stack.castShadow = true;
          stack.receiveShadow = true;
          group.add(stack);
        }
      }

      // 3. Four Stout Concrete Stadium Pillars with Hazard Striping
      const pillarShape = new THREE.Shape();
      const pr = 1.65;
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * Math.PI * 2 + Math.PI / 8;
        const px = Math.cos(a) * pr;
        const py = Math.sin(a) * pr;
        if (k === 0) pillarShape.moveTo(px, py);
        else pillarShape.lineTo(px, py);
      }
      pillarShape.closePath();
      const pillarGeo = new THREE.ExtrudeGeometry(pillarShape, { depth: 7.0, bevelEnabled: false });
      pillarGeo.rotateX(-Math.PI * 0.5);
      const pillarMat = makeMat({ map: getTiledTex(tf, 'concreteBarrier', 2, 2), color: 0xa6a8a0 });
      const hazardMat = makeMat({ map: getTiledTex(tf, 'hazard', 2, 1), color: 0xffffff });
      const bandGeo = new THREE.ExtrudeGeometry(pillarShape, { depth: 1.1, bevelEnabled: false });
      bandGeo.rotateX(-Math.PI * 0.5);
      bandGeo.scale(1.04, 1.0, 1.04);

      const pillarCoords = [[-28, -28], [28, -28], [-28, 28], [28, 28]];
      for (let i = 0; i < pillarCoords.length; i++) {
        const pc = pillarCoords[i];
        const pMesh = new THREE.Mesh(pillarGeo, pillarMat);
        pMesh.position.set(pc[0], 0, pc[1]);
        pMesh.castShadow = true;
        pMesh.receiveShadow = true;
        group.add(pMesh);
        const band = new THREE.Mesh(bandGeo, hazardMat);
        band.position.set(pc[0], 0.9, pc[1]);
        band.castShadow = true;
        band.receiveShadow = true;
        group.add(band);
      }

      // 4. Corner Terraced Spectator Bleachers & Tall Stadium Floodlight Towers
      const bleacherShape = new THREE.Shape();
      bleacherShape.moveTo(0, 0);
      bleacherShape.lineTo(10, 0);
      bleacherShape.lineTo(10, 6.2);
      bleacherShape.lineTo(7.5, 6.2);
      bleacherShape.lineTo(7.5, 4.6);
      bleacherShape.lineTo(5.0, 4.6);
      bleacherShape.lineTo(5.0, 3.0);
      bleacherShape.lineTo(2.5, 3.0);
      bleacherShape.lineTo(2.5, 1.4);
      bleacherShape.lineTo(0, 1.4);
      bleacherShape.closePath();
      const bleacherGeo = new THREE.ExtrudeGeometry(bleacherShape, { depth: 28.0, bevelEnabled: false });
      bleacherGeo.translate(-5.0, 0, -14.0);
      const bleacherMat = makeMat({ map: getTiledTex(tf, 'gantrySteel', 4, 2), color: 0x7a828c });

      const towerMat = makeMat({ map: getTiledTex(tf, 'gantrySteel', 1, 6), color: 0x606872 });
      const lampMat = makeMat({ color: 0xfff2cc, emissive: 0xffe6a0, emissiveIntensity: 0.95 });

      // Placed outside +-75m arena walls; bleacher front is local -X -> (-cos(yaw), sin(yaw)) = toCenter => yaw = atan2(-z, x)
      const corners = [
        { x: -82, z: -82, yaw: Math.atan2(82, -82) },
        { x: 82, z: -82, yaw: Math.atan2(82, 82) },
        { x: -82, z: 82, yaw: Math.atan2(-82, -82) },
        { x: 82, z: 82, yaw: Math.atan2(-82, 82) }
      ];
      for (let i = 0; i < corners.length; i++) {
        const cn = corners[i];
        const bMesh = new THREE.Mesh(bleacherGeo, bleacherMat);
        bMesh.position.set(cn.x, 4.4, cn.z);
        bMesh.rotation.y = cn.yaw;
        bMesh.castShadow = true;
        bMesh.receiveShadow = true;
        group.add(bMesh);

        // Tall stadium floodlight tower
        const poleCurve = new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 22.0, 0));
        const tower = new THREE.Group();
        const poleMesh = new THREE.Mesh(new THREE.TubeGeometry(poleCurve, 4, 0.34, 6, false), towerMat);
        poleMesh.castShadow = true;
        poleMesh.receiveShadow = true;
        tower.add(poleMesh);
        const headShape = new THREE.Shape();
        headShape.moveTo(-2.6, -0.7);
        headShape.lineTo(2.6, -0.7);
        headShape.lineTo(2.6, 0.7);
        headShape.lineTo(-2.6, 0.7);
        headShape.closePath();
        const head = new THREE.Mesh(new THREE.ExtrudeGeometry(headShape, { depth: 0.4, bevelEnabled: false }), lampMat);
        head.position.set(0, 22.0, 0.2);
        head.rotation.x = 0.38;
        head.castShadow = true;
        tower.add(head);
        tower.position.set(cn.x * 1.06, 4.2, cn.z * 1.06);
        tower.rotation.y = Math.atan2(-cn.x, -cn.z);
        group.add(tower);
      }

      const arenaSign = createSignBoard(tf, 'DEMOLITION ARENA', '#1e2328', '#f0ead6', '#e04838');
      arenaSign.position.set(0, 4.5, -72.0);
      group.add(arenaSign);

      scene.add(group);
    }

    return {
      mapId: 'derby',
      mapBounds: { minX: -75, maxX: 75, minZ: -75, maxZ: 75 },
      getGroundInfo: derbyGetGroundInfo,
      sampleHeight: derbySampleHeight,
      sampleSurface: derbySampleSurface,
      colliders: colliders,
      zones: zones,
      spawns: {
        player: playerSpawn,
        target: targetSpawn,
        targetParked: targetSpawn,
        targetPath: targetPath,
        aiSpawns: aiSpawns
      },
      targetPath: targetPath,
      propSpawns: propSpawns,
      gadgetSpawns: gadgetSpawns,
      group: group,
      dispose: function () {
        disposeGroup(group, scene);
      }
    };
  }

  // =========================================================================
  // MAP 4: MEGA RAMPA VERTICAL (Item 11 + Item 14 Washboard Strip)
  // =========================================================================
  function buildMegaRampMap(scene, texFactory) {
    const tf = texFactory || null;
    const group = (typeof THREE !== 'undefined' && scene) ? new THREE.Group() : null;
    if (group) group.name = 'Map_MegaRamp';

    function megaSampleHeight(x, z) {
      // Main vertical launch chute & kicker (x in [-11, 11], z in [-128, 0])
      if (Math.abs(x) <= 11.2 && z >= -128 && z <= 0.5) {
        const edgeBlend = smoothstep(11.2, 9.6, Math.abs(x));
        let h;
        if (z <= -104) {
          // Elevated launch platform at 34m
          h = 34.0;
        } else if (z <= -28) {
          // Steep curved parabolic descent from 34m down to 1.8m
          const t = (z - (-104)) / 76.0;
          const s = t * t * (3 - 2 * t);
          h = 34.0 * (1 - s) + 1.8 * s;
        } else {
          // Smooth upward ski-jump kicker from 1.8m up to 9.6m at z=0
          const t = (z - (-28)) / 28.0;
          h = 1.8 + t * t * 7.8;
        }
        return h * edgeBlend;
      }
      // East high-frequency corrugated washboard strip ("costelas de vaca", Item 14)
      if (x >= 22 && x <= 34 && z >= 18 && z <= 96) {
        const envX = smoothstep(22, 23.5, x) * smoothstep(34, 32.5, x);
        const envZ = smoothstep(18, 21, z) * smoothstep(96, 93, z);
        return (Math.sin(z * 2.3) * 0.16 + 0.16) * envX * envZ;
      }
      return 0;
    }

    function megaSampleSurface(x, z) {
      if (Math.abs(x) <= 11.2 && z >= -128 && z <= 165) return 'asphalt';
      if (x >= 22 && x <= 34 && z >= 18 && z <= 96) return 'concrete';
      return 'dirt';
    }

    function megaGetGroundInfo(x, z) {
      const h = megaSampleHeight(x, z);
      const eps = 0.45;
      const hx = megaSampleHeight(x + eps, z) - megaSampleHeight(x - eps, z);
      const hz = megaSampleHeight(x, z + eps) - megaSampleHeight(x, z - eps);
      const len = Math.hypot(-hx, 2 * eps, -hz) || 1;
      const surf = megaSampleSurface(x, z);
      const grip = surf === 'asphalt' ? 1.02 : (surf === 'concrete' ? 0.96 : 0.78);
      const roughness = surf === 'asphalt' ? 0.025 : (surf === 'concrete' ? 0.05 : 0.22);
      return {
        height: h,
        normal: { x: -hx / len, y: (2 * eps) / len, z: -hz / len },
        surface: surf,
        grip: grip,
        roughness: roughness
      };
    }

    const colliders = [
      { cx: 0, cz: 168, hx: 48, hz: 2.2, yaw: 0, height: 4.5, label: 'LANDING BARRIER' },
      { cx: -48, cz: 20, hx: 1.8, hz: 155, yaw: 0, height: 3.0, label: 'WEST WALL' },
      { cx: 48, cz: 20, hx: 1.8, hz: 155, yaw: 0, height: 3.0, label: 'EAST WALL' },
      { cx: 0, cz: -130, hx: 48, hz: 1.8, yaw: 0, height: 38.0, label: 'RAMP BOTTOM' }
    ];

    // B06: Colliders for all Mega Ramp steel support pillars (available in both browser & headless Node)
    for (let z = -120; z <= -24; z += 24) {
      const h = megaSampleHeight(0, z);
      if (h < 2.5) continue;
      for (let sx = -1; sx <= 1; sx += 2) {
        colliders.push({ cx: sx * 9.5, cz: z, hx: 0.7, hz: 0.7, yaw: 0, minY: 0, height: h, label: 'RAMP PILLAR' });
      }
    }

    const zones = [
      { name: 'PLATFORM 34M', minX: -14, maxX: 14, minZ: -130, maxZ: -95 },
      { name: 'MEGA RAMP DROP', minX: -14, maxX: 14, minZ: -95, maxZ: 2 },
      { name: 'LANDING ZONE', minX: -20, maxX: 20, minZ: 2, maxZ: 166 },
      { name: 'WASHBOARD', minX: 20, maxX: 36, minZ: 16, maxZ: 98 }
    ];

    const playerSpawn = { x: 0, y: 34.85, z: -116, yaw: Math.PI };
    const targetSpawn = { x: 0, y: 0.72, z: 72, yaw: 0 };
    const targetPath = [
      { x: -16, z: 45 }, { x: 16, z: 45 }, { x: 16, z: 120 }, { x: -16, z: 120 }
    ];
    const aiSpawns = [
      { x: -6, y: 0.72, z: 65, yaw: 0 },
      { x: 6, y: 0.72, z: 95, yaw: 0 },
      { x: 0, y: 0.72, z: 125, yaw: Math.PI }
    ];

    if (group && typeof THREE !== 'undefined') {
      // Base dirt/concrete ground plane (C23: fix 100x784 double UV tiling, contrast dark ramp deck vs light dirt)
      const groundMesh = buildTerrainGridMesh(-52, 52, -134, 172, 48, 96, megaSampleHeight, function (x, z, h, out) {
        if (Math.abs(x) <= 11.2 && z >= -128 && z <= 165) { out[0] = 0.44; out[1] = 0.47; out[2] = 0.52; return; }
        if (x >= 22 && x <= 34 && z >= 18 && z <= 96) { out[0] = 0.85; out[1] = 0.84; out[2] = 0.78; return; }
        out[0] = 0.92; out[1] = 0.84; out[2] = 0.68;
      }, getTiledTex(tf, 'dirt', 10, 28), 1, 1);
      group.add(groundMesh);

      // Steel gantry support towers under elevated ramp
      const towerMat = makeMat({ map: getTiledTex(tf, 'gantrySteel', 1, 5), color: 0x626c76 });
      const ringMat = makeMat({ color: 0xe6a822, emissive: 0x6e4408, emissiveIntensity: 0.5 });
      const hazMat = makeMat({ map: getTiledTex(tf, 'hazard', 6, 1), color: 0xffe488 });
      for (let z = -120; z <= -24; z += 24) {
        const h = megaSampleHeight(0, z);
        if (h < 2.5) continue;
        for (let sx = -1; sx <= 1; sx += 2) {
          const pillar = new THREE.Mesh(new THREE.BoxGeometry(1.4, h, 1.4), towerMat);
          pillar.position.set(sx * 9.5, h * 0.5, z);
          pillar.castShadow = true;
          pillar.receiveShadow = true;
          group.add(pillar);
        }
      }

      // Floating aerial jump rings over landing zone
      const ringZ = [32, 68, 108];
      for (let i = 0; i < ringZ.length; i++) {
        const ring = new THREE.Mesh(new THREE.TorusGeometry(6.2, 0.42, 6, 14), ringMat);
        ring.position.set(0, 12.5 - i * 2.2, ringZ[i]);
        ring.castShadow = true;
        group.add(ring);
      }

      // Distance marker boards (50M, 100M, 150M)
      /** @type {[string, number][]} */
      const distLabels = [['50M', 50], ['100M', 100], ['150M', 150]];
      for (let i = 0; i < distLabels.length; i++) {
        const sb = createSignBoard(tf, distLabels[i][0], '#1e2328', '#f0ead6', '#e0a826');
        sb.position.set(-14.5, 0, distLabels[i][1]);
        sb.rotation.y = Math.PI * 0.25;
        group.add(sb);
      }

      // End catch wall
      const catchWall = new THREE.Mesh(new THREE.BoxGeometry(96, 4.5, 4.4), hazMat);
      catchWall.position.set(0, 2.25, 168);
      catchWall.castShadow = true;
      catchWall.receiveShadow = true;
      group.add(catchWall);

      // Perimeter concrete Jersey walls matching WEST WALL, EAST WALL, and RAMP BOTTOM colliders
      const sideWallMat = makeMat({ map: getTiledTex(tf, 'concreteBarrier', 32, 1), color: 0xa6a8a0 });
      const sideWallGeo = new THREE.BoxGeometry(3.6, 3.0, 310);
      for (let sx = -1; sx <= 1; sx += 2) {
        const sideWall = new THREE.Mesh(sideWallGeo, sideWallMat);
        sideWall.position.set(sx * 48, 1.5, 20);
        sideWall.castShadow = true;
        sideWall.receiveShadow = true;
        group.add(sideWall);
      }
      const northWall = new THREE.Mesh(new THREE.BoxGeometry(96, 3.0, 3.6), sideWallMat);
      northWall.position.set(0, 1.5, -130);
      northWall.castShadow = true;
      northWall.receiveShadow = true;
      group.add(northWall);
      const rearStopWall = new THREE.Mesh(new THREE.BoxGeometry(28, 2.2, 3.6), hazMat);
      rearStopWall.position.set(0, 35.1, -130);
      rearStopWall.castShadow = true;
      rearStopWall.receiveShadow = true;
      group.add(rearStopWall);

      scene.add(group);
    }

    return {
      mapId: 'megaRamp',
      mapBounds: { minX: -50, maxX: 50, minZ: -132, maxZ: 170 },
      getGroundInfo: megaGetGroundInfo,
      sampleHeight: megaSampleHeight,
      sampleSurface: megaSampleSurface,
      colliders: colliders,
      zones: zones,
      spawns: {
        player: playerSpawn,
        target: targetSpawn,
        targetParked: targetSpawn,
        targetPath: targetPath,
        aiSpawns: aiSpawns
      },
      targetPath: targetPath,
      propSpawns: [],
      gadgetSpawns: [],
      group: group,
      dispose: function () { disposeGroup(group, scene); }
    };
  }

  // Some maps list colliders as {cx, cz, hx, hz, height}; physics needs cy/hy and solid,
  // and skips anything without solid. Stand those boxes on the ground.
  function normalizeColliders(list, groundAt) {
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      if (c && typeof c.height === 'number' && typeof c.hy !== 'number') {
        const gy = typeof c.minY === 'number' ? c.minY : (groundAt ? groundAt(c.cx, c.cz) : 0);
        c.hy = c.height / 2;
        c.cy = gy + c.height / 2;
        if (typeof c.solid !== 'boolean') c.solid = true;
      }
    }
    return list;
  }

  function buildMapRaw(mapId, scene, texFactory, openOpts) {
    if (mapId === 'touge') return buildTougeMap(scene, texFactory);
    if (mapId === 'derby') return buildDerbyMap(scene, texFactory);
    if (mapId === 'megaRamp') return buildMegaRampMap(scene, texFactory);
    if (mapId === 'cityCross') {
      // the open world keeps the old City Crossing id; main.js passes a region loaded off-thread
      const o = openOpts || {};
      const seed = o.seed || 1234, detail = o.detail || 'high';
      return buildOpenWorldMap(scene, texFactory, { seed, detail, region: o.region || generateRegion(seed, detail), renderer: o.renderer || null });
    }
    return buildProvingMap(scene, texFactory);
  }

  function buildMap(mapId, scene, texFactory, openOpts) {
    const built = buildMapRaw(mapId, scene, texFactory, openOpts);
    if (built && Array.isArray(built.colliders)) {
      normalizeColliders(built.colliders, typeof built.sampleHeight === 'function' ? built.sampleHeight : null);
    }
    return built;
  }

  return {
    MAP_LIST: MAP_LIST,
    buildMap: buildMap,
    normalizeColliders: normalizeColliders
  };
});

export default registry.PSXMapsRegistry;
