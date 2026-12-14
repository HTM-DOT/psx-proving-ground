import { streetscape, signalPhase, CURB } from './streetscape.js';

/**
 * PROP-081: Canonical shared traffic signal phase query used across traffic AI,
 * pedestrians, and visual traffic light lenses.
 * @param {number | { id: number }} nodeId
 * @param {number} time
 * @param {number} [dx=0]
 * @param {number} [dz=1]
 * @returns {'green'|'yellow'|'red'}
 */
export function signalPhaseAt(nodeId, time, dx = 0, dz = 1) {
  const id = (nodeId && typeof nodeId === 'object') ? nodeId.id : nodeId;
  return signalPhase(id, time, dx, dz);
}
import { ROAD_LIFT } from './bucket.js';
import * as THREE from 'three';
import { registry } from '../../registry.js';
import { makeRng } from './rng.js';
import { createOpenMaterials } from './materials.js';
import { createStreamer } from './streamer.js';
import { createRouter } from './route.js';

// The procedural open world as a map for the engine (replaces the old City Crossing map id).
// Same interface as the other maps, plus update / respawnPoint / isOutOfBounds.

if (registry) registry.signalPhaseAt = signalPhaseAt;

const BOUND = 4400;
const RIDGE = -3900;
const SPAWN_REFRESH = 100;

/**
 * PROP-52, PROP-077 & PROP-078: Single-draw-call low-resolution terrain shell spanning +-4500 m,
 * with radial inner-radius shader discard (zero overlap/Z-fighting with active streamed chunks)
 * and submarine vertex clamp (y <= -4.0 where terrain.sample < 0.5) so coastal tris never poke through sea.
 */
function buildDistantTerrainRing(region, terrainMat, innerRadius) {
  const N = 64;
  const vn = N + 1;
  const half = region.terrain.half || 4500;
  const step = (half * 2) / N;
  const pos = new Float32Array(vn * vn * 3);
  const nor = new Float32Array(vn * vn * 3);
  const uv = new Float32Array(vn * vn * 2);
  const col = new Float32Array(vn * vn * 3);
  const hGrid = new Float32Array(vn * vn);
  for (let j = 0; j < vn; j++) {
    const z = -half + j * step;
    for (let i = 0; i < vn; i++) {
      const x = -half + i * step;
      hGrid[j * vn + i] = region.terrain.sample(x, z);
    }
  }
  for (let j = 0; j < vn; j++) {
    const z = -half + j * step;
    for (let i = 0; i < vn; i++) {
      const k = j * vn + i;
      const x = -half + i * step;
      const h = hGrid[k];
      pos[k * 3] = x;
      // PROP-078: Submarine clamp ensures coastal triangles never pierce sea plane (y = 0)
      pos[k * 3 + 1] = h < 0.5 ? Math.min(-4.0, h - 3.2) : (h - 3.2);
      pos[k * 3 + 2] = z;
      const hL = hGrid[j * vn + Math.max(0, i - 1)];
      const hR = hGrid[j * vn + Math.min(N, i + 1)];
      const hD = hGrid[Math.max(0, j - 1) * vn + i];
      const hU = hGrid[Math.min(N, j + 1) * vn + i];
      const nx = hL - hR, nz = hD - hU, ny = 2 * step;
      const nl = Math.hypot(nx, ny, nz) || 1;
      nor[k * 3] = nx / nl; nor[k * 3 + 1] = ny / nl; nor[k * 3 + 2] = nz / nl;
      uv[k * 2] = x / 64; uv[k * 2 + 1] = z / 64;
      let r = 0.34, g = 0.41, b = 0.24;
      if (h < 0) { r = 0.32; g = 0.38; b = 0.36; }
      else if (h < 3) { r = 0.76; g = 0.70; b = 0.54; }
      else if (h > 220) { r = 0.80; g = 0.80; b = 0.82; }
      else if (h > 110) { r = 0.48; g = 0.46; b = 0.43; }
      col[k * 3] = r; col[k * 3 + 1] = g; col[k * 3 + 2] = b;
    }
  }
  const idx = new Uint16Array(N * N * 6);
  let p = 0;
  for (let j = 0; j < N; j++) for (let i = 0; i < N; i++) {
    const a = j * vn + i, b = a + 1, c = a + vn, d = c + 1;
    idx[p++] = a; idx[p++] = c; idx[p++] = b;
    idx[p++] = b; idx[p++] = c; idx[p++] = d;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  geo.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  geo.setIndex(new THREE.BufferAttribute(idx, 1));
  geo.computeBoundingSphere();
  const ringUniforms = {
    uCenterXZ: { value: new THREE.Vector2(0, 0) },
    uInnerRadius: { value: Math.max(0, innerRadius || 0) },
  };
  const ringMat = terrainMat && typeof terrainMat.clone === 'function' ? terrainMat.clone() : terrainMat;
  if (ringMat) {
    const prevKey = typeof ringMat.customProgramCacheKey === 'function' ? ringMat.customProgramCacheKey.bind(ringMat) : null;
    const prevCompile = typeof ringMat.onBeforeCompile === 'function' ? ringMat.onBeforeCompile.bind(ringMat) : null;
    ringMat.customProgramCacheKey = function () {
      return (prevKey ? prevKey() : '') + '_distant_ring_discard';
    };
    ringMat.onBeforeCompile = function (shader, renderer) {
      if (prevCompile) prevCompile(shader, renderer);
      shader.uniforms.uCenterXZ = ringUniforms.uCenterXZ;
      shader.uniforms.uInnerRadius = ringUniforms.uInnerRadius;
      shader.vertexShader = 'varying vec2 vDistantWorldXZ;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        '#include <begin_vertex>\nvec4 _dRingWp = modelMatrix * vec4(transformed, 1.0);\nvDistantWorldXZ = _dRingWp.xz;'
      );
      shader.fragmentShader = 'varying vec2 vDistantWorldXZ;\nuniform vec2 uCenterXZ;\nuniform float uInnerRadius;\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace(
        'void main() {',
        'void main() {\n  if (length(vDistantWorldXZ - uCenterXZ) < uInnerRadius) discard;'
      );
    };
    ringMat.needsUpdate = true;
  }
  const mesh = new THREE.Mesh(geo, ringMat);
  mesh.name = 'distant-terrain-ring';
  mesh.receiveShadow = false;
  mesh.castShadow = false;
  mesh.userData.ringUniforms = ringUniforms;
  mesh.userData.ownMaterial = ringMat && ringMat !== terrainMat;
  return mesh;
}

function seaMaterial() {
  const opts = { color: 0x2f5f78, transparent: true, opacity: 0.82, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 };
  const p = registry.PSXPipeline;
  return p && typeof p.makePSXMaterial === 'function' ? p.makePSXMaterial(opts) : new THREE.MeshLambertMaterial(opts);
}

/**
 * @param {any} scene THREE.Scene or null (headless)
 * @param {any} texFactory psx_pipeline texture factory or null
 * @param {{seed: number, detail: 'high'|'low', region: any}} opts
 */
export function buildOpenWorldMap(scene, texFactory, opts) {
  const { region, detail } = opts;
  const ground = region.ground;
  const router = createRouter(region.roads, region.lots);
  const group = new THREE.Group();
  group.name = 'Map_OpenWorld';
  const mats = createOpenMaterials(texFactory);
  // PROP-47 & PROP-51: 3-tier LoD radii with strict fog coupling (fogFar <= guaranteedChunkEdge - 32 m)
  const lod0Radius = detail === 'low' ? 240 : 320;
  const lod1Radius = detail === 'low' ? 520 : 640;
  const lod2Radius = detail === 'low' ? 880 : 1280;
  const guaranteedChunkEdge = lod2Radius - 256;
  const safeFogFar = detail === 'low' ? Math.min(580, guaranteedChunkEdge - 32) : Math.min(960, guaranteedChunkEdge - 32);
  const fogConfig = {
    far: detail === 'low' ? 1000 : 1400,
    fogNear: Math.round(safeFogFar * 0.42),
    fogFar: safeFogFar,
    guaranteedChunkEdge,
    lod0Radius,
    lod1Radius,
    lod2Radius,
  };
  const streamer = createStreamer(region, group, mats, {
    lod0Radius,
    lod1Radius,
    lod2Radius,
    buildsPerUpdate: detail === 'low' ? 3 : 4,
    budgetMs: 3.5,
  });

  // PROP-52, PROP-077 & PROP-078: Continuous low-res distant terrain shell with inner discard & submarine clamp
  const distantTerrain = buildDistantTerrainRing(region, mats.terrain, Math.max(0, guaranteedChunkEdge - 16));
  const distantRingUniforms = distantTerrain.userData.ringUniforms;
  group.add(distantTerrain);

  const SEA_SIZE = 3600;
  const SEA_REPEAT = 70;
  const sea = new THREE.Mesh(new THREE.PlaneGeometry(SEA_SIZE, SEA_SIZE, 32, 32), mats.water || seaMaterial());
  sea.rotation.x = -Math.PI / 2;
  sea.position.y = 0;
  sea.renderOrder = 1; // PROP-59: sea (1) < decals (2) < smoke (5) < rain (8)
  sea.name = 'sea';
  group.add(sea);

  // Dynamic traffic light lenses: 1 active lens (red/yellow/green) per signal head, 2 heads per pole
  const S = streetscape(region);
  const signalLights = (S && S.trafficLights ? S.trafficLights : []).map((tl) => {
    const theta = -(tl.yaw || 0);
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), theta);
    return {
      x: tl.x,
      y: ground.sampleHeight(tl.x, tl.z) + ROAD_LIFT + CURB,
      z: tl.z,
      cosY: Math.cos(theta),
      sinY: Math.sin(theta),
      quat: q,
      nodeId: tl.nodeId,
      adx: tl.adx != null ? tl.adx : -Math.sin(tl.yaw || 0),
      adz: tl.adz != null ? tl.adz : Math.cos(tl.yaw || 0),
    };
  });
  const sigNodes = [];
  if (S && S.signalNodes) {
    for (const id of S.signalNodes) {
      const n = region.roads.nodes[id];
      if (n) sigNodes.push({ id, x: n.x, z: n.z });
    }
  }
  let signalMesh = null;
  if (signalLights.length > 0) {
    const lensGeo = new THREE.BoxGeometry(0.24, 0.25, 0.04);
    const lensMat = new THREE.MeshBasicMaterial({ color: 0xffffff });
    signalMesh = new THREE.InstancedMesh(lensGeo, lensMat, signalLights.length * 2);
    signalMesh.setColorAt(0, new THREE.Color(1, 1, 1));
    signalMesh.count = 0;
    signalMesh.frustumCulled = false;
    signalMesh.name = 'traffic-signal-lenses';
    group.add(signalMesh);
  }
  const _tlMat = new THREE.Matrix4();
  const _tlPos = new THREE.Vector3();
  const _tlScale = new THREE.Vector3(1, 1, 1);
  const _tlColRed = new THREE.Color(1.0, 0.14, 0.10);
  const _tlColYellow = new THREE.Color(1.0, 0.82, 0.12);
  const _tlColGreen = new THREE.Color(0.14, 1.0, 0.34);
  const _tlHeadX = [-2.3, 0];
  const _tlHeadY = [4.35, 3.1];
  const signalCullDist = lod0Radius - 10;
  const signalCullDistSq = signalCullDist * signalCullDist;
  let signalTime = 0;
  let signalTimeSynced = false;
  let lastSignalTick = -1;
  let lastSigPx = 0;
  let lastSigPz = 0;
  let lastSigUpdateX = Infinity;
  let lastSigUpdateZ = Infinity;

  function updateSignalLights(t, px = lastSigPx, pz = lastSigPz) {
    if (!signalMesh) return;
    const tick = Math.floor(t * 10);
    const mdx = px - lastSigUpdateX, mdz = pz - lastSigUpdateZ;
    if (tick === lastSignalTick && mdx * mdx + mdz * mdz < 16) return;
    lastSignalTick = tick;
    lastSigUpdateX = px;
    lastSigUpdateZ = pz;
    let idx = 0;
    for (let i = 0; i < signalLights.length; i++) {
      const tl = signalLights[i];
      const dx = tl.x - px, dz = tl.z - pz;
      if (dx * dx + dz * dz > signalCullDistSq) continue;
      const phase = signalPhaseAt(tl.nodeId, t, tl.adx, tl.adz);
      const dy = phase === 'red' ? 0.86 : phase === 'yellow' ? 0.54 : 0.22;
      const col = phase === 'red' ? _tlColRed : phase === 'yellow' ? _tlColYellow : _tlColGreen;
      for (let h = 0; h < 2; h++) {
        const lx = _tlHeadX[h];
        const lz = 0.265;
        const wx = tl.x + lx * tl.cosY + lz * tl.sinY;
        const wy = tl.y + _tlHeadY[h] + dy;
        const wz = tl.z - lx * tl.sinY + lz * tl.cosY;
        _tlMat.compose(_tlPos.set(wx, wy, wz), tl.quat, _tlScale);
        signalMesh.setMatrixAt(idx, _tlMat);
        signalMesh.setColorAt(idx, col);
        idx++;
      }
    }
    signalMesh.count = idx;
    signalMesh.instanceMatrix.needsUpdate = true;
    if (signalMesh.instanceColor) signalMesh.instanceColor.needsUpdate = true;
  }

  function setSignalTime(t) {
    signalTime = t;
    signalTimeSynced = true;
    updateSignalLights(signalTime, lastSigPx, lastSigPz);
  }

  const _sigAheadRes = { dist: Infinity, phase: 'green' };
  function signalAhead(x, z, fx, fz) {
    _sigAheadRes.dist = Infinity;
    _sigAheadRes.phase = 'green';
    for (let i = 0; i < sigNodes.length; i++) {
      const n = sigNodes[i];
      const dx = n.x - x, dz = n.z - z;
      if (dx > 44 || dx < -44 || dz > 44 || dz < -44) continue;
      const along = dx * fx + dz * fz;
      if (along <= 5 || along >= 44) continue;
      const lat = Math.abs(dx * fz - dz * fx);
      if (lat > 10) continue;
      const phase = signalPhaseAt(n.id, signalTime, fx, fz);
      if (phase !== 'green' && along < _sigAheadRes.dist) {
        _sigAheadRes.dist = along;
        _sigAheadRes.phase = phase;
      }
    }
    return _sigAheadRes.dist < Infinity ? _sigAheadRes : null;
  }

  updateSignalLights(0);
  if (scene) scene.add(group);

  const adj = new Map();
  for (const e of region.roads.edges) {
    for (const id of [e.a, e.b]) { if (!adj.has(id)) adj.set(id, []); adj.get(id).push(e); }
  }
  const paved = (k) => k !== 'dirt';
  const onRoad = (p, yaw) => ({ x: p.x, y: ground.sampleHeight(p.x, p.z) + 0.85, z: p.z, yaw });

  function respawnPoint(x, z) {
    const p = ground.nearestRoadPoint(x, z, true) || ground.nearestRoadPoint(0, 0, true);
    return onRoad(p, p.yaw);
  }

  function isOutOfBounds(x, y, z) {
    if (Math.abs(x) > BOUND || Math.abs(z) > BOUND) return true;
    if (x < RIDGE || z < RIDGE) return true;
    return region.terrain.sample(x, z) < -1.2 && y < 0.3;
  }

  const aiSpawns = [];
  const targetPath = [];
  let lastRefresh = null;
  let refreshes = 0;

  function buildRoadPath(px, pz, seedOffset) {
    const rng = makeRng((region.seed + ((seedOffset || 0) * 7919)) >>> 0);
    let node = null, nd = Infinity;
    for (const n of region.roads.nodes) {
      const d = Math.hypot(n.x - px, n.z - pz);
      if (d < nd && (adj.get(n.id) || []).some((e) => paved(e.kind))) { nd = d; node = n; }
    }
    const out = [];
    let len = 0, prevEdge = null, guard = 0;
    while (node && len < 2200 && guard++ < 400) {
      const options = (adj.get(node.id) || []).filter((e) => paved(e.kind) && e !== prevEdge);
      const list = options.length ? options : (adj.get(node.id) || []).filter((e) => paved(e.kind));
      if (!list.length) break;
      const e = list[Math.floor(rng() * list.length)];
      const pts = e.a === node.id ? e.pts : e.pts.slice().reverse();
      for (let i = out.length ? 1 : 0; i < pts.length; i++) {
        const last = out[out.length - 1];
        if (last) len += Math.hypot(pts[i].x - last.x, pts[i].z - last.z);
        out.push({ x: pts[i].x, z: pts[i].z });
      }
      prevEdge = e;
      node = region.roads.nodes[e.a === node.id ? e.b : e.a];
    }
    return out;
  }

  function refreshSpawns(px, pz) {
    // four road points spread around the player, 150-400 m away
    const quad = [null, null, null, null];
    const score = [Infinity, Infinity, Infinity, Infinity];
    for (const e of region.roads.edges) {
      if (!paved(e.kind)) continue;
      for (let i = 1; i < e.pts.length; i++) {
        const p = e.pts[i];
        const d = Math.hypot(p.x - px, p.z - pz);
        if (d < 180 || d > 380 || region.terrain.sample(p.x, p.z) < 0.5) continue;
        const q = (p.x >= px ? 1 : 0) + (p.z >= pz ? 2 : 0);
        const sc = Math.abs(d - 270);
        if (sc < score[q]) { score[q] = sc; quad[q] = { p, yaw: Math.atan2(e.pts[i - 1].x - p.x, e.pts[i - 1].z - p.z) }; }
      }
    }
    const found = quad.filter(Boolean);
    aiSpawns.length = 0;
    for (let k = 0; k < 8; k++) {
      const f = found[k % Math.max(1, found.length)];
      if (f) {
        const sp = onRoad(f.p, f.yaw);
        if (k >= found.length && found.length > 0) {
          const shift = Math.floor(k / found.length) * 14;
          sp.x += -Math.sin(sp.yaw) * shift;
          sp.z += -Math.cos(sp.yaw) * shift;
          sp.y = ground.sampleHeight(sp.x, sp.z) + 0.85;
        }
        aiSpawns.push(sp);
      } else {
        aiSpawns.push(respawnPoint(px + 200 * Math.cos(k * 0.785), pz + 200 * Math.sin(k * 0.785)));
      }
    }

    // Build initial targetPath once; active AI cars keep their own stable paths via buildRoadPath
    if (targetPath.length === 0) {
      const built = buildRoadPath(px, pz, refreshes);
      for (let i = 0; i < built.length; i++) targetPath.push(built[i]);
    }
    lastRefresh = { x: px, z: pz };
    refreshes++;
  }

  const metro = region.roads.settlements.find((s) => s.kind === 'metro') || { x: 0, z: 0 };

  // gadget playgrounds at the generated sites: keep sites near metro + nearest of each kind
  // so distant sites kilometres away do not waste per-frame physics and draw calls
  const allSites = [];
  for (const k of region.lots.keys()) {
    for (const s of region.lots.get(...k.split(',').map(Number)).sites) {
      allSites.push({ s, d: Math.hypot(s.x - metro.x, s.z - metro.z) });
    }
  }
  allSites.sort((a, b) => a.d - b.d);
  const activeSites = [];
  const seenKinds = new Set();
  const SITE_RADIUS = detail === 'low' ? 1100 : 1500;
  for (let i = 0; i < allSites.length; i++) {
    const { s, d } = allSites[i];
    if (d <= SITE_RADIUS || !seenKinds.has(s.kind)) {
      activeSites.push(s);
      seenKinds.add(s.kind);
    }
  }
  const propSpawns = [], gadgetSpawns = [], hazardLayout = [], extrasLayout = [];
  for (let i = 0; i < activeSites.length; i++) {
    const s = activeSites[i];
    const at = (dx, dz) => ({ x: s.x + dx * s.radius, z: s.z + dz * s.radius });
    if (s.kind === 'plaza') {
      gadgetSpawns.push({ kind: 'launcher', ...at(0, 0), yaw: 0 });
      for (const [dx, dz] of [[-0.6, -0.6], [0.6, -0.6], [-0.6, 0.6], [0.6, 0.6]]) extrasLayout.push({ type: 'hydrant', ...at(dx, dz), yaw: 0 });
      propSpawns.push({ kind: 'crate', ...at(0.5, 0) }, { kind: 'crate', ...at(0.55, 0.08) });
    } else if (s.kind === 'construction') {
      gadgetSpawns.push({ kind: 'pendulum', ...at(0, 0), yaw: 0 });
      hazardLayout.push({ type: 'brick', ...at(0, -0.6), yaw: 0 }, { type: 'mud', ...at(0.5, 0.4), hx: 8, hz: 8, depth: 0.48 });
      for (let q = 0; q < 4; q++) propSpawns.push({ kind: 'barrel_explosive', ...at(-0.6 + q * 0.05, 0.5) });
      propSpawns.push({ kind: 'crate', ...at(0.6, -0.3) }, { kind: 'crate', ...at(0.65, -0.25) });
      for (let q = 0; q < 4; q++) extrasLayout.push({ type: 'cone', ...at(-0.6 + q * 0.4, -0.75), yaw: 0 });
      extrasLayout.push({ type: 'spike', ...at(0, 0.6), yaw: 0, len: 6.4 });
    } else if (s.kind === 'yard') {
      gadgetSpawns.push({ kind: 'crusher', ...at(0, 0), yaw: 0 });
      hazardLayout.push({ type: 'glass', ...at(0, -0.5), yaw: 0 }, { type: 'water', ...at(-0.45, 0.45), hx: 9, hz: 9, depth: 0.72 });
      for (let q = 0; q < 3; q++) propSpawns.push({ kind: 'barrel_oil', ...at(0.5, -0.1 + q * 0.06) });
    }
  }
  const player = respawnPoint(metro.x + 6, metro.z + 30);
  lastSigPx = player.x;
  lastSigPz = player.z;
  updateSignalLights(signalTime, lastSigPx, lastSigPz);
  refreshSpawns(player.x, player.z);
  const target = aiSpawns[0];

  let lastNightQ = -1;
  function syncAtmosphere(nightOverride) {
    let night = nightOverride;
    if (night == null) {
      if (scene && scene.fog && scene.fog.color) {
        const fc = scene.fog.color;
        const luma = 0.299 * fc.r + 0.587 * fc.g + 0.114 * fc.b;
        night = Math.max(0, Math.min(1, (0.55 - luma) / 0.42));
      } else {
        night = 0;
      }
    }
    const q = Math.round(night * 20);
    if (q === lastNightQ) return;
    lastNightQ = q;
    const n = q / 20;
    if (mats.glow && mats.glow.color) {
      const boost = 0.72 + n * 0.48;
      mats.glow.color.setRGB(Math.min(1, boost), Math.min(1, 0.94 * boost), Math.min(1, 0.78 * boost));
    }
    if (mats.office && mats.office.emissive) mats.office.emissive.setRGB(0.92 * n, 0.78 * n, 0.46 * n);
    if (mats.urbanMassing && mats.urbanMassing.emissive) mats.urbanMassing.emissive.setRGB(0.78 * n, 0.66 * n, 0.40 * n);
    if (mats.storefront && mats.storefront.emissive) mats.storefront.emissive.setRGB(0.32 * n, 0.25 * n, 0.14 * n);
    if (mats.house && mats.house.emissive) mats.house.emissive.setRGB(0.86 * n, 0.72 * n, 0.40 * n);
    if (mats.glass && mats.glass.emissive) mats.glass.emissive.setRGB(0.55 * n, 0.68 * n, 0.85 * n);
    if (mats.lamp && mats.lamp.emissive) mats.lamp.emissive.setRGB(0.68 * n, 0.54 * n, 0.22 * n);
    if (registry.PSXPipeline && registry.PSXPipeline.setAtmosphereUniforms) {
      registry.PSXPipeline.setAtmosphereUniforms({ nightFactor: n });
    }
  }

  let waterDriftX = 0;
  let waterDriftY = 0;
  if (distantRingUniforms) {
    distantRingUniforms.uCenterXZ.value.set(player.x, player.z);
  }

  function update(px, pz, yaw, dt) {
    streamer.update(px, pz, yaw);
    if (distantRingUniforms) {
      distantRingUniforms.uCenterXZ.value.set(px, pz);
      const effEdge = streamer.radii && typeof streamer.radii.guaranteedEdge === 'number'
        ? streamer.radii.guaranteedEdge : guaranteedChunkEdge;
      distantRingUniforms.uInnerRadius.value = Math.max(0, effEdge - 16);
    }
    lastSigPx = px;
    lastSigPz = pz;
    if (!signalTimeSynced && dt > 0) signalTime += dt;
    updateSignalLights(signalTime, px, pz);
    const sx = Math.round(px / 64) * 64;
    const sz = Math.round(pz / 64) * 64;
    sea.position.x = sx;
    sea.position.z = sz;
    if (mats.water && mats.water.map) {
      // PROP-55: Framerate-independent ocean UV scroll (dt clamped <= 0.05 s)
      const safeDt = Math.min(0.05, Math.max(0, dt > 0 ? dt : (1 / 60)));
      waterDriftX = (waterDriftX + 0.024 * safeDt) % 1;
      waterDriftY = (waterDriftY + 0.015 * safeDt) % 1;
      const uvPerM = SEA_REPEAT / SEA_SIZE;
      const wox = ((sx * uvPerM + waterDriftX) % 1 + 1) % 1;
      const woy = ((-sz * uvPerM + waterDriftY) % 1 + 1) % 1;
      mats.water.map.offset.set(wox, woy);
      if (mats.water.bumpMap) mats.water.bumpMap.offset.set(wox, woy);
      if (mats.water.specularMap) mats.water.specularMap.offset.set(wox, woy);
    }
    syncAtmosphere(null);
    if (!lastRefresh || Math.hypot(px - lastRefresh.x, pz - lastRefresh.z) > SPAWN_REFRESH) refreshSpawns(px, pz);
  }

  return {
    mapId: 'cityCross',
    mapBounds: { minX: -BOUND, maxX: BOUND, minZ: -BOUND, maxZ: BOUND },
    getGroundInfo: ground.getGroundInfo,
    sampleHeight: ground.sampleHeight,
    sampleSurface: ground.sampleSurface,
    colliders: streamer.colliders,
    collidersNear: streamer.collidersNear,
    zones: region.roads.settlements.map((s) => ({ name: s.name.toUpperCase(), x: s.x, z: s.z, radius: s.radius, kind: s.kind })),
    defaultZone: 'COUNTRYSIDE',
    spawns: { player, target, targetParked: target, targetPath, aiSpawns },
    targetPath,
    propSpawns,
    gadgetSpawns,
    hazardLayout,
    extrasLayout,
    group,
    region,
    update,
    setAtmosphere: syncAtmosphere,
    setSignalTime,
    getSignalTime: () => signalTime,
    signalAhead,
    signalPhaseAt,
    buildRoadPath,
    respawnPoint,
    refreshSpawns,
    routeToward: router.routeToward,
    isOutOfBounds,
    mats,
    fogConfig,
    /** Doors of shops, homes and lobbies in the chunks around a point. */
    doorsNear(x, z) {
      const S = streetscape(region), cx = Math.floor(x / 256), cz = Math.floor(z / 256), out = [];
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const d of S.chunk(cx + i, cz + j).doors) if (Math.abs(d.x - x) < 40 && Math.abs(d.z - z) < 40) out.push(d);
      return out;
    },
    dispose() {
      streamer.dispose();
      if (signalMesh) {
        group.remove(signalMesh);
        signalMesh.geometry.dispose();
        signalMesh.material.dispose();
        signalMesh = null;
      }
      group.remove(distantTerrain);
      distantTerrain.geometry.dispose();
      if (distantTerrain.userData && distantTerrain.userData.ownMaterial && distantTerrain.material) {
        distantTerrain.material.dispose();
      }
      group.remove(sea);
      sea.geometry.dispose();
      if (sea.material !== mats.water) sea.material.dispose();
      mats.dispose();
      if (scene) scene.remove(group);
    },
  };
}
