import * as THREE from 'three';
import { registry } from '../../registry.js';
import { createCharacterMesh, lookFor } from '../../game/character.js';

// A03: Real EMS Dispatch Director — procedural PSX ambulance with flashing red/blue lightbar,
// siren state, and 2 articulated paramedic figures driven by a clean state machine:
// IDLE -> DISPATCHED -> ARRIVING -> TREATING (6 s stabilize & load) -> DEPARTING -> IDLE.

export const EMS_STATES = {
  IDLE: 'IDLE',
  DISPATCHED: 'DISPATCHED',
  ARRIVING: 'ARRIVING',
  TREATING: 'TREATING',
  DEPARTING: 'DEPARTING',
};

const TREAT_DURATION = 6.0;
const SPAWN_DIST = 78.0;
const STOP_RADIUS = 5.8;
const DEPART_DIST = 115.0;
const MAX_SPEED = 14.5;
const APPROACH_SPEED = 6.0;

function sampleGroundHeight(track, x, z) {
  if (!track) return 0;
  if (typeof track.getGroundInfo === 'function') {
    const gi = track.getGroundInfo(x, z);
    if (gi && Number.isFinite(gi.height)) return gi.height;
  }
  if (typeof track.sampleHeight === 'function') {
    const h = track.sampleHeight(x, z);
    if (Number.isFinite(h)) return h;
  }
  return 0;
}

function isAsphaltAt(track, x, z) {
  if (!track || typeof track.getGroundInfo !== 'function') return true;
  const gi = track.getGroundInfo(x, z);
  return !!gi && gi.surface === 'asphalt';
}

function makeMat(opts) {
  const P = registry.PSXPipeline;
  if (P && typeof P.makePSXMaterial === 'function') return P.makePSXMaterial(opts);
  return new THREE.MeshLambertMaterial(opts);
}

/** Build a lightweight procedural PSX ambulance mesh (faces -Z, matching cars). */
function buildAmbulanceMesh() {
  const root = new THREE.Group();
  root.name = 'ems-ambulance';
  const geos = [];
  const mats = [];

  const addBox = (w, h, d, x, y, z, color, emissive = null) => {
    const g = new THREE.BoxGeometry(w, h, d);
    const m = emissive != null
      ? new THREE.MeshBasicMaterial({ color })
      : makeMat({ color });
    geos.push(g);
    mats.push(m);
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = emissive == null;
    root.add(mesh);
    return { mesh, mat: m };
  };

  // Lower chassis / bumper
  addBox(2.08, 0.42, 4.95, 0, 0.52, 0, 0xd8dce0);
  // Rear patient box
  addBox(2.14, 1.48, 3.15, 0, 1.45, 0.85, 0xf2f4f7);
  // Red rescue side stripe & rear cross accents
  addBox(2.18, 0.24, 3.18, 0, 1.24, 0.85, 0xcc2626);
  addBox(0.55, 0.14, 0.06, 0, 1.72, 2.43, 0xcc2626);
  addBox(0.14, 0.55, 0.06, 0, 1.72, 2.43, 0xcc2626);
  // Front cab & hood
  addBox(1.98, 0.92, 1.65, 0, 1.15, -1.55, 0xf0f2f5);
  addBox(1.94, 0.55, 0.85, 0, 0.92, -2.05, 0xe8ecf0);
  // Dark tinted windshield & side cab windows
  addBox(1.80, 0.52, 0.08, 0, 1.40, -1.68, 0x1d2630);
  addBox(2.02, 0.44, 0.82, 0, 1.38, -1.25, 0x1d2630);
  // Headlights
  addBox(0.32, 0.18, 0.08, -0.68, 0.82, -2.47, 0xfff2c6, true);
  addBox(0.32, 0.18, 0.08, 0.68, 0.82, -2.47, 0xfff2c6, true);
  // Taillights
  addBox(0.28, 0.22, 0.08, -0.78, 0.85, 2.45, 0xd92626, true);
  addBox(0.28, 0.22, 0.08, 0.78, 0.85, 2.45, 0xd92626, true);

  // Wheels (4 dark PSX boxes/cylinders)
  const wheelPos = [
    [-0.96, 0.36, -1.55], [0.96, 0.36, -1.55],
    [-0.96, 0.36, 1.45], [0.96, 0.36, 1.45],
  ];
  for (let i = 0; i < wheelPos.length; i++) {
    const wp = wheelPos[i];
    addBox(0.26, 0.70, 0.70, wp[0], wp[1], wp[2], 0x1e2024);
  }

  // Roof lightbar base + red (L) & blue (R) alternating beacons
  addBox(1.42, 0.12, 0.34, 0, 2.24, -0.82, 0x2a2d33);
  const lightRed = addBox(0.56, 0.18, 0.28, -0.38, 2.34, -0.82, 0xff2222, true);
  const lightBlue = addBox(0.56, 0.18, 0.28, 0.38, 2.34, -0.82, 0x2266ff, true);

  root.visible = false;
  return {
    root,
    lightRedMat: lightRed.mat,
    lightBlueMat: lightBlue.mat,
    dispose() {
      for (let i = 0; i < geos.length; i++) geos[i].dispose();
      for (let i = 0; i < mats.length; i++) mats[i].dispose();
    },
  };
}

/** Create a paramedic character mesh in EMS hi-vis / navy uniform. */
function buildParamedic(seed) {
  const base = lookFor(seed, 'worker');
  const emsLook = Object.assign({}, base, {
    shirt: 0xeaf0f6,
    pants: 0x1d2b44,
    hat: 0x1d2b44,
    hatStyle: 1,
    longSleeves: true,
    scale: 1.0,
  });
  const body = createCharacterMesh(makeMat, emsLook);
  body.root.visible = false;
  return body;
}

/**
 * A03: Create the Emergency Services (EMS) Director.
 * @param {{ scene?: THREE.Scene, track?: any, traffic?: any, people?: any, audio?: any }} opts
 */
export function createEmergencyDirector(opts = {}) {
  const { scene = null, track = null, traffic = null, people = null, audio = null } = opts;
  let state = EMS_STATES.IDLE;
  let sirenActive = false;
  let sirenPhase = 0;
  let stateTimer = 0;
  let treatProgress = 0;

  // Ambulance kinematics
  const amb = {
    x: 0, y: 0, z: 0,
    yaw: 0,
    vx: 0, vz: 0,
    speed: 0,
    hw: 1.08,
    hl: 2.52,
    active: false,
  };

  // Current call + FIFO queue
  let currentCall = null;
  const callQueue = [];
  const events = [];

  // Target curb stop & departure direction
  let stopX = 0, stopZ = 0;
  let departDirX = 0, departDirZ = -1;

  // Scene visuals (optional in headless tests)
  const ambulanceVis = scene ? buildAmbulanceMesh() : null;
  if (ambulanceVis && scene) scene.add(ambulanceVis.root);

  const paramedics = scene ? [buildParamedic(901), buildParamedic(902)] : [];
  for (let i = 0; i < paramedics.length; i++) {
    scene.add(paramedics[i].root);
  }
  const medState = [
    { x: 0, y: 0, z: 0, yaw: 0, phase: 0, side: -1 },
    { x: 0, y: 0, z: 0, yaw: 0, phase: 1.2, side: 1 },
  ];
  const _medPoseMod = { crouch: 0, idleTime: 0, rain: 0 };

  const _colliderOut = {
    x: 0, z: 0, y: 0, yaw: 0, hw: amb.hw, hl: amb.hl, vx: 0, vz: 0, emergency: true,
  };
  const _sirenSource = { active: false, x: 0, y: 0, z: 0, vx: 0, vz: 0 };
  const _steerOut = { x: 0, z: 0 };

  function steerAroundObstacles(dirX, dirZ) {
    let sx = dirX;
    let sz = dirZ;
    const cols = track && typeof track.collidersNear === 'function' ? track.collidersNear(amb.x, amb.z) : null;
    if (cols && cols.length) {
      const ambR = Math.max(amb.hw, amb.hl) * 0.72;
      const lookAhead = 5.2;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        if (!c || c.solid === false) continue;
        const cTop = (c.cy || 0) + (c.hy || 0);
        const cBot = (c.cy || 0) - (c.hy || 0);
        if (cTop < amb.y + 0.25 || cBot > amb.y + 2.4) continue;
        const cx = c.cx != null ? c.cx : (c.x || 0);
        const cz = c.cz != null ? c.cz : (c.z || 0);
        const obsR = Math.hypot(c.hx || c.r || 0.8, c.hz || c.r || 0.8);
        const rx = amb.x - cx;
        const rz = amb.z - cz;
        const d = Math.hypot(rx, rz);
        const safeDist = ambR + obsR + lookAhead;
        if (d <= 1e-4 || d >= safeDist) continue;
        // Only steer strongly if obstacle is ahead or overlapping
        const aheadDot = (-rx * dirX - rz * dirZ) / d;
        const minClear = ambR + obsR + 0.35;
        if (d < minClear) {
          const push = (minClear - d) * 0.65;
          amb.x += (rx / d) * push;
          amb.z += (rz / d) * push;
        }
        if (aheadDot > 0.1 || d < minClear) {
          const w = Math.min(1.6, ((safeDist - d) / safeDist) * 1.45);
          // Lateral tangent + radial repulsion so ambulance arcs cleanly around obstacle
          const cross = dirX * (-rz) - dirZ * (-rx);
          const side = cross >= 0 ? -1 : 1;
          const tx = -dirZ * side;
          const tz = dirX * side;
          sx += (rx / d) * w * 0.75 + tx * w * 0.85;
          sz += (rz / d) * w * 0.75 + tz * w * 0.85;
        }
      }
      const sl = Math.hypot(sx, sz);
      if (sl > 1e-4) { sx /= sl; sz /= sl; }
      else { sx = dirX; sz = dirZ; }
    }
    _steerOut.x = sx;
    _steerOut.z = sz;
    return _steerOut;
  }

  function pickRoadApproachPoint(tx, tz) {
    // Probe 8 compass directions at SPAWN_DIST for an asphalt road approach
    let bestX = tx + SPAWN_DIST, bestZ = tz, foundAsphalt = false;
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      const cx = tx + Math.cos(ang) * SPAWN_DIST;
      const cz = tz + Math.sin(ang) * SPAWN_DIST;
      if (isAsphaltAt(track, cx, cz)) {
        bestX = cx; bestZ = cz; foundAsphalt = true;
        break;
      }
    }
    if (!foundAsphalt) {
      // Fallback: pick highest dry point at SPAWN_DIST
      let bestH = -Infinity;
      for (let k = 0; k < 8; k++) {
        const ang = (k / 8) * Math.PI * 2;
        const cx = tx + Math.cos(ang) * SPAWN_DIST;
        const cz = tz + Math.sin(ang) * SPAWN_DIST;
        const h = sampleGroundHeight(track, cx, cz);
        if (h > bestH) { bestH = h; bestX = cx; bestZ = cz; }
      }
    }
    return { x: bestX, z: bestZ };
  }

  function startNextCall() {
    currentCall = null;
    while (callQueue.length) {
      const cand = callQueue.shift();
      if (cand && cand.victimId != null && people && typeof people.getVictimPos === 'function') {
        const vpos = people.getVictimPos(cand.victimId);
        if (!vpos) continue; // skip stale/recycled/collected victim call
        cand.x = vpos.x;
        cand.z = vpos.z;
      }
      currentCall = cand;
      break;
    }
    if (!currentCall) {
      state = EMS_STATES.IDLE;
      sirenActive = false;
      amb.active = false;
      if (ambulanceVis) ambulanceVis.root.visible = false;
      for (let i = 0; i < paramedics.length; i++) paramedics[i].root.visible = false;
      if (audio && typeof audio.setSiren === 'function') audio.setSiren(false);
      return;
    }
    const sp = pickRoadApproachPoint(currentCall.x, currentCall.z);
    amb.x = sp.x;
    amb.z = sp.z;
    amb.y = sampleGroundHeight(track, amb.x, amb.z);
    const dx = currentCall.x - amb.x;
    const dz = currentCall.z - amb.z;
    const d = Math.hypot(dx, dz) || 1;
    amb.yaw = Math.atan2(-dx, -dz);
    amb.speed = MAX_SPEED * 0.65;
    amb.vx = (dx / d) * amb.speed;
    amb.vz = (dz / d) * amb.speed;
    amb.active = true;

    // Stop near victim with curb offset
    stopX = currentCall.x - (dx / d) * STOP_RADIUS;
    stopZ = currentCall.z - (dz / d) * STOP_RADIUS;
    departDirX = dx / d;
    departDirZ = dz / d;

    state = EMS_STATES.DISPATCHED;
    sirenActive = true;
    stateTimer = 0;
    treatProgress = 0;

    if (ambulanceVis) ambulanceVis.root.visible = true;
    for (let i = 0; i < paramedics.length; i++) paramedics[i].root.visible = false;
    if (people && typeof people.markEmsDispatched === 'function' && currentCall.victimId != null) {
      people.markEmsDispatched(currentCall.victimId);
    }
    if (audio && typeof audio.setSiren === 'function') audio.setSiren(true);
  }

  /** Queue or immediately dispatch an ambulance to (x, z) for victimId. */
  function dispatch(x, z, victimId = null) {
    if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
    if (currentCall && victimId != null && currentCall.victimId === victimId) return false;
    for (let i = 0; i < callQueue.length; i++) {
      if (victimId != null && callQueue[i].victimId === victimId) return false;
    }
    callQueue.push({ x, z, victimId });
    if (people && typeof people.markEmsDispatched === 'function' && victimId != null) {
      people.markEmsDispatched(victimId);
    }
    if (state === EMS_STATES.IDLE) startNextCall();
    return true;
  }

  function updateLightbar(dt) {
    if (!ambulanceVis) return;
    if (sirenActive) {
      sirenPhase += dt * 12.0;
      const flash = Math.sin(sirenPhase) >= 0;
      ambulanceVis.lightRedMat.color.setHex(flash ? 0xff2222 : 0x441010);
      ambulanceVis.lightBlueMat.color.setHex(flash ? 0x102244 : 0x2288ff);
    } else {
      ambulanceVis.lightRedMat.color.setHex(0x551818);
      ambulanceVis.lightBlueMat.color.setHex(0x182855);
    }
  }

  function syncVisuals(dt, env) {
    if (ambulanceVis) {
      ambulanceVis.root.position.set(amb.x, amb.y, amb.z);
      ambulanceVis.root.rotation.set(0, amb.yaw, 0);
    }
    updateLightbar(dt);
    const rain = env && env.rain ? 1 : 0;
    for (let i = 0; i < paramedics.length; i++) {
      const pm = paramedics[i];
      if (!pm.root.visible) continue;
      const ms = medState[i];
      pm.root.position.set(ms.x, ms.y, ms.z);
      pm.root.rotation.set(0, ms.yaw, 0);
      _medPoseMod.crouch = ms.crouch || 0;
      _medPoseMod.idleTime = stateTimer + i * 1.1;
      _medPoseMod.rain = rain;
      pm.pose(ms.phase, ms.amp || 0, _medPoseMod);
    }
  }

  function update(dt, focusX = 0, focusZ = 0, env = null) {
    events.length = 0;
    if (state === EMS_STATES.IDLE) return events;
    const stepDt = Math.min(0.1, Math.max(0.001, dt || 0.016));
    stateTimer += stepDt;

    if (state === EMS_STATES.DISPATCHED || state === EMS_STATES.ARRIVING) {
      // B05: Dynamically track victim position via getVictimPos; abort stale calls
      if (currentCall && currentCall.victimId != null && people && typeof people.getVictimPos === 'function') {
        const vpos = people.getVictimPos(currentCall.victimId);
        if (!vpos) {
          currentCall = null;
          state = EMS_STATES.DEPARTING;
          stateTimer = 0;
          sirenActive = false;
          if (audio && typeof audio.setSiren === 'function') audio.setSiren(false);
          syncVisuals(stepDt, env);
          return events;
        }
        currentCall.x = vpos.x;
        currentCall.z = vpos.z;
        const vdx = currentCall.x - amb.x;
        const vdz = currentCall.z - amb.z;
        const vd = Math.hypot(vdx, vdz);
        if (vd > 1e-3) {
          stopX = currentCall.x - (vdx / vd) * STOP_RADIUS;
          stopZ = currentCall.z - (vdz / vd) * STOP_RADIUS;
          departDirX = vdx / vd;
          departDirZ = vdz / vd;
        }
      }
      const dx = stopX - amb.x;
      const dz = stopZ - amb.z;
      const dist = Math.hypot(dx, dz);

      if (state === EMS_STATES.DISPATCHED && dist < 24.0) {
        state = EMS_STATES.ARRIVING;
      }

      if (dist <= 1.2 || stateTimer > 28.0) {
        // Arrived at scene -> begin TREATING
        amb.speed = 0;
        amb.vx = 0;
        amb.vz = 0;
        state = EMS_STATES.TREATING;
        stateTimer = 0;
        treatProgress = 0;
        const rx = Math.cos(amb.yaw), rz = -Math.sin(amb.yaw);
        for (let i = 0; i < medState.length; i++) {
          const side = medState[i].side;
          medState[i].x = amb.x + rx * side * 1.45;
          medState[i].z = amb.z + rz * side * 1.45;
          medState[i].y = sampleGroundHeight(track, medState[i].x, medState[i].z);
          medState[i].yaw = Math.atan2(-(currentCall.x - medState[i].x), -(currentCall.z - medState[i].z));
          medState[i].crouch = 0;
          medState[i].amp = 0;
          if (paramedics[i]) paramedics[i].root.visible = true;
        }
        events.push({
          type: 'ems_arrived',
          x: currentCall.x,
          z: currentCall.z,
          victimId: currentCall.victimId,
        });
      } else {
        const wantSpeed = state === EMS_STATES.ARRIVING
          ? Math.max(2.2, Math.min(APPROACH_SPEED, dist * 0.55))
          : MAX_SPEED;
        amb.speed += (wantSpeed - amb.speed) * Math.min(1, stepDt * 3.5);
        const steered = steerAroundObstacles(dx / dist, dz / dist);
        const targetYaw = Math.atan2(-steered.x, -steered.z);
        let dYaw = targetYaw - amb.yaw;
        dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
        amb.yaw += dYaw * Math.min(1, stepDt * 5.0);
        amb.vx = -Math.sin(amb.yaw) * amb.speed;
        amb.vz = -Math.cos(amb.yaw) * amb.speed;
        amb.x += amb.vx * stepDt;
        amb.z += amb.vz * stepDt;
        amb.y = sampleGroundHeight(track, amb.x, amb.z);
      }
    } else if (state === EMS_STATES.TREATING) {
      treatProgress = Math.min(1, stateTimer / TREAT_DURATION);
      const returning = stateTimer >= TREAT_DURATION - 1.2;
      const rx = Math.cos(amb.yaw), rz = -Math.sin(amb.yaw);

      for (let i = 0; i < medState.length; i++) {
        const ms = medState[i];
        const goalX = returning ? (amb.x + rx * ms.side * 1.35) : (currentCall.x + ms.side * 0.85);
        const goalZ = returning ? (amb.z + rz * ms.side * 1.35) : (currentCall.z + (i === 0 ? 0.45 : -0.45));
        const dx = goalX - ms.x, dz = goalZ - ms.z;
        const dist = Math.hypot(dx, dz);
        if (dist > 0.25) {
          const spd = Math.min(2.6, dist * 3.0);
          ms.x += (dx / dist) * spd * stepDt;
          ms.z += (dz / dist) * spd * stepDt;
          ms.y = sampleGroundHeight(track, ms.x, ms.z);
          ms.yaw = Math.atan2(-dx, -dz);
          ms.phase += stepDt * spd * 4.2;
          ms.amp = Math.min(1, spd / 2.6);
          ms.crouch = 0;
        } else {
          ms.amp = 0;
          ms.crouch = returning ? 0 : 1;
          if (!returning) {
            ms.yaw = Math.atan2(-(currentCall.x - ms.x), -(currentCall.z - ms.z));
          }
        }
      }

      if (stateTimer >= TREAT_DURATION) {
        // Victim stabilized & loaded into ambulance
        if (people && typeof people.collectVictim === 'function' && currentCall.victimId != null) {
          people.collectVictim(currentCall.victimId);
        }
        for (let i = 0; i < paramedics.length; i++) paramedics[i].root.visible = false;
        events.push({
          type: 'ems_treated',
          x: currentCall.x,
          z: currentCall.z,
          victimId: currentCall.victimId,
        });
        state = EMS_STATES.DEPARTING;
        stateTimer = 0;
        sirenActive = false;
        if (audio && typeof audio.setSiren === 'function') audio.setSiren(false);
      }
    } else if (state === EMS_STATES.DEPARTING) {
      amb.speed += (MAX_SPEED * 0.9 - amb.speed) * Math.min(1, stepDt * 2.5);
      const depSteer = steerAroundObstacles(departDirX, departDirZ);
      const targetYaw = Math.atan2(-depSteer.x, -depSteer.z);
      let dYaw = targetYaw - amb.yaw;
      dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
      amb.yaw += dYaw * Math.min(1, stepDt * 4.0);
      amb.vx = -Math.sin(amb.yaw) * amb.speed;
      amb.vz = -Math.cos(amb.yaw) * amb.speed;
      amb.x += amb.vx * stepDt;
      amb.z += amb.vz * stepDt;
      amb.y = sampleGroundHeight(track, amb.x, amb.z);

      const dFocus = Math.hypot(amb.x - focusX, amb.z - focusZ);
      if (dFocus > DEPART_DIST || stateTimer > 16.0) {
        events.push({
          type: 'ems_departed',
          victimId: currentCall ? currentCall.victimId : null,
        });
        currentCall = null;
        startNextCall();
      }
    }

    syncVisuals(stepDt, env);
    return events;
  }

  function getVehicleCollider() {
    if (!amb.active) return null;
    _colliderOut.x = amb.x;
    _colliderOut.y = amb.y;
    _colliderOut.z = amb.z;
    _colliderOut.yaw = amb.yaw;
    _colliderOut.vx = amb.vx;
    _colliderOut.vz = amb.vz;
    return _colliderOut;
  }

  function getActiveSirenSource() {
    _sirenSource.active = Boolean(amb.active && sirenActive);
    _sirenSource.x = amb.x;
    _sirenSource.y = amb.y + 2.34;
    _sirenSource.z = amb.z;
    _sirenSource.vx = amb.vx;
    _sirenSource.vz = amb.vz;
    return _sirenSource;
  }

  function getState() {
    return {
      state,
      sirenActive,
      treatProgress,
      activeCalls: (currentCall ? 1 : 0) + callQueue.length,
      ambulancePos: { x: amb.x, y: amb.y, z: amb.z, yaw: amb.yaw },
    };
  }

  function reset() {
    state = EMS_STATES.IDLE;
    sirenActive = false;
    stateTimer = 0;
    treatProgress = 0;
    currentCall = null;
    callQueue.length = 0;
    amb.active = false;
    amb.speed = 0;
    amb.vx = 0;
    amb.vz = 0;
    if (ambulanceVis) ambulanceVis.root.visible = false;
    for (let i = 0; i < paramedics.length; i++) paramedics[i].root.visible = false;
    if (audio && typeof audio.setSiren === 'function') audio.setSiren(false);
  }

  function dispose() {
    reset();
    if (ambulanceVis) {
      if (scene) scene.remove(ambulanceVis.root);
      ambulanceVis.dispose();
    }
    for (let i = 0; i < paramedics.length; i++) {
      if (scene) scene.remove(paramedics[i].root);
      paramedics[i].dispose();
    }
    paramedics.length = 0;
  }

  return {
    dispatch,
    update,
    getState,
    getActiveSirenSource,
    getVehicleCollider,
    reset,
    dispose,
  };
}
