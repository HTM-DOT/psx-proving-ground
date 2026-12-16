import * as THREE from 'three';
import { registry } from '../../registry.js';
import {
  PARTS, SHADOW_PART_INDEX, VARIANT_COUNT, FACE_EXPR, FACE_UV_OFFSETS,
  TORSO_HALF_W, SHOULDER_OVERLAP_RATIO,
  partGeometry, poseParts, lookFor, getCharacterTexture, getCharacterAtlasStack,
} from '../../game/character.js';
import {
  walkRoute, routeAt, residentsNear, daySchedule, stateAt, obstacleGrid,
  nearestSidewalkPlace, nearestShelter, crosswalkSegmentsAt, seatSlotsForPlace, MIN_SEAT_SPACING,
  CLOCK_RATE, DAY,
} from './people.js';
import { streetscape, signalPhase, remainingRedSec } from './streetscape.js';
import { createNpcBubbleSystem, pickConversationPair, getTimePeriod, pickTimeBubble } from './npc_bubbles.js';
import { hypot2 } from '../../shared/math.js';

// The people on the streets near the player. Every resident has a day (people.js); the few whose
// day puts them outdoors near the player are brought to life here as walkers with human perception
// (2D OBB line-of-sight + FOV cone + continuous engine hearing + 180-560 ms alertness-modulated
// reaction latency), 2-phase head-turn/evade dodge with bilateral obstacle clearance & preemption,
// sidewalk-biased 5-ray escape fan + dynamic route reprojection, finite clinical injury states,
// persistent residentHealth records, secondary ballistic impact damage, emergency dispatch,
// lightweight 5-node Verlet ragdolls for the 12 closest fallen NPCs, procedural barks & player
// interaction, explicit crosswalk nodeId + clearance margin, and 3-tier LoD with throttled FK.

const HOME_RADIUS = 440;
const LIVE = 150;
const POP_IN = 70;
const MIN_SPAWN_DIST = 28;
const INCAP_RECYCLE = 95;
const DRAW = 118, MAX_DRAWN = 120, MAX_LIVE = 300;
const SWEEP_MS = 1.5; // spawn-sweep time per frame once the street is filled
const DRAW_HYSTERESIS = 8;
const LOD0_DIST = 32; // PROP-025: Full 15-part rig + castShadow
const LOD1_DIST = 65; // PROP-025: 5-part rigid rig + shadow blob, no castShadow
const FK_FULL_DIST = 28; // PROP-026: 60 Hz FK below 28 m
const FK_HALF_DIST = 60; // PROP-026: 30 Hz FK 28-60 m, 15 Hz above 60 m
const R = 0.3;
const FALLEN_SPHERE_R = 0.26;
const RUN = 4.6;
const SEP_CELL = 4;
const DOOR_FADE_SEC = 0.35;
const CORPSE_FADE_SEC = 0.60;
const GRAVITY = 22;
const BOUNCE_RESTITUTION = 0.25;
const WATER_LIMIT = -0.45;
const WATER_DRY_FLOOR = -0.35;
const WATER_GRAD_EPS = 1.0;
const FOV_COS_LIMIT = 0.26; // ±75° baseline forward vision cone
const MAX_ACTIVE_RAGDOLLS = 12; // A01: 8-node Verlet pool for closest 12 fallen NPCs
const VERLET_POOL_SIZE = MAX_ACTIVE_RAGDOLLS;
const LOD0_FORCE_DIST = 56; // A02: Retain LOD0 up to 56 m for fallen/crawling/sitting/check_victim/ragdoll
const EMS_PERSIST_FALLBACK_SEC = 180; // A08: Keep victim persistent up to 180 s while EMS is dispatched
const PANIC_RADIUS = 16.0; // A10: 2-hop PanicField radius
const PANIC_ATTENUATION = 0.55; // A10: Hop-1 attenuation
const MAX_PANIC_SOURCES = 16;
const OFFENDER_MEMORY_SEC = 120.0; // A10: 120 s offending vehicle circular buffer
const OFFENDER_BUF_SIZE = 16;
const CRAWL_RINGS = [3.0, 6.5, 10.5]; // A04: 3-ring radial sidewalk search
const WHISKER_COS = [1.0, Math.cos(0.6108652), Math.cos(-0.6108652)]; // A06: 0°, +35°, -35°
const WHISKER_SIN = [0.0, Math.sin(0.6108652), Math.sin(-0.6108652)];
const WHISKER_LEN = 1.8;

// PROP-001: 5-ray sidewalk-biased escape fan angles (0°, ±35°, ±70°)
const ESCAPE_ANGLES = [0, 0.6108652, -0.6108652, 1.2217305, -1.2217305];
const ESCAPE_COS = ESCAPE_ANGLES.map((a) => Math.cos(a));
const ESCAPE_SIN = ESCAPE_ANGLES.map((a) => Math.sin(a));

// PROP-022: Procedural contextual barks
const BARKS = {
  greet_warm: ['Hey there!', 'Nice day out.', 'Afternoon!', 'How is it going?', 'Good to see you!'],
  greet_busy: ['Excuse me.', 'Running late!', 'In a hurry here.', 'Watch your step.'],
  greet_retiree: ['Lovely weather today.', 'Take it easy, kid.', 'Slow down out there.', 'Good day to you.'],
  greet_student: ['Yo!', 'Hey, what is up?', 'Gotta make class!', 'Cool ride nearby.'],
  panic: ['Whoa!', 'Watch out!', 'Hey! Look where you are going!', 'Get out of the way!', 'Aagh!'],
  annoyed: ['Hey! Easy on the horn!', 'I am walking here!', 'Relax, pal!', 'Watch it!'],
  chat: ['Did you hear about that?', 'Long week, huh?', 'See you around!', 'Yeah, totally.'],
  witness: ['Somebody call an ambulance!', 'Oh no, are you okay?!', 'Hold on, help is coming!', 'Hey! Someone help!'],
  rain: ['Great, pouring again...', 'Need to get out of this rain!', 'My shoes are soaked!', 'Where is my umbrella?'],
  night: ['Quiet out tonight.', 'Getting pretty late.', 'Chilly night air.', 'Long day, heading home.'],
  morning: ['Fresh morning!', 'Need my coffee first.', 'Early start today.', 'Morning!'],
  car_damage: ['Whoa, rough fender bender!', 'That car looks wrecked!', 'Did you hit a wall?!'],
  car_fast: ['Slow down, maniac!', 'This is not a racetrack!', 'Whoa, way too fast!'],
  confront: ['You wanna go?!', 'Push me again, I dare you!', 'Got a problem, buddy?!', 'Back off!'],
  cops: ['Police? Some lunatic attacked me!', 'Yes, officer, he is still here!', 'I need the police, now!'],
  driver_angry: ['Are you blind?! Look at my car!', 'Get out here, you maniac!', 'You are paying for that!', 'Learn to drive!'],
  driver_scared: ['Somebody help!', 'He hit me on purpose!', 'I am calling the cops!'],
  jacked_angry: ['Hey! That is my car!', 'Get out of my car, thief!', 'You picked the wrong car, pal!'],
  jacked_scared: ['My car! He took my car!', 'Police! Car thief!', 'Somebody stop him!'],
  officer: ['Police! Stop right there!', 'Freeze!', 'On the ground, now!', 'Hands where I can see them!'],
  robbed: ['Stop, thief!', 'My bag! He took my bag!', 'Help! Thief!'],
  thief: ['Outta my way!', 'Move, move!', 'Nobody saw nothing!'],
  arrest: ['Freeze! Police!', 'Hands on your head!', 'You are under arrest!'],
  thanks: ['Thanks, man!', 'Thank you so much!', 'My bag! Thank you!'],
};

// Officers who get out of a cruiser to chase a suspect on foot
const OFFICER_RUN = 4.9; // a touch slower than the player's sprint, faster than walking
const OFFICER_LOOK = { shirt: 0x1f2d4d, pants: 0x161b26 };

const _m = new THREE.Matrix4(), _root = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qSlope = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _p = new THREE.Vector3(), _s = new THREE.Vector3(), _c = new THREE.Color(), _up = new THREE.Vector3(0, 1, 0), _sn = new THREE.Vector3();
const _propLocal = new THREE.Matrix4(), _propP = new THREE.Vector3(), _propQ = new THREE.Quaternion(), _propE = new THREE.Euler(0, 0, 0, 'YXZ'), _propS = new THREE.Vector3(1, 1, 1);
const _lodLocal = new THREE.Matrix4();

/** Deterministic hash in [0, 1) for per-resident reaction latency & timing jitter. */
function idHash(id) {
  let h = Math.imul((id | 0) + 1, 2654435761) >>> 0;
  h = Math.imul(h ^ (h >>> 15), 2246822519) >>> 0;
  return ((h ^ (h >>> 13)) >>> 0) / 4294967296;
}

const MAX_HEAD_YAW = (55 * Math.PI) / 180; // A07 / P10: ±55 deg damped look-at clamp
const HUD_TOAST_RADIUS = 35.0; // A06 / P03: Localize HUD toasts to <= 35 m or player-involved events

/** A07 / P04: Realistic human reaction latency (0.25 s – 0.65 s per-NPC seeded) modulated by attention & alertness. */
export function computeReactLatency(resId, onPhone, chatting, alertness = 0) {
  const base = 0.25 + 0.30 * idHash(resId) + (onPhone ? 0.06 : 0) + (chatting ? 0.04 : 0);
  const clamped = Math.min(0.65, Math.max(0.25, base));
  const alertFactor = 1 - 0.28 * Math.max(0, Math.min(1, alertness || 0));
  return Math.max(0.25, Math.min(0.65, clamped * alertFactor));
}

/** PROP-004: Separate immobile prone states from conscious crawling. */
export function isProneImmobile(state) {
  return state === 'unconscious' || state === 'deceased' || state === 'incapacitated' || state === 'critical' || state === 'dead';
}

export function isLowProfile(state) {
  return isProneImmobile(state) || state === 'crawling';
}

function isIncapacitatedState(state) {
  return isProneImmobile(state);
}

function isFallenState(state) {
  return isProneImmobile(state);
}

/** PROP-024: Remaining seconds of red light for cars on this crosswalk axis (matches streetscape.js). */

/**
 * A03 / P05-P06: Free-pelvis 11-node articulated Verlet ragdoll body:
 * 0:pelvis (FREE under gravity, impulse & ground/curb friction), 1:chest, 2:head,
 * 3:elbowL, 4:handL, 5:elbowR, 6:handR, 7:kneeL, 8:footL, 9:kneeR, 10:footR.
 * Zero-allocation Float32Arrays (33 floats), inverse-mass distance constraints +
 * anatomical angular/pole constraints preventing hyper-extended starfish limbs.
 */
const VERLET_NODES = 11;
const VERLET_INV_MASS = new Float32Array([
  0.42, // 0: pelvis (heaviest, free-moving)
  0.48, // 1: chest
  0.72, // 2: head
  0.88, // 3: elbowL
  1.00, // 4: handL
  0.88, // 5: elbowR
  1.00, // 6: handR
  0.82, // 7: kneeL
  0.96, // 8: footL
  0.82, // 9: kneeR
  0.96, // 10: footR
]);
const VERLET_NODE_RAD = new Float32Array([
  0.12, 0.12, 0.11, 0.06, 0.05, 0.06, 0.05, 0.08, 0.06, 0.08, 0.06,
]);

function createVerletBody() {
  return {
    ownerId: -1,
    impulseStamp: -1,
    pos: new Float32Array(VERLET_NODES * 3), // 11 * 3 = 33 floats
    prev: new Float32Array(VERLET_NODES * 3),
    poseOut: {
      headPitch: 0, headYaw: 0,
      armLPitch: 0, armRPitch: 0,
      armLRoll: 0.30, armRRoll: -0.30,
      elbowLBend: 0.45, elbowRBend: 0.45,
      legPitch: 0, legLPitch: 0, legRPitch: 0,
      kneeLBend: 0.38, kneeRBend: 0.38,
    },
  };
}

// Anatomical bone distance constraints [nodeA, nodeB, restLen]
const VERLET_CONSTRAINTS = [
  [0, 1, 0.44], // pelvis -> chest
  [1, 2, 0.28], // chest -> head
  [1, 3, 0.32], // chest -> elbowL
  [3, 4, 0.30], // elbowL -> handL
  [1, 5, 0.32], // chest -> elbowR
  [5, 6, 0.30], // elbowR -> handR
  [0, 7, 0.44], // pelvis -> kneeL
  [7, 8, 0.42], // kneeL -> footL
  [0, 9, 0.44], // pelvis -> kneeR
  [9, 10, 0.42], // kneeR -> footR
];

// Anatomical min/max inequality constraints [nodeA, nodeB, minDist, maxDist] to prevent starfish/folding
const VERLET_LIMITS = [
  [0, 2, 0.56, 0.72],  // pelvis <-> head spine bend limit
  [3, 5, 0.28, 0.68],  // elbowL <-> elbowR anti-starfish spread
  [4, 6, 0.24, 0.96],  // handL <-> handR anti-starfish span
  [7, 9, 0.16, 0.54],  // kneeL <-> kneeR anti-split limit
  [8, 10, 0.16, 0.68], // footL <-> footR anti-starfish leg spread
  [0, 8, 0.44, 0.85],  // pelvis <-> footL knee flexion range
  [0, 10, 0.44, 0.85], // pelvis <-> footR knee flexion range
  [1, 4, 0.26, 0.60],  // chest <-> handL elbow flexion range
  [1, 6, 0.26, 0.60],  // chest <-> handR elbow flexion range
];

function initVerletBody(vb, a) {
  vb.ownerId = a.res.id;
  vb.impulseStamp = a.hitStamp || 0;
  const sy = Math.sin(a.downYaw), cy = Math.cos(a.downYaw);
  const rx = cy, rz = -sy;
  const px = a.x, py = Math.max(a.y, a.gy + 0.14), pz = a.z;
  const P = vb.pos, O = vb.prev;
  // 0: pelvis (free)
  P[0] = px; P[1] = py; P[2] = pz;
  // 1: chest
  P[3] = px + sy * 0.44; P[4] = py + 0.04; P[5] = pz + cy * 0.44;
  // 2: head
  P[6] = px + sy * 0.72; P[7] = py + 0.05; P[8] = pz + cy * 0.72;
  // 3: elbowL & 4: handL (natural relaxed flexion, never starfish)
  P[9] = px + sy * 0.34 - rx * 0.28; P[10] = py + 0.03; P[11] = pz + cy * 0.34 - rz * 0.28;
  P[12] = px + sy * 0.14 - rx * 0.34; P[13] = py + 0.02; P[14] = pz + cy * 0.14 - rz * 0.34;
  // 5: elbowR & 6: handR
  P[15] = px + sy * 0.34 + rx * 0.28; P[16] = py + 0.03; P[17] = pz + cy * 0.34 + rz * 0.28;
  P[18] = px + sy * 0.14 + rx * 0.34; P[19] = py + 0.02; P[20] = pz + cy * 0.14 + rz * 0.34;
  // 7: kneeL & 8: footL
  P[21] = px - sy * 0.42 - rx * 0.13; P[22] = py + 0.05; P[23] = pz - cy * 0.42 - rz * 0.13;
  P[24] = px - sy * 0.80 - rx * 0.16; P[25] = py + 0.02; P[26] = pz - cy * 0.80 - rz * 0.16;
  // 9: kneeR & 10: footR
  P[27] = px - sy * 0.42 + rx * 0.13; P[28] = py + 0.05; P[29] = pz - cy * 0.42 + rz * 0.13;
  P[30] = px - sy * 0.80 + rx * 0.16; P[31] = py + 0.02; P[32] = pz - cy * 0.80 + rz * 0.16;

  const initDt = 0.016;
  const spin = (a.spinVel || 0) * 0.12;
  for (let n = 0; n < VERLET_NODES; n++) {
    const i = n * 3;
    const relX = P[i] - px, relZ = P[i + 2] - pz;
    const tvx = a.vx - relZ * spin;
    const tvz = a.vz + relX * spin;
    O[i] = P[i] - tvx * initDt;
    O[i + 1] = P[i + 1] - a.vy * initDt;
    O[i + 2] = P[i + 2] - tvz * initDt;
  }
}

function pushVerletNodeOutOfObb(P, i, cx, cz, hx, hz, co, si, rad) {
  const dx = P[i] - cx, dz = P[i + 2] - cz;
  const lim = (hx > hz ? hx : hz) + rad + 0.5;
  if (dx > lim || dx < -lim || dz > lim || dz < -lim) return;
  const lx = dx * co - dz * si, lz = dx * si + dz * co;
  const qx = Math.max(-hx, Math.min(hx, lx)), qz = Math.max(-hz, Math.min(hz, lz));
  const ox = lx - qx, oz = lz - qz;
  const d2 = ox * ox + oz * oz;
  if (d2 >= rad * rad) return;
  let nx, nz, pen;
  if (d2 > 1e-8) {
    const d = Math.sqrt(d2);
    nx = ox / d; nz = oz / d; pen = rad - d;
  } else {
    const ex = hx - Math.abs(lx), ez = hz - Math.abs(lz);
    if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; pen = ex + rad; }
    else { nx = 0; nz = Math.sign(lz) || 1; pen = ez + rad; }
  }
  P[i] += (nx * co + nz * si) * pen;
  P[i + 2] += (-nx * si + nz * co) * pen;
}

function stepVerletBody(vb, a, dt, ground, cars, obstacles, track) {
  const P = vb.pos, O = vb.prev;
  const stepDt = Math.min(0.033, Math.max(0.004, dt));
  const airDamp = 0.965;
  const groundFriction = 0.74;
  const gdt2 = GRAVITY * stepDt * stepDt;

  // Inject fresh impact impulse if hit again while ragdolling
  if ((a.hitStamp || 0) !== vb.impulseStamp) {
    vb.impulseStamp = a.hitStamp || 0;
    for (let n = 0; n < VERLET_NODES; n++) {
      const i = n * 3;
      O[i] = P[i] - a.vx * stepDt;
      O[i + 1] = P[i + 1] - a.vy * stepDt;
      O[i + 2] = P[i + 2] - a.vz * stepDt;
    }
  }

  // Free-pelvis integration: ALL nodes 0..10 integrate freely under gravity & inertia
  for (let n = 0; n < VERLET_NODES; n++) {
    const i = n * 3;
    const vx = (P[i] - O[i]) * airDamp;
    const vy = (P[i + 1] - O[i + 1]) * airDamp;
    const vz = (P[i + 2] - O[i + 2]) * airDamp;
    O[i] = P[i]; O[i + 1] = P[i + 1]; O[i + 2] = P[i + 2];
    P[i] += vx;
    P[i + 1] += vy - (a.inWater ? gdt2 * 0.15 : gdt2);
    P[i + 2] += vz;
  }

  const staticCols = (track && typeof track.collidersNear === 'function')
    ? track.collidersNear(P[0], P[2])
    : (obstacles ? obstacles.near(P[0], P[2]) : null);

  // 4 iterations: inverse-mass distance constraints + anatomical angular/pole limits + ground/curb friction
  for (let iter = 0; iter < 4; iter++) {
    for (let c = 0; c < VERLET_CONSTRAINTS.length; c++) {
      const idxA = VERLET_CONSTRAINTS[c][0];
      const idxB = VERLET_CONSTRAINTS[c][1];
      const rest = VERLET_CONSTRAINTS[c][2];
      const iA = idxA * 3, iB = idxB * 3;
      const dx = P[iB] - P[iA], dy = P[iB + 1] - P[iA + 1], dz = P[iB + 2] - P[iA + 2];
      const d = Math.hypot(dx, dy, dz) || 1e-4;
      const wA = VERLET_INV_MASS[idxA], wB = VERLET_INV_MASS[idxB];
      const wSum = wA + wB;
      const diff = (d - rest) / (d * wSum);
      P[iA] += dx * diff * wA; P[iA + 1] += dy * diff * wA; P[iA + 2] += dz * diff * wA;
      P[iB] -= dx * diff * wB; P[iB + 1] -= dy * diff * wB; P[iB + 2] -= dz * diff * wB;
    }

    // Anatomical inequality & pole constraints (prevent starfish hyper-extension)
    for (let c = 0; c < VERLET_LIMITS.length; c++) {
      const idxA = VERLET_LIMITS[c][0];
      const idxB = VERLET_LIMITS[c][1];
      const minD = VERLET_LIMITS[c][2];
      const maxD = VERLET_LIMITS[c][3];
      const iA = idxA * 3, iB = idxB * 3;
      const dx = P[iB] - P[iA], dy = P[iB + 1] - P[iA + 1], dz = P[iB + 2] - P[iA + 2];
      const d = Math.hypot(dx, dy, dz) || 1e-4;
      let target = d;
      if (d < minD) target = minD;
      else if (d > maxD) target = maxD;
      else continue;
      const wA = VERLET_INV_MASS[idxA], wB = VERLET_INV_MASS[idxB];
      const diff = ((d - target) / (d * (wA + wB))) * 0.7;
      P[iA] += dx * diff * wA; P[iA + 1] += dy * diff * wA; P[iA + 2] += dz * diff * wA;
      P[iB] -= dx * diff * wB; P[iB + 1] -= dy * diff * wB; P[iB + 2] -= dz * diff * wB;
    }

    // Ground/curb collision + friction & static/vehicle OBB push-out on all 11 nodes (including free pelvis)
    if (iter === 1 || iter === 3) {
      for (let n = 0; n < VERLET_NODES; n++) {
        const i = n * 3;
        const rad = VERLET_NODE_RAD[n];
        const gi = ground.getGroundInfo(P[i], P[i + 2]);
        const floorY = (a.inWater ? -0.22 : gi.height) + rad * 0.55;
        if (P[i + 1] < floorY) {
          P[i + 1] = floorY;
          if (iter === 3) {
            // Apply ground/curb contact friction to horizontal velocity
            const hvx = P[i] - O[i];
            const hvz = P[i + 2] - O[i + 2];
            O[i] = P[i] - hvx * groundFriction;
            O[i + 2] = P[i + 2] - hvz * groundFriction;
            if (O[i + 1] > P[i + 1]) O[i + 1] = P[i + 1] + (O[i + 1] - P[i + 1]) * 0.25;
          }
        }

        if (iter === 3) {
          if (staticCols && staticCols.length) {
            for (let k = 0; k < staticCols.length; k++) {
              const col = staticCols[k];
              if (!col) continue;
              if (col.cx !== undefined) {
                if (col.cy + col.hy < P[i + 1] + 0.05 || col.cy - col.hy > P[i + 1] + 0.6) continue;
                const yaw = col.yaw || 0;
                pushVerletNodeOutOfObb(P, i, col.cx, col.cz, col.hx, col.hz, Math.cos(yaw), Math.sin(yaw), rad + 0.06);
              } else if (col.isObb) {
                pushVerletNodeOutOfObb(P, i, col.x, col.z, col.hx, col.hz, col.co, col.si, rad + 0.06);
              }
            }
          }
          if (cars && cars.length) {
            for (let k = 0; k < cars.length; k++) {
              const car = cars[k];
              if (!car) continue;
              if (Math.abs(P[i] - car.x) > 5.0 || Math.abs(P[i + 2] - car.z) > 5.0) continue;
              const yaw = car.yaw || 0;
              pushVerletNodeOutOfObb(P, i, car.x, car.z, car.hw, car.hl, Math.cos(yaw), Math.sin(yaw), rad + 0.08);
            }
          }
        }
      }
    }
  }

  // Sync free pelvis particle back into agent world root (clamping sudden jumps)
  const dpX = P[0] - a.x, dpZ = P[2] - a.z;
  const dpLen = hypot2(dpX, dpZ);
  if (dpLen < 2.5) {
    a.x = P[0];
    a.y = Math.max(a.gy, P[1] - 0.06);
    a.z = P[2];
    a.vx = (P[0] - O[0]) / stepDt;
    a.vy = (P[1] - O[1]) / stepDt;
    a.vz = (P[2] - O[2]) / stepDt;
  }
  const spX = P[3] - P[0], spZ = P[5] - P[2];
  const spH = hypot2(spX, spZ);
  if (spH > 0.14 && !a.airborne) {
    const ragYaw = Math.atan2(spX, spZ);
    let dyaw = ragYaw - a.downYaw;
    dyaw = Math.atan2(Math.sin(dyaw), Math.cos(dyaw));
    a.downYaw += dyaw * Math.min(1, stepDt * 6.0);
  }

  // Extract articulated limb angles from 11-node skeleton (bounded against starfish poses)
  const py = P[1], cy = P[4];
  const clampOff = (v, lo = -0.55, hi = 0.55) => Math.max(lo, Math.min(hi, v));
  const fx = spH > 1e-3 ? spX / spH : Math.sin(a.downYaw);
  const fz = spH > 1e-3 ? spZ / spH : Math.cos(a.downYaw);
  const rtx = fz, rtz = -fx;

  const hDx = P[6] - P[3], hDz = P[8] - P[5];
  vb.poseOut.headPitch = clampOff((P[7] - cy) * 1.4, -0.5, 0.55);
  vb.poseOut.headYaw = clampOff((hDx * rtx + hDz * rtz) * 1.8, -0.55, 0.55);

  vb.poseOut.armLPitch = clampOff((P[10] - cy) * 1.35 + (P[13] - P[10]) * 0.7, -0.55, 0.55);
  vb.poseOut.armRPitch = clampOff((P[16] - cy) * 1.35 + (P[19] - P[16]) * 0.7, -0.55, 0.55);
  const latEL = -((P[9] - P[3]) * rtx + (P[11] - P[5]) * rtz);
  const latER = ((P[15] - P[3]) * rtx + (P[17] - P[5]) * rtz);
  vb.poseOut.armLRoll = clampOff(0.22 + Math.max(0, latEL) * 1.1, 0.12, 0.72);
  vb.poseOut.armRRoll = -clampOff(0.22 + Math.max(0, latER) * 1.1, 0.12, 0.72);

  const dArmL = Math.hypot(P[12] - P[3], P[13] - P[4], P[14] - P[5]);
  const dArmR = Math.hypot(P[18] - P[3], P[19] - P[4], P[20] - P[5]);
  vb.poseOut.elbowLBend = clampOff((0.62 - dArmL) * 2.8 + 0.28, 0.18, 1.35);
  vb.poseOut.elbowRBend = clampOff((0.62 - dArmR) * 2.8 + 0.28, 0.18, 1.35);

  vb.poseOut.legLPitch = clampOff((P[22] - py) * 1.25, -0.45, 0.45);
  vb.poseOut.legRPitch = clampOff((P[28] - py) * 1.25, -0.45, 0.45);
  vb.poseOut.legPitch = (vb.poseOut.legLPitch + vb.poseOut.legRPitch) * 0.5;
  const dLegL = Math.hypot(P[24] - P[0], P[25] - P[1], P[26] - P[2]);
  const dLegR = Math.hypot(P[30] - P[0], P[31] - P[1], P[32] - P[2]);
  vb.poseOut.kneeLBend = clampOff((0.86 - dLegL) * 2.6 + 0.22, 0.14, 1.40);
  vb.poseOut.kneeRBend = clampOff((0.86 - dLegR) * 2.6 + 0.22, 0.14, 1.40);
  return vb.poseOut;
}

/**
 * @param {any} region
 * @param {THREE.Scene|null} scene
 * @param {{ground?: any, onEmergencyCall?: Function, onBark?: Function}} [opts]
 */
export function createPedestrians(region, scene, opts = {}) {
  const ground = opts.ground || region.ground;
  // Height/surface-only probe (no normal): several times cheaper for whiskers, escape rays and shore checks.
  const giLite = ground.groundLite ? ground.groundLite : ground.getGroundInfo;
  const track = opts.track || (opts.ground && typeof opts.ground.collidersNear === 'function' ? opts.ground : null);
  const S = streetscape(region);
  const signalNodes = S.signalNodes || new Set();
  const roadNodes = region.roads && region.roads.nodes ? region.roads.nodes : [];
  const homes = new Map();
  const schedules = new Map();
  const live = new Map();
  const occupiedSeats = new Map();
  // PROP-007: Persistent clinical health ledger keyed by resident ID
  const residentHealth = new Map();
  const prevDrawnSet = new Set();
  const currDrawnSet = new Set();
  const obstacles = obstacleGrid(region);
  let candidates = [], candAt = null, evalTimer = 0, filled = false;
  // where the last spawn sweep ran: a jump far beyond any car's reach (a respawn, a teleport) refills
  // the new street in one go, the way the game start does, instead of a few people per second
  let lastEvalPX = 0, lastEvalPZ = 0;
  // After a jump (respawn, teleport, a long cut) the street around the new spot is filled again,
  // spread over a few frames (REFILL_MS each) instead of trickling in from the edges.
  const REFILL_JUMP = 120, REFILL_MS = 10;
  let refillT = 0;
  let evalCursor = -1, evalBudget = 0;
  let simTime = 0;
  let extSignalTime = null;
  let lastRain = false;
  let lastFocusX = 0;
  let lastCamFx = 0, lastCamFz = 0;
  /** Someone the player is close to and looking at: a bus rider keeps waiting instead of vanishing. */
  function watchedByPlayer(a, range = 45) {
    const dx = a.x - lastFocusX, dz = a.z - lastFocusZ, d = hypot2(dx, dz);
    if (d > range) return false;
    if (d < 12) return true;
    return (dx * lastCamFx + dz * lastCamFz) / d > -0.2;
  }
  let lastFocusZ = 0;
  let lastCars = null;
  let currentTimePeriod = 'midday';
  let lastGameMinute = 720;
  let lastEvalDay = 0;
  const _statsOut = { live: 0, drawn: 0, incapacitated: 0, timePeriod: 'midday', gameMinute: 720, encounters: 0 };
  const _crossSegs = [];
  const npcBubbles = opts.bubbles || createNpcBubbleSystem(scene);

  // PROP-015: Direct acoustic horn stimulus buffer (via notifyHorn)
  // fields start as doubles (0.5, not 0) so writing a real position later never changes the
  // object's hidden class: that change left react() deoptimizing on this load every frame
  const activeHorn = { active: false, x: 0.5, z: 0.5, fx: 0.5, fz: -1.5, speed: 0.5, ttl: 0.5 };

  // A08: Witness-driven wanted/heat state (0..5)
  let wantedLevel = 0;
  let wantedDecayT = 0;

  // A10: Pre-allocated 2-hop PanicField circular buffer (zero-alloc)
  const panicSources = [];
  for (let i = 0; i < MAX_PANIC_SOURCES; i++) {
    panicSources.push({ active: false, x: 0, z: 0, intensity: 0, hop: 0, ttl: 0, radius: PANIC_RADIUS });
  }
  let panicCursor = 0;
  let sidewalkPanicCd = 0;
  function emitPanicPulse(x, z, intensity = 1.0, hop = 0, ttl = 4.5, radius = PANIC_RADIUS) {
    // a big bang carries through a crowd two people deep: everyone who runs makes the next ones run
    if (hop > 2 || intensity < 0.2) return;
    const slot = panicSources[panicCursor];
    panicCursor = (panicCursor + 1) % MAX_PANIC_SOURCES;
    slot.active = true;
    slot.x = x;
    slot.z = z;
    slot.intensity = intensity;
    slot.hop = hop;
    slot.ttl = ttl;
    slot.radius = radius;
  }

  // A10: Pre-allocated 120 s circular buffer of offending vehicles
  const offenderBuf = [];
  for (let i = 0; i < OFFENDER_BUF_SIZE; i++) {
    offenderBuf.push({ id: null, isPlayer: false, x: 0, z: 0, expiry: -1 });
  }
  let offenderCursor = 0;
  function recordOffendingVehicle(c) {
    if (!c) return;
    const cid = c.id != null ? c.id : (c.player ? 'player' : null);
    for (let i = 0; i < OFFENDER_BUF_SIZE; i++) {
      const o = offenderBuf[i];
      if (o.expiry > simTime && ((c.player && o.isPlayer) || (cid != null && o.id === cid))) {
        o.x = c.x; o.z = c.z; o.expiry = simTime + OFFENDER_MEMORY_SEC;
        return;
      }
    }
    const slot = offenderBuf[offenderCursor];
    offenderCursor = (offenderCursor + 1) % OFFENDER_BUF_SIZE;
    slot.id = cid;
    slot.isPlayer = !!c.player;
    slot.x = c.x;
    slot.z = c.z;
    slot.expiry = simTime + OFFENDER_MEMORY_SEC;
  }
  function isOffendingVehicle(c) {
    if (!c) return false;
    const cid = c.id != null ? c.id : (c.player ? 'player' : null);
    for (let i = 0; i < OFFENDER_BUF_SIZE; i++) {
      const o = offenderBuf[i];
      if (o.expiry <= simTime) continue;
      if (c.player && o.isPlayer) return true;
      if (cid != null && o.id === cid) return true;
    }
    return false;
  }

  // PROP-012: Pre-allocated pool of 12 Verlet bodies
  const verletPool = [];
  for (let i = 0; i < VERLET_POOL_SIZE; i++) verletPool.push(createVerletBody());
  const verletByOwner = new Map();
  const fallenSorted = [];

  // Reusable scratch containers for zero-allocation hot loop
  const activeList = [];
  const drawPool = [];
  const drawPairs = [];
  const drawn = [];
  const inRoadScratch = [];
  const inRoadPool = [];
  const sepGrid = new Map();
  const _steerOut = [0, 0];
  const _escOut = [0, 0];
  const _herePt = { x: 0, z: 0, i: 0 };
  const _aheadPt = { x: 0, z: 0, i: 0 };
  const _targetPt = { x: 0, z: 0, i: 0 };
  const _hitScratch = { hit: false, hitX: 0, hitZ: 0, dx: 0, dz: 0, lx: 0, lz: 0, co: 1, si: 0 };
  const poseMod = {
    sit: 0, headYaw: 0, rain: 0, limp: 0, stagger: 0, startle: 0, crouch: 0, crawl: 0, tired: 0, alertness: 0,
    talk: 0, talkPhase: 0, phone: 0, umbrella: 0, coffee: 0, bag: 0,
    ragdoll: 0, ragdollSeed: 0, ragdollTime: 0, ragdollPitch: -Math.PI / 2, ragdollRoll: 0, verlet: null, idleTime: 0, look: null,
    punch: 0, punchSide: -1, guard: 0,
  };

  function schedule(res, day) {
    let s = schedules.get(res.id);
    if (!s || s.day !== day) { s = { day, acts: daySchedule(region, res, day), routes: [] }; schedules.set(res.id, s); }
    return s;
  }
  // Who already went in (or rode off) ahead of their timetable, say after running from a scare:
  // without this the next evaluate would put them back on the pavement where the clock says they
  // should be, and they would come out of the door and walk the last stretch again.
  const wentInside = new Map();
  let wentInsideDay = -1;
  function markInside(a) {
    if (wentInsideDay !== lastEvalDay) { wentInside.clear(); wentInsideDay = lastEvalDay; }
    wentInside.set(a.res.id, a.k);
  }
  function alreadyInside(id, day, k) {
    if (wentInsideDay !== day) return false;
    const kk = wentInside.get(id);
    return kk !== undefined && k <= kk;
  }

  function route(res, s, k) {
    if (s.routes[k] === undefined && k > 0 && (s.acts[k].bus || s.acts[k].place === s.acts[k - 1].place)) {
      // riding the bus, or going in through the door they stood at: no walk, they move on from where they stand
      const pl = s.acts[k].place;
      s.routes[k] = { pts: [{ x: pl.x, z: pl.z, cross: false, nodeId: -1 }], cum: [0], len: 0 };
    }
    if (s.routes[k] === undefined) s.routes[k] = k > 0 ? walkRoute(region, s.acts[k - 1].place, s.acts[k].place, res.off) : null;
    return s.routes[k];
  }

  /** PROP-007: Persist resident HP/state/mortality across stream cycles & days. */
  function saveResidentHealth(a, permanentDead = false) {
    const prev = residentHealth.get(a.res.id);
    const isDead = permanentDead || a.state === 'deceased' || a.state === 'dead' || (prev ? prev.permanentDead : false);
    const trauma = (prev ? prev.traumaScore : 0) + (100 - a.hp);
    residentHealth.set(a.res.id, {
      hp: a.hp,
      state: isDead ? (a.state === 'dead' ? 'dead' : 'deceased') : a.state,
      injuredDay: a.s ? a.s.day : 0,
      permanentDead: isDead,
      traumaScore: trauma,
      replacementGen: prev ? prev.replacementGen : 0,
    });
  }

  /** A06 / P01-P03 & PROP-022: Emit 3D PSX speech bubble + local-only (<= 35 m) bark event. */
  function emitBark(a, kind, force = false) {
    if (!force && a.barkCooldown > 0) return null;
    let pool = BARKS.greet_warm;
    let bubbleCat = 'greeting';
    let bubbleMood = 'greeting';
    if (kind === 'panic' || kind === 'near_miss') { pool = BARKS.panic; bubbleCat = 'near_miss'; bubbleMood = 'panic'; }
    else if (kind === 'flee') { pool = BARKS.panic; bubbleCat = 'flee'; bubbleMood = 'panic'; }
    else if (kind === 'annoyed') { pool = BARKS.annoyed; bubbleCat = 'near_miss'; bubbleMood = 'panic'; }
    else if (kind === 'confront') { pool = BARKS.confront; bubbleCat = 'near_miss'; bubbleMood = 'panic'; }
    else if (kind === 'cops') { pool = BARKS.cops; bubbleCat = 'call'; bubbleMood = 'call'; }
    else if (kind === 'driver_angry') { pool = BARKS.driver_angry; bubbleCat = 'near_miss'; bubbleMood = 'panic'; }
    else if (kind === 'driver_scared') { pool = BARKS.driver_scared; bubbleCat = 'flee'; bubbleMood = 'panic'; }
    else if (kind === 'jacked_angry') { pool = BARKS.jacked_angry; bubbleCat = 'near_miss'; bubbleMood = 'panic'; }
    else if (kind === 'jacked_scared') { pool = BARKS.jacked_scared; bubbleCat = 'flee'; bubbleMood = 'panic'; }
    else if (kind === 'officer') { pool = BARKS.officer; bubbleCat = 'arrest'; bubbleMood = 'panic'; } // "FREEZE! POLICE!", not a near-miss "LOOK OUT!!"
    else if (kind === 'robbed') { pool = BARKS.robbed; bubbleCat = 'robbed'; bubbleMood = 'panic'; }
    else if (kind === 'thief') { pool = BARKS.thief; bubbleCat = 'thief'; bubbleMood = 'panic'; }
    else if (kind === 'arrest') { pool = BARKS.arrest; bubbleCat = 'arrest'; bubbleMood = 'panic'; }
    else if (kind === 'thanks') { pool = BARKS.thanks; bubbleCat = 'thanks'; bubbleMood = 'greeting'; }
    else if (kind === 'chat') { pool = BARKS.chat; bubbleCat = 'chat'; bubbleMood = 'chat'; }
    else if (kind === 'witness' || kind === 'crash') { pool = BARKS.witness; bubbleCat = 'crash'; bubbleMood = 'panic'; }
    else if (kind === 'call') { pool = BARKS.witness; bubbleCat = 'call'; bubbleMood = 'call'; }
    else if (kind === 'hurt') { pool = BARKS.panic; bubbleCat = 'hurt'; bubbleMood = 'hurt'; }
    else if (kind === 'shop_enter') { pool = BARKS.greet_warm; bubbleCat = 'shop_enter'; bubbleMood = 'greeting'; }
    else if (kind === 'shop_exit') { pool = BARKS.greet_warm; bubbleCat = 'shop_exit'; bubbleMood = 'greeting'; }
    else if (kind === 'rain') { pool = BARKS.rain; bubbleCat = 'rain'; bubbleMood = 'chat'; }
    else if (kind === 'rain_heavy') { pool = BARKS.rain; bubbleCat = 'rain_heavy'; bubbleMood = 'chat'; }
    else if (kind === 'night' || kind === 'time_night') { pool = BARKS.night; bubbleCat = 'time_night'; bubbleMood = 'chat'; }
    else if (kind === 'morning' || kind === 'time_morning') { pool = BARKS.morning; bubbleCat = 'time_morning'; bubbleMood = 'greeting'; }
    else if (kind === 'midday' || kind === 'time_midday') { pool = BARKS.chat; bubbleCat = 'time_midday'; bubbleMood = 'chat'; }
    else if (kind === 'evening' || kind === 'time_evening') { pool = BARKS.greet_warm; bubbleCat = 'time_evening'; bubbleMood = 'greeting'; }
    else if (kind === 'encounter_busker') { pool = BARKS.greet_warm; bubbleCat = 'encounter_busker'; bubbleMood = 'greeting'; }
    else if (kind === 'encounter_phone') { pool = BARKS.greet_busy; bubbleCat = 'encounter_phone'; bubbleMood = 'call'; }
    else if (kind === 'encounter_breakdown') { pool = BARKS.annoyed; bubbleCat = 'encounter_breakdown'; bubbleMood = 'call'; }
    else if (kind === 'car_damage') { pool = BARKS.car_damage; bubbleCat = 'crash'; bubbleMood = 'panic'; }
    else if (kind === 'car_fast') { pool = BARKS.car_fast; bubbleCat = 'near_miss'; bubbleMood = 'panic'; }
    else if (kind === 'player_horn') { pool = BARKS.annoyed; bubbleCat = 'player_horn'; bubbleMood = 'panic'; }
    else if (kind === 'player_burnout_cheer') { pool = BARKS.car_fast; bubbleCat = 'player_burnout_cheer'; bubbleMood = 'greeting'; }
    else if (kind === 'player_burnout_cough') { pool = BARKS.annoyed; bubbleCat = 'player_burnout_cough'; bubbleMood = 'chat'; }
    else if (kind === 'player_smoking') { pool = BARKS.car_damage; bubbleCat = 'player_smoking'; bubbleMood = 'panic'; }
    else if (kind === 'greet') {
      bubbleCat = 'greeting'; bubbleMood = 'greeting';
      if (a.res.role === 'retiree') pool = BARKS.greet_retiree;
      else if (a.res.role === 'student') pool = BARKS.greet_student;
      else if (a.res.sociable < 0.40 || a.res.hurry > 0.72) pool = BARKS.greet_busy;
      else pool = BARKS.greet_warm;
    }
    const seed = a.res.id + Math.floor(simTime * 0.5);
    const idx = Math.floor(idHash(seed) * pool.length) % pool.length;
    let timeBubbleText = null;
    if (bubbleCat === 'time_morning' || bubbleCat === 'time_midday' || bubbleCat === 'time_evening' || bubbleCat === 'time_night') {
      timeBubbleText = pickTimeBubble(bubbleCat.slice(5), undefined, seed);
    }
    const text = timeBubbleText || pool[idx];
    a.barkCooldown = (kind === 'panic' || kind === 'flee' || kind === 'hurt') ? 2.6 : 5.2;

    // C06: Compute distance to player BEFORE spawning bubble so distant NPCs never starve the 12-slot pool
    const distToPlayer = hypot2(a.x - lastFocusX, a.z - lastFocusZ);
    if (npcBubbles && (force || distToPlayer <= 28.0)) {
      npcBubbles.spawn({
        ownerId: a.res.id,
        agent: a,
        text: timeBubbleText || undefined,
        category: bubbleCat,
        mood: bubbleMood,
        x: a.x,
        y: a.y,
        z: a.z,
        seed,
      });
    }

    const evt = { type: 'bark', kind, x: a.x, y: a.y + 1.85, z: a.z, text, residentId: a.res.id, role: a.res.role };
    // A06 / P03: Only emit HUD subtitle event if within 35 m or direct player interaction (no 150 m toast spam)
    if (force || distToPlayer <= HUD_TOAST_RADIUS) {
      events.push(evt);
    }
    if (opts.onBark) opts.onBark(evt);
    return evt;
  }

  /** E06: Start a 2-way turn-taking bilingual conversation between two nearby NPCs (< 22 m from player). */
  function startTwoWayConversation(a, b, topic = null) {
    if (!a || !b || a.gone || b.gone) return false;
    const midX = (a.x + b.x) * 0.5, midZ = (a.z + b.z) * 0.5;
    if (hypot2(midX - lastFocusX, midZ - lastFocusZ) >= 22.0) return false;
    const seed = a.res.id * 3 + b.res.id + Math.floor(simTime * 0.25);
    const [lineA, lineB] = pickConversationPair(seed, topic);
    if (npcBubbles) {
      npcBubbles.spawn({
        ownerId: a.res.id,
        agent: a,
        text: lineA,
        category: 'chat',
        mood: 'chat',
        x: a.x,
        y: a.y,
        z: a.z,
        duration: 2.6,
      });
    }
    const replyDelay = 1.6 + ((a.res.id + b.res.id) % 8) * 0.1; // 1.6 - 2.3 s
    b.pendingReplyText = lineB;
    b.pendingReplyT = replyDelay;
    b.pendingReplyFrom = a;
    a.barkCooldown = Math.max(a.barkCooldown, 5.2);
    b.barkCooldown = Math.max(b.barkCooldown, 5.2);
    // Turn both heads toward each other
    const angA = Math.atan2(-(b.x - a.x), -(b.z - a.z)) - a.yaw;
    a.headTargetYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(angA), Math.cos(angA))));
    a.headHoldT = Math.max(a.headHoldT, 3.2);
    const angB = Math.atan2(-(a.x - b.x), -(a.z - b.z)) - b.yaw;
    b.headTargetYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(angB), Math.cos(angB))));
    b.headHoldT = Math.max(b.headHoldT, 3.4);
    return true;
  }

  /** Nearest signalized intersection node within 24 m (legacy fallback only when waypoint lacks nodeId). */
  function nearSignalNode(x, z) {
    let best = -1, bd = 24;
    for (const id of signalNodes) {
      const n = roadNodes[id];
      if (!n) continue;
      const d = hypot2(n.x - x, n.z - z);
      if (d < bd) { bd = d; best = id; }
    }
    return best;
  }

  function releaseSeat(a) {
    if (a && a.seatKey) {
      if (occupiedSeats.get(a.seatKey) === a.res.id) occupiedSeats.delete(a.seatKey);
      a.seatKey = null;
    }
  }

  function isSpotClearOfPeople(sx, sz, selfId, minSpace = MIN_SEAT_SPACING) {
    const minD2 = minSpace * minSpace;
    for (const other of live.values()) {
      if (other.gone || other.res.id === selfId) continue;
      const dx = other.x - sx, dz = other.z - sz;
      if (dx * dx + dz * dz < minD2) return false;
    }
    return true;
  }

  /** A09 / P17: Claim an exclusive unoccupied bench/cafe seat slot (1 NPC per slot, >= 0.75 m spacing). */
  function claimSeat(res, place) {
    const slots = seatSlotsForPlace(place);
    if (slots.length > 0) {
      const pref = res.id % slots.length;
      for (let t = 0; t < slots.length; t++) {
        const sl = slots[(pref + t) % slots.length];
        const owner = occupiedSeats.get(sl.key);
        if ((owner == null || owner === res.id) && isSpotClearOfPeople(sl.x, sl.z, res.id, MIN_SEAT_SPACING)) {
          occupiedSeats.set(sl.key, res.id);
          return { x: sl.x, z: sl.z, yaw: sl.yaw, sit: sl.sit, key: sl.key };
        }
      }
      // All seat slots occupied -> pick a non-overlapping standing spot >= 0.75 m from others
      const y = place.face || 0, c = Math.cos(y), s = Math.sin(y);
      const offsets = place.spot === 'bench' ? [1.35, -1.35, 2.15, -2.15] : [1.15, -1.15, 1.95, -1.95];
      for (let k = 0; k < offsets.length; k++) {
        const off = offsets[(res.id + k) % offsets.length];
        const cx = place.spot === 'bench' ? (place.x + c * off + s * 0.68) : (place.x - c * 0.72 - s * off);
        const cz = place.spot === 'bench' ? (place.z + s * off - c * 0.68) : (place.z - s * 0.72 + c * off);
        if (isSpotClearOfPeople(cx, cz, res.id, MIN_SEAT_SPACING)) {
          return { x: cx, z: cz, yaw: place.spot === 'bench' ? (Math.PI - y) : Math.atan2(c, s), sit: 0, key: null };
        }
      }
      const fallbackOff = (res.id % 2 ? 1 : -1) * (1.8 + (res.id % 3) * 0.8);
      return { x: place.x + c * fallbackOff + s * 0.75, z: place.z + s * fallbackOff - c * 0.75, yaw: Math.PI - y, sit: 0, key: null };
    }
    const u = ((res.id * 0.37) % 1 - 0.5) * 3, y = place.face || 0;
    return { x: place.x + Math.cos(y) * u, z: place.z + Math.sin(y) * u, yaw: Math.PI - y + (((res.id * 0.71) % 1) - 0.5) * 0.8, sit: 0, key: null };
  }

  /** G05: Deterministically assign lightweight ambient micro-role to select idle NPCs near plazas/benches/sidewalks. */
  function assignEncounterRole(a, place) {
    a.encounterRole = null;
    if (!a || a.down > 0 || isLowProfile(a.state)) return;
    if (place && place.stay === 'inside') return;
    const h = idHash(a.res.id * 7 + 13);
    const standing = !a.seat || a.seat.sit < 0.5;
    if (standing) {
      if (h < 0.10 && currentTimePeriod !== 'night') a.encounterRole = 'busker';
      else if (h < 0.20) a.encounterRole = 'commuter_phone';
      else if (h < 0.28) a.encounterRole = 'breakdown_wait';
    } else if (h < 0.10) {
      a.encounterRole = 'commuter_phone';
    }
    if (a.encounterRole) {
      a.encounterOriginX = a.seat ? a.seat.x : a.x;
      a.encounterOriginZ = a.seat ? a.seat.z : a.z;
      a.encounterOriginYaw = a.seat ? a.seat.yaw : a.yaw;
      a.encounterCooldown = 3.0 + (a.res.id % 5) * 1.2;
    }
  }

  // gx/gz/gfx/gfz (the player and the camera's forward) let the spawn sweep turn a resident down
  // before the agent is built: most candidates it looks at once the street is full land too close
  // or out of the radius, and building and dropping a full agent for each was the second biggest
  // source of garbage while driving.
  function spawn(res, s, k, walked, healthRec = null, gx = NaN, gz = 0, gfx = 0, gfz = 0) {
    if (k === 0 || walked === Infinity) return null;
    const acts = s.acts, act = acts[k];
    const r = route(res, s, k);
    const d = walked * res.speed;
    const onRoute = !!(r && r.pts && r.pts.length >= 2 && r.len > 0.01 && d < r.len);
    let sx, sz, syaw, seat = null;
    if (onRoute) {
      const p = routeAt(r, d, _herePt);
      sx = p.x; sz = p.z;
      const q = r.pts[Math.min(p.i, r.pts.length - 1)] || p;
      syaw = Math.atan2(-(q.x - p.x), -(q.z - p.z)) || 0;
    } else {
      if (act.stay === 'inside') return null;
      seat = claimSeat(res, act.place);
      sx = seat.x; sz = seat.z; syaw = seat.yaw;
    }
    if (gx === gx) {
      const from = acts[k - 1].place;
      const justOut = onRoute && d < 1.2 && from && from.kind === 'door';
      const pd = hypot2(sx - gx, sz - gz);
      const inFront = ((sx - gx) * gfx + (sz - gz) * gfz) > -10;
      if (pd > LIVE || (filled && refillT <= 0 && !justOut && (pd < MIN_SPAWN_DIST || (pd < POP_IN && inFront)))) {
        if (seat && occupiedSeats.get(seat.key) === res.id) occupiedSeats.delete(seat.key);
        return null;
      }
    }
    const spawnGi = ground.getGroundInfo(sx, sz);
    if (isWater(spawnGi)) {
      if (seat && occupiedSeats.get(seat.key) === res.id) occupiedSeats.delete(seat.key);
      return null;
    }
    const spawnGy = spawnGi.height;
    const repGen = healthRec ? (healthRec.replacementGen || 0) : 0;
    const lookSeed = repGen > 0 ? (res.look + repGen * 9973) : res.look;
    // PROP-020: Couple lookFor to res.role
    const look = lookFor(lookSeed, res.role);
    const a = {
      res, s, k, look, _simAcc: 0,
      x: 0, z: 0, y: 0, yaw: 0, headYaw: 0, speed: 0,
      headTargetYaw: 0, headHoldT: 0, headLookCooldown: 1.5 + (res.id % 5) * 0.6,
      phase: (res.id * 1.7) % 6.28,
      mode: 'walk', dist: 0, route: null,
      sit: 0, sitT: 0,
      hp: healthRec ? healthRec.hp : 100,
      state: healthRec ? healthRec.state : 'normal',
      crawlTime: 0,
      down: 0, staggerT: 0, hitCooldown: 0, incapTime: 0,
      hitStamp: 0, crushAccum: 0,
      fallTime: 0, downYaw: 0, spinVel: 0, standBlend: 0,
      tumblePitch: 0, tumbleRoll: 0, tumblePitchVel: 0, tumbleRollVel: 0,
      targetPitch: -Math.PI / 2, targetRoll: 0,
      slopePitch: 0, slopeRoll: 0, slopeNx: 0, slopeNy: 1, slopeNz: 0, torsoGy: 0,
      vx: 0, vy: 0, vz: 0, airborne: false, inWater: false,
      reactDelay: 0,
      pendingThreat: null,
      threatType: '',
      alertness: 0,
      _threat: { active: false, type: '', x: 0, z: 0, dodgeVx: 0, dodgeVz: 0, panicDur: 0, fleeDur: 0, isDodge: false, urgent: false, witnessAction: '', witnessTarget: null, witnessDur: 0, drawPhone: false },
      startleT: 0, evadeT: 0, evadeVx: 0, evadeVz: 0,
      shoveCount: 0, shoveDecay: 0, shoveX: 0, shoveZ: 0, confrontT: 0, shoveBackCd: 0, copCallT: 0, officer: false, officerT: 0, officerLostT: 0, grabCd: 0,
      fightT: 0, punchT: 0, punchSide: -1, beatAfterKo: 0, grudgeT: 0, sideStepT: 0,
      panic: 0, dodge: 0, wait: 0, rainPose: 0, umbrellaBlend: 0,
      witnessState: '', witnessTarget: null, witnessT: 0, witnessCooldown: 0,
      witnessCallElapsed: 0, witnessCallSent: false,
      emergencyCalled: false, emergencyTimer: 55, lastHitByPlayer: false,
      barkCooldown: 0,
      gy: 0, gyT: 0, onRoad: false,
      seat: null, seatKey: null,
      fade: 1, fadeDir: 0, fadeDur: DOOR_FADE_SEC, ditherOut: false,
      doorStepT: 0, exitBuildingId: null,
      faceExpr: FACE_EXPR.NEUTRAL,
      fleeX: 0, fleeZ: 0, fleeT: 0, fleeSlideX: 0, fleeSlideZ: 0, fleeSlideT: 0,
      chatPartner: null, chatT: 0, chatCooldown: 4 + (res.id % 9) * 1.4,
      pendingReplyText: null, pendingReplyT: 0, pendingReplyFrom: null,
      benchChatCooldown: 5 + (res.id % 7) * 1.6,
      shopVisit: null, shopVisitCooldown: 8 + (res.id % 11) * 2.0,
      timeBarkCooldown: 8 + (res.id % 13) * 1.6,
      encounterRole: null,
      encounterCooldown: 4 + (res.id % 7) * 1.4,
      encounterOriginX: 0, encounterOriginZ: 0, encounterOriginYaw: 0,
      playerReactCooldown: 0,
      phoneT: 0, phoneCooldown: 8 + (res.id % 11) * 1.8,
      pairPartner: null, pairT: 0, persistentPair: false,
      _pushed: false,
      crawlGoalX: 0, crawlGoalZ: 0, crawlGoalT: 0, hasCrawlGoal: false,
      emsDispatched: false,
      sitting: false,
      busWait: false,
      ragdollActive: false,
      rainShelterTried: false,
      panicHopEmitted: false,
      _localMats: null,
      _fkFrame: -1,
      _verletPose: null,
      // Fields set later in the agent's life. Declaring them here keeps every agent on one hidden
      // class: adding them on the fly pushed about a third of the crowd into slow dictionary mode,
      // where every number written allocated memory.
      escT: 0, escX: 0, escZ: 0, escSrcX: NaN, escSrcZ: NaN,
      restLeft: false, gone: false, isDriver: false, jacked: false, carless: false, dazedT: 0,
      driverBangs: 0, punchCount: 0, stuckT: 0, stuckAX: 0.5, stuckAZ: 0.5, unstickN: 0,
      // street crime: 1 going for the victim, 2 running off with the bag, 3 stopped (caught or knocked down)
      thiefPhase: 0, thiefT: 0, thiefVictim: null, thiefDirX: 0, thiefDirZ: 0, arrestT: 0, robbedBy: null, chaseTarget: null,
    };
    a.x = sx; a.z = sz; a.yaw = syaw;
    if (onRoute) {
      a.route = r; a.dist = d;
    } else {
      a.mode = 'rest';
      a.seat = seat;
      a.seatKey = seat.key;
      a.sit = seat.sit;
      assignEncounterRole(a, act.place);
    }
    a.gy = spawnGy;
    a.y = a.gy;
    return a;
  }

  /** Every so often: who should be out near the player now, and who is gone. */
  function spawnSweep(px, pz, minute, camFx, camFz, maxMs) {
    if (evalCursor < 0) return;
    const day = Math.floor(minute / DAY), m = minute - day * DAY;
    let budget = evalBudget;
    const t0 = maxMs === Infinity ? 0 : performance.now();
    let n = 0;
    for (; evalCursor < candidates.length; evalCursor++) {
      if (maxMs !== Infinity && ++n > 24 && (n & 7) === 0 && performance.now() - t0 > maxMs) { evalBudget = budget; return; }
      const res = candidates[evalCursor];
      if (live.has(res.id)) continue;
      // PROP-007: Check persistent residentHealth ledger
      let rec = residentHealth.get(res.id) || null;
      if (rec) {
        if (rec.permanentDead) {
          if (rec.injuredDay === day) continue;
          // Future day: replace deceased resident with a new procedural citizen (never resurrect same body)
          rec = {
            hp: 100,
            state: 'normal',
            injuredDay: day,
            permanentDead: false,
            traumaScore: 0,
            replacementGen: (rec.replacementGen || 0) + 1,
          };
          residentHealth.set(res.id, rec);
        } else if (isProneImmobile(rec.state) && rec.injuredDay === day) {
          continue;
        }
      }
      if (live.size >= MAX_LIVE) break;
      if (currentTimePeriod === 'night' && live.size >= 24 && (res.id % 3) !== 0) continue;
      if (budget <= 0) break;
      const known = schedules.get(res.id);
      if (!known || known.day !== day) budget -= 1;
      const s = schedule(res, day);
      const st = stateAt(s.acts, m);
      if (st.k === 0 || st.walked === Infinity) continue;
      if (alreadyInside(res.id, day, st.k)) continue;
      const from = s.acts[st.k - 1].place, to = s.acts[st.k].place;
      if (distToSeg(px, pz, from.x, from.z, to.x, to.z) > LIVE + 60) continue;
      if (s.routes[st.k] === undefined) budget -= 2;
      const a = spawn(res, s, st.k, st.walked, rec, px, pz, camFx, camFz);
      if (!a) continue;
      const d = hypot2(a.x - px, a.z - pz);
      if (d > LIVE) { releaseSeat(a); continue; }
      const justOut = a.mode === 'walk' && a.dist < 1.2 && from && from.kind === 'door';
      const inFront = ((a.x - px) * camFx + (a.z - pz) * camFz) > -10;
      if (filled && refillT <= 0 && !justOut && (d < MIN_SPAWN_DIST || (d < POP_IN && inFront))) { releaseSeat(a); continue; }
      if (filled && refillT <= 0 && justOut) {
        const door = from.door;
        let nx = 0, nz = 0;
        if (door && Number.isFinite(door.nx) && Number.isFinite(door.nz)) {
          nx = door.nx; nz = door.nz;
        } else {
          nx = -Math.sin(a.yaw); nz = -Math.cos(a.yaw);
        }
        const recX = a.x - nx * 0.8, recZ = a.z - nz * 0.8;
        const giRec = ground.getGroundInfo(recX, recZ);
        if (!isWater(giRec)) {
          a.x = recX; a.z = recZ; a.gy = giRec.height; a.y = a.gy;
        }
        a.fade = 0.02; a.fadeDir = 1; a.fadeDur = DOOR_FADE_SEC; a.doorStepT = 0.45;
        // PROP-019: Selective OBB filter — ignore only the origin building during doorway step-out
        a.exitBuildingId = (door && door.building) ? (door.building.id != null ? door.building.id : door.building) : null;
        if (door && door.use === 'shop' && (res.id % 3 === 0)) {
          emitBark(a, 'shop_exit');
        }
      }
      live.set(res.id, a);
    }
    evalCursor = -1;
    evalBudget = budget;
  }

  function evaluate(px, pz, minute, camFx, camFz) {
    lastCamFx = camFx || 0; lastCamFz = camFz || 0;
    lastEvalPX = px; lastEvalPZ = pz;
    if (!candAt || hypot2(px - candAt.x, pz - candAt.z) > 60) {
      // Sort by squared distance computed once per resident, not twice per comparison.
      const near = residentsNear(region, px, pz, HOME_RADIUS, homes);
      const keyed = new Array(near.length);
      for (let i = 0; i < near.length; i++) {
        const dx = near[i].home.x - px, dz = near[i].home.z - pz;
        keyed[i] = { d: dx * dx + dz * dz, r: near[i] };
      }
      keyed.sort((p, q) => p.d - q.d);
      for (let i = 0; i < keyed.length; i++) near[i] = keyed[i].r;
      candidates = near;
      candAt = { x: px, z: pz };
    }
    const day = Math.floor(minute / DAY);
    lastEvalDay = day;
    // The spawn sweep over every nearby resident used to run in one go every 0.5 s and cost
    // 20-90 ms on that frame; once the street is filled it is spread over the next frames.
    evalBudget = filled && refillT <= 0 ? 120 : 3000;
    evalCursor = 0;
    spawnSweep(px, pz, minute, camFx, camFz, refillT > 0 ? REFILL_MS : filled ? SWEEP_MS : Infinity);
    for (const [id, a] of live) {
      const dx = a.x - px, dz = a.z - pz;
      const dist = hypot2(dx, dz);
      const camDot = dist > 0.01 ? ((dx * camFx + dz * camFz) / dist) : 1;
      if (isProneImmobile(a.state)) {
        // A08: Extend scene persistence while EMS is dispatched (180 s fallback when far away)
        const emsActive = a.emsDispatched || a.emergencyCalled;
        const canRecycle = emsActive
          ? (a.incapTime >= EMS_PERSIST_FALLBACK_SEC && (dist > 65 || camDot < -0.1))
          : ((camDot < -0.2 && dist > 65) || dist > INCAP_RECYCLE + 25);
        if (canRecycle && !a.ditherOut) {
          saveResidentHealth(a, a.state === 'deceased');
          a.ditherOut = true;
          a.fadeDir = -1;
          a.fadeDur = CORPSE_FADE_SEC;
        }
        continue;
      }
      if (dist > LIVE + 25) {
        // PROP-007: Persist injured/crawling HP & state when streaming out
        if (a.hp < 100 || a.state !== 'normal') saveResidentHealth(a, false);
        breakSocial(a);
        releaseSeat(a);
        live.delete(id);
      }
    }
    filled = true;
  }

  /** Is a car about to cross this stretch of road? */
  function roadBusy(x, z, cars) {
    if (!cars) return false;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const dx = x - c.x, dz = z - c.z, d = hypot2(dx, dz);
      const v = hypot2(c.vx, c.vz);
      if (d < 5.0 && v > 0.5) return true;
      if (d > 24 || v < 2) continue;
      if ((dx * c.vx + dz * c.vz) / (d * v) > 0.52) return true;
    }
    return false;
  }

  /**
   * PROP-023 & PROP-024: Explicit crosswalk nodeId lookup + pre-crossing clearance margin so slow
   * pedestrians never step off the curb when the signal is about to flip green for traffic.
   */
  function signalForbidsCrossing(prevPt, nextPt, pedSpeed = 1.0, totalWidthOverride = 0) {
    if (!prevPt || !nextPt) return false;
    let nodeId = -1;
    if (nextPt.nodeId !== undefined && nextPt.nodeId >= 0) {
      nodeId = nextPt.nodeId;
    } else if (prevPt.nodeId !== undefined && prevPt.nodeId >= 0) {
      nodeId = prevPt.nodeId;
    } else {
      const mx = (prevPt.x + nextPt.x) * 0.5, mz = (prevPt.z + nextPt.z) * 0.5;
      nodeId = nearSignalNode(mx, mz);
    }
    if (nodeId < 0 || !signalNodes.has(nodeId)) return false;
    const cdx = nextPt.x - prevPt.x, cdz = nextPt.z - prevPt.z;
    const sigTime = extSignalTime != null ? extSignalTime : simTime;
    const carPhase = signalPhase(nodeId, sigTime, -cdz, cdx);
    if (carPhase !== 'red') return true;
    // PROP-024: Pre-crossing clearance margin across full crossing width
    const crossWidth = totalWidthOverride > 0 ? totalWidthOverride : hypot2(cdx, cdz);
    const remRed = remainingRedSec(nodeId, sigTime, -cdz, cdx);
    const needed = crossWidth / (Math.max(0.55, pedSpeed) * 1.35) + 1.5;
    return remRed < needed;
  }

  /** PROP-024: True if pedestrian is currently on a crosswalk whose traffic signal just turned green/yellow. */
  function crosswalkSignalActiveForCars(prevPt, nextPt) {
    if (!prevPt || !nextPt) return false;
    const nodeId = nextPt.nodeId !== undefined ? nextPt.nodeId : -1;
    if (nodeId < 0 || !signalNodes.has(nodeId)) return false;
    const cdx = nextPt.x - prevPt.x, cdz = nextPt.z - prevPt.z;
    const sigTime = extSignalTime != null ? extSignalTime : simTime;
    return signalPhase(nodeId, sigTime, -cdz, cdx) !== 'red';
  }

  /**
   * PROP-013: 2D segment-vs-building-OBB line-of-sight check (zero-alloc).
   * Returns true if unobstructed by building OBBs between (x0,z0) and (x1,z1).
   */
  function hasLineOfSight(x0, z0, x1, z1) {
    const sdx = x1 - x0, sdz = z1 - z0;
    const segLen = hypot2(sdx, sdz);
    if (segLen < 1.2) return true;
    const steps = segLen > 12 ? 3 : 1;
    const pad = 0.08;
    for (let s = 1; s <= steps; s++) {
      const f = s / (steps + 1);
      const list = obstacles.near(x0 + sdx * f, z0 + sdz * f);
      if (!list) continue;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (!o.isObb || !o.isBuilding) continue;
        const ox = (x0 - o.x) * o.co - (z0 - o.z) * o.si;
        const oz = (x0 - o.x) * o.si + (z0 - o.z) * o.co;
        const lx = sdx * o.co - sdz * o.si;
        const lz = sdx * o.si + sdz * o.co;
        const hx = o.hx + pad, hz = o.hz + pad;
        let tMin = 0, tMax = 1;
        if (Math.abs(lx) < 1e-8) {
          if (ox < -hx || ox > hx) continue;
        } else {
          let t1 = (-hx - ox) / lx, t2 = (hx - ox) / lx;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        if (Math.abs(lz) < 1e-8) {
          if (oz < -hz || oz > hz) continue;
        } else {
          let t1 = (-hz - oz) / lz, t2 = (hz - oz) / lz;
          if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
          if (t1 > tMin) tMin = t1;
          if (t2 < tMax) tMax = t2;
          if (tMin > tMax) continue;
        }
        if (tMin <= tMax && tMax >= 0 && tMin <= 1) return false;
      }
    }
    return true;
  }

  /**
   * PROP-017: Bilateral clearance probe at (a.x ± sx*1.4, a.z ± sz*1.4) against OBBs, obstacles & water.
   * Returns preferred side (+1 / -1), inverted side if blocked, or 0 if both sides are blocked.
   */
  function isPointClearForDodge(px, pz) {
    const gi = ground.getGroundInfo(px, pz);
    if (isWater(gi) || gi.height <= 0.05) return false;
    const list = obstacles.near(px, pz);
    if (!list) return true;
    const pad = R + 0.25;
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      const dx = px - o.x, dz = pz - o.z;
      if (o.isObb) {
        const lx = dx * o.co - dz * o.si, lz = dx * o.si + dz * o.co;
        if (Math.abs(lx) < o.hx + pad && Math.abs(lz) < o.hz + pad) return false;
      } else {
        const rr = o.r + pad;
        if (dx * dx + dz * dz < rr * rr) return false;
      }
    }
    return true;
  }

  function pickSafeDodgeSide(a, sx, sz, prefSide) {
    const pSign = prefSide >= 0 ? 1 : -1;
    if (isPointClearForDodge(a.x + sx * pSign * 1.4, a.z + sz * pSign * 1.4)) return pSign;
    if (isPointClearForDodge(a.x - sx * pSign * 1.4, a.z - sz * pSign * 1.4)) return -pSign;
    return 0;
  }

  function breakSocial(a) {
    if (a.chatPartner) {
      if (a.chatPartner.chatPartner === a) {
        a.chatPartner.chatPartner = null;
        a.chatPartner.chatT = 0;
        a.chatPartner.chatCooldown = Math.max(a.chatPartner.chatCooldown, 5);
      }
      a.chatPartner = null;
      a.chatT = 0;
    }
    a.pendingReplyText = null;
    a.pendingReplyT = 0;
    a.pendingReplyFrom = null;
    a.phoneT = 0;
    if (!a.persistentPair) {
      a.pairPartner = null;
      a.pairT = 0;
    }
  }

  /** Swept segment (prev -> curr vehicle pos) vs pedestrian capsule OBB check (zero-alloc). */
  function sweptCarHit(a, c, dt, out) {
    const segX = c.vx * dt, segZ = c.vz * dt;
    const segLen2 = segX * segX + segZ * segZ;
    let hitX = c.x, hitZ = c.z;
    if (segLen2 > 0.04) {
      const p0x = c.x - segX, p0z = c.z - segZ;
      const tSeg = Math.max(0, Math.min(1, ((a.x - p0x) * segX + (a.z - p0z) * segZ) / segLen2));
      hitX = p0x + segX * tSeg;
      hitZ = p0z + segZ * tSeg;
    }
    const dx = a.x - hitX, dz = a.z - hitZ;
    const co = Math.cos(c.yaw), si = Math.sin(c.yaw);
    const lx = dx * co - dz * si, lz = dx * si + dz * co;
    out.hit = Math.abs(lx) < c.hw + R && Math.abs(lz) < c.hl + R;
    out.hitX = hitX; out.hitZ = hitZ;
    out.dx = dx; out.dz = dz;
    out.lx = lx; out.lz = lz;
    out.co = co; out.si = si;
    return out.hit;
  }

  function isWater(gi) {
    return !!gi && (gi.surface === 'water' || gi.height < WATER_LIMIT);
  }

  const _shoreOut = { x: 0, z: 0, blocked: false, tangX: 0, tangZ: 0 };
  function constrainShoreline(a, prevX, prevZ, candX, candZ, dirX, dirZ, stepDist) {
    const giCand = giLite(candX, candZ);
    if (!isWater(giCand) && giCand.height >= WATER_DRY_FLOOR) {
      _shoreOut.x = candX;
      _shoreOut.z = candZ;
      _shoreOut.blocked = false;
      return _shoreOut;
    }
    const hxP = giLite(prevX + WATER_GRAD_EPS, prevZ).height;
    const hxM = giLite(prevX - WATER_GRAD_EPS, prevZ).height;
    const hzP = giLite(prevX, prevZ + WATER_GRAD_EPS).height;
    const hzM = giLite(prevX, prevZ - WATER_GRAD_EPS).height;
    let nx = hxP - hxM;
    let nz = hzP - hzM;
    let nl = hypot2(nx, nz);
    if (nl > 1e-4) {
      nx /= nl; nz /= nl;
    } else {
      const rx = prevX - candX, rz = prevZ - candZ, rl = hypot2(rx, rz) || 1;
      nx = rx / rl; nz = rz / rl;
    }
    let t1x = -nz, t1z = nx;
    const dotT = dirX * t1x + dirZ * t1z;
    const sign = Math.abs(dotT) > 0.1 ? (dotT >= 0 ? 1 : -1) : (a.res.id % 2 ? 1 : -1);
    const tangX = t1x * sign;
    const tangZ = t1z * sign;
    const dist = Math.max(0.05, stepDist || hypot2(candX - prevX, candZ - prevZ));
    let outX = prevX + tangX * dist;
    let outZ = prevZ + tangZ * dist;
    const giTang = giLite(outX, outZ);
    if (isWater(giTang) || giTang.height < WATER_DRY_FLOOR) {
      const push = Math.max(dist, 0.35);
      const inX = prevX + nx * push;
      const inZ = prevZ + nz * push;
      const giIn = giLite(inX, inZ);
      if (!isWater(giIn) && giIn.height >= WATER_DRY_FLOOR) {
        outX = inX; outZ = inZ;
      } else {
        const giPrev = giLite(prevX, prevZ);
        if (!isWater(giPrev) && giPrev.height >= WATER_DRY_FLOOR) {
          outX = prevX; outZ = prevZ;
        } else {
          outX = prevX + nx * 0.6;
          outZ = prevZ + nz * 0.6;
        }
      }
    }
    _shoreOut.x = outX;
    _shoreOut.z = outZ;
    _shoreOut.blocked = true;
    _shoreOut.tangX = tangX;
    _shoreOut.tangZ = tangZ;
    return _shoreOut;
  }

  function updateFallenSlope(a) {
    const eps = 0.45;
    const sy = Math.sin(a.downYaw), cy = Math.cos(a.downYaw);
    const hMid = giLite(a.x, a.z).height;
    const hHead = giLite(a.x + sy * 0.75, a.z + cy * 0.75).height;
    const hFoot = giLite(a.x - sy * 0.75, a.z - cy * 0.75).height;
    const hxM = giLite(a.x - eps, a.z).height;
    const hxP = giLite(a.x + eps, a.z).height;
    const hzM = giLite(a.x, a.z - eps).height;
    const hzP = giLite(a.x, a.z + eps).height;
    const nx = hxM - hxP;
    const ny = 2 * eps;
    const nz = hzM - hzP;
    const nl = Math.hypot(nx, ny, nz) || 1;
    a.slopeNx = nx / nl;
    a.slopeNy = ny / nl;
    a.slopeNz = nz / nl;
    a.gy = hMid;
    a.torsoGy = Math.max(hMid, (hHead + hFoot) * 0.5);
    a.slopePitch = Math.atan2(hHead - hFoot, 1.5);
    a.slopeRoll = 0;
  }

  /** A07 / P04 & PROP-016: Queue threat with human reaction latency (0.25-0.65 s) & startled freeze before action/phone-draw. */
  function queueThreat(a, type, tx, tz, delaySec, dodgeVx, dodgeVz, panicDur, fleeDur, isDodge, witnessAction = '', witnessTarget = null, witnessDur = 0, drawPhone = false) {
    const th = a._threat;
    if (th.active && th.isDodge && !isDodge) return;
    if (th.active && isDodge && !th.isDodge) {
      delaySec = Math.min(a.reactDelay, Math.max(0.18, delaySec * 0.65));
    } else if (th.active && delaySec >= a.reactDelay) {
      return;
    }
    th.active = true;
    th.type = type;
    th.x = tx;
    th.z = tz;
    th.dodgeVx = dodgeVx;
    th.dodgeVz = dodgeVz;
    th.panicDur = panicDur;
    th.fleeDur = fleeDur;
    th.isDodge = !!isDodge;
    th.urgent = false;
    th.witnessAction = witnessAction || '';
    th.witnessTarget = witnessTarget || null;
    th.witnessDur = witnessDur || 0;
    th.drawPhone = !!drawPhone;
    a.pendingThreat = th;
    a.threatType = type;
    a.reactDelay = Math.max(0.15, delaySec);
    // Enter visible startled freeze + head turn toward threat BEFORE sprinting or drawing phone
    const ang = Math.atan2(-(tx - a.x), -(tz - a.z)) - a.yaw;
    a.headTargetYaw = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, Math.atan2(Math.sin(ang), Math.cos(ang))));
    a.headHoldT = Math.max(a.headHoldT, a.reactDelay + 0.55);
  }

  /** Execute a queued threat reaction once human reaction latency (startled phase) expires. */
  function commitThreat(a) {
    const th = a._threat;
    if (!th.active) return;
    const witnessAction = th.witnessAction;
    const witnessTarget = th.witnessTarget;
    const witnessDur = th.witnessDur;
    const drawPhone = th.drawPhone;
    th.active = false;
    th.witnessAction = '';
    th.witnessTarget = null;
    th.witnessDur = 0;
    th.drawPhone = false;
    a.pendingThreat = null;
    a.alertness = Math.min(1, a.alertness + 0.55);
    breakSocial(a);
    a.witnessState = '';
    a.witnessTarget = null;
    a.witnessT = 0;
    if (a.mode === 'rest') { releaseSeat(a); a.restLeft = true; }

    // Delayed witness / phone-draw commit (never 0ms psychic phone-draw)
    if (witnessAction) {
      a.witnessState = witnessAction;
      a.witnessTarget = witnessTarget;
      a.witnessT = witnessDur > 0 ? witnessDur : 5.0;
      a.witnessCallElapsed = 0;
      a.witnessCallSent = false;
      if (drawPhone) a.phoneT = Math.max(a.phoneT, a.witnessT);
      emitBark(a, witnessAction === 'call_help' ? 'call' : 'witness');
      return;
    }

    if (th.isDodge && a.down <= 0 && a.evadeT <= 0) {
      // a car about to hit them gets a reflex jump, not a long freeze first
      a.startleT = th.urgent ? 0.03 : (a.startleT > 0 ? Math.min(a.startleT, 0.06) : (0.12 + (a.res.id % 4) * 0.02));
      a.evadeT = 0.45 + (a.res.id % 5) * 0.05;
      a.evadeVx = th.dodgeVx;
      a.evadeVz = th.dodgeVz;
      a.dodge = a.startleT + a.evadeT;
      a.panic = Math.max(a.panic, th.panicDur);
      const ang = Math.atan2(-(th.x - a.x), -(th.z - a.z)) - a.yaw;
      a.headTargetYaw = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, Math.atan2(Math.sin(ang), Math.cos(ang))));
      a.headHoldT = 0.6;
      emitBark(a, th.type === 'horn' ? 'annoyed' : 'near_miss');
    } else {
      a.panic = Math.max(a.panic, th.panicDur);
      if (th.fleeDur > 0) {
        a.fleeX = th.x;
        a.fleeZ = th.z;
        a.fleeT = Math.max(a.fleeT, th.fleeDur);
      }
      if (th.type === 'horn') emitBark(a, 'annoyed');
      else if (th.type === 'crash') emitBark(a, 'crash');
      else if (th.fleeDur > 0) emitBark(a, 'flee');
      else if (th.type === 'car') emitBark(a, 'near_miss');
    }
  }

  /** PROP-011: Apply 3-tier speed-proportional vehicle impact + impact-vector prone/supine/lateral pose. */
  let meleeCallCd = 0;
  /** A punch from the player lands on a. Returns what happened, for the wanted level. */
  function applyMeleeHit(a, fx, fz, dmg, heavy, px, pz) {
    breakSocial(a);
    releaseSeat(a);
    a._threat.active = false;
    a.pendingThreat = null;
    a.witnessState = ''; a.witnessTarget = null;
    a.startleT = 0; a.evadeT = 0; a.dodge = 0;
    a.restLeft = true;
    a.hitCooldown = 0.2;
    a.hitStamp = (a.hitStamp || 0) + 1;
    a.lastHitByPlayer = true;
    a.phoneT = 0;
    const wasOut = isProneImmobile(a.state);
    const wasDown = wasOut || a.down > 0;
    const faceDot = -Math.sin(a.yaw) * fx - Math.cos(a.yaw) * fz; // > 0: hit from behind
    a.downYaw = Math.atan2(fx, fz);
    a.targetPitch = faceDot > 0 ? Math.PI / 2 : -Math.PI / 2;
    a.targetRoll = 0;
    if (wasOut) {
      // kicking someone who is already out cold: a few of these and they do not get up again
      a.beatAfterKo = (a.beatAfterKo || 0) + 1;
      if (a.beatAfterKo >= 4 && a.state !== 'deceased' && a.state !== 'dead') {
        a.state = 'deceased';
        saveResidentHealth(a, true);
        emitPanicPulse(a.x, a.z, 1.0, 0, 5.5);
        return { ko: true, killed: true };
      }
      return { ko: true, killed: false };
    }
    a.hp = Math.max(0, a.hp - dmg * (wasDown ? 1.3 : 1));
    if (a.hp <= 0) {
      a.state = 'unconscious';
      saveResidentHealth(a, false);
      a.down = Infinity;
      a.staggerT = 0; a.fallTime = 0; a.incapTime = 0;
      a.vx = fx * 2.0; a.vz = fz * 2.0; a.vy = 1.6;
      a.y = Math.max(a.y, a.gy + 0.08);
      a.airborne = true;
      a.spinVel = 0; a.tumblePitchVel = (faceDot > 0 ? 1 : -1) * 4.5; a.tumbleRollVel = 0;
      a.panic = 0; a.fightT = 0; a.confrontT = 0; a.fleeT = 0; a.grudgeT = 0;
      emitBark(a, 'hurt', false);
      return { ko: true, killed: false };
    }
    if (heavy || a.hp < 30 || wasDown) {
      // knocked off their feet, back up in a couple of seconds
      a.state = 'stagger';
      a.staggerT = 0;
      a.fallTime = 0;
      a.down = 2.2 + (heavy ? 0.6 : 0);
      a.vx = fx * 2.6; a.vz = fz * 2.6; a.vy = 1.5;
      a.y = Math.max(a.y, a.gy + 0.06);
      a.airborne = true;
      a.spinVel = (a.res.id % 2 ? 1 : -1) * 1.2;
      a.tumblePitchVel = (faceDot > 0 ? 1 : -1) * 3.4;
      a.tumbleRollVel = 0;
    } else {
      a.state = 'stagger';
      a.staggerT = 0.45;
      a.vx = fx * 2.0; a.vz = fz * 2.0;
    }
    emitBark(a, 'hurt', false);
    if (a.officer) {
      // an officer who is hit keeps after the player and makes the arrest
      a.officerT = Math.max(a.officerT, 40);
      a.officerLostT = 0;
      return { ko: false, killed: false };
    }
    const temper = a.res.personality ? a.res.personality.temper : 0.5;
    const courage = a.res.personality ? a.res.personality.courage : (a.res.bravery != null ? a.res.bravery : 0.5);
    if (a.fightT > 0 || (temper > 0.55 && courage > 0.5 && a.hp > 45)) {
      // a hothead fights back
      a.fightT = Math.max(a.fightT, 10);
      a.confrontT = Math.max(a.confrontT, 10);
      a.grudgeT = 25;
      a.shoveBackCd = Math.max(a.shoveBackCd, a.down > 0 ? a.down + 0.4 : 0.6);
      a.panic = 0; a.fleeT = 0;
      if (a.down <= 0) emitBark(a, 'confront', true);
    } else {
      // anyone else runs, and calls the police once out of reach
      a.fightT = 0; a.confrontT = 0;
      a.panic = Math.max(a.panic, 6);
      a.fleeX = px; a.fleeZ = pz;
      a.fleeT = Math.max(a.fleeT, 6);
      a.shoveX = px; a.shoveZ = pz;
      if (a.copCallT <= 0 && meleeCallCd <= 0) { a.copCallT = 4 + (a.res.id % 5) * 0.4; meleeCallCd = 12; }
      emitBark(a, 'flee', true);
    }
    return { ko: false, killed: false };
  }

  function applyCarImpact(a, c, dx, dz, v) {
    const dl = hypot2(dx, dz) || 1;
    const sideSign = a.res.id % 2 ? 1 : -1;
    breakSocial(a);
    releaseSeat(a);
    a._threat.active = false;
    a.pendingThreat = null;
    a.witnessState = '';
    a.witnessTarget = null;
    a.startleT = 0; a.evadeT = 0; a.dodge = 0;
    a.restLeft = true;
    a.fade = 1; a.fadeDir = 0; a.ditherOut = false;
    a.hitCooldown = 0.25;
    a.hitStamp = (a.hitStamp || 0) + 1;
    a.lastHitByPlayer = !!c.player;
    a.downYaw = Math.atan2(c.vx, c.vz);

    // PROP-011: Impact-vector resting orientation (prone / supine / lateral)
    const spd = hypot2(c.vx, c.vz) || 1;
    const dot = (-Math.sin(a.yaw) * c.vx - Math.cos(a.yaw) * c.vz) / spd;
    if (dot > 0.25) {
      a.targetPitch = Math.PI / 2; // hit from behind -> face-down (prone)
      a.targetRoll = 0;
    } else if (dot < -0.25) {
      a.targetPitch = -Math.PI / 2; // hit from front -> face-up (supine)
      a.targetRoll = 0;
    } else {
      a.targetPitch = (dot >= 0 ? 1 : -1) * (Math.PI / 2);
      a.targetRoll = sideSign * 0.42; // side impact -> lateral/fetal resting pose
    }

    const clampHoriz = (vx, vz, maxSpd) => {
      const s = hypot2(vx, vz);
      if (s > maxSpd) { const k = maxSpd / s; return [vx * k, vz * k]; }
      return [vx, vz];
    };

    // GTA-like: around 40 km/h they go down and get back up hurt, from ~55 km/h they stay down
    const dmg = v > 15
      ? Math.round(65 + (v - 15) * 6.5)
      : v > 4.5
        ? Math.round(25 + (v - 4.5) * 3.4)
        : Math.round(10 + Math.max(0, v - 1.8) * 4.0);

    a.hp = Math.max(0, a.hp - dmg);

    if (dmg >= 65 || a.hp <= 0 || (a.down > 0 && v > 8.0)) {
      a.hp = 0;
      a.state = (v > 18 || dmg >= 85) ? 'deceased' : 'unconscious';
      saveResidentHealth(a, a.state === 'deceased');
      a.down = Infinity;
      a.staggerT = 0;
      a.fallTime = 0;
      a.incapTime = 0;
      a.vy = Math.min(8.5, 2.2 + v * 0.24);
      const [hvx, hvz] = clampHoriz(
        c.vx * 0.72 + (dx / dl) * (1.8 + Math.min(3.8, v * 0.14)),
        c.vz * 0.72 + (dz / dl) * (1.8 + Math.min(3.8, v * 0.14)),
        14.0
      );
      a.vx = hvx; a.vz = hvz;
      a.y = Math.max(a.y, a.gy + 0.14);
      a.airborne = true;
      a.spinVel = sideSign * Math.min(6.5, 1.8 + v * 0.18);
      a.tumblePitchVel = (a.targetPitch >= 0 ? 1 : -1) * Math.min(9.5, 4.0 + v * 0.22);
      a.tumbleRollVel = sideSign * Math.min(6.5, 2.0 + v * 0.15);
      a.panic = 0;
    } else if (dmg >= 25 || a.down > 0) {
      a.staggerT = 0;
      a.fallTime = a.down > 0 ? Math.min(a.fallTime, 0.1) : 0;
      a.state = 'stagger';
      a.down = 2.6 + Math.max(0, v - 4.5) * 0.22;
      a.vy = Math.min(4.0, 1.0 + v * 0.20);
      const [hvx, hvz] = clampHoriz(
        c.vx * 0.58 + (dx / dl) * 1.5,
        c.vz * 0.58 + (dz / dl) * 1.5,
        9.5
      );
      a.vx = hvx; a.vz = hvz;
      a.y = Math.max(a.y, a.gy + 0.08);
      a.airborne = true;
      a.spinVel = sideSign * Math.min(4.5, 1.2 + v * 0.12);
      a.tumblePitchVel = (a.targetPitch >= 0 ? 1 : -1) * (3.2 + v * 0.16);
      a.tumbleRollVel = sideSign * (1.3 + v * 0.10);
      a.panic = 0;
    } else {
      a.state = 'stagger';
      a.staggerT = 0.80;
      a.vx = c.vx * 0.42 + (dx / dl) * 2.4;
      a.vz = c.vz * 0.42 + (dz / dl) * 2.4;
      const bravery = a.res.bravery != null ? a.res.bravery : 0.5;
      if (bravery > 0.72 && v < 3.5) {
        a.witnessState = 'heckle';
        a.witnessT = 2.4;
        a.panic = 0;
        emitBark(a, 'annoyed', true);
      } else {
        a.panic = Math.max(a.panic, 3.8);
        a.fleeX = c.x; a.fleeZ = c.z;
        a.fleeT = Math.max(a.fleeT, 2.2);
        emitBark(a, 'panic');
      }
    }
    const tier = isProneImmobile(a.state) ? 'heavy' : (a.down > 0 ? 'medium' : 'light');
    recordOffendingVehicle(c);
    emitBark(a, 'hurt', false);
    emitPanicPulse(a.x, a.z, tier === 'heavy' ? 1.0 : 0.75, 0, 5.5);
    events.push({ type: 'hit', speed: v, x: a.x, z: a.z, player: !!c.player, heavy: tier === 'heavy', tier });
  }

  /**
   * A05 / P08-P09: Continuous wheel/chassis crush damage for ANY vehicle speed > 0.15 m/s
   * overlapping a standing, crawling, downed, or unconscious pedestrian until fatal ('dead').
   */
  function applyVehicleCrush(a, c, dt, v, hitInfo) {
    if (a.state === 'dead' || a.state === 'deceased') return;
    if (v <= 0.15) return;
    const mass = (c && Number.isFinite(c.mass) && c.mass > 0) ? c.mass : 1450;
    const massFactor = Math.max(0.5, mass / 1400);
    const speedFactor = 1.0 + Math.min(2.6, v * 0.5);
    const dmg = 58 * massFactor * speedFactor * dt;
    a.hp = Math.max(0, a.hp - dmg);
    a.crushAccum = (a.crushAccum || 0) + dmg;
    a.lastHitByPlayer = a.lastHitByPlayer || !!c.player;
    a.hitStamp = (a.hitStamp || 0) + 1;

    // Standing/crawling ped pinned/rolled by slow car gets knocked under & hurt
    if (!isProneImmobile(a.state) && a.down <= 0 && (a.hp < 70 || a.crushAccum >= 18)) {
      breakSocial(a);
      releaseSeat(a);
      a.down = Math.max(a.down, 2.5);
      a.state = 'stagger';
      a.downYaw = Math.atan2(c.vx, c.vz);
      a.targetPitch = Math.PI / 2;
      a.targetRoll = 0;
      emitBark(a, 'hurt', false);
    }

    // Fatal crush transition (including unconscious victims -> dead, eliminating invulnerability)
    const fatalFromStanding = a.hp <= 0 && a.state !== 'unconscious';
    const fatalFromUnconscious = a.state === 'unconscious' && a.crushAccum >= 28;
    if (fatalFromStanding || fatalFromUnconscious) {
      a.hp = 0;
      a.state = 'dead';
      a.down = Infinity;
      a.staggerT = 0;
      saveResidentHealth(a, true);
      recordOffendingVehicle(c);
      emitPanicPulse(a.x, a.z, 1.0, 0, 5.5);
      events.push({
        type: 'hit', kind: 'crush', speed: v, x: a.x, z: a.z,
        player: !!c.player, heavy: true, tier: 'heavy', fatal: true,
      });
    }
  }

  const events = [];

  /**
   * PROP-013, PROP-014, PROP-015, PROP-016, PROP-017, PROP-021:
   * Human perception pipeline with 2D OBB line-of-sight, alertness-widened FOV & reduced latency,
   * continuous engine hearing (v > 1.8 m/s), orthogonal horn dodge, and bilateral dodge clearance.
   */
  function react(a, cars, walker, env, dt) {
    if (isProneImmobile(a.state)) return;
    const stepDt = dt > 0 ? dt : 1 / 60;
    const fwdX = -Math.sin(a.yaw), fwdZ = -Math.cos(a.yaw);
    // PROP-021: Active alertness reduces latency up to 45% and widens peripheral FOV to ±90° (cos -> 0)
    const baseLatency = computeReactLatency(a.res.id, a.phoneT > 0, a.chatT > 0, a.alertness);
    const fovLimit = FOV_COS_LIMIT * (1 - Math.max(0, Math.min(1, a.alertness)));
    let wantHead = a.headHoldT > 0 ? a.headTargetYaw : 0;
    let urgentHead = false;

    // A07 / P10: Smooth look-at along path tangent or active threat (no robotic sinusoidal head-wag)
    if (a._threat.active) {
      const tang = Math.atan2(-(a._threat.x - a.x), -(a._threat.z - a.z)) - a.yaw;
      wantHead = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, Math.atan2(Math.sin(tang), Math.cos(tang))));
      urgentHead = true;
    } else if (a.chatPartner && !a.chatPartner.gone) {
      const cang = Math.atan2(-(a.chatPartner.x - a.x), -(a.chatPartner.z - a.z)) - a.yaw;
      wantHead = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, Math.atan2(Math.sin(cang), Math.cos(cang))));
    } else if (a.headHoldT <= 0 && a.mode === 'walk' && a.route && a.route.pts && a.route.pts.length >= 2) {
      const lookPt = routeAt(a.route, Math.min(a.route.len, a.dist + 3.2), _aheadPt);
      const ldx = lookPt.x - a.x, ldz = lookPt.z - a.z;
      if (ldx * ldx + ldz * ldz > 0.16) {
        const pang = Math.atan2(-ldx, -ldz) - a.yaw;
        wantHead = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, Math.atan2(Math.sin(pang), Math.cos(pang)) * 0.65));
      }
    }

    // PROP-015: Orthogonal horn dodge (supports both env.horn and direct notifyHorn stimulus)
    // a siren coming down the street clears people off the asphalt the same way a horn does
    const hornSrc = activeHorn.active ? activeHorn
      : (env && env.horn ? env.horn : (env && env.siren && a.onRoad ? env.siren : null));
    if (hornSrc) {
      const hdx = hornSrc.x - a.x, hdz = hornSrc.z - a.z, hd = hypot2(hdx, hdz);
      if (hd < 22 && hd > 0.05) {
        const ang = Math.atan2(-hdx, -hdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        urgentHead = true;
        if (a.onRoad || hd < 10) {
          const waveDelay = Math.max(baseLatency, hd / 35 + (a.res.id % 7) * 0.055);
          const isDodge = (a.onRoad || hd < 7.5) && a.dodge <= 0 && a.down <= 0;
          // Determine vehicle forward vector (fx, fz) -> lateral normal (-fz, fx)
          let fx = 0, fz = 0;
          if (Number.isFinite(hornSrc.fx) && Number.isFinite(hornSrc.fz)) {
            const fl = hypot2(hornSrc.fx, hornSrc.fz) || 1;
            fx = hornSrc.fx / fl; fz = hornSrc.fz / fl;
          } else if (Number.isFinite(hornSrc.heading)) {
            fx = -Math.sin(hornSrc.heading); fz = -Math.cos(hornSrc.heading);
          } else {
            // Fallback: vector from horn toward pedestrian is roughly lane axis
            fx = -hdx / hd; fz = -hdz / hd;
          }
          const nx = -fz, nz = fx;
          // Choose lateral side pointing off asphalt toward sidewalk, verified by bilateral clearance
          const giPos = ground.getGroundInfo(a.x + nx * 2.0, a.z + nz * 2.0);
          const giNeg = ground.getGroundInfo(a.x - nx * 2.0, a.z - nz * 2.0);
          const posSidewalk = giPos && giPos.surface !== 'asphalt' && !isWater(giPos);
          const negSidewalk = giNeg && giNeg.surface !== 'asphalt' && !isWater(giNeg);
          let prefSide = (posSidewalk && !negSidewalk) ? 1 : (negSidewalk && !posSidewalk) ? -1 : (((-hdx) * nx + (-hdz) * nz) >= 0 ? 1 : -1);
          const safeSide = pickSafeDodgeSide(a, nx, nz, prefSide);
          let dvx, dvz;
          if (safeSide !== 0) {
            dvx = nx * safeSide * 4.6;
            dvz = nz * safeSide * 4.6;
          } else {
            dvx = -(hdx / hd) * 3.6;
            dvz = -(hdz / hd) * 3.6;
          }
          queueThreat(a, 'horn', hornSrc.x, hornSrc.z, waveDelay, dvx, dvz, 3.5, 2.0, isDodge);
        }
      }
    }

    // Crash (auditory, 360° within 26 m) + A10 2-hop PanicField cascade
    const courage = a.res.personality ? a.res.personality.courage : (a.res.bravery != null ? a.res.bravery : 0.5);
    if (env && env.crash) {
      const cdx = env.crash.x - a.x, cdz = env.crash.z - a.z, cd = hypot2(cdx, cdz);
      if (cd < 26) {
        const ang = Math.atan2(-cdx, -cdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        urgentHead = true;
        const waveDelay = Math.max(baseLatency, cd / 35 + (a.res.id % 7) * 0.055);
        // A07 / P04: Always pass through startled reaction delay before fleeing or drawing phone
        if (courage < 0.45 || cd < 7.5) {
          queueThreat(a, 'crash', env.crash.x, env.crash.z, waveDelay, 0, 0, 4.5, 3.2, false);
        } else if (courage < 0.72) {
          queueThreat(a, 'crash', env.crash.x, env.crash.z, waveDelay, 0, 0, 0, 0, false, 'observe', null, 5.0, true);
        } else {
          queueThreat(a, 'crash', env.crash.x, env.crash.z, waveDelay, 0, 0, 0, 0, false, 'observe', null, 4.5, false);
        }
      }
    }

    // A10: 2-hop PanicField (radius 16 m, 0.55x hop-1 attenuation)
    if (a.panic <= 0 && !a._threat.active && a.state !== 'crawling') {
      for (let pi = 0; pi < MAX_PANIC_SOURCES; pi++) {
        const ps = panicSources[pi];
        if (!ps.active || ps.ttl <= 0) continue;
        const pdx = ps.x - a.x, pdz = ps.z - a.z;
        const pd2 = pdx * pdx + pdz * pdz;
        const pr = ps.radius || PANIC_RADIUS;
        if (pd2 > pr * pr || pd2 < 0.04) continue;
        const pd = Math.sqrt(pd2);
        const effInt = ps.intensity * (1 - pd / pr);
        if (effInt < 0.15) continue;
        const ang = Math.atan2(-pdx, -pdz) - a.yaw;
        wantHead = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
        urgentHead = true;
        // close to a blast even the brave run; further out it depends on nerve
        if (courage < 0.45 || (courage < 0.65 && effInt > 0.5) || effInt > 0.7) {
          const waveDelay = Math.max(baseLatency, pd / 28);
          queueThreat(a, 'panic_field', ps.x, ps.z, waveDelay, 0, 0, 3.8 * effInt + 1.5 + (ps.hop === 0 && pr > PANIC_RADIUS ? 3 : 0), 2.8, false);
          if (!a.panicHopEmitted) {
            a.panicHopEmitted = true;
            emitPanicPulse(a.x, a.z, ps.intensity * PANIC_ATTENUATION, ps.hop + 1, 3.2);
            if (effInt > 0.4) emitBark(a, 'panic');
          }
          break;
        } else if (courage < 0.72 && !a.witnessState) {
          const waveDelay = Math.max(baseLatency, pd / 28);
          queueThreat(a, 'panic_field', ps.x, ps.z, waveDelay, 0, 0, 0, 0, false, 'observe', null, 4.5, true);
          break;
        }
      }
    }

    if (walker && a.down <= 0) {
      const wdx = walker.x - a.x, wdz = walker.z - a.z, wd = hypot2(wdx, wdz);
      if (wd < 3.6 && wd > 0.05) {
        const ang = Math.atan2(-wdx, -wdz) - a.yaw;
        const rel = Math.atan2(Math.sin(ang), Math.cos(ang));
        if (Math.abs(rel) < 1.25 && !urgentHead) wantHead = Math.max(-0.85, Math.min(0.85, rel * 0.85));
        if (wd < 1.45 && a.mode === 'walk' && !a.chatPartner && a.confrontT <= 0) {
          // personal space (not for someone squaring up to the player, who means to get close)
          const inv = 1 / wd;
          a.x -= wdx * inv * 0.04;
          a.z -= wdz * inv * 0.04;
        }
      }
    }

    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const v = hypot2(c.vx, c.vz);
      const maxReach = 18 + v * stepDt;
      const dxRaw = a.x - c.x, dzRaw = a.z - c.z;
      if (Math.abs(dxRaw) > maxReach || Math.abs(dzRaw) > maxReach) continue;

      if (sweptCarHit(a, c, stepDt, _hitScratch)) {
        if (v > 1.8 && a.hitCooldown <= 0) {
          applyCarImpact(a, c, _hitScratch.dx, _hitScratch.dz, v);
          if (isProneImmobile(a.state) || a.down > 0) return;
        } else if (v > 0.15) {
          // A05 / P08: Remove <= 1.8 m/s slow-crush immunity — apply continuous mass-scaled crush damage
          applyVehicleCrush(a, c, stepDt, v, _hitScratch);
          if (isProneImmobile(a.state) || a.down > 0) return;
          const ex = c.hw + R - Math.abs(_hitScratch.lx), ez = c.hl + R - Math.abs(_hitScratch.lz);
          if (ex < ez) { const s = Math.sign(_hitScratch.lx) || 1; a.x += _hitScratch.co * s * ex * 0.45; a.z -= _hitScratch.si * s * ex * 0.45; }
          else { const s = Math.sign(_hitScratch.lz) || 1; a.x += _hitScratch.si * s * ez * 0.45; a.z += _hitScratch.co * s * ez * 0.45; }
          settle(a);
        } else {
          const ex = c.hw + R - Math.abs(_hitScratch.lx), ez = c.hl + R - Math.abs(_hitScratch.lz);
          if (ex < ez) { const s = Math.sign(_hitScratch.lx) || 1; a.x += _hitScratch.co * s * ex; a.z -= _hitScratch.si * s * ex; }
          else { const s = Math.sign(_hitScratch.lz) || 1; a.x += _hitScratch.si * s * ez; a.z += _hitScratch.co * s * ez; }
          settle(a);
        }
        continue;
      }

      const dist = hypot2(dxRaw, dzRaw);
      if (dist < 0.05) continue;

      // PROP-013 & PROP-021: Vision gated by alertness-widened FOV + 2D building OBB line-of-sight
      const ux = -dxRaw / dist, uz = -dzRaw / dist;
      const dFov = fwdX * ux + fwdZ * uz;
      const seen = dFov >= fovLimit && hasLineOfSight(a.x, a.z, c.x, c.z);
      // PROP-014: Continuous engine/tire hearing curve for any vehicle with v > 1.8 m/s
      const hearRadius = Math.min(14.0, 3.2 + v * 0.9);
      const heard = !seen && v > 1.8 && dist < hearRadius;
      if (!seen && !heard) continue;

      if (v > 3 && dist < 11 && !urgentHead) {
        const ang = Math.atan2(dxRaw, dzRaw) - a.yaw;
        wantHead = Math.max(-0.75, Math.min(0.75, Math.atan2(Math.sin(ang), Math.cos(ang))));
      }

      // A10: 120 s offending vehicle memory triggers +6 m earlier curb-retreat
      const isOffender = isOffendingVehicle(c);
      const detectRange = isOffender ? 19.0 : 13.0;
      if (v > 2.5 && a.down <= 0 && dist < detectRange) {
        const approach = (dxRaw * c.vx + dzRaw * c.vz) / (dist * v);
        if (approach > 0.30 || (!a.onRoad && dist < (isOffender ? 9.5 : 6.5))) {
          const tProj = Math.max(0, (dxRaw * c.vx + dzRaw * c.vz) / (v * v));
          const missProj = hypot2(dxRaw - c.vx * tProj, dzRaw - c.vz * tProj);
          if (missProj < c.hw + (isOffender ? 4.2 : 2.8) || (!a.onRoad && dist < (isOffender ? 8.0 : 5.5))) {
            queueThreat(a, 'car', c.x, c.z, isOffender ? baseLatency * 0.65 : baseLatency, 0, 0, 4.0, isOffender ? 3.2 : 2.2, false);
          }
        }
      }
      // A05: Contextual barks reacting to player car speed or damage
      if (c.player && dist < 9.5 && a.barkCooldown <= 0 && a.panic <= 0) {
        if (v > 14.0 || (env && env.playerCarSpeed > 14.0)) emitBark(a, 'car_fast');
        else if (env && env.playerCarDamage > 0.35) emitBark(a, 'car_damage');
      }

      if (v < 4 || a.dodge > 0 || a.down > 0) continue;
      const t = (dxRaw * c.vx + dzRaw * c.vz) / (v * v);
      if (t < 0 || t > 1.5) continue;
      const cx = dxRaw - c.vx * t, cz = dzRaw - c.vz * t, miss = hypot2(cx, cz);
      if (miss > c.hw + 1.45) continue;
      const sx = -c.vz / v, sz = c.vx / v;
      const prefSide = cx * sx + cz * sz >= 0 ? 1 : -1;
      // PROP-017: Bilateral clearance probe so dodge never leaps straight into walls or water
      const safeSide = pickSafeDodgeSide(a, sx, sz, prefSide);
      // under a second from impact: a reflex dive, shorter reaction and a faster leap
      const urgent = t < 1.0;
      const leap = urgent ? 6.2 : 4.8;
      let dvx, dvz;
      if (safeSide !== 0) {
        dvx = sx * safeSide * leap;
        dvz = sz * safeSide * leap;
      } else {
        // Both lateral sides blocked: retreat diagonally away from car
        const awayX = dxRaw / dist, awayZ = dzRaw / dist;
        dvx = (awayX * 0.8 + sx * prefSide * 0.4) * 4.2;
        dvz = (awayZ * 0.8 + sz * prefSide * 0.4) * 4.2;
      }
      const lat = urgent ? Math.min(baseLatency, 0.06 + t * 0.06) : baseLatency;
      queueThreat(a, 'car_dodge', c.x, c.z, lat, dvx, dvz, 5.0, 2.0, true);
      if (urgent && a._threat.active && a._threat.isDodge) {
        a._threat.urgent = true;
        a.reactDelay = Math.min(a.reactDelay, lat);
      }
    }

    const clampedHead = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, wantHead));
    const headAlpha = 1 - Math.exp(-stepDt * (urgentHead ? 11.0 : 5.5));
    a.headYaw += (clampedHead - a.headYaw) * headAlpha;
  }

  /**
   * PROP-001: 5-ray sidewalk-biased escape fan (0°, ±35°, ±70° around radial flee vector),
   * sampling ground at 2.5 m & 5.0 m and penalizing busy asphalt, water, and building OBBs.
   */
  function computeEscapeDir(a, cars, out) {
    let rx = a.x - a.fleeX, rz = a.z - a.fleeZ;
    let rl = hypot2(rx, rz);
    if (rl > 0.01) { rx /= rl; rz /= rl; }
    else { rx = -Math.sin(a.yaw); rz = -Math.cos(a.yaw); }

    let bestScore = -1e9, bestX = rx, bestZ = rz;
    for (let k = 0; k < 5; k++) {
      const ca = ESCAPE_COS[k], sa = ESCAPE_SIN[k];
      const dx = rx * ca - rz * sa;
      const dz = rx * sa + rz * ca;
      let score = ca * 1.5;

      const x1 = a.x + dx * 2.5, z1 = a.z + dz * 2.5;
      const gi1 = giLite(x1, z1);
      if (isWater(gi1) || gi1.height < WATER_DRY_FLOOR) score -= 12.0;
      else if (gi1.surface === 'sidewalk') score += 3.0;
      else if (gi1.surface === 'asphalt') score -= roadBusy(x1, z1, cars) ? 5.0 : 1.5;

      const x2 = a.x + dx * 5.0, z2 = a.z + dz * 5.0;
      const gi2 = giLite(x2, z2);
      if (isWater(gi2) || gi2.height < WATER_DRY_FLOOR) score -= 8.0;
      else if (gi2.surface === 'sidewalk') score += 2.0;
      else if (gi2.surface === 'asphalt') score -= roadBusy(x2, z2, cars) ? 4.0 : 1.0;

      // Penalize candidate ray if a building OBB sits within 1.8 m ahead
      const bx = a.x + dx * 1.8, bz = a.z + dz * 1.8;
      const obs = obstacles.near(bx, bz);
      if (obs) {
        for (let i = 0; i < obs.length; i++) {
          const o = obs[i];
          if (!o.isObb) continue;
          const odx = bx - o.x, odz = bz - o.z;
          const lx = odx * o.co - odz * o.si, lz = odx * o.si + odz * o.co;
          if (Math.abs(lx) < o.hx + 0.65 && Math.abs(lz) < o.hz + 0.65) {
            score -= 8.0;
            break;
          }
        }
      }

      if (score > bestScore) { bestScore = score; bestX = dx; bestZ = dz; }
    }
    out[0] = bestX;
    out[1] = bestZ;
    return out;
  }

  /**
   * PROP-003: Re-project agent onto nearest route segment when fleeT expires.
   * If orthogonal distance exceeds 8.0 m, recalculate a fresh sidewalk walkRoute from the
   * nearest sidewalkGraph node to the current destination so NPCs never walk into walls.
   */
  function reprojectOnRoute(a) {
    const r = a.route;
    if (!r || !r.pts || r.pts.length < 2) return;
    const pts = r.pts, cum = r.cum;
    let bestD2 = Infinity, bestS = a.dist;
    for (let i = 1; i < pts.length; i++) {
      const p0 = pts[i - 1], p1 = pts[i];
      const sx = p1.x - p0.x, sz = p1.z - p0.z;
      const l2 = sx * sx + sz * sz;
      const t = l2 > 1e-6 ? Math.max(0, Math.min(1, ((a.x - p0.x) * sx + (a.z - p0.z) * sz) / l2)) : 0;
      const px = p0.x + sx * t, pz = p0.z + sz * t;
      const d2 = (a.x - px) * (a.x - px) + (a.z - pz) * (a.z - pz);
      if (d2 < bestD2) {
        bestD2 = d2;
        const c0 = cum[i - 1] || 0, c1 = cum[i] || c0;
        bestS = c0 + (c1 - c0) * t;
      }
    }
    if (bestD2 <= 64) {
      a.dist = Math.max(0, Math.min(r.len, bestS));
      return;
    }
    // > 8.0 m off route: rebuild clean sidewalk route from nearest sidewalk node
    const act = a.s && a.s.acts ? a.s.acts[a.k] : null;
    if (act && act.place) {
      const nearPlace = nearestSidewalkPlace(region, a.x, a.z, 90);
      if (nearPlace) {
        const fresh = walkRoute(region, nearPlace, act.place, a.res.off);
        if (fresh && fresh.pts && fresh.pts.length >= 2) {
          a.route = fresh;
          a.dist = 0;
          return;
        }
      }
    }
    a.dist = Math.max(0, Math.min(r.len, bestS));
  }

  /** Predictive lookahead steering around sidewalk furniture, parked cars & buildings (PROP-002). */
  function lookaheadSteer(a, tx, tz, horizon = 1.1) {
    const list = obstacles.near(a.x + tx * horizon, a.z + tz * horizon);
    if (!list) { _steerOut[0] = tx; _steerOut[1] = tz; return _steerOut; }
    let sx = 0, sz = 0;
    const maxAlong = Math.max(2.2, horizon + 0.8);
    for (let i = 0; i < list.length; i++) {
      const o = list[i];
      if (o.isObb) {
        const px = a.x + tx * horizon - o.x, pz = a.z + tz * horizon - o.z;
        const lx = px * o.co - pz * o.si, lz = px * o.si + pz * o.co;
        const qx = Math.max(-o.hx, Math.min(o.hx, lx)), qz = Math.max(-o.hz, Math.min(o.hz, lz));
        const ox = lx - qx, oz = lz - qz;
        const d2 = ox * ox + oz * oz;
        const pad = R + 0.45;
        if (d2 < pad * pad) {
          let nx, nz, strength;
          if (d2 > 1e-6) { const d = Math.sqrt(d2); nx = ox / d; nz = oz / d; strength = (pad - d) / pad; }
          else {
            const ex = o.hx - Math.abs(lx), ez = o.hz - Math.abs(lz);
            if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; } else { nx = 0; nz = Math.sign(lz) || 1; }
            strength = 1;
          }
          sx += (nx * o.co + nz * o.si) * strength * 0.9;
          sz += (-nx * o.si + nz * o.co) * strength * 0.9;
        }
        continue;
      }
      const dx = o.x - a.x, dz = o.z - a.z;
      const along = dx * tx + dz * tz;
      if (along < -0.1 || along > maxAlong) continue;
      const lat = dx * -tz + dz * tx;
      const clearance = o.r + R + 0.35;
      if (Math.abs(lat) < clearance) {
        const push = (clearance - Math.abs(lat)) / clearance;
        const side = lat >= 0 ? -1 : 1;
        sx += -tz * side * push * 0.85;
        sz += tx * side * push * 0.85;
      }
    }
    if (sx === 0 && sz === 0) { _steerOut[0] = tx; _steerOut[1] = tz; return _steerOut; }
    const rx = tx + sx, rz = tz + sz, rl = hypot2(rx, rz) || 1;
    _steerOut[0] = rx / rl; _steerOut[1] = rz / rl;
    return _steerOut;
  }

  /**
   * A04: 3-ring radial sidewalk finder (3.0 m, 6.5 m, 10.5 m) for crawling & caller safety.
   * Caches goal in a.crawlGoalX/Z for 2.0 s to prevent oscillation.
   */
  const _swGoal = [0, 0];
  function findSidewalkGoal(a, out) {
    if (a.hasCrawlGoal && a.crawlGoalT > 0) {
      const dx = a.crawlGoalX - a.x, dz = a.crawlGoalZ - a.z;
      const d = hypot2(dx, dz);
      if (d > 0.45) {
        out[0] = dx / d; out[1] = dz / d;
        return true;
      }
    }
    for (let rIdx = 0; rIdx < CRAWL_RINGS.length; rIdx++) {
      const rad = CRAWL_RINGS[rIdx];
      for (let dIdx = 0; dIdx < 8; dIdx++) {
        const ang = (dIdx / 8) * Math.PI * 2 + (a.res.id % 8) * 0.39;
        const dx = Math.sin(ang), dz = Math.cos(ang);
        const gx = a.x + dx * rad, gz = a.z + dz * rad;
        const giProbe = ground.getGroundInfo(gx, gz);
        if (giProbe.surface === 'sidewalk' && !isWater(giProbe)) {
          a.crawlGoalX = gx;
          a.crawlGoalZ = gz;
          a.crawlGoalT = 2.0;
          a.hasCrawlGoal = true;
          out[0] = dx; out[1] = dz;
          return true;
        }
      }
    }
    a.hasCrawlGoal = false;
    out[0] = -Math.sin(a.yaw);
    out[1] = -Math.cos(a.yaw);
    return false;
  }

  /**
   * A06: 3-whisker (0°, ±35°, 1.8 m) ORCA-lite local obstacle avoidance against dynamic cars & static walls.
   */
  const _whiskOut = [0, 0];
  function whiskerAvoid(a, tx, tz, cars) {
    let bestScore = -1e9, bestX = tx, bestZ = tz;
    let centerBlocked = false;
    for (let w = 0; w < 3; w++) {
      const ca = WHISKER_COS[w], sa = WHISKER_SIN[w];
      const wx = tx * ca - tz * sa;
      const wz = tx * sa + tz * ca;
      const px = a.x + wx * WHISKER_LEN;
      const pz = a.z + wz * WHISKER_LEN;
      let score = w === 0 ? 1.2 : 0.65;
      const gi = giLite(px, pz);
      if (isWater(gi) || gi.height < WATER_DRY_FLOOR) score -= 10.0;
      const obs = obstacles.near(px, pz);
      if (obs) {
        for (let i = 0; i < obs.length; i++) {
          const o = obs[i];
          if (a.doorStepT > 0 && o.isObb && o.buildingId === a.exitBuildingId) continue;
          const dx = px - o.x, dz = pz - o.z;
          if (o.isObb) {
            const lx = dx * o.co - dz * o.si, lz = dx * o.si + dz * o.co;
            if (Math.abs(lx) < o.hx + R + 0.25 && Math.abs(lz) < o.hz + R + 0.25) {
              score -= 6.0;
              if (w === 0) centerBlocked = true;
              break;
            }
          } else if (dx * dx + dz * dz < (o.r + R + 0.2) * (o.r + R + 0.2)) {
            score -= 4.5;
            if (w === 0) centerBlocked = true;
            break;
          }
        }
      }
      if (cars && cars.length) {
        for (let i = 0; i < cars.length; i++) {
          const c = cars[i];
          if (Math.abs(px - c.x) > 5.0 || Math.abs(pz - c.z) > 5.0) continue;
          const co = Math.cos(c.yaw || 0), si = Math.sin(c.yaw || 0);
          const dx = px - c.x, dz = pz - c.z;
          const lx = dx * co - dz * si, lz = dx * si + dz * co;
          if (Math.abs(lx) < c.hw + R + 0.35 && Math.abs(lz) < c.hl + R + 0.35) {
            score -= 7.5;
            if (w === 0) centerBlocked = true;
            break;
          }
        }
      }
      if (score > bestScore) { bestScore = score; bestX = wx; bestZ = wz; }
    }
    if (!centerBlocked) { _whiskOut[0] = tx; _whiskOut[1] = tz; return _whiskOut; }
    _whiskOut[0] = bestX; _whiskOut[1] = bestZ;
    return _whiskOut;
  }


  // ---- Walkers that stay pressed against something --------------------------------------------
  // A walker who wants to move but has barely moved for a while is caught on a wall, a bench or a
  // parked car. First they pick their route back up from where they really are; if that does not
  // free them, they hop onto the route (only out of the player's close view) or get a fresh route.
  function unstickWalker(a, dt, r) {
    if (a.fleeT > 0 || a.state === 'crawling' || a.wait > 0.05 || a.speed < 0.35 || a.staggerT > 0) { a.stuckT = 0; return; }
    // measured against where they stood 1.5 s ago, not frame to frame: a walker who steps forward and
    // is pushed back by the crowd or a wall every frame still "moves" each frame
    if (a.stuckT === 0) { a.stuckAX = a.x; a.stuckAZ = a.z; }
    a.stuckT += dt;
    if (hypot2(a.x - a.stuckAX, a.z - a.stuckAZ) > 0.6) { a.stuckT = 0; return; }
    if (a.stuckT < 1.5) return;
    a.stuckT = 0;
    a.unstickN++;
    if (a.unstickN % 3 === 1) { reprojectOnRoute(a); return; }
    const far = hypot2(a.x - lastFocusX, a.z - lastFocusZ) > 28;
    const ahead = routeAt(r, Math.min(r.len, a.dist + 2.5), _aheadPt);
    if (far && hypot2(ahead.x - a.x, ahead.z - a.z) < 8) {
      a.x = ahead.x; a.z = ahead.z; a.dist = Math.min(r.len, a.dist + 2.5);
      settle(a);
      return;
    }
    // close to the player: no hopping in view; walk a fresh route from the nearest pavement spot
    const act = a.s && a.s.acts ? a.s.acts[a.k] : null;
    if (act && act.place) {
      const nearPlace = nearestSidewalkPlace(region, a.x, a.z, 90);
      if (nearPlace) {
        const fresh = walkRoute(region, nearPlace, act.place, a.res.off);
        if (fresh && fresh.pts && fresh.pts.length >= 2) { a.route = fresh; a.dist = 0; }
      }
    }
  }

  // ---- Street crime: a bag snatch on the pavement, GTA style --------------------------------------
  const THIEF_RUN = 5.3; // a little faster than an officer at first: the player can still catch them
  const THIEF_TIRED = 4.1; // after a few seconds the thief tires and a running officer closes in
  let crimeT = 50, footCopCd = 0;

  function moveOnFoot(a, ux, uz, speed, dt, cars) {
    const wh = whiskerAvoid(a, ux, uz, cars);
    const step = speed * dt;
    const c = constrainShoreline(a, a.x, a.z, a.x + wh[0] * step, a.z + wh[1] * step, wh[0], wh[1], step);
    a.x = c.x; a.z = c.z;
    let dy = Math.atan2(-wh[0], -wh[1]) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    a.yaw += dy * Math.min(1, dt * 10);
    a.speed = speed;
    a.phase += dt * (speed > 3 ? 9 : 5);
    return wh;
  }

  function groundUnder(a) {
    const gi = giLite(a.x, a.z);
    a.gy = Math.max(WATER_DRY_FLOOR, gi.height); a.y = a.gy;
    a.onRoad = gi.surface === 'asphalt';
  }

  /** The thief was stopped (knocked down by someone, or caught by an officer): the victim is grateful. */
  function thiefStopped(a, byPlayer) {
    const v = a.thiefVictim;
    a.thiefPhase = 3; a.arrestT = 8;
    if (v && !v.gone && v.down <= 0 && !isProneImmobile(v.state)) {
      v.panic = 0; v.fleeT = 0; v.robbedBy = null;
      v.headTargetYaw = 0; v.headHoldT = 2;
      emitBark(v, 'thanks', true);
    }
    events.push({ type: 'thief_stopped', x: a.x, z: a.z, byPlayer: !!byPlayer, thiefId: a.res.id });
  }

  /** A foot patrol around the corner heard the shout: an officer runs in after the thief. */
  function dispatchFootCop(thief) {
    if (footCopCd > 0) return null;
    // come from the side of the street the player is on, about 24 m from the thief
    let dx = lastFocusX - thief.x, dz = lastFocusZ - thief.z, dl = hypot2(dx, dz);
    if (dl < 1) { dx = 1; dz = 0; dl = 1; }
    const ox = thief.x + (dx / dl) * 24, oz = thief.z + (dz / dl) * 24;
    const cop = spawnOfficer(ox, oz, Math.atan2(dx, dz), 1, { yanked: false });
    if (!cop) return null;
    cop.carless = true;
    cop.chaseTarget = thief;
    cop.officerT = 30;
    cop.fade = 0.3; cop.fadeDir = 1; cop.fadeDur = 0.5;
    footCopCd = 25;
    return cop;
  }

  /** Start a snatch near the player: someone walking 20-60 m away goes for the person next to them. */
  function startStreetCrime(px, pz, camFx, camFz, force = false) {
    let thief = null, victim = null, bestScore = -Infinity;
    for (const a of live.values()) if (a.officer || a.thiefPhase === 1 || a.thiefPhase === 2) return null; // police busy, or one already on
    for (const a of live.values()) {
      if (a.gone || a.fade < 1 || a.mode !== 'walk' || a.state !== 'normal' || a.down > 0) continue;
      if (a.officer || a.isDriver || a.thiefPhase || a.robbedBy || a.panic > 0 || a.fightT > 0 || a.confrontT > 0) continue;
      const dx = a.x - px, dz = a.z - pz, d = hypot2(dx, dz);
      if (d < 18 || d > 60) continue;
      const inFront = d > 0.01 ? (dx * camFx + dz * camFz) / d : 0;
      if (!force && inFront < 0.2) continue;
      for (const b of live.values()) {
        if (b === a || b.gone || b.fade < 1 || b.mode !== 'walk' || b.state !== 'normal' || b.down > 0) continue;
        if (b.officer || b.isDriver || b.thiefPhase || b.robbedBy || b.panic > 0) continue;
        const bd = hypot2(b.x - a.x, b.z - a.z);
        if (bd < 3 || bd > 14) continue;
        const score = inFront * 2 - Math.abs(d - 32) / 20 - bd / 14;
        if (score > bestScore) { bestScore = score; thief = a; victim = b; }
      }
    }
    if (!thief) return null;
    breakSocial(thief); releaseSeat(thief);
    thief.thiefPhase = 1; thief.thiefT = 8; thief.thiefVictim = victim;
    thief.chatPartner = null; thief.pairPartner = null;
    return thief;
  }

  /** One frame of a thief. Returns true when it handled the whole step. */
  function stepThief(a, dt, walker, cars) {
    const v = a.thiefVictim;
    a.panic = 0; a.fleeT = 0; a.confrontT = 0; a.fightT = 0; a.grudgeT = 0; a.copCallT = 0; a.evadeT = 0;
    a._threat.active = false; a.witnessState = '';
    if (a.down > 0 || isProneImmobile(a.state) || a.hp <= 0) {
      // knocked down mid-run: the bag goes back to its owner
      if (a.thiefPhase !== 3) thiefStopped(a, true);
      return false;
    }
    if (a.state !== 'normal') return false; // staggering from a punch: normal handling for now
    if (a.fadeDir < 0) {
      a.fade = Math.max(0, a.fade - dt / (a.fadeDur || DOOR_FADE_SEC));
      a.speed = Math.max(0, a.speed - dt * 6);
      if (a.fade <= 0) { breakSocial(a); releaseSeat(a); a.gone = true; }
      settle(a);
      return true;
    }
    if (a.thiefPhase === 3) {
      // caught: stands still with the officer, then is led away
      a.speed = Math.max(0, a.speed - dt * 8);
      a.arrestT -= dt;
      if (a.arrestT <= 0) { a.fadeDir = -1; a.fadeDur = 1.2; }
      settle(a); groundUnder(a);
      return true;
    }
    a.thiefT -= dt;
    if (a.thiefPhase === 1) {
      const ok = v && !v.gone && v.down <= 0 && !isProneImmobile(v.state) && v.fade > 0.5;
      const dx = ok ? v.x - a.x : 0, dz = ok ? v.z - a.z : 0, d = hypot2(dx, dz);
      if (!ok || a.thiefT <= 0) {
        a.thiefPhase = 2; a.thiefT = 12;
        const ax = walker ? a.x - walker.x : -Math.sin(a.yaw), az = walker ? a.z - walker.z : -Math.cos(a.yaw);
        const al = hypot2(ax, az) || 1;
        a.thiefDirX = ax / al; a.thiefDirZ = az / al;
      } else if (d > 1.05) {
        // closes in at a brisk walk, then a short dash for the last few metres
        moveOnFoot(a, dx / d, dz / d, d > 5 ? 2.2 : THIEF_RUN, dt, cars);
      } else {
        // the snatch
        v.robbedBy = a;
        v.state = 'stagger'; v.staggerT = 0.6;
        v.vx = (dx / (d || 1)) * 1.8; v.vz = (dz / (d || 1)) * 1.8;
        v.chatPartner = null; v.pairPartner = null;
        v.panic = Math.max(v.panic, 3); v.fleeX = a.x; v.fleeZ = a.z; v.fleeT = Math.max(v.fleeT, 2.5);
        emitBark(v, 'robbed', true);
        emitBark(a, 'thief', true);
        // run on in the direction they came from the victim, away from the player when close
        let rx = -dx / (d || 1), rz = -dz / (d || 1);
        if (walker) {
          const wx = a.x - walker.x, wz = a.z - walker.z, wl = hypot2(wx, wz) || 1;
          if (wl < 25) { rx = rx * 0.5 + (wx / wl) * 0.5; rz = rz * 0.5 + (wz / wl) * 0.5; }
        }
        const rl = hypot2(rx, rz) || 1;
        a.thiefDirX = rx / rl; a.thiefDirZ = rz / rl;
        a.thiefPhase = 2; a.thiefT = 14;
        emitPanicPulse(v.x, v.z, 0.45, 1, 3, 10);
        events.push({ type: 'street_crime', x: v.x, z: v.z, thiefId: a.res.id, victimId: v.res.id });
        dispatchFootCop(a);
      }
    } else if (a.thiefPhase === 2) {
      // a sprinting thief tires: fast for the first 4 s, then slower than a running officer
      const ran = 14 - a.thiefT;
      const runV = ran < 4 ? THIEF_RUN : Math.max(THIEF_TIRED, THIEF_RUN - (ran - 4) * 0.4);
      const wh = moveOnFoot(a, a.thiefDirX, a.thiefDirZ, runV, dt, cars);
      // keep heading where the whiskers found a way through, so they round corners instead of stopping
      a.thiefDirX = a.thiefDirX * 0.9 + wh[0] * 0.1; a.thiefDirZ = a.thiefDirZ * 0.9 + wh[1] * 0.1;
      const l = hypot2(a.thiefDirX, a.thiefDirZ) || 1; a.thiefDirX /= l; a.thiefDirZ /= l;
      const far = walker ? hypot2(a.x - walker.x, a.z - walker.z) > 80 : hypot2(a.x - lastFocusX, a.z - lastFocusZ) > 80;
      if (a.thiefT <= 0 || far) { a.fadeDir = -1; a.fadeDur = 1.0; } // got away
      if (a.barkCooldown <= 0 && walker && hypot2(a.x - walker.x, a.z - walker.z) < 8) emitBark(a, 'thief');
    }
    settle(a); groundUnder(a);
    return true;
  }

  function stepAgent(a, dt, minute, cars, walker, env) {
    const wasFleeing = a.fleeT > 0;
    const wasEvading = a.evadeT > 0;
    a.panic = Math.max(0, a.panic - dt);
    if (a.panic <= 0) a.panicHopEmitted = false;
    a.fleeT = Math.max(0, a.fleeT - dt);
    a.crawlGoalT = Math.max(0, a.crawlGoalT - dt);
    a.fleeSlideT = Math.max(0, a.fleeSlideT - dt);
    a.hitCooldown = Math.max(0, a.hitCooldown - dt);
    a.headHoldT = Math.max(0, a.headHoldT - dt);
    a.headLookCooldown = Math.max(0, a.headLookCooldown - dt);
    a.chatCooldown = Math.max(0, a.chatCooldown - dt);
    a.phoneCooldown = Math.max(0, a.phoneCooldown - dt);
    a.witnessCooldown = Math.max(0, a.witnessCooldown - dt);
    a.barkCooldown = Math.max(0, a.barkCooldown - dt);
    // pushed around on foot: the grudge fades after a while, and a scared victim finishes the call
    a.shoveDecay = Math.max(0, a.shoveDecay - dt);
    if (a.shoveDecay <= 0) a.shoveCount = 0;
    a.punchT = Math.max(0, a.punchT - dt);
    if (a.fightT > 0) { a.fightT -= dt; if (a.confrontT <= 0 || a.down > 0 || a.panic > 0) a.fightT = 0; }
    if (a.grudgeT > 0) {
      // knocked down mid-fight: back on their feet, they come at the player again, or give up if hurt
      a.grudgeT -= dt;
      if (a.fightT <= 0 && a.down <= 0 && a.staggerT <= 0 && !isProneImmobile(a.state) && a.panic <= 0 && walker) {
        const gd = hypot2(walker.x - a.x, walker.z - a.z);
        if (a.hp > 50 && a.state === 'normal' && gd < 10) {
          a.fightT = 8; a.confrontT = 8; a.shoveBackCd = 0.5;
          emitBark(a, 'confront', true);
        } else if (a.hp <= 50 || a.state !== 'normal') {
          a.grudgeT = 0;
          a.panic = Math.max(a.panic, 4); a.fleeX = walker.x; a.fleeZ = walker.z; a.fleeT = Math.max(a.fleeT, 5);
          a.shoveX = walker.x; a.shoveZ = walker.z;
          if (a.copCallT <= 0) a.copCallT = 4;
        }
        if (gd >= 10) a.grudgeT = 0;
      }
    }
    if (a.copCallT > 0) {
      a.copCallT -= dt;
      a.phoneT = Math.max(a.phoneT || 0, 0.5);
      if (a.copCallT <= 0 && a.down <= 0 && !isProneImmobile(a.state)) {
        events.push({ type: 'assault_call', x: a.shoveX, z: a.shoveZ, callerId: a.res.id, kind: a.jacked ? 'carjack' : 'assault' });
        emitBark(a, 'cops', true);
      }
    }
    a.alertness = Math.max(0, a.alertness - dt * 0.12);
    a.doorStepT = Math.max(0, a.doorStepT - dt);
    if (a.doorStepT <= 0) a.exitBuildingId = null;

    // PROP-003: Re-project onto valid sidewalk route when fleeing ends
    if (wasFleeing && a.fleeT <= 0 && a.mode === 'walk' && a.route) {
      reprojectOnRoute(a);
    }

    if (!a.persistentPair) {
      a.pairT = Math.max(0, a.pairT - dt);
      if (a.pairT <= 0) a.pairPartner = null;
    } else if (a.pairPartner && (a.pairPartner.gone || isProneImmobile(a.pairPartner.state))) {
      a.pairPartner = null;
      a.persistentPair = false;
    }
    if (a.standBlend > 0) a.standBlend = Math.max(0, a.standBlend - dt / 0.45);

    if (a.thiefPhase > 0 && stepThief(a, dt, walker, cars)) return;
    // the bag came back or the thief was caught: the victim calms down
    if (a.robbedBy && (a.robbedBy.gone || a.robbedBy.thiefPhase === 3)) a.robbedBy = null;

    // A police officer out of a cruiser runs the player down and makes the arrest; nothing else
    // (gunfire, a shove, a crowd panicking) makes them run away.
    if (a.officer && a.down <= 0 && !isProneImmobile(a.state) && a.fadeDir >= 0 && a.hp > 0) {
      if (a.fadeDir > 0) { a.fade = Math.min(1, a.fade + dt / (a.fadeDur || DOOR_FADE_SEC)); if (a.fade >= 1) a.fadeDir = 0; }
      a.panic = 0; a.fleeT = 0; a.confrontT = 0; a._threat.active = false; a.evadeT = 0;
      a.officerT -= dt;
      // chasing a street thief instead of the player
      const ct = a.chaseTarget;
      if (ct && (ct.gone || ct.fadeDir < 0)) a.chaseTarget = null;
      // a suspect still in the car: walk up to the driver's door; one who drives off is let go, and
      // the officer heads back to the cruiser
      const door = !walker && env ? env.suspectDoor : null;
      if (door && !a.chaseTarget && env.suspectCarSpeed > 4) a.officerT = Math.min(a.officerT, 0.8);
      const tgt = a.chaseTarget || walker || door;
      a.officerLostT = tgt ? 0 : a.officerLostT + dt;
      const odx = tgt ? tgt.x - a.x : 0, odz = tgt ? tgt.z - a.z : 0, od = hypot2(odx, odz);
      if (ct && !a.chaseTarget) { a.officerT = 0; a.carless = false; } // the thief got away: the officer leaves
      if (a.officerT <= 0 || a.officerLostT > 3 || (tgt && od > 70)) {
        // gives up and goes back to the car (one whose cruiser was stolen stays on foot)
        a.officer = false;
        if (a.carless) return;
        a.fadeDir = -1; a.fadeDur = 0.6;
        return;
      }
      a.grabCd = Math.max(0, a.grabCd - dt);
      a.dazedT = Math.max(0, (a.dazedT || 0) - dt);
      if (a.chaseTarget && a.chaseTarget.thiefPhase === 3) {
        // arrest made (or the thief is on the ground): stays with them a moment, then both are gone
        a.speed = Math.max(0, a.speed - dt * 8);
        if (od < 2.2 && a.grabCd <= 0) { a.grabCd = 99; emitBark(a, 'arrest', true); a.officerT = Math.min(a.officerT, 8); a.carless = false; }
        else if (od >= 2.2) { const step = Math.min(od - 1.0, OFFICER_RUN * dt); a.x += (odx / od) * step; a.z += (odz / od) * step; a.speed = OFFICER_RUN; a.phase += dt * 9; }
      } else if (a.chaseTarget && od > 1e-3) {
        let dy = Math.atan2(-odx, -odz) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        a.yaw += dy * Math.min(1, dt * 10);
        const step = Math.min(Math.max(0, od - 0.8), OFFICER_RUN * dt);
        const ux = odx / od, uz = odz / od;
        const cRes = constrainShoreline(a, a.x, a.z, a.x + ux * step, a.z + uz * step, ux, uz, step);
        a.x = cRes.x; a.z = cRes.z;
        a.speed = OFFICER_RUN; a.phase += dt * 9;
        if (a.barkCooldown <= 0 && od < 15) emitBark(a, 'arrest');
        if (od <= 1.3) { thiefStopped(a.chaseTarget, false); a.grabCd = 0; }
      } else if (tgt && od > 1e-3) {
        let dy = Math.atan2(-odx, -odz) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        a.yaw += dy * Math.min(1, dt * 10);
        a.headTargetYaw = 0; a.headHoldT = 0.3;
        if (od > 0.95) {
          const step = Math.min(od - 0.85, OFFICER_RUN * dt);
          const ux = odx / od, uz = odz / od;
          const cRes = constrainShoreline(a, a.x, a.z, a.x + ux * step, a.z + uz * step, ux, uz, step);
          a.x = cRes.x; a.z = cRes.z;
          a.speed = OFFICER_RUN;
          a.phase += dt * 9;
          if (a.grabCd <= 0 && od < 12) { a.grabCd = 3.5; emitBark(a, 'officer', true); }
        }
        if (od <= 1.3) {
          if (od <= 0.95) a.speed = 0;
          if (a.dazedT <= 0 && (a.grabCd <= 0 || a.grabCd > 0.5)) {
            a.grabCd = 0.5;
            events.push({ type: 'officer_grab', x: a.x, z: a.z, attackerId: a.res.id });
          }
        }
      } else {
        a.speed = Math.max(0, a.speed - dt * 6);
      }
      settle(a);
      const oGi = ground.getGroundInfo(a.x, a.z);
      a.gy = Math.max(WATER_DRY_FLOOR, oGi.height);
      a.y = a.gy;
      a.onRoad = oGi.surface === 'asphalt';
      return;
    }

    if (a._threat.active) {
      a.reactDelay -= dt;
      if (a.reactDelay <= 0) {
        a.reactDelay = 0;
        commitThreat(a);
      } else if (a.down <= 0 && !isLowProfile(a.state) && a.evadeT <= 0) {
        // A07 / P04: Visible startled freeze + smooth head turn toward threat before acting
        a.speed = Math.max(0, a.speed - dt * 10);
        react(a, cars, walker, env, dt);
        settle(a);
        return;
      }
    }

    const rainIntensity = (env && Number.isFinite(env.rainIntensity)) ? env.rainIntensity : ((env && env.rain) ? 1.0 : 0);
    const heavyRain = rainIntensity > 0.35;
    const rain = !!(env && env.rain) || heavyRain;
    const aliveUpright = a.down <= 0 && !isLowProfile(a.state);
    a.benchChatCooldown = Math.max(0, (a.benchChatCooldown || 0) - dt);
    a.shopVisitCooldown = Math.max(0, (a.shopVisitCooldown || 0) - dt);
    a.timeBarkCooldown = Math.max(0, (a.timeBarkCooldown || 0) - dt);
    a.encounterCooldown = Math.max(0, (a.encounterCooldown || 0) - dt);
    a.playerReactCooldown = Math.max(0, (a.playerReactCooldown || 0) - dt);

    // E06: Step scheduled 2-way conversation reply
    if (a.pendingReplyText) {
      if (!aliveUpright || a.panic > 0 || a.gone || !a.pendingReplyFrom || a.pendingReplyFrom.gone) {
        a.pendingReplyText = null;
        a.pendingReplyT = 0;
        a.pendingReplyFrom = null;
      } else {
        a.pendingReplyT -= dt;
        const from = a.pendingReplyFrom;
        const angR = Math.atan2(-(from.x - a.x), -(from.z - a.z)) - a.yaw;
        a.headTargetYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(angR), Math.cos(angR))));
        a.headHoldT = Math.max(a.headHoldT, 0.45);
        if (a.pendingReplyT <= 0) {
          const replyTxt = a.pendingReplyText;
          a.pendingReplyText = null;
          a.pendingReplyT = 0;
          a.pendingReplyFrom = null;
          if (npcBubbles && hypot2(a.x - lastFocusX, a.z - lastFocusZ) <= 26.0) {
            npcBubbles.spawn({
              ownerId: a.res.id,
              agent: a,
              text: replyTxt,
              category: 'chat',
              mood: 'chat',
              x: a.x,
              y: a.y,
              z: a.z,
              duration: 2.8,
            });
          }
          a.headHoldT = Math.max(a.headHoldT, 2.0);
        }
      }
    }

    // E08: Player-aware street reactions (horn blast, burnout/drift smoke, smoking/wrecked player car)
    if (
      env && aliveUpright && a.panic <= 0 && a.playerReactCooldown <= 0 && a.barkCooldown <= 0 &&
      (env.playerHorn || env.playerBurnout || env.playerSmoking)
    ) {
      const pxRef = (env.playerPos && Number.isFinite(env.playerPos.x)) ? env.playerPos.x : lastFocusX;
      const pzRef = (env.playerPos && Number.isFinite(env.playerPos.z)) ? env.playerPos.z : lastFocusZ;
      const pdx = pxRef - a.x, pdz = pzRef - a.z;
      const pd2 = pdx * pdx + pdz * pdz;
      if (pd2 < 16.0 * 16.0 && pd2 > 0.25) {
        const pang = Math.atan2(-pdx, -pdz) - a.yaw;
        a.headTargetYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(pang), Math.cos(pang))));
        a.headHoldT = Math.max(a.headHoldT, 2.0);
        a.playerReactCooldown = 8.0 + (a.res.id % 5) * 1.4;
        if (env.playerHorn) {
          emitBark(a, 'player_horn');
        } else if (env.playerSmoking) {
          emitBark(a, 'player_smoking');
        } else if (env.playerBurnout) {
          emitBark(a, (a.res.id & 1) === 0 ? 'player_burnout_cheer' : 'player_burnout_cough');
        }
      }
    }

    a.rainPose += ((rain && (a.mode === 'walk' || a.mode === 'shop_visit') && aliveUpright ? 1 : 0) - a.rainPose) * Math.min(1, dt * 6);
    const wantUmbrella = rain && a.res.hasUmbrella && aliveUpright && a.panic <= 0 && a.sit < 0.4 && !a.witnessState;
    a.umbrellaBlend += ((wantUmbrella ? 1 : 0) - a.umbrellaBlend) * Math.min(1, dt * 5);
    if (!rain) a.rainShelterTried = false;
    if (rain && !a.res.hasUmbrella && !a.rainShelterTried && aliveUpright && a.mode === 'walk' && a.panic <= 0) {
      a.rainShelterTried = true;
      let tookOpenDoor = false;
      // E07: In heavy rain (rainIntensity > 0.35), hurry toward nearby open walk-in doors first
      if (heavyRain && env && Array.isArray(env.openDoors) && env.openDoors.length > 0) {
        let bestDoor = null, bestD2 = 26 * 26;
        for (let di = 0; di < env.openDoors.length; di++) {
          const d = env.openDoors[di];
          if (!d || d.open === false) continue;
          const ddx = d.x - a.x, ddz = d.z - a.z, dd2 = ddx * ddx + ddz * ddz;
          if (dd2 < bestD2) { bestD2 = dd2; bestDoor = d; }
        }
        if (bestDoor) {
          a.mode = 'shop_visit';
          a.shopVisit = { phase: 'enter', door: bestDoor, timer: 8.0 + (a.res.id % 5), elapsed: 0, isRainShelter: true };
          a.shopVisitCooldown = 30 + (a.res.id % 9) * 2.5;
          tookOpenDoor = true;
        }
      }
      if (!tookOpenDoor) {
        const shelter = nearestShelter(region, a.x, a.z, 65);
        if (shelter) {
          const nearP = nearestSidewalkPlace(region, a.x, a.z, 45);
          if (nearP) {
            const shRoute = walkRoute(region, nearP, shelter, a.res.off);
            if (shRoute && shRoute.pts && shRoute.pts.length >= 2) {
              a.route = shRoute;
              a.dist = 0;
            }
          }
        }
      }
      if (a.barkCooldown <= 0 && (heavyRain ? (a.res.id % 3 === 0) : (a.res.id % 5 === 0))) {
        emitBark(a, heavyRain ? 'rain_heavy' : 'rain');
      }
    } else if (!rain && aliveUpright && a.barkCooldown <= 0 && a.timeBarkCooldown <= 0 && a.panic <= 0 && !a.encounterRole && ((a.res.id + frame) % 19 === 0)) {
      const tdx = a.x - lastFocusX, tdz = a.z - lastFocusZ;
      if (tdx * tdx + tdz * tdz <= 26.0 * 26.0) {
        emitBark(a, 'time_' + currentTimePeriod);
        a.timeBarkCooldown = 18.0 + (a.res.id % 9) * 2.5;
      }
    }

    // E07 + G04: Time-of-day weighted walk-in shop/cafe/bar visit when passing open doors
    if (
      a.mode === 'walk' && aliveUpright && a.panic <= 0 && !a.chatPartner && !a.witnessState && !a.onRoad &&
      a.shopVisitCooldown <= 0 && env && Array.isArray(env.openDoors) && env.openDoors.length > 0 &&
      ((a.res.id + frame) & 15) === 0
    ) {
      let bestDoor = null, bestScore = 11.5 * 11.5, bestUse = '';
      for (let di = 0; di < env.openDoors.length; di++) {
        const d = env.openDoors[di];
        if (!d || d.open === false) continue;
        const u = d.use ? String(d.use).toLowerCase() : '';
        if (u && u !== 'shop' && u !== 'cafe' && u !== 'bar' && u !== 'diner' && u !== 'store' && u !== 'bakery' && u !== 'market') continue;
        const ddx = d.x - a.x, ddz = d.z - a.z, dd2 = ddx * ddx + ddz * ddz;
        if (dd2 >= 11.5 * 11.5) continue;
        let preferred = false;
        if (currentTimePeriod === 'morning') preferred = (u === 'cafe' || u === 'diner' || u === 'shop' || u === 'bakery');
        else if (currentTimePeriod === 'midday') preferred = (u === 'cafe' || u === 'diner' || u === 'shop' || u === 'bakery' || u === 'market');
        else if (currentTimePeriod === 'evening') preferred = (u === 'bar' || u === 'diner');
        else if (currentTimePeriod === 'night') preferred = (u === 'bar');
        const score = preferred ? dd2 * 0.55 : dd2;
        if (score < bestScore) { bestScore = score; bestDoor = d; bestUse = u; }
      }
      if (bestDoor) {
        let visitChance = 0.24;
        if (currentTimePeriod === 'morning') {
          visitChance = (bestUse === 'cafe' || bestUse === 'diner' || bestUse === 'shop' || bestUse === 'bakery') ? 0.38 : 0.16;
        } else if (currentTimePeriod === 'midday') {
          visitChance = (bestUse === 'cafe' || bestUse === 'diner' || bestUse === 'shop') ? 0.30 : 0.22;
        } else if (currentTimePeriod === 'evening') {
          visitChance = (bestUse === 'bar' || bestUse === 'diner') ? 0.36 : 0.18;
        } else if (currentTimePeriod === 'night') {
          visitChance = (bestUse === 'bar') ? 0.42 : 0.08;
        }
        if (idHash(a.res.id + Math.floor(simTime * 0.1)) < visitChance) {
          a.mode = 'shop_visit';
          a.shopVisit = { phase: 'enter', door: bestDoor, timer: 6.0 + (a.res.id % 7), elapsed: 0, isRainShelter: false };
          a.shopVisitCooldown = 36 + (a.res.id % 11) * 3.0;
          if (a.barkCooldown <= 0) emitBark(a, 'shop_enter');
        } else {
          a.shopVisitCooldown = 12 + (a.res.id % 5) * 2.0;
        }
      }
    }

    if (a.fadeDir > 0) {
      a.fade = Math.min(1, a.fade + dt / (a.fadeDur || DOOR_FADE_SEC));
      if (a.fade >= 1) a.fadeDir = 0;
    } else if (a.fadeDir < 0) {
      a.fade = Math.max(0, a.fade - dt / (a.fadeDur || DOOR_FADE_SEC));
      a.speed = Math.max(0, a.speed - dt * 6);
      if (a.fade <= 0) { breakSocial(a); releaseSeat(a); a.gone = true; }
      return;
    }

    // Knocked down / ballistic launch / incapacitated physics
    if (isProneImmobile(a.state) || a.down > 0) {
      a.fallTime += dt;
      if (isProneImmobile(a.state)) a.incapTime += dt;
      const ox = a.x, oz = a.z;
      a.x += a.vx * dt;
      a.z += a.vz * dt;
      a.vy -= GRAVITY * dt;
      a.y += a.vy * dt;
      updateFallenSlope(a);
      const giFall = ground.getGroundInfo(a.x, a.z);
      a.onRoad = giFall.surface === 'asphalt';
      const overWater = isWater(giFall);
      const tgtPitch = a.targetPitch != null ? a.targetPitch : -Math.PI / 2;
      const tgtRoll = a.targetRoll != null ? a.targetRoll : 0;
      if (overWater) {
        const floatY = -0.25 + 0.04 * Math.sin(simTime * 2.2 + a.res.id);
        if (a.y <= floatY) {
          if (!a.inWater) {
            events.push({ type: 'splash', x: a.x, y: -0.05, z: a.z, speed: Math.hypot(a.vx, a.vy, a.vz) });
          }
          a.inWater = true;
          a.y = floatY;
          a.vy = 0;
          a.airborne = false;
          const wf = Math.exp(-dt * 2.5);
          a.vx *= wf; a.vz *= wf;
          a.spinVel *= Math.exp(-dt * 3.5);
          a.tumblePitch += (tgtPitch - a.tumblePitch) * Math.min(1, dt * 6);
          a.tumbleRoll += (tgtRoll - a.tumbleRoll) * Math.min(1, dt * 6);
          a.tumblePitchVel *= Math.exp(-dt * 6);
          a.tumbleRollVel *= Math.exp(-dt * 6);
          a.torsoGy = floatY;
          a.slopeNx = 0; a.slopeNy = 1; a.slopeNz = 0;
        } else {
          const f = Math.exp(-dt * 0.45);
          a.vx *= f; a.vz *= f;
          a.downYaw += a.spinVel * dt;
          a.tumblePitch += a.tumblePitchVel * dt;
          a.tumbleRoll += a.tumbleRollVel * dt;
          a.spinVel *= Math.exp(-dt * 1.8);
          a.tumblePitchVel *= Math.exp(-dt * 1.4);
          a.tumbleRollVel *= Math.exp(-dt * 1.6);
        }
      } else if (a.y <= a.gy) {
        a.inWater = false;
        a.y = a.gy;
        if (a.vy < -1.1) {
          // PROP-008: Secondary ground impact damage proportional to impact delta-v (> 6.5 m/s)
          const impactSpd = Math.abs(a.vy);
          if (impactSpd > 6.5) {
            const secDmg = Math.round((impactSpd - 6.5) * 4.5);
            a.hp = Math.max(0, a.hp - secDmg);
            events.push({ type: 'impact_secondary', kind: 'ground', x: a.x, y: a.gy, z: a.z, speed: impactSpd, damage: secDmg });
            if (a.hp <= 0 && !isProneImmobile(a.state)) {
              a.state = impactSpd > 11.0 ? 'deceased' : 'unconscious';
              a.down = Infinity;
              saveResidentHealth(a, a.state === 'deceased');
            }
          }
          a.vy = -a.vy * BOUNCE_RESTITUTION;
          a.tumblePitchVel *= 0.45;
          a.tumbleRollVel *= 0.45;
        } else {
          a.vy = 0;
          a.airborne = false;
        }
        const f = Math.exp(-dt * 4.5);
        a.vx *= f; a.vz *= f;
        a.spinVel *= Math.exp(-dt * 6);
        // PROP-011: Settle into impact-oriented prone/supine/lateral pose
        a.tumblePitch += (tgtPitch - a.tumblePitch) * Math.min(1, dt * 9);
        a.tumbleRoll += (tgtRoll - a.tumbleRoll) * Math.min(1, dt * 8);
        a.tumblePitchVel *= Math.exp(-dt * 8);
        a.tumbleRollVel *= Math.exp(-dt * 8);
      } else {
        const f = Math.exp(-dt * 0.45);
        a.vx *= f; a.vz *= f;
        a.downYaw += a.spinVel * dt;
        a.tumblePitch += a.tumblePitchVel * dt;
        a.tumbleRoll += a.tumbleRollVel * dt;
        a.spinVel *= Math.exp(-dt * 1.8);
        a.tumblePitchVel *= Math.exp(-dt * 1.4);
        a.tumbleRollVel *= Math.exp(-dt * 1.6);
      }
      if (cars && cars.length) {
        for (let i = 0; i < cars.length; i++) {
          const c = cars[i];
          const maxReach = 7 + hypot2(c.vx, c.vz) * dt;
          if (Math.abs(a.x - c.x) > maxReach || Math.abs(a.z - c.z) > maxReach) continue;
          if (sweptCarHit(a, c, dt, _hitScratch)) {
            const v = hypot2(c.vx, c.vz);
            // A05 / P08-P09: Continuous crush damage on downed & unconscious pedestrians at any speed > 0.15 m/s
            if (v > 0.15 && a.state !== 'dead' && a.state !== 'deceased') {
              applyVehicleCrush(a, c, dt, v, _hitScratch);
            }
            const pushScale = v > 0.15 ? 0.35 : 1.0;
            const ex = c.hw + R - Math.abs(_hitScratch.lx), ez = c.hl + R - Math.abs(_hitScratch.lz);
            if (ex < ez) { const s = Math.sign(_hitScratch.lx) || 1; a.x += _hitScratch.co * s * ex * pushScale; a.z -= _hitScratch.si * s * ex * pushScale; }
            else { const s = Math.sign(_hitScratch.lz) || 1; a.x += _hitScratch.si * s * ez * pushScale; a.z += _hitScratch.co * s * ez * pushScale; }
            if (!isProneImmobile(a.state) && v > 2.2 && a.hitCooldown <= 0) {
              applyCarImpact(a, c, _hitScratch.dx, _hitScratch.dz, v);
            } else if (v > 0.6) {
              const dl = hypot2(_hitScratch.dx, _hitScratch.dz) || 1;
              a.vx = c.vx * 0.55 + (_hitScratch.dx / dl) * Math.min(2.8, 0.6 + v * 0.12);
              a.vz = c.vz * 0.55 + (_hitScratch.dz / dl) * Math.min(2.8, 0.6 + v * 0.12);
              a.hitStamp = (a.hitStamp || 0) + 1;
              if (v > 3.0 && a.y <= a.gy + 0.1) {
                a.vy = Math.max(a.vy, Math.min(4.2, 0.7 + v * 0.16));
                a.airborne = true;
              }
              const sgn = a.res.id % 2 ? 1 : -1;
              a.spinVel += sgn * Math.min(2.8, v * 0.12);
              a.tumbleRollVel += sgn * Math.min(3.0, v * 0.14);
            }
          }
        }
      }
      if (settle(a)) {
        const bx = a.x - ox, bz = a.z - oz;
        if (hypot2(bx, bz) > 1e-4) {
          // PROP-008: Secondary wall impact damage
          const wallSpd = hypot2(a.vx, a.vz);
          if (wallSpd > 6.5) {
            const secDmg = Math.round((wallSpd - 6.5) * 4.5);
            a.hp = Math.max(0, a.hp - secDmg);
            events.push({ type: 'impact_secondary', kind: 'wall', x: a.x, y: a.y, z: a.z, speed: wallSpd, damage: secDmg });
            if (a.hp <= 0 && !isProneImmobile(a.state)) {
              a.state = wallSpd > 11.0 ? 'deceased' : 'unconscious';
              a.down = Infinity;
              saveResidentHealth(a, a.state === 'deceased');
            }
          }
          a.vx *= -0.25; a.vz *= -0.25;
        }
      }
      if (isProneImmobile(a.state)) return;
      if (a.inWater) {
        a.state = 'unconscious';
        saveResidentHealth(a, false);
        a.down = Infinity;
        return;
      }
      a.down -= dt;
      if (a.down <= 0 && a.y <= a.gy + 0.05) {
        // A04 / PROP-006: 4 progressive injury states (healthy, injured_limp/limping, leaning, crawling, critical/dead)
        a.state = a.hp < 20 ? 'crawling' : (a.hp < 45 ? 'leaning' : 'injured_limp');
        a.crawlTime = 0;
        a.down = 0;
        a.standBlend = a.state === 'crawling' ? 0 : 1;
        a.y = a.gy;
        a.vy = 0;
        a.vx = a.vz = 0;
        a.tumblePitch = 0;
        a.tumbleRoll = 0;
        a.panic = a.state === 'crawling' ? 0 : 4.5;
        saveResidentHealth(a, false);
      }
      return;
    }

    a.y = a.gy;

    // PROP-004 & PROP-006: Finite clinical cycle for crawling (sync downYaw, steer to sidewalk, decay to unconscious)
    if (a.state === 'crawling') {
      a.crawlTime += dt;
      a.downYaw = a.yaw + Math.PI;
      const cGi = ground.getGroundInfo(a.x, a.z);
      a.onRoad = cGi.surface === 'asphalt';
      if (a.onRoad) {
        a.hp = Math.max(0, a.hp - dt * 1.2);
      }
      if (a.hp <= 0 || a.crawlTime >= 18.0) {
        a.hp = 0;
        a.state = 'unconscious';
        a.down = Infinity;
        a.fallTime = 0.25;
        a.incapTime = 0;
        a.targetPitch = Math.PI / 2;
        a.tumblePitch = Math.PI / 2;
        a.targetRoll = 0;
        a.tumbleRoll = 0;
        saveResidentHealth(a, false);
        return;
      }
    }

    // Tier 1 light brush: brief upright stumble/recoil
    if (a.staggerT > 0) {
      a.staggerT = Math.max(0, a.staggerT - dt);
      const damp = Math.exp(-dt * 4.5);
      a.vx *= damp; a.vz *= damp;
      const sPrevX = a.x, sPrevZ = a.z;
      const sCandX = sPrevX + a.vx * dt, sCandZ = sPrevZ + a.vz * dt;
      const sSpd = hypot2(a.vx, a.vz);
      const sRes = constrainShoreline(a, sPrevX, sPrevZ, sCandX, sCandZ, sSpd > 0.01 ? a.vx / sSpd : 0, sSpd > 0.01 ? a.vz / sSpd : 0, sSpd * dt);
      a.x = sRes.x; a.z = sRes.z;
      if (sRes.blocked) { a.vx = sRes.tangX * sSpd * 0.7; a.vz = sRes.tangZ * sSpd * 0.7; }
      a.speed = hypot2(a.vx, a.vz);
      a.phase += dt * a.speed * 3.5;
      settle(a);
      const sGi = ground.getGroundInfo(a.x, a.z);
      a.gy = Math.max(WATER_DRY_FLOOR, sGi.height);
      a.y = a.gy;
      a.onRoad = sGi.surface === 'asphalt';
      if (a.staggerT <= 0 && a.state === 'stagger') {
        a.state = a.hp < 20 ? 'crawling' : (a.hp < 45 ? 'leaning' : (a.hp < 75 ? 'injured_limp' : 'normal'));
        if (a.state !== 'normal') saveResidentHealth(a, false);
      }
      react(a, cars, walker, env, dt);
      return;
    }

    // 2-Phase Dodge State Machine
    if (a.startleT > 0) {
      a.startleT = Math.max(0, a.startleT - dt);
      a.dodge = a.startleT + a.evadeT;
      a.speed = Math.max(0, a.speed - dt * 8);
      settle(a);
      react(a, cars, walker, env, dt);
      return;
    }
    if (a.evadeT > 0) {
      a.evadeT = Math.max(0, a.evadeT - dt);
      a.dodge = a.evadeT;
      const accelAlpha = Math.min(1, dt * 14);
      a.vx += (a.evadeVx - a.vx) * accelAlpha;
      a.vz += (a.evadeVz - a.vz) * accelAlpha;
      const dPrevX = a.x, dPrevZ = a.z;
      const dCandX = dPrevX + a.vx * dt, dCandZ = dPrevZ + a.vz * dt;
      const dSpd = hypot2(a.vx, a.vz);
      if (dSpd > 0.1) {
        const dRes = constrainShoreline(a, dPrevX, dPrevZ, dCandX, dCandZ, a.vx / dSpd, a.vz / dSpd, dSpd * dt);
        a.x = dRes.x; a.z = dRes.z;
        if (dRes.blocked) { a.vx = dRes.tangX * dSpd; a.vz = dRes.tangZ * dSpd; }
        const targetYaw = Math.atan2(-a.vx, -a.vz);
        let dYaw = targetYaw - a.yaw;
        dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
        const maxTurn = 12 * dt;
        a.yaw += Math.max(-maxTurn, Math.min(maxTurn, dYaw));
      }
      a.speed = dSpd;
      a.phase += dt * Math.min(11, dSpd * 2.4);
      settle(a);
      const dGi = ground.getGroundInfo(a.x, a.z);
      a.gy = Math.max(WATER_DRY_FLOOR, dGi.height);
      a.y = a.gy;
      a.onRoad = dGi.surface === 'asphalt';
      // A04: Re-project onto valid sidewalk route immediately when evadeT expires
      if (wasEvading && a.evadeT <= 0 && a.mode === 'walk' && a.route) {
        reprojectOnRoute(a);
      }
      react(a, cars, walker, env, dt);
      return;
    }
    a.dodge = 0;

    // Squaring up to the player after being shoved twice: walk up, shove back, give up if they leave
    if (a.confrontT > 0) {
      a.confrontT -= dt;
      a.shoveBackCd = Math.max(0, a.shoveBackCd - dt);
      // A driver whose car the player hit argues with the player's car when the player is still in it
      const carTgt = !walker && a.isDriver && env && env.playerPos && Number.isFinite(env.playerPos.x) ? env.playerPos : null;
      const tgt = walker || carTgt;
      const reach = carTgt ? 2.6 : 1.05;
      const cdx = tgt ? tgt.x - a.x : 0, cdz = tgt ? tgt.z - a.z : 0, cd = hypot2(cdx, cdz);
      if (!tgt || a.panic > 0 || a.down > 0 || cd > (carTgt ? 18 : 14) || cd < 1e-3) {
        a.confrontT = 0;
        if (a.route) reprojectOnRoute(a);
      } else {
        let dy = Math.atan2(-cdx, -cdz) - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        a.yaw += dy * Math.min(1, dt * 10);
        a.headTargetYaw = 0; a.headHoldT = 0.3;
        if (cd > reach) {
          const step = Math.min(cd - (reach - 0.1), 2.4 * dt);
          let ux = cdx / cd, uz = cdz / cd;
          // a post or a bin in the way: go round it instead of walking into it on the spot
          if (a.sideStepT > 0) {
            a.sideStepT -= dt;
            const sg = a.res.id % 2 ? 1 : -1;
            ux += -uz * sg * 0.9; uz += (cdx / cd) * sg * 0.9;
            const ul = hypot2(ux, uz) || 1; ux /= ul; uz /= ul;
          }
          const sx0 = a.x, sz0 = a.z;
          const cRes = constrainShoreline(a, a.x, a.z, a.x + ux * step, a.z + uz * step, ux, uz, step);
          a.x = cRes.x; a.z = cRes.z;
          a.speed = 2.4;
          a.phase += dt * 7;
          settle(a);
          const gained = ((a.x - sx0) * cdx + (a.z - sz0) * cdz) / cd;
          if (gained < step * 0.25 && !(a.sideStepT > 0)) a.sideStepT = 0.8;
        } else {
          a.speed = 0;
          if (a.shoveBackCd <= 0 && carTgt) {
            // Bangs on the player's car and yells; keep it up long enough and they call it in
            a.shoveBackCd = 2.2;
            events.push({ type: 'driver_bang', x: a.x, z: a.z, dx: cdx / cd, dz: cdz / cd, attackerId: a.res.id });
            emitBark(a, 'driver_angry', true);
            a.driverBangs = (a.driverBangs || 0) + 1;
            if (a.driverBangs === 3 && a.copCallT <= 0) { a.shoveX = a.x; a.shoveZ = a.z; a.copCallT = 2.5; }
          } else if (a.shoveBackCd <= 0 && a.fightT > 0 && walker) {
            // in a real fight they throw punches, not shoves: left, right, a pause to circle
            a.punchSide = -a.punchSide;
            a.punchT = 0.32;
            a.punchCount = (a.punchCount || 0) + 1;
            a.shoveBackCd = a.punchCount % 3 === 0 ? 1.4 : 0.55;
            const temper = a.res.personality ? a.res.personality.temper : 0.5;
            events.push({ type: 'ped_punch', x: a.x, z: a.z, dx: cdx / cd, dz: cdz / cd, attackerId: a.res.id, damage: Math.round(6 + temper * 6) });
            if (a.punchCount % 3 === 1) emitBark(a, 'confront', true);
          } else if (a.shoveBackCd <= 0) {
            a.shoveBackCd = 1.8;
            events.push({ type: 'ped_shove', x: a.x, z: a.z, dx: cdx / cd, dz: cdz / cd, attackerId: a.res.id });
            emitBark(a, a.isDriver ? 'driver_angry' : 'confront', true);
          }
        }
        settle(a);
        const cGi = ground.getGroundInfo(a.x, a.z);
        a.gy = Math.max(WATER_DRY_FLOOR, cGi.height);
        a.y = a.gy;
        a.onRoad = cGi.surface === 'asphalt';
        react(a, cars, walker, env, dt);
        return;
      }
    }

    // Witness / Heckle / Observe / Check-Victim / Call-Help behavior + PROP-009 emergency_call dispatch
    if (a.witnessState && a.witnessT > 0) {
      a.witnessT -= dt;
      const tgt = a.witnessTarget;
      const tgtInvalid = (a.witnessState === 'check_victim' || a.witnessState === 'call_help') &&
        (!tgt || tgt.gone || !isProneImmobile(tgt.state));
      if (a.witnessT <= 0 || a.panic > 0 || tgtInvalid) {
        a.witnessState = '';
        a.witnessTarget = null;
        a.witnessCallElapsed = 0;
        a.witnessCallSent = false;
        a.witnessCooldown = 8.0;
        if (a.phoneT > 0 && a.panic > 0) a.phoneT = 0;
      } else {
        a.speed = Math.max(0, a.speed - dt * 6);
        const witCourage = a.res.personality ? a.res.personality.courage : (a.res.bravery != null ? a.res.bravery : 0.5);
        if (tgt) {
          const tdx = tgt.x - a.x, tdz = tgt.z - a.z;
          const td = hypot2(tdx, tdz);
          const faceYaw = Math.atan2(-tdx, -tdz);
          let dy = faceYaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          a.yaw += dy * Math.min(1, dt * 8);
          if (a.witnessState === 'check_victim') {
            // A10 / P18: Helper approach & victim drag steer around vehicle OBBs (never clip through cars)
            const safeTraffic = !tgt.onRoad || !roadBusy(tgt.x, tgt.z, cars);
            if (td > 2.15 && safeTraffic) {
              const dirW = whiskerAvoid(a, tdx / td, tdz / td, cars);
              const step = Math.min(td - 1.85, 1.45 * dt);
              const candX = a.x + dirW[0] * step, candZ = a.z + dirW[1] * step;
              const sRes = constrainShoreline(a, a.x, a.z, candX, candZ, dirW[0], dirW[1], step);
              a.x = sRes.x; a.z = sRes.z;
              a.speed = 1.45;
              a.phase += dt * 5.2;
            } else if (td <= 2.35 && witCourage >= 0.70 && tgt.onRoad && safeTraffic) {
              if (findSidewalkGoal(tgt, _swGoal)) {
                const dragDir = whiskerAvoid(tgt, _swGoal[0], _swGoal[1], cars);
                const dragSpd = 0.95 * dt;
                const nxT = tgt.x + dragDir[0] * dragSpd;
                const nzT = tgt.z + dragDir[1] * dragSpd;
                const nxA = a.x + dragDir[0] * dragSpd;
                const nzA = a.z + dragDir[1] * dragSpd;
                let carBlocked = false;
                if (cars && cars.length) {
                  for (let ci = 0; ci < cars.length; ci++) {
                    const car = cars[ci];
                    if (Math.abs(nxT - car.x) > 5.0 || Math.abs(nzT - car.z) > 5.0) continue;
                    const co = Math.cos(car.yaw || 0), si = Math.sin(car.yaw || 0);
                    const lxT = (nxT - car.x) * co - (nzT - car.z) * si;
                    const lzT = (nxT - car.x) * si + (nzT - car.z) * co;
                    const lxA = (nxA - car.x) * co - (nzA - car.z) * si;
                    const lzA = (nxA - car.x) * si + (nzA - car.z) * co;
                    if ((Math.abs(lxT) < car.hw + R + 0.35 && Math.abs(lzT) < car.hl + R + 0.35) ||
                        (Math.abs(lxA) < car.hw + R + 0.35 && Math.abs(lzA) < car.hl + R + 0.35)) {
                      carBlocked = true;
                      break;
                    }
                  }
                }
                const giDrag = ground.getGroundInfo(nxT, nzT);
                if (!carBlocked && !isWater(giDrag)) {
                  tgt.x = nxT; tgt.z = nzT; tgt.gy = giDrag.height; tgt.y = giDrag.height;
                  tgt.onRoad = giDrag.surface === 'asphalt';
                  a.x = nxA; a.z = nzA;
                  a.speed = 0.95;
                  a.phase += dt * 3.8;
                }
              }
            }
          }
        }
        if (a.witnessState === 'call_help') {
          // A03: Caller steps onto nearest sidewalk before dialing
          const callGi = ground.getGroundInfo(a.x, a.z);
          a.onRoad = callGi.surface === 'asphalt';
          if (a.onRoad && a.witnessCallElapsed < 2.5) {
            findSidewalkGoal(a, _swGoal);
            const step = 1.8 * dt;
            const sRes = constrainShoreline(a, a.x, a.z, a.x + _swGoal[0] * step, a.z + _swGoal[1] * step, _swGoal[0], _swGoal[1], step);
            a.x = sRes.x; a.z = sRes.z;
            a.speed = 1.8;
            a.phase += dt * 6.0;
            a.yaw = Math.atan2(-_swGoal[0], -_swGoal[1]);
          } else {
            a.phoneT = Math.max(a.phoneT, 0.5);
            a.witnessCallElapsed += dt;
          }
          // A03 & A08: Emit single emergency_call event (no duplicate window.dispatchEvent) + wanted_alert escalation
          if (!a.witnessCallSent && a.witnessCallElapsed >= 3.0 && tgt) {
            a.witnessCallSent = true;
            if (!tgt.emergencyCalled) {
              tgt.emergencyCalled = true;
              tgt.emsDispatched = true;
              tgt.emergencyTimer = EMS_PERSIST_FALLBACK_SEC;
              emitBark(a, 'call', false);
              const emEvt = { type: 'emergency_call', x: tgt.x, z: tgt.z, victimId: tgt.res.id, callerId: a.res.id };
              // A06 / P03: Only emit HUD-visible emergency_call event if <= 35 m or involves player (no 150 m spam)
              if (tgt.lastHitByPlayer === true || hypot2(tgt.x - lastFocusX, tgt.z - lastFocusZ) <= HUD_TOAST_RADIUS) {
                events.push(emEvt);
              }
              if (opts.onEmergencyCall) opts.onEmergencyCall(emEvt);
              // A08 / B04: Witness-driven wanted/heat escalation only when victim was hit by player
              if (tgt.lastHitByPlayer === true) {
                wantedLevel = Math.min(5, wantedLevel + 1);
                wantedDecayT = 90.0;
                events.push({
                  type: 'wanted_alert',
                  levelDelta: 1,
                  wantedLevel,
                  x: tgt.x,
                  z: tgt.z,
                  victimId: tgt.res.id,
                  callerId: a.res.id,
                });
              }
            }
          }
        }
        settle(a);
        react(a, cars, walker, env, dt);
        return;
      }
    }

    const acts = a.s.acts, act = acts[a.k], m = minute - a.s.day * DAY;

    // E07: Walk-in shop/cafe/bar visit & rain shelter state
    if (a.mode === 'shop_visit') {
      const sv = a.shopVisit;
      if (!sv || !sv.door || a.panic > 0 || !aliveUpright) {
        a.mode = 'walk';
        a.shopVisit = null;
        if (a.fade < 0.5) { a.fade = 1; a.fadeDir = 0; }
      } else {
        const door = sv.door;
        const dnx = Number.isFinite(door.nx) ? door.nx : 0;
        const dnz = Number.isFinite(door.nz) ? door.nz : 1;
        sv.elapsed = (sv.elapsed || 0) + dt;
        if (sv.phase === 'enter') {
          const tx = door.x, tz = door.z;
          const ddx = tx - a.x, ddz = tz - a.z, dd = hypot2(ddx, ddz);
          const walkSpd = sv.isRainShelter ? 2.15 : 1.35;
          if (dd <= 0.65 || sv.elapsed > 10.0) {
            if (env && typeof env.onPedDoorPass === 'function') env.onPedDoorPass(door.x, door.z);
            a.x = door.x - dnx * 1.1;
            a.z = door.z - dnz * 1.1;
            sv.phase = 'inside';
            sv.elapsed = 0;
            a.speed = 0;
            a.fade = 0;
            a.fadeDir = 0;
          } else {
            const step = Math.min(dd, walkSpd * dt);
            a.x += (ddx / dd) * step;
            a.z += (ddz / dd) * step;
            a.speed = walkSpd;
            a.phase += dt * walkSpd * 4.4;
            const targetYaw = Math.atan2(-ddx, -ddz);
            let dy = targetYaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
            a.yaw += dy * Math.min(1, dt * 8);
            a.gy = ground.getGroundInfo(a.x, a.z).height;
            a.gyT = 1;
          }
          react(a, cars, walker, env, dt);
          return;
        } else if (sv.phase === 'inside') {
          sv.timer -= dt;
          a.speed = 0;
          a.fade = 0;
          // Exit after 6-12 s (or wait a bit longer if sheltering from heavy rain)
          if (sv.timer <= 0 && (!sv.isRainShelter || !heavyRain || sv.timer < -6.0)) {
            sv.phase = 'exit';
            sv.elapsed = 0;
            a.x = door.x;
            a.z = door.z;
            a.yaw = Math.atan2(-dnx, -dnz);
            a.fade = 0.05;
            a.fadeDir = 1;
            a.fadeDur = DOOR_FADE_SEC;
            a.doorStepT = 0.45;
            if (env && typeof env.onPedDoorPass === 'function') env.onPedDoorPass(door.x, door.z);
            emitBark(a, 'shop_exit');
          }
          return;
        } else if (sv.phase === 'exit') {
          const tx = door.x + dnx * 1.65, tz = door.z + dnz * 1.65;
          const ddx = tx - a.x, ddz = tz - a.z, dd = hypot2(ddx, ddz);
          const walkSpd = 1.25;
          if (dd <= 0.45 || sv.elapsed > 3.0) {
            a.mode = 'walk';
            a.shopVisit = null;
          } else {
            const step = Math.min(dd, walkSpd * dt);
            a.x += (ddx / dd) * step;
            a.z += (ddz / dd) * step;
            a.speed = walkSpd;
            a.phase += dt * walkSpd * 4.4;
            const targetYaw = Math.atan2(-ddx, -ddz);
            let dy = targetYaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
            a.yaw += dy * Math.min(1, dt * 8);
            a.gy = ground.getGroundInfo(a.x, a.z).height;
            a.gyT = 1;
          }
          react(a, cars, walker, env, dt);
          return;
        }
      }
    }

    if (a.mode === 'rest') {
      if (a.seat) {
        const sdx = a.seat.x - a.x, sdz = a.seat.z - a.z;
        const distToSeat = hypot2(sdx, sdz);
        if (distToSeat > 0.015) {
          const step = Math.min(distToSeat, Math.max(1.8 * dt, distToSeat * Math.min(1, dt * 7)));
          a.x += (sdx / distToSeat) * step;
          a.z += (sdz / distToSeat) * step;
          if (distToSeat > 0.18) {
            a.speed = Math.min(1.3, distToSeat * 3);
            a.phase += dt * a.speed * 4.4;
            const approachYaw = Math.atan2(-sdx, -sdz);
            let dy = approachYaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
            a.yaw += dy * Math.min(1, dt * 9);
            a.sit = Math.max(0, a.sit - dt * 4);
          } else {
            a.speed = 0;
            let dy = a.seat.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
            a.yaw += dy * Math.min(1, dt * 10);
            a.sit += (a.seat.sit - a.sit) * Math.min(1, dt * 6);
          }
          a.gy = ground.getGroundInfo(a.x, a.z).height;
          a.gyT = 1;
        } else {
          a.x = a.seat.x;
          a.z = a.seat.z;
          let dy = a.seat.yaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
          a.yaw = Math.abs(dy) < 0.02 ? a.seat.yaw : a.yaw + dy * Math.min(1, dt * 10);
          a.sit += (a.seat.sit - a.sit) * Math.min(1, dt * 6);
          a.speed = 0;
        }
      } else {
        a.sit = Math.max(0, a.sit - dt * 4);
        a.speed = 0;
      }
      if (a.phoneT > 0) a.phoneT = Math.max(0, a.phoneT - dt);
      else if (!rain && a.phoneCooldown <= 0 && a.panic <= 0) {
        a.phoneT = 4.5 + (a.res.id % 5) * 0.9;
        a.phoneCooldown = 18 + (a.res.id % 7) * 3;
      }
      // G05: Lightweight ambient street encounter micro-roles (busker / commuter_phone / breakdown_wait)
      if (a.encounterRole && aliveUpright && a.panic <= 0 && !rain) {
        const er = a.encounterRole;
        if (er === 'busker' && a.sit < 0.5) {
          a.yaw = a.encounterOriginYaw + Math.sin(simTime * 3.2 + a.res.id) * 0.22;
          a.headTargetYaw = Math.sin(simTime * 2.4 + a.res.id) * 0.35;
          a.headHoldT = Math.max(a.headHoldT, 0.25);
          a.phoneT = 0;
        } else if (er === 'commuter_phone' || er === 'breakdown_wait') {
          if (er === 'commuter_phone') {
            a.phoneT = Math.max(a.phoneT, 1.5);
          } else {
            a.phoneT = Math.sin(simTime * 0.45 + a.res.id) > -0.2 ? Math.max(a.phoneT, 1.2) : 0;
            a.headTargetYaw = Math.sin(simTime * 1.4 + a.res.id) * 0.65;
            a.headHoldT = Math.max(a.headHoldT, 0.25);
          }
          if (a.sit < 0.5) {
            const paceAmp = er === 'breakdown_wait' ? 0.70 : 0.60;
            const paceFreq = er === 'breakdown_wait' ? 1.15 : 0.95;
            const paceAng = simTime * paceFreq + a.res.id * 1.3;
            const offset = Math.sin(paceAng) * paceAmp;
            const tangX = Math.cos(a.encounterOriginYaw);
            const tangZ = -Math.sin(a.encounterOriginYaw);
            const targetX = a.encounterOriginX + tangX * offset;
            const targetZ = a.encounterOriginZ + tangZ * offset;
            const giPace = ground.getGroundInfo(targetX, targetZ);
            if (!isWater(giPace) && giPace.surface !== 'asphalt') {
              const pdxP = targetX - a.x, pdzP = targetZ - a.z;
              const pLen = hypot2(pdxP, pdzP);
              a.x = targetX;
              a.z = targetZ;
              a.gy = giPace.height;
              a.gyT = 1;
              const paceVel = Math.abs(Math.cos(paceAng)) * paceAmp * paceFreq;
              a.speed = paceVel;
              if (paceVel > 0.08) a.phase += dt * paceVel * 4.4;
              if (pLen > 0.002) {
                const pYaw = Math.atan2(-pdxP, -pdzP);
                let dyP = pYaw - a.yaw; dyP = Math.atan2(Math.sin(dyP), Math.cos(dyP));
                a.yaw += dyP * Math.min(1, dt * 6);
              }
            }
          }
        }
        if (a.encounterCooldown <= 0 && a.barkCooldown <= 0) {
          const epdx = lastFocusX - a.x, epdz = lastFocusZ - a.z;
          if (epdx * epdx + epdz * epdz <= 18.0 * 18.0) {
            const barkKind = er === 'busker' ? 'encounter_busker' : (er === 'commuter_phone' ? 'encounter_phone' : 'encounter_breakdown');
            emitBark(a, barkKind);
            a.encounterCooldown = 16.0 + (a.res.id % 7) * 2.2;
          }
        }
      }
      if (a.busWait && !watchedByPlayer(a, 55)) {
        // gone on the bus once the player is not watching
        a.busWait = false;
        markInside(a);
        releaseSeat(a);
        a.fadeDir = -1; a.fadeDur = DOOR_FADE_SEC;
        return;
      }
      if (m >= act.until || a.restLeft || (rain && act.stay === 'sit')) {
        a.busWait = false;
        releaseSeat(a);
        a.encounterRole = null;
        a.phoneT = 0;
        if (a.k + 1 >= acts.length) { a.gone = true; return; }
        a.k++;
        a.route = route(a.res, a.s, a.k);
        a.dist = 0; a.mode = 'walk'; a.restLeft = false;
        if (!a.route || !a.route.pts || a.route.pts.length === 0) { a.gone = true; return; }
      }
      if (walker) {
        const dx = a.x - walker.x, dz = a.z - walker.z, d = hypot2(dx, dz);
        if (d < R + 0.35) {
          const pen = R + 0.35 - d;
          const nx = d > 1e-4 ? dx / d : Math.sin(a.yaw);
          const nz = d > 1e-4 ? dz / d : Math.cos(a.yaw);
          walker.x -= nx * pen;
          walker.z -= nz * pen;
          const ang = Math.atan2(dx, dz) - a.yaw;
          a.headTargetYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(ang), Math.cos(ang))));
          a.headHoldT = 1.2;
        }
      }
      react(a, cars, walker, env, dt);
      return;
    }

    // Sidewalk conversation pause
    if (a.chatT > 0 && a.chatPartner) {
      const p = a.chatPartner;
      const chatDist = hypot2(p.x - a.x, p.z - a.z);
      a.chatT -= dt;
      if (
        a.chatT <= 0 || chatDist > 2.8 || rain || a.panic > 0 ||
        p.gone || p.down > 0 || isLowProfile(p.state) || p.panic > 0 || p.witnessState
      ) {
        breakSocial(a);
        a.chatCooldown = 14 + (a.res.id % 7) * 2.5;
      } else {
        a.speed = Math.max(0, a.speed - dt * 6);
        const cdx = p.x - a.x, cdz = p.z - a.z;
        const faceYaw = Math.atan2(-cdx, -cdz);
        let dy = faceYaw - a.yaw; dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        a.yaw += dy * Math.min(1, dt * 7);
        a.onRoad = false;
        react(a, cars, walker, env, dt);
        return;
      }
    }

    const hurry = a.res.hurry != null ? a.res.hurry : 0.5;
    if (a.phoneT > 0) {
      a.phoneT = Math.max(0, a.phoneT - dt);
      if (rain || a.panic > 0 || a.onRoad) a.phoneT = 0;
    } else if (!rain && a.panic <= 0 && !a.onRoad && a.phoneCooldown <= 0 && a.res.carryProp !== 'coffee') {
      a.phoneT = 3.5 + (a.res.id % 4) * 0.8;
      a.phoneCooldown = (22 - hurry * 8) + (a.res.id % 9) * 2.4;
    }

    a.sit = Math.max(0, a.sit - dt * 3);
    const r = a.route;
    if (!r || !r.pts || r.pts.length === 0) {
      if (a.k + 1 < acts.length) {
        a.k++;
        a.route = route(a.res, a.s, a.k);
        a.dist = 0;
      }
      if (!a.route || !a.route.pts || a.route.pts.length === 0) { a.gone = true; return; }
    }
    const activeR = a.route;
    if (activeR.pts.length < 2 || activeR.len <= 0.01) {
      if (act.stay === 'inside' && act.bus && watchedByPlayer(a)) {
        // the bus has not come yet as far as the player can tell: keep waiting at the stop
        a.mode = 'rest';
        a.seat = claimSeat(a.res, act.place);
        a.seatKey = a.seat.key;
        a.busWait = true;
        return;
      }
      if (act.stay === 'inside') { markInside(a); a.fadeDir = -1; a.fadeDur = DOOR_FADE_SEC; return; }
      a.mode = 'rest';
      a.seat = claimSeat(a.res, act.place);
      a.seatKey = a.seat.key;
      assignEncounterRole(a, act.place);
      return;
    }

    const here = routeAt(activeR, a.dist, _herePt);
    const segCross = !!(activeR.pts[here.i] && activeR.pts[here.i].cross);
    // how far the walker trails the point their route progress says they are at
    const lag = hypot2(here.x - a.x, here.z - a.z);

    // Continuous curb-zone scan with explicit crosswalk nodeId + clearance margin (PROP-023 & PROP-024)
    if (!a.onRoad && a.panic <= 0 && a.fleeT <= 0 && !segCross && a.state !== 'crawling') {
      const scanSpan = Math.max(1.8, a.speed * 0.9);
      let crossIdx = -1;
      for (let st = 1; st <= 4; st++) {
        const probeS = Math.min(activeR.len, a.dist + (scanSpan * st) * 0.25);
        const ahead = routeAt(activeR, probeS, _aheadPt);
        if (activeR.pts[ahead.i] && activeR.pts[ahead.i].cross) {
          crossIdx = ahead.i;
          break;
        }
      }
      if (crossIdx >= 1 && activeR.pts[crossIdx - 1]) {
        // A07 / P11: Check ALL crosswalk segments at this intersection (not just the first/partial segment)
        const segCount = crosswalkSegmentsAt(activeR, crossIdx, _crossSegs);
        const firstCrossIdx = segCount > 0 ? _crossSegs[0] : crossIdx;
        const effSpeed = a.res.speed * (a.state === 'injured_limp' ? 0.55 : 1);
        let totalCrossWidth = 0;
        let redSignal = false;
        let busy = false;
        const nChecks = segCount > 0 ? segCount : 1;
        for (let ci = 0; ci < nChecks; ci++) {
          const sIdx = segCount > 0 ? _crossSegs[ci] : crossIdx;
          const p0 = activeR.pts[sIdx - 1], p1 = activeR.pts[sIdx];
          if (!p0 || !p1) continue;
          totalCrossWidth += hypot2(p1.x - p0.x, p1.z - p0.z);
        }
        for (let ci = 0; ci < nChecks; ci++) {
          const sIdx = segCount > 0 ? _crossSegs[ci] : crossIdx;
          const p0 = activeR.pts[sIdx - 1], p1 = activeR.pts[sIdx];
          if (!p0 || !p1) continue;
          if (signalForbidsCrossing(p0, p1, effSpeed, totalCrossWidth)) redSignal = true;
          if (roadBusy((p0.x + p1.x) * 0.5, (p0.z + p1.z) * 0.5, cars) || roadBusy(p1.x, p1.z, cars)) busy = true;
          if (redSignal && busy) break;
        }
        crossIdx = firstCrossIdx;
        const pairWaiting = a.persistentPair && a.pairPartner && a.pairPartner.wait > 0.1;
        // A06 / B08: Crosswalk stop-line queuing via sepGrid 3x3 spatial query (O(1) vs O(N))
        let queueBlocked = false;
        const fwx = -Math.sin(a.yaw), fwz = -Math.cos(a.yaw);
        const qgx = Math.floor(a.x / SEP_CELL), qgz = Math.floor(a.z / SEP_CELL);
        for (let ox = -1; ox <= 1 && !queueBlocked; ox++) {
          for (let oz = -1; oz <= 1 && !queueBlocked; oz++) {
            const qCell = sepGrid.get((qgx + ox + 4096) * 8192 + (qgz + oz + 4096));
            if (!qCell) continue;
            for (let qi = 0; qi < qCell.length; qi++) {
              const oq = qCell[qi];
              if (oq === a || oq.wait <= 0.1 || oq.gone) continue;
              const qdx = oq.x - a.x, qdz = oq.z - a.z;
              const qd2 = qdx * qdx + qdz * qdz;
              if (qd2 < 1.25 && qd2 > 0.04 && (qdx * fwx + qdz * fwz) > 0.35) {
                queueBlocked = true;
                break;
              }
            }
          }
        }
        if (redSignal || busy || pairWaiting || queueBlocked) {
          // PROP-024: Wait cleanly behind the curb (0.55 m clearance margin)
          const curbS = Math.max(0, (activeR.cum[crossIdx - 1] || 0) - 0.55);
          if (a.dist > curbS) a.dist = curbS;
          a.wait += dt;
          a.speed = Math.max(0, a.speed - dt * 5.5);
          a.mode = 'walk';
          // A07 / P10: Smooth damped look-at approaching traffic (or calm left/right scan, no robotic wag)
          let lookYaw = (((Math.floor(a.wait * 0.45) + a.res.id) & 1) === 0 ? 0.62 : -0.62);
          if (cars && cars.length) {
            let bestCarD2 = 24 * 24;
            for (let ci = 0; ci < cars.length; ci++) {
              const cc = cars[ci];
              const cdx = cc.x - a.x, cdz = cc.z - a.z;
              const cd2 = cdx * cdx + cdz * cdz;
              if (cd2 < bestCarD2) {
                bestCarD2 = cd2;
                const cang = Math.atan2(-cdx, -cdz) - a.yaw;
                lookYaw = Math.max(-MAX_HEAD_YAW, Math.min(MAX_HEAD_YAW, Math.atan2(Math.sin(cang), Math.cos(cang))));
              }
            }
          }
          a.headTargetYaw = lookYaw;
          a.headHoldT = 0.45;
          settle(a);
          react(a, cars, walker, env, dt);
          return;
        }
      }
    }
    if (!segCross) a.wait = 0;
    if (a.fleeT > 0 || a.state === 'crawling') {
      a.onRoad = giLite(a.x, a.z).surface === 'asphalt';
    } else {
      a.onRoad = segCross;
    }

    const injuredScale = a.state === 'crawling' ? 0.28 : a.state === 'leaning' ? 0.42 : (a.state === 'injured_limp' || a.state === 'injured' || a.state === 'limping') ? 0.58 : 1;
    const phoneScale = a.phoneT > 0 ? 0.78 : 1;
    const todSpeedScale = currentTimePeriod === 'morning' ? 1.12 : (currentTimePeriod === 'evening' ? 0.94 : 1.0);
    let baseSpeed = (a.panic > 0 && a.state !== 'crawling' ? RUN : a.res.speed * todSpeedScale * (rain ? 1.25 : 1) * phoneScale) * injuredScale;
    if (a.pairPartner && !a.pairPartner.gone && a.panic <= 0) {
      baseSpeed = baseSpeed * 0.5 + Math.max(0.85, a.pairPartner.speed) * 0.5;
    }
    // PROP-024: Emergency acceleration if light turns green for cars while pedestrian is still on crosswalk
    let want = baseSpeed * (a.onRoad ? 1.35 : 1);
    if (segCross && a.state !== 'crawling' && here.i >= 1 && crosswalkSignalActiveForCars(activeR.pts[here.i - 1], activeR.pts[here.i])) {
      want = Math.max(want, Math.max(2.6, a.res.speed * 1.85) * injuredScale);
    }
    a.speed += Math.max(-6 * dt, Math.min(3 * dt, want - a.speed));

    let tx = 0, tz = 0, tl = 0;
    if (a.state === 'crawling' && a.onRoad) {
      // A04: 3-ring radial sidewalk finder (3.0 m, 6.5 m, 10.5 m) cached in a.crawlGoalX/Z for 2.0 s
      const foundSw = findSidewalkGoal(a, _swGoal);
      tx = _swGoal[0]; tz = _swGoal[1]; tl = foundSw ? 1 : 0.5;
    } else if (a.fleeT > 0) {
      // PROP-001: 5-ray sidewalk-biased escape fan
      // The 10-probe fan is re-aimed about 7 times a second, not every frame.
      a.escT -= dt;
      if (a.escT <= 0 || a.escSrcX !== a.fleeX || a.escSrcZ !== a.fleeZ) {
        const esc = computeEscapeDir(a, cars, _escOut);
        a.escX = esc[0]; a.escZ = esc[1]; a.escSrcX = a.fleeX; a.escSrcZ = a.fleeZ;
        a.escT = 0.12 + (a.res.id % 5) * 0.01;
      }
      tx = a.escX; tz = a.escZ; tl = 1;
      if (a.fleeSlideT > 0) {
        const w = Math.min(1, a.fleeSlideT * 2.5);
        tx = tx * (1 - w * 0.85) + a.fleeSlideX * (w * 0.85);
        tz = tz * (1 - w * 0.85) + a.fleeSlideZ * (w * 0.85);
        const sl = hypot2(tx, tz) || 1;
        tx /= sl; tz /= sl;
      }
    } else {
      const target = routeAt(activeR, Math.min(activeR.len, a.dist + 1.6), _targetPt);
      tx = target.x - a.x; tz = target.z - a.z;
      tl = hypot2(tx, tz);
      if (tl > 0.01) { tx /= tl; tz /= tl; }
    }

    // A06: Paired social walker gentle cohesion
    if (a.pairPartner && !a.pairPartner.gone && a.panic <= 0 && a.fleeT <= 0 && tl > 0.01) {
      const pdx = a.pairPartner.x - a.x, pdz = a.pairPartner.z - a.z;
      const pd = hypot2(pdx, pdz);
      if (pd > 1.35 && pd < 4.5) {
        tx = tx * 0.82 + (pdx / pd) * 0.18;
        tz = tz * 0.82 + (pdz / pd) * 0.18;
        const pl = hypot2(tx, tz) || 1;
        tx /= pl; tz /= pl;
      }
    }
    // PROP-002 + A06: Lookahead steering + 3-whisker (0°, ±35°, 1.8 m) ORCA-lite avoidance against cars/walls
    if ((!a.onRoad || a.fleeT > 0) && a.doorStepT <= 0) {
      const st = lookaheadSteer(a, tx, tz, a.fleeT > 0 ? 2.2 : 1.1);
      tx = st[0]; tz = st[1];
      const wh = whiskerAvoid(a, tx, tz, cars);
      tx = wh[0]; tz = wh[1];
    }

    const prevX = a.x, prevZ = a.z;
    const preX = prevX + tx * a.speed * dt, preZ = prevZ + tz * a.speed * dt;
    const shore = constrainShoreline(a, prevX, prevZ, preX, preZ, tx, tz, a.speed * dt);
    a.x = shore.x; a.z = shore.z;
    if (shore.blocked) {
      tx = shore.tangX; tz = shore.tangZ; tl = 1;
      if (a.fleeT > 0) {
        a.fleeSlideX = shore.tangX;
        a.fleeSlideZ = shore.tangZ;
        a.fleeSlideT = Math.max(a.fleeSlideT, 0.85);
      }
    }
    // route progress only runs ahead while the walker keeps up: a walker held back by a wall or a
    // bench used to keep "walking" on the spot while their progress ran off to the end of the route
    if (a.fleeT <= 0 && a.state !== 'crawling' && lag < 2.5) a.dist = Math.min(activeR.len, a.dist + a.speed * dt * (tl > 3 ? 0.6 : 1));
    if (tl > 0.01) {
      const yaw = Math.atan2(-tx, -tz);
      let d = yaw - a.yaw; d = Math.atan2(Math.sin(d), Math.cos(d));
      a.yaw += d * Math.min(1, dt * 8);
    }
    if (a.state === 'crawling') a.downYaw = a.yaw + Math.PI;
    a.phase += dt * a.speed * (a.state === 'injured_limp' ? 3.2 : 4.4);

    // PROP-019: Always run settle(a); selective exitBuildingId filter handles doorStepT cleanly
    const hitWall = settle(a);
    if (hitWall && a.fleeT > 0) {
      const wx = a.x - preX, wz = a.z - preZ;
      const wl = hypot2(wx, wz);
      if (wl > 1e-4) {
        const nx = wx / wl, nz = wz / wl;
        let t1x = -nz, t1z = nx;
        const dot1 = tx * t1x + tz * t1z;
        const sign = Math.abs(dot1) > 0.15 ? (dot1 >= 0 ? 1 : -1) : (a.res.id % 2 ? 1 : -1);
        a.fleeSlideX = t1x * sign;
        a.fleeSlideZ = t1z * sign;
        a.fleeSlideT = 0.75;
        const glide = a.speed * dt * 0.65;
        const gRes = constrainShoreline(a, a.x, a.z, a.x + a.fleeSlideX * glide, a.z + a.fleeSlideZ * glide, a.fleeSlideX, a.fleeSlideZ, glide);
        a.x = gRes.x; a.z = gRes.z;
        settle(a);
      }
      a.onRoad = giLite(a.x, a.z).surface === 'asphalt';
    }
    unstickWalker(a, dt, activeR);
    if (walker) {
      const dx = a.x - walker.x, dz = a.z - walker.z, d = hypot2(dx, dz);
      if (d < R + 0.35 && d > 1e-4) {
        // A05: Momentum-scaled player push impulse modulated by walker speed & NPC temper
        const wSpd = walker.speed != null ? walker.speed : (walker.vel ? hypot2(walker.vel.x || 0, walker.vel.z || 0) : 1.5);
        const momScale = 1.0 + Math.min(1.6, wSpd * 0.28);
        const pen = (R + 0.35 - d) * momScale;
        a.x += (dx / d) * pen; a.z += (dz / d) * pen;
        const ang = Math.atan2(dx, dz) - a.yaw;
        a.headTargetYaw = Math.max(-0.85, Math.min(0.85, Math.atan2(Math.sin(ang), Math.cos(ang))));
        a.headHoldT = 1.2;
        if (wSpd > 3.2 && a.staggerT <= 0) {
          a.staggerT = Math.min(0.65, 0.22 + (wSpd - 3.2) * 0.14);
          a.vx = (dx / d) * Math.min(3.5, wSpd * 0.55);
          a.vz = (dz / d) * Math.min(3.5, wSpd * 0.55);
          const temper = a.res.personality ? a.res.personality.temper : 0.5;
          const courage = a.res.personality ? a.res.personality.courage : (a.res.bravery != null ? a.res.bravery : 0.5);
          // GTA-style: the first shove gets a look and a word; shove the same person again and a
          // hothead squares up and shoves back, while anyone else runs off and calls the police
          a.shoveCount = (a.shoveDecay > 0 ? a.shoveCount : 0) + 1;
          a.shoveDecay = 20;
          a.shoveX = walker.x; a.shoveZ = walker.z;
          if (a.shoveCount >= 2 && temper > 0.6 && courage > 0.45) {
            a.confrontT = 7;
            a.shoveBackCd = 0.7;
            a.panic = 0; a.fleeT = 0;
            emitBark(a, 'confront', true);
          } else if (a.shoveCount >= 2) {
            a.confrontT = 0;
            a.panic = Math.max(a.panic, 5);
            a.fleeX = walker.x; a.fleeZ = walker.z;
            a.fleeT = Math.max(a.fleeT, 4);
            if (a.copCallT <= 0) a.copCallT = 3.5;
            emitBark(a, 'flee', true);
          } else if (temper > 0.55) {
            emitBark(a, 'annoyed');
          }
        }
      }
    }
    react(a, cars, walker, env, dt);
    if (a.fleeT <= 0 && a.state !== 'crawling' && activeR.len - a.dist < 0.35) {
      if (act.stay === 'inside') {
        if (act.place && act.place.door && act.place.door.use === 'shop' && (a.res.id % 3 === 0)) {
          emitBark(a, 'shop_enter');
        }
        breakSocial(a); markInside(a); a.fadeDir = -1; a.fadeDur = DOOR_FADE_SEC; return;
      }
      breakSocial(a);
      a.mode = 'rest';
      a.seat = claimSeat(a.res, act.place);
      a.seatKey = a.seat.key;
      assignEncounterRole(a, act.place);
    }
  }

  /**
   * PROP-018 & PROP-019: 2-pass sequential circle-vs-obstacles solver updating (curX, curZ)
   * after each colliding obstacle, with selective buildingId exclusion during doorway step-out.
   */
  const _pushTmp = [0, 0];
  function resolveCircleAgainstObstacles(cx, cz, rad, list, out, ignoreBuildingId = null) {
    let curX = cx, curZ = cz;
    let hit = false;
    for (let pass = 0; pass < 2; pass++) {
      let passHit = false;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        if (ignoreBuildingId != null && o.isObb && o.buildingId === ignoreBuildingId) continue;
        const dx = curX - o.x, dz = curZ - o.z;
        if (o.isObb) {
          const lx = dx * o.co - dz * o.si, lz = dx * o.si + dz * o.co;
          const qx = Math.max(-o.hx, Math.min(o.hx, lx)), qz = Math.max(-o.hz, Math.min(o.hz, lz));
          const ox = lx - qx, oz = lz - qz;
          const d2 = ox * ox + oz * oz;
          if (d2 >= rad * rad) continue;
          let nx, nz, pen;
          if (d2 > 1e-8) { const d = Math.sqrt(d2); nx = ox / d; nz = oz / d; pen = rad - d; }
          else {
            const ex = o.hx - Math.abs(lx), ez = o.hz - Math.abs(lz);
            if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; pen = ex + rad; }
            else { nx = 0; nz = Math.sign(lz) || 1; pen = ez + rad; }
          }
          curX += (nx * o.co + nz * o.si) * pen;
          curZ += (-nx * o.si + nz * o.co) * pen;
          passHit = true;
          hit = true;
        } else {
          const rr = o.r + rad, d2 = dx * dx + dz * dz;
          if (d2 >= rr * rr || d2 < 1e-6) continue;
          const d = Math.sqrt(d2), pen = rr - d;
          curX += (dx / d) * pen;
          curZ += (dz / d) * pen;
          passHit = true;
          hit = true;
        }
      }
      if (!passHit) break;
    }
    out[0] = curX - cx;
    out[1] = curZ - cz;
    return hit;
  }

  /**
   * PROP-004, PROP-018, PROP-019: 2-pass sequential settle with tri-sphere low-profile collision
   * (aligned to downYaw for prone & crawling) and selective doorStepT building OBB exclusion.
   */
  function settle(a) {
    const list = obstacles.near(a.x, a.z);
    if (!list) return false;
    const ignoreBld = a.doorStepT > 0 ? a.exitBuildingId : null;
    if (a.down > 0 || isLowProfile(a.state)) {
      const sy = Math.sin(a.downYaw), cy = Math.cos(a.downYaw);
      let mtvX = 0, mtvZ = 0, anyHit = false;
      for (let sIdx = -1; sIdx <= 1; sIdx++) {
        const off = sIdx * 0.75;
        if (resolveCircleAgainstObstacles(a.x + sy * off + mtvX, a.z + cy * off + mtvZ, FALLEN_SPHERE_R, list, _pushTmp, ignoreBld)) {
          mtvX += _pushTmp[0];
          mtvZ += _pushTmp[1];
          anyHit = true;
        }
      }
      if (anyHit) { a.x += mtvX; a.z += mtvZ; }
      return anyHit;
    }
    if (resolveCircleAgainstObstacles(a.x, a.z, R, list, _pushTmp, ignoreBld)) {
      a.x += _pushTmp[0];
      a.z += _pushTmp[1];
      return true;
    }
    return false;
  }

  /**
   * O(N) spatial-grid (4x4 m) separation, LOS-gated panic contagion (PROP-013),
   * witness reactions to prone immobile victims (PROP-004), and post-separate re-settle (PROP-018).
   */
  // E06: Seated bench/cafe 2-way turn-taking conversations for nearby resting pairs (< 22 m from player).
  // Kept out of separate(): this rarely-reached pass made that big function drop its optimized code
  // again and again (the crowd push then ran slowly in the interpreter).
  function startBenchChats(list) {
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (
        a.gone || a.mode !== 'rest' || a.down > 0 || isProneImmobile(a.state) ||
        a.panic > 0 || a.benchChatCooldown > 0 || a.pendingReplyText
      ) continue;
      const adx = a.x - lastFocusX, adz = a.z - lastFocusZ;
      if (adx * adx + adz * adz >= 22 * 22) continue;
      const gx = Math.floor(a.x / SEP_CELL), gz = Math.floor(a.z / SEP_CELL);
      let paired = false;
      for (let ox = -1; ox <= 1 && !paired; ox++) {
        for (let oz = -1; oz <= 1 && !paired; oz++) {
          const cell = sepGrid.get((gx + ox + 4096) * 8192 + (gz + oz + 4096));
          if (!cell) continue;
          for (let j = 0; j < cell.length; j++) {
            const b = cell[j];
            if (
              b === a || b.res.id <= a.res.id || b.gone || b.mode !== 'rest' ||
              b.down > 0 || isProneImmobile(b.state) || b.panic > 0 ||
              b.benchChatCooldown > 0 || b.pendingReplyText
            ) continue;
            const dx = a.x - b.x, dz = a.z - b.z, d2 = dx * dx + dz * dz;
            if (d2 > 0.35 && d2 < 3.0 * 3.0) {
              if (startTwoWayConversation(a, b)) {
                const baseBenchCd = currentTimePeriod === 'midday' ? 10 : (currentTimePeriod === 'night' ? 24 : 14);
                a.benchChatCooldown = baseBenchCd + (a.res.id % 6) * 2.0;
                b.benchChatCooldown = baseBenchCd + (b.res.id % 6) * 2.0;
                paired = true;
                break;
              }
            }
          }
        }
      }
    }
  }

  function separate(list) {
    for (const cell of sepGrid.values()) cell.length = 0;
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      a._pushed = false;
      if (a.gone) continue;
      const gx = Math.floor(a.x / SEP_CELL), gz = Math.floor(a.z / SEP_CELL);
      const k = (gx + 4096) * 8192 + (gz + 4096);
      let cell = sepGrid.get(k);
      if (!cell) sepGrid.set(k, (cell = []));
      cell.push(a);
    }
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a.gone || (a.mode === 'rest' && a.sit >= 0.5) || a.down > 0 || isProneImmobile(a.state)) continue;
      const gx = Math.floor(a.x / SEP_CELL), gz = Math.floor(a.z / SEP_CELL);
      const fwdX = -Math.sin(a.yaw), fwdZ = -Math.cos(a.yaw);
      const soc = a.res.sociable != null ? a.res.sociable : 0.5;
      const brav = a.res.bravery != null ? a.res.bravery : 0.5;
      const fovLimit = FOV_COS_LIMIT * (1 - Math.max(0, Math.min(1, a.alertness)));
      let panickedSeen = 0, panicSrcX = 0, panicSrcZ = 0;

      for (let ox = -2; ox <= 2; ox++) for (let oz = -2; oz <= 2; oz++) {
        const cell = sepGrid.get((gx + ox + 4096) * 8192 + (gz + oz + 4096));
        if (!cell) continue;
        for (let j = 0; j < cell.length; j++) {
          const b = cell[j];
          if (b === a) continue;
          const dx = a.x - b.x, dz = a.z - b.z, d2 = dx * dx + dz * dz;
          if (d2 > 100) continue;

          // PROP-004: Only prone immobile / knocked-down victims trigger witness crowd reaction
          const bFallen = b.down > 0 || isProneImmobile(b.state);
          if (bFallen) {
            const detourR = soc < 0.45 ? 1.4 : 1.05;
            if (d2 < detourR * detourR && d2 > 1e-6) {
              const d = Math.sqrt(d2), pen = (detourR - d) * 0.65;
              const nxP = a.x + (dx / d) * pen, nzP = a.z + (dz / d) * pen;
              const giSep = ground.getGroundInfo(nxP, nzP);
              if (!isWater(giSep) && giSep.height >= WATER_DRY_FLOOR) {
                a.x = nxP; a.z = nzP; a._pushed = true;
              }
            }
            if (d2 < 64 && !a.witnessState && a.witnessCooldown <= 0 && a.panic <= 0 && a.state !== 'crawling') {
              if (!hasLineOfSight(a.x, a.z, b.x, b.z)) continue;
              if (soc >= 0.55) {
                // A07 / P04: Human reaction delay (startled freeze + head turn) before checking victim or drawing phone
                const lat = computeReactLatency(a.res.id, a.phoneT > 0, a.chatT > 0, a.alertness);
                const wAct = (a.res.id % 2 === 0) ? 'check_victim' : 'call_help';
                const wDur = 7.5 + (a.res.id % 4) * 1.2;
                queueThreat(a, 'witness_victim', b.x, b.z, lat, 0, 0, 0, 0, false, wAct, b, wDur, wAct === 'call_help');
              } else if (soc < 0.45 && brav < 0.45) {
                const lat = computeReactLatency(a.res.id, a.phoneT > 0, a.chatT > 0, a.alertness);
                queueThreat(a, 'witness_gore', b.x, b.z, lat, 0, 0, 4.0, 3.2, false);
                a.witnessCooldown = 8.0;
              } else {
                const ang = Math.atan2(dx, dz) - a.yaw;
                a.headTargetYaw = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
                a.headHoldT = 1.8;
                a.witnessCooldown = 5.0;
              }
            }
            continue;
          }

          // PROP-013: Visual panic contagion gated by FOV + 2D building OBB line-of-sight
          if ((b.panic > 0 || b.fleeT > 0) && a.panic <= 0 && !a._threat.active && d2 > 0.25 && a.state !== 'crawling') {
            const dist = Math.sqrt(d2);
            const dFov = fwdX * (-dx / dist) + fwdZ * (-dz / dist);
            if (dFov >= fovLimit && hasLineOfSight(a.x, a.z, b.x, b.z)) {
              panickedSeen++;
              panicSrcX += b.fleeT > 0 ? b.fleeX : b.x;
              panicSrcZ += b.fleeT > 0 ? b.fleeZ : b.z;
            }
          }

          if (d2 > 6.25) continue;
          // A09 / P17: Enforce >= 0.78 m crowd spacing so NPCs never stack on benches or sidewalks
          const minSep = (b.mode === 'rest' && b.sit >= 0.5) ? 0.80 : 0.78;
          if (d2 < minSep * minSep && d2 > 1e-6) {
            const d = Math.sqrt(d2);
            const pushGain = (b.mode === 'rest' && b.sit >= 0.5) ? 0.85 : 0.62;
            const pen = (minSep - d) * pushGain;
            if (pen > 0) {
              const nxP = a.x + (dx / d) * pen, nzP = a.z + (dz / d) * pen;
              const giSep = ground.getGroundInfo(nxP, nzP);
              if (!isWater(giSep) && giSep.height >= WATER_DRY_FLOOR) {
                a.x = nxP; a.z = nzP; a._pushed = true;
              }
            }
          } else if (a.panic <= 0 && b.panic <= 0 && !a.onRoad && !b.onRoad && a.state !== 'crawling' && b.state !== 'crawling') {
            if (
              a.res.pairGroupId != null && b.res.pairGroupId === a.res.pairGroupId &&
              !a.persistentPair && b.mode === 'walk'
            ) {
              a.pairPartner = b; a.persistentPair = true; a.pairT = 999;
              b.pairPartner = a; b.persistentPair = true; b.pairT = 999;
            }
            if (a.headLookCooldown <= 0 && a.headHoldT <= 0) {
              const ang = Math.atan2(dx, dz) - a.yaw;
              const rel = Math.atan2(Math.sin(ang), Math.cos(ang));
              if (Math.abs(rel) < 0.95) {
                a.headTargetYaw = rel * 0.42;
                a.headHoldT = 1.3 + ((a.res.id + b.res.id) % 4) * 0.25;
                a.headLookCooldown = 4.5 + ((a.res.id * 3 + b.res.id) % 5) * 0.7;
              }
            }
            if (b.mode === 'walk' && !a.chatPartner && !b.chatPartner && !a.witnessState && !b.witnessState && a.rainPose < 0.2 && b.rainPose < 0.2) {
              const bSoc = b.res.sociable != null ? b.res.sociable : 0.5;
              const dirDot = Math.cos(a.yaw - b.yaw);
              if (dirDot > 0.75 && d2 > 0.7 && d2 < 4.5 && !a.pairPartner && !b.pairPartner) {
                a.pairPartner = b; a.pairT = 6.0;
                b.pairPartner = a; b.pairT = 6.0;
              } else if (d2 > 0.85 && d2 < 2.6 * 2.6 && a.chatCooldown <= 0 && b.chatCooldown <= 0 && (soc + bSoc) > (currentTimePeriod === 'midday' ? 0.92 : (currentTimePeriod === 'night' ? 1.55 : 1.15))) {
                const dur = 4.5 + ((a.res.id + b.res.id) % 5) * 0.9;
                a.chatPartner = b; a.chatT = dur; a.phoneT = 0;
                b.chatPartner = a; b.chatT = dur; b.phoneT = 0;
                if (!startTwoWayConversation(a, b)) emitBark(a, 'chat');
              }
            }
          }
        }
      }

      if (panickedSeen >= 2 && a.panic <= 0 && !a._threat.active) {
        const sx = panicSrcX / panickedSeen, sz = panicSrcZ / panickedSeen;
        const lat = computeReactLatency(a.res.id, a.phoneT > 0, a.chatT > 0, a.alertness);
        if (brav < 0.55) {
          queueThreat(a, 'contagion', sx, sz, lat, 0, 0, 3.6, 2.5, false);
        } else {
          const ang = Math.atan2(-(sx - a.x), -(sz - a.z)) - a.yaw;
          a.headTargetYaw = Math.max(-0.9, Math.min(0.9, Math.atan2(Math.sin(ang), Math.cos(ang))));
          a.headHoldT = 1.6;
          a.witnessState = 'observe';
          a.witnessT = 2.6;
        }
      }
    }

    startBenchChats(list);

    // PROP-018: Re-settle every agent displaced by crowd separation so nobody gets pushed into walls
    for (let i = 0; i < list.length; i++) {
      const a = list[i];
      if (a._pushed) {
        a._pushed = false;
        settle(a);
      }
    }
  }

  const verletActiveIds = new Set();
  /** PROP-012: Assign and step 5-node Verlet ragdoll physics for the closest 12 fallen NPCs. */
  function stepVerletRagdolls(px, pz, dt, cars) {
    fallenSorted.length = 0;
    for (let i = 0; i < activeList.length; i++) {
      const a = activeList[i];
      a._verletPose = null;
      a.ragdollActive = false;
      if (a.gone) continue;
      if (isProneImmobile(a.state) || a.down > 0) {
        const d2 = (a.x - px) * (a.x - px) + (a.z - pz) * (a.z - pz);
        if (d2 < LOD1_DIST * LOD1_DIST) fallenSorted.push(a);
      }
    }
    if (fallenSorted.length === 0) {
      if (verletByOwner.size > 0) {
        for (const vb of verletByOwner.values()) {
          vb.ownerId = -1;
        }
        verletByOwner.clear();
      }
      return;
    }
    if (fallenSorted.length > VERLET_POOL_SIZE) {
      fallenSorted.sort((u, v) => ((u.x - px) ** 2 + (u.z - pz) ** 2) - ((v.x - px) ** 2 + (v.z - pz) ** 2));
      fallenSorted.length = VERLET_POOL_SIZE;
    }
    verletActiveIds.clear();
    for (let i = 0; i < fallenSorted.length; i++) verletActiveIds.add(fallenSorted[i].res.id);
    for (const [ownerId, vb] of verletByOwner) {
      if (!verletActiveIds.has(ownerId)) {
        vb.ownerId = -1;
        verletByOwner.delete(ownerId);
      }
    }
    for (let i = 0; i < fallenSorted.length; i++) {
      const a = fallenSorted[i];
      let vb = verletByOwner.get(a.res.id);
      if (!vb) {
        for (let k = 0; k < verletPool.length; k++) {
          if (verletPool[k].ownerId < 0) { vb = verletPool[k]; break; }
        }
        if (!vb) continue;
        initVerletBody(vb, a);
        verletByOwner.set(a.res.id, vb);
      }
      a._verletPose = stepVerletBody(vb, a, dt, ground, cars, obstacles, track);
      a.ragdollActive = true;
    }
  }

  // ---- drawing (3-tier LoD: LOD0 < 32 m full rig + shadows, LOD1 32-65 m 4-mesh, LOD2 65-118 m mono) ----
  // D13: Unify identical L/R InstancedMesh pairs into shared MAX_DRAWN*2 meshes & disable castShadow on micro-parts
  const VARIANT_PARTS = [0, 1, 4]; // torso, head, armUpper (unified L=4 + R=6)
  const VARIANT_PART_SET = new Set([0, 1, 4, 6]);
  const PAIRED_LEFT_MAP = new Map([[5, 7], [8, 11], [9, 12], [10, 13]]); // armLower, thigh, shin, foot (L -> R)
  const PAIRED_RIGHT_SET = new Set([7, 11, 12, 13]);
  const NO_SHADOW_PART_SET = new Set([2, 3, 10, 13]); // hair, hat, footL, footR
  const PROP_KEYS = ['propCoffee', 'propBag', 'propPhone', 'propUmbrella', 'propBackpack'];
  let meshes = null, variantMeshes = null, propMeshes = null, sleeveMesh = null;
  let lod1Meshes = null, lod1TorsoByVar = null, lod1HeadByVar = null, lod2Mesh = null, lod2BaseMesh = null;
  let bodyMats = null, headMats = null, shadowMat = null;
  let _thermalOn = false;
  const _savedThermalMats = new Map();

  function applyThermalMat(mat, on, colorHex, emissiveHex, emissiveIntensity) {
    if (!mat) return;
    if (on) {
      if (!_savedThermalMats.has(mat)) {
        _savedThermalMats.set(mat, {
          colorHex: (mat.color && typeof mat.color.getHex === 'function') ? mat.color.getHex() : null,
          emissiveHex: (mat.emissive && typeof mat.emissive.getHex === 'function') ? mat.emissive.getHex() : null,
          emissiveIntensity: Number.isFinite(mat.emissiveIntensity) ? mat.emissiveIntensity : null,
        });
      }
      if (mat.color && typeof mat.color.setHex === 'function') mat.color.setHex(colorHex);
      if (mat.emissive && typeof mat.emissive.setHex === 'function') {
        mat.emissive.setHex(emissiveHex);
        mat.emissiveIntensity = emissiveIntensity;
      }
    } else {
      const snap = _savedThermalMats.get(mat);
      if (snap) {
        if (snap.colorHex !== null && mat.color && typeof mat.color.setHex === 'function') mat.color.setHex(snap.colorHex);
        if (snap.emissiveHex !== null && mat.emissive && typeof mat.emissive.setHex === 'function') mat.emissive.setHex(snap.emissiveHex);
        if (snap.emissiveIntensity !== null && Number.isFinite(mat.emissiveIntensity)) mat.emissiveIntensity = snap.emissiveIntensity;
        _savedThermalMats.delete(mat);
      }
    }
  }

  function setThermalVision(on) {
    _thermalOn = !!on;
    if (bodyMats) {
      for (let i = 0; i < bodyMats.length; i++) {
        applyThermalMat(bodyMats[i], _thermalOn, 0xffc84a, 0xffa822, 1.15);
      }
    }
    if (headMats) {
      for (let i = 0; i < headMats.length; i++) {
        applyThermalMat(headMats[i], _thermalOn, 0xfff4c2, 0xffe484, 1.35);
      }
    }
    if (!_thermalOn) _savedThermalMats.clear();
  }
  let ownedGeos = [];
  const variantCounts = [0, 0, 0, 0];
  const lod1VarCounts = [0, 0, 0, 0];
  const propCounts = [0, 0, 0, 0, 0];

  function makeInstancedPart(geoKey, mat, name, castShadow, hasFaceUv, capacity = MAX_DRAWN, atlasRow = false) {
    const geo = partGeometry(geoKey).clone();
    const fadeArr = new Float32Array(capacity);
    fadeArr.fill(1);
    const fadeAttr = new THREE.InstancedBufferAttribute(fadeArr, 1);
    geo.setAttribute('aFade', fadeAttr);
    let rowAttr = null;
    if (atlasRow) {
      rowAttr = new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1);
      geo.setAttribute('aAtlasRow', rowAttr);
    }
    let faceAttr = null;
    if (hasFaceUv) {
      const faceArr = new Float32Array(capacity * 2);
      faceAttr = new THREE.InstancedBufferAttribute(faceArr, 2);
      geo.setAttribute('aFaceUv', faceAttr);
    }
    ownedGeos.push(geo);
    const m = new THREE.InstancedMesh(geo, mat, capacity);
    m.setColorAt(0, _c.setRGB(1, 1, 1));
    m.count = 0;
    m.frustumCulled = false;
    m.castShadow = !!castShadow;
    m.name = name;
    m.userData.fadeAttr = fadeAttr;
    m.userData.faceAttr = faceAttr;
    m.userData.rowAttr = rowAttr;
    scene.add(m);
    return m;
  }

  if (scene) {
    const P = registry.PSXPipeline;
    const makeM = (o) => {
      if (P && P.makePSXMaterial) return P.makePSXMaterial(o);
      const { instanceFade, instanceFaceUv, ...rest } = o;
      delete rest.instanceAtlasRows;
      delete rest.atlasRowTexels;
      return new THREE.MeshLambertMaterial(rest);
    };
    bodyMats = [];
    headMats = [];
    for (let v = 0; v < VARIANT_COUNT; v++) {
      const atlas = getCharacterTexture(v);
      bodyMats.push(makeM(atlas ? { vertexColors: true, map: atlas, instanceFade: true } : { vertexColors: true, instanceFade: true }));
      headMats.push(makeM(atlas ? { vertexColors: true, map: atlas, instanceFade: true, instanceFaceUv: true } : { vertexColors: true, instanceFade: true, instanceFaceUv: true }));
    }
    // R10: one draw per body part for every outfit variant, via a stacked atlas and a per-instance row
    const stack = getCharacterAtlasStack();
    const stackRows = { instanceAtlasRows: VARIANT_COUNT, atlasRowTexels: stack ? stack.image.height / VARIANT_COUNT : 256 };
    const bodyStackMat = makeM(Object.assign(stack ? { vertexColors: true, map: stack, instanceFade: true } : { vertexColors: true, instanceFade: true }, stackRows));
    const headStackMat = makeM(Object.assign(stack ? { vertexColors: true, map: stack, instanceFade: true, instanceFaceUv: true } : { vertexColors: true, instanceFade: true, instanceFaceUv: true }, stackRows));
    shadowMat = makeM({ vertexColors: true, transparent: true, opacity: 0.56, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    variantMeshes = VARIANT_PARTS.map(() => []);
    for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
      const pIdx = VARIANT_PARTS[vp];
      const part = PARTS[pIdx];
      const isHead = pIdx === 1;
      const isPairedArm = pIdx === 4;
      const partLabel = isPairedArm ? 'armUpper' : part.name;
      const cap = isPairedArm ? MAX_DRAWN * 2 : MAX_DRAWN;
      variantMeshes[vp].push(makeInstancedPart(part.geo, isHead ? headStackMat : bodyStackMat, 'people-' + partLabel, true, isHead, cap, true));
    }
    meshes = PARTS.map((part, idx) => {
      if (VARIANT_PART_SET.has(idx) || PAIRED_RIGHT_SET.has(idx)) return null;
      if (part.tint === 'shadow') {
        const m = new THREE.InstancedMesh(partGeometry(part.geo), shadowMat, MAX_DRAWN);
        m.setColorAt(0, _c.setRGB(1, 1, 1));
        m.count = 0;
        m.frustumCulled = false;
        m.name = 'people-' + part.name;
        scene.add(m);
        return m;
      }
      const isPaired = PAIRED_LEFT_MAP.has(idx);
      const meshName = isPaired ? ('people-' + part.name.slice(0, -1)) : ('people-' + part.name);
      const castShadow = !NO_SHADOW_PART_SET.has(idx);
      return makeInstancedPart(part.geo, bodyMats[0], meshName, castShadow, false, isPaired ? MAX_DRAWN * 2 : MAX_DRAWN);
    });
    // PROP-027 / D13: Shared long-sleeve forearm overlay InstancedMesh (2 slots per LOD0 long-sleeve NPC, no shadow)
    sleeveMesh = makeInstancedPart('armLowerLongSleeve', bodyMats[1], 'people-armSleeve', false, false, MAX_DRAWN * 2);
    propMeshes = PROP_KEYS.map((key) => makeInstancedPart(key, bodyMats[0], 'people-' + key, false, false));

    // A10 / P14: Per-variant LOD1 torso & head meshes keep glasses (v2), jackets (v1), and hoodies (v3) visible at 32-65 m
    lod1TorsoByVar = [];
    lod1HeadByVar = [];
    lod1TorsoByVar.push(makeInstancedPart('lod1Torso', bodyStackMat, 'people-lod1-torso', false, false, MAX_DRAWN, true));
    lod1HeadByVar.push(makeInstancedPart('lod1Head', headStackMat, 'people-lod1-head', false, true, MAX_DRAWN, true));
    // thermal vision tints these too
    bodyMats.push(bodyStackMat);
    headMats.push(headStackMat);
    lod1Meshes = [
      lod1TorsoByVar[0],
      makeInstancedPart('lod1Arm', bodyMats[1], 'people-lod1-arm', false, false, MAX_DRAWN * 2),
      makeInstancedPart('lod1Leg', bodyMats[0], 'people-lod1-leg', false, false, MAX_DRAWN * 2),
      lod1HeadByVar[0],
    ];
    lod2Mesh = makeInstancedPart('lod2Torso', bodyMats[0], 'people-lod2-torso', false, false);
    lod2BaseMesh = makeInstancedPart('lod2Base', bodyMats[0], 'people-lod2-base', false, false);
  }
  const fallbackLocal = PARTS.map(() => new THREE.Matrix4());

  function ensureAgentLocalMats(a) {
    if (!a._localMats) {
      a._localMats = PARTS.map(() => new THREE.Matrix4());
      a._fkFrame = -1;
    }
    return a._localMats;
  }

  function render(px, pz) {
    if (!meshes) return;
    drawPairs.length = 0;
    let poolIdx = 0;
    for (const a of live.values()) {
      const d = hypot2(a.x - px, a.z - pz);
      if (d < DRAW + DRAW_HYSTERESIS) {
        let pair = drawPool[poolIdx++];
        if (!pair) drawPool.push((pair = { d: 0, effD: 0, a: null }));
        pair.d = d;
        pair.effD = prevDrawnSet.has(a.res.id) ? (d - DRAW_HYSTERESIS) : d;
        pair.a = a;
        if (d < DRAW || prevDrawnSet.has(a.res.id)) drawPairs.push(pair);
      }
    }
    drawPairs.sort((p, q) => p.effD - q.effD);
    const count = Math.min(MAX_DRAWN, drawPairs.length);
    drawn.length = count;
    currDrawnSet.clear();
    for (let v = 0; v < VARIANT_COUNT; v++) { variantCounts[v] = 0; lod1VarCounts[v] = 0; }
    for (let k = 0; k < propCounts.length; k++) propCounts[k] = 0;

    let lod0Count = 0;
    let lod1Count = 0;
    let lod2Count = 0;
    let shadowCount = 0;
    let sleeveCount = 0;

    for (let n = 0; n < count; n++) {
      const pair = drawPairs[n];
      const a = pair.a;
      const dist = pair.d;
      drawn[n] = a;
      currDrawnSet.add(a.res.id);
      const fallen = isProneImmobile(a.state) || a.down > 0;
      const isLow = isLowProfile(a.state);
      a.sitting = a.sit > 0.35;
      const forceLod0 = (fallen || isLow || a.witnessState === 'check_victim' || a.sitting || a.ragdollActive) && dist < LOD0_FORCE_DIST;
      const visScale = a.look.scale;
      const instFade = Math.max(0, Math.min(1, a.fade));

      const fallenPitchVal = a.tumblePitch || a.targetPitch || -Math.PI / 2;
      const fallenYawFixed = (fallenPitchVal >= 0) ? a.downYaw : (a.downYaw + Math.PI);

      // A02 / PROP-025: 3-tier LoD selection with state-gated LOD0 retention up to 56 m
      if (dist >= LOD1_DIST && !forceLod0) {
        // LOD2: shirt-tinted torso + natural skin/pants base (never tints skin green/neon)
        const sw = a.speed > 0.05 && !isLow ? Math.sin(a.phase) * 0.06 : 0;
        const lowPitch = isLow ? (a.state === 'crawling' ? 1.15 : (a.targetPitch || -Math.PI / 2)) : 0;
        const lowYaw = isLow ? (lowPitch >= 0 ? a.downYaw : a.downYaw + Math.PI) : a.yaw;
        _e.set(lowPitch, lowYaw, sw, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + (isLow ? 0.16 : Math.abs(sw) * 0.25), a.z);
        _root.compose(_p, _q, _s.set(visScale * (a.look.widthScale || 1), visScale, visScale));
        lod2Mesh.setMatrixAt(lod2Count, _root);
        lod2Mesh.setColorAt(lod2Count, _c.setHex(a.look.shirt));
        lod2Mesh.userData.fadeAttr.setX(lod2Count, instFade);
        if (lod2BaseMesh) {
          lod2BaseMesh.setMatrixAt(lod2Count, _root);
          lod2BaseMesh.setColorAt(lod2Count, _c.setHex(0xffffff));
          lod2BaseMesh.userData.fadeAttr.setX(lod2Count, instFade);
        }
        lod2Count++;
        continue;
      }

      if (dist >= LOD0_DIST && !forceLod0) {
        // A08 / A10: LOD1 preserves glasses/hoodies/jackets per variant, welded shoulders (TORSO_HALF_W * 0.88), and consistent headScale
        const sw = a.speed > 0.05 && !isLow ? Math.sin(a.phase) * Math.min(1, (a.speed / 5.2) * 1.4) : 0;
        const bob = a.speed > 0.05 && !isLow ? Math.abs(Math.cos(a.phase)) * 0.025 : 0;
        const lowPitch = isLow ? (a.state === 'crawling' ? 1.18 : (a.targetPitch || -Math.PI / 2)) : 0;
        const lowYaw = isLow ? (lowPitch >= 0 ? a.downYaw : a.downYaw + Math.PI) : a.yaw;
        _e.set(lowPitch, lowYaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + (isLow ? 0.16 : bob - a.sit * 0.42), a.z);
        _root.compose(_p, _q, _s.setScalar(visScale));

        const vId1 = a.look.variant != null ? a.look.variant : 0;
        const vSlot = lod1VarCounts[0]++;
        const atlasRow1 = VARIANT_COUNT - 1 - vId1;
        const wScale1 = a.look.widthScale || 1;
        const hScale1 = a.look.headScale || 1;

        // Torso scaled by widthScale using variant atlas (preserves jacket/hoodie/sweater)
        _lodLocal.makeScale(wScale1, 1, 1);
        _m.multiplyMatrices(_root, _lodLocal);
        const tMesh1 = lod1TorsoByVar[0];
        tMesh1.setMatrixAt(vSlot, _m);
        tMesh1.userData.rowAttr.setX(vSlot, atlasRow1);
        tMesh1.setColorAt(vSlot, _c.setHex(a.look.shirt));
        tMesh1.userData.fadeAttr.setX(vSlot, instFade);

        // Neck-pivoted Head scaled by headScale using variant atlas (preserves glasses & zero head-scale pop!)
        _q.identity();
        _lodLocal.compose(_p.set(0, 1.49, 0), _q, _s.set(hScale1, hScale1, hScale1));
        _m.multiplyMatrices(_root, _lodLocal);
        const hMesh1 = lod1HeadByVar[0];
        hMesh1.setMatrixAt(vSlot, _m);
        hMesh1.userData.rowAttr.setX(vSlot, atlasRow1);
        hMesh1.setColorAt(vSlot, _c.setHex(a.look.skin));
        hMesh1.userData.fadeAttr.setX(vSlot, instFade);
        if (hMesh1.userData.faceAttr) hMesh1.userData.faceAttr.setXY(vSlot, 0, 0);

        const lod1Slot2 = lod1Count * 2;
        // Arms welded to torso half-width * 0.88
        const shX = TORSO_HALF_W * wScale1 * SHOULDER_OVERLAP_RATIO;
        _e.set(-sw * 0.55, 0, 0.06, 'YXZ'); _q.setFromEuler(_e);
        _lodLocal.compose(_p.set(-shX, 1.44, 0), _q, _s.set(1, 1, 1));
        _m.multiplyMatrices(_root, _lodLocal);
        lod1Meshes[1].setMatrixAt(lod1Slot2, _m);
        lod1Meshes[1].setColorAt(lod1Slot2, _c.setHex(a.look.shirt));
        lod1Meshes[1].userData.fadeAttr.setX(lod1Slot2, instFade);

        _e.set(sw * 0.55, 0, -0.06, 'YXZ'); _q.setFromEuler(_e);
        _lodLocal.compose(_p.set(shX, 1.44, 0), _q, _s.set(1, 1, 1));
        _m.multiplyMatrices(_root, _lodLocal);
        lod1Meshes[1].setMatrixAt(lod1Slot2 + 1, _m);
        lod1Meshes[1].setColorAt(lod1Slot2 + 1, _c.setHex(a.look.shirt));
        lod1Meshes[1].userData.fadeAttr.setX(lod1Slot2 + 1, instFade);

        // Legs (unified L/R InstancedMesh)
        _e.set(sw * 0.55 + a.sit * 1.2, 0, 0, 'YXZ'); _q.setFromEuler(_e);
        _lodLocal.compose(_p.set(-0.1, 0.94, 0), _q, _s.set(1, 1, 1));
        _m.multiplyMatrices(_root, _lodLocal);
        lod1Meshes[2].setMatrixAt(lod1Slot2, _m);
        lod1Meshes[2].setColorAt(lod1Slot2, _c.setHex(a.look.pants));
        lod1Meshes[2].userData.fadeAttr.setX(lod1Slot2, instFade);

        _e.set(-sw * 0.55 + a.sit * 1.2, 0, 0, 'YXZ'); _q.setFromEuler(_e);
        _lodLocal.compose(_p.set(0.1, 0.94, 0), _q, _s.set(1, 1, 1));
        _m.multiplyMatrices(_root, _lodLocal);
        lod1Meshes[2].setMatrixAt(lod1Slot2 + 1, _m);
        lod1Meshes[2].setColorAt(lod1Slot2 + 1, _c.setHex(a.look.pants));
        lod1Meshes[2].userData.fadeAttr.setX(lod1Slot2 + 1, instFade);
        lod1Count++;

        // Ground shadow blob
        _e.set(0, a.yaw, 0, 'YXZ'); _q.setFromEuler(_e);
        _p.set(a.x, a.gy + 0.04, a.z);
        _s.set(visScale * instFade, 1, visScale * instFade);
        _m.compose(_p, _q, _s);
        meshes[SHADOW_PART_INDEX].setMatrixAt(shadowCount, _m);
        meshes[SHADOW_PART_INDEX].setColorAt(shadowCount, _c.setHex(a.look.shadow));
        shadowCount++;
        continue;
      }

      // LOD0 (< 32 m or fallen): Full 15-part articulated rig + castShadow + props + long sleeves
      const local = ensureAgentLocalMats(a);
      // PROP-026: Distance-throttled FK (60 Hz < 28 m, 30 Hz 28-60 m, 15 Hz > 60 m)
      const shouldUpdateFk = fallen || a._fkFrame < 0 || dist < FK_FULL_DIST ||
        (dist < FK_HALF_DIST ? ((a.res.id + frame) & 1) === 0 : ((a.res.id + frame) & 3) === 0);

      poseMod.look = a.look;
      const sb = !fallen && a.standBlend > 0.001 ? a.standBlend * a.standBlend * (3 - 2 * a.standBlend) : 0;
      const hasUmbrella = !fallen && sb <= 0 && a.umbrellaBlend > 0.25;
      const hasPhone = !fallen && sb <= 0 && !hasUmbrella && a.phoneT > 0;
      const hasCoffee = !fallen && sb <= 0 && !hasUmbrella && !hasPhone && a.res.carryProp === 'coffee' && a.panic <= 0 && !a.witnessState;
      const hasBag = !fallen && sb <= 0 && a.res.carryProp === 'bag' && a.panic <= 0;

      if (fallen) a.faceExpr = FACE_EXPR.BLINK;
      else if (a.staggerT > 0 || a.state === 'crawling' || a.state === 'leaning') a.faceExpr = FACE_EXPR.PAIN;
      else if (a.panic > 0 || a.startleT > 0 || a.evadeT > 0 || a.witnessState === 'check_victim') a.faceExpr = FACE_EXPR.SURPRISE;
      else if (a.speed > 3.2) a.faceExpr = FACE_EXPR.EFFORT;
      else if (a.chatT > 0 || a.persistentPair || a.witnessState === 'heckle' || a.encounterRole === 'busker' || (a.encounterRole && a.phoneT > 0)) a.faceExpr = FACE_EXPR.TALK;
      else if (((simTime + (a.res.id % 11) * 0.37) % 4.6) > 4.46) a.faceExpr = FACE_EXPR.BLINK;
      else a.faceExpr = FACE_EXPR.NEUTRAL;

      if (fallen) {
        const ragBlend = Math.min(1, a.fallTime * 4.5);
        const airH = Math.max(0, a.y - a.gy);
        if (shouldUpdateFk) {
          poseMod.sit = 0; poseMod.headYaw = 0; poseMod.rain = 0; poseMod.limp = 0; poseMod.stagger = 0;
          poseMod.startle = 0; poseMod.crouch = 0; poseMod.crawl = 0; poseMod.tired = 0; poseMod.alertness = 0;
          poseMod.talk = 0; poseMod.talkPhase = 0; poseMod.phone = 0; poseMod.umbrella = 0; poseMod.coffee = 0; poseMod.bag = 0;
          poseMod.ragdoll = ragBlend;
          poseMod.ragdollSeed = a.res.id;
          poseMod.ragdollTime = a.fallTime;
          poseMod.ragdollPitch = a.tumblePitch;
          poseMod.ragdollRoll = a.tumbleRoll;
          poseMod.verlet = a._verletPose;
          poseMod.idleTime = 0;
          poseParts(0, 0, local, poseMod);
          a._fkFrame = frame;
        }

        const baseY = a.inWater ? a.y : (airH > 0.05 ? (a.gy + airH) : Math.max(a.gy, a.torsoGy || a.gy));
        // A04 / P07: Use sign-consistent render yaw so prone (+PI/2) and supine (-PI/2) both align with downYaw
        _e.set(a.tumblePitch, fallenYawFixed, a.tumbleRoll, 'YXZ');
        _q.setFromEuler(_e);
        if (!a.inWater && airH <= 0.12) {
          _sn.set(a.slopeNx || 0, a.slopeNy || 1, a.slopeNz || 0).normalize();
          _qSlope.setFromUnitVectors(_up, _sn);
          _q.premultiply(_qSlope);
        }
        // PROP-010: Eliminate double +0.18 vertical ragdoll hover -> grounded +0.035 offset
        _p.set(a.x, baseY + (a.inWater ? 0.08 : 0.035), a.z);
      } else if (sb > 0) {
        const tgtP = a.targetPitch != null ? a.targetPitch : -Math.PI / 2;
        const fallYaw = (tgtP >= 0) ? a.downYaw : (a.downYaw + Math.PI);
        const dYaw = Math.atan2(Math.sin(fallYaw - a.yaw), Math.cos(fallYaw - a.yaw));
        _e.set(tgtP * sb, a.yaw + dYaw * sb, (a.targetRoll || 0) * sb, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + 0.035 * sb, a.z);
        if (shouldUpdateFk) {
          poseMod.sit = 0; poseMod.headYaw = 0; poseMod.rain = 0; poseMod.limp = 1 - sb; poseMod.stagger = 0;
          poseMod.startle = 0; poseMod.crouch = 0; poseMod.crawl = 0; poseMod.tired = 0; poseMod.alertness = 0;
          poseMod.talk = 0; poseMod.talkPhase = 0; poseMod.phone = 0; poseMod.umbrella = 0; poseMod.coffee = 0; poseMod.bag = 0;
          poseMod.ragdoll = sb;
          poseMod.ragdollSeed = a.res.id;
          poseMod.ragdollTime = a.fallTime;
          poseMod.verlet = null;
          poseMod.idleTime = 0;
          poseParts(0, 0, local, poseMod);
          a._fkFrame = frame;
        }
      } else {
        _e.set(0, a.yaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + (a.sit > 0.5 ? 0.02 : 0), a.z);
        if (shouldUpdateFk) {
          const amp = Math.min(1, (a.speed / 5.2) * 1.6);
          poseMod.sit = a.sit;
          poseMod.headYaw = a.headYaw || 0;
          poseMod.rain = a.rainPose || 0;
          poseMod.limp = (a.state === 'injured_limp' || a.state === 'injured' || a.state === 'limping' || a.state === 'leaning') ? 1 : 0;
          poseMod.crawl = a.state === 'crawling' ? 1 : 0;
          poseMod.tired = a.state === 'leaning' ? 0.85 : 0;
          poseMod.stagger = a.staggerT > 0 ? Math.min(1, a.staggerT * 1.5) : 0;
          poseMod.startle = a.startleT > 0 ? Math.min(1, a.startleT * 8) : 0;
          poseMod.crouch = a.witnessState === 'check_victim' ? 1 : 0;
          poseMod.alertness = a.encounterRole === 'breakdown_wait' ? Math.max(a.alertness || 0, 0.65) : (a.alertness || 0);
          const encBusker = a.encounterRole === 'busker' && a.mode === 'rest';
          const encPhoneTalk = (a.encounterRole === 'commuter_phone' || a.encounterRole === 'breakdown_wait') && hasPhone;
          poseMod.talk = (a.chatT > 0 || a.witnessState === 'heckle' || encBusker || encPhoneTalk) ? 1 : 0;
          poseMod.talkPhase = encBusker ? (simTime * 2.8 + (a.res.id % 7) * 0.5) : (simTime + (a.res.id % 13) * 0.9);
          poseMod.phone = hasPhone ? 1 : 0;
          poseMod.umbrella = hasUmbrella ? a.umbrellaBlend : 0;
          poseMod.coffee = hasCoffee ? 1 : 0;
          poseMod.bag = hasBag ? 1 : 0;
          poseMod.guard = a.fightT > 0 && a.confrontT > 0 ? 1 : 0;
          poseMod.punch = a.punchT > 0 ? (a.punchT > 0.24 ? -0.25 : Math.min(1, a.punchT / 0.12)) : 0;
          poseMod.punchSide = a.punchSide;
          poseMod.ragdoll = 0;
          poseMod.ragdollSeed = 0;
          poseMod.ragdollTime = 0;
          poseMod.verlet = null;
          poseMod.idleTime = simTime + (a.res.id % 17) * 0.73;
          poseParts(a.speed > 0.05 ? a.phase : 0, amp, local, poseMod);
          a._fkFrame = frame;
        }
      }

      _root.compose(_p, _q, _s.setScalar(visScale));

      const vId = a.look.variant != null ? a.look.variant : 0;
      const vn = variantCounts[0]++;
      const atlasRow = VARIANT_COUNT - 1 - vId;
      const uvOff = FACE_UV_OFFSETS[a.faceExpr] || FACE_UV_OFFSETS[0];
      for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
        const pIdx = VARIANT_PARTS[vp];
        const vm = variantMeshes[vp][0];
        if (pIdx === 4) {
          const vn2 = vn * 2;
          const colHex = a.look[PARTS[4].tint];
          _m.multiplyMatrices(_root, local[4]);
          vm.setMatrixAt(vn2, _m);
          vm.userData.rowAttr.setX(vn2, atlasRow);
          vm.userData.rowAttr.setX(vn2 + 1, atlasRow);
          vm.setColorAt(vn2, _c.setHex(colHex));
          vm.userData.fadeAttr.setX(vn2, instFade);
          _m.multiplyMatrices(_root, local[6]);
          vm.setMatrixAt(vn2 + 1, _m);
          vm.setColorAt(vn2 + 1, _c.setHex(colHex));
          vm.userData.fadeAttr.setX(vn2 + 1, instFade);
        } else {
          _m.multiplyMatrices(_root, local[pIdx]);
          vm.setMatrixAt(vn, _m);
          vm.userData.rowAttr.setX(vn, atlasRow);
          vm.setColorAt(vn, _c.setHex(a.look[PARTS[pIdx].tint]));
          vm.userData.fadeAttr.setX(vn, instFade);
          if (vm.userData.faceAttr) vm.userData.faceAttr.setXY(vn, uvOff[0], uvOff[1]);
        }
      }

      const lod0Slot2 = lod0Count * 2;
      for (let i = 0; i < SHADOW_PART_INDEX; i++) {
        const sm = meshes[i];
        if (!sm) continue;
        const rIdx = PAIRED_LEFT_MAP.get(i);
        if (rIdx !== undefined) {
          const colHex = a.look[PARTS[i].tint];
          _m.multiplyMatrices(_root, local[i]);
          sm.setMatrixAt(lod0Slot2, _m);
          sm.setColorAt(lod0Slot2, _c.setHex(colHex));
          sm.userData.fadeAttr.setX(lod0Slot2, instFade);
          _m.multiplyMatrices(_root, local[rIdx]);
          sm.setMatrixAt(lod0Slot2 + 1, _m);
          sm.setColorAt(lod0Slot2 + 1, _c.setHex(colHex));
          sm.userData.fadeAttr.setX(lod0Slot2 + 1, instFade);
        } else {
          _m.multiplyMatrices(_root, local[i]);
          sm.setMatrixAt(lod0Count, _m);
          sm.setColorAt(lod0Count, _c.setHex(a.look[PARTS[i].tint]));
          sm.userData.fadeAttr.setX(lod0Count, instFade);
        }
      }

      // PROP-027: Long-sleeve forearm overlay for jacket (vId 1), hoodie (vId 3), or rainy weather
      if (sleeveMesh && (vId === 1 || vId === 3 || lastRain)) {
        _m.multiplyMatrices(_root, local[5]);
        sleeveMesh.setMatrixAt(sleeveCount, _m);
        sleeveMesh.setColorAt(sleeveCount, _c.setHex(a.look.shirt));
        sleeveMesh.userData.fadeAttr.setX(sleeveCount, instFade);
        sleeveCount++;
        _m.multiplyMatrices(_root, local[7]);
        sleeveMesh.setMatrixAt(sleeveCount, _m);
        sleeveMesh.setColorAt(sleeveCount, _c.setHex(a.look.shirt));
        sleeveMesh.userData.fadeAttr.setX(sleeveCount, instFade);
        sleeveCount++;
      }

      if (propMeshes) {
        if (hasUmbrella) {
          const pi = propCounts[3]++;
          _propE.set(-1.55, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.28, -0.02), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[3].setMatrixAt(pi, _m);
          propMeshes[3].setColorAt(pi, _c.setHex(a.look.umbrella || 0x243048));
          propMeshes[3].userData.fadeAttr.setX(pi, instFade);
        } else if (hasPhone) {
          const pi = propCounts[2]++;
          _propE.set(-1.15, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.29, -0.04), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[2].setMatrixAt(pi, _m);
          propMeshes[2].setColorAt(pi, _c.setHex(0xffffff));
          propMeshes[2].userData.fadeAttr.setX(pi, instFade);
        } else if (hasCoffee) {
          const pi = propCounts[0]++;
          _propE.set(-1.25, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(0, -0.29, -0.03), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[7]).multiply(_propLocal);
          propMeshes[0].setMatrixAt(pi, _m);
          propMeshes[0].setColorAt(pi, _c.setHex(0xffffff));
          propMeshes[0].userData.fadeAttr.setX(pi, instFade);
        }
        if (hasBag) {
          const pi = propCounts[1]++;
          _propE.set(0, 0, 0, 'YXZ'); _propQ.setFromEuler(_propE);
          _propLocal.compose(_propP.set(-0.04, -0.29, 0), _propQ, _propS.set(1, 1, 1));
          _m.multiplyMatrices(_root, local[5]).multiply(_propLocal);
          propMeshes[1].setMatrixAt(pi, _m);
          propMeshes[1].setColorAt(pi, _c.setHex(a.look.bag || 0x5c4636));
          propMeshes[1].userData.fadeAttr.setX(pi, instFade);
        }
        if (a.look.accessory === 'backpack' && propMeshes[4]) {
          const pi = propCounts[4]++;
          _m.multiplyMatrices(_root, local[0]);
          propMeshes[4].setMatrixAt(pi, _m);
          propMeshes[4].setColorAt(pi, _c.setHex(a.look.bag || 0x465264));
          propMeshes[4].userData.fadeAttr.setX(pi, instFade);
        }
      }

      const airH = Math.max(0, a.y - a.gy);
      const airShrink = 1 / (1 + airH * 0.38);
      const shFade = instFade;
      if (fallen || sb > 0) {
        // A04 / P07: Align prone/supine contact shadow directly beneath fallen body & hug slope normal
        const ragBlend = fallen ? Math.min(1, a.fallTime * 4.5) : sb;
        const shPitch = fallen ? a.tumblePitch : (a.targetPitch != null ? a.targetPitch : -Math.PI / 2);
        const shYaw = (shPitch >= 0) ? a.downYaw : (a.downYaw + Math.PI);
        const bodyDirScale = Math.sin(shPitch);
        const shOff = 0.65 * ragBlend * visScale;
        const shX = a.x + Math.sin(shYaw) * bodyDirScale * shOff;
        const shZ = a.z + Math.cos(shYaw) * bodyDirScale * shOff;
        const shGy = ground.getGroundInfo(shX, shZ).height;
        _e.set(0, a.downYaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        if (!a.inWater && airH <= 0.12) {
          _sn.set(a.slopeNx || 0, a.slopeNy || 1, a.slopeNz || 0).normalize();
          _qSlope.setFromUnitVectors(_up, _sn);
          _q.premultiply(_qSlope);
        }
        _p.set(shX, shGy + 0.04, shZ);
        _s.set(visScale * (1.0 + 0.25 * ragBlend) * airShrink * shFade, 1, visScale * (1.0 + 1.15 * ragBlend) * airShrink * shFade);
        _m.compose(_p, _q, _s);
      } else {
        _e.set(0, a.yaw, 0, 'YXZ');
        _q.setFromEuler(_e);
        _p.set(a.x, a.gy + 0.04, a.z);
        _s.set(visScale * shFade, 1, visScale * shFade);
        _m.compose(_p, _q, _s);
      }
      meshes[SHADOW_PART_INDEX].setMatrixAt(shadowCount, _m);
      meshes[SHADOW_PART_INDEX].setColorAt(shadowCount, _c.setHex(a.look.shadow));
      shadowCount++;
      lod0Count++;
    }

    prevDrawnSet.clear();
    for (const id of currDrawnSet) prevDrawnSet.add(id);

    const syncInstanced = (mesh, nextCount) => {
      const prevCount = mesh.count;
      mesh.count = nextCount;
      if (nextCount > 0 || prevCount > 0) {
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        if (mesh.userData && mesh.userData.fadeAttr) mesh.userData.fadeAttr.needsUpdate = true;
        if (mesh.userData && mesh.userData.faceAttr) mesh.userData.faceAttr.needsUpdate = true;
        if (mesh.userData && mesh.userData.rowAttr) mesh.userData.rowAttr.needsUpdate = true;
      }
    };
    for (let vp = 0; vp < VARIANT_PARTS.length; vp++) {
      const mult = VARIANT_PARTS[vp] === 4 ? 2 : 1;
      syncInstanced(variantMeshes[vp][0], variantCounts[0] * mult);
    }
    for (let i = 0; i < meshes.length; i++) {
      const sm = meshes[i];
      if (!sm) continue;
      const cnt = (i === SHADOW_PART_INDEX) ? shadowCount : (PAIRED_LEFT_MAP.has(i) ? lod0Count * 2 : lod0Count);
      syncInstanced(sm, cnt);
    }
    if (sleeveMesh) syncInstanced(sleeveMesh, sleeveCount);
    if (propMeshes) {
      for (let k = 0; k < propMeshes.length; k++) {
        syncInstanced(propMeshes[k], propCounts[k]);
      }
    }
    if (lod1TorsoByVar && lod1HeadByVar) {
      syncInstanced(lod1TorsoByVar[0], lod1VarCounts[0]);
      syncInstanced(lod1HeadByVar[0], lod1VarCounts[0]);
    }
    if (lod1Meshes) {
      syncInstanced(lod1Meshes[1], lod1Count * 2);
      syncInstanced(lod1Meshes[2], lod1Count * 2);
    }
    if (lod2Mesh) syncInstanced(lod2Mesh, lod2Count);
    if (lod2BaseMesh) syncInstanced(lod2BaseMesh, lod2Count);
  }

  let frame = 0;
  /**
   * A driver gets out of a car the player crashed into. mood 'angry' squares up to the player
   * (on foot: shoves; still in the car: bangs on it and yells), 'scared' runs off and calls the police.
   * Borrows a resident who is out and about but not on screen, so the crowd stays the same people.
   */
  function spawnDriver(x, z, yaw, mood, opts) {
    const side = opts && opts.side === 1 ? 1 : -1; // -1: driver side (left), 1: passenger side
    const yanked = !!(opts && opts.yanked);
    if (live.size >= MAX_LIVE + 4) return null;
    let pool = candidates;
    if (!pool || pool.length === 0) pool = residentsNear(region, x, z, HOME_RADIUS, homes);
    const m = lastGameMinute;
    for (const res of pool) {
      if (live.has(res.id)) continue;
      const rec = residentHealth.get(res.id);
      if (rec && (rec.permanentDead || isProneImmobile(rec.state))) continue;
      const s = schedule(res, lastEvalDay);
      const st = stateAt(s.acts, m);
      if (st.k === 0 || st.walked === Infinity) continue;
      const a = spawn(res, s, st.k, st.walked, null);
      if (!a) continue;
      if (a.mode !== 'walk') { releaseSeat(a); continue; }
      const sx = Math.cos(yaw) * side, sz = -Math.sin(yaw) * side; // the door they come out of
      const out = yanked ? 2.0 : 1.3;
      a.x = x + sx * out; a.z = z + sz * out;
      const gi = ground.getGroundInfo(a.x, a.z);
      if (isWater(gi)) continue;
      a.gy = gi.height; a.y = a.gy;
      a.yaw = Math.atan2(-sx, -sz);
      a.isDriver = true;
      reprojectOnRoute(a);
      a.fade = 0.25; a.fadeDir = 1; a.fadeDur = 0.35;
      a.shoveX = x; a.shoveZ = z;
      if (mood === 'jacked') {
        // carjacked: thrown out onto the road, then a hothead comes back swinging and anyone else
        // runs off and reports the stolen car
        a.state = 'stagger';
        a.staggerT = 0.9;
        a.vx = sx * 2.6; a.vz = sz * 2.6;
        a.fade = 1; a.fadeDir = 0;
        a.jacked = true;
        const temper = a.res.personality ? a.res.personality.temper : 0.5;
        const courage = a.res.personality ? a.res.personality.courage : (a.res.bravery != null ? a.res.bravery : 0.5);
        if (temper > 0.55 && courage > 0.5) {
          a.fightT = 10; a.confrontT = 10; a.grudgeT = 25;
          a.shoveBackCd = 1.2;
          emitBark(a, 'jacked_angry', true);
        } else {
          a.panic = Math.max(a.panic, 6);
          a.fleeX = x; a.fleeZ = z;
          a.fleeT = Math.max(a.fleeT, 6);
          a.copCallT = 2.5;
          emitBark(a, 'jacked_scared', true);
        }
      } else if (mood === 'angry') {
        a.confrontT = 9; a.shoveBackCd = 1.0;
        emitBark(a, 'driver_angry', true);
      } else {
        a.panic = Math.max(a.panic, 5);
        a.fleeX = x; a.fleeZ = z;
        a.fleeT = Math.max(a.fleeT, 5);
        a.copCallT = 3;
        emitBark(a, 'driver_scared', true);
      }
      live.set(res.id, a);
      return a;
    }
    return null;
  }

  /**
   * An officer gets out of a stopped cruiser at (x, z) to chase the player on foot. Borrows a
   * resident who is out of view (as spawnDriver does) and puts them in uniform.
   */
  function spawnOfficer(x, z, yaw, side, opts) {
    const yanked = !!(opts && opts.yanked);
    if (live.size >= MAX_LIVE + 6) return null;
    let pool = candidates;
    if (!pool || pool.length === 0) pool = residentsNear(region, x, z, HOME_RADIUS, homes);
    const m = lastGameMinute;
    const sd = side < 0 ? -1 : 1;
    for (const res of pool) {
      if (live.has(res.id)) continue;
      const rec = residentHealth.get(res.id);
      if (rec && (rec.permanentDead || isProneImmobile(rec.state))) continue;
      const sch = schedule(res, lastEvalDay);
      const st = stateAt(sch.acts, m);
      if (st.k === 0 || st.walked === Infinity) continue;
      const a = spawn(res, sch, st.k, st.walked, null);
      if (!a) continue;
      if (a.mode !== 'walk') { releaseSeat(a); continue; }
      const sx = -Math.cos(yaw) * sd, sz = Math.sin(yaw) * sd; // the side the officer gets out on
      const out = yanked ? 2.0 : 1.4;
      a.x = x + sx * out; a.z = z + sz * out;
      const gi = ground.getGroundInfo(a.x, a.z);
      if (isWater(gi)) continue;
      a.gy = gi.height; a.y = a.gy;
      a.yaw = Math.atan2(-sx, -sz);
      a.isDriver = true;
      a.officer = true;
      a.officerT = 40; a.officerLostT = 0; a.grabCd = 0;
      a.look = Object.assign({}, a.look, OFFICER_LOOK);
      a.fade = 0.25; a.fadeDir = 1; a.fadeDur = 0.35;
      if (yanked) {
        // pulled out of their own cruiser: dazed for a moment, so the thief has time to drive off
        a.dazedT = 2.5;
        a.carless = true;
        a.fade = 1; a.fadeDir = 0;
        emitBark(a, 'officer', true);
      }
      live.set(res.id, a);
      return a;
    }
    return null;
  }

  const _strikeOut = { hit: false, id: -1, x: 0, z: 0, officer: false, ko: false, killed: false, copSaw: false, witnesses: 0, fightsBack: false, thief: false };
  /**
   * The player throws a punch from (px, py, pz) facing yaw. Hits the closest person in front within
   * reach (or someone lying at their feet), and the people around react: most run, a passer-by
   * calls the police, an officer who sees it comes for the player. Returns the shared result.
   */
  function strikeFromPlayer(px, py, pz, yaw, reach, damage, heavy) {
    const o = _strikeOut;
    o.hit = false; o.id = -1; o.officer = false; o.ko = false; o.killed = false; o.copSaw = false; o.witnesses = 0; o.fightsBack = false; o.thief = false;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    let best = null, bestScore = Infinity;
    for (const a of live.values()) {
      if (a.gone || a.fade < 0.5 || a.state === 'dead' || a.state === 'deceased') continue;
      if (Number.isFinite(py) && Math.abs((a.gy || 0) - py) > 1.3) continue;
      const dx = a.x - px, dz = a.z - pz, d = hypot2(dx, dz);
      const lying = a.down > 0 || isProneImmobile(a.state);
      if (d > reach + (lying ? 0.35 : 0) || d < 1e-3) continue;
      const dot = (dx * fx + dz * fz) / d;
      if (dot < (d < 0.6 ? -0.2 : 0.35)) continue;
      const score = d - dot * 0.5 + (lying ? 0.4 : 0);
      if (score < bestScore) { bestScore = score; best = a; }
    }
    if (!best) return o;
    const r = applyMeleeHit(best, fx, fz, damage, heavy, px, pz);
    o.hit = true; o.id = best.res.id; o.x = best.x; o.z = best.z;
    o.officer = !!best.officer; o.ko = r.ko; o.killed = r.killed; o.fightsBack = best.fightT > 0;
    // stopping a bag snatcher: nobody calls the police on the player for that
    o.thief = best.thiefPhase > 0;
    if (o.thief) { o.fightsBack = false; emitPanicPulse(best.x, best.z, 0.3, 1, 2.5, 6); return o; }
    // the street around it: an officer in view acts on it, most others back off or run
    for (const b of live.values()) {
      if (b === best || b.gone || b.down > 0 || isProneImmobile(b.state)) continue;
      const d = hypot2(b.x - best.x, b.z - best.z);
      if (b.officer && d < 32) { o.copSaw = true; b.officerT = Math.max(b.officerT, 40); b.officerLostT = 0; continue; }
      if (d > 20) continue;
      o.witnesses++;
      if (b.fightT > 0) continue;
      const courage = b.res.personality ? b.res.personality.courage : (b.res.bravery != null ? b.res.bravery : 0.5);
      if (courage > 0.75 && d > 4 && !r.ko) {
        // the brave ones stay and shout
        b.witnessState = 'heckle'; b.witnessT = 2.5; b.witnessCooldown = 4;
        b.headTargetYaw = 0; b.headHoldT = 2;
      } else if (d < 14) {
        b.panic = Math.max(b.panic, r.ko ? 5 : 3.5);
        b.fleeX = px; b.fleeZ = pz;
        b.fleeT = Math.max(b.fleeT, r.ko ? 5 : 3);
      }
      if (meleeCallCd <= 0 && b.copCallT <= 0 && d > 5) {
        b.copCallT = 5 + (b.res.id % 7) * 0.5;
        b.shoveX = px; b.shoveZ = pz;
        meleeCallCd = 12;
      }
    }
    emitPanicPulse(best.x, best.z, r.ko ? 0.9 : 0.55, 0, 4, r.ko ? 16 : 11);
    return o;
  }

  const _targetOut = { x: 0, z: 0 };
  /** Whoever stands right in front of the player, to turn to before a punch (or null). */
  function meleeTargetNear(px, pz, yaw, maxD) {
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    let best = null, bestScore = Infinity;
    for (const a of live.values()) {
      if (a.gone || a.fade < 0.5 || a.state === 'dead' || a.state === 'deceased') continue;
      const dx = a.x - px, dz = a.z - pz, d = hypot2(dx, dz);
      if (d > maxD || d < 1e-3) continue;
      const dot = (dx * fx + dz * fz) / d;
      if (dot < 0.2) continue; // within about 80 degrees either side
      const score = d * (1.6 - dot);
      if (score < bestScore) { bestScore = score; best = a; }
    }
    if (!best) return null;
    _targetOut.x = best.x; _targetOut.z = best.z;
    return _targetOut;
  }

  /** The player went down: whoever was fighting them has made their point and walks off. */
  function endFightsNear(x, z, r) {
    for (const a of live.values()) {
      if (a.fightT <= 0 && a.confrontT <= 0) continue;
      if (hypot2(a.x - x, a.z - z) > r) continue;
      a.fightT = 0; a.confrontT = 0; a.punchT = 0; a.grudgeT = 0;
      a.shoveCount = 0;
      emitBark(a, 'annoyed', true);
      if (a.route) reprojectOnRoute(a);
    }
  }

  return {
    strikeFromPlayer,
    meleeTargetNear,
    endFightsNear,
    spawnOfficer,
    spawnDriver,
    /** Start a bag snatch near (px, pz) now (tests and debugging); returns the thief or null. */
    startStreetCrime: (px, pz, fx = 0, fz = 0) => startStreetCrime(px, pz, fx, fz, true),
    /** Who is snatching right now (for the HUD and tests). */
    getStreetCrime() {
      for (const a of live.values()) if (a.thiefPhase > 0 && !a.gone) return { id: a.res.id, x: a.x, z: a.z, phase: a.thiefPhase, victimId: a.thiefVictim ? a.thiefVictim.res.id : -1 };
      return null;
    },
    update(px, pz, dt, minute, cars, walker, view, env) {
      simTime += dt;
      meleeCallCd = Math.max(0, meleeCallCd - dt);
      lastFocusX = px;
      lastFocusZ = pz;
      lastCars = cars || null;
      lastRain = !!(env && env.rain);
      const effMin = (env && Number.isFinite(env.gameMinute)) ? env.gameMinute : (Number.isFinite(minute) ? minute : lastGameMinute);
      lastGameMinute = ((effMin % DAY) + DAY) % DAY;
      currentTimePeriod = getTimePeriod(lastGameMinute);
      if (env && Number.isFinite(env.signalTime)) extSignalTime = env.signalTime;
      if (activeHorn.active) {
        activeHorn.ttl -= dt;
        if (activeHorn.ttl <= 0) activeHorn.active = false;
      }
      // the player tearing along the pavement (or through a park) sends people screaming before
      // anyone is hit, like in GTA; before, only an actual hit started a panic wave
      sidewalkPanicCd -= dt;
      if (cars && sidewalkPanicCd <= 0) {
        for (let ci = 0; ci < cars.length; ci++) {
          const c = cars[ci];
          if (!c || !c.player) continue;
          const spd = hypot2(c.vx || 0, c.vz || 0);
          if (spd > 5) {
            const gi = ground.getGroundInfo(c.x, c.z);
            if (gi && gi.surface !== 'asphalt' && !gi.inRoad && !isWater(gi)) {
              emitPanicPulse(c.x + (c.vx || 0) * 0.6, c.z + (c.vz || 0) * 0.6, Math.min(1, Math.max(0.6, spd / 14)), 0, 2.5);
              sidewalkPanicCd = 0.6;
            }
          }
          break;
        }
      }
      for (let pi = 0; pi < MAX_PANIC_SOURCES; pi++) {
        if (panicSources[pi].active) {
          panicSources[pi].ttl -= dt;
          if (panicSources[pi].ttl <= 0) panicSources[pi].active = false;
        }
      }
      if (wantedLevel > 0) {
        wantedDecayT -= dt;
        if (wantedDecayT <= 0) {
          wantedLevel = Math.max(0, wantedLevel - 1);
          wantedDecayT = 60.0;
        }
      }
      events.length = 0;
      evalTimer -= dt;
      if (refillT > 0) refillT -= dt;
      if (filled && hypot2(px - lastEvalPX, pz - lastEvalPZ) > REFILL_JUMP) { filled = false; refillT = 1; }
      if (evalTimer <= 0 || !filled) { evaluate(px, pz, minute, view ? view.x : 0, view ? view.z : 0); evalTimer = 0.5; }
      else if (evalCursor >= 0) spawnSweep(px, pz, minute, view ? view.x : 0, view ? view.z : 0, refillT > 0 ? REFILL_MS : SWEEP_MS);
      footCopCd = Math.max(0, footCopCd - dt);
      crimeT -= dt;
      if (crimeT <= 0 && filled) {
        // now and then someone on the pavement nearby snatches a bag
        crimeT = startStreetCrime(px, pz, view ? view.x : 0, view ? view.z : 0) ? 80 + (frame % 50) : 12;
      }
      activeList.length = 0;
      for (const a of live.values()) activeList.push(a);
      for (let i = 0; i < activeList.length; i++) {
        const a = activeList[i];
        // Simulation LOD: calm people far from the player are stepped every 2nd / 4th frame with the
        // accumulated time (staggered by id), so a full downtown doesn't cost 300 full steps a frame.
        // Anyone panicking, hurt, ragdolled or on the road is always stepped every frame.
        const ddx = a.x - px, ddz = a.z - pz;
        const d2 = ddx * ddx + ddz * ddz;
        let every = 1;
        if (d2 > 70 * 70 && !(a.panic > 0) && !(a.down > 0) && !a.onRoad && !isLowProfile(a.state)) {
          every = d2 > 130 * 130 ? 4 : 2;
        }
        a._simAcc += dt;
        if (every > 1 && (a.res.id + frame) % every !== 0 && a._simAcc < 0.1) continue;
        const stepDt = Math.min(a._simAcc, 0.1);
        a._simAcc = 0;
        stepAgent(a, stepDt, minute, cars, walker, env);
        if (a.gone) { releaseSeat(a); live.delete(a.res.id); continue; }
      }
      separate(activeList);
      stepVerletRagdolls(px, pz, dt, cars);
      frame++;
      for (let i = 0; i < activeList.length; i++) {
        const a = activeList[i];
        if (a.gone || (a.mode === 'rest' && a.down <= 0 && !isLowProfile(a.state) && a.gyT > 0)) continue;
        const near = Math.abs(a.x - px) < 45 && Math.abs(a.z - pz) < 45 && hypot2(a.x - px, a.z - pz) < 45;
        if (near || (a.res.id + frame) % 3 === 0 || a.down > 0 || isLowProfile(a.state)) {
          const giU = giLite(a.x, a.z);
          if (a.down <= 0 && !isProneImmobile(a.state) && (isWater(giU) || giU.height < WATER_DRY_FLOOR)) {
            a.gy = Math.max(WATER_DRY_FLOOR, giU.height);
          } else {
            a.gy = giU.height;
          }
          a.gyT = 1;
        }
      }
      if (npcBubbles) npcBubbles.update(dt, px, pz, view);
      render(px, pz);
      return events;
    },
    /** PROP-015: Acoustic horn stimulus triggering orthogonal dodge off the vehicle lane. */
    notifyHorn(x, z, heading = 0, speed = 0) {
      activeHorn.active = true;
      activeHorn.x = x;
      activeHorn.z = z;
      activeHorn.fx = -Math.sin(heading);
      activeHorn.fz = -Math.cos(heading);
      activeHorn.speed = speed;
      activeHorn.ttl = 0.35;
    },
    /** PROP-022: On-foot player interaction with the closest nearby pedestrian. */
    interactWithNearbyPed(px, pz, maxDist = 3.2) {
      let best = null, bestD = maxDist;
      for (const a of live.values()) {
        if (a.gone || a.down > 0 || isLowProfile(a.state)) continue;
        const d = hypot2(a.x - px, a.z - pz);
        if (d < bestD) { bestD = d; best = a; }
      }
      if (!best) return null;
      const dx = px - best.x, dz = pz - best.z;
      const faceYaw = Math.atan2(-dx, -dz);
      let dYaw = faceYaw - best.yaw;
      dYaw = Math.atan2(Math.sin(dYaw), Math.cos(dYaw));
      best.headTargetYaw = Math.max(-0.9, Math.min(0.9, dYaw));
      best.headHoldT = 2.2;
      const kind = best.panic > 0 ? 'panic' : (best.alertness > 0.55 ? 'annoyed' : 'greet');
      const evt = emitBark(best, kind, true);
      return {
        residentId: best.res.id,
        role: best.res.role,
        kind,
        text: evt ? evt.text : '',
        x: best.x,
        z: best.z,
        sociable: best.res.sociable,
        bravery: best.res.bravery,
      };
    },
    setSignalTime(t) {
      if (Number.isFinite(t)) extSignalTime = t;
    },
    getSignalTime: () => (extSignalTime != null ? extSignalTime : simTime),
    /**
     * People standing, walking, staggering, crawling, OR fallen/incapacitated in the road
     * (zero-alloc scratch). Fallen/low-profile victims carry `prone: true` so traffic stops ahead.
     */
    inRoad() {
      inRoadScratch.length = 0;
      let idx = 0;
      for (const a of live.values()) {
        if (a.gone) continue;
        const fallen = isLowProfile(a.state) || a.down > 0;
        const onAsphalt = a.onRoad || (fallen && ground.getGroundInfo(a.x, a.z).surface === 'asphalt');
        if (onAsphalt) {
          let o = inRoadPool[idx];
          if (!o) { o = { x: 0, z: 0, prone: false }; inRoadPool[idx] = o; }
          o.x = a.x; o.z = a.z; o.prone = fallen;
          inRoadScratch.push(o);
          idx++;
        }
      }
      return inRoadScratch;
    },
    people: () => [...live.values()],
    drawnCount: () => drawn.length,
    incapacitatedCount() {
      let c = 0;
      for (const rec of residentHealth.values()) {
        if (rec.permanentDead || isProneImmobile(rec.state)) c++;
      }
      return c;
    },
    residentHealth,
    /** A08 / A03: Mark victim as having EMS dispatched so corpse persists until ambulance arrives. */
    markEmsDispatched(victimId) {
      const a = live.get(victimId);
      if (a) {
        a.emsDispatched = true;
        a.emergencyCalled = true;
        a.emergencyTimer = EMS_PERSIST_FALLBACK_SEC;
      }
    },
    /** B05: Return live victim world position { x, y, z } or null if recycled/collected. */
    getVictimPos(victimId) {
      const a = live.get(victimId);
      if (!a || a.gone || a.ditherOut) return null;
      return { x: a.x, y: a.y, z: a.z };
    },
    /** A03: Load/despawn treated victim cleanly once paramedics finish 6 s treatment. */
    collectVictim(victimId) {
      const a = live.get(victimId);
      if (!a) return false;
      saveResidentHealth(a, a.state === 'deceased');
      a.ditherOut = true;
      a.fadeDir = -1;
      a.fadeDur = CORPSE_FADE_SEC;
      return true;
    },
    /** A08: Witness-driven wanted/heat level (0..5). */
    getWantedLevel: () => wantedLevel,
    resetWantedLevel() { wantedLevel = 0; wantedDecayT = 0; },
    /** A10: Trigger an external 2-hop PanicField pulse (e.g. crash/explosion). */
    emitPanicPulse,
    /** An explosion or gunfire: everyone in earshot runs, and their running spreads it further. */
    notifyBlast(x, z, power = 1) {
      const p = Math.max(0.3, Math.min(1, power));
      emitPanicPulse(x, z, p, 0, 5, 30 + 30 * p);
    },
    /** A06 / P01-P03: 3D PSX overhead bubble inspection & test spawn hooks. */
    getBubbles: () => (npcBubbles ? npcBubbles.getActive() : []),
    spawnBubble: (...args) => (npcBubbles ? npcBubbles.spawn(...args) : null),
    /** Test/inspection hook: a read-only snapshot of the live walkers (position, driver flag, waiting, fleeing). */
    inspectAgents() {
      const out = [];
      for (const a of live.values()) {
        if (a.gone) continue;
        const act = a.s && a.s.acts ? a.s.acts[a.k] : null;
        const pl = act ? act.place : null;
        out.push({
          id: a.res && a.res.id, x: a.x, z: a.z, isDriver: !!a.isDriver, waiting: (a.wait || 0) > 0.1, fleeing: (a.fleeT || 0) > 0, confront: (a.confrontT || 0) > 0, officer: !!a.officer,
          // debug view of the routine: what they are doing and where they are headed
          mode: a.mode, role: a.res && a.res.role, k: a.k, speed: a.speed, dist: a.dist, routeLen: a.route ? a.route.len : 0,
          stay: act ? act.stay : '', place: pl ? (pl.kind === 'door' ? 'door:' + ((pl.door && (pl.door.use === 'shop' ? (pl.door.shop && pl.door.shop.type) : pl.door.use)) || '?') : (pl.spot || pl.kind)) : '',
          until: act ? act.until : 0, chat: !!a.chatPartner, encounter: a.encounterRole || '', shopVisit: !!a.shopVisit, panic: a.panic || 0, witness: a.witnessState || '', state: a.state, hp: a.hp, down: a.down, fightT: a.fightT, confrontT: a.confrontT, shoveBackCd: a.shoveBackCd, staggerT: a.staggerT, copCallT: a.copCallT, stuckT: a.stuckT, unstickN: a.unstickN, thief: a.thiefPhase, chasing: a.chaseTarget ? a.chaseTarget.res.id : -1, robbed: !!a.robbedBy, personality: a.res.personality || null,
        });
      }
      return out;
    },
    /** A02: Expose most recent vehicle collider list for physical paramedic collision checks. */
    getRecentCars: () => lastCars,
    /** G04 / G05: Lightweight zero-alloc stats including current timePeriod and active encounters. */
    getStats() {
      let incap = 0;
      for (const rec of residentHealth.values()) {
        if (rec.permanentDead || isProneImmobile(rec.state)) incap++;
      }
      let enc = 0;
      for (const a of live.values()) {
        if (!a.gone && a.encounterRole) enc++;
      }
      _statsOut.live = live.size;
      _statsOut.drawn = drawn.length;
      _statsOut.incapacitated = incap;
      _statsOut.timePeriod = currentTimePeriod;
      _statsOut.gameMinute = lastGameMinute;
      _statsOut.encounters = enc;
      return _statsOut;
    },
    getDebugStats() {
      return this.getStats();
    },
    /** C05: Apply/restore warm FLIR thermal signature across LOD0/LOD1/LOD2 pedestrian materials. */
    setThermalVision,
    reset() {
      live.clear();
      occupiedSeats.clear();
      residentHealth.clear();
      verletByOwner.clear();
      for (let i = 0; i < verletPool.length; i++) verletPool[i].ownerId = -1;
      prevDrawnSet.clear();
      currDrawnSet.clear();
      activeHorn.active = false;
      activeHorn.ttl = 0.0;
      wantedLevel = 0;
      wantedDecayT = 0;
      for (let i = 0; i < MAX_PANIC_SOURCES; i++) panicSources[i].active = false;
      for (let i = 0; i < OFFENDER_BUF_SIZE; i++) offenderBuf[i].expiry = -1;
      filled = false;
      candAt = null;
      simTime = 0;
      currentTimePeriod = 'midday';
      lastGameMinute = 720;
      if (npcBubbles) npcBubbles.clear();
    },
    dispose() {
      live.clear();
      occupiedSeats.clear();
      residentHealth.clear();
      verletByOwner.clear();
      prevDrawnSet.clear();
      currDrawnSet.clear();
      if (variantMeshes) {
        for (let pIdx = 0; pIdx < variantMeshes.length; pIdx++) {
          for (const m of variantMeshes[pIdx]) { if (scene) scene.remove(m); m.dispose(); }
        }
      }
      if (meshes) {
        for (const m of meshes) { if (!m) continue; if (scene) scene.remove(m); m.dispose(); }
      }
      if (sleeveMesh) { if (scene) scene.remove(sleeveMesh); sleeveMesh.dispose(); }
      if (propMeshes) {
        for (const m of propMeshes) { if (!m) continue; if (scene) scene.remove(m); m.dispose(); }
      }
      if (npcBubbles) npcBubbles.dispose();
      if (lod1TorsoByVar) {
        for (const m of lod1TorsoByVar) { if (!m) continue; if (scene) scene.remove(m); m.dispose(); }
        lod1TorsoByVar = null;
      }
      if (lod1HeadByVar) {
        for (const m of lod1HeadByVar) { if (!m) continue; if (scene) scene.remove(m); m.dispose(); }
        lod1HeadByVar = null;
      }
      if (lod1Meshes) {
        for (let i = 1; i <= 2; i++) { const m = lod1Meshes[i]; if (!m) continue; if (scene) scene.remove(m); m.dispose(); }
      }
      if (lod2Mesh) { if (scene) scene.remove(lod2Mesh); lod2Mesh.dispose(); }
      if (lod2BaseMesh) { if (scene) scene.remove(lod2BaseMesh); lod2BaseMesh.dispose(); }
      for (let i = 0; i < ownedGeos.length; i++) ownedGeos[i].dispose();
      ownedGeos = [];
      _savedThermalMats.clear();
      _thermalOn = false;
      if (bodyMats) { for (const mt of bodyMats) mt.dispose(); }
      if (headMats) { for (const mt of headMats) mt.dispose(); }
      if (shadowMat) shadowMat.dispose();
      meshes = null; variantMeshes = null; propMeshes = null; sleeveMesh = null;
      lod1Meshes = null; lod2Mesh = null; lod2BaseMesh = null; bodyMats = null; headMats = null; shadowMat = null;
    },
  };
}

function distToSeg(px, pz, ax, az, bx, bz) {
  const dx = bx - ax, dz = bz - az, l2 = dx * dx + dz * dz || 1;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / l2));
  return hypot2(ax + dx * t - px, az + dz * t - pz);
}

export { CLOCK_RATE };
