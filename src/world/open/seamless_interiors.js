// A20 / P33, P36-P43, P45, P46: World-Space 3-Tier Seamless Walk-In Interior Streamer.
// Anchors enterable building interiors directly at their real world coordinates
// (cx, floorY, cz, yaw) with zero subterranean pocket rooms and zero fade-to-black cuts:
//   Tier 1 (> 38 m, up to 96 m): Backlit interior-mapping window backdrop plane
//   Tier 2 (16 m - 38 m): 3D room shell (inset >= 0.12 m inside exterior shell) + pooled warm PointLight
//   Tier 3 (< 18 m or occupied): Full interactive furnishings (reusing interiors.js) + hinged animated door

import * as THREE from 'three';
import { Bucket } from './bucket.js';
import { isEnterableBuilding, getDoorOpeningSpec } from './lots.js';
import { doorAtlasUV } from './materials.js';
import {
  buildInterior,
  updateKeeperHeadTracking,
  updateInteriorPatrons,
} from './interiors.js';

const TIER1_MAX_DIST = 96;
const TIER2_ENTER_DIST = 38;
const TIER2_EXIT_DIST = 42;
const TIER3_ENTER_DIST = 18;
const TIER3_EXIT_DIST = 21;
const MAX_ACTIVE_LIGHTS = 4;
const MAX_TIER3_ROOMS = 4;
const MAX_TIER2_ROOMS = 14;
const DOOR_AUTO_OPEN_DIST = 2.4;
const DOOR_CLOSE_DELAY_S = 3.5;
const DOOR_OPEN_ANGLE = (85 * Math.PI) / 180;
const BLEND_TRANSITION_M = 1.6;
const INNER_WALL_INSET = 0.14;

const ROOM_LIGHT_COLORS = {
  diner: 0xffd296,
  cafe: 0xffd7a0,
  bar: 0xff9b54,
  pharmacy: 0xe6f8ff,
  grocery: 0xfff5e0,
  laundry: 0xdff2ff,
  hardware: 0xffebc2,
  barber: 0xfff2dc,
  video: 0xd0d8ff,
  books: 0xffe0b2,
  home: 0xffd49e,
  garage: 0xe8eef8,
  station: 0xfff0d4,
  warehouse: 0xe4e8f0,
  barn: 0xffd89b,
  lobby: 0xffe6c2,
};

function resolveRoomType(door) {
  if (!door) return 'shop';
  if (door.use === 'shop' && door.shop && door.shop.type) return door.shop.type;
  if (door.use === 'home' || (door.building && door.building.kind === 'house')) return 'home';
  if (door.use === 'garage' || (door.building && door.building.kind === 'garage')) return 'garage';
  if (door.use === 'station' || (door.building && door.building.kind === 'station')) return 'station';
  if (door.use === 'warehouse' || (door.building && door.building.kind === 'warehouse')) return 'warehouse';
  if (door.use === 'barn' || (door.building && door.building.kind === 'barn')) return 'barn';
  return 'shop';
}

function resolveFloorMat(mats, roomType) {
  if (roomType === 'home' || roomType === 'barn' || roomType === 'cafe' || roomType === 'books') {
    return mats.floorWood || mats.concrete;
  }
  if (roomType === 'lobby' || roomType === 'bar' || roomType === 'video') {
    return mats.floorCarpet || mats.concrete;
  }
  if (roomType === 'warehouse' || roomType === 'garage' || roomType === 'station') {
    return mats.concrete || mats.floorTile;
  }
  return mats.floorTile || mats.concrete;
}

function disposeGroup(group) {
  if (!group) return;
  group.traverse((obj) => {
    if (obj.isMesh && obj.geometry && !obj.userData.sharedGeo) {
      obj.geometry.dispose();
    }
  });
}

/**
 * Build a hinged physical door leaf + pivot anchored at the doorway jamb in building-local space
 * (local +Z faces outward along door normal, matching buildInterior's frame).
 */
function buildHingedDoor(door, b, spec, mats) {
  const leafW = Math.max(0.85, Math.min(1.5, spec.halfW * 2 - 0.06));
  const leafH = Math.max(1.95, spec.height - 0.06);
  const leafT = 0.06;
  const D = Math.max(1.8, (b.hz || 4.5) - INNER_WALL_INSET);
  // Compute door U in buildInterior local frame (where +Z = (door.nx, door.nz))
  const yaw = Math.atan2(door.nx, door.nz);
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const dx = door.x - (b.x ?? door.x);
  const dz = door.z - (b.z ?? door.z);
  const localU = dx * cs - dz * sn;
  const maxU = Math.max(0, (b.hx || 4.5) - spec.halfW - 0.32);
  const uClamped = Math.max(-maxU, Math.min(maxU, localU));

  const uv = doorAtlasUV(
    spec.isGarage ? 'garage' : spec.isHouse ? 'house' : 'shop',
    (door.id || 1) * 31
  );

  // Build unit door geometry with hinge along local X = 0, extending to +leafW
  const geo = new THREE.BoxGeometry(leafW, leafH, leafT);
  geo.translate(leafW * 0.5, leafH * 0.5, 0);

  // Remap front & back faces of the BoxGeometry to the single atlas quadrant (A21 / P44)
  const uvAttr = geo.attributes.uv;
  if (uvAttr) {
    for (let i = 0; i < uvAttr.count; i++) {
      const u = uvAttr.getX(i);
      const v = uvAttr.getY(i);
      uvAttr.setXY(i, uv.u0 + u * (uv.u1 - uv.u0), uv.v0 + v * (uv.v1 - uv.v0));
    }
    uvAttr.needsUpdate = true;
  }
  // Ensure white vertex colors for vertexColors:true mats.doors so the 1-quadrant door texture renders crisply!
  const posAttr = geo.attributes.position;
  if (posAttr && !geo.attributes.color) {
    const cols = new Float32Array(posAttr.count * 3);
    cols.fill(1.0);
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }

  const mesh = new THREE.Mesh(geo, mats.doors || mats.wall);
  mesh.name = 'seamless-door-leaf';
  mesh.castShadow = false;
  mesh.receiveShadow = true;

  const pivot = new THREE.Group();
  pivot.name = 'seamless-door-pivot';
  // Hinge at left jamb (uClamped - leafW * 0.5) on the outer threshold plane
  pivot.position.set(uClamped - leafW * 0.5, 0.02, D + 0.03);
  pivot.add(mesh);

  return { pivot, leafW, leafH, uClamped, D };
}

/**
 * Build Tier 1 lightweight backlit interior-mapping window backdrop plane
 * seated 0.14 m inside the storefront glass.
 */
function buildTier1Backdrop(b, mats) {
  const W = Math.max(1.4, (b.hx || 4.5) - INNER_WALL_INSET);
  const D = Math.max(1.8, (b.hz || 4.5) - INNER_WALL_INSET);
  const H = Math.max(2.3, Math.min(3.3, (b.h || 3.2) - 0.16));
  const geo = new THREE.PlaneGeometry(W * 1.92, H * 0.92);
  const t1Pos = geo.attributes.position;
  if (t1Pos && !geo.attributes.color) {
    const cols = new Float32Array(t1Pos.count * 3);
    for (let i = 0; i < t1Pos.count; i++) { cols[i * 3] = 1.0; cols[i * 3 + 1] = 0.94; cols[i * 3 + 2] = 0.82; }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }
  const mesh = new THREE.Mesh(geo, mats.interiorBackdrop || mats.glow || mats.wall);
  mesh.position.set(0, H * 0.5, D - 0.18);
  mesh.name = 'seamless-tier1-backdrop';
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

/**
 * Build Tier 2 3D room shell (floor, ceiling, inner walls inset >= 0.14 m inside exterior
 * shell so zero Z-fighting, with carved doorway gap in the +Z front inner wall).
 */
function buildTier2Shell(door, b, spec, roomType, mats) {
  const W = Math.max(1.55, (b.hx || 4.5) - INNER_WALL_INSET);
  const D = Math.max(2.0, (b.hz || 4.5) - INNER_WALL_INSET);
  const H = Math.max(2.55, Math.min(roomType === 'warehouse' || roomType === 'barn' ? 3.9 : 3.2, (b.h || 3.2) - INNER_WALL_INSET));

  const yaw = Math.atan2(door.nx, door.nz);
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const dx = door.x - (b.x ?? door.x);
  const dz = door.z - (b.z ?? door.z);
  const localU = dx * cs - dz * sn;
  const maxU = Math.max(0, W - spec.halfW - 0.18);
  const doorU = Math.max(-maxU, Math.min(maxU, localU));

  const floorB = new Bucket();
  const wallB = new Bucket();

  // Floor with baked corner AO
  const fCenter = [0.80, 0.78, 0.74];
  const fEdge = [0.58, 0.56, 0.52];
  const vc = floorB.v(0, 0.015, 0, W / 3, D / 3, fCenter);
  const v00 = floorB.v(-W, 0.015, -D, 0, 0, fEdge);
  const v10 = floorB.v(W, 0.015, -D, W / 1.5, 0, fEdge);
  const v11 = floorB.v(W, 0.015, D, W / 1.5, D / 1.5, fEdge);
  const v01 = floorB.v(-W, 0.015, D, 0, D / 1.5, fEdge);
  floorB.tri(vc, v00, v10, 0, 1, 0);
  floorB.tri(vc, v10, v11, 0, 1, 0);
  floorB.tri(vc, v11, v01, 0, 1, 0);
  floorB.tri(vc, v01, v00, 0, 1, 0);

  // Ceiling (facing downward)
  const ceilCol = roomType === 'bar' ? [0.36, 0.30, 0.26] : [0.82, 0.80, 0.76];
  const c0 = wallB.v(-W, H, -D, 0, 0, ceilCol);
  const c1 = wallB.v(W, H, -D, W / 2, 0, ceilCol);
  const c2 = wallB.v(W, H, D, W / 2, D / 2, ceilCol);
  const c3 = wallB.v(-W, H, D, 0, D / 2, ceilCol);
  wallB.tri(c0, c2, c1, 0, -1, 0);
  wallB.tri(c0, c3, c2, 0, -1, 0);

  // Inner walls with warm ambient tint
  const wCol = roomType === 'bar' ? [0.46, 0.34, 0.28]
    : roomType === 'diner' ? [0.92, 0.84, 0.72]
      : roomType === 'pharmacy' ? [0.88, 0.94, 0.92]
        : roomType === 'home' ? [0.88, 0.83, 0.74]
          : [0.84, 0.82, 0.78];

  const addWallQuad = (x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, nx, ny, nz, u1, v1, col) => {
    const i0 = wallB.v(x0, y0, z0, 0, 0, col, nx, ny, nz);
    const i1 = wallB.v(x1, y1, z1, u1, 0, col, nx, ny, nz);
    const i2 = wallB.v(x2, y2, z2, u1, v1, col, nx, ny, nz);
    const i3 = wallB.v(x3, y3, z3, 0, v1, col, nx, ny, nz);
    wallB.quad(i0, i1, i2, i3, nx, ny, nz);
  };

  // Back wall (-Z, normal +Z)
  addWallQuad(-W, 0, -D, W, 0, -D, W, H, -D, -W, H, -D, 0, 0, 1, W / 2, H / 2, wCol);
  // Left wall (-X, normal +X)
  addWallQuad(-W, 0, D, -W, 0, -D, -W, H, -D, -W, H, D, 1, 0, 0, D / 2, H / 2, wCol);
  // Right wall (+X, normal -X)
  addWallQuad(W, 0, -D, W, 0, D, W, H, D, W, H, -D, -1, 0, 0, D / 2, H / 2, wCol);

  // Front inner wall (+Z, normal -Z) split around carved doorway & low sill
  const gapL = Math.max(-W, doorU - spec.halfW);
  const gapR = Math.min(W, doorU + spec.halfW);
  const sillH = spec.isHouse ? 0.95 : 0.72;
  const winTop = Math.min(H - 0.25, spec.height);

  // Left of doorway: low sill + header above window (leaving window open to street!)
  if (gapL > -W + 0.08) {
    addWallQuad(gapL, 0, D, -W, 0, D, -W, sillH, D, gapL, sillH, D, 0, 0, -1, (gapL + W) / 2, sillH / 2, wCol);
    if (H > winTop + 0.06) {
      addWallQuad(gapL, winTop, D, -W, winTop, D, -W, H, D, gapL, H, D, 0, 0, -1, (gapL + W) / 2, (H - winTop) / 2, wCol);
    }
  }
  // Right of doorway: low sill + header above window
  if (W > gapR + 0.08) {
    addWallQuad(W, 0, D, gapR, 0, D, gapR, sillH, D, W, sillH, D, 0, 0, -1, (W - gapR) / 2, sillH / 2, wCol);
    if (H > winTop + 0.06) {
      addWallQuad(W, winTop, D, gapR, winTop, D, gapR, H, D, W, H, D, 0, 0, -1, (W - gapR) / 2, (H - winTop) / 2, wCol);
    }
  }
  // Lintel above doorway
  if (H > spec.height + 0.05) {
    addWallQuad(gapR, spec.height, D, gapL, spec.height, D, gapL, H, D, gapR, H, D, 0, 0, -1, (gapR - gapL) / 2, (H - spec.height) / 2, wCol);
  }

  const group = new THREE.Group();
  group.name = 'seamless-tier2-shell';

  const fGeo = floorB.geometry();
  if (fGeo) {
    const fMesh = new THREE.Mesh(fGeo, resolveFloorMat(mats, roomType));
    fMesh.receiveShadow = true;
    group.add(fMesh);
  }
  const wGeo = wallB.geometry();
  if (wGeo) {
    const wMesh = new THREE.Mesh(wGeo, mats.wall || mats.concrete);
    wMesh.receiveShadow = true;
    group.add(wMesh);
  }

  return { group, W, D, H };
}

/**
 * Create the 3-tier world-space seamless walk-in interior manager.
 * @param {{ scene?: any, worldGroup?: any, ground: any, streamer?: any, mats: any, region?: any }} cfg
 */
export function createSeamlessInteriorManager({ scene, worldGroup, ground, streamer, mats, region } = {}) {
  const root = new THREE.Group();
  root.name = 'seamless-interiors-root';
  const host = worldGroup || scene;
  if (host) host.add(root);

  // Pooled warm interior point lights (never kill the outdoor sun!)
  const lightPool = [];
  for (let i = 0; i < MAX_ACTIVE_LIGHTS; i++) {
    const pt = new THREE.PointLight(0xffd7a0, 0, 14, 1.8);
    pt.castShadow = false;
    pt.visible = false;
    root.add(pt);
    lightPool.push({ light: pt, ownerId: null });
  }

  /** @type {Map<string, any>} */
  const entries = new Map();
  let lastPadSig = '';
  let activeInterior = null;
  let indoorBlend = 0;
  let roomType = null;
  let shelterBoxes = [];

  function entryKey(door) {
    if (door.id != null) return String(door.id);
    const b = door.building;
    return b ? `${Math.round(b.x)}_${Math.round(b.z)}` : `${Math.round(door.x)}_${Math.round(door.z)}`;
  }

  function makeEntry(door) {
    const b = door.building;
    const spec = getDoorOpeningSpec(b, door.u || 0);
    const rType = resolveRoomType(door);
    const baseY = ground ? ground.groundAt(b.x, b.z) : 0;
    const floorY = baseY + spec.baseOffset;
    const yaw = Math.atan2(door.nx, door.nz);

    const anchor = new THREE.Group();
    anchor.name = 'seamless-lot-' + entryKey(door);
    anchor.position.set(b.x, floorY, b.z);
    anchor.rotation.y = yaw;
    root.add(anchor);

    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    return {
      key: entryKey(door),
      door,
      building: b,
      spec,
      roomType: rType,
      cx: b.x,
      cz: b.z,
      floorY,
      yaw,
      cs,
      sn,
      hx: Math.max(1.55, (b.hx || 4.5) - INNER_WALL_INSET),
      hz: Math.max(2.0, (b.hz || 4.5) - INNER_WALL_INSET),
      h: Math.max(2.55, Math.min(3.9, (b.h || 3.2) - INNER_WALL_INSET)),
      anchor,
      tier: 0,
      tier1Group: null,
      tier2Group: null,
      tier3Interior: null,
      hingedDoor: null,
      doorAngle: 0,
      doorTargetAngle: 0,
      doorCloseTimer: 0,
      forcedOpen: false,
      lightSlot: null,
      lastSeenFrame: 0,
    };
  }

  function releaseLight(entry) {
    if (!entry.lightSlot) return;
    entry.lightSlot.light.visible = false;
    entry.lightSlot.light.intensity = 0;
    entry.lightSlot.ownerId = null;
    entry.lightSlot = null;
  }

  function acquireLight(entry) {
    if (entry.lightSlot) return;
    for (let i = 0; i < lightPool.length; i++) {
      if (!lightPool[i].ownerId) {
        const slot = lightPool[i];
        slot.ownerId = entry.key;
        slot.light.color.setHex(ROOM_LIGHT_COLORS[entry.roomType] || 0xffd7a0);
        slot.light.position.set(entry.cx, entry.floorY + Math.min(2.6, entry.h - 0.35), entry.cz);
        slot.light.intensity = 2.6;
        slot.light.distance = Math.max(10, Math.hypot(entry.hx, entry.hz) * 2.2);
        slot.light.visible = true;
        entry.lightSlot = slot;
        return;
      }
    }
  }

  function setEntryTier(entry, targetTier) {
    if (entry.tier === targetTier) return;

    // Tear down Tier 3 if dropping below 3
    if (entry.tier === 3 && targetTier < 3) {
      if (entry.tier3Interior) {
        if (entry.tier3Interior.group) {
          root.remove(entry.tier3Interior.group);
          disposeGroup(entry.tier3Interior.group);
        }
        entry.tier3Interior = null;
      }
      if (entry.hingedDoor) {
        entry.anchor.remove(entry.hingedDoor.pivot);
        disposeGroup(entry.hingedDoor.pivot);
        entry.hingedDoor = null;
      }
    }

    // Tear down Tier 2 if dropping below 2
    if (entry.tier >= 2 && targetTier < 2) {
      if (entry.tier2Group) {
        entry.anchor.remove(entry.tier2Group);
        disposeGroup(entry.tier2Group);
        entry.tier2Group = null;
      }
      releaseLight(entry);
    }

    // Tear down Tier 1 if moving to 0 or >= 2
    if (entry.tier1Group && targetTier !== 1) {
      entry.anchor.remove(entry.tier1Group);
      disposeGroup(entry.tier1Group);
      entry.tier1Group = null;
    }

    // Build Tier 1
    if (targetTier === 1 && !entry.tier1Group) {
      entry.tier1Group = buildTier1Backdrop(entry.building, mats);
      entry.anchor.add(entry.tier1Group);
    }

    // Build Tier 2 (shared base for Tier 2 & Tier 3)
    if (targetTier >= 2 && !entry.tier2Group) {
      const shell = buildTier2Shell(entry.door, entry.building, entry.spec, entry.roomType, mats);
      entry.tier2Group = shell.group;
      entry.anchor.add(entry.tier2Group);
      acquireLight(entry);
    }

    // Build Tier 3 (full furnishings + hinged animated physical door)
    if (targetTier === 3 && !entry.tier3Interior) {
      try {
        const built = buildInterior(entry.door, mats, entry.floorY, {
          worldSpace: true,
          skipShell: true,
          noLights: true,
        });
        if (built && built.group) {
          root.add(built.group);
          entry.tier3Interior = built;
        }
      } catch (_e) {
        entry.tier3Interior = null;
      }
      if (!entry.hingedDoor) {
        entry.hingedDoor = buildHingedDoor(entry.door, entry.building, entry.spec, mats);
        entry.anchor.add(entry.hingedDoor.pivot);
        entry.doorAngle = 0;
      }
    }

    entry.tier = targetTier;
  }

  function destroyEntry(entry) {
    setEntryTier(entry, 0);
    root.remove(entry.anchor);
    entries.delete(entry.key);
  }

  function syncFloorPads() {
    if (!ground || typeof ground.registerInteriorFloorPad !== 'function') return;
    const active = [];
    for (const e of entries.values()) {
      if (e.tier >= 2) active.push(e);
    }
    const sig = active.map((e) => e.key).sort().join('|');
    if (sig === lastPadSig) return;
    lastPadSig = sig;
    if (typeof ground.clearInteriorFloorPads === 'function') {
      ground.clearInteriorFloorPads();
    }
    for (let i = 0; i < active.length; i++) {
      const e = active[i];
      ground.registerInteriorFloorPad({
        cx: e.cx,
        cz: e.cz,
        hx: e.hx + 0.16,
        hz: e.hz + 0.16,
        yFloor: e.floorY,
        yaw: e.yaw,
        rampWidth: 0.35,
      });
    }
  }

  /** Transform world (x, z) into entry-local (lx, lz) where +Z faces outward along door normal. */
  function worldToLocal(entry, x, z) {
    const dx = x - entry.cx;
    const dz = z - entry.cz;
    return {
      lx: dx * entry.cs - dz * entry.sn,
      lz: dx * entry.sn + dz * entry.cs,
    };
  }

  /** Signed interior depth: > 0 inside building, < 0 outside, ramping across doorway threshold. */
  function interiorBlendForPoint(entry, x, z) {
    const { lx, lz } = worldToLocal(entry, x, z);
    const padX = entry.hx + 0.25;
    if (Math.abs(lx) > padX) return 0;
    if (lz < -entry.hz - 0.25) return 0;
    // Threshold is at lz = +entry.hz; positive depth goes toward -Z (inside)
    const depthIn = entry.hz - lz;
    if (depthIn <= -BLEND_TRANSITION_M * 0.5) return 0;
    if (depthIn >= BLEND_TRANSITION_M * 0.5) {
      // Fade softly if player is outside X bounds near corners
      const xEdge = padX - Math.abs(lx);
      return xEdge < 0.25 ? Math.max(0, xEdge / 0.25) : 1;
    }
    const t = (depthIn + BLEND_TRANSITION_M * 0.5) / BLEND_TRANSITION_M;
    return t * t * (3 - 2 * t);
  }

  function getActiveInteriorAt(x, z) {
    let best = null;
    let bestBlend = 0;
    for (const e of entries.values()) {
      if (e.tier < 2) continue;
      const b = interiorBlendForPoint(e, x, z);
      if (b > bestBlend) {
        bestBlend = b;
        best = e;
      }
    }
    return best ? { entry: best, blend: bestBlend } : null;
  }

  function triggerNearestDoor(playerPos, maxDist = 3.0) {
    if (!playerPos) return false;
    let best = null;
    let bestD = maxDist;
    for (const e of entries.values()) {
      if (!e.hingedDoor) continue;
      const d = Math.hypot(playerPos.x - e.door.x, playerPos.z - e.door.z);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    if (!best) return false;
    best.forcedOpen = !best.forcedOpen;
    best.doorCloseTimer = DOOR_CLOSE_DELAY_S;
    return true;
  }

  let frameCounter = 0;

  /**
   * Per-frame update: stream Tier 1/2/3 interiors around playerPos, animate hinged doors,
   * sync ground interior floor pads, and compute continuous indoorBlend + shelterBoxes.
   *
   * @param {number} dt
   * @param {{ x: number, y?: number, z: number }} playerPos
   * @param {number} [playerYaw=0]
   * @param {{ x: number, y?: number, z: number }} [cameraPos]
   * @param {Array<any>} [nearbyLots] Array of door objects (from streetscape) or building lots
   */
  function update(dt, playerPos, playerYaw = 0, cameraPos = null, nearbyLots = null) {
    if (!playerPos) return getState();
    const safeDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
    frameCounter++;

    const px = playerPos.x;
    const pz = playerPos.z;

    // 1. Collect candidate enterable doors within TIER1_MAX_DIST
    const candidates = [];
    if (Array.isArray(nearbyLots) && nearbyLots.length > 0) {
      for (let i = 0; i < nearbyLots.length; i++) {
        const item = nearbyLots[i];
        if (!item) continue;
        const b = item.building || item;
        if (!isEnterableBuilding(b)) continue;
        const dx = b.x - px;
        const dz = b.z - pz;
        const dist = Math.hypot(dx, dz);
        if (dist > TIER1_MAX_DIST) continue;
        // Normalize plain building lot into a door-like descriptor if needed
        const door = item.building ? item : {
          id: Math.round(b.x * 13 + b.z * 31),
          x: b.x + (-Math.sin(b.yaw || 0) * (b.f || 1)) * b.hz,
          z: b.z + (Math.cos(b.yaw || 0) * (b.f || 1)) * b.hz,
          nx: -Math.sin(b.yaw || 0) * (b.f || 1),
          nz: Math.cos(b.yaw || 0) * (b.f || 1),
          u: 0,
          use: b.kind === 'house' ? 'home' : b.kind,
          building: b,
        };
        candidates.push({ door, dist });
      }
    }

    candidates.sort((a, b) => a.dist - b.dist);

    let tier3Count = 0;
    let tier2Count = 0;
    for (let i = 0; i < candidates.length; i++) {
      const { door, dist } = candidates[i];
      const key = entryKey(door);
      let entry = entries.get(key);
      if (!entry) {
        entry = makeEntry(door);
        entries.set(key, entry);
      }
      entry.lastSeenFrame = frameCounter;

      const occupied = interiorBlendForPoint(entry, px, pz) > 0.05;
      let wantTier = 1;
      if ((occupied || dist < TIER3_ENTER_DIST || (entry.tier === 3 && dist < TIER3_EXIT_DIST)) && tier3Count < MAX_TIER3_ROOMS) {
        wantTier = 3;
        tier3Count++;
      } else if ((dist < TIER2_ENTER_DIST || (entry.tier >= 2 && dist < TIER2_EXIT_DIST)) && tier2Count < MAX_TIER2_ROOMS) {
        wantTier = 2;
        tier2Count++;
      }
      setEntryTier(entry, wantTier);
    }

    // Evict entries that fell out of range
    for (const entry of Array.from(entries.values())) {
      if (entry.lastSeenFrame !== frameCounter) {
        const dist = Math.hypot(entry.cx - px, entry.cz - pz);
        if (dist > TIER1_MAX_DIST + 8) {
          destroyEntry(entry);
        }
      }
    }

    // 2. Sync ground interior floor pads (P42)
    syncFloorPads();

    // 3. Animate hinged doors & Tier 3 patrons/keepers, and update indoorBlend / shelterBoxes
    let bestEntry = null;
    let bestBlend = 0;
    const boxes = [];

    for (const entry of entries.values()) {
      if (entry.tier >= 2) {
        boxes.push({
          cx: entry.cx,
          cz: entry.cz,
          hx: entry.hx,
          hz: entry.hz,
          minY: entry.floorY,
          maxY: entry.floorY + entry.h,
          yaw: entry.yaw,
        });
        const blend = interiorBlendForPoint(entry, px, pz);
        if (blend > bestBlend) {
          bestBlend = blend;
          bestEntry = entry;
        }
      }

      if (entry.tier === 3 && entry.hingedDoor) {
        const dDoor = Math.hypot(px - entry.door.x, pz - entry.door.z);
        if (dDoor < DOOR_AUTO_OPEN_DIST || entry.forcedOpen) {
          entry.doorTargetAngle = -DOOR_OPEN_ANGLE; // swing inward smoothly
          entry.doorCloseTimer = DOOR_CLOSE_DELAY_S;
        } else {
          entry.doorCloseTimer = Math.max(0, entry.doorCloseTimer - safeDt);
          if (entry.doorCloseTimer <= 0) {
            entry.doorTargetAngle = 0;
          }
        }
        const rate = 1 - Math.exp(-7.5 * safeDt);
        entry.doorAngle += (entry.doorTargetAngle - entry.doorAngle) * rate;
        entry.hingedDoor.pivot.rotation.y = entry.doorAngle;
      }

      if (entry.tier === 3 && entry.tier3Interior) {
        if (entry.tier3Interior.keeper) {
          updateKeeperHeadTracking(entry.tier3Interior.keeper, playerPos, safeDt);
        }
        if (entry.tier3Interior.patrons && entry.tier3Interior.patrons.length) {
          updateInteriorPatrons(entry.tier3Interior, safeDt, playerPos);
        }
      }
    }

    // Smooth indoorBlend to avoid any abrupt lighting/audio snap
    const blendLerp = 1 - Math.exp(-10 * safeDt);
    indoorBlend += (bestBlend - indoorBlend) * blendLerp;
    if (indoorBlend < 0.002 && bestBlend === 0) indoorBlend = 0;
    if (indoorBlend > 0.998 && bestBlend === 1) indoorBlend = 1;

    activeInterior = bestEntry && indoorBlend > 0.05 ? bestEntry : null;
    roomType = activeInterior ? activeInterior.roomType : null;
    shelterBoxes = boxes;

    return getState();
  }

  function getState() {
    return {
      activeInterior,
      indoorBlend,
      roomType,
      shelterBoxes,
    };
  }

  function dispose() {
    for (const entry of Array.from(entries.values())) {
      destroyEntry(entry);
    }
    for (let i = 0; i < lightPool.length; i++) {
      root.remove(lightPool[i].light);
    }
    if (host) host.remove(root);
    if (ground && typeof ground.clearInteriorFloorPads === 'function') {
      ground.clearInteriorFloorPads();
    }
  }

  return {
    root,
    update,
    getState,
    getActiveInteriorAt,
    triggerNearestDoor,
    dispose,
  };
}
