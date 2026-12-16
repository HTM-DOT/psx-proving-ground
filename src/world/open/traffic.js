import * as THREE from 'three';
import { registry } from '../../registry.js';
import { makeRng } from './rng.js';
import { Bucket, ROAD_LIFT } from './chunk_mesh.js';
import { isSignalizedNode, signalPhase, streetscape } from './streetscape.js';
import { getLaneOffset, isMultiLaneRoad, ROAD_SPEED_LIMIT } from './roads.js';
import { hypot2 } from '../../shared/math.js';

// R7: beyond 45 m a detailed car switches to its baked 2-draw far proxy; back under 40 m
const FAR_LOD_IN = 45;
const FAR_LOD_OUT = 40;

// Ambient traffic for the open world: cheap kinematic cars that follow the road graph near
// the player and hand themselves to the physics engine (onPromote) when something touches them.

const SPEED = ROAD_SPEED_LIMIT;
export const ROAD_PRIORITY = { highway: 4, ring: 3, avenue: 2, rural: 2, street: 1, alley: 0, dirt: 0 };

// PROP-045 / PROP-054 / A18: Per-archetype headlight/taillight Y offsets + heights, and distinct van92 archetype
const SHAPES = [
  { name: 'sedan',  hx: 0.90, hz: 2.20, wr: 0.34, wfZ: -1.38, wrZ: 1.38, specKey: 'sedan90',   hlY: 0.68, hlH: 0.14, tlY: 0.72, tlH: 0.15, seatY: 0.88, seatZ: -0.18 },
  { name: 'hatch',  hx: 0.86, hz: 1.92, wr: 0.32, wfZ: -1.18, wrZ: 1.18, specKey: 'rally96',   hlY: 0.64, hlH: 0.14, tlY: 0.68, tlH: 0.14, seatY: 0.86, seatZ: -0.10 },
  { name: 'van',    hx: 1.04, hz: 2.58, wr: 0.38, wfZ: -1.68, wrZ: 1.62, specKey: 'van92',     hlY: 0.84, hlH: 0.18, tlY: 0.90, tlH: 0.20, seatY: 1.16, seatZ: -0.82 },
  { name: 'pickup', hx: 1.00, hz: 2.55, wr: 0.40, wfZ: -1.62, wrZ: 1.62, specKey: 'pickup4x4', hlY: 0.82, hlH: 0.16, tlY: 0.86, tlH: 0.18, seatY: 1.08, seatZ: -0.25 },
];
const HIT_DAMAGE_COOLDOWN = 0.35;
const SHAPE_WEIGHTS = [0.42, 0.26, 0.16, 0.16];
const DEADLOCK_TIMEOUT = 6.0;
// GTA-style patrol: a few police cruisers drive around in ordinary traffic. They stop at lights like
// everyone else, and main.js hands one to the police fleet when its officers see a crime.
const MAX_PATROL_CARS = 2;
const POLICE_PAINT = 0xe8edf2;
const COLORS = [0xb03a2e, 0x2e5fa8, 0xd8d4c8, 0x2a2c30, 0x3f7f4a, 0xd0a33a, 0x8a8f96, 0x6b2d5c];
// Cars appear at least SPAWN_MIN m away in front of the camera, but as close as SPAWN_BEHIND
// behind it (out of view), and SPAWN_FILL out of view while the pool is refilling after a
// load or a teleport, so the streets around the player are busy without popping in front of the camera.
export const SPAWN_MIN = 120, SPAWN_BEHIND = 40, SPAWN_FILL = 25, SPAWN_MAX = 460, DESPAWN = 540;
const CAND_RADIUS = SPAWN_MAX + 40, CAND_REFRESH = 40, LANE_SPACING = 70;
const GAP = 12, ENTRY_CLEAR = 14, YIELD_SEC = 0.55;
const NEAR_DEFAULT_COUNT = 14, NEAR_LOW_COUNT = 6, NEAR_DEFAULT_RADIUS = 150, NEAR_HYSTERESIS = 25;
const IDM_ACCEL = 3.2, IDM_COMF_DECEL = 4.5, IDM_MAX_DECEL = 14.0, IDM_HEADWAY = 1.2, IDM_JAM = 3.8;
const MOBIL_POLITENESS = 0.25, MOBIL_THRESHOLD = 0.55, MOBIL_B_SAFE = 4.0;
const OBSTACLE_SPAWN_CLEAR_SQ = 9.0 * 9.0;

// PROP-031 / A15: Dual-lane support delegated to canonical roads.js spec
function isMultiLane(edge) {
  return isMultiLaneRoad(edge.kind, edge.width);
}

function wrapAngle(a) {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

function clamp(v, lo, hi) {
  return v < lo ? lo : v > hi ? hi : v;
}

/** A15: Canonical lateral offset from road centre line to the right-hand travel lane. */
export function laneOffset(edge, laneIndex = 0) {
  return getLaneOffset(edge.kind, edge.width, laneIndex);
}

/**
 * A14: Shared forward hazard query for promoted traffic recoverMode & AI controllers.
 * Checks traffic signals, pedestrians, parked cars, ambient traffic, AI sims, and player.
 */
export function queryForwardHazards(x, z, yaw, speed, ctx) {
  const c = ctx || {};
  const out = c.out || { gap: Infinity, leadSpeed: 0, stopForSignal: false, signalPhase: 'green', walkerAhead: false, hazardType: 'none' };
  out.gap = Infinity;
  out.leadSpeed = 0;
  out.stopForSignal = false;
  out.signalPhase = 'green';
  out.walkerAhead = false;
  out.hazardType = 'none';

  const fx = -Math.sin(yaw || 0);
  const fz = -Math.cos(yaw || 0);
  const myHL = Number.isFinite(c.halfLength) ? c.halfLength : 2.3;
  const myHW = Number.isFinite(c.halfWidth) ? c.halfWidth : 0.95;
  const spd = Math.max(0, Number.isFinite(speed) ? speed : 0);

  // 1. Traffic signals ahead
  const signalAheadFn = c.signalAhead || (c.track && typeof c.track.signalAhead === 'function' ? c.track.signalAhead.bind(c.track) : null);
  if (signalAheadFn) {
    const sig = signalAheadFn(x, z, fx, fz);
    if (sig) {
      out.signalPhase = sig.phase || 'green';
      const stopDist = (sig.dist || 0) - 7.5 - myHL;
      const comfBrake = (spd * spd) / (2 * IDM_COMF_DECEL) + 1.5;
      if (sig.phase === 'red' && stopDist > -1.0 && stopDist < 48) {
        out.stopForSignal = true;
        const g = Math.max(0.05, stopDist);
        if (g < out.gap) { out.gap = g; out.leadSpeed = 0; out.hazardType = 'signal'; }
      } else if (sig.phase === 'yellow' && stopDist > comfBrake * 0.75 && stopDist < 48) {
        out.stopForSignal = true;
        const g = Math.max(0.1, stopDist);
        if (g < out.gap) { out.gap = g; out.leadSpeed = 0; out.hazardType = 'signal'; }
      }
    }
  }

  // 2. Pedestrians / walkers
  const walkers = c.walkers;
  if (walkers && walkers.length) {
    for (let i = 0; i < walkers.length; i++) {
      const w = walkers[i];
      if (!w) continue;
      const dx = w.x - x, dz = w.z - z;
      if (dx * dx + dz * dz > 36 * 36) continue;
      const along = dx * fx + dz * fz;
      if (along <= 0) continue;
      const lat = Math.abs(dx * fz - dz * fx);
      if (lat < myHW + 1.35) {
        const g = along - myHL - (w.prone ? 3.2 : 1.25);
        if (g < out.gap) {
          out.gap = g;
          out.leadSpeed = 0;
          out.walkerAhead = true;
          out.hazardType = 'walker';
        }
      }
    }
  }

  // 3. Parked cars / static road colliders
  const parked = c.parked;
  if (parked && parked.length) {
    for (let i = 0; i < parked.length; i++) {
      const pk = parked[i];
      if (!pk) continue;
      const dx = pk.x - x, dz = pk.z - z;
      if (dx * dx + dz * dz > 36 * 36) continue;
      const along = dx * fx + dz * fz;
      if (along <= 0) continue;
      const lat = Math.abs(dx * fz - dz * fx);
      if (lat < myHW + 1.15) {
        const g = along - myHL - 2.3;
        if (g < out.gap) { out.gap = g; out.leadSpeed = 0; out.hazardType = 'parked'; }
      }
    }
  } else if (c.track && typeof c.track.collidersNear === 'function') {
    const cols = c.track.collidersNear(x, z);
    if (cols && cols.length) {
      for (let i = 0; i < cols.length; i++) {
        const col = cols[i];
        if (!col || col.label !== 'parked') continue;
        const dx = col.cx - x, dz = col.cz - z;
        if (dx * dx + dz * dz > 36 * 36) continue;
        const along = dx * fx + dz * fz;
        if (along <= 0) continue;
        const lat = Math.abs(dx * fz - dz * fx);
        if (lat < myHW + (col.hx || 1.1) + 0.35) {
          const g = along - myHL - (col.hz || 2.3);
          if (g < out.gap) { out.gap = g; out.leadSpeed = 0; out.hazardType = 'parked'; }
        }
      }
    }
  }

  // 4. Ambient traffic cars
  const tCars = c.trafficCars || (c.traffic && typeof c.traffic.cars === 'function' ? c.traffic.cars() : null);
  if (tCars && tCars.length) {
    for (let i = 0; i < tCars.length; i++) {
      const tc = tCars[i];
      if (!tc) continue;
      const dx = tc.x - x, dz = tc.z - z;
      if (dx * dx + dz * dz > 42 * 42) continue;
      const along = dx * fx + dz * fz;
      if (along <= 0) continue;
      const lat = Math.abs(dx * fz - dz * fx);
      if (lat < myHW + (tc.hx || 0.95) + 0.55) {
        const g = along - myHL - (tc.hz || 2.3);
        if (g < out.gap) {
          out.gap = g;
          const tFx = -Math.sin(tc.yaw || 0), tFz = -Math.cos(tc.yaw || 0);
          out.leadSpeed = Math.max(0, (tFx * fx + tFz * fz) * (tc.speed || 0));
          out.hazardType = 'traffic';
        }
      }
    }
  }

  // 5. Physics vehicles (AI sims + player)
  const checkSim = (sim, typeLabel) => {
    if (!sim || !sim.pos || sim === c.selfSim) return;
    const dx = sim.pos.x - x, dz = sim.pos.z - z;
    if (dx * dx + dz * dz > 42 * 42) return;
    const along = dx * fx + dz * fz;
    if (along <= 0) return;
    const lat = Math.abs(dx * fz - dz * fx);
    const oHW = (sim.spec && sim.spec.halfWidth) ? sim.spec.halfWidth : 0.95;
    const oHL = (sim.spec && sim.spec.halfLength) ? sim.spec.halfLength : 2.3;
    if (lat < myHW + oHW + 0.55) {
      const g = along - myHL - oHL;
      if (g < out.gap) {
        out.gap = g;
        out.leadSpeed = sim.vel ? Math.max(0, sim.vel.x * fx + sim.vel.z * fz) : 0;
        out.hazardType = typeLabel;
      }
    }
  };
  if (c.playerSim) checkSim(c.playerSim, 'player');
  const otherSims = c.otherSims || c.aiSims;
  if (otherSims && otherSims.length) {
    for (let i = 0; i < otherSims.length; i++) checkSim(otherSims[i], 'vehicle');
  }

  return out;
}

/** Point on segment i (pts[i-1] -> pts[i]) at fraction t, shifted to the right-hand lane. */
export function laneOffsetPoint(edge, i, t, dir, customOff) {
  const a = edge.pts[i - 1], b = edge.pts[i];
  const dx = b.x - a.x, dz = b.z - a.z, L = hypot2(dx, dz) || 1;
  // travel direction; with +Y up and forward f, the right side is (-fz, fx)
  const fx = (dx / L) * dir, fz = (dz / L) * dir;
  const off = customOff != null ? customOff : laneOffset(edge, 0);
  return { x: a.x + dx * t - fz * off, z: a.z + dz * t + fx * off };
}

/**
 * PROP-044 / PROP-045 / A12 / A13: Procedural 512x512 Canvas2D vehicle atlas with mipmaps & alpha paint mask.
 * Alpha channel = 255 on paintable body panels (tinted by instanceColor), 0 on windows, headlights,
 * taillights, grilles, bumpers, trim, bed liner, and license plates so instanceColor never bleeds into them.
 *
 * Clean non-overlapping UV layout (flipY = true: v = 1 - cy/512):
 *   UV_SIDE        [0.02, 0.67, 0.48, 0.98] -> Side body doors (seams, handles, rub-strip, lower rocker)
 *   UV_PAINT       [0.02, 0.52, 0.23, 0.64] -> Clean solid painted panel (roof, hood, trunk, pillars, fenders)
 *   UV_TRIM        [0.27, 0.52, 0.36, 0.64] -> Untinted dark charcoal bumper / mirror / roof-rail / wheel-arch
 *   UV_BED         [0.39, 0.52, 0.48, 0.64] -> Untinted dark ribbed pickup cargo bed liner
 *   UV_GLASS_SIDE  [0.52, 0.77, 0.98, 0.98] -> Untinted side windows WITH vertical B-pillar divider
 *   UV_GLASS_CLEAN [0.52, 0.52, 0.98, 0.73] -> Untinted clean windshield / rear window glass (NO B-pillar!)
 *   UV_FRONT       [0.02, 0.02, 0.48, 0.48] -> Front fascia (paint surround, grille, badge, headlights, plate, bumper)
 *   UV_REAR        [0.52, 0.02, 0.98, 0.48] -> Rear fascia (paint surround, taillights, rear plate, rear bumper)
 *   UV_GRILLE      [0.16, 0.28, 0.34, 0.39] -> Untinted slatted front grille
 *   UV_PLATE       [0.18, 0.16, 0.32, 0.22] -> Untinted license plate
 */
const UV_SIDE        = [0.02, 0.67, 0.48, 0.98];
const UV_PAINT       = [0.02, 0.52, 0.23, 0.64];
const UV_TRIM        = [0.27, 0.52, 0.36, 0.64];
const UV_BED         = [0.39, 0.52, 0.48, 0.64];
const UV_GLASS_SIDE  = [0.52, 0.77, 0.98, 0.98];
const UV_GLASS_CLEAN = [0.52, 0.52, 0.98, 0.73];
const UV_FRONT       = [0.02, 0.02, 0.48, 0.48];
const UV_REAR        = [0.52, 0.02, 0.98, 0.48];
const UV_GRILLE      = [0.16, 0.28, 0.34, 0.39];
const UV_PLATE       = [0.18, 0.16, 0.32, 0.22];

let _trafficAtlasTex = null;
function createTrafficAtlasTexture() {
  if (_trafficAtlasTex) return _trafficAtlasTex;
  if (typeof document === 'undefined') return null;
  const W = 512, H = 512;
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const ctx = c.getContext('2d');
  if (!ctx) return null;

  // Separate mask canvas: white (#ffffff) = paintable body panel (alpha 255), black (#000000) = untinted (alpha 0)
  const mc = document.createElement('canvas');
  mc.width = W; mc.height = H;
  const mctx = mc.getContext('2d');

  const maskNoPaint = (x, y, w, h) => {
    if (!mctx) return;
    mctx.fillStyle = '#000000';
    mctx.fillRect(x, y, w, h);
  };

  if (mctx) {
    mctx.fillStyle = '#ffffff';
    mctx.fillRect(0, 0, W, H);
  }

  // Base bright neutral paint (multiplied by instanceColor where alpha = 1)
  ctx.fillStyle = '#eceef2';
  ctx.fillRect(0, 0, W, H);

  // ---- Upper-left [0..256, 0..176]: Side body panels with door seams, handles, rub-strip, rocker ----
  const sideGrad = ctx.createLinearGradient(0, 0, 0, 176);
  sideGrad.addColorStop(0.0, '#f4f6fa');
  sideGrad.addColorStop(0.35, '#eceef2');
  sideGrad.addColorStop(0.75, '#d6dae0');
  sideGrad.addColorStop(1.0, '#bcc2cc');
  ctx.fillStyle = sideGrad;
  ctx.fillRect(0, 0, 256, 176);
  // Subtle shoulder crease line
  ctx.fillStyle = 'rgba(255,255,255,0.28)';
  ctx.fillRect(4, 24, 248, 4);
  ctx.fillStyle = 'rgba(18,22,28,0.18)';
  ctx.fillRect(4, 28, 248, 3);
  // Door seam lines
  ctx.strokeStyle = 'rgba(18,22,28,0.36)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(86, 8); ctx.lineTo(86, 152);
  ctx.moveTo(172, 8); ctx.lineTo(172, 152);
  ctx.stroke();
  // Rub-strip trim (untinted dark rubber)
  ctx.fillStyle = '#22262c';
  ctx.fillRect(8, 102, 240, 12);
  maskNoPaint(8, 102, 240, 12);
  // Door handles (untinted)
  ctx.fillStyle = '#191d23';
  ctx.fillRect(94, 62, 22, 8);
  ctx.fillRect(180, 62, 22, 8);
  maskNoPaint(94, 62, 22, 8);
  maskNoPaint(180, 62, 22, 8);
  // Lower rocker dark trim
  ctx.fillStyle = '#1b1f25';
  ctx.fillRect(0, 154, 256, 22);
  maskNoPaint(0, 154, 256, 22);

  // ---- Mid-left [0..128, 176..256]: Clean solid painted panel (roof, hood, trunk, pillars, bed rails) ----
  const paintGrad = ctx.createLinearGradient(0, 176, 128, 256);
  paintGrad.addColorStop(0.0, '#f4f6fa');
  paintGrad.addColorStop(0.5, '#eceef2');
  paintGrad.addColorStop(1.0, '#e2e6ec');
  ctx.fillStyle = paintGrad;
  ctx.fillRect(0, 176, 128, 80);

  // ---- Mid-center [128..192, 176..256]: Untinted dark charcoal trim (bumpers, mirrors, wheel arches, roof rails) ----
  ctx.fillStyle = '#1d2128';
  ctx.fillRect(128, 176, 64, 80);
  ctx.fillStyle = '#252a33';
  ctx.fillRect(128, 176, 64, 14);
  maskNoPaint(128, 176, 64, 80);

  // ---- Mid-center-right [192..256, 176..256]: Untinted dark ribbed cargo bed liner ----
  ctx.fillStyle = '#171a20';
  ctx.fillRect(192, 176, 64, 80);
  ctx.fillStyle = '#232830';
  for (let bx = 196; bx < 254; bx += 8) ctx.fillRect(bx, 180, 3, 72);
  maskNoPaint(192, 176, 64, 80);

  // ---- Upper-right TOP half [256..512, 0..128]: Side glass WITH B-pillar (100% untinted) ----
  const sideGlassGrad = ctx.createLinearGradient(256, 0, 512, 128);
  sideGlassGrad.addColorStop(0.0, '#86b2d6');
  sideGlassGrad.addColorStop(0.35, '#3b5772');
  sideGlassGrad.addColorStop(0.75, '#192634');
  sideGlassGrad.addColorStop(1.0, '#0f1720');
  ctx.fillStyle = sideGlassGrad;
  ctx.fillRect(256, 0, 256, 128);
  ctx.fillStyle = 'rgba(225,244,255,0.20)';
  ctx.beginPath();
  ctx.moveTo(286, 8); ctx.lineTo(342, 8); ctx.lineTo(314, 120); ctx.lineTo(272, 120);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(225,244,255,0.12)';
  ctx.beginPath();
  ctx.moveTo(410, 8); ctx.lineTo(444, 8); ctx.lineTo(416, 120); ctx.lineTo(394, 120);
  ctx.closePath();
  ctx.fill();
  // Window frame + B-pillar vertical divider (side windows ONLY)
  ctx.strokeStyle = '#14181e';
  ctx.lineWidth = 10;
  ctx.strokeRect(261, 5, 246, 118);
  ctx.fillStyle = '#161a20';
  ctx.fillRect(380, 0, 12, 128);
  maskNoPaint(256, 0, 256, 128);

  // ---- Upper-right BOTTOM half [256..512, 128..256]: Clean Windshield / Rear Glass (A13: NO B-pillar!) ----
  const windGrad = ctx.createLinearGradient(256, 128, 512, 256);
  windGrad.addColorStop(0.0, '#96c2e4');
  windGrad.addColorStop(0.32, '#415f7c');
  windGrad.addColorStop(0.74, '#1b2836');
  windGrad.addColorStop(1.0, '#101822');
  ctx.fillStyle = windGrad;
  ctx.fillRect(256, 128, 256, 128);
  // Subtle diagonal Fresnel reflection streaks
  ctx.fillStyle = 'rgba(230,246,255,0.22)';
  ctx.beginPath();
  ctx.moveTo(292, 136); ctx.lineTo(356, 136); ctx.lineTo(324, 248); ctx.lineTo(276, 248);
  ctx.closePath();
  ctx.fill();
  ctx.fillStyle = 'rgba(230,246,255,0.11)';
  ctx.beginPath();
  ctx.moveTo(378, 136); ctx.lineTo(408, 136); ctx.lineTo(376, 248); ctx.lineTo(356, 248);
  ctx.closePath();
  ctx.fill();
  // Outer rubber gasket frame only — zero center bar!
  ctx.strokeStyle = '#14181e';
  ctx.lineWidth = 8;
  ctx.strokeRect(260, 132, 248, 120);
  maskNoPaint(256, 128, 256, 128);

  // ---- Lower-left quadrant [0..256, 256..512]: Front fascia (paintable surround + untinted grille/headlights/plate/bumper) ----
  ctx.fillStyle = '#dfe3e9';
  ctx.fillRect(0, 256, 256, 256);
  // Grille housing (untinted)
  ctx.fillStyle = '#16191e';
  ctx.fillRect(72, 304, 112, 72);
  ctx.fillStyle = '#2f353f';
  for (let y = 314; y < 370; y += 12) ctx.fillRect(80, y, 96, 5);
  ctx.fillStyle = '#a8b0bc';
  ctx.fillRect(118, 330, 20, 16); // front badge
  maskNoPaint(72, 304, 112, 72);
  // Headlights (untinted warm glass + amber corner markers)
  ctx.fillStyle = '#fff6d8';
  ctx.fillRect(16, 304, 48, 46);
  ctx.fillRect(192, 304, 48, 46);
  ctx.fillStyle = '#e89524';
  ctx.fillRect(16, 338, 16, 12);
  ctx.fillRect(224, 338, 16, 12);
  ctx.strokeStyle = '#303640';
  ctx.lineWidth = 3;
  ctx.strokeRect(16, 304, 48, 46);
  ctx.strokeRect(192, 304, 48, 46);
  maskNoPaint(14, 302, 52, 50);
  maskNoPaint(190, 302, 52, 50);
  // Front bumper + intake (untinted)
  ctx.fillStyle = '#1c2026';
  ctx.fillRect(0, 424, 256, 88);
  ctx.fillStyle = '#101318';
  ctx.fillRect(48, 444, 160, 28);
  maskNoPaint(0, 424, 256, 88);
  // Front license plate (untinted)
  ctx.fillStyle = '#f3efe2';
  ctx.fillRect(92, 400, 72, 30);
  ctx.fillStyle = '#203864';
  ctx.fillRect(96, 404, 64, 7);
  ctx.fillStyle = '#262a30';
  ctx.fillRect(102, 416, 52, 8);
  maskNoPaint(90, 398, 76, 34);

  // ---- Lower-right quadrant [256..512, 256..512]: Rear fascia (paintable trunk + untinted taillights/plate/bumper) ----
  ctx.fillStyle = '#dfe3e9';
  ctx.fillRect(256, 256, 256, 256);
  // Taillight housings (untinted red + amber + reverse white)
  ctx.fillStyle = '#a81c18';
  ctx.fillRect(270, 304, 58, 44);
  ctx.fillRect(440, 304, 58, 44);
  ctx.fillStyle = '#e88b20';
  ctx.fillRect(270, 348, 28, 16);
  ctx.fillRect(470, 348, 28, 16);
  ctx.fillStyle = '#e6eaf0';
  ctx.fillRect(298, 348, 22, 16);
  ctx.fillRect(448, 348, 22, 16);
  ctx.strokeStyle = '#261414';
  ctx.lineWidth = 3;
  ctx.strokeRect(270, 304, 58, 60);
  ctx.strokeRect(440, 304, 58, 60);
  maskNoPaint(268, 302, 62, 64);
  maskNoPaint(438, 302, 62, 64);
  // Rear license plate (untinted)
  ctx.fillStyle = '#f3efe2';
  ctx.fillRect(352, 368, 64, 30);
  ctx.fillStyle = '#203864';
  ctx.fillRect(356, 372, 56, 7);
  ctx.fillStyle = '#262a30';
  ctx.fillRect(362, 384, 44, 8);
  maskNoPaint(350, 366, 68, 34);
  // Rear bumper (untinted)
  ctx.fillStyle = '#1b1f25';
  ctx.fillRect(256, 430, 256, 82);
  maskNoPaint(256, 430, 256, 82);

  // Copy paint mask into alpha channel of atlas (keeping RGB 100% intact)
  if (mctx && typeof ctx.getImageData === 'function' && typeof ctx.putImageData === 'function') {
    const img = ctx.getImageData(0, 0, W, H);
    const mImg = mctx.getImageData(0, 0, W, H);
    const d = img.data, md = mImg.data;
    for (let i = 0; i < d.length; i += 4) {
      d[i + 3] = md[i]; // 255 = paintable body panel, 0 = untinted glass/lights/grille/plates/trim
    }
    ctx.putImageData(img, 0, 0);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  _trafficAtlasTex = tex;
  return tex;
}

/**
 * PROP-044: Patch traffic material so instanceColor * vertexColor tints ONLY pixels where atlas alpha > 0,
 * keeping windows, headlights, taillights, grilles, trim, and license plates in their real colors.
 */
function applyAlphaPaintMaskShader(mat) {
  if (!mat) return mat;
  const prevCompile = mat.onBeforeCompile;
  const prevKey = typeof mat.customProgramCacheKey === 'function' ? mat.customProgramCacheKey.bind(mat) : null;
  mat.customProgramCacheKey = function () {
    return (prevKey ? prevKey() : 'traffic_std') + '_pmask512';
  };
  mat.onBeforeCompile = function (shader, renderer) {
    if (typeof prevCompile === 'function') prevCompile.call(this, shader, renderer);
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#ifdef USE_MAP
        vec4 texelColor = texture2D( map, vUv );
        texelColor = mapTexelToLinear( texelColor );
        #if defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
          diffuseColor.rgb *= mix( texelColor.rgb, texelColor.rgb * vColor.rgb, texelColor.a );
        #else
          diffuseColor.rgb *= texelColor.rgb;
        #endif
      #endif`
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#ifndef USE_MAP
        #if defined( USE_COLOR_ALPHA )
          diffuseColor *= vColor;
        #elif defined( USE_COLOR ) || defined( USE_INSTANCING_COLOR )
          diffuseColor.rgb *= vColor;
        #endif
      #endif`
    );
  };
  return mat;
}

/** Add a quad with explicit atlas UV rect [u0, v0, u1, v1] and per-vertex baked AO colors. */
function addAtlasQuadAO(b, p0, p1, p2, p3, n, c0, c1, c2, c3, uv) {
  const i0 = b.v(p0[0], p0[1], p0[2], uv[0], uv[1], c0);
  const i1 = b.v(p1[0], p1[1], p1[2], uv[2], uv[1], c1);
  const i2 = b.v(p2[0], p2[1], p2[2], uv[2], uv[3], c2);
  const i3 = b.v(p3[0], p3[1], p3[2], uv[0], uv[3], c3);
  b.quad(i0, i1, i2, i3, n[0], n[1], n[2]);
}

/** Axis-aligned box with exact per-face atlas UV rects and vertical baked Vertex AO (zero garbled 0..1 UVs). */
function addAtlasBox(b, cx, cz, y0, y1, hx, hz, uvFront, uvRear, uvSides, uvTop, colBot, colTop) {
  const bFL = [cx - hx, y0, cz - hz], bFR = [cx + hx, y0, cz - hz];
  const bRR = [cx + hx, y0, cz + hz], bRL = [cx - hx, y0, cz + hz];
  const tFL = [cx - hx, y1, cz - hz], tFR = [cx + hx, y1, cz - hz];
  const tRR = [cx + hx, y1, cz + hz], tRL = [cx - hx, y1, cz + hz];
  addAtlasQuadAO(b, bFL, bFR, tFR, tFL, [0, 0, -1], colBot, colBot, colTop, colTop, uvFront);
  addAtlasQuadAO(b, bRR, bRL, tRL, tRR, [0, 0, 1],  colBot, colBot, colTop, colTop, uvRear);
  addAtlasQuadAO(b, bRL, bFL, tFL, tRL, [-1, 0, 0], colBot, colBot, colTop, colTop, uvSides);
  addAtlasQuadAO(b, bFR, bRR, tRR, tFR, [1, 0, 0],  colBot, colBot, colTop, colTop, uvSides);
  addAtlasQuadAO(b, tFL, tFR, tRR, tRL, [0, 1, 0],  colTop, colTop, colTop, colTop, uvTop);
}

/** Tapered 3D frustum mapped cleanly onto exact per-face atlas UVs with vertical baked Vertex AO. */
function addAtlasFrustum(b, bx, bzF, bzR, y0, tx, tzF, tzR, y1, colBot, colTop, uvFront, uvRear, uvSides, uvTop) {
  const bFL = [-bx, y0, bzF], bFR = [bx, y0, bzF], bRR = [bx, y0, bzR], bRL = [-bx, y0, bzR];
  const tFL = [-tx, y1, tzF], tFR = [tx, y1, tzF], tRR = [tx, y1, tzR], tRL = [-tx, y1, tzR];
  const dy = y1 - y0;
  addAtlasQuadAO(b, bFL, bFR, tFR, tFL, [0, tzF - bzF, -dy], colBot, colBot, colTop, colTop, uvFront);
  addAtlasQuadAO(b, bRR, bRL, tRL, tRR, [0, bzR - tzR, dy],  colBot, colBot, colTop, colTop, uvRear);
  addAtlasQuadAO(b, bRL, bFL, tFL, tRL, [-dy, bx - tx, 0],   colBot, colBot, colTop, colTop, uvSides);
  addAtlasQuadAO(b, bFR, bRR, tRR, tFR, [dy, bx - tx, 0],    colBot, colBot, colTop, colTop, uvSides);
  addAtlasQuadAO(b, tFL, tFR, tRR, tRL, [0, 1, 0],           colTop, colTop, colTop, colTop, uvTop);
}

/** Add angled A/B/C cabin pillars framing the greenhouse (clean painted UV_PAINT, subtle AO). */
function addCabinPillar(b, sx, bx, bz, y0, tx, tz, y1, zHalf, colBot, colTop) {
  const xOut0 = sx * (bx + 0.006), xIn0 = sx * (bx - 0.032);
  const xOut1 = sx * (tx + 0.006), xIn1 = sx * (tx - 0.032);
  const p0 = [xOut0, y0, bz - zHalf], p1 = [xOut0, y0, bz + zHalf];
  const p2 = [xOut1, y1, tz + zHalf], p3 = [xOut1, y1, tz - zHalf];
  const q0 = [xIn0, y0, bz - zHalf],  q1 = [xIn0, y0, bz + zHalf];
  const q2 = [xIn1, y1, tz + zHalf],  q3 = [xIn1, y1, tz - zHalf];
  addAtlasQuadAO(b, p0, p1, p2, p3, [sx, 0.25, 0], colBot, colBot, colTop, colTop, UV_PAINT);
  addAtlasQuadAO(b, q0, p0, p3, q3, [0, 0.2, -1],  colBot, colBot, colTop, colTop, UV_PAINT);
  addAtlasQuadAO(b, p1, q1, q2, p2, [0, 0.2, 1],   colBot, colBot, colTop, colTop, UV_PAINT);
}

/** Add sculpted side mirrors (left & right stalks + housing) using exact atlas UVs. */
function addSideMirrors(b, hx, yBase, zPos, trimBot, trimTop, paintBot, paintTop) {
  for (const sx of [-1, 1]) {
    // Dark mirror stalk
    addAtlasBox(b, sx * (hx + 0.03), zPos, yBase, yBase + 0.055, 0.045, 0.025, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, trimBot, trimTop);
    // Sculpted painted mirror housing cap
    addAtlasBox(b, sx * (hx + 0.105), zPos + 0.01, yBase + 0.01, yBase + 0.115, 0.055, 0.048, UV_PAINT, UV_TRIM, UV_PAINT, UV_PAINT, paintBot, paintTop);
  }
}

/** PROP-045: Unit spinning 14-sided wheel geometry (radius=1, halfWidth=0.145) for traffic-wheels InstancedMesh. */
function wheelGeometry() {
  const b = new Bucket();
  const sides = 14;
  const tireCol = [0.13, 0.13, 0.14];
  const rimCol = [0.72, 0.74, 0.78];
  const hubCol = [0.46, 0.48, 0.52];
  const hw = 0.145;
  const ringIn = [], ringOut = [];
  for (let k = 0; k < sides; k++) {
    const a = (k / sides) * Math.PI * 2;
    const py = Math.cos(a), pz = Math.sin(a);
    ringIn.push(b.v(-hw, py, pz, k / sides, 0, tireCol));
    ringOut.push(b.v(hw, py, pz, k / sides, 1, tireCol));
  }
  for (let k = 0; k < sides; k++) {
    const kn = (k + 1) % sides;
    const aMid = ((k + 0.5) / sides) * Math.PI * 2;
    b.quad(ringIn[k], ringIn[kn], ringOut[kn], ringOut[k], 0, Math.cos(aMid), Math.sin(aMid));
  }
  const cIn = b.v(-hw, 0, 0, 0.5, 0.5, tireCol);
  const cOut = b.v(hw, 0, 0, 0.5, 0.5, tireCol);
  for (let k = 0; k < sides; k++) {
    const kn = (k + 1) % sides;
    b.tri(ringIn[k], ringIn[kn], cIn, -1, 0, 0);
    b.tri(ringOut[k], ringOut[kn], cOut, 1, 0, 0);
  }
  // Alloy rim + recessed center cap on both faces
  for (const sgn of [-1, 1]) {
    const hx = sgn * (hw + 0.014);
    const hr = 0.58;
    const hc = b.v(hx, 0, 0, 0.5, 0.5, hubCol);
    const hRing = [];
    for (let k = 0; k < sides; k++) {
      const a = (k / sides) * Math.PI * 2;
      hRing.push(b.v(hx, Math.cos(a) * hr, Math.sin(a) * hr, 0.5, 0.5, rimCol));
    }
    for (let k = 0; k < sides; k++) b.tri(hRing[k], hRing[(k + 1) % sides], hc, sgn, 0, 0);
  }
  return b.geometry();
}

/**
 * A12 / P21: Recessed dark wheel arches tucked strictly INSIDE the fender silhouette (xOuter < sh.hx)
 * using exact UV_TRIM coordinates and dark Vertex AO so wheels sit naturally inside arches without
 * any protruding exterior slabs or garbled UVs.
 */
function addWheelWellRecesses(b, sh) {
  const wellDark = [0.08, 0.08, 0.09];
  const wellMid  = [0.14, 0.15, 0.17];
  const wr = sh.wr || 0.34;
  const rArch = wr * 1.18;
  const xOuter = sh.hx - 0.025; // strictly tucked inside sh.hx
  const xInner = Math.max(0.25, sh.hx - 0.28);
  const cy = wr * 0.98;
  const segs = 5;
  for (const wz of [sh.wfZ, sh.wrZ]) {
    for (const sx of [-1, 1]) {
      // Recessed inner dark backing plate
      const z0 = wz - rArch, z1 = wz + rArch;
      const y0 = Math.max(0.16, cy - wr * 0.55);
      const yTop = Math.min(0.92, cy + rArch);
      addAtlasQuadAO(
        b,
        [sx * xInner, y0, z0], [sx * xInner, y0, z1],
        [sx * xInner, yTop, z1], [sx * xInner, yTop, z0],
        [sx, 0, 0], wellDark, wellDark, wellDark, wellDark, UV_TRIM
      );
      // 5-segment recessed polygonal wheel-arch ceiling liner tucked inside fender
      for (let k = 0; k < segs; k++) {
        const a0 = (k / segs) * Math.PI;
        const a1 = ((k + 1) / segs) * Math.PI;
        const az0 = wz - Math.cos(a0) * rArch, ay0 = cy + Math.sin(a0) * rArch;
        const az1 = wz - Math.cos(a1) * rArch, ay1 = cy + Math.sin(a1) * rArch;
        const am = (a0 + a1) * 0.5;
        addAtlasQuadAO(
          b,
          [sx * xInner, ay0, az0], [sx * xOuter, ay0, az0],
          [sx * xOuter, ay1, az1], [sx * xInner, ay1, az1],
          [0, -Math.sin(am), Math.cos(am)], wellDark, wellMid, wellMid, wellDark, UV_TRIM
        );
      }
    }
  }
}

/**
 * A11 / A12 / A13 / A18: Sculpted multi-part traffic body mesh for the 4 archetypes with baked Vertex AO,
 * exact per-face atlas UVs, clean B-pillar-free windshields, recessed wheel wells, distinct bumpers,
 * A/B/C pillars, side mirrors, roof rails (hatch/SUV), open ribbed cargo bed (pickup), and sculpted van92 body.
 */
function shapeGeometry(sh) {
  const b = new Bucket();
  const aoSill   = [0.64, 0.65, 0.68];
  const aoLower  = [0.80, 0.81, 0.84];
  const aoMid    = [0.92, 0.93, 0.95];
  const aoCrown  = [1.00, 1.00, 1.00];
  const aoTrimB  = [0.58, 0.60, 0.64];
  const aoTrimT  = [0.86, 0.88, 0.92];
  const aoGlassB = [0.84, 0.88, 0.94];
  const aoGlassT = [1.00, 1.00, 1.00];
  const aoBedB   = [0.55, 0.57, 0.62];
  const aoBedT   = [0.82, 0.84, 0.88];
  const { hx, hz } = sh;

  if (sh.name === 'van') {
    // A18: Sculpted van92 silhouette (sloped nose, sliding door sides, twin rear doors, longitudinal roof ribs)
    addAtlasBox(b, 0, 0, 0.28, 0.44, hx * 0.90, hz * 0.96, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    // Distinct heavy-duty front & rear bumpers
    addAtlasBox(b, 0, -hz - 0.02, 0.34, 0.54, hx * 1.01, 0.08, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addAtlasBox(b, 0,  hz + 0.02, 0.36, 0.56, hx * 1.00, 0.08, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    // Sculpted lower van body (front fascia, rear twin-door fascia, side sliding-door panels)
    addAtlasFrustum(b, hx, -hz, hz, 0.42, hx * 0.96, -hz + 0.08, hz - 0.04, 1.14, aoSill, aoMid, UV_FRONT, UV_REAR, UV_SIDE, UV_PAINT);
    // Short sloped forward van nose/hood cowling
    addAtlasFrustum(b, hx * 0.95, -hz + 0.06, -hz + 0.58, 1.12, hx * 0.90, -hz + 0.24, -hz + 0.60, 1.24, aoLower, aoCrown, UV_FRONT, UV_PAINT, UV_PAINT, UV_PAINT);
    // Forward cab greenhouse (clean B-pillar-free windshield + side cab windows)
    addAtlasFrustum(b, hx * 0.92, -hz + 0.54, -hz + 1.56, 1.16, hx * 0.84, -hz + 0.96, -hz + 1.56, 1.98, aoGlassB, aoGlassT, UV_GLASS_CLEAN, UV_PAINT, UV_GLASS_SIDE, UV_PAINT);
    // Rear enclosed sculpted cargo box (painted sides with sliding door line, rear glass/doors)
    addAtlasFrustum(b, hx * 0.93, -hz + 1.54, hz - 0.05, 1.14, hx * 0.85, -hz + 1.56, hz - 0.14, 1.98, aoLower, aoCrown, UV_PAINT, UV_GLASS_CLEAN, UV_SIDE, UV_PAINT);
    // A & B pillars
    for (const sx of [-1, 1]) {
      addCabinPillar(b, sx, hx * 0.92, -hz + 0.56, 1.16, hx * 0.84, -hz + 0.96, 1.98, 0.055, aoMid, aoCrown);
      addCabinPillar(b, sx, hx * 0.92, -hz + 1.52, 1.16, hx * 0.84, -hz + 1.54, 1.98, 0.065, aoMid, aoCrown);
    }
    // 3 longitudinal stamped roof stiffening ribs
    for (const rx of [-hx * 0.46, 0, hx * 0.46]) {
      addAtlasBox(b, rx, 0.25, 1.97, 2.02, 0.045, hz * 0.62, UV_PAINT, UV_PAINT, UV_PAINT, UV_PAINT, aoMid, aoCrown);
    }
    // Recessed front grille & rear license plate details
    addAtlasBox(b, 0, -hz - 0.005, 0.68, 0.96, hx * 0.46, 0.02, UV_GRILLE, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addAtlasBox(b, 0,  hz + 0.005, 0.66, 0.80, 0.24, 0.015, UV_TRIM, UV_PLATE, UV_TRIM, UV_TRIM, aoTrimT, aoCrown);
    addSideMirrors(b, hx * 0.94, 1.24, -hz + 0.78, aoTrimB, aoTrimT, aoMid, aoCrown);
  } else if (sh.name === 'pickup') {
    // Underbody chassis rail
    addAtlasBox(b, 0, 0, 0.30, 0.48, hx * 0.88, hz * 0.95, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    // Heavy-duty front & rear step bumpers
    addAtlasBox(b, 0, -hz - 0.02, 0.38, 0.58, hx * 1.01, 0.09, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addAtlasBox(b, 0,  hz + 0.02, 0.40, 0.60, hx * 1.00, 0.09, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    // Forward engine bay + cab lower tub (front fascia to cab rear)
    addAtlasFrustum(b, hx, -hz, 0.48, 0.44, hx * 0.95, -hz + 0.09, 0.48, 1.08, aoSill, aoMid, UV_FRONT, UV_PAINT, UV_SIDE, UV_PAINT);
    // Sloped sculpted hood
    addAtlasFrustum(b, hx * 0.93, -hz + 0.08, -0.86, 1.06, hx * 0.87, -hz + 0.24, -0.84, 1.18, aoLower, aoCrown, UV_FRONT, UV_PAINT, UV_PAINT, UV_PAINT);
    // Forward cab greenhouse (clean B-pillar-free front & rear windows, side windows with pillar)
    addAtlasFrustum(b, hx * 0.90, -0.88, 0.44, 1.08, hx * 0.78, -0.44, 0.34, 1.82, aoGlassB, aoGlassT, UV_GLASS_CLEAN, UV_GLASS_CLEAN, UV_GLASS_SIDE, UV_PAINT);
    // A & B cab pillars
    for (const sx of [-1, 1]) {
      addCabinPillar(b, sx, hx * 0.90, -0.86, 1.08, hx * 0.78, -0.44, 1.82, 0.052, aoMid, aoCrown);
      addCabinPillar(b, sx, hx * 0.90,  0.42, 1.08, hx * 0.78,  0.34, 1.82, 0.060, aoMid, aoCrown);
    }
    // True open pickup cargo bed: recessed dark ribbed bed floor + sculpted left/right side walls + tailgate
    const bedZ0 = 0.48, bedZ1 = hz - 0.04;
    const bedLenH = (bedZ1 - bedZ0) * 0.5;
    const bedMidZ = (bedZ0 + bedZ1) * 0.5;
    // Lower bed floor tub (recessed down to y = 0.74 so bed is genuinely open!)
    addAtlasBox(b, 0, bedMidZ, 0.44, 0.74, hx * 0.88, bedLenH, UV_BED, UV_BED, UV_BED, UV_BED, aoBedB, aoBedT);
    // Left & right sculpted bed side walls (painted exterior + top rail, dark inner wall)
    for (const sx of [-1, 1]) {
      addAtlasBox(b, sx * (hx - 0.09), bedMidZ, 0.44, 1.08, 0.09, bedLenH, UV_PAINT, UV_PAINT, UV_SIDE, UV_PAINT, aoSill, aoMid);
    }
    // Rear sculpted tailgate (rear fascia exterior, clean painted top cap)
    addAtlasBox(b, 0, bedZ1 - 0.06, 0.44, 1.08, hx * 0.96, 0.06, UV_BED, UV_REAR, UV_PAINT, UV_PAINT, aoSill, aoMid);
    // Recessed front grille & license plate
    addAtlasBox(b, 0, -hz - 0.005, 0.66, 0.92, hx * 0.44, 0.02, UV_GRILLE, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addSideMirrors(b, hx * 0.93, 1.12, -0.64, aoTrimB, aoTrimT, aoMid, aoCrown);
  } else if (sh.name === 'hatch') {
    // Underbody rocker
    addAtlasBox(b, 0, 0, 0.22, 0.36, hx * 0.90, hz * 0.95, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    // Sculpted front & rear bumpers
    addAtlasBox(b, 0, -hz - 0.02, 0.26, 0.46, hx * 1.01, 0.07, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addAtlasBox(b, 0,  hz + 0.02, 0.28, 0.48, hx * 1.00, 0.07, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    // Sculpted lower body
    addAtlasFrustum(b, hx, -hz, hz, 0.34, hx * 0.94, -hz + 0.08, hz - 0.06, 0.90, aoSill, aoMid, UV_FRONT, UV_REAR, UV_SIDE, UV_PAINT);
    // Sloped hood
    addAtlasFrustum(b, hx * 0.90, -hz + 0.08, -0.62, 0.88, hx * 0.83, -hz + 0.24, -0.60, 0.98, aoLower, aoCrown, UV_FRONT, UV_PAINT, UV_PAINT, UV_PAINT);
    // Extended hatchback / compact-SUV greenhouse (clean B-pillar-free front & rear windows)
    addAtlasFrustum(b, hx * 0.88, -0.64, hz - 0.14, 0.90, hx * 0.74, -0.14, hz - 0.48, 1.46, aoGlassB, aoGlassT, UV_GLASS_CLEAN, UV_GLASS_CLEAN, UV_GLASS_SIDE, UV_PAINT);
    // A/B/C pillars
    for (const sx of [-1, 1]) {
      addCabinPillar(b, sx, hx * 0.88, -0.62, 0.90, hx * 0.74, -0.14, 1.46, 0.048, aoMid, aoCrown);
      addCabinPillar(b, sx, hx * 0.88,  0.28, 0.90, hx * 0.74,  0.28, 1.46, 0.044, aoMid, aoCrown);
      addCabinPillar(b, sx, hx * 0.88, hz - 0.18, 0.90, hx * 0.74, hz - 0.48, 1.46, 0.056, aoMid, aoCrown);
    }
    // Roof rails / rack (SUV/crossover utility detail) + subtle rear roof spoiler lip
    for (const sx of [-1, 1]) {
      addAtlasBox(b, sx * (hx * 0.60), 0.56, 1.46, 1.52, 0.032, 0.66, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    }
    addAtlasBox(b, 0, 0.22, 1.48, 1.515, hx * 0.60, 0.03, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addAtlasBox(b, 0, 0.96, 1.48, 1.515, hx * 0.60, 0.03, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addAtlasBox(b, 0, hz - 0.44, 1.42, 1.47, hx * 0.72, 0.08, UV_PAINT, UV_PAINT, UV_PAINT, UV_PAINT, aoMid, aoCrown);
    // Front grille accent & mirrors
    addAtlasBox(b, 0, -hz - 0.005, 0.52, 0.72, hx * 0.42, 0.02, UV_GRILLE, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addSideMirrors(b, hx * 0.91, 0.94, -0.44, aoTrimB, aoTrimT, aoMid, aoCrown);
  } else {
    // Sculpted 3-box sedan
    addAtlasBox(b, 0, 0, 0.24, 0.38, hx * 0.90, hz * 0.95, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    // Distinct sculpted front & rear bumpers
    addAtlasBox(b, 0, -hz - 0.02, 0.28, 0.48, hx * 1.01, 0.08, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addAtlasBox(b, 0,  hz + 0.02, 0.30, 0.50, hx * 1.00, 0.08, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    // Sculpted lower body
    addAtlasFrustum(b, hx, -hz, hz, 0.36, hx * 0.94, -hz + 0.08, hz - 0.06, 0.93, aoSill, aoMid, UV_FRONT, UV_REAR, UV_SIDE, UV_PAINT);
    // Sloped hood (clean solid painted top, front fascia nose)
    addAtlasFrustum(b, hx * 0.92, -hz + 0.08, -0.74, 0.91, hx * 0.85, -hz + 0.26, -0.72, 1.01, aoLower, aoCrown, UV_FRONT, UV_PAINT, UV_PAINT, UV_PAINT);
    // Sculpted rear trunk deck (clean solid painted top, rear fascia tail)
    addAtlasFrustum(b, hx * 0.90, 1.14, hz - 0.06, 0.92, hx * 0.84, 1.16, hz - 0.16, 1.00, aoLower, aoCrown, UV_PAINT, UV_REAR, UV_PAINT, UV_PAINT);
    // Recessed cabin greenhouse (clean B-pillar-free front & rear windshields, side windows with B-pillar)
    addAtlasFrustum(b, hx * 0.88, -0.76, 1.18, 0.94, hx * 0.74, -0.20, 0.74, 1.47, aoGlassB, aoGlassT, UV_GLASS_CLEAN, UV_GLASS_CLEAN, UV_GLASS_SIDE, UV_PAINT);
    // Distinct A/B/C pillars
    for (const sx of [-1, 1]) {
      addCabinPillar(b, sx, hx * 0.88, -0.74, 0.94, hx * 0.74, -0.20, 1.47, 0.048, aoMid, aoCrown);
      addCabinPillar(b, sx, hx * 0.88,  0.22, 0.94, hx * 0.74,  0.22, 1.47, 0.042, aoMid, aoCrown);
      addCabinPillar(b, sx, hx * 0.88,  1.14, 0.94, hx * 0.74,  0.74, 1.47, 0.056, aoMid, aoCrown);
    }
    // Front grille accent & mirrors
    addAtlasBox(b, 0, -hz - 0.005, 0.56, 0.76, hx * 0.42, 0.02, UV_GRILLE, UV_TRIM, UV_TRIM, UV_TRIM, aoTrimB, aoTrimT);
    addSideMirrors(b, hx * 0.92, 0.97, -0.56, aoTrimB, aoTrimT, aoMid, aoCrown);
  }
  addWheelWellRecesses(b, sh);
  return b.geometry();
}

/** PROP-045 / A17: Flush emissive headlights recessed against the front fascia (no 5-6 cm floating gap). */
function headlightsGeometry() {
  const b = new Bucket();
  const head = [1.0, 0.95, 0.78];
  for (const sx of [-1, 1]) {
    b.box(sx * 0.66, -0.988, -0.5, 0.5, 0.17, 0.012, 0, head);
  }
  return b.geometry();
}

/** PROP-045 / A17: Flush emissive rear brake/hazard lights recessed against the rear fascia. */
function brakelightsGeometry() {
  const b = new Bucket();
  const white = [1, 1, 1];
  for (const sx of [-1, 1]) {
    b.box(sx * 0.70, 0.990, -0.5, 0.5, 0.18, 0.012, 0, white);
  }
  return b.geometry();
}

/** Grounded contact shadow quad under each ambient traffic car. */
function shadowQuadGeometry() {
  const g = new THREE.PlaneGeometry(1, 1);
  g.rotateX(-Math.PI / 2);
  return g;
}

/**
 * PROP-039 / A14 / P3: Shared low-poly driver & mid-LOD dark cabin geometries/materials
 * (zero per-slot BoxGeometry duplication).
 */
let _driverMats = null;
let _driverGeos = null;
function getDriverMaterials() {
  if (_driverMats) return _driverMats;
  const p = registry.PSXPipeline;
  const mk = (hex) => {
    const m = (p && p.makePSXMaterial ? p.makePSXMaterial({ color: hex }) : new THREE.MeshLambertMaterial({ color: hex }));
    m.userData = Object.assign(m.userData || {}, { shared: true });
    return m;
  };
  _driverMats = {
    jacket: mk(0x232730),
    skin: mk(0xc49474),
    hair: mk(0x1b1715),
    cabinDark: mk(0x13161b),
  };
  return _driverMats;
}

function getDriverGeometries() {
  if (_driverGeos) return _driverGeos;
  const tag = (g) => { g.userData = Object.assign(g.userData || {}, { shared: true }); return g; };
  _driverGeos = {
    torso: tag(new THREE.BoxGeometry(0.36, 0.42, 0.22)),
    head: tag(new THREE.BoxGeometry(0.18, 0.21, 0.20)),
    hair: tag(new THREE.BoxGeometry(0.19, 0.07, 0.21)),
    arm: tag(new THREE.BoxGeometry(0.08, 0.08, 0.30)),
    seatBack: tag(new THREE.BoxGeometry(1.18, 0.46, 0.16)),
    dash: tag(new THREE.BoxGeometry(1.26, 0.26, 0.30)),
  };
  return _driverGeos;
}

function createDriverSilhouette(sh) {
  const mats = getDriverMaterials();
  const geos = getDriverGeometries();
  const group = new THREE.Group();
  group.name = 'driverSilhouette';

  const torso = new THREE.Mesh(geos.torso, mats.jacket);
  torso.position.set(0, 0.18, 0.04);
  group.add(torso);

  const headPivot = new THREE.Group();
  headPivot.name = 'driverHead';
  headPivot.position.set(0, 0.44, 0.02);
  const head = new THREE.Mesh(geos.head, mats.skin);
  head.position.set(0, 0.09, 0);
  headPivot.add(head);
  const hair = new THREE.Mesh(geos.hair, mats.hair);
  hair.position.set(0, 0.18, 0.01);
  headPivot.add(hair);
  group.add(headPivot);

  const armL = new THREE.Mesh(geos.arm, mats.jacket);
  armL.position.set(-0.17, 0.24, -0.15);
  armL.rotation.x = 0.25;
  armL.rotation.y = -0.18;
  group.add(armL);
  const armR = new THREE.Mesh(geos.arm, mats.jacket);
  armR.position.set(0.17, 0.24, -0.15);
  armR.rotation.x = 0.25;
  armR.rotation.y = 0.18;
  group.add(armR);

  const seatX = -(sh.hx || 0.9) * 0.38;
  const seatY = (sh.seatY || 0.88) - 0.65;
  const seatZ = sh.seatZ || -0.18;
  group.position.set(seatX, seatY, seatZ);
  group.userData = { headPivot };
  return group;
}

/**
 * A14 / P24: Lightweight dark interior cabin + driver head/shoulders silhouette shown in mid-LOD (14-55 m)
 * when setLodLevel('mid') hides the detailed interiorGroup, so cars never turn into empty ghost shells.
 */
function createMidLodCabin(sh) {
  const mats = getDriverMaterials();
  const geos = getDriverGeometries();
  const group = new THREE.Group();
  group.name = 'midLodCabin';
  group.visible = false;

  const baseY = (sh.seatY || 0.88) - 0.65;
  const baseZ = sh.seatZ || -0.18;
  const wScale = clamp((sh.hx || 0.9) / 0.9, 0.85, 1.15);

  const seatBack = new THREE.Mesh(geos.seatBack, mats.cabinDark);
  seatBack.scale.set(wScale, 1, 1);
  seatBack.position.set(0, baseY + 0.16, baseZ + 0.22);
  group.add(seatBack);

  const dash = new THREE.Mesh(geos.dash, mats.cabinDark);
  dash.scale.set(wScale, 1, 1);
  dash.position.set(0, baseY + 0.12, baseZ - 0.44);
  group.add(dash);

  const seatX = -(sh.hx || 0.9) * 0.38;
  const torso = new THREE.Mesh(geos.torso, mats.jacket);
  torso.position.set(seatX, baseY + 0.18, baseZ + 0.04);
  group.add(torso);

  const headPivot = new THREE.Group();
  headPivot.name = 'midDriverHead';
  headPivot.position.set(seatX, baseY + 0.44, baseZ + 0.02);
  const head = new THREE.Mesh(geos.head, mats.skin);
  head.position.set(0, 0.09, 0);
  headPivot.add(head);
  const hair = new THREE.Mesh(geos.hair, mats.hair);
  hair.position.set(0, 0.18, 0.01);
  headPivot.add(hair);
  group.add(headPivot);

  group.userData = { headPivot };
  return group;
}

/**
 * A18 / P26: Sculpted textured van92 rear/upper body shell for near-LOD van slots when VehicleModels
 * lacks a native 'van92' spec (replaces the old untextured box canopy with sloped nose cowling,
 * side sliding-door panels, proper split rear doors, roof ribs, and clean per-face atlas UVs).
 */
let _van92ShellGeo = null;
function getSculptedVan92ShellGeometry() {
  if (_van92ShellGeo) return _van92ShellGeo;
  const b = new Bucket();
  const aoLow = [0.76, 0.77, 0.80];
  const aoMid = [0.90, 0.91, 0.94];
  const aoTop = [1.00, 1.00, 1.00];
  const aoGlassB = [0.84, 0.88, 0.94];
  const aoGlassT = [1.00, 1.00, 1.00];
  const hx = 0.95;
  // Enclosed rear cargo & upper van cabin seamlessly bridging cab roof to rear bumper
  addAtlasFrustum(b, hx, -0.18, 2.34, 0.24, hx * 0.90, -0.14, 2.26, 1.24, aoLow, aoTop, UV_PAINT, UV_GLASS_CLEAN, UV_SIDE, UV_PAINT);
  // Lower rear cargo skirt matching rear doors & license plate fascia
  addAtlasBox(b, 0, 2.30, -0.12, 0.28, hx * 0.98, 0.06, UV_PAINT, UV_REAR, UV_SIDE, UV_PAINT, aoLow, aoMid);
  // Sloped front nose cowling fairing above windshield header
  addAtlasFrustum(b, hx * 0.88, -1.08, -0.14, 1.02, hx * 0.84, -0.74, -0.14, 1.24, aoMid, aoTop, UV_PAINT, UV_PAINT, UV_PAINT, UV_PAINT);
  // 3 longitudinal stamped roof stiffening ribs
  for (const rx of [-0.46, 0, 0.46]) {
    addAtlasBox(b, rx, 0.84, 1.23, 1.28, 0.045, 1.38, UV_PAINT, UV_PAINT, UV_PAINT, UV_PAINT, aoMid, aoTop);
  }
  // Split rear door center seam trim
  addAtlasBox(b, 0, 2.33, 0.26, 1.18, 0.018, 0.016, UV_TRIM, UV_TRIM, UV_TRIM, UV_TRIM, aoLow, aoMid);
  _van92ShellGeo = b.geometry();
  return _van92ShellGeo;
}

function attachSculptedVan92Body(vis) {
  if (!vis || !vis.root || !vis.spec || vis.spec.key === 'van92' || vis.spec.key === 'van') return;
  const p = registry.PSXPipeline;
  const atlas = createTrafficAtlasTexture();
  const baseOpts = {
    color: 0xffffff,
    vertexColors: true,
    shininess: 38,
    specular: 0x3a4048,
    ...(atlas ? { map: atlas, transparent: false } : {}),
  };
  const shellMat = p && p.makePSXMaterial
    ? p.makePSXMaterial({ ...baseOpts, usePhong: true })
    : new THREE.MeshPhongMaterial(baseOpts);
  const paintTint = { value: new THREE.Color(0xd8d4c8) };
  const prevCompile = shellMat.onBeforeCompile;
  const prevKey = typeof shellMat.customProgramCacheKey === 'function' ? shellMat.customProgramCacheKey.bind(shellMat) : null;
  shellMat.customProgramCacheKey = function () {
    return (prevKey ? prevKey() : 'traffic_van92') + '_pmask512_tint';
  };
  shellMat.onBeforeCompile = function (shader, renderer) {
    if (typeof prevCompile === 'function') prevCompile.call(this, shader, renderer);
    shader.uniforms.uPaintTint = paintTint;
    shader.fragmentShader = 'uniform vec3 uPaintTint;\n' + shader.fragmentShader;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#ifdef USE_MAP
        vec4 texelColor = texture2D( map, vUv );
        texelColor = mapTexelToLinear( texelColor );
        #if defined( USE_COLOR )
          diffuseColor.rgb *= mix( texelColor.rgb, texelColor.rgb * uPaintTint * vColor.rgb, texelColor.a );
        #else
          diffuseColor.rgb *= mix( texelColor.rgb, texelColor.rgb * uPaintTint, texelColor.a );
        #endif
      #endif`
    );
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <color_fragment>',
      `#ifndef USE_MAP
        #if defined( USE_COLOR )
          diffuseColor.rgb *= uPaintTint * vColor.rgb;
        #endif
      #endif`
    );
  };
  const geo = getSculptedVan92ShellGeometry();
  const shell = new THREE.Mesh(geo, shellMat);
  shell.name = 'van92SculptedBody';
  shell.position.set(0, 0.06, 0);
  // its paint lives in a shader uniform the far-LOD bake cannot read, so it stays as is
  shell.userData.farLodKeep = true;
  vis.root.add(shell);
  const prevSetPaint = vis.setPaintColor;
  vis.setPaintColor = function (hex, finish) {
    if (typeof prevSetPaint === 'function') prevSetPaint.call(vis, hex, finish);
    if (hex != null) paintTint.value.setHex(hex);
  };
}

/**
 * A15 / P27: 2D SAT OBB overlap test with Minimum Translation Vector (MTV) oriented from A -> B.
 * Returns true if within `margin`; out.depth is physical penetration (ra + rb - dist, clamped >= 0).
 */
function obbOverlapMTV(ax, az, ahx, ahz, ayaw, bx, bz, bhx, bhz, byaw, margin, out) {
  const cA = Math.cos(ayaw), sA = Math.sin(ayaw);
  const cB = Math.cos(byaw), sB = Math.sin(byaw);
  const dx = bx - ax, dz = bz - az;
  let minPen = Infinity;
  let bestNx = 1, bestNz = 0;
  for (let k = 0; k < 4; k++) {
    let ux = k === 0 ? cA : k === 1 ? sA : k === 2 ? cB : sB;
    let uz = k === 0 ? -sA : k === 1 ? cA : k === 2 ? -sB : cB;
    const ra = Math.abs(ahx * (cA * ux - sA * uz)) + Math.abs(ahz * (sA * ux + cA * uz));
    const rb = Math.abs(bhx * (cB * ux - sB * uz)) + Math.abs(bhz * (sB * ux + cB * uz));
    const proj = dx * ux + dz * uz;
    const absProj = Math.abs(proj);
    if (absProj > ra + rb + margin) return false;
    const pen = (ra + rb) - absProj;
    if (pen < minPen) {
      minPen = pen;
      if (proj < 0) { ux = -ux; uz = -uz; }
      bestNx = ux;
      bestNz = uz;
    }
  }
  if (out) {
    out.nx = bestNx;
    out.nz = bestNz;
    out.depth = minPen > 0 ? minPen : 0;
  }
  return true;
}

/** Do two yawed boxes come within `margin` of each other? (physics yaw convention) */
function nearOBB(ax, az, ahx, ahz, ayaw, bx, bz, bhx, bhz, byaw, margin) {
  return obbOverlapMTV(ax, az, ahx, ahz, ayaw, bx, bz, bhx, bhz, byaw, margin, null);
}

/**
 * @param {any} region @param {any} scene THREE.Scene or null
 * @param {{count: number, seed?: number, onPromote: (car: {x:number,z:number,yaw:number,pitch:number,roll:number,speed:number,specKey:string,color:number,postCrashState?:string,impactSeverity?:number}) => boolean,
 *   near?: {count?: number, radius?: number, detail?: 'high'|'low', build: (specKey: string) => any}}} opts
 *   near: the closest `count` cars within `radius` m are drawn with full vehicle models from a fixed pool
 */
export function createTraffic(region, scene, opts) {
  const rng = makeRng(((opts.seed != null ? opts.seed : region.seed) ^ 0x7a11c) >>> 0);
  const edges = region.roads.edges;
  const nodes = region.roads.nodes;
  const H = region.ground.sampleHeight;
  const lengths = edges.map((e) => {
    const cum = [0];
    for (let i = 1; i < e.pts.length; i++) cum.push(cum[i - 1] + hypot2(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z));
    return cum;
  });
  const adj = new Map();
  for (const e of edges) for (const id of [e.a, e.b]) { if (!adj.has(id)) adj.set(id, []); adj.get(id).push(e); }
  const degree = (id) => (adj.get(id) || []).length;
  const signalized = new Set();
  for (const id of adj.keys()) if (isSignalizedNode(id, region.roads)) signalized.add(id);
  const S = region.roads && region.roads.settlements ? streetscape(region) : null;
  const lotSize = region.lots && region.lots.size ? region.lots.size : 256;
  const cars = [];
  let nextId = 1;
  let simTime = 0;
  let lastDt = 1 / 60;
  let headlightsOn = false;

  // PROP-052: Pre-allocated scratch structs (zero allocations in 60 Hz hot loop)
  const _ptScratch = { x: 0, z: 0, fx: 0, fz: 1 };
  const _ptScratch2 = { x: 0, z: 0, fx: 0, fz: 1 };
  const _approachScratch = { x: 0, z: 0 };
  const _departScratch = { x: 0, z: 0 };
  const _turnScratch = { p0x: 0, p0z: 0, p1x: 0, p1z: 0, p2x: 0, p2z: 0, turnLen: 1, exitS: 0, isStraight: false, qMask: 0 };
  const _spawnPtScratch = new THREE.Vector3();

  // A19: Per-edge-lane sorted buckets + 24x24 m 2D spatial hash grid for O(1) traffic queries
  const SPATIAL_CELL = 24;
  const edgeLaneBuckets = new Map();
  const spatialGrid = new Map();
  const bucketPool = [];
  let bucketPoolUsed = 0;
  function allocBucket() {
    let arr = bucketPool[bucketPoolUsed++];
    if (!arr) { arr = []; bucketPool.push(arr); }
    else arr.length = 0;
    return arr;
  }
  function laneKey(edgeId, dir, laneIdx) {
    return (edgeId << 2) | (dir > 0 ? 2 : 0) | (laneIdx & 1);
  }
  function cellKey(cx, cz) {
    return ((cx + 32768) * 65536) + (cz + 32768);
  }
  function swapPopItem(arr, item) {
    if (!arr) return;
    const n = arr.length;
    for (let i = 0; i < n; i++) {
      if (arr[i] === item) {
        arr[i] = arr[n - 1];
        arr.length = n - 1;
        return;
      }
    }
  }
  function removeCarFromSpatial(o) {
    if (o._cellKey >= 0) {
      swapPopItem(spatialGrid.get(o._cellKey), o);
      o._cellKey = -1;
    }
    if (o._laneKey >= 0) {
      swapPopItem(edgeLaneBuckets.get(o._laneKey), o);
      o._laneKey = -1;
    }
    if (o._prevLaneKey >= 0) {
      swapPopItem(edgeLaneBuckets.get(o._prevLaneKey), o);
      o._prevLaneKey = -1;
    }
  }
  /** A16 / P28: Incrementally move car between spatial hash cells & edge-lane buckets every step (zero alloc). */
  function updateCarSpatialCell(o) {
    const ck = cellKey(Math.floor(o.x / SPATIAL_CELL), Math.floor(o.z / SPATIAL_CELL));
    if (o._cellKey !== ck) {
      if (o._cellKey >= 0) swapPopItem(spatialGrid.get(o._cellKey), o);
      let sCell = spatialGrid.get(ck);
      if (!sCell) { sCell = allocBucket(); spatialGrid.set(ck, sCell); }
      sCell.push(o);
      o._cellKey = ck;
    }
    const lk = o.turning ? -1 : laneKey(o.edgeId, o.dir, o.laneIndex);
    if (o._laneKey !== lk) {
      if (o._laneKey >= 0) swapPopItem(edgeLaneBuckets.get(o._laneKey), o);
      if (lk >= 0) {
        let lb = edgeLaneBuckets.get(lk);
        if (!lb) { lb = allocBucket(); edgeLaneBuckets.set(lk, lb); }
        lb.push(o);
      }
      o._laneKey = lk;
    }
    const plk = (!o.turning && o.prevLaneIndex !== o.laneIndex) ? laneKey(o.edgeId, o.dir, o.prevLaneIndex) : -1;
    if (o._prevLaneKey !== plk) {
      if (o._prevLaneKey >= 0) swapPopItem(edgeLaneBuckets.get(o._prevLaneKey), o);
      if (plk >= 0) {
        let plb = edgeLaneBuckets.get(plk);
        if (!plb) { plb = allocBucket(); edgeLaneBuckets.set(plk, plb); }
        plb.push(o);
      }
      o._prevLaneKey = plk;
    }
  }
  function rebuildSpatialIndices() {
    edgeLaneBuckets.clear();
    spatialGrid.clear();
    bucketPoolUsed = 0;
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      const cx = Math.floor(o.x / SPATIAL_CELL);
      const cz = Math.floor(o.z / SPATIAL_CELL);
      const ck = cellKey(cx, cz);
      let sCell = spatialGrid.get(ck);
      if (!sCell) { sCell = allocBucket(); spatialGrid.set(ck, sCell); }
      sCell.push(o);
      o._cellKey = ck;
      o._laneKey = -1;
      o._prevLaneKey = -1;
      if (!o.turning) {
        const lk = laneKey(o.edgeId, o.dir, o.laneIndex);
        let lb = edgeLaneBuckets.get(lk);
        if (!lb) { lb = allocBucket(); edgeLaneBuckets.set(lk, lb); }
        lb.push(o);
        o._laneKey = lk;
        if (o.prevLaneIndex !== o.laneIndex) {
          const plk = laneKey(o.edgeId, o.dir, o.prevLaneIndex);
          let plb = edgeLaneBuckets.get(plk);
          if (!plb) { plb = allocBucket(); edgeLaneBuckets.set(plk, plb); }
          plb.push(o);
          o._prevLaneKey = plk;
        }
      }
    }
  }

  // A12: Time-indexed [tEnter, tExit] 4-quadrant intersection reservation locks per nodeId
  const nodeReservations = new Map();
  function getNodeQuads(nodeId) {
    let q = nodeReservations.get(nodeId);
    if (!q) { q = [[], [], [], []]; nodeReservations.set(nodeId, q); }
    return q;
  }

  function releaseNodeQuadrants(c) {
    if (c.reservedNode < 0) return;
    const q = nodeReservations.get(c.reservedNode);
    if (q) {
      for (let i = 0; i < 4; i++) {
        const list = q[i];
        for (let k = list.length - 1; k >= 0; k--) {
          if (list[k].car === c) list.splice(k, 1);
        }
      }
    }
    c.reservedNode = -1;
    c.reservedMask = 0;
  }

  function computeTurnQuadrants(nodeId, p0x, p0z, p1x, p1z, p2x, p2z) {
    const np = nodes[nodeId];
    if (!np) return 15;
    let mask = 0;
    for (let k = 0; k <= 6; k++) {
      const u = k / 6;
      const om = 1 - u;
      const bx = om * om * p0x + 2 * om * u * p1x + u * u * p2x;
      const bz = om * om * p0z + 2 * om * u * p1z + u * u * p2z;
      const dx = bx - np.x, dz = bz - np.z;
      const bit = dx >= 0 ? (dz >= 0 ? 1 : 8) : (dz >= 0 ? 2 : 4);
      mask |= bit;
    }
    return mask || 15;
  }

  function areQuadrantsFree(nodeId, qMask, c, tEnter, tExit) {
    const q = nodeReservations.get(nodeId);
    if (!q) return true;
    const t0 = tEnter != null ? tEnter : simTime;
    const t1 = tExit != null ? tExit : (simTime + 2.4);
    for (let i = 0; i < 4; i++) {
      if ((qMask & (1 << i)) === 0) continue;
      const list = q[i];
      for (let k = list.length - 1; k >= 0; k--) {
        const lock = list[k];
        if (lock.tExit < simTime || !lock.car.turning || lock.car.turnNode !== nodeId) {
          list.splice(k, 1);
          continue;
        }
        if (lock.car === c) continue;
        if (lock.tEnter < t1 && lock.tExit > t0) return false;
      }
    }
    return true;
  }

  function reserveNodeQuadrants(nodeId, qMask, c, tEnter, tExit) {
    releaseNodeQuadrants(c);
    const q = getNodeQuads(nodeId);
    const t0 = tEnter != null ? tEnter : simTime;
    const t1 = tExit != null ? tExit : (simTime + 2.4);
    for (let i = 0; i < 4; i++) {
      if (qMask & (1 << i)) q[i].push({ car: c, tEnter: t0, tExit: t1 });
    }
    c.reservedNode = nodeId;
    c.reservedMask = qMask;
  }

  // PROP-037: Acoustic / Emergency Event Bus (fixed-size zero-alloc ring buffers)
  const MAX_EVENTS = 8;
  const hornEvents = Array.from({ length: MAX_EVENTS }, () => ({ x: 0, z: 0, dx: 0, dz: 0, expires: -1 }));
  let hornEventIdx = 0;
  const sirenEvents = Array.from({ length: MAX_EVENTS }, () => ({ x: 0, z: 0, expires: -1 }));
  let sirenEventIdx = 0;
  const crashEvents = Array.from({ length: MAX_EVENTS }, () => ({ x: 0, z: 0, expires: -1 }));
  let crashEventIdx = 0;
  const violenceEvents = Array.from({ length: MAX_EVENTS }, () => ({ x: 0, z: 0, expires: -1 }));
  let violenceEventIdx = 0;

  function notifyHorn(x, z, dirX = 0, dirZ = 0) {
    const ev = hornEvents[hornEventIdx++ % MAX_EVENTS];
    const l = hypot2(dirX, dirZ);
    ev.x = x; ev.z = z;
    ev.dx = l > 1e-4 ? dirX / l : 0;
    ev.dz = l > 1e-4 ? dirZ / l : 0;
    ev.expires = simTime + 1.2;
  }

  function notifySiren(x, z) {
    const ev = sirenEvents[sirenEventIdx++ % MAX_EVENTS];
    ev.x = x; ev.z = z;
    ev.expires = simTime + 1.5;
  }

  function notifyCrash(x, z) {
    const ev = crashEvents[crashEventIdx++ % MAX_EVENTS];
    ev.x = x; ev.z = z;
    ev.expires = simTime + 4.0;
  }

  // R12: a fight, a carjacking or someone being beaten up next to the road. Drivers close by
  // lean on the horn and get away from it, as in GTA, instead of rolling past as if nothing happened.
  function notifyViolence(x, z) {
    const ev = violenceEvents[violenceEventIdx++ % MAX_EVENTS];
    ev.x = x; ev.z = z;
    ev.expires = simTime + 2.5;
  }

  function sampleEdgeLane(edgeId, dir, sDist, latOff, out) {
    const e = edges[edgeId], cum = lengths[edgeId], L = cum[cum.length - 1];
    const u = dir > 0 ? sDist : L - sDist;
    let i = 1;
    while (i < cum.length - 1 && cum[i] < u) i++;
    const seg = cum[i] - cum[i - 1] || 1;
    const t = Math.max(0, Math.min(1, (u - cum[i - 1]) / seg));
    const a = e.pts[i - 1], b = e.pts[i];
    const dx = b.x - a.x, dz = b.z - a.z, dL = hypot2(dx, dz) || 1;
    const fx = (dx / dL) * dir, fz = (dz / dL) * dir;
    out.x = a.x + dx * t - fz * latOff;
    out.z = a.z + dz * t + fx * latOff;
    out.fx = fx;
    out.fz = fz;
  }

  function place(c) {
    if (c.turning) {
      const u = Math.max(0, Math.min(1, c.turnT));
      const om = 1 - u;
      c.x = om * om * c.p0x + 2 * om * u * c.p1x + u * u * c.p2x;
      c.z = om * om * c.p0z + 2 * om * u * c.p1z + u * u * c.p2z;
      const tx = 2 * om * (c.p1x - c.p0x) + 2 * u * (c.p2x - c.p1x);
      const tz = 2 * om * (c.p1z - c.p0z) + 2 * u * (c.p2z - c.p1z);
      if (tx * tx + tz * tz > 1e-6) c.yaw = Math.atan2(-tx, -tz);
      return;
    }
    const totalLat = c.laneOffsetCur + c.bypassOffset + c.pullOverOffset;
    sampleEdgeLane(c.edgeId, c.dir, c.s, totalLat, _ptScratch);
    c.x = _ptScratch.x;
    c.z = _ptScratch.z;
    const baseYaw = Math.atan2(-_ptScratch.fx, -_ptScratch.fz); // cars face (-sin yaw, -cos yaw)
    // Smooth Stanley/PD heading offset during lateral transitions (lane changes, contraflow bypass, curb pull-over)
    const latVel = c.latVel || 0;
    const latYaw = c.speed > 0.6 ? clamp(-Math.atan2(latVel, c.speed + 1.5), -0.32, 0.32) : 0;
    c.yaw = wrapAngle(baseYaw + latYaw);
  }

  const laneLen = (c) => { const cum = lengths[c.edgeId]; return cum[cum.length - 1]; };
  const endNode = (c) => (c.dir > 0 ? edges[c.edgeId].b : edges[c.edgeId].a);
  function approachDir(c, out) {
    const p = edges[c.edgeId].pts;
    const a = c.dir > 0 ? p[p.length - 2] : p[1];
    const b = c.dir > 0 ? p[p.length - 1] : p[0];
    const r = out || _approachScratch;
    r.x = b.x - a.x;
    r.z = b.z - a.z;
    return r;
  }
  function departDir(edge, dir, out) {
    const p = edge.pts;
    const a = dir > 0 ? p[0] : p[p.length - 1];
    const b = dir > 0 ? p[1] : p[p.length - 2];
    const dx = b.x - a.x, dz = b.z - a.z, l = hypot2(dx, dz) || 1;
    const r = out || _departScratch;
    r.x = dx / l;
    r.z = dz / l;
    return r;
  }

  /** True if car `o` currently occupies `laneIdx` (including its previous lane during lateral transitions). */
  function occupiesLane(o, laneIdx) {
    return o.laneIndex === laneIdx || (o.laneBlend < 1 && o.prevLaneIndex === laneIdx);
  }

  const _slopeRes = { gy: 0, pitch: 0, roll: 0 };
  function sampleSlope(c, out) {
    const sh = SHAPES[c.shape];
    const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
    const rx = Math.cos(c.yaw), rz = -Math.sin(c.yaw);
    const hl = sh.hz * 0.78, hw = sh.hx * 0.85;
    const hF = H(c.x + fx * hl, c.z + fz * hl);
    const hB = H(c.x - fx * hl, c.z - fz * hl);
    const hR = H(c.x + rx * hw, c.z + rz * hw);
    const hL = H(c.x - rx * hw, c.z - rz * hw);
    out.gy = (hF + hB + hR + hL) * 0.25;
    out.pitch = Math.max(-0.45, Math.min(0.45, Math.atan2(hF - hB, hl * 2)));
    out.roll = Math.max(-0.45, Math.min(0.45, Math.atan2(hR - hL, hw * 2)));
  }

  // edges with a point near the player, refreshed as they move; spawning picks from these
  let cand = [], candNear = [], candLen = 0, candX = Infinity, candZ = Infinity, lastX = Infinity, lastZ = Infinity, fillLeft = 0;
  function refreshCandidates(px, pz) {
    if (hypot2(px - candX, pz - candZ) < CAND_REFRESH) return;
    candX = px; candZ = pz; cand = []; candNear = []; candLen = 0;
    const r2 = CAND_RADIUS * CAND_RADIUS;
    const midR2 = 280 * 280;
    const inR = (q) => (q.x - px) * (q.x - px) + (q.z - pz) * (q.z - pz) < r2;
    const inMid = (q) => (q.x - px) * (q.x - px) + (q.z - pz) * (q.z - pz) < midR2;
    for (const e of edges) {
      if (e.kind === 'dirt' || !e.pts.some(inR)) continue;
      cand.push(e.id);
      if (e.pts.some(inMid)) candNear.push(e.id);
      for (let i = 1; i < e.pts.length; i++) if (inR(e.pts[i]) || inR(e.pts[i - 1])) candLen += hypot2(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z);
    }
  }

  function hasLaneCarNear(edgeId, dir, laneIndex, sVal, minDist) {
    const bucket = edgeLaneBuckets.get(laneKey(edgeId, dir, laneIndex));
    if (bucket) {
      for (let i = 0; i < bucket.length; i++) {
        const o = bucket[i];
        if (!o.turning && Math.abs(o.s - sVal) < minDist) return true;
      }
      return false;
    }
    if (edgeLaneBuckets.size > 0) return false;
    for (let i = 0; i < cars.length; i++) {
      const o = cars[i];
      if (!o.turning && o.edgeId === edgeId && o.dir === dir && occupiesLane(o, laneIndex) && Math.abs(o.s - sVal) < minDist) return true;
    }
    return false;
  }

  function hasObstacleNear(x, z, minDistSq) {
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      const dx = o.x - x, dz = o.z - z;
      if (dx * dx + dz * dz < minDistSq) return true;
    }
    return false;
  }

  // PROP-040 / D19: Frustum + obstacle clearance check into scratch coords before allocating car object
  function trySpawn(px, pz, vx, vz, filling, frustum) {
    if (!cand.length) return;
    const hasView = !!(vx || vz);
    for (let attempt = 0; attempt < 12; attempt++) {
      const useNear = candNear.length > 0 && (filling || rng() < 0.6);
      const src = useNear ? candNear : cand;
      const id = src[Math.floor(rng() * src.length)];
      const e = edges[id];
      const lIdx = isMultiLane(e) ? (rng() < 0.5 ? 0 : 1) : 0;
      const lOff = laneOffset(e, lIdx);
      const dir = rng() < 0.5 ? 1 : -1;
      const cum = lengths[id];
      const s = rng() * Math.max(1, cum[cum.length - 1] - 10);
      sampleEdgeLane(id, dir, s, lOff, _ptScratch);
      const sx = _ptScratch.x;
      const sz = _ptScratch.z;
      const dd = hypot2(sx - px, sz - pz);
      if (dd > SPAWN_MAX) continue;

      const ahead = hasView ? ((sx - px) * vx + (sz - pz) * vz) / (dd || 1) : 1;
      let minD;
      if (filling) {
        minD = ahead > 0.35 ? Math.max(SPAWN_MIN * 0.8, 96) : SPAWN_FILL;
      } else {
        minD = ahead > 0.05 ? SPAWN_MIN : (ahead < -0.35 ? SPAWN_BEHIND : 88);
      }
      if (dd < minD) continue;

      // PROP-040: Reject spawns strictly inside camera frustum when closer than SPAWN_MIN
      if (frustum && typeof frustum.containsPoint === 'function' && dd < SPAWN_MIN) {
        const gyEst = H(sx, sz);
        _spawnPtScratch.set(sx, gyEst + 1.0, sz);
        if (frustum.containsPoint(_spawnPtScratch)) continue;
      }

      if (hasLaneCarNear(id, dir, lIdx, s, GAP + 3)) continue;
      // PROP-040: Never spawn overlapping player, AI fleet, parked cars, or walkers (< 9 m)
      if (hasObstacleNear(sx, sz, OBSTACLE_SPAWN_CLEAR_SQ)) continue;

      const syaw = wrapAngle(Math.atan2(-_ptScratch.fx, -_ptScratch.fz));
      const r = rng();
      const spd = SPEED[e.kind] * (lIdx === 1 ? 0.95 : 0.78);
      const c = {
        id: nextId, edgeId: id, dir,
        laneIndex: lIdx, prevLaneIndex: lIdx, laneBlend: 1, laneOffsetCur: lOff,
        laneChangeCooldown: 0, s, speed: spd, prevSpeed: spd, acc: 0, stop: 0,
        waitTimer: 0, stuckTimer: 0, blockedTimer: 0, waited: false, hasPausedAtStop: false, committedSig: false, turnSignal: 0,
        bypassActive: false, bypassOffset: 0, bypassTarget: 0, bypassEndS: 0,
        pullOverOffset: 0, pullOverTarget: 0, pullOverTimer: 0,
        latVel: 0, flashTimer: 0, hornBoostTimer: 0,
        postCrashState: 'NORMAL', crashTimer: 0, damageLevel: 0,
        reservedNode: -1, reservedMask: 0,
        x: sx, z: sz, gy: 0, yaw: syaw, prevYaw: syaw, pitch: 0, roll: 0,
        suspPitch: 0, suspRoll: 0,
        steerAngle: 0, wheelSpin: 0, braking: false, hardBraking: false, hazardOn: false, hornCooldown: 0, playerBlockedTimer: 0, driverBubbleCooldown: 0,
        shape: r < 0.42 ? 0 : r < 0.68 ? 1 : r < 0.84 ? 2 : 3,
        color: COLORS[Math.floor(rng() * COLORS.length)],
        turning: false, turnT: 0, turnLen: 1, turnNode: -1, turnIsStraight: false,
        p0x: 0, p0z: 0, p1x: 0, p1z: 0, p2x: 0, p2z: 0,
        nextEdgeId: id, nextDir: 1, nextLane: 0, nextS: 0,
        plannedNextEdgeId: -1, plannedNextDir: 1, plannedNextLane: 0,
        _cellKey: -1, _laneKey: -1, _prevLaneKey: -1,
      };
      // about one new car in four becomes a patrol cruiser while fewer than two are about
      // (a hash of the id, so the traffic random sequence stays the same)
      if (e.kind !== 'dirt' && ((Math.imul(nextId, 2654435761) >>> 0) % 4) === 1) {
        let nPol = 0;
        for (let i = 0; i < cars.length; i++) if (cars[i].police) nPol++;
        if (nPol < MAX_PATROL_CARS) { c.police = true; c.shape = 0; c.color = POLICE_PAINT; }
      }
      sampleSlope(c, _slopeRes);
      c.gy = _slopeRes.gy;
      c.pitch = _slopeRes.pitch;
      c.roll = _slopeRes.roll;
      nextId++;
      cars.push(c);
      updateCarSpatialCell(c);
      return;
    }
  }

  // physics cars (the player, promoted traffic, AI), parked cars, and road walkers ahead: brake & warn
  const obstacles = [];
  const obstaclePool = [];
  const _hornScratch = { x: 0, z: 0 };
  let _hornPending = false;
  let _activeNpcBubbles = null;
  let _lastFocusX = 0, _lastFocusZ = 0;
  function emitDriverBubble(c, category, duration = 2.6) {
    if (!_activeNpcBubbles || typeof _activeNpcBubbles.spawn !== 'function') return;
    const dx = c.x - _lastFocusX, dz = c.z - _lastFocusZ;
    if (dx * dx + dz * dz > 26 * 26) return;
    _activeNpcBubbles.spawn({
      ownerId: 900000 + c.id,
      category,
      mood: 'panic',
      x: c.x,
      y: (c.gy || 0) + 1.15,
      z: c.z,
      duration,
      seed: c.id + Math.floor(simTime),
    });
  }

  function pushObstacle(x, z, r, lat, vx, vz, isWalker = false, isProne = false, isPlayer = false) {
    const idx = obstacles.length;
    let o = obstaclePool[idx];
    if (!o) { o = { x: 0, z: 0, r: 2.3, lat: 2.4, vx: 0, vz: 0, isWalker: false, isProne: false, isPlayer: false }; obstaclePool[idx] = o; }
    o.x = x; o.z = z; o.r = r; o.lat = lat; o.vx = vx; o.vz = vz; o.isWalker = isWalker; o.isProne = isProne; o.isPlayer = isPlayer;
    obstacles.push(o);
  }

  const _ogRes = { gap: Infinity, speed: 0, r: 2.3, latDelta: 0, obsHalfW: 0.95, isWalker: false, isProne: false, isPlayer: false };
  function obstacleGap(c) {
    const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw), hz = SHAPES[c.shape].hz;
    let gap = Infinity, leadSpd = 0, obsR = 2.3, latDelta = 0, obsHalfW = 0.95, isWalker = false, isProne = false, isPlayer = false;
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      const dx = o.x - c.x, dz = o.z - c.z;
      if (dx * dx + dz * dz > 44 * 44) continue;
      const along = dx * fx + dz * fz, lat = Math.abs(dx * fz - dz * fx);
      if (along > 0 && lat < o.lat) {
        const g = along - hz - o.r;
        if (g < gap) {
          gap = g;
          leadSpd = Math.max(0, o.vx * fx + o.vz * fz);
          obsR = o.r;
          latDelta = lat;
          obsHalfW = o.isWalker ? 0.45 : Math.min(1.15, o.lat * 0.5);
          isWalker = o.isWalker;
          isProne = o.isProne;
          isPlayer = o.isPlayer;
        }
      }
    }
    _ogRes.gap = gap;
    _ogRes.speed = leadSpd;
    _ogRes.r = obsR;
    _ogRes.latDelta = latDelta;
    _ogRes.obsHalfW = obsHalfW;
    _ogRes.isWalker = isWalker;
    _ogRes.isProne = isProne;
    _ogRes.isPlayer = isPlayer;
    return _ogRes;
  }

  /**
   * PROP-029 / PROP-030: Check if target lane (or contraflow corridor) is clear of BOTH traffic cars
   * and all dynamic/static obstacles (player, AI fleet, parked cars, pedestrians).
   * Returns MOBIL-aware clearance & rear-follower safety check.
   */
  function isTargetLaneClear(c, targetLane, targetDir, targetLatOff, lookBack, lookAhead) {
    const cSh = SHAPES[c.shape];
    const e = edges[c.edgeId];
    const L = laneLen(c);
    const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
    // Right vector in world XZ is (-fz, fx); deltaLat is signed shift to the right
    const curLat = c.laneOffsetCur + c.bypassOffset + c.pullOverOffset;
    const deltaLat = targetLatOff - curLat;

    // 1a. Check nearby turning cars via 3x3 spatialGrid
    const lcx = Math.floor(c.x / SPATIAL_CELL);
    const lcz = Math.floor(c.z / SPATIAL_CELL);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const cell = spatialGrid.get(cellKey(lcx + ox, lcz + oz));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) {
          const o = cell[i];
          if (o === c || !o.turning) continue;
          const dx = o.x - c.x, dz = o.z - c.z;
          if (dx * dx + dz * dz < 16 * 16) return false;
        }
      }
    }
    // 1b. Check same-edge cars via edgeLaneBuckets
    if (targetDir === c.dir) {
      const bucket = edgeLaneBuckets.get(laneKey(c.edgeId, c.dir, targetLane));
      if (bucket) {
        for (let i = 0; i < bucket.length; i++) {
          const o = bucket[i];
          if (o === c || o.turning) continue;
          const ds = o.s - c.s;
          if (ds > -lookBack && ds < lookAhead) return false;
          // MOBIL safety criterion for approaching rear follower in target lane
          if (ds <= -lookBack && ds > -(lookBack + 18) && o.speed > c.speed + 2.0) {
            const rearGap = -ds - (cSh.hz + SHAPES[o.shape].hz);
            const aNewRear = idmAccel(o.speed, SPEED[e.kind], Math.max(0.5, rearGap), c.speed);
            if (aNewRear < -MOBIL_B_SAFE) return false;
          }
        }
      }
    } else {
      // Contraflow check: check oncoming lanes (0 and 1 if multi-lane) via edgeLaneBuckets
      const oppMaxLane = isMultiLane(e) ? 2 : 1;
      for (let ol = 0; ol < oppMaxLane; ol++) {
        const oppBucket = edgeLaneBuckets.get(laneKey(c.edgeId, targetDir, ol));
        if (!oppBucket) continue;
        for (let i = 0; i < oppBucket.length; i++) {
          const o = oppBucket[i];
          if (o === c || o.turning) continue;
          const oSInMyFrame = L - o.s;
          const ds = oSInMyFrame - c.s;
          if (ds > -10 && ds < lookAhead) return false;
        }
      }
    }

    // 2. Project all obstacles (player, AI, parked cars, pedestrians) into target lane (s, d)
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      const dx = o.x - c.x, dz = o.z - c.z;
      const maxR = lookAhead + 8;
      if (dx * dx + dz * dz > maxR * maxR) continue;
      const along = dx * fx + dz * fz;
      if (along < -lookBack || along > lookAhead) continue;
      // Signed lateral coordinate to the right of c: rx = -fz, rz = fx
      const signedRight = dx * (-fz) + dz * fx;
      if (Math.abs(signedRight - deltaLat) < cSh.hx + o.lat * 0.72 + 0.55) {
        return false;
      }
    }
    return true;
  }

  /**
   * A12 / A19: Continuous unsignalized intersection conflict check via 24m spatial grid,
   * road-class priority (highway > ring > avenue > rural > street > alley/dirt),
   * TTC gap acceptance (2.6 s straight/right, 3.4 s left), and 10 s anti-starvation courtesy yield.
   */
  function hasConflictNearNode(nodeId, c, isLeftTurn = false) {
    const np = nodes[nodeId];
    if (!np) return false;
    const ad = approachDir(c, _approachScratch);
    const al = hypot2(ad.x, ad.z) || 1;
    const cFx = ad.x / al, cFz = ad.z / al;
    const cRx = -cFz, cRz = cFx; // right-hand vector of c
    const myPrio = ROAD_PRIORITY[edges[c.edgeId].kind] ?? 1;
    const ttcReq = isLeftTurn ? 3.4 : 2.6;
    const starved = c.waitTimer >= 10.0;

    const ncx = Math.floor(np.x / SPATIAL_CELL);
    const ncz = Math.floor(np.z / SPATIAL_CELL);
    for (let ox = -1; ox <= 1; ox++) {
      for (let oz = -1; oz <= 1; oz++) {
        const cell = spatialGrid.get(cellKey(ncx + ox, ncz + oz));
        if (!cell) continue;
        for (let i = 0; i < cell.length; i++) {
          const o = cell[i];
          if (o === c) continue;
          if (o.turning && o.turnNode === nodeId) return true;
          if (!o.turning && (o.stuckTimer || 0) > 2.5) continue;
          if (!o.turning && o.edgeId === c.edgeId) continue;
          const d = hypot2(o.x - np.x, o.z - np.z);
          if (d > 38.0) continue;
          const oFx = -Math.sin(o.yaw), oFz = -Math.cos(o.yaw);
          const opposing = (cFx * oFx + cFz * oFz) < -0.82;
          if (opposing && !isLeftTurn) continue;

          // Already physically inside junction core -> always yield
          if (d < 7.5) return true;

          if (!o.turning && endNode(o) === nodeId) {
            const oPrio = ROAD_PRIORITY[edges[o.edgeId].kind] ?? 1;
            const oTtc = d / Math.max(0.5, o.speed);
            // 10s anti-starvation courtesy yield: higher-priority vehicle yields to long-starved cross traffic
            if (o.waitTimer >= 10.0 && d < 12.0 && o.speed < 0.8 && !starved) {
              return true;
            }
            if (starved) {
              // Starved car only yields to imminent threats (TTC < 1.3s)
              if (oTtc < 1.3 && o.speed > 1.2) return true;
              continue;
            }
            if (opposing && isLeftTurn) {
              if (oTtc < ttcReq && (o.speed > 0.6 || d < 14.0)) return true;
              continue;
            }
            if (oPrio > myPrio) {
              if (oTtc < ttcReq && o.speed > 0.5) return true;
            } else if (oPrio === myPrio) {
              const relX = o.x - np.x, relZ = o.z - np.z;
              const onMyRight = relX * cRx + relZ * cRz;
              if (onMyRight > 0.5 && ((oTtc < ttcReq && o.speed > 0.5) || (d < 14.0 && o.id < c.id))) return true;
            }
          }
        }
      }
    }

    // Also yield to moving player / AI fleet obstacles crossing the junction
    for (let i = 0; i < obstacles.length; i++) {
      const o = obstacles[i];
      if (o.isWalker) continue;
      const d = hypot2(o.x - np.x, o.z - np.z);
      if (d > 24.0) continue;
      const oSpd = hypot2(o.vx, o.vz);
      const oTtc = d / Math.max(0.5, oSpd);
      if (d < 8.5 || (oSpd > 1.5 && oTtc < ttcReq)) return true;
    }
    return false;
  }

  function idmAccel(v, vDesired, gap, vLead) {
    const vd = Math.max(0.5, vDesired);
    let acc = IDM_ACCEL * (1 - Math.pow(v / vd, 4));
    if (gap < Infinity) {
      const dv = v - vLead;
      const sStar = IDM_JAM + Math.max(0, v * IDM_HEADWAY + (v * dv) / (2 * Math.sqrt(IDM_ACCEL * IDM_COMF_DECEL)));
      const effGap = Math.max(0.25, gap);
      const ratio = sStar / effGap;
      acc -= IDM_ACCEL * ratio * ratio;
    }
    return Math.max(-IDM_MAX_DECEL, Math.min(IDM_ACCEL, acc));
  }

  /** Compute planned Bézier turn geometry & 4-quadrant mask into _turnScratch (zero allocation). */
  function planTurnBezier(c, e, node, next, nextDir, nextLane, out) {
    const nextCum = lengths[next.id];
    const nextL = nextCum[nextCum.length - 1];
    const exitS = Math.min(6.5, nextL * 0.25);
    const nextOff = laneOffset(next, nextLane);

    const p0x = c.x, p0z = c.z;
    const t0x = -Math.sin(c.yaw), t0z = -Math.cos(c.yaw);

    sampleEdgeLane(next.id, nextDir, exitS, nextOff, _ptScratch2);
    const p2x = _ptScratch2.x, p2z = _ptScratch2.z;
    const t2x = _ptScratch2.fx, t2z = _ptScratch2.fz;

    const np = nodes[node];
    const maxHalfW = Math.max(e.width || 10, next.width || 10) * 0.5;
    let p1x = (p0x + p2x) * 0.5, p1z = (p0z + p2z) * 0.5;
    const det = t0x * t2z - t0z * t2x;
    const isStraight = Math.abs(det) <= 0.25 && (t0x * t2x + t0z * t2z) > 0.7;
    if (Math.abs(det) > 0.15) {
      const alpha = ((p2x - p0x) * t2z - (p2z - p0z) * t2x) / det;
      const maxAlpha = Math.min(maxHalfW + 2.5, 10.0);
      if (alpha > 0.5 && alpha < maxAlpha) {
        p1x = p0x + t0x * alpha;
        p1z = p0z + t0z * alpha;
      } else if (np) {
        p1x = (p1x + np.x) * 0.5;
        p1z = (p1z + np.z) * 0.5;
      }
    }
    if (np) {
      const dx1 = p1x - np.x, dz1 = p1z - np.z;
      const d1 = hypot2(dx1, dz1);
      const maxRad = maxHalfW * 0.85;
      if (d1 > maxRad) {
        const k = maxRad / d1;
        p1x = np.x + dx1 * k;
        p1z = np.z + dz1 * k;
      }
    }
    const chord = hypot2(p2x - p0x, p2z - p0z);
    const poly = hypot2(p1x - p0x, p1z - p0z) + hypot2(p2x - p1x, p2z - p1z);
    out.p0x = p0x; out.p0z = p0z;
    out.p1x = p1x; out.p1z = p1z;
    out.p2x = p2x; out.p2z = p2z;
    out.turnLen = Math.max(2.0, 0.5 * (chord + poly));
    out.exitS = exitS;
    out.isStraight = isStraight;
    out.qMask = computeTurnQuadrants(node, p0x, p0z, p1x, p1z, p2x, p2z);
    return out;
  }

  /** Check whether a planned turn Bézier & exit lane are clear of both traffic cars and obstacles. */
  function isTurnAndExitClear(c, node, next, nextDir, nextLane, plan) {
    // 1. Time-indexed [tEnter, tExit] 4-quadrant reservation check (A12)
    const estTurnDur = clamp(plan.turnLen / Math.max(2.5, Math.max(c.speed, 5.0)), 0.8, 5.5);
    if (!areQuadrantsFree(node, plan.qMask, c, simTime, simTime + estTurnDur)) return false;

    // 2. O(1) bucket check for exit edge ENTRY_CLEAR against traffic cars (A19)
    const exitBucket = edgeLaneBuckets.get(laneKey(next.id, nextDir, nextLane));
    if (exitBucket) {
      for (let i = 0; i < exitBucket.length; i++) {
        const o = exitBucket[i];
        if (o !== c && o.s < ENTRY_CLEAR) return false;
      }
    }

    // 3. Check Bézier path & exit lane against obstacles (player, AI, parked cars, walkers)
    if (obstacles.length) {
      const nextOff = laneOffset(next, nextLane);
      sampleEdgeLane(next.id, nextDir, Math.min(ENTRY_CLEAR * 0.7, lengths[next.id][lengths[next.id].length - 1]), nextOff, _ptScratch2);
      const exX = _ptScratch2.x, exZ = _ptScratch2.z;
      for (let i = 0; i < obstacles.length; i++) {
        const o = obstacles[i];
        const rad = o.r + 1.4;
        const radSq = rad * rad;
        // Exit entry point check
        const edx = o.x - exX, edz = o.z - exZ;
        if (edx * edx + edz * edz < radSq) return false;
        // Sample 4 interior points along the Bézier curve
        for (let k = 1; k <= 4; k++) {
          const u = k * 0.22;
          const om = 1 - u;
          const bx = om * om * plan.p0x + 2 * om * u * plan.p1x + u * u * plan.p2x;
          const bz = om * om * plan.p0z + 2 * om * u * plan.p1z + u * u * plan.p2z;
          const bdx = o.x - bx, bdz = o.z - bz;
          if (bdx * bdx + bdz * bdz < radSq) return false;
        }
      }
    }

    // 4. Left-turn oncoming yield check (without disabling collision)
    const ad = approachDir(c, _approachScratch);
    const al = hypot2(ad.x, ad.z) || 1;
    const dd = departDir(next, nextDir, _departScratch);
    const turnCross = (ad.x / al) * dd.z - (ad.z / al) * dd.x;
    const isLeftTurn = turnCross < -0.35;
    if (isLeftTurn) {
      const np = nodes[node];
      if (np) {
        const cFx = ad.x / al, cFz = ad.z / al;
        const lnx = Math.floor(np.x / SPATIAL_CELL);
        const lnz = Math.floor(np.z / SPATIAL_CELL);
        for (let ox = -1; ox <= 1; ox++) {
          for (let oz = -1; oz <= 1; oz++) {
            const cell = spatialGrid.get(cellKey(lnx + ox, lnz + oz));
            if (!cell) continue;
            for (let i = 0; i < cell.length; i++) {
              const o = cell[i];
              if (o === c || o.turning) continue;
              if (endNode(o) !== node) continue;
              const oFx = -Math.sin(o.yaw), oFz = -Math.cos(o.yaw);
              if (cFx * oFx + cFz * oFz < -0.82) {
                const d = hypot2(o.x - np.x, o.z - np.z);
                if (d < 15.0 && (o.speed > 0.8 || o.id < c.id)) return false;
              }
            }
          }
        }
      }
    }
    return true;
  }

  function startTurn(c, e, node, next, nextDir, nextLane, plan) {
    const estTurnDur = clamp(plan.turnLen / Math.max(2.5, Math.max(c.speed, 5.0)), 0.8, 5.5);
    reserveNodeQuadrants(node, plan.qMask, c, simTime, simTime + estTurnDur);
    c.turning = true;
    c.turnT = 0;
    c.turnLen = plan.turnLen;
    c.turnNode = node;
    c.turnIsStraight = plan.isStraight;
    c.p0x = plan.p0x; c.p0z = plan.p0z;
    c.p1x = plan.p1x; c.p1z = plan.p1z;
    c.p2x = plan.p2x; c.p2z = plan.p2z;
    c.nextEdgeId = next.id;
    c.nextDir = nextDir;
    c.nextLane = nextLane;
    c.nextS = plan.exitS;
    c.bypassActive = false;
    c.bypassOffset = 0;
    c.bypassTarget = 0;
  }

  /** PROP-037: Evaluate active horn, siren, and crash stimuli for car `c`. */
  function processAcousticStimuli(c, e, multi, toEnd, dt) {
    if (c.flashTimer > 0) c.flashTimer = Math.max(0, c.flashTimer - dt);
    if (c.hornBoostTimer > 0) c.hornBoostTimer = Math.max(0, c.hornBoostTimer - dt);
    if (c.pullOverTimer > 0) {
      c.pullOverTimer = Math.max(0, c.pullOverTimer - dt);
      if (c.pullOverTimer <= 0 && c.postCrashState === 'NORMAL') c.pullOverTarget = 0;
    }

    const maxCurbPull = Math.max(0, (e.width || 10) * 0.5 - laneOffset(e, c.laneIndex) - SHAPES[c.shape].hx - 0.35);

    // 1. Player horn events (22 m forward cone)
    for (let i = 0; i < MAX_EVENTS; i++) {
      const ev = hornEvents[i];
      if (ev.expires < simTime) continue;
      const dx = c.x - ev.x, dz = c.z - ev.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 22 * 22 || d2 < 0.25) continue;
      const hasDir = ev.dx !== 0 || ev.dz !== 0;
      const along = hasDir ? (dx * ev.dx + dz * ev.dz) : Math.sqrt(d2);
      const lat = hasDir ? Math.abs(dx * ev.dz - dz * ev.dx) : 0;
      if (along > -2.0 && along < 22.0 && lat < 7.5) {
        c.flashTimer = Math.max(c.flashTimer, 0.75);
        c.hornBoostTimer = Math.max(c.hornBoostTimer, 1.4);
        // Try to yield lane or pull slightly aside if slow
        if (multi && c.laneBlend >= 1 && c.laneChangeCooldown <= 0 && toEnd > 28) {
          const altLane = c.laneIndex === 0 ? 1 : 0;
          if (isTargetLaneClear(c, altLane, c.dir, laneOffset(e, altLane), 12, 22)) {
            c.prevLaneIndex = c.laneIndex;
            c.laneIndex = altLane;
            c.laneBlend = 0;
            c.laneChangeCooldown = 4.5;
          }
        } else if (maxCurbPull > 0.3) {
          c.pullOverTarget = Math.min(1.4, maxCurbPull);
          c.pullOverTimer = Math.max(c.pullOverTimer, 2.5);
        }
        // Occasionally honk back
        if (!(c.hornCooldown > 0) && (c.id & 1) === 0) {
          c.hornCooldown = 4.0;
          _hornScratch.x = c.x; _hornScratch.z = c.z;
          _hornPending = true;
        }
      }
    }

    // 2. Active siren events (45 m radius -> pull over to right curb with hazards & yield)
    for (let i = 0; i < MAX_EVENTS; i++) {
      const ev = sirenEvents[i];
      if (ev.expires < simTime) continue;
      const dx = c.x - ev.x, dz = c.z - ev.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 45 * 45) continue;
      c.hazardOn = true;
      c.pullOverTarget = Math.min(2.2, maxCurbPull);
      c.pullOverTimer = Math.max(c.pullOverTimer, 2.6);
      if (d2 < 24 * 24) c.sirenYieldStop = true;
    }

    // 4. Violence on the street (28 m): drivers who are not already dealing with a crash speed away
    for (let i = 0; i < MAX_EVENTS; i++) {
      const ev = violenceEvents[i];
      if (ev.expires < simTime) continue;
      const dx = c.x - ev.x, dz = c.z - ev.z;
      if (dx * dx + dz * dz > 28 * 28) continue;
      if (c.police || (c.postCrashState !== 'NORMAL' && c.postCrashState !== 'FLEE_PANIC')) continue;
      const fresh = c.postCrashState !== 'FLEE_PANIC';
      c.postCrashState = 'FLEE_PANIC';
      c.crashTimer = Math.max(c.crashTimer || 0, 4.0);
      c.hornBoostTimer = Math.max(c.hornBoostTimer, 2.0);
      c.pullOverTarget = 0;
      if (fresh) {
        if (!(c.hornCooldown > 0)) {
          c.hornCooldown = 3.0;
          _hornScratch.x = c.x; _hornScratch.z = c.z;
          _hornPending = true;
        }
        if ((c.id % 3) === 0) emitDriverBubble(c, 'driver_violence', 2.2);
      }
    }

    // 3. Recent crash events (32 m radius -> slow/pull over with hazards, or panic-flee if already clear)
    for (let i = 0; i < MAX_EVENTS; i++) {
      const ev = crashEvents[i];
      if (ev.expires < simTime) continue;
      const dx = c.x - ev.x, dz = c.z - ev.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > 32 * 32) continue;
      c.hazardOn = true;
      if (d2 < 18 * 18) {
        c.pullOverTarget = Math.min(1.8, maxCurbPull);
        c.pullOverTimer = Math.max(c.pullOverTimer, 3.5);
      }
    }
  }

  function advance(c, dt) {
    c.prevSpeed = c.speed;
    c.prevYaw = c.yaw;
    if (c.laneChangeCooldown > 0) c.laneChangeCooldown -= dt;
    if (c.hornCooldown > 0) c.hornCooldown -= dt;
    if (c.driverBubbleCooldown > 0) c.driverBubbleCooldown -= dt;
    const cSh = SHAPES[c.shape];

    // PROP-038: Post-crash state machine for hit/damaged traffic cars
    if (c.postCrashState !== 'NORMAL') {
      c.crashTimer -= dt;
      if (c.postCrashState === 'STOPPED_HAZARD') {
        c.hazardOn = true;
        c.acc = -IDM_MAX_DECEL;
        c.speed = Math.max(0, c.speed - IDM_MAX_DECEL * dt);
        c.braking = true;
        // Gently settle onto right shoulder if still rolling slightly
        const poDiff = c.pullOverTarget - c.pullOverOffset;
        const poStep = 1.6 * dt;
        if (Math.abs(poDiff) <= poStep) c.pullOverOffset = c.pullOverTarget;
        else c.pullOverOffset += Math.sign(poDiff) * poStep;
        if (c.crashTimer <= 0 && c.damageLevel < 0.75) {
          c.postCrashState = 'REJOIN_TRAFFIC';
          c.crashTimer = 4.0;
          c.pullOverTarget = 0;
        }
        return;
      } else if (c.postCrashState === 'FLEE_PANIC') {
        if (c.crashTimer <= 0) {
          c.postCrashState = 'REJOIN_TRAFFIC';
          c.crashTimer = 3.0;
        }
      } else if (c.postCrashState === 'REJOIN_TRAFFIC') {
        if (c.crashTimer <= 0) {
          c.postCrashState = 'NORMAL';
          c.hazardOn = false;
        }
      }
    }

    // Smooth Bézier curve traversal across a junction with unified kinematic hard-stop (no collision bypass!)
    if (c.turning) {
      const eNext = edges[c.nextEdgeId];
      const turnCruise = Math.min(SPEED[eNext.kind], c.turnIsStraight ? SPEED[eNext.kind] : 11.5);
      let gap = Infinity, leadSpd = 0, walkerAhead = false;
      c.hazardOn = false;
      if (obstacles.length) {
        const og = obstacleGap(c);
        gap = og.gap; leadSpd = og.speed; walkerAhead = og.isWalker;
        if (og.isProne && gap < 8.0) c.hazardOn = true;
      }
      if (walkerAhead && gap < 12 && c.speed > 2.2 && !(c.hornCooldown > 0)) {
        c.hornCooldown = 3.5;
        _hornScratch.x = c.x; _hornScratch.z = c.z;
        _hornPending = true;
      }
      // Yield to ALL other traffic cars ahead in the intersection conflict zone (24m spatial grid, A19)
      const fx = -Math.sin(c.yaw), fz = -Math.cos(c.yaw);
      const tcx = Math.floor(c.x / SPATIAL_CELL), tcz = Math.floor(c.z / SPATIAL_CELL);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const cell = spatialGrid.get(cellKey(tcx + ox, tcz + oz));
          if (!cell) continue;
          for (let i = 0; i < cell.length; i++) {
            const o = cell[i];
            if (o === c) continue;
            const dx = o.x - c.x, dz = o.z - c.z;
            if (dx * dx + dz * dz > 24 * 24) continue;
            const along = dx * fx + dz * fz;
            if (along <= 0) continue;
            const lat = Math.abs(dx * fz - dz * fx);
            const oSh = SHAPES[o.shape];
            if (lat < cSh.hx + oSh.hx + 0.75) {
              const oFx = -Math.sin(o.yaw), oFz = -Math.cos(o.yaw);
              const align = Math.abs(oFx * fx + oFz * fz);
              const oProj = oSh.hz * align + oSh.hx * (1 - align);
              const g = along - cSh.hz - oProj;
              if (g < gap) {
                gap = g;
                leadSpd = Math.max(0, (oFx * fx + oFz * fz) * o.speed);
              }
            }
          }
        }
      }
      if (c.speed < 0.5) c.waitTimer += dt;
      else c.waitTimer = 0;
      let acc = idmAccel(c.speed, turnCruise, gap, leadSpd);
      if (walkerAhead && gap < 8.0 && c.speed > 0.8) acc = Math.min(acc, -IDM_MAX_DECEL * 1.5);
      c.acc = acc;
      c.speed = Math.max(0, c.speed + acc * dt);
      // PROP-034: Unified kinematic hard-stop inside turns (zero creeping through bumpers)
      let step = c.speed * dt;
      if (gap < Infinity) {
        const maxStep = Math.max(0, gap - 0.35);
        if (step > maxStep) step = maxStep;
        if (gap <= 0.38) c.speed = 0;
      }
      c.turnT += step / c.turnLen;
      c.wheelSpin += step;
      if (c.turnT >= 1) {
        releaseNodeQuadrants(c);
        c.turning = false;
        c.turnNode = -1;
        c.turnIsStraight = false;
        c.edgeId = c.nextEdgeId;
        c.dir = c.nextDir;
        c.laneIndex = c.nextLane;
        c.prevLaneIndex = c.laneIndex;
        c.laneBlend = 1;
        c.laneOffsetCur = laneOffset(edges[c.edgeId], c.laneIndex);
        c.s = c.nextS;
        c.waited = false;
        c.hasPausedAtStop = false;
        c.committedSig = false;
        c.turnSignal = 0;
      }
      return;
    }

    const e = edges[c.edgeId], L = laneLen(c);
    const multi = isMultiLane(e);
    let cruise = SPEED[e.kind] * (multi && c.laneIndex === 1 ? 1.12 : 1.0);
    if (c.postCrashState === 'FLEE_PANIC') cruise *= 1.25;
    else if (c.postCrashState === 'REJOIN_TRAFFIC') cruise *= 0.65;
    else if (c.hornBoostTimer > 0) cruise *= 1.15;
    let target = cruise;

    const enterBack = Math.min(6.5, L * 0.25);
    const toEnd = L - c.s;
    const node = endNode(c);
    const isSig = signalized.has(node);
    const junction = !isSig && degree(node) >= 3;

    // Reset hazard & siren yield before stimuli / prone check (preserve if REJOIN_TRAFFIC or STOPPED_HAZARD)
    c.hazardOn = (c.postCrashState === 'REJOIN_TRAFFIC');
    c.sirenYieldStop = false;
    processAcousticStimuli(c, e, multi, toEnd, dt);
    if (c.pullOverTimer > 0 && c.pullOverTarget > 0.4) {
      target = Math.min(target, c.sirenYieldStop ? 0.0 : 4.2);
    }

    // A11: Smooth lateral convergence; preserve prevLaneIndex while |laneOffsetCur - desiredOff| > 0.35
    const prevLatTotal = c.laneOffsetCur + c.bypassOffset + c.pullOverOffset;
    const desiredOff = laneOffset(e, c.laneIndex);
    const offDiff = desiredOff - c.laneOffsetCur;
    const maxLatStep = 3.2 * dt;
    if (Math.abs(offDiff) <= maxLatStep) {
      c.laneOffsetCur = desiredOff;
      c.laneBlend = 1;
      c.prevLaneIndex = c.laneIndex;
    } else {
      c.laneOffsetCur += Math.sign(offDiff) * maxLatStep;
      const prevOff = laneOffset(e, c.prevLaneIndex);
      const totalSpan = Math.abs(desiredOff - prevOff);
      c.laneBlend = totalSpan > 0.01 ? Math.max(0, Math.min(1, 1 - Math.abs(desiredOff - c.laneOffsetCur) / totalSpan)) : 1;
      if (Math.abs(desiredOff - c.laneOffsetCur) <= 0.35) {
        c.prevLaneIndex = c.laneIndex;
      }
    }
    const inDualLaneEnvelope = Math.abs(c.laneOffsetCur - desiredOff) > 0.35 && c.prevLaneIndex !== c.laneIndex;

    // A11: Swept-capsule contraflow bypass with TTC < 2.2s oncoming abort/brake
    let oncomingAbortGap = Infinity;
    if (c.bypassActive) {
      if (c.s >= c.bypassEndS || toEnd < 14) {
        c.bypassTarget = 0;
      } else {
        const oppBucket = edgeLaneBuckets.get(laneKey(c.edgeId, -c.dir, 0));
        if (oppBucket) {
          for (let i = 0; i < oppBucket.length; i++) {
            const o = oppBucket[i];
            const oSInMyFrame = L - o.s;
            const ds = oSInMyFrame - c.s;
            if (ds > -2) {
              const closingSpd = Math.max(0.5, c.speed + o.speed);
              const ttc = ds / closingSpd;
              if (ttc < 2.2 || ds < 16) {
                c.bypassTarget = 0;
                const safeAbortGap = Math.max(0.1, ds - cSh.hz - SHAPES[o.shape].hz - 2.0);
                if (safeAbortGap < oncomingAbortGap) oncomingAbortGap = safeAbortGap;
              }
            }
          }
        }
      }
      const bDiff = c.bypassTarget - c.bypassOffset;
      const bStep = 3.0 * dt;
      if (Math.abs(bDiff) <= bStep) {
        c.bypassOffset = c.bypassTarget;
        if (c.bypassTarget === 0) {
          c.bypassActive = false;
          c.blockedTimer = 0;
        }
      } else {
        c.bypassOffset += Math.sign(bDiff) * bStep;
      }
    }

    // Smooth curb pull-over offset slew
    const poDiff = c.pullOverTarget - c.pullOverOffset;
    const poStep = 2.4 * dt;
    if (Math.abs(poDiff) <= poStep) c.pullOverOffset = c.pullOverTarget;
    else c.pullOverOffset += Math.sign(poDiff) * poStep;

    const newLatTotal = c.laneOffsetCur + c.bypassOffset + c.pullOverOffset;
    c.latVel = (newLatTotal - prevLatTotal) / Math.max(dt, 1e-4);

    // A19: Diegetic turn signal state (-1 left, 0 off, 1 right) for lane changes, bypass, pull-over, & upcoming turns
    c.turnSignal = 0;
    if (inDualLaneEnvelope) {
      c.turnSignal = desiredOff > c.laneOffsetCur ? 1 : -1;
    } else if (c.bypassActive) {
      c.turnSignal = c.bypassTarget < 0 ? -1 : 1;
    } else if (c.pullOverTimer > 0 && c.pullOverTarget > 0.35) {
      c.turnSignal = 1;
    } else if (toEnd < 28 && c.plannedNextEdgeId >= 0) {
      const pNext = edges[c.plannedNextEdgeId];
      if (pNext) {
        const adS = approachDir(c, _approachScratch);
        const alS = hypot2(adS.x, adS.z) || 1;
        const ddS = departDir(pNext, c.plannedNextDir, _departScratch);
        const crossS = (adS.x / alS) * ddS.z - (adS.z / alS) * ddS.x;
        if (crossS < -0.35) c.turnSignal = -1;
        else if (crossS > 0.35) c.turnSignal = 1;
      }
    }

    // Closest constraint gap for IDM
    let bestGap = oncomingAbortGap, bestLeadSpd = 0, bestObsR = 2.3;
    let bestBlockerLatDelta = 0, bestBlockerHalfW = 0.95;
    let sigPhase = 'green';
    let waitingAtRedLight = false;
    const isCohortTick = ((frameCount + c.id) & 3) === 0;

    if (isSig) {
      const ad = approachDir(c, _approachScratch);
      sigPhase = signalPhase(node, simTime, ad.x, ad.z);
      const stopLineBack = Math.min(L * 0.35, Math.max(enterBack + 2.5, (e.width || 12) * 0.5 + 3.5));
      const distToStopLine = toEnd - stopLineBack - cSh.hz;
      if (sigPhase === 'green') {
        c.committedSig = distToStopLine < 0;
      } else if (sigPhase === 'yellow') {
        const comfBrakeDist = (c.speed * c.speed) / (2 * IDM_COMF_DECEL) + 1.5;
        if (!c.committedSig && distToStopLine > 0 && distToStopLine >= comfBrakeDist * 0.75 && toEnd < 52) {
          if (distToStopLine < bestGap) { bestGap = Math.max(0.1, distToStopLine); bestLeadSpd = 0; waitingAtRedLight = true; }
        } else if (distToStopLine <= comfBrakeDist * 0.75) {
          c.committedSig = true;
        }
      } else if (!c.committedSig && distToStopLine >= -1.0 && toEnd < 52) {
        const g = Math.max(0.0, distToStopLine);
        if (g < bestGap) { bestGap = g; bestLeadSpd = 0; waitingAtRedLight = true; }
      }
    } else if (junction) {
      // A12: Continuous unsignalized yielding within [0, 6 m] of stop line + approach deceleration
      const stopDist = toEnd - (enterBack + 1.0);
      const plannedLeft = c.turnSignal === -1;
      if (stopDist >= 0 && stopDist <= 6.0) {
        if (hasConflictNearNode(node, c, plannedLeft)) {
          const g = Math.max(0.05, stopDist);
          if (g < bestGap) { bestGap = g; bestLeadSpd = 0; bestBlockerLatDelta = 0; }
        }
      } else if (stopDist > 6.0 && stopDist < 28 && !c.hasPausedAtStop && hasConflictNearNode(node, c, plannedLeft)) {
        target = Math.min(target, Math.max(2.0, Math.sqrt(2 * 4 * stopDist)));
      }
    }

    // A11 + A19: O(1) per-edge-lane bucket leader lookup across BOTH current lane and prevLaneIndex during transitions
    let leader = null;
    const findBucketLeader = (lIdx) => {
      const bucket = edgeLaneBuckets.get(laneKey(c.edgeId, c.dir, lIdx));
      if (!bucket) return;
      for (let i = 0; i < bucket.length; i++) {
        const o = bucket[i];
        if (o !== c && o.s > c.s) {
          if (!leader || o.s < leader.s) leader = o;
        }
      }
    };
    findBucketLeader(c.laneIndex);
    if (inDualLaneEnvelope) findBucketLeader(c.prevLaneIndex);

    let lGap = Infinity;
    let leaderLatDelta = 0;
    let leaderHalfW = 0.95;
    if (leader) {
      const oSh = SHAPES[leader.shape];
      lGap = leader.s - c.s - (cSh.hz + oSh.hz);
      const leaderLatTotal = leader.laneOffsetCur + leader.bypassOffset + leader.pullOverOffset;
      leaderLatDelta = Math.abs(newLatTotal - leaderLatTotal);
      leaderHalfW = oSh.hx;
      // A11: Only ignore leader during bypass once laterally clear by > cSh.hx + oSh.hx + 0.30
      const leaderLaterallyClear = c.bypassActive && leaderLatDelta > (cSh.hx + oSh.hx + 0.30);
      if (!leaderLaterallyClear && lGap < bestGap) {
        bestGap = lGap;
        bestLeadSpd = leader.speed;
        bestObsR = oSh.hz;
        bestBlockerLatDelta = leaderLatDelta;
        bestBlockerHalfW = oSh.hx;
      }
    }

    // Check obstacles ahead (player, AI fleet, promoted cars, parked cars, walkers)
    let walkerAhead = false, proneAhead = false, obstacleIsClosest = false, playerAhead = false;
    if (obstacles.length) {
      const og = obstacleGap(c);
      const obsLaterallyClear = c.bypassActive && !og.isWalker && og.latDelta > (cSh.hx + og.obsHalfW + 0.30);
      if (!obsLaterallyClear && og.gap < bestGap) {
        bestGap = og.gap;
        bestLeadSpd = og.speed;
        bestObsR = og.r;
        bestBlockerLatDelta = og.latDelta;
        bestBlockerHalfW = og.obsHalfW;
        walkerAhead = og.isWalker;
        proneAhead = og.isProne;
        playerAhead = og.isPlayer;
        obstacleIsClosest = true;
      }
      if (og.isProne && og.gap < 8.0) c.hazardOn = true;
    }

    // E09: Track intense brake/yield state (yielding to pedestrians or red light)
    c.hardBraking = waitingAtRedLight || (walkerAhead && bestGap < 11.0);

    // Track blocked duration for MOBIL lane change & contraflow bypass (excluding red-light stops)
    const isBlockedByVehicleOrObs = !waitingAtRedLight && !walkerAhead && bestGap < 24 && bestLeadSpd < 1.5;
    if (isBlockedByVehicleOrObs) {
      c.blockedTimer += dt;
    } else {
      c.blockedTimer = Math.max(0, c.blockedTimer - dt * 2.0);
    }

    // E09: Annoyed driver honk + 3D bubble when blocked by the player for > 4 s
    if (playerAhead && !waitingAtRedLight && bestGap < 18 && bestLeadSpd < 1.8 && c.speed < 2.0) {
      c.playerBlockedTimer = (c.playerBlockedTimer || 0) + dt;
      if (c.playerBlockedTimer > 4.0 && !(c.driverBubbleCooldown > 0)) {
        c.driverBubbleCooldown = 8.0 + (c.id % 5) * 1.5;
        if (!(c.hornCooldown > 0)) {
          c.hornCooldown = 4.0;
          _hornScratch.x = c.x; _hornScratch.z = c.z;
          _hornPending = true;
        }
        emitDriverBubble(c, 'driver_blocked', 2.6);
      }
    } else {
      c.playerBlockedTimer = Math.max(0, (c.playerBlockedTimer || 0) - dt * 2.0);
    }

    // A11 + A19: Staggered MOBIL lane-change evaluation (4 cohorts -> 15 Hz); preserves prevLaneIndex dual-lane envelope
    if (isCohortTick && multi && !inDualLaneEnvelope && c.laneBlend >= 1 && c.laneChangeCooldown <= 0 && toEnd > 30 && !waitingAtRedLight) {
      const slowLeader = leader && lGap < 28 && leader.speed < cruise * 0.78;
      const blockedLong = c.blockedTimer > 2.0 && bestGap < 26 && bestLeadSpd < 1.5;
      if (slowLeader || blockedLong) {
        const altLane = c.laneIndex === 0 ? 1 : 0;
        const altOff = laneOffset(e, altLane);
        if (isTargetLaneClear(c, altLane, c.dir, altOff, 14, 28)) {
          const aCur = idmAccel(c.speed, target, bestGap, bestLeadSpd);
          const aNew = idmAccel(c.speed, SPEED[e.kind] * (altLane === 1 ? 1.12 : 1.0), 40, cruise);
          const incentive = (aNew - aCur) * (1 - MOBIL_POLITENESS);
          if (blockedLong || incentive > MOBIL_THRESHOLD) {
            c.prevLaneIndex = c.laneIndex;
            c.laneIndex = altLane;
            c.laneBlend = 0;
            c.laneChangeCooldown = 4.0;
            c.blockedTimer = 0;
            // A11: Do NOT clear leader/bestGap while still within old lane envelope!
          }
        }
      }
    }

    // PROP-030: Contraflow bypass on single-lane streets when blocked > 3.0 s with 35 m oncoming clearance
    if (isCohortTick && !multi && !c.bypassActive && c.blockedTimer > 3.0 && bestGap < 18 && bestLeadSpd < 1.0 && toEnd > 24 && !waitingAtRedLight && !walkerAhead && !isSig) {
      const baseOff = laneOffset(e, 0);
      const contraflowLat = -baseOff;
      if (isTargetLaneClear(c, 0, -c.dir, contraflowLat, 10, 35)) {
        c.bypassActive = true;
        c.bypassTarget = -Math.min(baseOff * 1.95, (e.width || 10) * 0.42);
        c.bypassEndS = c.s + Math.max(0, bestGap) + cSh.hz + bestObsR + 6.0;
        c.blockedTimer = 0;
      }
    }

    if (walkerAhead && bestGap < 14 && c.speed > 2.2 && !(c.hornCooldown > 0)) {
      c.hornCooldown = 3.5;
      _hornScratch.x = c.x; _hornScratch.z = c.z;
      _hornPending = true;
    }

    if (c.stop > 0) {
      c.stop -= dt;
      c.acc = -IDM_MAX_DECEL;
      c.speed = Math.max(0, c.speed - IDM_MAX_DECEL * dt);
    } else {
      let acc = idmAccel(c.speed, target, bestGap, bestLeadSpd);
      if (proneAhead && bestGap < 1.5) {
        acc = -IDM_MAX_DECEL * 2.0;
      } else if (walkerAhead && bestGap < 8.5 && c.speed > 0.6) {
        acc = Math.min(acc, -IDM_MAX_DECEL * 1.55);
      }
      c.acc = acc;
      c.speed = Math.max(0, c.speed + acc * dt);
    }

    // PROP-043: Queue hysteresis on waitTimer
    const queuedAtRedOrWalker = waitingAtRedLight || walkerAhead || (leader && leader.speed < 0.5 && lGap < 12 && isSig && sigPhase === 'red');
    if (c.speed < 0.5 && !queuedAtRedOrWalker) {
      c.waitTimer += dt;
    } else if (c.speed >= 0.8 || queuedAtRedOrWalker) {
      c.waitTimer = Math.max(0, c.waitTimer - dt * 2.0);
    }

    // A11: Swept-capsule kinematic hard-stop — NO blanket !c.bypassActive exemption!
    // Only exempt a blocker once |lateralDelta| > cSh.hx + obsHalfW + 0.30.
    const prevS = c.s;
    let maxS = Infinity;
    if (leader) {
      const leaderCleared = c.bypassActive && leaderLatDelta > (cSh.hx + leaderHalfW + 0.30);
      if (!leaderCleared) {
        const minGap = cSh.hz + SHAPES[leader.shape].hz + 2.8;
        maxS = Math.min(maxS, Math.max(prevS, leader.s - minGap));
      }
    }
    if (bestGap < Infinity) {
      const blockerCleared = c.bypassActive && !waitingAtRedLight && !walkerAhead && bestBlockerLatDelta > (cSh.hx + bestBlockerHalfW + 0.30);
      if (!blockerCleared) {
        const hardMaxS = Math.max(prevS, prevS + Math.max(0, bestGap - 0.35));
        if (hardMaxS < maxS) maxS = hardMaxS;
      }
    }
    const desiredNextS = c.s + c.speed * dt;
    if (desiredNextS > maxS) {
      c.s = maxS;
      const clampedSpd = Math.max(0, (maxS - prevS) / Math.max(dt, 1e-4));
      c.speed = Math.min(c.speed, clampedSpd);
      if (bestGap <= 0.38 || clampedSpd < 0.05) c.speed = 0;
    } else {
      c.s = desiredNextS;
    }
    c.wheelSpin += Math.max(0, c.s - prevS);

    if (c.s >= L - enterBack) {
      c.s = L - enterBack;
      // Do not enter a red-light intersection unless already legally committed past the stop line
      if (isSig && sigPhase === 'red' && !c.committedSig) {
        c.speed = 0;
        c.acc = -IDM_MAX_DECEL;
        return;
      }
      // A12 / B12: Separate 0.55s rolling-stop dwell (hasPausedAtStop) from continuous conflict re-checking
      // without premature return that bypasses DEADLOCK_TIMEOUT
      let nodeConflict = false;
      if (junction) {
        if (!c.hasPausedAtStop) {
          c.hasPausedAtStop = true;
          c.waited = true;
          if (hasConflictNearNode(node, c, c.turnSignal === -1)) {
            c.stop = YIELD_SEC;
            c.stuckTimer = (c.stuckTimer || 0) + dt;
            return;
          }
        }
        if (c.stop > 0) {
          c.stuckTimer = (c.stuckTimer || 0) + dt;
          return;
        }
        if (hasConflictNearNode(node, c, c.turnSignal === -1)) {
          nodeConflict = true;
          c.stuckTimer = (c.stuckTimer || 0) + dt;
        }
      } else if (c.stop > 0) {
        return;
      }

      // Persist planned turn while waiting instead of re-rolling every frame
      let next = c.plannedNextEdgeId >= 0 ? edges[c.plannedNextEdgeId] : null;
      let nextDir = c.plannedNextDir;
      let nextLane = c.plannedNextLane;
      if (!next) {
        outScratch.length = 0;
        const adjList = adj.get(node);
        if (adjList) for (let i = 0; i < adjList.length; i++) { const x = adjList[i]; if (x !== e && x.kind !== 'dirt') outScratch.push(x); }
        next = outScratch.length ? outScratch[Math.floor(rng() * outScratch.length)] : e;
        nextDir = next.a === node ? 1 : -1;
        nextLane = isMultiLane(next) ? (c.laneIndex & 1) : 0;
        c.plannedNextEdgeId = next.id;
        c.plannedNextDir = nextDir;
        c.plannedNextLane = nextLane;
      }

      // PROP-032: 4-quadrant reservation + exit clearance against cars & obstacles
      let plan = planTurnBezier(c, e, node, next, nextDir, nextLane, _turnScratch);
      let clear = !nodeConflict && isTurnAndExitClear(c, node, next, nextDir, nextLane, plan);
      if (!clear && !nodeConflict) {
        c.stuckTimer = (c.stuckTimer || 0) + dt;
      }

      // PROP-033 / B12: Deadlock resolution by exit replanning + deterministic tie-breaker
      const deadlocked = (c.stuckTimer || 0) > DEADLOCK_TIMEOUT || c.waitTimer > DEADLOCK_TIMEOUT;
      if (!clear && isCohortTick && deadlocked) {
        const adjList = adj.get(node);
        if (adjList && adjList.length > 1) {
          for (let i = 0; i < adjList.length; i++) {
            const altEdge = adjList[i];
            if (altEdge === e || altEdge === next || altEdge.kind === 'dirt') continue;
            const altDir = altEdge.a === node ? 1 : -1;
            const altLane = isMultiLane(altEdge) ? (c.laneIndex & 1) : 0;
            const altPlan = planTurnBezier(c, e, node, altEdge, altDir, altLane, _turnScratch);
            if (isTurnAndExitClear(c, node, altEdge, altDir, altLane, altPlan)) {
              next = altEdge;
              nextDir = altDir;
              nextLane = altLane;
              plan = altPlan;
              clear = true;
              break;
            }
          }
        }
        // Clean box-lock priority tie-breaker if all exits share quadrants: lowest c.id with clear exit goes first
        if (!clear) {
          let exitClear = true;
          const exitBucket = edgeLaneBuckets.get(laneKey(next.id, nextDir, nextLane));
          if (exitBucket) {
            for (let i = 0; i < exitBucket.length; i++) {
              const o = exitBucket[i];
              if (!o.turning && o.s < ENTRY_CLEAR) {
                exitClear = false;
                break;
              }
            }
          }
          if (exitClear && areQuadrantsFree(node, plan.qMask, c)) {
            let lowestWaiting = true;
            const np = nodes[node];
            if (np) {
              const dnx = Math.floor(np.x / SPATIAL_CELL);
              const dnz = Math.floor(np.z / SPATIAL_CELL);
              outerTie:
              for (let ox = -1; ox <= 1; ox++) {
                for (let oz = -1; oz <= 1; oz++) {
                  const cell = spatialGrid.get(cellKey(dnx + ox, dnz + oz));
                  if (!cell) continue;
                  for (let i = 0; i < cell.length; i++) {
                    const o = cell[i];
                    if (o === c || o.turning || o.speed > 0.6) continue;
                    if (((o.stuckTimer || 0) > DEADLOCK_TIMEOUT || o.waitTimer > DEADLOCK_TIMEOUT) &&
                        hypot2(o.x - np.x, o.z - np.z) < 16.0 && o.id < c.id) {
                      lowestWaiting = false;
                      break outerTie;
                    }
                  }
                }
              }
            }
            if (lowestWaiting) clear = true;
          }
        }
      }

      if (!clear) {
        c.acc = -IDM_MAX_DECEL;
        c.speed = 0;
        return;
      }
      c.plannedNextEdgeId = -1;
      c.waitTimer = 0;
      c.stuckTimer = 0;
      c.committedSig = false;
      startTurn(c, e, node, next, nextDir, nextLane, plan);
    }
  }

  // ---- rendering (PROP-044/045: 512x512 mipmapped alpha-masked atlas, 14-side wheels, per-shape lights, shadows) ----
  let meshes = null;
  let wheelsMesh = null;
  let wheelMat = null;
  let lightsMesh = null;
  let lightsMat = null;
  let brakeMesh = null;
  let brakeMat = null;
  let shadowMesh = null;
  let shadowMat = null;
  if (scene) {
    const p = registry.PSXPipeline;
    const atlas = createTrafficAtlasTexture();
    // A11 / P20: Phong clearcoat specular (shininess 38, specular 0x3a4048) + baked Vertex AO
    const matBase = atlas
      ? { vertexColors: true, map: atlas, transparent: false, shininess: 38, specular: 0x3a4048 }
      : { vertexColors: true, shininess: 38, specular: 0x3a4048 };
    const mat = p && p.makePSXMaterial
      ? p.makePSXMaterial({ ...matBase, usePhong: true })
      : new THREE.MeshPhongMaterial(matBase);
    applyAlphaPaintMaskShader(mat);
    meshes = SHAPES.map((sh) => {
      const m = new THREE.InstancedMesh(shapeGeometry(sh), mat, opts.count);
      m.setColorAt(0, new THREE.Color(1, 1, 1));
      m.count = 0;
      m.frustumCulled = false;
      m.name = 'traffic-' + sh.name;
      scene.add(m);
      return m;
    });
    wheelMat = p && p.makePSXMaterial ? p.makePSXMaterial({ vertexColors: true }) : new THREE.MeshLambertMaterial({ vertexColors: true });
    wheelsMesh = new THREE.InstancedMesh(wheelGeometry(), wheelMat, opts.count * 4);
    wheelsMesh.count = 0;
    wheelsMesh.frustumCulled = false;
    wheelsMesh.name = 'traffic-wheels';
    scene.add(wheelsMesh);

    lightsMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: 0x999999 });
    lightsMesh = new THREE.InstancedMesh(headlightsGeometry(), lightsMat, opts.count);
    // E16: Initialize instanceColor to white across all slots so lightsMesh shares the instanced shader program with brakeMesh (-1 program)
    const _lightWhiteCol = new THREE.Color(1, 1, 1);
    for (let li = 0; li < opts.count; li++) lightsMesh.setColorAt(li, _lightWhiteCol);
    if (lightsMesh.instanceColor) lightsMesh.instanceColor.needsUpdate = true;
    lightsMesh.count = 0;
    lightsMesh.frustumCulled = false;
    lightsMesh.name = 'traffic-lights';
    scene.add(lightsMesh);

    brakeMat = new THREE.MeshBasicMaterial({ vertexColors: true, color: 0xffffff });
    brakeMesh = new THREE.InstancedMesh(brakelightsGeometry(), brakeMat, opts.count);
    brakeMesh.setColorAt(0, new THREE.Color(0.55, 0.08, 0.06));
    brakeMesh.count = 0;
    brakeMesh.frustumCulled = false;
    brakeMesh.name = 'traffic-brakelights';
    scene.add(brakeMesh);

    shadowMat = new THREE.MeshBasicMaterial({ color: 0x090b0f, transparent: true, opacity: 0.48, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 });
    shadowMesh = new THREE.InstancedMesh(shadowQuadGeometry(), shadowMat, opts.count);
    shadowMesh.count = 0;
    shadowMesh.frustumCulled = false;
    shadowMesh.name = 'traffic-shadows';
    scene.add(shadowMesh);
  }

  // Full models for the nearest cars: pre-warmed at initialization (PROP-041) with ±25 m hysteresis
  const near = scene && opts.near ? {
    count: opts.near.count != null ? opts.near.count : (opts.near.detail === 'low' ? NEAR_LOW_COUNT : NEAR_DEFAULT_COUNT),
    radius: opts.near.radius != null ? opts.near.radius : NEAR_DEFAULT_RADIUS,
    build: opts.near.build,
  } : null;
  let _thermalOn = false;
  const pool = SHAPES.map(() => []); // {vis, car, driver}
  const MAX_NEAR_POOL_PER_SHAPE = Math.max(4, Math.ceil((near ? near.count : 8) * 1.25));
  const MAX_NEAR_POOL_TOTAL = Math.max(12, (near ? near.count : 8) * 2);
  let totalPoolSlots = 0;
  const nearSet = new Set();
  const prevNearSet = new Set();
  let prevNearPx = Infinity, prevNearPz = Infinity;
  const outScratch = [];
  const candPool = [];
  const shapeCounts = [0, 0, 0, 0];
  const dynPayload = {
    rpm: 1200,
    speedMs: 0,
    steerAngle: 0,
    wheelStates: [
      { spinAngle: 0, compression: 0 }, { spinAngle: 0, compression: 0 },
      { spinAngle: 0, compression: 0 }, { spinAngle: 0, compression: 0 },
    ],
    lightStates: { brake: 0, reverse: 0, hlL: 1, hlR: 1, tlL: 1, tlR: 1, turnL: 0, turnR: 0, hazard: 0 },
  };

  function resolveNearSpecKey(shapeIdx) {
    const sh = SHAPES[shapeIdx];
    if (sh.name === 'van') {
      const VM = registry.VehicleModels;
      if (VM && VM.VEHICLE_SPECS) {
        if (VM.VEHICLE_SPECS.van92) return 'van92';
        if (VM.VEHICLE_SPECS.van) return 'van';
        return 'pickup4x4';
      }
      return 'van92';
    }
    return sh.specKey;
  }

  function buildNearSlot(shapeIdx) {
    const sh = SHAPES[shapeIdx];
    const vis = near.build(resolveNearSpecKey(shapeIdx));
    if (sh.name === 'van') attachSculptedVan92Body(vis);
    // P3: Release unused deform basePositions buffers on kinematic-only near-LOD traffic pool slots
    if (vis && vis.panels && typeof vis.panels.forEach === 'function') {
      vis.panels.forEach((panel) => {
        if (panel && panel.basePositions) panel.basePositions = null;
      });
    }
    if (vis) {
      if (!vis.userData) vis.userData = {};
      vis.userData._trafficArchetype = sh.name;
    }
    // A19 + A14: Reuse built-in driver in high-LOD and attach low-poly midLodCabin for 14-55 m mid-LOD
    let driver = null;
    let midCabin = null;
    if (vis && vis.root) {
      const hasBuiltInDriver = Boolean(vis.internals && vis.internals.driverSilhouette);
      if (!hasBuiltInDriver) {
        driver = createDriverSilhouette(sh);
        vis.root.add(driver);
      }
      midCabin = createMidLodCabin(sh);
      vis.root.add(midCabin);
      vis.root.visible = false;
    }
    if (vis && vis.shadow) vis.shadow.visible = false;
    if (vis && vis.setHeadlights) vis.setHeadlights(headlightsOn);
    if (vis && typeof vis.setThermalVision === 'function') vis.setThermalVision(_thermalOn);
    const slot = { vis, car: null, driver, midCabin };
    pool[shapeIdx].push(slot);
    totalPoolSlots++;
    if (vis && vis.root) scene.add(vis.root);
    return slot;
  }

  // PROP-041: Pre-warm the near vehicle pool at initialization to eliminate mid-drive allocation stutters
  if (near && near.count > 0 && typeof near.build === 'function') {
    const totalPrewarm = near.count;
    const perShape = [0, 0, 0, 0];
    let assigned = 0;
    if (totalPrewarm >= SHAPES.length) {
      for (let s = 0; s < SHAPES.length; s++) { perShape[s] = 1; assigned++; }
    }
    while (assigned < totalPrewarm) {
      let bestS = 0, bestDeficit = -Infinity;
      for (let s = 0; s < SHAPES.length; s++) {
        const deficit = SHAPE_WEIGHTS[s] * totalPrewarm - perShape[s];
        if (deficit > bestDeficit) { bestDeficit = deficit; bestS = s; }
      }
      perShape[bestS]++;
      assigned++;
    }
    for (let s = 0; s < SHAPES.length; s++) {
      for (let k = 0; k < perShape[s]; k++) buildNearSlot(s);
    }
  }

  function setHeadlights(on) {
    headlightsOn = !!on;
    for (let s = 0; s < pool.length; s++) {
      const list = pool[s];
      for (let i = 0; i < list.length; i++) {
        if (list[i].vis && list[i].vis.setHeadlights) list[i].vis.setHeadlights(headlightsOn);
      }
    }
    if (lightsMat && lightsMat.color) {
      lightsMat.color.setHex(headlightsOn ? 0xffffff : 0x888888);
    }
  }

  function pickNear(px, pz) {
    if (hypot2(px - prevNearPx, pz - prevNearPz) > NEAR_HYSTERESIS) {
      prevNearSet.clear();
    } else {
      prevNearSet.clear();
      for (const c of nearSet) prevNearSet.add(c);
    }
    prevNearPx = px;
    prevNearPz = pz;
    nearSet.clear();
    if (!near) return;

    const enterR = near.radius;
    const exitR = enterR + NEAR_HYSTERESIS;
    let candCount = 0;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i], d = hypot2(c.x - px, c.z - pz);
      const wasNear = prevNearSet.has(c);
      if (d <= (wasNear ? exitR : enterR)) {
        let slot = candPool[candCount];
        if (!slot) { slot = { d: 0, effD: 0, c: null }; candPool[candCount] = slot; }
        slot.d = d;
        slot.effD = wasNear ? d - NEAR_HYSTERESIS : d;
        slot.c = c;
        candCount++;
      }
    }
    const take = Math.min(near.count, candCount);
    for (let i = 0; i < take; i++) {
      let best = i;
      for (let j = i + 1; j < candCount; j++) if (candPool[j].effD < candPool[best].effD) best = j;
      if (best !== i) { const t = candPool[i]; candPool[i] = candPool[best]; candPool[best] = t; }
      nearSet.add(candPool[i].c);
    }
    for (const list of pool) for (const p of list) if (p.car && !nearSet.has(p.car)) p.car = null;
    // building a detailed car model costs tens of milliseconds, so at most one new one per frame;
    // a car still waiting keeps its far model for a frame or two (it is at the edge of the near ring)
    let builtNear = 0;
    for (const c of nearSet) {
      const list = pool[c.shape];
      let p = null;
      for (let i = 0; i < list.length; i++) if (list[i].car === c) { p = list[i]; break; }
      if (!p) {
        for (let i = 0; i < list.length; i++) if (!list[i].car) { p = list[i]; break; }
        if (!p) {
          if (list.length >= MAX_NEAR_POOL_PER_SHAPE || totalPoolSlots >= MAX_NEAR_POOL_TOTAL) {
            nearSet.delete(c);
            continue;
          }
          if (builtNear >= 1) { nearSet.delete(c); continue; }
          builtNear++;
          p = buildNearSlot(c.shape);
        }
        p.car = c;
        if (p.vis.setPaintColor) p.vis.setPaintColor(c.color);
        if (p.vis.setPoliceMode) p.vis.setPoliceMode(!!c.police, true);
        if (p.vis.setHeadlights) p.vis.setHeadlights(headlightsOn);
        if (typeof p.vis.setThermalVision === 'function') p.vis.setThermalVision(_thermalOn);
      }
    }
    for (let si = 0; si < pool.length; si++) {
      const list = pool[si];
      for (let i = 0; i < list.length; i++) {
        const p = list[i];
        const c = p.car, r = p.vis.root, sh = p.vis.shadow;
        r.visible = !!c;
        if (sh) sh.visible = !!c;
        if (p.driver) p.driver.visible = !!c;
        if (p.midCabin) p.midCabin.visible = false;
        if (!c) {
          if (typeof p.vis.setCastShadow === 'function') p.vis.setCastShadow(false);
          continue;
        }
        const dNear = hypot2(c.x - px, c.z - pz);
        const isMidLod = dNear > 14;
        const isFarLod = dNear > (p.vis.getLodLevel && p.vis.getLodLevel() === 'far' ? FAR_LOD_OUT : FAR_LOD_IN);
        if (typeof p.vis.setCastShadow === 'function') {
          p.vis.setCastShadow(dNear <= 55);
        }
        // A19 / A14 / P24: Switch detailed interior/engine to mid-LOD > 14 m, while keeping midLodCabin + driver visible 14-55 m
        if (typeof p.vis.setLodLevel === 'function') {
          p.vis.setLodLevel(isFarLod ? 'far' : (isMidLod ? 'mid' : 'high'));
        }
        // the far proxy already carries a frozen driver silhouette
        if (p.driver && isFarLod && p.vis.getLodLevel && p.vis.getLodLevel() === 'far') p.driver.visible = false;
        if (p.midCabin) {
          const showMidCabin = isMidLod && dNear <= 55;
          p.midCabin.visible = showMidCabin;
          if (showMidCabin && p.midCabin.userData && p.midCabin.userData.headPivot) {
            p.midCabin.userData.headPivot.rotation.y = clamp(c.steerAngle * 0.65, -0.45, 0.45);
          }
        }
        const s = p.vis.spec || {};
        const shapeSpec = SHAPES[c.shape];
        // PROP-054: Apply dynamic suspension pitch & roll on top of terrain slope
        const totalPitch = c.pitch + c.suspPitch;
        const totalRoll = c.roll + c.suspRoll;
        r.position.set(c.x, c.gy + ROAD_LIFT + (s.halfHeight || 0.6), c.z);
        r.rotation.order = 'YXZ';
        r.rotation.set(totalPitch, c.yaw, totalRoll);
        if (p.driver && p.driver.userData && p.driver.userData.headPivot) {
          p.driver.userData.headPivot.rotation.y = clamp(c.steerAngle * 0.65, -0.45, 0.45);
        }
        if (sh) {
          sh.position.set(c.x, c.gy + ROAD_LIFT + 0.04, c.z);
          sh.rotation.order = 'YXZ';
          sh.rotation.set(c.pitch, c.yaw, c.roll);
        }
        if (typeof p.vis.updateDynamicParts === 'function') {
          const wr = s.wheelRadius || 0.36;
          const spin = -(c.wheelSpin / wr);
          dynPayload.rpm = 900 + Math.min(4600, c.speed * 145);
          dynPayload.speedMs = c.speed;
          dynPayload.steerAngle = c.steerAngle;
          // A17 / P25: Independent per-wheel road-height sampling so wheels never clip through asphalt on hills
          const cosY = Math.cos(c.yaw), sinY = Math.sin(c.yaw);
          const sinP = Math.sin(totalPitch), sinR = Math.sin(totalRoll);
          const halfTrack = (s.halfWidth || shapeSpec.hx) * 0.88;
          const wbFront = shapeSpec.wfZ, wbRear = shapeSpec.wrZ;
          const baseGroundY = c.gy + ROAD_LIFT;
          for (let w = 0; w < 4; w++) {
            const ws = dynPayload.wheelStates[w];
            ws.spinAngle = spin;
            const lx = (w & 1) ? halfTrack : -halfTrack;
            const lz = w < 2 ? wbFront : wbRear;
            const wx = c.x + cosY * lx + sinY * lz;
            const wz = c.z - sinY * lx + cosY * lz;
            const gWheel = H(wx, wz) + ROAD_LIFT;
            const rigidBottomY = baseGroundY + (-lz * sinP + lx * sinR);
            ws.compression = clamp(gWheel - rigidBottomY, -0.14, 0.22);
          }
          const blinkPhase = (Math.floor(simTime * 2.5) & 1) === 0;
          const hazBlink = c.hazardOn && blinkPhase;
          dynPayload.lightStates.brake = c.hardBraking ? 1.5 : (c.braking ? 1 : 0);
          dynPayload.lightStates.hazard = hazBlink ? 1 : 0;
          dynPayload.lightStates.turnL = (c.turnSignal < 0 && blinkPhase) ? 1 : 0;
          dynPayload.lightStates.turnR = (c.turnSignal > 0 && blinkPhase) ? 1 : 0;
          const hlFlash = c.flashTimer > 0 && ((Math.floor(simTime * 8) & 1) === 0);
          dynPayload.lightStates.hlL = (headlightsOn || hlFlash) ? 1 : 0;
          dynPayload.lightStates.hlR = (headlightsOn || hlFlash) ? 1 : 0;
          p.vis.updateDynamicParts(lastDt, dynPayload);
        }
      }
    }
  }

  const _m = new THREE.Matrix4(), _wm = new THREE.Matrix4(), _wLocal = new THREE.Matrix4();
  const _q = new THREE.Quaternion(), _wq = new THREE.Quaternion();
  const _euler = new THREE.Euler(0, 0, 0, 'YXZ'), _we = new THREE.Euler(0, 0, 0, 'YXZ');
  const _p = new THREE.Vector3(), _wp = new THREE.Vector3(), _ws = new THREE.Vector3();
  const _s = new THREE.Vector3(1, 1, 1), _ls = new THREE.Vector3(1, 1, 1), _ss = new THREE.Vector3(1, 1, 1), _c = new THREE.Color();
  const _brakeHardCol = new THREE.Color(1.5, 0.22, 0.10);
  const _brakeOnCol = new THREE.Color(1.0, 0.12, 0.08);
  const _brakeDimCol = new THREE.Color(0.42, 0.06, 0.05);
  const _hazardOnCol = new THREE.Color(1.0, 0.64, 0.08);
  function render() {
    if (!meshes) return;
    const n = shapeCounts;
    for (let k = 0; k < n.length; k++) n[k] = 0;
    let lightCount = 0;
    let wheelCount = 0;
    let shadowCount = 0;
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (nearSet.has(c)) continue;
      const sh = SHAPES[c.shape];
      const m = meshes[c.shape];
      const totalPitch = c.pitch + c.suspPitch;
      const totalRoll = c.roll + c.suspRoll;
      _euler.set(totalPitch, c.yaw, totalRoll, 'YXZ');
      _q.setFromEuler(_euler);
      _p.set(c.x, c.gy + ROAD_LIFT, c.z);
      _m.compose(_p, _q, _s);
      m.setMatrixAt(n[c.shape], _m);
      m.setColorAt(n[c.shape], _c.setHex(c.color));
      n[c.shape]++;

      if (wheelsMesh) {
        const wr = sh.wr || 0.34;
        const spin = -(c.wheelSpin / wr);
        const wxOff = sh.hx - 0.09;
        const cosY = Math.cos(c.yaw), sinY = Math.sin(c.yaw);
        for (let wi = 0; wi < 4; wi++) {
          const isFront = wi < 2;
          const sx = (wi & 1) ? wxOff : -wxOff;
          const sz = isFront ? sh.wfZ : sh.wrZ;
          _we.set(spin, isFront ? c.steerAngle : 0, 0, 'YXZ');
          _wq.setFromEuler(_we);
          _wp.set(sx, wr, sz);
          _ws.set(1, wr, wr);
          _wLocal.compose(_wp, _wq, _ws);
          _wm.multiplyMatrices(_m, _wLocal);
          // A17 / P25: Clamp wheel world Y to road contact so wheels never pitch/roll into asphalt on hills
          const wx = c.x + cosY * sx + sinY * sz;
          const wz = c.z - sinY * sx + cosY * sz;
          const minWheelY = H(wx, wz) + ROAD_LIFT + wr;
          const curY = _wm.elements[13];
          _wm.elements[13] = minWheelY >= curY ? minWheelY : Math.max(minWheelY, curY - 0.14);
          wheelsMesh.setMatrixAt(wheelCount++, _wm);
        }
      }

      // PROP-045: Per-shape headlight & taillight Y placement
      if (lightsMesh) {
        _wp.set(0, sh.hlY, 0);
        _ls.set(sh.hx, sh.hlH, sh.hz);
        _wLocal.compose(_wp, _wq.identity(), _ls);
        _wm.multiplyMatrices(_m, _wLocal);
        lightsMesh.setMatrixAt(lightCount, _wm);
        if (brakeMesh) {
          _wp.set(0, sh.tlY, 0);
          const glowScale = c.hardBraking ? 1.07 : 1.0;
          _ls.set(sh.hx * glowScale, sh.tlH * glowScale, sh.hz);
          _wLocal.compose(_wp, _wq, _ls);
          _wm.multiplyMatrices(_m, _wLocal);
          brakeMesh.setMatrixAt(lightCount, _wm);
          const blinkOn = (Math.floor(simTime * 2.5) & 1) === 0;
          const amberFlash = (c.hazardOn || c.turnSignal !== 0) && blinkOn;
          brakeMesh.setColorAt(lightCount, amberFlash ? _hazardOnCol : (c.hardBraking ? _brakeHardCol : (c.braking ? _brakeOnCol : _brakeDimCol)));
        }
        lightCount++;
      }

      if (shadowMesh) {
        _euler.set(c.pitch, c.yaw, c.roll, 'YXZ');
        _q.setFromEuler(_euler);
        _wp.set(c.x, c.gy + ROAD_LIFT + 0.03, c.z);
        _ss.set(sh.hx * 2.15, 1, sh.hz * 2.15);
        _wm.compose(_wp, _q, _ss);
        shadowMesh.setMatrixAt(shadowCount++, _wm);
      }
    }
    for (let i = 0; i < meshes.length; i++) {
      const m = meshes[i];
      const prevC = m.count;
      m.count = n[i];
      if (n[i] > 0 || prevC > 0) {
        m.instanceMatrix.needsUpdate = true;
        if (m.instanceColor) m.instanceColor.needsUpdate = true;
      }
    }
    if (wheelsMesh) {
      const prevW = wheelsMesh.count;
      wheelsMesh.count = wheelCount;
      if (wheelCount > 0 || prevW > 0) wheelsMesh.instanceMatrix.needsUpdate = true;
    }
    if (lightsMesh) {
      const prevL = lightsMesh.count;
      lightsMesh.count = lightCount;
      if (lightCount > 0 || prevL > 0) lightsMesh.instanceMatrix.needsUpdate = true;
    }
    if (brakeMesh) {
      const prevB = brakeMesh.count;
      brakeMesh.count = lightCount;
      if (lightCount > 0 || prevB > 0) {
        brakeMesh.instanceMatrix.needsUpdate = true;
        if (brakeMesh.instanceColor) brakeMesh.instanceColor.needsUpdate = true;
      }
    }
    if (shadowMesh) {
      const prevS = shadowMesh.count;
      shadowMesh.count = shadowCount;
      if (shadowCount > 0 || prevS > 0) shadowMesh.instanceMatrix.needsUpdate = true;
    }
  }

  const _mtvScratch = { nx: 1, nz: 0, depth: 0 };
  const hitCooldowns = new Map();
  function canApplyPairDamage(idA, idB) {
    const lo = idA < idB ? idA : idB;
    const hi = idA < idB ? idB : idA;
    const key = lo * 1048576 + hi;
    const nextAllowed = hitCooldowns.get(key);
    if (nextAllowed != null && simTime < nextAllowed) return false;
    hitCooldowns.set(key, simTime + HIT_DAMAGE_COOLDOWN);
    return true;
  }
  function touching(c, sims, mtvOut) {
    const sh = SHAPES[c.shape];
    for (let i = 0; i < sims.length; i++) {
      const s = sims[i];
      if (!s || !s.pos) continue;
      const dx = s.pos.x - c.x, dz = s.pos.z - c.z;
      if (dx * dx + dz * dz > 144) continue;
      const sp = s.spec || { halfWidth: 0.9, halfLength: 2.2 };
      if (obbOverlapMTV(s.pos.x, s.pos.z, sp.halfWidth, sp.halfLength, s.yaw || 0, c.x, c.z, sh.hx, sh.hz, c.yaw, 0.6, mtvOut)) {
        return s;
      }
    }
    return null;
  }

  function compareTrafficCars(a, b) {
    return (a.edgeId - b.edgeId) || (a.dir - b.dir) || (a.laneIndex - b.laneIndex) || (b.s - a.s);
  }
  const simsScratch = [];
  const carsOutScratch = [];
  const carsOutPool = [];
  let frameCount = 0;
  const SLOPE_FULL_DIST_SQ = 160 * 160;

  /**
   * walkers: people in the road ({x, z}); viewDir: optional camera forward {x, z, frustum?};
   * worldEvents: optional { frustum?, horn?, siren?, crash? }
   */
  function update(px, pz, dt, playerSim, otherSims, walkers, viewDir, worldEvents) {
    frameCount++;
    simTime += dt;
    lastDt = dt > 0 ? dt : 1 / 60;

    // Feed optional worldEvents into the acoustic/event bus
    _lastFocusX = px;
    _lastFocusZ = pz;
    _activeNpcBubbles = (worldEvents && worldEvents.npcBubbles) || opts.npcBubbles || null;
    let frustum = (viewDir && viewDir.frustum) ? viewDir.frustum : null;
    if (worldEvents) {
      if (worldEvents.frustum) frustum = worldEvents.frustum;
      if (worldEvents.horn) notifyHorn(worldEvents.horn.x, worldEvents.horn.z, worldEvents.horn.dirX || 0, worldEvents.horn.dirZ || 0);
      if (worldEvents.siren) notifySiren(worldEvents.siren.x, worldEvents.siren.z);
      if (worldEvents.crash) notifyCrash(worldEvents.crash.x, worldEvents.crash.z);
    }

    let vx = 0, vz = 0;
    if (viewDir && (viewDir.x || viewDir.z)) {
      const vl = hypot2(viewDir.x, viewDir.z) || 1;
      vx = viewDir.x / vl;
      vz = viewDir.z / vl;
    } else if (playerSim) {
      vx = -Math.sin(playerSim.yaw || 0);
      vz = -Math.cos(playerSim.yaw || 0);
    }

    // Build obstacles list BEFORE trySpawn so PROP-040 spawn clearance checks current obstacles
    simsScratch.length = 0;
    if (playerSim) simsScratch.push(playerSim);
    if (otherSims) {
      for (let i = 0; i < otherSims.length; i++) if (otherSims[i]) simsScratch.push(otherSims[i]);
    }
    obstacles.length = 0;
    for (let i = 0; i < simsScratch.length; i++) {
      const s = simsScratch[i];
      if (s && s.pos) {
        const r = s.spec && s.spec.halfLength ? s.spec.halfLength : 2.3;
        const svx = s.vel ? s.vel.x : 0, svz = s.vel ? s.vel.z : 0;
        pushObstacle(s.pos.x, s.pos.z, r, 2.4, svx, svz, false, false, s === playerSim);
      }
    }
    if (walkers) {
      for (let i = 0; i < walkers.length; i++) {
        const w = walkers[i];
        if (w) pushObstacle(w.x, w.z, w.prone ? 4.0 : 1.15, w.prone ? 2.2 : 1.9, 0, 0, true, !!w.prone);
      }
    }
    if (S) {
      const pcx = Math.floor(px / lotSize), pcz = Math.floor(pz / lotSize);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const ch = S.chunk(pcx + ox, pcz + oz);
          if (!ch || !ch.parked) continue;
          for (let i = 0; i < ch.parked.length; i++) {
            const pk = ch.parked[i];
            const dx = pk.x - px, dz = pk.z - pz;
            if (dx * dx + dz * dz > 160 * 160) continue;
            pushObstacle(pk.x, pk.z, 2.3, 1.45, 0, 0, false);
          }
        }
      }
    }

    refreshCandidates(px, pz);
    if (!(hypot2(px - lastX, pz - lastZ) < 150)) fillLeft = 20;
    lastX = px; lastZ = pz;
    const filling = fillLeft > 0;
    if (filling) fillLeft--;
    const want = Math.min(opts.count, Math.round((candLen * 2) / LANE_SPACING));
    for (let k = 0; k < (filling ? 12 : 4) && cars.length < want; k++) trySpawn(px, pz, vx, vz, filling, frustum);

    // leaders first so followers see where they are now + rebuild O(1) spatial hash & edge-lane buckets (A19)
    cars.sort(compareTrafficCars);
    rebuildSpatialIndices();
    const invDt = 1 / Math.max(dt, 1e-4);
    const slopeAlpha = Math.min(1, dt * 8);
    const suspAlpha = Math.min(1, dt * 10);
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      advance(c, dt);
      place(c);
      // A16 / P28: Keep spatial hash & edge-lane buckets fresh every step so later cars never see stale cells
      updateCarSpatialCell(c);
      const cdx = c.x - px, cdz = c.z - pz;
      if (cdx * cdx + cdz * cdz <= SLOPE_FULL_DIST_SQ || ((frameCount + c.id) & 3) === 0) {
        sampleSlope(c, _slopeRes);
        c.gy = _slopeRes.gy;
        c.pitch += (_slopeRes.pitch - c.pitch) * slopeAlpha;
        c.roll += (_slopeRes.roll - c.roll) * slopeAlpha;
      } else {
        c.gy = H(c.x, c.z);
      }
      const yawRate = wrapAngle(c.yaw - c.prevYaw) * invDt;
      const targetSteer = clamp(yawRate * 0.45, -0.55, 0.55);
      c.steerAngle += (targetSteer - c.steerAngle) * Math.min(1, dt * 10);
      c.braking = (c.acc < -1.5) || (c.speed < c.prevSpeed - 1.5 * dt) || c.speed < 0.45 || c.stop > 0 || c.postCrashState === 'STOPPED_HAZARD';
      if (c.acc < -4.0 || c.stop > 0) c.hardBraking = true;

      // PROP-054: Dynamic suspension pitch (brake dive / accel squat) & roll (cornering lean)
      const longAcc = clamp(c.acc, -12, 6);
      const latAcc = clamp(c.speed * yawRate, -10, 10);
      const targetSuspPitch = clamp(-longAcc * 0.0085, -0.065, 0.085);
      const targetSuspRoll = clamp(latAcc * 0.011, -0.085, 0.085);
      c.suspPitch += (targetSuspPitch - c.suspPitch) * suspAlpha;
      c.suspRoll += (targetSuspRoll - c.suspRoll) * suspAlpha;
    }

    // A15 / P27: Traffic-vs-traffic MTV overlap separation (prevents intersection stacking & ghosting)
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      const cSh = SHAPES[c.shape];
      const cx0 = Math.floor(c.x / SPATIAL_CELL), cz0 = Math.floor(c.z / SPATIAL_CELL);
      for (let ox = -1; ox <= 1; ox++) {
        for (let oz = -1; oz <= 1; oz++) {
          const cell = spatialGrid.get(cellKey(cx0 + ox, cz0 + oz));
          if (!cell) continue;
          for (let j = 0; j < cell.length; j++) {
            const o = cell[j];
            if (o.id <= c.id) continue;
            const dx = o.x - c.x, dz = o.z - c.z;
            if (dx * dx + dz * dz > 36) continue;
            const oSh = SHAPES[o.shape];
            if (obbOverlapMTV(c.x, c.z, cSh.hx, cSh.hz, c.yaw, o.x, o.z, oSh.hx, oSh.hz, o.yaw, 0, _mtvScratch) && _mtvScratch.depth > 0.01) {
              const halfSep = _mtvScratch.depth * 0.52;
              const nx = _mtvScratch.nx, nz = _mtvScratch.nz;
              c.x -= nx * halfSep; c.z -= nz * halfSep;
              o.x += nx * halfSep; o.z += nz * halfSep;
              const cFx = -Math.sin(c.yaw), cFz = -Math.cos(c.yaw);
              const oFx = -Math.sin(o.yaw), oFz = -Math.cos(o.yaw);
              if (!c.turning) {
                c.s = Math.max(0, c.s - (nx * cFx + nz * cFz) * halfSep);
              }
              if (!o.turning) {
                o.s = Math.max(0, o.s + (nx * oFx + nz * oFz) * halfSep);
              }
              if (cFx * nx + cFz * nz > 0.25) c.speed = Math.min(c.speed, o.speed * 0.5);
              if (oFx * (-nx) + oFz * (-nz) > 0.25) o.speed = Math.min(o.speed, c.speed * 0.5);
              c._dirtyCell = true;
              o._dirtyCell = true;
            }
          }
        }
      }
    }
    // C04: Deferred spatial cell refresh after MTV loop so swapPopItem never skips colliding cars
    for (let i = 0; i < cars.length; i++) {
      const c = cars[i];
      if (c._dirtyCell) {
        c._dirtyCell = false;
        updateCarSpatialCell(c);
      }
    }

    // Periodically prune expired pair cooldowns (every 128 frames)
    if ((frameCount & 127) === 0 && hitCooldowns.size > 0) {
      hitCooldowns.forEach((exp, key) => {
        if (exp <= simTime) hitCooldowns.delete(key);
      });
    }

    for (let i = cars.length - 1; i >= 0; i--) {
      const c = cars[i];
      if (hypot2(c.x - px, c.z - pz) > DESPAWN) {
        releaseNodeQuadrants(c);
        removeCarFromSpatial(c);
        cars.splice(i, 1);
        continue;
      }
      const hitter = touching(c, simsScratch, _mtvScratch);
      if (hitter) {
        const cFx = -Math.sin(c.yaw), cFz = -Math.cos(c.yaw);
        const hvx = hitter.vel ? hitter.vel.x : 0;
        const hvz = hitter.vel ? hitter.vel.z : 0;
        const relSpd = hypot2(hvx - cFx * c.speed, hvz - cFz * c.speed);
        const impactSeverity = clamp(relSpd / 18.0, 0.1, 1.0);
        const suggestedPostState = impactSeverity > 0.45 ? 'STOPPED_HAZARD' : (impactSeverity > 0.2 ? 'REJOIN_TRAFFIC' : 'FLEE_PANIC');
        // A13 + A15: Low-severity glancing impacts (< 3.96 m/s) always separate via MTV and gate damage by 0.35s cooldown
        const isGlancing = impactSeverity < 0.22;
        const ok = isGlancing ? false : opts.onPromote({
          x: c.x, z: c.z, yaw: c.yaw, pitch: c.pitch, roll: c.roll,
          speed: c.speed, specKey: resolveNearSpecKey(c.shape), color: c.color,
          shape: c.shape, archetype: SHAPES[c.shape].name,
          postCrashState: suggestedPostState, impactSeverity, police: !!c.police,
        });
        if (ok) {
          notifyCrash(c.x, c.z);
          releaseNodeQuadrants(c);
          removeCarFromSpatial(c);
          cars.splice(i, 1);
        } else {
          // A15 / P27: Always apply Minimum Translation Vector (MTV) separation on any physical overlap regardless of speed
          if (_mtvScratch.depth > 0.001) {
            const nx = _mtvScratch.nx, nz = _mtvScratch.nz;
            const sep = _mtvScratch.depth + 0.02;
            const pushHitter = sep * 0.55;
            const pushCar = sep * 0.45;
            if (hitter.pos) {
              hitter.pos.x -= nx * pushHitter;
              hitter.pos.z -= nz * pushHitter;
            }
            if (hitter.vel) {
              const rvx = hitter.vel.x - cFx * c.speed;
              const rvz = hitter.vel.z - cFz * c.speed;
              const vn = rvx * nx + rvz * nz;
              if (vn > 0) {
                const impulse = vn * 1.15;
                hitter.vel.x -= nx * impulse;
                hitter.vel.z -= nz * impulse;
              }
            }
            c.x += nx * pushCar;
            c.z += nz * pushCar;
            if (!c.turning) {
              const cRx = -cFz, cRz = cFx;
              const eSep = edges[c.edgeId];
              const maxLatPush = eSep ? Math.max(0.4, (eSep.width || 10) * 0.5 - SHAPES[c.shape].hx) : 1.5;
              c.pullOverOffset = clamp(c.pullOverOffset + (nx * cRx + nz * cRz) * pushCar, -maxLatPush, maxLatPush);
              c.s = Math.max(0, c.s + (nx * cFx + nz * cFz) * pushCar);
            }
            updateCarSpatialCell(c);
          }
          // A15 / P27: Gate impact damage & post-crash triggers behind per-pair 0.35 s cooldown (no 60 Hz damage spam)
          const hitterKey = (hitter === playerSim) ? 0 : (hitter.id != null ? (hitter.id + 100000) : (simsScratch.indexOf(hitter) + 200000));
          if (canApplyPairDamage(c.id, hitterKey)) {
            c.damageLevel = Math.min(1.0, c.damageLevel + impactSeverity * 0.65);
            const eHit = edges[c.edgeId];
            const maxPull = eHit ? Math.max(0, (eHit.width || 10) * 0.5 - laneOffset(eHit, c.laneIndex) - SHAPES[c.shape].hx - 0.35) : 0.8;
            if (suggestedPostState === 'FLEE_PANIC' && c.damageLevel < 0.35) {
              c.postCrashState = 'FLEE_PANIC';
              c.crashTimer = 4.0;
              c.hazardOn = false;
              c.hornBoostTimer = Math.max(c.hornBoostTimer, 2.0);
            } else if (suggestedPostState === 'REJOIN_TRAFFIC' && c.damageLevel < 0.50) {
              c.postCrashState = 'REJOIN_TRAFFIC';
              c.crashTimer = 4.5;
              c.hazardOn = true;
              c.pullOverTarget = Math.min(1.2, maxPull);
              c.pullOverTimer = 3.0;
            } else {
              c.speed = 0;
              c.braking = true;
              c.hazardOn = true;
              c.pullOverTarget = Math.min(1.5, maxPull);
              c.postCrashState = 'STOPPED_HAZARD';
              c.crashTimer = c.damageLevel >= 0.45 ? 14.0 : 5.5;
            }
            notifyCrash(c.x, c.z);
            if (hitter === playerSim && !(c.driverBubbleCooldown > 0)) {
              c.driverBubbleCooldown = 6.5;
              if (!(c.hornCooldown > 0)) {
                c.hornCooldown = 3.5;
                _hornScratch.x = c.x; _hornScratch.z = c.z;
                _hornPending = true;
              }
              emitDriverBubble(c, 'driver_rearend', 2.8);
            }
          }
        }
      }
    }
    pickNear(px, pz);
    render();
  }

  function resolveArchetypeShapeIndex(specKey, archetypeHint, sim) {
    const hint = archetypeHint
      || (sim && sim.archetype)
      || (sim && sim.visuals && sim.visuals.userData && sim.visuals.userData._trafficArchetype)
      || null;
    if (hint) {
      const h = String(hint).toLowerCase();
      if (h === 'van' || h === 'van92') return 2;
      if (h === 'pickup' || h === 'pickup4x4') return 3;
      if (h === 'hatch' || h === 'rally96') return 1;
      if (h === 'sedan' || h === 'sedan90') return 0;
    }
    if (sim && Number.isInteger(sim._trafficShape) && sim._trafficShape >= 0 && sim._trafficShape < SHAPES.length) {
      return sim._trafficShape;
    }
    if (specKey === 'van92' || specKey === 'van') return 2;
    if (specKey === 'pickup4x4' || specKey === 'pickup') return 3;
    if (specKey === 'rally96' || specKey === 'hatch') return 1;
    for (let i = 0; i < SHAPES.length; i++) {
      if (SHAPES[i].specKey === specKey) return i;
    }
    return 0;
  }

  // A14 / A18: Clean demotion of a recovered promoted physics car back into ambient kinematic traffic (preserving archetype)
  function reabsorbPromotedCar(sim, colorHex, archetypeHint, asPolice) {
    if (!sim || !sim.pos) return false;
    let evict = null;
    if (cars.length >= opts.count) {
      // a police car going back on patrol takes the place of the civilian car furthest from the player
      if (!asPolice) return false;
      let far = -1, farD2 = -1;
      for (let i = 0; i < cars.length; i++) {
        if (cars[i].police) continue;
        const dx = cars[i].x - _lastFocusX, dz = cars[i].z - _lastFocusZ;
        const d2 = dx * dx + dz * dz;
        if (d2 > farD2) { farD2 = d2; far = i; }
      }
      if (far < 0 || farD2 < 120 * 120) return false;
      evict = cars[far];
    }
    const sx = sim.pos.x, sz = sim.pos.z;
    const sFx = -Math.sin(sim.yaw || 0), sFz = -Math.cos(sim.yaw || 0);

    let bestEdge = null, bestS = 0, bestDir = 1, bestD2 = 22 * 22;
    for (let ei = 0; ei < edges.length; ei++) {
      const e = edges[ei];
      if (!e || e.kind === 'dirt' || !e.pts || e.pts.length < 2) continue;
      const cum = lengths[ei];
      const L = cum[cum.length - 1];
      for (let i = 1; i < e.pts.length; i++) {
        const a = e.pts[i - 1], b = e.pts[i];
        const dx = b.x - a.x, dz = b.z - a.z;
        const segLenSq = dx * dx + dz * dz || 1;
        const t = clamp(((sx - a.x) * dx + (sz - a.z) * dz) / segLenSq, 0, 1);
        const px = a.x + dx * t, pz = a.z + dz * t;
        const d2 = (px - sx) * (px - sx) + (pz - sz) * (pz - sz);
        if (d2 < bestD2) {
          bestD2 = d2;
          bestEdge = e;
          const segLen = Math.sqrt(segLenSq);
          const dot = (dx / segLen) * sFx + (dz / segLen) * sFz;
          bestDir = dot >= 0 ? 1 : -1;
          const uAlong = cum[i - 1] + t * segLen;
          bestS = bestDir > 0 ? uAlong : (L - uAlong);
        }
      }
    }
    if (!bestEdge) return false;
    const lIdx = 0;
    if (hasLaneCarNear(bestEdge.id, bestDir, lIdx, bestS, GAP)) return false;

    const specKey = (sim.spec && sim.spec.key) || sim.specKey || 'sedan90';
    const shapeIdx = asPolice ? 0 : resolveArchetypeShapeIndex(specKey, archetypeHint, sim);
    const lOff = laneOffset(bestEdge, lIdx);
    const spd = sim.vel ? hypot2(sim.vel.x, sim.vel.z) : 4.0;
    const c = {
      id: nextId++, edgeId: bestEdge.id, dir: bestDir,
      laneIndex: lIdx, prevLaneIndex: lIdx, laneBlend: 1, laneOffsetCur: lOff,
      laneChangeCooldown: 2.0, s: bestS, speed: clamp(spd, 0, SPEED[bestEdge.kind]), prevSpeed: spd, acc: 0, stop: 0,
      waitTimer: 0, stuckTimer: 0, blockedTimer: 0, waited: false, hasPausedAtStop: false, committedSig: false, turnSignal: 0,
      bypassActive: false, bypassOffset: 0, bypassTarget: 0, bypassEndS: 0,
      pullOverOffset: 0, pullOverTarget: 0, pullOverTimer: 0,
      latVel: 0, flashTimer: 0, hornBoostTimer: 0,
      postCrashState: 'REJOIN_TRAFFIC', crashTimer: 3.0, damageLevel: 0,
      reservedNode: -1, reservedMask: 0,
      x: sx, z: sz, gy: sim.pos.y || 0, yaw: sim.yaw || 0, prevYaw: sim.yaw || 0, pitch: sim.pitch || 0, roll: sim.roll || 0,
      suspPitch: 0, suspRoll: 0,
      steerAngle: 0, wheelSpin: 0, braking: false, hardBraking: false, hazardOn: false, hornCooldown: 0, playerBlockedTimer: 0, driverBubbleCooldown: 0,
      shape: shapeIdx, color: Number.isFinite(colorHex) ? colorHex : COLORS[nextId % COLORS.length],
      turning: false, turnT: 0, turnLen: 1, turnNode: -1, turnIsStraight: false,
      p0x: 0, p0z: 0, p1x: 0, p1z: 0, p2x: 0, p2z: 0,
      nextEdgeId: bestEdge.id, nextDir: bestDir, nextLane: lIdx, nextS: bestS,
      plannedNextEdgeId: -1, plannedNextDir: 1, plannedNextLane: 0,
      _cellKey: -1, _laneKey: -1, _prevLaneKey: -1,
    };
    place(c);
    sampleSlope(c, _slopeRes);
    c.gy = _slopeRes.gy;
    c.pitch = _slopeRes.pitch;
    c.roll = _slopeRes.roll;
    if (asPolice) { c.police = true; c.color = POLICE_PAINT; }
    if (evict) {
      const ei = cars.indexOf(evict);
      if (ei >= 0) { releaseNodeQuadrants(evict); removeCarFromSpatial(evict); cars.splice(ei, 1); }
    }
    cars.push(c);
    updateCarSpatialCell(c);
    return true;
  }

  // A20 / B11: FLIR thermal vision support for ambient traffic (instanced meshes + near-LOD pool)
  function setThermalVision(on) {
    _thermalOn = !!on;
    for (let s = 0; s < pool.length; s++) {
      const list = pool[s];
      for (let i = 0; i < list.length; i++) {
        if (list[i].vis && typeof list[i].vis.setThermalVision === 'function') {
          list[i].vis.setThermalVision(_thermalOn);
        }
      }
    }
    if (meshes && meshes[0] && meshes[0].material) {
      const m = meshes[0].material;
      if (m.emissive && typeof m.emissive.setHex === 'function') {
        m.emissive.setHex(_thermalOn ? 0xff9224 : 0x000000);
        m.emissiveIntensity = _thermalOn ? 0.95 : 0.0;
      }
    }
  }

  function consumeCarById(id) {
    let idx = -1;
    for (let i = 0; i < cars.length; i++) {
      if (cars[i].id === id) { idx = i; break; }
    }
    if (idx < 0) return { ok: false };
    const c = cars[idx];
    const specKey = resolveNearSpecKey(c.shape);
    const out = {
      ok: true,
      id: c.id,
      specKey,
      archetype: SHAPES[c.shape].name,
      shape: c.shape,
      color: c.color,
      police: !!c.police,
      x: c.x,
      y: Number.isFinite(c.gy) ? c.gy : 0,
      z: c.z,
      yaw: c.yaw,
      speed: c.speed,
    };
    releaseNodeQuadrants(c);
    removeCarFromSpatial(c);
    cars.splice(idx, 1);
    nearSet.delete(c);
    prevNearSet.delete(c);
    const shapePool = pool[c.shape];
    if (shapePool) {
      for (let i = 0; i < shapePool.length; i++) {
        const p = shapePool[i];
        if (p.car === c) {
          p.car = null;
          if (p.vis && p.vis.root) p.vis.root.visible = false;
          if (p.vis && p.vis.shadow) p.vis.shadow.visible = false;
          if (p.driver) p.driver.visible = false;
          if (p.midCabin) p.midCabin.visible = false;
          if (p.vis && typeof p.vis.setCastShadow === 'function') p.vis.setCastShadow(false);
        }
      }
    }
    render();
    return out;
  }

  return {
    notifyViolence,
    update,
    setHeadlights,
    setThermalVision,
    reabsorbPromotedCar,
    consumeCarById,
    queryForwardHazards,
    notifyHorn,
    notifySiren,
    notifyCrash,
    getSimTime: () => simTime,
    consumeHorn() {
      if (!_hornPending) return null;
      _hornPending = false;
      return _hornScratch;
    },
    cars() {
      carsOutScratch.length = cars.length;
      for (let i = 0; i < cars.length; i++) {
        const c = cars[i];
        const sh = SHAPES[c.shape];
        let o = carsOutPool[i];
        if (!o) {
          o = { id: 0, x: 0, z: 0, yaw: 0, pitch: 0, roll: 0, speed: 0, edgeId: 0, dir: 0, laneIndex: 0, s: 0, hx: 0, hz: 0, specKey: 'sedan90', archetype: 'sedan', color: 0xffffff, hazardOn: false, postCrashState: 'NORMAL', turning: false, police: false };
          carsOutPool[i] = o;
        }
        o.id = c.id; o.x = c.x; o.z = c.z; o.yaw = c.yaw; o.pitch = c.pitch; o.roll = c.roll;
        o.speed = c.speed; o.edgeId = c.edgeId; o.dir = c.dir; o.laneIndex = c.laneIndex;
        o.s = c.s; o.hx = sh.hx; o.hz = sh.hz;
        o.specKey = resolveNearSpecKey(c.shape); o.archetype = sh.name; o.color = c.color; o.police = !!c.police;
        o.hazardOn = !!c.hazardOn; o.postCrashState = c.postCrashState;
        o.turning = !!c.turning;
        carsOutScratch[i] = o;
      }
      return carsOutScratch;
    },
    dispose() {
      for (let i = 0; i < cars.length; i++) releaseNodeQuadrants(cars[i]);
      nodeReservations.clear();
      hitCooldowns.clear();
      spatialGrid.clear();
      edgeLaneBuckets.clear();
      cars.length = 0;
      carsOutScratch.length = 0;
      nearSet.clear();
      prevNearSet.clear();
      if (meshes) {
        const mat = meshes[0] && meshes[0].material;
        for (const m of meshes) {
          if (scene) scene.remove(m);
          if (m.geometry) m.geometry.dispose();
          if (typeof m.dispose === 'function') m.dispose();
        }
        if (mat) {
          if (mat.map && typeof mat.map.dispose === 'function') {
            if (mat.map === _trafficAtlasTex) _trafficAtlasTex = null;
            mat.map.dispose();
          }
          if (typeof mat.dispose === 'function') mat.dispose();
        }
      }
      if (lightsMesh) {
        if (scene) scene.remove(lightsMesh);
        if (lightsMesh.geometry) lightsMesh.geometry.dispose();
        if (typeof lightsMesh.dispose === 'function') lightsMesh.dispose();
        if (lightsMat && typeof lightsMat.dispose === 'function') lightsMat.dispose();
        lightsMesh = null;
        lightsMat = null;
      }
      for (const pair of [[wheelsMesh, wheelMat], [brakeMesh, brakeMat], [shadowMesh, shadowMat]]) {
        const im = pair[0], imMat = pair[1];
        if (!im) continue;
        if (scene) scene.remove(im);
        if (im.geometry) im.geometry.dispose();
        if (typeof im.dispose === 'function') im.dispose();
        if (imMat && typeof imMat.dispose === 'function') imMat.dispose();
      }
      wheelsMesh = null; wheelMat = null; brakeMesh = null; brakeMat = null; shadowMesh = null; shadowMat = null;
      for (const list of pool) {
        for (const p of list) {
          if (scene && p.vis && p.vis.root) scene.remove(p.vis.root);
          if (p.vis && typeof p.vis.dispose === 'function') p.vis.dispose();
          else if (p.vis && p.vis.root) p.vis.root.traverse((o) => { if (o.geometry && !(o.geometry.userData && o.geometry.userData.shared)) o.geometry.dispose(); });
        }
      }
      for (const list of pool) list.length = 0;
      meshes = null;
    },
  };
}
