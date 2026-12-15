import { clamp } from '../shared/math.js';

/**
 * A20 / P33-P46 / P73 / P87 / P90: Seamless Walk-In Interior Controller.
 * Bridges `track.seamlessInteriors` (world-space 3-tier interiors) into the main loop:
 *  - Smooth audio reverb/LPF crossfade via `audio.setIndoorBlend(indoorBlend, roomType)`
 *  - Rain shelter roof boxes via `atmo.setRainShelters(boxes)` (zero per-frame allocations)
 *  - World-space interior camera-clip descriptor (`worldSpace: true`)
 *  - Soft ambient/hemi indoor crossfade that NEVER kills the outdoor directional sun light
 *  - Hinged door interaction & backward-compatible debug enter/exit hooks (no Y = -400 teleport)
 */

const MAX_SHELTER_SCRATCH = 16;

export function createInteriorController() {
  const _shelterPool = [];
  for (let i = 0; i < MAX_SHELTER_SCRATCH; i++) {
    _shelterPool.push({ cx: 0, cz: 0, hx: 0, hz: 0, yRoof: -1e6 });
  }
  const _shelterOut = [];

  const _wsSizeScratch = { W: 6.4, D: 6.4, H: 3.0 };
  const _wsInteriorScratch = {
    worldSpace: true,
    cx: 0,
    cy: 0,
    cz: 0,
    floorY: 0,
    yaw: 0,
    size: _wsSizeScratch,
    colliders: null,
    door: null,
    roomType: 'shop',
    label: 'INTERIOR',
    entry: null
  };

  let activeWorldInterior = null;
  let indoorBlend = 0;
  let roomType = 'small';
  let lastShelterCount = -1;

  function resolveScene(lights, scene) {
    if (scene && scene.userData) return scene;
    if (lights && lights.hemi && lights.hemi.parent && lights.hemi.parent.userData) return lights.hemi.parent;
    if (lights && lights.rim && lights.rim.parent && lights.rim.parent.userData) return lights.rim.parent;
    return null;
  }

  function restoreLightScales(lights, scene) {
    if (!lights) return;
    const sc = resolveScene(lights, scene);
    const ud = sc && sc.userData;
    if (lights.hemi && ud && Number.isFinite(ud.baseHemiIntensity)) {
      lights.hemi.intensity = ud.baseHemiIntensity;
    }
    if (lights.rim && ud && Number.isFinite(ud.baseRimIntensity)) {
      lights.rim.intensity = ud.baseRimIntensity;
    }
  }

  function applySoftIndoorLighting(lights, blend, scene) {
    if (!lights) return;
    // NEVER touch lights.sun — keep directional sunlight streaming through transparent windows!
    const b = clamp(blend, 0, 1);
    const targetHemiScale = 1.0 - 0.38 * b;
    const targetRimScale = 1.0 - 0.30 * b;
    const sc = resolveScene(lights, scene);
    const ud = sc && sc.userData;
    if (lights.hemi) {
      if (ud && !Number.isFinite(ud.baseHemiIntensity)) {
        ud.baseHemiIntensity = lights.hemi.intensity;
      }
      const baseHemi = (ud && Number.isFinite(ud.baseHemiIntensity))
        ? ud.baseHemiIntensity
        : lights.hemi.intensity;
      lights.hemi.intensity = baseHemi * targetHemiScale;
    }
    if (lights.rim) {
      if (ud && !Number.isFinite(ud.baseRimIntensity)) {
        ud.baseRimIntensity = lights.rim.intensity;
      }
      const baseRim = (ud && Number.isFinite(ud.baseRimIntensity))
        ? ud.baseRimIntensity
        : lights.rim.intensity;
      lights.rim.intensity = baseRim * targetRimScale;
    }
  }

  function syncRainShelters(atmosphereMgr, boxes) {
    if (!atmosphereMgr || typeof atmosphereMgr.setRainShelters !== 'function') return;
    _shelterOut.length = 0;
    if (boxes && boxes.length) {
      const n = Math.min(MAX_SHELTER_SCRATCH, boxes.length);
      for (let i = 0; i < n; i++) {
        const b = boxes[i];
        if (!b) continue;
        const slot = _shelterPool[_shelterOut.length];
        slot.cx = Number.isFinite(b.cx) ? b.cx : 0;
        slot.cz = Number.isFinite(b.cz) ? b.cz : 0;
        slot.hx = Number.isFinite(b.hx) ? b.hx : 0;
        slot.hz = Number.isFinite(b.hz) ? b.hz : 0;
        slot.yRoof = Number.isFinite(b.yRoof)
          ? b.yRoof
          : (Number.isFinite(b.maxY) ? b.maxY : -1e6);
        _shelterOut.push(slot);
      }
    }
    if (_shelterOut.length > 0 || lastShelterCount !== 0) {
      atmosphereMgr.setRainShelters(_shelterOut);
      lastShelterCount = _shelterOut.length;
    }
  }

  /**
   * Synchronize world-space seamless interiors each frame.
   * Returns `{ activeInterior, indoorBlend, roomType, shelterBoxes }`.
   */
  function syncSeamlessFrame(track, ctx) {
    const audio = ctx && ctx.audio;
    const atmosphereMgr = ctx && ctx.atmosphereMgr;
    const lights = ctx && ctx.lights;
    const scene = ctx && ctx.scene;
    const legacyInterior = ctx && ctx.legacyInterior;

    const mgr = track && track.seamlessInteriors;
    if (!mgr || typeof mgr.getState !== 'function') {
      activeWorldInterior = null;
      indoorBlend = legacyInterior ? 1.0 : 0.0;
      roomType = legacyInterior ? (legacyInterior.kind || 'small') : 'small';
      if (!legacyInterior) {
        restoreLightScales(lights, scene);
        syncRainShelters(atmosphereMgr, null);
      }
      if (audio && typeof audio.setIndoorBlend === 'function') {
        audio.setIndoorBlend(indoorBlend, roomType);
      }
      return { activeInterior: null, indoorBlend, roomType, shelterBoxes: _shelterOut };
    }

    const seamState = mgr.getState();
    const rawBlend = clamp(seamState && Number.isFinite(seamState.indoorBlend) ? seamState.indoorBlend : 0, 0, 1);
    const seamRoomType = (seamState && seamState.roomType) || 'small';
    const seamEntry = seamState && seamState.activeInterior ? seamState.activeInterior : null;

    if (seamEntry && rawBlend > 0.05) {
      _wsSizeScratch.W = Math.max(2.4, (seamEntry.hx || 3.2) * 2);
      _wsSizeScratch.D = Math.max(2.4, (seamEntry.hz || 3.2) * 2);
      _wsSizeScratch.H = Math.max(2.4, seamEntry.h || 3.0);
      _wsInteriorScratch.worldSpace = true;
      _wsInteriorScratch.cx = seamEntry.cx;
      _wsInteriorScratch.cy = seamEntry.floorY;
      _wsInteriorScratch.cz = seamEntry.cz;
      _wsInteriorScratch.floorY = seamEntry.floorY;
      _wsInteriorScratch.yaw = seamEntry.yaw || 0;
      _wsInteriorScratch.colliders = (seamEntry.tier3Interior && seamEntry.tier3Interior.colliders)
        ? seamEntry.tier3Interior.colliders
        : null;
      _wsInteriorScratch.door = seamEntry.door || null;
      _wsInteriorScratch.roomType = seamRoomType;
      _wsInteriorScratch.label = (seamEntry.door && seamEntry.door.label)
        ? seamEntry.door.label
        : String(seamRoomType).toUpperCase();
      _wsInteriorScratch.entry = seamEntry;
      activeWorldInterior = _wsInteriorScratch;
    } else {
      activeWorldInterior = null;
    }

    indoorBlend = legacyInterior ? 1.0 : rawBlend;
    roomType = legacyInterior ? (legacyInterior.kind || 'small') : seamRoomType;

    // P87: Smooth procedural interior reverb & LPF crossfade
    if (audio && typeof audio.setIndoorBlend === 'function') {
      audio.setIndoorBlend(indoorBlend, roomType);
    }

    // P73: Stop rain under seamless interior roofs & overhangs
    syncRainShelters(atmosphereMgr, seamState ? seamState.shelterBoxes : null);

    // A20 / D03: Softly attenuate ambient/hemi inside seamless interiors from scene.userData base intensities
    if (!legacyInterior) {
      applySoftIndoorLighting(lights, rawBlend, scene);
    }

    return {
      activeInterior: activeWorldInterior,
      indoorBlend,
      roomType,
      shelterBoxes: _shelterOut
    };
  }

  /**
   * Determine whether a doorway should use world-space seamless walk-in instead of legacy pocket teleport.
   */
  function isSeamlessDoor(door, track, opts) {
    if (!door || !track || !track.seamlessInteriors) return false;
    if (opts && opts.forceLegacyPocket) return false;
    if (opts && typeof opts.floorIdx === 'number' && opts.floorIdx > 0) return false;
    return !!(door.building || door.use === 'shop' || door.use === 'home' || door.use === 'garage' || door.use === 'station' || door.use === 'warehouse' || door.use === 'barn');
  }

  function playDoorFoley(door, audio) {
    if (!audio || typeof audio.playDoorFoley !== 'function') return;
    const dType = (door && door.shop && door.shop.type) || (door && door.use) || '';
    const foleyKind = (
      dType === 'diner' || dType === 'cafe' || dType === 'bar' ||
      dType === 'grocery' || dType === 'pharmacy' || dType === 'barber' || dType === 'shop'
    ) ? 'shop_door' : 'house_door';
    audio.playDoorFoley(foleyKind);
  }

  /**
   * Trigger a hinged world-space door on [E] or smoothly step across the threshold (for debug hooks).
   * Zero fade-to-black and zero Y = -400 teleport.
   */
  function triggerSeamlessDoor(door, onFootState, track, opts) {
    if (!track || !track.seamlessInteriors) return false;
    const audio = opts && opts.audio;
    const stepAcross = !!(opts && opts.stepAcross);
    const pos = onFootState ? onFootState.pos : (door ? { x: door.x, y: 0, z: door.z } : null);
    let triggered = false;
    if (pos && typeof track.seamlessInteriors.triggerNearestDoor === 'function') {
      triggered = track.seamlessInteriors.triggerNearestDoor(pos, 4.2);
    }
    if (door && !triggered && typeof track.seamlessInteriors.triggerNearestDoor === 'function') {
      triggered = track.seamlessInteriors.triggerNearestDoor(door, 4.2);
    }
    playDoorFoley(door, audio);

    if (stepAcross && door && onFootState && onFootState.pos) {
      const nx = Number.isFinite(door.nx) ? door.nx : 0;
      const nz = Number.isFinite(door.nz) ? door.nz : 1;
      const tx = door.x - nx * 1.45;
      const tz = door.z - nz * 1.45;
      const gi = (track && typeof track.getGroundInfo === 'function') ? track.getGroundInfo(tx, tz) : null;
      onFootState.pos.x = tx;
      onFootState.pos.z = tz;
      if (gi && Number.isFinite(gi.height)) onFootState.pos.y = gi.height;
      onFootState.vel.x = 0;
      onFootState.vel.z = 0;
      onFootState.vy = 0;
      onFootState.grounded = true;
      onFootState.yaw = Math.atan2(nx, nz);
    }
    return true;
  }

  /**
   * Step cleanly outside a world-space seamless interior (used by debug exitBuilding hook).
   */
  function stepExitSeamless(onFootState, track, opts) {
    const ws = activeWorldInterior;
    if (!ws || !ws.door || !onFootState || !onFootState.pos) return false;
    const door = ws.door;
    const audio = opts && opts.audio;
    if (track && track.seamlessInteriors && typeof track.seamlessInteriors.triggerNearestDoor === 'function') {
      track.seamlessInteriors.triggerNearestDoor(door, 4.2);
    }
    playDoorFoley(door, audio);
    const nx = Number.isFinite(door.nx) ? door.nx : 0;
    const nz = Number.isFinite(door.nz) ? door.nz : 1;
    const tx = door.x + nx * 1.45;
    const tz = door.z + nz * 1.45;
    const gi = (track && typeof track.getGroundInfo === 'function') ? track.getGroundInfo(tx, tz) : null;
    onFootState.pos.x = tx;
    onFootState.pos.z = tz;
    if (gi && Number.isFinite(gi.height)) onFootState.pos.y = gi.height;
    onFootState.vel.x = 0;
    onFootState.vel.z = 0;
    onFootState.vy = 0;
    onFootState.grounded = true;
    onFootState.yaw = Math.atan2(-nx, -nz);
    return true;
  }

  function reset(lights, atmosphereMgr, audio, scene) {
    restoreLightScales(lights, scene);
    activeWorldInterior = null;
    indoorBlend = 0;
    roomType = 'small';
    syncRainShelters(atmosphereMgr, null);
    if (audio && typeof audio.setIndoorBlend === 'function') {
      audio.setIndoorBlend(0, 'small');
    }
  }

  function getActiveWorldInterior() {
    return activeWorldInterior;
  }

  function getState() {
    return {
      activeInterior: activeWorldInterior,
      indoorBlend,
      roomType,
      shelterBoxes: _shelterOut
    };
  }

  return {
    syncSeamlessFrame,
    isSeamlessDoor,
    triggerSeamlessDoor,
    stepExitSeamless,
    reset,
    getActiveWorldInterior,
    getState
  };
}
