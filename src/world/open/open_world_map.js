import { streetscape, curbPoint } from './streetscape.js';
import * as THREE from 'three';
import { registry } from '../../registry.js';
import { makeRng } from './rng.js';
import { createOpenMaterials } from './materials.js';
import { createStreamer } from './streamer.js';
import { createRouter } from './route.js';

// The procedural open world as a map for the engine (replaces the old City Crossing map id).
// Same interface as the other maps, plus update / respawnPoint / isOutOfBounds.

const BOUND = 4400;
const RIDGE = -3900;
const SPAWN_REFRESH = 100;

function seaMaterial() {
  const opts = { color: 0x2f5f78, transparent: true, opacity: 0.82, depthWrite: false };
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
  const router = createRouter(region.roads);
  const group = new THREE.Group();
  group.name = 'Map_OpenWorld';
  const mats = createOpenMaterials(texFactory);
  const streamer = createStreamer(region, group, mats, detail === 'low'
    ? { lod0Radius: 260, lod1Radius: 650, buildsPerUpdate: 1 }
    : { lod0Radius: 420, lod1Radius: 960, buildsPerUpdate: 2 });

  const sea = new THREE.Mesh(new THREE.PlaneGeometry(2600, 2600), mats.water || seaMaterial());
  sea.rotation.x = -Math.PI / 2;
  sea.position.y = 0;
  sea.name = 'sea';
  group.add(sea);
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

  function refreshSpawns(px, pz) {
    // four road points spread around the player, 150-400 m away
    const scan = (lo, hi) => {
      const quad = [null, null, null, null];
      const score = [Infinity, Infinity, Infinity, Infinity];
      for (const e of region.roads.edges) {
        if (!paved(e.kind)) continue;
        for (let i = 1; i < e.pts.length; i++) {
          const p = e.pts[i];
          const d = Math.hypot(p.x - px, p.z - pz);
          if (d < lo || d > hi || region.terrain.sample(p.x, p.z) < 0.5) continue;
          const q = (p.x >= px ? 1 : 0) + (p.z >= pz ? 2 : 0);
          const sc = Math.abs(d - 270);
          if (sc < score[q]) { score[q] = sc; quad[q] = { p, yaw: Math.atan2(e.pts[i - 1].x - p.x, e.pts[i - 1].z - p.z) }; }
        }
      }
      return quad.filter(Boolean);
    };
    // out in the fields the nearest paved road can sit right at the edge of the usual band
    let found = scan(180, 380);
    if (!found.length) found = scan(150, 400);
    aiSpawns.length = 0;
    for (let k = 0; k < 4; k++) {
      const f = found[k % Math.max(1, found.length)];
      if (f) aiSpawns.push(onRoad(f.p, f.yaw));
      else aiSpawns.push(respawnPoint(px + 200 * Math.cos(k), pz + 200 * Math.sin(k)));
    }

    // a ~2 km drive along the road graph from the nearest junction
    const rng = makeRng((region.seed + refreshes * 7919) >>> 0);
    let node = null, nd = Infinity;
    for (const n of region.roads.nodes) {
      const d = Math.hypot(n.x - px, n.z - pz);
      if (d < nd && (adj.get(n.id) || []).some((e) => paved(e.kind))) { nd = d; node = n; }
    }
    targetPath.length = 0;
    let len = 0, prevEdge = null, guard = 0;
    while (node && len < 2000 && guard++ < 400) {
      const options = (adj.get(node.id) || []).filter((e) => paved(e.kind) && e !== prevEdge);
      const list = options.length ? options : (adj.get(node.id) || []).filter((e) => paved(e.kind));
      if (!list.length) break;
      const e = list[Math.floor(rng() * list.length)];
      const pts = e.a === node.id ? e.pts : e.pts.slice().reverse();
      for (let i = targetPath.length ? 1 : 0; i < pts.length; i++) {
        const last = targetPath[targetPath.length - 1];
        if (last) len += Math.hypot(pts[i].x - last.x, pts[i].z - last.z);
        targetPath.push({ x: pts[i].x, z: pts[i].z });
      }
      prevEdge = e;
      node = region.roads.nodes[e.a === node.id ? e.b : e.a];
    }
    lastRefresh = { x: px, z: pz };
    refreshes++;
  }

  // gadget playgrounds at the generated sites: city plaza, construction site, industrial yard
  const propSpawns = [], gadgetSpawns = [], hazardLayout = [], extrasLayout = [];
  for (const k of region.lots.keys()) {
    for (const s of region.lots.get(...k.split(',').map(Number)).sites) {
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
  }

  const metro = region.roads.settlements.find((s) => s.kind === 'metro') || { x: 0, z: 0 };
  const player = respawnPoint(metro.x + 6, metro.z + 30);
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
    // facades carry a map of which rooms have the light on: the walls stay dark, the windows glow
    /** @type {Array<[string, number]>} */
    const lit = [['office', 0.9], ['house', 0.85], ['brick', 0.85], ['glass', 0.8]];
    for (const [k, w] of lit) {
      const m = mats[k];
      if (!m || !m.emissive) continue;
      if (m.emissiveMap) m.emissive.setRGB(w * n, w * n, w * n);
      else m.emissive.setRGB(0.3 * n, 0.24 * n, 0.14 * n); // no window map (headless): a faint glow
    }
    if (mats.pane && mats.pane.emissive) { // from inside, the windows go from daylight to the dark blue of night
      mats.pane.emissive.setRGB(0.6 - 0.56 * n, 0.64 - 0.58 * n, 0.66 - 0.54 * n);
      mats.pane.color.setRGB(1 - 0.9 * n, 1 - 0.9 * n, 1 - 0.85 * n);
    }
    if (mats.paneCity && mats.paneCity.emissive) { // the city out of a high window: day sheet, then the lit windows
      const pc = mats.paneCity, sh = pc.userData.sheets, dark = n > 0.5;
      if (sh && sh.day && pc.emissiveMap !== (dark ? sh.night : sh.day)) pc.emissiveMap = dark ? sh.night : sh.day;
      const k = dark ? 0.45 + 0.55 * (n - 0.5) * 2 : 0.62 - 0.5 * n * 2 * 0.7;
      pc.emissive.setRGB(k, k * (dark ? 1 : 0.99), k * (dark ? 1 : 0.97));
      pc.color.setRGB(0.5 - 0.45 * n, 0.5 - 0.45 * n, 0.52 - 0.45 * n);
    }
    if (mats.storefront && mats.storefront.emissive) mats.storefront.emissive.setRGB(0.26 * n, 0.2 * n, 0.11 * n);
    if (mats.lamp && mats.lamp.emissive) mats.lamp.emissive.setRGB(1.0 * n, 0.82 * n, 0.5 * n);
    if (mats.lampPool) { mats.lampPool.color.setRGB(0.8 * n, 0.6 * n, 0.32 * n); mats.lampPool.visible = n > 0.05; }
  }

  function update(px, pz, yaw) {
    streamer.update(px, pz, yaw);
    sea.position.x = Math.round(px / 64) * 64;
    sea.position.z = Math.round(pz / 64) * 64;
    if (mats.water && mats.water.map) { mats.water.map.offset.x = (mats.water.map.offset.x + 0.0004) % 1; mats.water.map.offset.y = (mats.water.map.offset.y + 0.00025) % 1; }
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
    /** The time of day, for shop windows that light only while the shop is open. */
    setMinute(m) { if (mats.storefront && mats.storefront.userData.hour) mats.storefront.userData.hour.value = ((((m % 1440) + 1440) % 1440) / 60); },
    respawnPoint,
    refreshSpawns,
    routeToward: router.routeToward,
    isOutOfBounds,
    mats,
    /** Doors of shops, homes and lobbies in the chunks around a point. */
    doorsNear(x, z) {
      const S = streetscape(region), cx = Math.floor(x / 256), cz = Math.floor(z / 256), out = [];
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) for (const d of S.chunk(cx + i, cz + j).doors) if (Math.abs(d.x - x) < 40 && Math.abs(d.z - z) < 40) out.push(d);
      return out;
    },
    /** Doors of shops, homes and lobbies within r metres of a point, from every chunk it touches. */
    doorsWithin(x, z, r) {
      const S = streetscape(region), out = [];
      const c0x = Math.floor((x - r) / 256), c1x = Math.floor((x + r) / 256), c0z = Math.floor((z - r) / 256), c1z = Math.floor((z + r) / 256);
      for (let i = c0x; i <= c1x; i++) for (let j = c0z; j <= c1z; j++) for (const d of S.chunk(i, j).doors) if (Math.hypot(d.x - x, d.z - z) <= r) out.push(d);
      return out;
    },
    /** The spot on the curb in front of a door, where someone waits for a car, and the street's direction there. */
    curbFor(d) { return curbPoint(streetscape(region).layout, d); },
    dispose() {
      streamer.dispose();
      group.remove(sea);
      sea.geometry.dispose();
      if (sea.material !== mats.water) sea.material.dispose();
      mats.dispose();
      if (scene) scene.remove(group);
    },
  };
}
