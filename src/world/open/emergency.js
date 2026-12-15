import * as THREE from 'three';
import { registry } from '../../registry.js';
import { createCharacterMesh, lookFor } from '../../game/character.js';
import { getLang } from '../../ui/i18n.js';
import { createRouter } from './route.js';

// A01 / A02 (P15 / P16): Road-Graph EMS Dispatch Director — procedural PSX ambulance
// with flashing red/blue lightbar, siren state, road-graph waypoint pathfinding with
// corner slowing & curbside parking, visible 3D PSX stretcher loading sequence, and
// 2 physical, mortal articulated paramedics collidable with vehicles.
// State machine: IDLE -> DISPATCHED -> ARRIVING -> TREATING (carry_out -> stabilize_load
// -> carry_back -> board) -> DEPARTING -> IDLE.

export const EMS_STATES = {
  IDLE: 'IDLE',
  DISPATCHED: 'DISPATCHED',
  ARRIVING: 'ARRIVING',
  TREATING: 'TREATING',
  DEPARTING: 'DEPARTING',
};

const STABILIZE_DURATION = 2.4;
const BOARD_DURATION = 0.85;
const MAX_TREAT_DURATION = 14.0;
const SPAWN_DIST = 84.0;
const STOP_RADIUS = 5.6;
const DEPART_DIST = 120.0;
const MAX_SPEED = 14.8;
const APPROACH_SPEED = 6.2;
const LANE_OFFSET = 1.9;
const WP_REACH = 4.4;
const PARAMEDIC_RADIUS = 0.36;
const PARAMEDIC_GRAVITY = 14.5;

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

function isPortugueseLang() {
  try {
    const l = typeof getLang === 'function' ? getLang() : 'en';
    return typeof l === 'string' && l.toLowerCase().startsWith('pt');
  } catch (_) {
    return false;
  }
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

  // Wheels (4 dark PSX boxes)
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

/** A02: Build a procedural 3D PSX stretcher mesh with folding undercarriage & patient figure. */
function buildStretcherMesh() {
  const root = new THREE.Group();
  root.name = 'ems-stretcher';
  const geos = [];
  const mats = [];

  const addPart = (parent, w, h, d, x, y, z, color) => {
    const g = new THREE.BoxGeometry(w, h, d);
    const m = makeMat({ color });
    geos.push(g);
    mats.push(m);
    const mesh = new THREE.Mesh(g, m);
    mesh.position.set(x, y, z);
    mesh.castShadow = true;
    parent.add(mesh);
    return mesh;
  };

  // Aluminum side rails + front/rear carry handles (stretcher length along Z: -0.98..+0.98)
  addPart(root, 0.055, 0.055, 2.02, -0.31, 0, 0, 0xc8d0d8);
  addPart(root, 0.055, 0.055, 2.02, 0.31, 0, 0, 0xc8d0d8);
  addPart(root, 0.64, 0.05, 0.05, 0, 0, -0.94, 0xb8c2cc);
  addPart(root, 0.64, 0.05, 0.05, 0, 0, 0.94, 0xb8c2cc);

  // Orange rescue pad + white head pillow + dark restraint straps
  addPart(root, 0.58, 0.09, 1.76, 0, 0.055, 0, 0xd95a1e);
  addPart(root, 0.42, 0.07, 0.28, 0, 0.12, -0.68, 0xedf0f4);
  addPart(root, 0.60, 0.03, 0.08, 0, 0.11, -0.18, 0x1d2b44);
  addPart(root, 0.60, 0.03, 0.08, 0, 0.11, 0.34, 0x1d2b44);

  // Folding undercarriage legs & small caster wheels
  const legsGroup = new THREE.Group();
  const legPositions = [
    [-0.26, -0.64], [0.26, -0.64],
    [-0.26, 0.64], [0.26, 0.64],
  ];
  for (let i = 0; i < legPositions.length; i++) {
    const [lx, lz] = legPositions[i];
    addPart(legsGroup, 0.04, 0.44, 0.04, lx, -0.22, lz, 0x9aa4b0);
    addPart(legsGroup, 0.07, 0.09, 0.09, lx, -0.45, lz, 0x202226);
  }
  root.add(legsGroup);

  // Loaded supine patient silhouette (toggled visible once victim is loaded)
  const patientGroup = new THREE.Group();
  // Head on pillow
  addPart(patientGroup, 0.20, 0.19, 0.22, 0, 0.23, -0.66, 0xd8b090);
  // Blanket-wrapped torso & legs
  addPart(patientGroup, 0.44, 0.20, 0.66, 0, 0.20, -0.18, 0xc93838);
  addPart(patientGroup, 0.36, 0.16, 0.68, 0, 0.18, 0.44, 0x2b3c54);
  // Restraint straps over patient
  addPart(patientGroup, 0.48, 0.04, 0.07, 0, 0.30, -0.18, 0x1d2b44);
  addPart(patientGroup, 0.40, 0.04, 0.07, 0, 0.26, 0.34, 0x1d2b44);
  patientGroup.visible = false;
  root.add(patientGroup);

  root.visible = false;
  return {
    root,
    legsGroup,
    patientGroup,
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
 * A01 / A02: Create the Emergency Services (EMS) Director.
 * @param {{ scene?: THREE.Scene, track?: any, traffic?: any, people?: any, audio?: any }} opts
 */
export function createEmergencyDirector(opts = {}) {
  const { scene = null, track = null, traffic = null, people = null, audio = null } = opts;
  let state = EMS_STATES.IDLE;
  let sirenActive = false;
  let sirenPhase = 0;
  let stateTimer = 0;
  let treatProgress = 0;
  let treatSubPhase = 'idle'; // 'carry_out' | 'stabilize_load' | 'carry_back' | 'board'
  let subPhaseTimer = 0;
  let victimLoaded = false;
  let bothDownTimer = 0;
  let audioSirenOn = false;
  let policeSirenPriority = false;
  let policeCautionActive = false;
  let policeBubbleCooldown = 0;
  let policeBubbleToggle = 0;

  function syncAudioSiren(wantActive) {
    const shouldPlay = Boolean(wantActive && !policeSirenPriority);
    if (shouldPlay === audioSirenOn) return;
    audioSirenOn = shouldPlay;
    if (audio && typeof audio.setSiren === 'function') {
      audio.setSiren(shouldPlay);
    }
  }

  // Road-graph router (lazily built from track.region.roads if available)
  const roads = track && track.region && track.region.roads ? track.region.roads : null;
  const lots = track && track.region && track.region.lots ? track.region.lots : null;
  const emsRouter = roads && roads.nodes && roads.nodes.length ? createRouter(roads, lots) : null;

  // Ambulance kinematics & road-graph waypoints
  const amb = {
    x: 0, y: 0, z: 0,
    yaw: 0,
    vx: 0, vz: 0,
    speed: 0,
    hw: 1.08,
    hl: 2.52,
    active: false,
  };
  let routePts = [];
  let routeIdx = 0;
  let curbYaw = 0;
  let hasCurbYaw = false;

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

  const stretcherVis = scene ? buildStretcherMesh() : null;
  if (stretcherVis && scene) scene.add(stretcherVis.root);

  const stretcherState = {
    visible: false,
    hasPatient: false,
    legsDown: false,
    x: 0, y: 0, z: 0,
    yaw: 0,
  };

  const paramedics = scene ? [buildParamedic(901), buildParamedic(902)] : [];
  for (let i = 0; i < paramedics.length; i++) {
    scene.add(paramedics[i].root);
  }
  const medState = [
    {
      x: 0, y: 0, z: 0, yaw: 0, phase: 0, amp: 0, crouch: 0, side: -1,
      hp: 100, status: 'active', vx: 0, vy: 0, vz: 0, tumblePitch: 0, tumbleRoll: 0,
      downT: 0, hitCooldown: 0, visible: false,
    },
    {
      x: 0, y: 0, z: 0, yaw: 0, phase: 1.2, amp: 0, crouch: 0, side: 1,
      hp: 100, status: 'active', vx: 0, vy: 0, vz: 0, tumblePitch: 0, tumbleRoll: 0,
      downT: 0, hitCooldown: 0, visible: false,
    },
  ];
  const _medPoseMod = { crouch: 0, idleTime: 0, rain: 0 };

  const _colliderOut = {
    x: 0, z: 0, y: 0, yaw: 0, hw: amb.hw, hl: amb.hl, vx: 0, vz: 0, emergency: true,
  };
  const _sirenSource = { active: false, suppressedByPolice: false, priority: 1, x: 0, y: 0, z: 0, vx: 0, vz: 0 };
  const _steerOut = { x: 0, z: 0 };
  const _paramedicColliders = [];
  const _emsBubbleOpts = {
    ownerId: 9000,
    text: '',
    category: 'panic',
    mood: 'panic',
    x: 0,
    y: 0,
    z: 0,
    duration: 2.8,
    priority: 4,
  };

  function resetParamedics() {
    for (let i = 0; i < medState.length; i++) {
      const ms = medState[i];
      ms.hp = 100;
      ms.status = 'active';
      ms.vx = 0;
      ms.vy = 0;
      ms.vz = 0;
      ms.tumblePitch = 0;
      ms.tumbleRoll = 0;
      ms.downT = 0;
      ms.hitCooldown = 0;
      ms.amp = 0;
      ms.crouch = 0;
      ms.visible = false;
      if (paramedics[i]) {
        paramedics[i].root.visible = false;
        paramedics[i].root.rotation.set(0, 0, 0);
      }
    }
    stretcherState.visible = false;
    stretcherState.hasPatient = false;
    stretcherState.legsDown = false;
    if (stretcherVis) {
      stretcherVis.root.visible = false;
      stretcherVis.patientGroup.visible = false;
    }
  }

  /** Snap (x, z) to nearest paved road point (or road-graph node). */
  function nearestRoadSnap(x, z) {
    const g = track && track.region && track.region.ground ? track.region.ground : null;
    if (g && typeof g.nearestRoadPoint === 'function') {
      const p = g.nearestRoadPoint(x, z, true) || g.nearestRoadPoint(x, z, false);
      if (p && Number.isFinite(p.x) && Number.isFinite(p.z)) return p;
    }
    if (emsRouter) {
      const n = emsRouter.nearestNode(x, z);
      if (n) return { x: n.x, z: n.z, tx: 1, tz: 0, halfW: 3.6 };
    }
    return null;
  }

  /** Compute curbside parking spot & road-aligned yaw near casualty (vx, vz). */
  function computeCurbStop(vx, vz) {
    const snap = nearestRoadSnap(vx, vz);
    if (snap) {
      let tx = Number.isFinite(snap.tx) ? snap.tx : 1;
      let tz = Number.isFinite(snap.tz) ? snap.tz : 0;
      const tl = Math.hypot(tx, tz);
      if (tl > 1e-4) { tx /= tl; tz /= tl; }
      else { tx = 1; tz = 0; }
      // Right-hand normal to tangent (tx, tz)
      const rx = -tz, rz = tx;
      const toVicX = vx - snap.x;
      const toVicZ = vz - snap.z;
      const side = (toVicX * rx + toVicZ * rz) >= 0 ? 1 : -1;
      const halfW = Number.isFinite(snap.halfW) ? snap.halfW : 3.6;
      const curbOff = Math.max(1.35, Math.min(2.6, halfW - 1.35));
      const sx = snap.x + rx * side * curbOff;
      const sz = snap.z + rz * side * curbOff;
      // Align ambulance parallel to road on the casualty's curbside
      const dirSign = side >= 0 ? 1 : -1;
      const yaw = Math.atan2(-(tx * dirSign), -(tz * dirSign));
      return { x: sx, z: sz, yaw, hasYaw: true, roadX: snap.x, roadZ: snap.z };
    }
    return null;
  }

  /** Build right-hand lane-offset road-graph waypoints from (sx, sz) to (gx, gz). */
  function buildRoadWaypoints(sx, sz, gx, gz, endX, endZ) {
    const out = [];
    if (emsRouter) {
      const raw = emsRouter.plan(sx, sz, gx, gz);
      if (raw && raw.length >= 2) {
        for (let i = 0; i < raw.length; i++) {
          const cur = raw[i];
          const prev = i > 0 ? raw[i - 1] : cur;
          const next = i + 1 < raw.length ? raw[i + 1] : { x: endX, z: endZ };
          const dx = next.x - prev.x;
          const dz = next.z - prev.z;
          const dl = Math.hypot(dx, dz);
          let wx = cur.x;
          let wz = cur.z;
          if (dl > 0.5 && i < raw.length - 1) {
            const fx = dx / dl, fz = dz / dl;
            // Right-hand lane offset
            wx -= fz * LANE_OFFSET;
            wz += fx * LANE_OFFSET;
          }
          if (out.length === 0 || Math.hypot(wx - out[out.length - 1].x, wz - out[out.length - 1].z) > 1.8) {
            out.push({ x: wx, z: wz });
          }
        }
      }
    }
    if (out.length === 0 || Math.hypot(endX - out[out.length - 1].x, endZ - out[out.length - 1].z) > 1.0) {
      out.push({ x: endX, z: endZ });
    }
    return out;
  }

  function steerAroundObstacles(dirX, dirZ) {
    let sx = dirX;
    let sz = dirZ;
    const cols = track && typeof track.collidersNear === 'function' ? track.collidersNear(amb.x, amb.z) : null;
    if (cols && cols.length) {
      const ambR = Math.max(amb.hw, amb.hl) * 0.72;
      const lookAhead = 5.0;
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
        const aheadDot = (-rx * dirX - rz * dirZ) / d;
        const minClear = ambR + obsR + 0.35;
        if (d < minClear) {
          const push = (minClear - d) * 0.65;
          amb.x += (rx / d) * push;
          amb.z += (rz / d) * push;
        }
        if (aheadDot > 0.1 || d < minClear) {
          const w = Math.min(1.6, ((safeDist - d) / safeDist) * 1.45);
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
    // A01: Prefer snapping spawn point to actual road-graph node at SPAWN_DIST
    if (emsRouter || (track && track.region && track.region.ground)) {
      let best = null;
      let bestScore = Infinity;
      for (let k = 0; k < 12; k++) {
        const ang = (k / 12) * Math.PI * 2;
        const probeX = tx + Math.cos(ang) * SPAWN_DIST;
        const probeZ = tz + Math.sin(ang) * SPAWN_DIST;
        const snap = nearestRoadSnap(probeX, probeZ);
        if (!snap) continue;
        const d = Math.hypot(snap.x - tx, snap.z - tz);
        if (d < 40 || d > 155) continue;
        const score = Math.abs(d - SPAWN_DIST);
        if (score < bestScore) {
          bestScore = score;
          best = { x: snap.x, z: snap.z };
        }
      }
      if (best) return best;
    }

    // Fallback: Probe 8 compass directions at SPAWN_DIST for asphalt or highest dry ground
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

  function planDepartureRoute() {
    const fwdX = -Math.sin(amb.yaw);
    const fwdZ = -Math.cos(amb.yaw);
    departDirX = fwdX;
    departDirZ = fwdZ;
    const targetX = amb.x + fwdX * DEPART_DIST;
    const targetZ = amb.z + fwdZ * DEPART_DIST;
    const snap = nearestRoadSnap(targetX, targetZ);
    const gx = snap ? snap.x : targetX;
    const gz = snap ? snap.z : targetZ;
    routePts = buildRoadWaypoints(amb.x, amb.z, gx, gz, gx, gz);
    routeIdx = 0;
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
      routePts = [];
      routeIdx = 0;
      if (ambulanceVis) ambulanceVis.root.visible = false;
      resetParamedics();
      syncAudioSiren(false);
      return;
    }

    const curb = computeCurbStop(currentCall.x, currentCall.z);
    const sp = pickRoadApproachPoint(curb ? curb.x : currentCall.x, curb ? curb.z : currentCall.z);
    amb.x = sp.x;
    amb.z = sp.z;
    amb.y = sampleGroundHeight(track, amb.x, amb.z);

    if (curb) {
      stopX = curb.x;
      stopZ = curb.z;
      curbYaw = curb.yaw;
      hasCurbYaw = curb.hasYaw;
      routePts = buildRoadWaypoints(amb.x, amb.z, curb.roadX, curb.roadZ, stopX, stopZ);
    } else {
      const dx = currentCall.x - amb.x;
      const dz = currentCall.z - amb.z;
      const d = Math.hypot(dx, dz) || 1;
      stopX = currentCall.x - (dx / d) * STOP_RADIUS;
      stopZ = currentCall.z - (dz / d) * STOP_RADIUS;
      hasCurbYaw = false;
      routePts = [{ x: stopX, z: stopZ }];
    }
    routeIdx = 0;

    // Orient ambulance along first waypoint segment
    const firstWp = routePts.length > 1 ? routePts[1] : routePts[0];
    const fdx = firstWp.x - amb.x;
    const fdz = firstWp.z - amb.z;
    const fd = Math.hypot(fdx, fdz) || 1;
    amb.yaw = Math.atan2(-fdx, -fdz);
    amb.speed = MAX_SPEED * 0.55;
    amb.vx = (fdx / fd) * amb.speed;
    amb.vz = (fdz / fd) * amb.speed;
    amb.active = true;
    departDirX = fdx / fd;
    departDirZ = fdz / fd;

    state = EMS_STATES.DISPATCHED;
    sirenActive = true;
    stateTimer = 0;
    treatProgress = 0;
    treatSubPhase = 'idle';
    subPhaseTimer = 0;
    victimLoaded = false;
    bothDownTimer = 0;
    policeCautionActive = false;
    policeBubbleCooldown = 0;

    if (ambulanceVis) ambulanceVis.root.visible = true;
    resetParamedics();
    if (people && typeof people.markEmsDispatched === 'function' && currentCall.victimId != null) {
      people.markEmsDispatched(currentCall.victimId);
    }
    syncAudioSiren(true);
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

  /** Advance ambulance along road-graph waypoints with corner slowing. */
  function driveAlongWaypoints(stepDt, baseSpeed, finalYaw, alignFinalYaw) {
    // Advance reached waypoints
    while (routeIdx < routePts.length - 1) {
      const wp = routePts[routeIdx];
      const dWp = Math.hypot(wp.x - amb.x, wp.z - amb.z);
      if (dWp < WP_REACH) {
        routeIdx++;
      } else {
        break;
      }
    }
    const target = routePts[Math.min(routeIdx, routePts.length - 1)] || { x: stopX, z: stopZ };
    const dx = target.x - amb.x;
    const dz = target.z - amb.z;
    const dist = Math.hypot(dx, dz) || 1e-4;
    const dirX = dx / dist;
    const dirZ = dz / dist;

    // Corner slowing: inspect angle to next waypoint
    let cornerFactor = 1.0;
    if (routeIdx + 1 < routePts.length) {
      const nxt = routePts[routeIdx + 1];
      const ndx = nxt.x - target.x;
      const ndz = nxt.z - target.z;
      const nd = Math.hypot(ndx, ndz);
      if (nd > 0.5 && dist < 16.0) {
        const cosTurn = (dirX * (ndx / nd)) + (dirZ * (ndz / nd));
        if (cosTurn < 0.88) {
          cornerFactor = Math.max(0.32, 0.34 + 0.66 * Math.max(0, cosTurn));
        }
      }
    }

    const wantSpeed = baseSpeed * cornerFactor;
    amb.speed += (wantSpeed - amb.speed) * Math.min(1, stepDt * 3.6);

    const steered = steerAroundObstacles(dirX, dirZ);
    let targetYaw = Math.atan2(-steered.x, -steered.z);
    if (alignFinalYaw && routeIdx >= routePts.length - 1 && dist < 5.0) {
      // Smoothly square up parallel to curb as we finish parking
      const blend = Math.max(0, Math.min(1, 1 - dist / 5.0));
      let curDiff = finalYaw - targetYaw;
      curDiff = Math.atan2(Math.sin(curDiff), Math.cos(curDiff));
      targetYaw += curDiff * blend * 0.85;
    }

    let dYaw = targetYaw - amb.yaw;
    dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
    amb.yaw += dYaw * Math.min(1, stepDt * 5.2);

    amb.vx = -Math.sin(amb.yaw) * amb.speed;
    amb.vz = -Math.cos(amb.yaw) * amb.speed;
    amb.x += amb.vx * stepDt;
    amb.z += amb.vz * stepDt;
    amb.y = sampleGroundHeight(track, amb.x, amb.z);
  }

  /** A02: Check vehicle collisions against physical, mortal paramedics. */
  function checkParamedicVehicleHits(stepDt, env) {
    const carSources = [];
    if (people && typeof people.getRecentCars === 'function') {
      const rc = people.getRecentCars();
      if (rc && rc.length) carSources.push(rc);
    }
    if (!carSources.length && traffic && typeof traffic.cars === 'function') {
      const tc = traffic.cars();
      if (tc && tc.length) carSources.push(tc);
    }
    if (env && Array.isArray(env.cars) && env.cars.length) {
      carSources.push(env.cars);
    }
    if (!carSources.length) return;

    for (let i = 0; i < medState.length; i++) {
      const ms = medState[i];
      if (!ms.visible) continue;
      if (ms.hitCooldown > 0) ms.hitCooldown = Math.max(0, ms.hitCooldown - stepDt);

      for (let s = 0; s < carSources.length; s++) {
        const list = carSources[s];
        for (let cIdx = 0; cIdx < list.length; cIdx++) {
          const car = list[cIdx];
          if (!car || car.emergency) continue;
          const cx = car.x || 0;
          const cz = car.z || 0;
          const dx = ms.x - cx;
          const dz = ms.z - cz;
          if (dx * dx + dz * dz > 25) continue;

          const yaw = car.yaw || 0;
          const cosY = Math.cos(yaw);
          const sinY = Math.sin(yaw);
          const lx = dx * cosY - dz * sinY;
          const lz = dx * sinY + dz * cosY;
          const hw = (car.hw != null ? car.hw : (car.hx != null ? car.hx : 1.0)) + PARAMEDIC_RADIUS;
          const hl = (car.hl != null ? car.hl : (car.hz != null ? car.hz : 2.2)) + PARAMEDIC_RADIUS;
          if (Math.abs(lx) > hw || Math.abs(lz) > hl) continue;

          const cvx = car.vx != null ? car.vx : (-Math.sin(yaw) * (car.speed || 0));
          const cvz = car.vz != null ? car.vz : (-Math.cos(yaw) * (car.speed || 0));
          const carSpeed = Math.hypot(cvx, cvz);
          if (carSpeed < 0.25) continue;

          if (ms.status === 'active' || ms.status === 'injured') {
            if (ms.hitCooldown <= 0 && carSpeed > 1.35) {
              const dmg = Math.min(100, carSpeed * 9.5 + 18);
              ms.hp = Math.max(0, ms.hp - dmg);
              ms.status = ms.hp <= 0 ? 'dead' : 'downed';
              ms.downT = 0;
              ms.hitCooldown = 0.45;
              const invSpd = 1 / Math.max(0.1, carSpeed);
              const pushSide = lx >= 0 ? 1 : -1;
              ms.vx = cvx * 0.72 + cosY * pushSide * 2.2;
              ms.vz = cvz * 0.72 - sinY * pushSide * 2.2;
              ms.vy = Math.min(5.2, 1.8 + carSpeed * 0.26);
              ms.yaw = Math.atan2(-cvx * invSpd, -cvz * invSpd);
              events.push({
                type: 'ems_paramedic_hit',
                index: i,
                fatal: ms.hp <= 0,
                x: ms.x,
                z: ms.z,
                speed: carSpeed,
              });
            }
          } else if (ms.status === 'downed') {
            // Continuous crush damage if rolled over while downed
            ms.hp = Math.max(0, ms.hp - carSpeed * 28.0 * stepDt);
            if (ms.hp <= 0) {
              ms.status = 'dead';
              events.push({
                type: 'ems_paramedic_hit',
                index: i,
                fatal: true,
                x: ms.x,
                z: ms.z,
                speed: carSpeed,
              });
            }
          }
        }
      }
    }
  }

  /** Integrate physical knockdown/ragdoll kinematics for struck paramedics. */
  function stepDownedParamedic(ms, stepDt) {
    ms.downT += stepDt;
    ms.vy -= PARAMEDIC_GRAVITY * stepDt;
    ms.x += ms.vx * stepDt;
    ms.z += ms.vz * stepDt;
    ms.y += ms.vy * stepDt;

    const gy = sampleGroundHeight(track, ms.x, ms.z);
    if (ms.y <= gy + 0.14) {
      ms.y = gy + 0.14;
      ms.vy = 0;
      const damp = Math.max(0, 1 - stepDt * 7.5);
      ms.vx *= damp;
      ms.vz *= damp;
    }
    const targetPitch = Math.PI * 0.5;
    ms.tumblePitch += (targetPitch - ms.tumblePitch) * Math.min(1, stepDt * 9.0);
    ms.amp = 0;
    ms.crouch = 0;

    // Non-fatal knockdown can recover into injured state after 4.5s
    if (ms.status === 'downed' && ms.hp > 0 && ms.downT > 4.5) {
      ms.status = 'injured';
      ms.tumblePitch = 0;
      ms.y = gy;
    }
  }

  /** Move a living paramedic toward (gx, gz), returning remaining distance. */
  function walkParamedicToward(ms, gx, gz, stepDt, maxSpd) {
    const dx = gx - ms.x;
    const dz = gz - ms.z;
    const dist = Math.hypot(dx, dz);
    const cap = ms.status === 'injured' ? maxSpd * 0.58 : maxSpd;
    if (dist > 0.22) {
      const spd = Math.min(cap, dist * 3.2);
      ms.x += (dx / dist) * spd * stepDt;
      ms.z += (dz / dist) * spd * stepDt;
      ms.y = sampleGroundHeight(track, ms.x, ms.z);
      ms.yaw = Math.atan2(-dx, -dz);
      ms.phase += stepDt * spd * 4.2;
      ms.amp = Math.min(1, spd / 2.4);
      ms.crouch = 0;
    } else {
      ms.amp = 0;
    }
    return dist;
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

    if (stretcherVis) {
      stretcherVis.root.visible = stretcherState.visible;
      if (stretcherState.visible) {
        stretcherVis.root.position.set(stretcherState.x, stretcherState.y, stretcherState.z);
        stretcherVis.root.rotation.set(0, stretcherState.yaw, 0);
        stretcherVis.patientGroup.visible = stretcherState.hasPatient;
        stretcherVis.legsGroup.scale.y = stretcherState.legsDown ? 1.0 : 0.25;
      }
    }

    const rain = env && env.rain ? 1 : 0;
    for (let i = 0; i < paramedics.length; i++) {
      const pm = paramedics[i];
      const ms = medState[i];
      pm.root.visible = ms.visible;
      if (!ms.visible) continue;
      pm.root.position.set(ms.x, ms.y, ms.z);
      pm.root.rotation.set(ms.tumblePitch, ms.yaw, ms.tumbleRoll);
      _medPoseMod.crouch = ms.crouch || 0;
      _medPoseMod.idleTime = stateTimer + i * 1.1;
      _medPoseMod.rain = rain;
      pm.pose(ms.phase, ms.amp || 0, _medPoseMod);
    }
  }

  function update(dt, focusX = 0, focusZ = 0, env = null) {
    events.length = 0;
    const heatLevel = (env && Number.isFinite(env.heatLevel)) ? env.heatLevel : 0;
    policeSirenPriority = Boolean((env && env.policeSirenActive) || heatLevel >= 1);
    if (state === EMS_STATES.IDLE) {
      policeCautionActive = false;
      syncAudioSiren(false);
      return events;
    }
    syncAudioSiren(sirenActive);
    const stepDt = Math.min(0.1, Math.max(0.001, dt || 0.016));
    stateTimer += stepDt;

    if (state === EMS_STATES.DISPATCHED || state === EMS_STATES.ARRIVING) {
      // Dynamically track victim position via getVictimPos; abort stale calls
      if (currentCall && currentCall.victimId != null && people && typeof people.getVictimPos === 'function') {
        const vpos = people.getVictimPos(currentCall.victimId);
        if (!vpos) {
          currentCall = null;
          state = EMS_STATES.DEPARTING;
          stateTimer = 0;
          sirenActive = false;
          planDepartureRoute();
          syncAudioSiren(false);
          syncVisuals(stepDt, env);
          return events;
        }
        const moved = Math.hypot(vpos.x - currentCall.x, vpos.z - currentCall.z);
        if (moved > 3.5) {
          currentCall.x = vpos.x;
          currentCall.z = vpos.z;
          const curb = computeCurbStop(currentCall.x, currentCall.z);
          if (curb) {
            stopX = curb.x;
            stopZ = curb.z;
            curbYaw = curb.yaw;
            hasCurbYaw = curb.hasYaw;
            routePts = buildRoadWaypoints(amb.x, amb.z, curb.roadX, curb.roadZ, stopX, stopZ);
            routeIdx = 0;
          }
        } else {
          currentCall.x = vpos.x;
          currentCall.z = vpos.z;
        }
      }

      const distToStop = Math.hypot(stopX - amb.x, stopZ - amb.z);
      if (state === EMS_STATES.DISPATCHED && distToStop < 24.0) {
        state = EMS_STATES.ARRIVING;
      }

      if (distToStop <= 1.8 || stateTimer > 34.0) {
        // Arrived curbside -> begin TREATING with stretcher carry-out
        amb.speed = 0;
        amb.vx = 0;
        amb.vz = 0;
        state = EMS_STATES.TREATING;
        stateTimer = 0;
        treatProgress = 0;
        treatSubPhase = 'carry_out';
        subPhaseTimer = 0;
        victimLoaded = false;
        bothDownTimer = 0;

        // Rear door exit position (ambulance faces -Z, so rear is +Z in local frame)
        const backX = Math.sin(amb.yaw);
        const backZ = Math.cos(amb.yaw);
        const rearX = amb.x + backX * 2.85;
        const rearZ = amb.z + backZ * 2.85;
        const toVicYaw = Math.atan2(-(currentCall.x - rearX), -(currentCall.z - rearZ));
        const fwdX = -Math.sin(toVicYaw);
        const fwdZ = -Math.cos(toVicYaw);

        for (let i = 0; i < medState.length; i++) {
          const ms = medState[i];
          const off = i === 0 ? 1.05 : -1.05;
          ms.x = rearX + fwdX * off;
          ms.z = rearZ + fwdZ * off;
          ms.y = sampleGroundHeight(track, ms.x, ms.z);
          ms.yaw = toVicYaw;
          ms.hp = 100;
          ms.status = 'active';
          ms.tumblePitch = 0;
          ms.tumbleRoll = 0;
          ms.crouch = 0;
          ms.amp = 0;
          ms.visible = true;
          if (paramedics[i]) paramedics[i].root.visible = true;
        }
        stretcherState.visible = true;
        stretcherState.hasPatient = false;
        stretcherState.legsDown = false;
        stretcherState.x = rearX;
        stretcherState.z = rearZ;
        stretcherState.y = sampleGroundHeight(track, rearX, rearZ) + 0.68;
        stretcherState.yaw = toVicYaw;

        events.push({
          type: 'ems_arrived',
          x: currentCall.x,
          z: currentCall.z,
          victimId: currentCall.victimId,
        });
      } else {
        const wantSpeed = state === EMS_STATES.ARRIVING
          ? Math.max(2.2, Math.min(APPROACH_SPEED, distToStop * 0.52))
          : MAX_SPEED;
        driveAlongWaypoints(stepDt, wantSpeed, curbYaw, hasCurbYaw);
      }
    } else if (state === EMS_STATES.TREATING) {
      checkParamedicVehicleHits(stepDt, env);

      // F06: React with cautious/urgent bubbles when treating near a Heat >= 2 police chase
      const chaseX = (env && Number.isFinite(env.chaseX)) ? env.chaseX : focusX;
      const chaseZ = (env && Number.isFinite(env.chaseZ)) ? env.chaseZ : focusZ;
      const cdx = amb.x - chaseX;
      const cdz = amb.z - chaseZ;
      policeCautionActive = heatLevel >= 2 && (cdx * cdx + cdz * cdz <= 65 * 65);
      if (policeCautionActive) {
        if (policeBubbleCooldown > 0) {
          policeBubbleCooldown = Math.max(0, policeBubbleCooldown - stepDt);
        }
        if (policeBubbleCooldown <= 0) {
          let chosenIdx = -1;
          for (let k = 0; k < medState.length; k++) {
            const idx = (policeBubbleToggle + k) % medState.length;
            const cand = medState[idx];
            if (cand.visible && (cand.status === 'active' || cand.status === 'injured')) {
              chosenIdx = idx;
              break;
            }
          }
          if (chosenIdx >= 0) {
            const ms = medState[chosenIdx];
            const text = isPortugueseLang() ? 'POLÍCIA NA ÁREA!' : 'COPS INCOMING!';
            const bubbles = (env && env.npcBubbles) || (people && people.bubbles) || null;
            if (bubbles && typeof bubbles.spawn === 'function') {
              _emsBubbleOpts.ownerId = 9000 + chosenIdx;
              _emsBubbleOpts.text = text;
              _emsBubbleOpts.x = ms.x;
              _emsBubbleOpts.y = ms.y;
              _emsBubbleOpts.z = ms.z;
              bubbles.spawn(_emsBubbleOpts);
            }
            events.push({
              type: 'ems_police_caution',
              text,
              heatLevel,
              x: ms.x,
              z: ms.z,
            });
            policeBubbleToggle ^= 1;
            policeBubbleCooldown = 6.0;
          }
        }
      }

      // Step any downed/dead paramedics physically
      let activeCount = 0;
      for (let i = 0; i < medState.length; i++) {
        const ms = medState[i];
        if (ms.status === 'downed' || ms.status === 'dead') {
          stepDownedParamedic(ms, stepDt);
        } else {
          activeCount++;
        }
      }

      if (activeCount === 0) {
        bothDownTimer += stepDt;
        // Stretcher drops to ground when nobody is carrying it
        if (stretcherState.visible) {
          stretcherState.y = sampleGroundHeight(track, stretcherState.x, stretcherState.z) + 0.24;
          stretcherState.legsDown = false;
        }
        if (bothDownTimer > 7.5 || stateTimer > MAX_TREAT_DURATION) {
          // Abort rescue if both paramedics are incapacitated
          sirenActive = false;
          syncAudioSiren(false);
          // C08: Cleanly hide/reset stretcher so it never strands on the road
          stretcherState.visible = false;
          stretcherState.hasPatient = false;
          stretcherState.legsDown = false;
          if (stretcherVis) {
            stretcherVis.root.visible = false;
            stretcherVis.patientGroup.visible = false;
          }
          state = EMS_STATES.DEPARTING;
          stateTimer = 0;
          planDepartureRoute();
          events.push({
            type: 'ems_aborted',
            x: currentCall.x,
            z: currentCall.z,
            victimId: currentCall.victimId,
          });
        }
      } else {
        bothDownTimer = 0;
        const backX = Math.sin(amb.yaw);
        const backZ = Math.cos(amb.yaw);
        const rearX = amb.x + backX * 2.9;
        const rearZ = amb.z + backZ * 2.9;
        const vicX = currentCall.x;
        const vicZ = currentCall.z;
        const carryDirX = vicX - rearX;
        const carryDirZ = vicZ - rearZ;
        const carryLen = Math.hypot(carryDirX, carryDirZ) || 1;
        const cfx = carryDirX / carryLen;
        const cfz = carryDirZ / carryLen;

        const m0 = medState[0];
        const m1 = medState[1];
        const m0Active = m0.status === 'active' || m0.status === 'injured';
        const m1Active = m1.status === 'active' || m1.status === 'injured';

        if (treatSubPhase === 'carry_out') {
          let arrived = true;
          const carrySpd = policeCautionActive ? 3.0 : 2.55;
          if (m0Active) {
            const d0 = walkParamedicToward(m0, vicX + cfx * 1.02, vicZ + cfz * 1.02, stepDt, carrySpd);
            if (d0 > 0.32) arrived = false;
          }
          if (m1Active) {
            const d1 = walkParamedicToward(m1, vicX - cfx * 1.02, vicZ - cfz * 1.02, stepDt, carrySpd);
            if (d1 > 0.32) arrived = false;
          }
          // Position stretcher between active carriers (or carried by solo survivor)
          const cx = (m0Active && m1Active) ? (m0.x + m1.x) * 0.5 : (m0Active ? m0.x - cfx * 0.9 : m1.x + cfx * 0.9);
          const cz = (m0Active && m1Active) ? (m0.z + m1.z) * 0.5 : (m0Active ? m0.z - cfz * 0.9 : m1.z + cfz * 0.9);
          stretcherState.visible = true;
          stretcherState.hasPatient = false;
          stretcherState.legsDown = false;
          stretcherState.x = cx;
          stretcherState.z = cz;
          stretcherState.y = sampleGroundHeight(track, cx, cz) + 0.68;
          stretcherState.yaw = Math.atan2(-cfx, -cfz);
          treatProgress = Math.min(0.25, stateTimer / 8.0);

          if (arrived || stateTimer > 4.2) {
            treatSubPhase = 'stabilize_load';
            subPhaseTimer = 0;
          }
        } else if (treatSubPhase === 'stabilize_load') {
          subPhaseTimer += stepDt;
          // Stretcher rests on ground beside casualty with legs deployed
          stretcherState.visible = true;
          stretcherState.legsDown = true;
          stretcherState.x = vicX;
          stretcherState.z = vicZ;
          stretcherState.y = sampleGroundHeight(track, vicX, vicZ) + 0.48;
          stretcherState.yaw = Math.atan2(-cfx, -cfz);

          const rx = -cfz, rz = cfx;
          if (m0Active) {
            const d0 = walkParamedicToward(m0, vicX + rx * 0.72, vicZ + rz * 0.72, stepDt, 2.1);
            if (d0 <= 0.32) {
              m0.crouch = 1;
              m0.yaw = Math.atan2(-(vicX - m0.x), -(vicZ - m0.z));
            }
          }
          if (m1Active) {
            const d1 = walkParamedicToward(m1, vicX - rx * 0.72, vicZ - rz * 0.72, stepDt, 2.1);
            if (d1 <= 0.32) {
              m1.crouch = 1;
              m1.yaw = Math.atan2(-(vicX - m1.x), -(vicZ - m1.z));
            }
          }

          // Load victim onto stretcher halfway through stabilize_load
          if (!victimLoaded && subPhaseTimer >= STABILIZE_DURATION * 0.65) {
            victimLoaded = true;
            stretcherState.hasPatient = true;
            if (people && typeof people.collectVictim === 'function' && currentCall.victimId != null) {
              people.collectVictim(currentCall.victimId);
            }
          }
          treatProgress = 0.25 + 0.35 * Math.min(1, subPhaseTimer / STABILIZE_DURATION);

          if (subPhaseTimer >= STABILIZE_DURATION) {
            if (!victimLoaded) {
              victimLoaded = true;
              stretcherState.hasPatient = true;
              if (people && typeof people.collectVictim === 'function' && currentCall.victimId != null) {
                people.collectVictim(currentCall.victimId);
              }
            }
            treatSubPhase = 'carry_back';
            subPhaseTimer = 0;
          }
        } else if (treatSubPhase === 'carry_back') {
          subPhaseTimer += stepDt;
          let arrived = true;
          const backSpd = policeCautionActive ? 2.55 : 2.15;
          if (m0Active) {
            const d0 = walkParamedicToward(m0, rearX - cfx * 1.02, rearZ - cfz * 1.02, stepDt, backSpd);
            if (d0 > 0.35) arrived = false;
          }
          if (m1Active) {
            const d1 = walkParamedicToward(m1, rearX + cfx * 1.02, rearZ + cfz * 1.02, stepDt, backSpd);
            if (d1 > 0.35) arrived = false;
          }
          const cx = (m0Active && m1Active) ? (m0.x + m1.x) * 0.5 : (m0Active ? m0.x + cfx * 0.9 : m1.x - cfx * 0.9);
          const cz = (m0Active && m1Active) ? (m0.z + m1.z) * 0.5 : (m0Active ? m0.z + cfz * 0.9 : m1.z - cfz * 0.9);
          stretcherState.visible = true;
          stretcherState.hasPatient = true;
          stretcherState.legsDown = false;
          stretcherState.x = cx;
          stretcherState.z = cz;
          stretcherState.y = sampleGroundHeight(track, cx, cz) + 0.72;
          stretcherState.yaw = Math.atan2(cfx, cfz);
          treatProgress = 0.60 + 0.28 * Math.min(1, subPhaseTimer / 2.6);

          if (arrived || subPhaseTimer > 4.5) {
            treatSubPhase = 'board';
            subPhaseTimer = 0;
          }
        } else if (treatSubPhase === 'board') {
          subPhaseTimer += stepDt;
          const t = Math.min(1, subPhaseTimer / BOARD_DURATION);
          // Slide stretcher smoothly into rear ambulance box
          stretcherState.visible = t < 0.85;
          stretcherState.hasPatient = true;
          stretcherState.legsDown = false;
          stretcherState.x = rearX - backX * (1.5 * t);
          stretcherState.z = rearZ - backZ * (1.5 * t);
          stretcherState.y = amb.y + 0.78 + 0.14 * t;
          stretcherState.yaw = amb.yaw;
          treatProgress = 0.88 + 0.12 * t;

          if (subPhaseTimer >= BOARD_DURATION || stateTimer >= MAX_TREAT_DURATION) {
            stretcherState.visible = false;
            // Living paramedics board; any dead paramedic remains hidden on departure cleanup
            for (let i = 0; i < medState.length; i++) {
              if (medState[i].status !== 'dead') {
                medState[i].visible = false;
                if (paramedics[i]) paramedics[i].root.visible = false;
              }
            }
            events.push({
              type: 'ems_treated',
              x: currentCall.x,
              z: currentCall.z,
              victimId: currentCall.victimId,
            });
            state = EMS_STATES.DEPARTING;
            stateTimer = 0;
            sirenActive = false;
            planDepartureRoute();
            syncAudioSiren(false);
          }
        }
      }
    } else if (state === EMS_STATES.DEPARTING) {
      policeCautionActive = false;
      // C08: Keep stepping any still-visible downed/dead paramedics so they never freeze mid-air
      for (let i = 0; i < medState.length; i++) {
        const ms = medState[i];
        if (ms.visible && (ms.status === 'downed' || ms.status === 'dead')) {
          stepDownedParamedic(ms, stepDt);
        }
      }
      driveAlongWaypoints(stepDt, MAX_SPEED * 0.9, amb.yaw, false);

      const dFocus = Math.hypot(amb.x - focusX, amb.z - focusZ);
      const reachedEnd = routeIdx >= routePts.length - 1
        && routePts.length > 0
        && Math.hypot(routePts[routePts.length - 1].x - amb.x, routePts[routePts.length - 1].z - amb.z) < 4.5;
      if (dFocus > DEPART_DIST || reachedEnd || stateTimer > 18.0) {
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

  function getParamedicColliders() {
    _paramedicColliders.length = 0;
    for (let i = 0; i < medState.length; i++) {
      const ms = medState[i];
      if (!ms.visible) continue;
      _paramedicColliders.push({
        index: i,
        x: ms.x,
        y: ms.y,
        z: ms.z,
        r: PARAMEDIC_RADIUS,
        hp: ms.hp,
        status: ms.status,
      });
    }
    return _paramedicColliders;
  }

  function getActiveSirenSource() {
    _sirenSource.active = Boolean(amb.active && sirenActive && !policeSirenPriority);
    _sirenSource.suppressedByPolice = Boolean(amb.active && sirenActive && policeSirenPriority);
    _sirenSource.priority = 1;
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
      sirenSuppressedByPolice: Boolean(sirenActive && policeSirenPriority),
      policeCautionActive,
      treatProgress,
      treatSubPhase,
      activeCalls: (currentCall ? 1 : 0) + callQueue.length,
      routeWaypoints: routePts.length,
      ambulancePos: { x: amb.x, y: amb.y, z: amb.z, yaw: amb.yaw },
      stretcher: {
        visible: stretcherState.visible,
        hasPatient: stretcherState.hasPatient,
        x: stretcherState.x,
        y: stretcherState.y,
        z: stretcherState.z,
      },
      paramedics: medState.map((m, idx) => ({
        index: idx,
        hp: m.hp,
        status: m.status,
        visible: m.visible,
        x: m.x,
        y: m.y,
        z: m.z,
      })),
    };
  }

  function reset() {
    state = EMS_STATES.IDLE;
    sirenActive = false;
    stateTimer = 0;
    treatProgress = 0;
    treatSubPhase = 'idle';
    subPhaseTimer = 0;
    victimLoaded = false;
    bothDownTimer = 0;
    policeCautionActive = false;
    policeBubbleCooldown = 0;
    currentCall = null;
    callQueue.length = 0;
    routePts = [];
    routeIdx = 0;
    amb.active = false;
    amb.speed = 0;
    amb.vx = 0;
    amb.vz = 0;
    if (ambulanceVis) ambulanceVis.root.visible = false;
    resetParamedics();
    syncAudioSiren(false);
  }

  function dispose() {
    reset();
    if (ambulanceVis) {
      if (scene) scene.remove(ambulanceVis.root);
      ambulanceVis.dispose();
    }
    if (stretcherVis) {
      if (scene) scene.remove(stretcherVis.root);
      stretcherVis.dispose();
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
    getParamedicColliders,
    reset,
    dispose,
  };
}
