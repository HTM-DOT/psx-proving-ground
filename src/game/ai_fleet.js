import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, hypot2 } from '../shared/math.js';
import { getLaneOffset } from '../world/open/roads.js';

(function () {
  'use strict';

  const ROAD_PRIORITY = { highway: 4, ring: 3, avenue: 2, rural: 2, street: 1, dirt: 0 };

  function wrapAngle(a) {
    let r = a;
    while (r > Math.PI) r -= Math.PI * 2;
    while (r < -Math.PI) r += Math.PI * 2;
    return r;
  }

  function pointToEdgeDistSq(edge, x, z) {
    const pts = edge.pts;
    let best = Infinity;
    for (let i = 1; i < pts.length; i++) {
      const a = pts[i - 1], b = pts[i];
      const dx = b.x - a.x, dz = b.z - a.z;
      const lenSq = dx * dx + dz * dz || 1;
      const t = clamp(((x - a.x) * dx + (z - a.z) * dz) / lenSq, 0, 1);
      const px = a.x + dx * t - x, pz = a.z + dz * t - z;
      const d2 = px * px + pz * pz;
      if (d2 < best) best = d2;
    }
    return best;
  }

  function findNearestRoadEdge(entry, track, x, z) {
    const edges = track && track.region && track.region.roads && track.region.roads.edges;
    if (!Array.isArray(edges) || edges.length === 0) return null;
    const nowSec = (typeof performance !== 'undefined' && performance.now)
      ? (performance.now() * 0.001)
      : (Date.now() * 0.001);
    if (entry && entry._edgeCacheTrack === track && entry._edgeCacheAt !== undefined &&
        (nowSec - entry._edgeCacheAt) < 0.25) {
      const cdx = x - entry._edgeCacheX;
      const cdz = z - entry._edgeCacheZ;
      if (cdx * cdx + cdz * cdz < 144) {
        return entry._edgeCacheVal;
      }
    }
    // Fast O(1) cache check on the vehicle's last matched edge
    if (entry && entry._lastEdge && entry._lastEdge.pts && entry._lastEdge.pts.length >= 2) {
      const hw = (entry._lastEdge.width || 10) * 0.5 + 4;
      if (pointToEdgeDistSq(entry._lastEdge, x, z) <= hw * hw) {
        entry._edgeCacheVal = entry._lastEdge;
        entry._edgeCacheAt = nowSec;
        entry._edgeCacheTrack = track;
        entry._edgeCacheX = x;
        entry._edgeCacheZ = z;
        return entry._lastEdge;
      }
    }
    let bestEdge = null, bestD2 = 35 * 35;
    for (let i = 0; i < edges.length; i++) {
      const e = edges[i];
      if (!e || e.kind === 'dirt' || !e.pts || e.pts.length < 2) continue;
      // Quick endpoint proximity reject before full segment distance
      const p0 = e.pts[0], pN = e.pts[e.pts.length - 1];
      const mx = (p0.x + pN.x) * 0.5, mz = (p0.z + pN.z) * 0.5;
      const span = hypot2(pN.x - p0.x, pN.z - p0.z) * 0.5 + 45;
      if (Math.abs(x - mx) > span || Math.abs(z - mz) > span) continue;
      const d2 = pointToEdgeDistSq(e, x, z);
      if (d2 < bestD2) {
        bestD2 = d2;
        bestEdge = e;
      }
    }
    if (entry) {
      if (bestEdge) entry._lastEdge = bestEdge;
      entry._edgeCacheVal = bestEdge;
      entry._edgeCacheAt = nowSec;
      entry._edgeCacheTrack = track;
      entry._edgeCacheX = x;
      entry._edgeCacheZ = z;
    }
    return bestEdge;
  }

  /** A15: Consume canonical getLaneOffset(edgeKind, roadWidth, laneIndex) from roads.js. */
  function computeAdaptiveLaneOffset(entry, track, x, z) {
    const edge = findNearestRoadEdge(entry, track, x, z);
    if (!edge || !Number.isFinite(edge.width) || edge.width <= 0) {
      return entry.rightLaneOff || 2.6;
    }
    const halfW = edge.width * 0.5;
    const vehHalfW = (entry.sim && entry.sim.spec && entry.sim.spec.halfWidth) ? entry.sim.spec.halfWidth : 0.95;
    const maxSafe = Math.max(1.2, halfW - vehHalfW - 0.45);
    const canonical = getLaneOffset(edge.kind, edge.width, entry.lanePref === 1 ? 1 : 0);
    return clamp(canonical, 1.2, maxSafe);
  }

  /**
   * PROP-043: Convert a raw road waypoint polyline into a smooth right-hand-lane polyline with
   * quadratic Bézier corner splines at junctions so AI vehicles never cut curbs on 90-degree turns.
   */
  function buildSmoothLanePath(rawPath, entry, track) {
    if (!Array.isArray(rawPath) || rawPath.length < 2) return rawPath || [];
    const hasRoadGraph = track && typeof track.buildRoadPath === 'function';
    if (!hasRoadGraph) return rawPath;

    const out = [];
    const n = rawPath.length;
    for (let i = 0; i < n; i++) {
      const wp = rawPath[i];
      if (i === 0 || i === n - 1) {
        const other = i === 0 ? rawPath[1] : rawPath[n - 2];
        const dx = i === 0 ? (other.x - wp.x) : (wp.x - other.x);
        const dz = i === 0 ? (other.z - wp.z) : (wp.z - other.z);
        const L = hypot2(dx, dz) || 1;
        const rOff = computeAdaptiveLaneOffset(entry, track, wp.x, wp.z);
        out.push({ x: wp.x - (dz / L) * rOff, z: wp.z + (dx / L) * rOff });
        continue;
      }

      const prev = rawPath[i - 1];
      const next = rawPath[i + 1];
      const inDx = wp.x - prev.x, inDz = wp.z - prev.z;
      const outDx = next.x - wp.x, outDz = next.z - wp.z;
      const inL = hypot2(inDx, inDz) || 1;
      const outL = hypot2(outDx, outDz) || 1;
      const t0x = inDx / inL, t0z = inDz / inL;
      const t1x = outDx / outL, t1z = outDz / outL;
      const dot = t0x * t1x + t0z * t1z;

      const rOffIn = computeAdaptiveLaneOffset(entry, track, wp.x - t0x * Math.min(4, inL * 0.3), wp.z - t0z * Math.min(4, inL * 0.3));
      const rOffOut = computeAdaptiveLaneOffset(entry, track, wp.x + t1x * Math.min(4, outL * 0.3), wp.z + t1z * Math.min(4, outL * 0.3));

      if (dot < 0.92 && inL > 4.0 && outL > 4.0) {
        // Sharp corner / junction: insert quadratic Bézier spline from incoming lane to outgoing lane
        const backDist = Math.min(6.5, inL * 0.35);
        const fwdDist = Math.min(6.5, outL * 0.35);
        const p0x = wp.x - t0x * backDist - t0z * rOffIn;
        const p0z = wp.z - t0z * backDist + t0x * rOffIn;
        const p2x = wp.x + t1x * fwdDist - t1z * rOffOut;
        const p2z = wp.z + t1z * fwdDist + t1x * rOffOut;

        // Tangent intersection control point clamped inside junction footprint
        let p1x = (p0x + p2x) * 0.5, p1z = (p0z + p2z) * 0.5;
        const det = t0x * t1z - t0z * t1x;
        if (Math.abs(det) > 0.15) {
          const alpha = ((p2x - p0x) * t1z - (p2z - p0z) * t1x) / det;
          if (alpha > 0.5 && alpha < 10.0) {
            p1x = p0x + t0x * alpha;
            p1z = p0z + t0z * alpha;
          }
        }
        const d1 = hypot2(p1x - wp.x, p1z - wp.z);
        if (d1 > 7.5) {
          const k = 7.5 / d1;
          p1x = wp.x + (p1x - wp.x) * k;
          p1z = wp.z + (p1z - wp.z) * k;
        }

        const SUBS = 4;
        for (let s = 0; s <= SUBS; s++) {
          const u = s / SUBS;
          const om = 1 - u;
          out.push({
            x: om * om * p0x + 2 * om * u * p1x + u * u * p2x,
            z: om * om * p0z + 2 * om * u * p1z + u * u * p2z,
          });
        }
      } else {
        // Gentle bend or straight segment: averaged tangent offset
        const avgX = t0x + t1x, avgZ = t0z + t1z;
        const avgL = hypot2(avgX, avgZ) || 1;
        const rOff = 0.5 * (rOffIn + rOffOut);
        out.push({ x: wp.x - (avgZ / avgL) * rOff, z: wp.z + (avgX / avgL) * rOff });
      }
    }
    return out;
  }

  function getSpawnForIndex(track, idx) {
    if (track && track.spawns && Array.isArray(track.spawns.aiSpawns) && track.spawns.aiSpawns.length > 0) {
      const len = track.spawns.aiSpawns.length;
      const baseSp = track.spawns.aiSpawns[idx % len];
      const row = Math.floor(idx / len);
      if (row === 0) return baseSp;
      const yaw = baseSp.yaw != null ? baseSp.yaw : Math.PI;
      const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
      const rx = -fz, rz = fx;
      const back = row * 9.0;
      const lat = (row % 2 === 1 ? 1 : -1) * 3.4;
      const sx = baseSp.x - fx * back + rx * lat;
      const sz = baseSp.z - fz * back + rz * lat;
      const sy = (track && typeof track.getGroundInfo === 'function')
        ? (track.getGroundInfo(sx, sz).height + 0.7)
        : (baseSp.y || 0.75);
      return { x: sx, y: sy, z: sz, yaw };
    }
    const base = (track && track.spawns && (track.spawns.targetParked || track.spawns.target))
      ? (track.spawns.targetParked || track.spawns.target)
      : { x: 0, y: 0.75, z: -28, yaw: Math.PI };
    const offsetX = idx === 0 ? 0 : ((idx % 2 === 1 ? 1 : -1) * Math.ceil(idx / 2) * 5.2);
    const offsetZ = -idx * 7.5;
    return {
      x: base.x + offsetX,
      y: base.y || 0.75,
      z: base.z + offsetZ,
      yaw: base.yaw != null ? base.yaw : Math.PI
    };
  }

  // Distinct AI fleet presets across the full vehicle roster (up to 8 active AI cars)
  const AI_PRESETS = [
    { specKey: 'coupeGT', paintOverride: 'crashTest', name: 'TARGET 01' },
    { specKey: 'rally96', paintOverride: null, name: 'AI RALLY' },
    { specKey: 'pickup4x4', paintOverride: null, name: 'AI 4X4' },
    { specKey: 'truckT65', paintOverride: null, name: 'AI CARGO' },
    { specKey: 'sedan90', paintOverride: null, name: 'AI SEDAN' },
    { specKey: 'bus88', paintOverride: null, name: 'AI TRANSIT' },
    { specKey: 'buggy04', paintOverride: null, name: 'AI BUGGY' },
    { specKey: 'monster99', paintOverride: null, name: 'AI MONSTER' }
  ];

  const AI_MODES = ['IDLE', 'TRAFFIC', 'CHASE', 'POLICE', 'DERBY'];

  /** Is a car-sized spot at (x, z) inside a wall, a building or another solid collider? */
  function spotBlocked(track, x, z, hw) {
    if (!track || typeof track.collidersNear !== 'function') return false;
    const cols = track.collidersNear(x, z);
    if (!cols || !cols.length) return false;
    for (let i = 0; i < cols.length; i++) {
      const col = cols[i];
      if (!col || !col.solid) continue;
      const dx = x - col.cx, dz = z - col.cz;
      const cy = Math.cos(col.yaw || 0), sy = Math.sin(col.yaw || 0);
      const lx = dx * cy - dz * sy, lz = dx * sy + dz * cy;
      if (Math.abs(lx) < (col.hx || 0.5) + hw && Math.abs(lz) < (col.hz || 0.5) + hw) return true;
    }
    return false;
  }

  /**
   * Distance along a ray (origin ox,oz; unit direction dx,dz) to a collider's rotated box grown by
   * `margin`, or -1 when it misses within maxT or the origin is already inside. Same local frame as
   * the vehicle physics (lx = x*cos - z*sin, lz = x*sin + z*cos).
   */
  function rayHitsCollider(ox, oz, dx, dz, maxT, col, margin) {
    const cy = col.cosYaw !== undefined ? col.cosYaw : Math.cos(col.yaw || 0);
    const sy = col.sinYaw !== undefined ? col.sinYaw : Math.sin(col.yaw || 0);
    const rx = ox - col.cx, rz = oz - col.cz;
    const lox = rx * cy - rz * sy, loz = rx * sy + rz * cy;
    const ldx = dx * cy - dz * sy, ldz = dx * sy + dz * cy;
    const hx = (col.hx || 0.5) + margin, hz = (col.hz || 0.5) + margin;
    if (Math.abs(lox) <= hx && Math.abs(loz) <= hz) return -1;
    let t0 = 0, t1 = maxT;
    if (Math.abs(ldx) < 1e-8) { if (Math.abs(lox) > hx) return -1; } else {
      let a = (-hx - lox) / ldx, b = (hx - lox) / ldx;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 > t1) return -1;
    }
    if (Math.abs(ldz) < 1e-8) { if (Math.abs(loz) > hz) return -1; } else {
      let a = (-hz - loz) / ldz, b = (hz - loz) / ldz;
      if (a > b) { const t = a; a = b; b = t; }
      if (a > t0) t0 = a;
      if (b < t1) t1 = b;
      if (t0 > t1) return -1;
    }
    return t0;
  }

  // Wanted rules, GTA-style. Every crime adds points; each 120 points is one more star.
  //  - A 911 call from a witness is one star, and the police start from where the crime happened.
  //  - Police only know where you are while a unit can see you; otherwise they search around the
  //    last place you were seen. Leave that search area and stay unseen for the escape time to lose
  //    every star at once. Inside the search area the timer runs at a third of the speed.
  const HEAT_PER_STAR = 120;
  function starsForPoints(pts) {
    if (!(pts > 0)) return 0;
    return Math.min(5, Math.floor(pts / HEAT_PER_STAR) + 1);
  }
  function evadeSecondsForStars(lvl) {
    return lvl <= 0 ? 0 : 10 + lvl * 4; // 14 s at one star .. 30 s at five
  }
  function searchRadiusForStars(lvl) {
    return lvl <= 0 ? 0 : 60 + lvl * 30; // 90 m .. 210 m around the last sighting
  }
  // What an officer on patrol notices: anything right next to the car, and further out only what
  // happens ahead of the windscreen (a 140 degree view, 60 m). Walls are checked separately.
  const PATROL_NEAR_SEE = 14, PATROL_FAR_SEE = 60, PATROL_HALF_FOV = 70 * Math.PI / 180;
  function patrolViewCovers(copX, copZ, copYaw, tx, tz) {
    const dx = tx - copX, dz = tz - copZ;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d <= PATROL_NEAR_SEE) return true;
    if (d > PATROL_FAR_SEE) return false;
    const fx = -Math.sin(copYaw || 0), fz = -Math.cos(copYaw || 0);
    return (dx * fx + dz * fz) / d >= Math.cos(PATROL_HALF_FOV);
  }
  // Police drive police cars: cruisers, with interceptors from three stars up.
  const POLICE_SPECS = ['sedan90', 'sedan90', 'coupeGT', 'sedan90', 'coupeGT'];

  // PROP-052: Pre-allocated scratch structs (zero allocations in 60 Hz AI hot path)
  const _routedScratch = { x: 0, z: 0 };
  const _navScratch = { steer: 0, err: 0, dist: 0, crossTrackErr: 0 };
  const _aiInputScratch = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };
  const _swerveScratch = { along: 0, signedLat: 0, steer: 0 };
  const _getAllSimsScratch = [];
  const _getAISimsScratch = [];

  function setInput(throttle, brake, steer, handbrake) {
    _aiInputScratch.throttle = throttle;
    _aiInputScratch.brake = brake;
    _aiInputScratch.steer = steer;
    _aiInputScratch.handbrake = handbrake;
    return _aiInputScratch;
  }

  // On maps with a road router (the open world), pursuers follow roads until they are close & LOS is clear.
  function routeTarget(entry, track, tx, tz) {
    entry.routed = false;
    if (!track || !track.routeToward) {
      _routedScratch.x = tx;
      _routedScratch.z = tz;
      return _routedScratch;
    }
    const laneOff = computeAdaptiveLaneOffset(entry, track, entry.sim.pos.x, entry.sim.pos.z);
    const goal = track.routeToward(entry, entry.sim.pos.x, entry.sim.pos.z, tx, tz, laneOff);
    entry.routed = goal.x !== tx || goal.z !== tz;
    _routedScratch.x = goal.x;
    _routedScratch.z = goal.z;
    return _routedScratch;
  }

  // While following roads, drive like a road: about 85 km/h, slower into a turn.
  function limitRoutedSpeed(entry, inp, speedMult) {
    if (!entry.routed) return inp;
    const sim = entry.sim;
    const spd = hypot2(sim.vel.x, sim.vel.z);
    const turn = Math.abs(inp.steer || 0);
    const mult = speedMult || 1.0;
    const cap = (turn > 0.5 ? 13 : turn > 0.25 ? 18 : 24) * mult;
    if (spd > cap) {
      inp.throttle = 0;
      inp.brake = Math.min(1, 0.3 + (spd - cap) * 0.08);
      inp.handbrake = 0;
    }
    return inp;
  }

  /**
   * PROP-042: Speed-dependent Stanley / PD steering controller with yaw-rate damping.
   * Engine forward vector is (-sin(yaw), 0, -cos(yaw)); positive steer turns right (-yaw, angVel.y < 0).
   * Damping term +kd * angVelY opposes yaw rate to eliminate high-speed fishtailing.
   */
  function computeSteerToward(sim, tx, tz, out, segPrevX, segPrevZ) {
    const res = out || _navScratch;
    const dx = tx - sim.pos.x;
    const dz = tz - sim.pos.z;
    const dist = hypot2(dx, dz);
    const desiredYaw = Math.atan2(-dx, -dz);
    const speed = sim.vel ? hypot2(sim.vel.x, sim.vel.z) : 0;
    const angVelY = (sim.angVel && Number.isFinite(sim.angVel.y)) ? sim.angVel.y : 0;

    let headingErr = wrapAngle(desiredYaw - sim.yaw);
    let crossTrackErr = 0;

    if (segPrevX !== undefined && segPrevZ !== undefined) {
      const sdx = tx - segPrevX, sdz = tz - segPrevZ;
      const segL = hypot2(sdx, sdz);
      if (segL > 0.25) {
        const segFx = sdx / segL, segFz = sdz / segL;
        const segYaw = Math.atan2(-segFx, -segFz);
        headingErr = wrapAngle(segYaw - sim.yaw);
        // Right vector of path segment is (-segFz, segFx); positive CTE means car is to the right of lane
        const rx = -segFz, rz = segFx;
        crossTrackErr = (sim.pos.x - segPrevX) * rx + (sim.pos.z - segPrevZ) * rz;
      }
    }

    const kStan = 1.65;
    const stanleyTerm = Math.atan2(kStan * crossTrackErr, speed + 1.5);
    const gain = clamp(1.38 - speed * 0.012, 0.78, 1.38);
    const kd = clamp(0.18 + speed * 0.004, 0.18, 0.34);

    // Positive steer turns right (-yaw, angVelY < 0); +kd * angVelY damps yaw oscillation cleanly
    res.steer = clamp(-(headingErr + stanleyTerm) * gain + kd * angVelY, -1, 1);
    res.err = headingErr;
    res.dist = dist;
    res.crossTrackErr = crossTrackErr;
    return res;
  }

  /**
   * PROP-82: Compute lateral swerve steering AWAY from a pedestrian ahead.
   * Engine forward is (-sin yaw, -cos yaw); positive steer turns right (-yaw), negative turns left (+yaw).
   * signedLat = dx * fz - dz * fx is > 0 when walker is on the LEFT, < 0 when on the RIGHT.
   * Therefore: walker on LEFT (signedLat >= 0) -> steer RIGHT (+0.45); walker on RIGHT (< 0) -> steer LEFT (-0.45).
   */
  function computePedestrianSwerveSteerInternal(sim, walker, baseSteer, out) {
    const fx = -Math.sin(sim.yaw || 0), fz = -Math.cos(sim.yaw || 0);
    const dx = walker.x - sim.pos.x, dz = walker.z - sim.pos.z;
    const along = dx * fx + dz * fz;
    const signedLat = dx * fz - dz * fx;
    const swerveDelta = signedLat >= 0 ? 0.45 : -0.45;
    out.along = along;
    out.signedLat = signedLat;
    out.steer = clamp((baseSteer || 0) + swerveDelta, -1, 1);
    return out;
  }

  function computePedestrianSwerveSteer(sim, walker, baseSteer = 0) {
    return computePedestrianSwerveSteerInternal(sim, walker, baseSteer, { along: 0, signedLat: 0, steer: 0 });
  }

  function makeRoadblockMat(opts) {
    const P = registry.PSXPipeline;
    if (P && typeof P.makePSXMaterial === 'function') return P.makePSXMaterial(opts);
    return new THREE.MeshLambertMaterial(opts);
  }

  /**
   * F05: Pooled PSX Roadblock + 6 m Metallic Spike Strip visual group.
   * Zero per-frame allocations; disposed cleanly on manager.dispose().
   */
  function buildRoadblockAndSpikeStrip() {
    const root = new THREE.Group();
    root.name = 'police-roadblock';
    const geos = [];
    const mats = [];

    const matNavy = makeRoadblockMat({ color: 0x162844 });
    const matWhite = makeRoadblockMat({ color: 0xe6ebf0 });
    const matHazard = makeRoadblockMat({ color: 0xe6b81c });
    const matSteel = makeRoadblockMat({ color: 0x2c3038 });
    const matCone = makeRoadblockMat({ color: 0xe85814 });
    const matRail = makeRoadblockMat({ color: 0x363b42 });
    const matSpike = makeRoadblockMat({ color: 0xcbd4de });
    const redMat = new THREE.MeshBasicMaterial({ color: 0xff2222 });
    const blueMat = new THREE.MeshBasicMaterial({ color: 0x2266ff });
    mats.push(matNavy, matWhite, matHazard, matSteel, matCone, matRail, matSpike, redMat, blueMat);

    const gPlank = new THREE.BoxGeometry(2.35, 0.34, 0.14);
    const gStripe = new THREE.BoxGeometry(2.38, 0.14, 0.15);
    const gLeg = new THREE.BoxGeometry(0.14, 0.86, 0.56);
    const gBeaconBase = new THREE.BoxGeometry(0.32, 0.08, 0.20);
    const gBeacon = new THREE.BoxGeometry(0.26, 0.18, 0.16);
    const gConeBase = new THREE.BoxGeometry(0.42, 0.06, 0.42);
    const gConeBody = new THREE.ConeGeometry(0.17, 0.54, 6);
    const gConeBand = new THREE.CylinderGeometry(0.085, 0.12, 0.12, 6);
    const gRail = new THREE.BoxGeometry(6.0, 0.055, 0.40);
    const gEndCap = new THREE.BoxGeometry(0.22, 0.075, 0.44);
    const gSpike = new THREE.ConeGeometry(0.042, 0.14, 4);
    geos.push(gPlank, gStripe, gLeg, gBeaconBase, gBeacon, gConeBase, gConeBody, gConeBand, gRail, gEndCap, gSpike);

    // Two angled flanking police barricades + traffic cones + flashing red/blue beacon quads
    const sides = [-1, 1];
    for (let si = 0; si < 2; si++) {
      const s = sides[si];
      const bar = new THREE.Group();
      bar.position.set(s * 4.25, 0, 0.35);
      bar.rotation.y = -s * 0.26;

      const legL = new THREE.Mesh(gLeg, matSteel);
      legL.position.set(-0.92, 0.43, 0);
      bar.add(legL);
      const legR = new THREE.Mesh(gLeg, matSteel);
      legR.position.set(0.92, 0.43, 0);
      bar.add(legR);

      const plank = new THREE.Mesh(gPlank, matNavy);
      plank.position.set(0, 0.72, 0);
      plank.castShadow = true;
      bar.add(plank);

      const stripe = new THREE.Mesh(gStripe, matHazard);
      stripe.position.set(0, 0.48, 0);
      bar.add(stripe);

      const baseL = new THREE.Mesh(gBeaconBase, matSteel);
      baseL.position.set(-0.56, 0.92, 0);
      bar.add(baseL);
      const baseR = new THREE.Mesh(gBeaconBase, matSteel);
      baseR.position.set(0.56, 0.92, 0);
      bar.add(baseR);

      const bL = new THREE.Mesh(gBeacon, si === 0 ? redMat : blueMat);
      bL.position.set(-0.56, 1.04, 0);
      bar.add(bL);
      const bR = new THREE.Mesh(gBeacon, si === 0 ? blueMat : redMat);
      bR.position.set(0.56, 1.04, 0);
      bar.add(bR);

      // 2 traffic cones beside each barricade
      const coneOffsets = [-1.42, 1.42];
      for (let ci = 0; ci < 2; ci++) {
        const cx = coneOffsets[ci];
        const cBase = new THREE.Mesh(gConeBase, matSteel);
        cBase.position.set(cx, 0.03, 0.28);
        bar.add(cBase);
        const cBody = new THREE.Mesh(gConeBody, matCone);
        cBody.position.set(cx, 0.31, 0.28);
        bar.add(cBody);
        const cBand = new THREE.Mesh(gConeBand, matWhite);
        cBand.position.set(cx, 0.34, 0.28);
        bar.add(cBand);
      }

      root.add(bar);
    }

    // 6 m wide metallic PSX Spike Strip across the lane
    const rail = new THREE.Mesh(gRail, matRail);
    rail.position.set(0, 0.028, 0);
    root.add(rail);

    const capL = new THREE.Mesh(gEndCap, matHazard);
    capL.position.set(-3.02, 0.038, 0);
    root.add(capL);
    const capR = new THREE.Mesh(gEndCap, matHazard);
    capR.position.set(3.02, 0.038, 0);
    root.add(capR);

    const spikeCount = 18;
    const spikesInst = new THREE.InstancedMesh(gSpike, matSpike, spikeCount);
    const tmpM = new THREE.Matrix4();
    for (let i = 0; i < spikeCount; i++) {
      const u = spikeCount > 1 ? (i / (spikeCount - 1)) : 0.5;
      const sx = -2.82 + u * 5.64;
      const sz = (i % 2 === 0 ? -0.09 : 0.09);
      tmpM.makeTranslation(sx, 0.115, sz);
      spikesInst.setMatrixAt(i, tmpM);
    }
    spikesInst.instanceMatrix.needsUpdate = true;
    root.add(spikesInst);

    root.visible = false;
    return {
      root,
      redMat,
      blueMat,
      setFlash(phase) {
        const on = Math.sin(phase) >= 0;
        redMat.color.setHex(on ? 0xff2222 : 0x441010);
        blueMat.color.setHex(on ? 0x102244 : 0x2288ff);
      },
      dispose() {
        for (let i = 0; i < geos.length; i++) geos[i].dispose();
        for (let i = 0; i < mats.length; i++) mats[i].dispose();
      }
    };
  }

  function createAIFleetManager(scene, texFactory, debrisMgr) {
    let vehicles = [];
    let mode = 'IDLE';
    let desiredCount = 1;
    let currentTrack = null;
    let xrayEnabled = false;
    let headlightsOn = false;
    let thermalEnabled = false;
    let currentTuning = { gravityScale: 1, powerScale: 1, damageScale: 1, gripScale: 1 };
    const _boostTuningScratch = { gravityScale: 1, powerScale: 1, damageScale: 1, gripScale: 1 };

    // F04 / F05: Tactical Police Heat (Levels 1-5) & Pooled Roadblock + Spike Strip state
    const HEAT_MAX_POINTS = HEAT_PER_STAR * 5;
    const EVADE_LOS_DIST = 75.0;
    const BUSTED_SPEED_MAX = 1.6;
    const BUSTED_PROX_DIST = 8.0;
    const POLICE_SPAWN_MIN = 95;     // never appear closer than this to the player
    const DISPATCH_TRACK_SEC = 6.0; // after a crime they saw, dispatch tracks you this long
    const POLICE_RECYCLE_DIST = 260; // a unit this far away that has lost you is brought back around
    const RETIRE_DESPAWN_DIST = 130;
    const BUSTED_DURATION = 3.5;
    const SPIKE_STRIP_HALF_W = 3.0;
    const SPIKE_STRIP_HALF_D = 0.42;
    const SPIKE_MIN_SPEED = 2.5;

    const heat = {
      heatLevel: 0,
      heatPoints: 0,
      evading: false,
      evadeTimer: 0,
      evadeMaxTime: 0,
      bustedProgress: 0,
      busted: false,
      activeUnits: 0,
      roadblockActive: false,
      dispatchEvent: null,
      _dispatchClearNextStep: false,
      _bustedNotified: false,
      _rbCooldown: 0,
      _rbFlashPhase: 0,
      _rbCycle: 0,
      _boostApplied: false,
      // where the police think you are (last sighting or the reported crime scene)
      lkpX: 0,
      lkpZ: 0,
      seenAgo: 999,
      trackT: 0,
      searchRadius: 0,
      _lostSightNotified: true,
      _respawnCd: 0,
      _priorMode: null,
      _baseCount: 0,
      _baseHome: [],
      _homePending: false,
      _recycleBase: false,
      _nearestIdx: -1,
      retiring: false,
      roadblock: {
        active: false,
        x: 0,
        y: 0,
        z: 0,
        yaw: 0,
        triggered: false,
        age: 0
      }
    };

    const _heatRoadblockOut = { active: false, x: 0, y: 0, z: 0, yaw: 0, triggered: false };
    const _heatStateOut = {
      heatLevel: 0,
      heatPoints: 0,
      evading: false,
      evadeTimer: 0,
      evadeMaxTime: 0,
      bustedProgress: 0,
      busted: false,
      activeUnits: 0,
      roadblockActive: false,
      roadblock: _heatRoadblockOut,
      dispatchEvent: null,
      lkpX: 0,
      lkpZ: 0,
      searchRadius: 0,
      seen: false
    };

    const _patrolEye = { pos: { x: 0, y: 0, z: 0 } };
    const roadblockVis = scene ? buildRoadblockAndSpikeStrip() : null;
    if (roadblockVis && scene) scene.add(roadblockVis.root);

    const evadeDurationForLevel = evadeSecondsForStars;
    const heatLevelFromPoints = starsForPoints;

    function emitDispatchEvent(ev, fromStep) {
      heat.dispatchEvent = ev;
      heat._dispatchClearNextStep = !!fromStep;
    }

    function deactivateRoadblock() {
      heat.roadblock.active = false;
      heat.roadblock.triggered = false;
      heat.roadblock.age = 0;
      heat.roadblockActive = false;
      if (roadblockVis) roadblockVis.root.visible = false;
      for (let i = 0; i < vehicles.length; i++) vehicles[i].rbHold = false;
    }

    /** Park up to two cruisers that are out of the chase across the road behind the barricade. */
    function staffRoadblock(playerSim, rbX, rbY, rbZ, rbYaw) {
      const fx = -Math.sin(rbYaw), fz = -Math.cos(rbYaw); // along the road, away from the player
      const rx = Math.cos(rbYaw), rz = -Math.sin(rbYaw);
      let placed = 0;
      for (let i = vehicles.length - 1; i >= 0 && placed < 2; i--) {
        const e = vehicles[i];
        const s = e.sim;
        if (!s || !s.pos || s.engineSeized || e.rbHold) continue;
        // only units the player is not watching right now, so nobody sees a car vanish
        const d = hypot2(s.pos.x - playerSim.pos.x, s.pos.z - playerSim.pos.z);
        if (d < 90 || !(e.lostT > 0.5)) continue;
        const side = placed === 0 ? -1 : 1;
        const x = rbX + rx * side * 3.2 + fx * 5.5;
        const z = rbZ + rz * side * 3.2 + fz * 5.5;
        const hh = (s.spec && s.spec.halfHeight) || 0.7;
        // angled across the lanes, noses toward the oncoming suspect, so that when the block is lifted
        // they can drive straight out at the player instead of being wedged nose to nose
        s.reset({ x, y: sampleGroundY(currentTrack, x, z, rbY) + hh, z, yaw: rbYaw + Math.PI + side * 0.75 });
        e.rbHold = true;
        e.stallT = 0; e.lostT = 0; e.bestD = Infinity;
        placed++;
      }
      return placed;
    }

    function syncPoliceSpeedBoost() {
      const wantBoost = (mode === 'POLICE' && heat.heatLevel >= 4);
      if (wantBoost === heat._boostApplied && !wantBoost) return;
      heat._boostApplied = wantBoost;
      _boostTuningScratch.gravityScale = currentTuning.gravityScale;
      _boostTuningScratch.powerScale = (currentTuning.powerScale || 1) * (wantBoost ? 1.15 : 1.0);
      _boostTuningScratch.damageScale = currentTuning.damageScale;
      _boostTuningScratch.gripScale = currentTuning.gripScale;
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].sim && vehicles[i].sim.setTuning) {
          vehicles[i].sim.setTuning(wantBoost ? _boostTuningScratch : currentTuning);
        }
      }
    }

    function sampleGroundY(track, x, z, fallbackY) {
      if (!track) return fallbackY || 0;
      if (typeof track.getGroundInfo === 'function') {
        const gi = track.getGroundInfo(x, z);
        if (gi && Number.isFinite(gi.height)) return gi.height;
      }
      if (typeof track.sampleHeight === 'function') {
        const h = track.sampleHeight(x, z);
        if (Number.isFinite(h)) return h;
      }
      return fallbackY || 0;
    }

    function disposeVehicle(entry) {
      if (!entry) return;
      if (entry.visuals && entry.visuals.root) {
        scene.remove(entry.visuals.root);
        if (typeof entry.visuals.dispose === 'function') {
          entry.visuals.dispose();
        } else {
          const disposed = new Set();
          entry.visuals.root.traverse(function (obj) {
            if (obj.geometry && !disposed.has(obj.geometry) && typeof obj.geometry.dispose === 'function') {
              disposed.add(obj.geometry);
              obj.geometry.dispose();
            }
          });
        }
      }
      if (entry.sim && debrisMgr && debrisMgr.clearForVehicle) {
        debrisMgr.clearForVehicle(entry.sim);
      }
    }

    function clearAll() {
      for (let i = 0; i < vehicles.length; i++) {
        disposeVehicle(vehicles[i]);
      }
      vehicles = [];
      heat._homePending = false;
      heat._baseHome.length = 0;
    }

    function assignNewPath(entry, track, x, z, seedIncrement) {
      entry.pathSeed = (entry.pathSeed || 1) + seedIncrement;
      let raw = null;
      if (track && typeof track.buildRoadPath === 'function') {
        raw = track.buildRoadPath(x, z, entry.pathSeed);
      } else {
        const shared = (track && track.spawns && track.spawns.targetPath) || (track && track.targetPath) || [];
        raw = shared.length ? shared.slice() : [];
      }
      entry.path = buildSmoothLanePath(raw, entry, track);
      entry.wpIdx = 0;
      return entry.path;
    }

    function spawnOne(idx, track, customSpawn, specOverride) {
      const VM = registry.VehicleModels;
      const VP = registry.VehiclePhysics;
      if (!VM || !VP) return;

      const preset = AI_PRESETS[idx % AI_PRESETS.length];
      const wantSpec = specOverride || preset.specKey;
      const specKey = VM.VEHICLE_SPECS[wantSpec] ? wantSpec : 'coupeGT';
      const sp = customSpawn || getSpawnForIndex(track, idx);
      const groundH = (track && track.sampleHeight) ? track.sampleHeight(sp.x, sp.z) : 0;
      const spawnPos = {
        x: sp.x,
        y: Math.max(sp.y || 0.75, groundH + 0.75),
        z: sp.z,
        yaw: sp.yaw != null ? sp.yaw : Math.PI
      };

      const buildOpts = preset.paintOverride ? { paintOverride: preset.paintOverride } : {};
      const visuals = VM.buildVehicleVisuals(specKey, texFactory, buildOpts);
      scene.add(visuals.root);
      if (visuals.setXRay) visuals.setXRay(xrayEnabled);
      if (visuals.setHeadlights) visuals.setHeadlights(headlightsOn);
      if (visuals.setPoliceMode) visuals.setPoliceMode(mode === 'POLICE');
      if (visuals.setThermalVision) visuals.setThermalVision(thermalEnabled);

      const sim = new VP.VehicleSim(specKey, {
        spec: VM.VEHICLE_SPECS[specKey],
        visuals: visuals,
        debrisManager: debrisMgr,
        spawn: spawnPos,
        isTarget: true
      });
      if (sim.setTuning) sim.setTuning(currentTuning);

      const entry = {
        id: 'ai_' + idx,
        specKey: specKey,
        name: preset.name,
        visuals: visuals,
        sim: sim,
        path: [],
        pathSeed: idx + 1,
        wpIdx: 0,
        laneOffset: (idx % 2 === 0 ? -1.8 : 1.8),
        rightLaneOff: (idx % 2 === 0 ? 2.4 : 3.2),
        lanePref: idx % 2,
        _lastEdge: null,
        reverseSign: (idx % 2 === 0 ? 1 : -1),
        stuckTimer: 0,
        reverseTimer: 0,
        committedSig: 'none',
        committedSigTimer: 0,
        routed: false,
        lostT: 0,     // seconds since this unit last saw the player
        stallT: 0,    // seconds without getting closer to the player
        bestD: Infinity,
        seizedT: 0,   // seconds since the unit was wrecked
        searchX: 0,
        searchZ: 0,
        searchT: 0,
        searchSet: false,
        _firstSearchDone: false,
        slotSide: 0,  // where this unit stops next to a stopped player: 1/-1 beside, 0 behind
        slotT: 0,     // seconds until that choice is checked again
      };

      let rawPath = null;
      if (track && typeof track.buildRoadPath === 'function') {
        rawPath = track.buildRoadPath(spawnPos.x, spawnPos.z, idx + 1);
      } else {
        const sharedPath = (track && track.spawns && track.spawns.targetPath) || (track && track.targetPath) || [];
        rawPath = sharedPath.length ? sharedPath.slice() : [];
      }
      const smoothPath = buildSmoothLanePath(rawPath, entry, track);
      entry.path = smoothPath;

      let bestWp = 0;
      let bestD = Infinity;
      for (let i = 0; i < smoothPath.length; i++) {
        const d = hypot2(smoothPath[i].x - spawnPos.x, smoothPath[i].z - spawnPos.z);
        if (d < bestD) {
          bestD = d;
          bestWp = i;
        }
      }
      entry.wpIdx = bestWp;
      vehicles.push(entry);
    }

    function rebuildFleet(track, count) {
      currentTrack = track;
      desiredCount = clamp(count != null ? count : desiredCount, 0, 8);
      clearAll();
      for (let i = 0; i < desiredCount; i++) {
        spawnOne(i, track);
      }
    }

    let _spawnSalt = 0;
    /**
     * Where a police unit enters the world: on a paved road 95-170 m from the player, around the
     * place the police think you are, and never in front of the player's view, so cars don't pop in.
     */
    function pickPoliceSpawn(playerSim, anchorX, anchorZ) {
      const px = playerSim.pos.x, pz = playerSim.pos.z;
      const pYaw = playerSim.yaw || 0;
      const pFx = -Math.sin(pYaw), pFz = -Math.cos(pYaw);
      const g = currentTrack && currentTrack.region && currentTrack.region.ground;
      for (let attempt = 0; attempt < 10; attempt++) {
        _spawnSalt++;
        // spread the tries around the anchor, starting behind the player
        const ang = pYaw + Math.PI + ((_spawnSalt * 2.399) % (2 * Math.PI)) * (attempt < 5 ? 0.35 : 1.0) - (attempt < 5 ? 0.55 : Math.PI);
        const dist = 115 + ((_spawnSalt * 37) % 55);
        let sx = anchorX - Math.sin(ang) * dist;
        let sz = anchorZ - Math.cos(ang) * dist;
        let roadYaw = null;
        if (g && typeof g.nearestRoadPoint === 'function') {
          const snap = g.nearestRoadPoint(sx, sz, true);
          if (!snap || !Number.isFinite(snap.x) || hypot2(snap.x - sx, snap.z - sz) > 60) continue;
          sx = snap.x;
          sz = snap.z;
          roadYaw = snap.yaw;
        }
        const dpx = sx - px, dpz = sz - pz;
        const dp = hypot2(dpx, dpz);
        if (dp < POLICE_SPAWN_MIN) continue;
        if (dp < 240 && (dpx * pFx + dpz * pFz) > dp * 0.35) continue; // in front of the player: visible
        // face along the road, in the direction that heads toward the player
        const toYaw = Math.atan2(dpx, dpz); // yaw that points from the spawn toward the player
        let yaw = toYaw;
        if (roadYaw != null && Number.isFinite(roadYaw)) {
          const a = Math.abs(wrapAngle(roadYaw - toYaw));
          yaw = a <= Math.PI / 2 ? roadYaw : wrapAngle(roadYaw + Math.PI);
        }
        return { x: sx, y: sampleGroundY(currentTrack, sx, sz, 0) + 0.75, z: sz, yaw };
      }
      // fallback: straight behind, far enough not to be seen appearing
      const sx = px - pFx * 120, sz = pz - pFz * 120;
      return { x: sx, y: sampleGroundY(currentTrack, sx, sz, 0) + 0.75, z: sz, yaw: pYaw };
    }

    let unitBuiltThisStep = false;
    function ensurePoliceUnitsForHeat(lvl, playerSim) {
      const targetUnits = clamp(lvl, 1, 5);
      if (currentTrack && vehicles.length < targetUnits) {
        desiredCount = Math.max(desiredCount, targetUnits);
        // one new cruiser per call: building a car's model takes tens of milliseconds, and a jump
        // straight to three stars used to build all three in one frame (a visible hitch). The
        // per-frame heat update calls this again, so the rest arrive over the next frames.
        if (vehicles.length < targetUnits && !unitBuiltThisStep) {
          unitBuiltThisStep = true;
          let customSp = null;
          if (playerSim && playerSim.pos) {
            customSp = pickPoliceSpawn(playerSim, heat.lkpX, heat.lkpZ);
          }
          spawnOne(vehicles.length, currentTrack, customSp, POLICE_SPECS[vehicles.length % POLICE_SPECS.length]);
        }
      }
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].visuals && vehicles[i].visuals.setPoliceMode) {
          vehicles[i].visuals.setPoliceMode(mode === 'POLICE');
        }
      }
      syncPoliceSpeedBoost();
    }

    function clearHeat() {
      const hadHeat = heat.heatLevel > 0 || heat.heatPoints > 0;
      heat.heatLevel = 0;
      heat.heatPoints = 0;
      heat.evading = false;
      heat.evadeTimer = 0;
      heat.evadeMaxTime = 0;
      heat.bustedProgress = 0;
      heat.busted = false;
      heat._bustedNotified = false;
      heat.activeUnits = 0;
      heat._rbCooldown = 0;
      heat.seenAgo = 999;
      heat.trackT = 0;
      heat.searchRadius = 0;
      deactivateRoadblock();
      syncPoliceSpeedBoost();
      if (hadHeat) emitDispatchEvent('heat_cleared', false);
      if (hadHeat && mode === 'POLICE' && heat._priorMode != null) beginRetire();
    }

    // The chase is over: the units stop hunting, drive off like normal traffic and the extra ones
    // are removed once they are out of the way, instead of tailing the player forever.
    function beginRetire() {
      heat.retiring = true;
      mode = 'TRAFFIC';
      for (let i = 0; i < vehicles.length; i++) {
        const e = vehicles[i];
        if (currentTrack && e.sim && e.sim.pos) assignNewPath(e, currentTrack, e.sim.pos.x, e.sim.pos.z, 11);
      }
    }

    function finishRetire() {
      heat.retiring = false;
      const prior = heat._priorMode || 'IDLE';
      heat._homePending = prior === 'IDLE' && heat._baseHome.length > 0; // parked cars go back; driving ones carry on
      heat._priorMode = null;
      mode = prior;
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].visuals && vehicles[i].visuals.setPoliceMode) vehicles[i].visuals.setPoliceMode(mode === 'POLICE');
      }
      syncPoliceSpeedBoost();
    }

    // Set by the open world: hands a retiring unit back to ambient traffic as a patrol car. Returns
    // true when traffic took it (then the fleet drops its own copy).
    let retireHandoff = null;
    const HANDOFF_MIN_DIST = 35; // out of the way, so the snap onto a traffic lane is not seen

    function updateRetire(playerSim) {
      if (!heat.retiring) return;
      const px = playerSim && playerSim.pos ? playerSim.pos.x : 0;
      const pz = playerSim && playerSim.pos ? playerSim.pos.z : 0;
      for (let i = vehicles.length - 1; i >= heat._baseCount; i--) {
        const s = vehicles[i].sim;
        // the officers go back on patrol: the car becomes part of ordinary traffic again
        if (retireHandoff && s && s.pos && !s.engineSeized && !s.disabled && hypot2(s.pos.x - px, s.pos.z - pz) > HANDOFF_MIN_DIST && retireHandoff(s)) {
          disposeVehicle(vehicles[i]);
          vehicles.splice(i, 1);
          continue;
        }
        if (!s || !s.pos || hypot2(s.pos.x - px, s.pos.z - pz) > RETIRE_DESPAWN_DIST || s.engineSeized) {
          if (s && s.pos && s.engineSeized && hypot2(s.pos.x - px, s.pos.z - pz) < 60) continue; // wreck stays while in view
          disposeVehicle(vehicles[i]);
          vehicles.splice(i, 1);
        }
      }
      if (vehicles.length <= heat._baseCount) {
        desiredCount = heat._baseCount;
        finishRetire();
      }
    }

    // After a chase, a car that was already in the world before it (a parked rival recycled as a
    // police unit) goes back to where it stood, once neither it nor that spot is in view.
    const HOME_HIDDEN_DIST = 90;
    function sendBaseHome(playerSim) {
      if (!heat._homePending || heat.retiring || mode === 'POLICE' || !playerSim || !playerSim.pos) return;
      const px = playerSim.pos.x, pz = playerSim.pos.z;
      let left = 0;
      for (let i = 0; i < heat._baseHome.length && i < vehicles.length; i++) {
        const h = heat._baseHome[i];
        const s = vehicles[i].sim;
        if (!h || !s || !s.pos) continue;
        if (hypot2(s.pos.x - h.x, s.pos.z - h.z) < 2) continue;
        if (hypot2(s.pos.x - px, s.pos.z - pz) < HOME_HIDDEN_DIST || hypot2(h.x - px, h.z - pz) < HOME_HIDDEN_DIST) { left++; continue; }
        s.reset({ x: h.x, y: h.y, z: h.z, yaw: h.yaw });
        vehicles[i].stuckTimer = 0;
        vehicles[i].reverseTimer = 0;
      }
      if (left === 0) { heat._homePending = false; heat._baseHome.length = 0; }
    }

    function setHeatLevel(lvl, playerSim) {
      const nextLvl = clamp(Math.floor(Number(lvl) || 0), 0, 5);
      if (nextLvl <= 0) {
        clearHeat();
        return getHeatState();
      }
      const prevLvl = heat.heatLevel;
      heat.heatLevel = nextLvl;
      const midPts = (nextLvl - 1) * HEAT_PER_STAR + HEAT_PER_STAR / 2;
      heat.heatPoints = clamp(midPts, 1, HEAT_MAX_POINTS);
      heat.evading = false;
      heat.evadeMaxTime = evadeDurationForLevel(nextLvl);
      heat.evadeTimer = heat.evadeMaxTime;
      heat.busted = false;
      heat._bustedNotified = false;
      if (nextLvl < 3) {
        deactivateRoadblock();
      } else if (prevLvl < 3) {
        heat._rbCooldown = 1.5;
      }
      mode = 'POLICE';
      ensurePoliceUnitsForHeat(nextLvl, playerSim);
      if (nextLvl !== prevLvl) {
        emitDispatchEvent('heat_level_' + nextLvl, false);
      }
      return getHeatState();
    }

    function addHeat(points, reason, playerSim, where) {
      const delta = Number(points);
      if (!Number.isFinite(delta) || delta === 0) return getHeatState();
      const prevLvl = heat.heatLevel;
      if (delta > 0) {
        if (heat.retiring) {
          heat.retiring = false;
          mode = 'POLICE';
        } else if (mode !== 'POLICE' && heat._priorMode == null) {
          heat._priorMode = mode;
          heat._baseCount = vehicles.length;
          heat._recycleBase = true;
          // remember where the cars that were already in the world stood, so they can go back there
          if (!heat._homePending) {
            heat._baseHome.length = 0;
            for (let i = 0; i < vehicles.length; i++) {
              const bs = vehicles[i].sim;
              heat._baseHome.push(bs && bs.pos ? { x: bs.pos.x, y: bs.pos.y, z: bs.pos.z, yaw: bs.yaw || 0 } : null);
            }
          }
          heat._homePending = false;
        }
        // where the police will look: the reported scene, or where you are if they saw it
        if (where && Number.isFinite(where.x) && Number.isFinite(where.z)) {
          if (prevLvl <= 0 || heat.seenAgo > 2.0) { heat.lkpX = where.x; heat.lkpZ = where.z; }
        } else if (playerSim && playerSim.pos && (prevLvl <= 0 || heat.seenAgo <= 2.0)) {
          heat.lkpX = playerSim.pos.x; heat.lkpZ = playerSim.pos.z;
          // a crime done in front of the police: dispatch knows where you are for a few seconds,
          // so units converge on you (and roadblocks go up ahead) before the search phase starts
          heat.trackT = DISPATCH_TRACK_SEC;
        }
      }
      heat.heatPoints = clamp(heat.heatPoints + delta, 0, HEAT_MAX_POINTS);
      const nextLvl = heatLevelFromPoints(heat.heatPoints);
      if (nextLvl <= 0) {
        clearHeat();
        return getHeatState();
      }
      heat.heatLevel = nextLvl;
      heat.evading = false;
      heat.evadeMaxTime = evadeDurationForLevel(nextLvl);
      heat.evadeTimer = heat.evadeMaxTime;
      if (nextLvl >= 1 && mode !== 'POLICE') {
        mode = 'POLICE';
      }
      if (nextLvl > prevLvl) {
        if (nextLvl >= 3 && prevLvl < 3) heat._rbCooldown = 1.5;
        ensurePoliceUnitsForHeat(nextLvl, playerSim);
        emitDispatchEvent(reason ? ('heat_level_' + nextLvl + ':' + reason) : ('heat_level_' + nextLvl), false);
      } else {
        ensurePoliceUnitsForHeat(nextLvl, playerSim);
        if (reason && delta > 0) {
          emitDispatchEvent(String(reason), false);
        }
      }
      return getHeatState();
    }

    function getHeatState() {
      _heatRoadblockOut.active = heat.roadblock.active;
      _heatRoadblockOut.x = heat.roadblock.x;
      _heatRoadblockOut.y = heat.roadblock.y;
      _heatRoadblockOut.z = heat.roadblock.z;
      _heatRoadblockOut.yaw = heat.roadblock.yaw;
      _heatRoadblockOut.triggered = heat.roadblock.triggered;

      _heatStateOut.heatLevel = heat.heatLevel;
      _heatStateOut.heatPoints = heat.heatPoints;
      _heatStateOut.evading = heat.evading;
      _heatStateOut.evadeTimer = heat.evadeTimer;
      _heatStateOut.evadeMaxTime = heat.evadeMaxTime;
      _heatStateOut.bustedProgress = heat.bustedProgress;
      _heatStateOut.busted = heat.busted;
      _heatStateOut.activeUnits = heat.activeUnits;
      _heatStateOut.roadblockActive = heat.roadblockActive;
      _heatStateOut.dispatchEvent = heat.dispatchEvent;
      _heatStateOut.lkpX = heat.lkpX;
      _heatStateOut.lkpZ = heat.lkpZ;
      _heatStateOut.searchRadius = heat.heatLevel > 0 ? searchRadiusForStars(heat.heatLevel) : 0;
      _heatStateOut.seen = heat.heatLevel > 0 && heat.seenAgo < 2.0;
      return _heatStateOut;
    }

    function consumeDispatchEvent() {
      const ev = heat.dispatchEvent;
      heat.dispatchEvent = null;
      heat._dispatchClearNextStep = false;
      return ev;
    }

    function resetPositions() {
      deactivateRoadblock();
      heat.bustedProgress = 0;
      heat.busted = false;
      heat._bustedNotified = false;
      if (!currentTrack) return;
      for (let i = 0; i < vehicles.length; i++) {
        const v = vehicles[i];
        const sp = getSpawnForIndex(currentTrack, i);
        const gInfo = currentTrack.getGroundInfo ? currentTrack.getGroundInfo(sp.x, sp.z) : null;
        const groundH = (gInfo && Number.isFinite(gInfo.height))
          ? gInfo.height
          : (currentTrack.sampleHeight ? currentTrack.sampleHeight(sp.x, sp.z) : 0);
        v.sim.reset({
          x: sp.x,
          y: Math.max(sp.y || 0.75, groundH + 0.75),
          z: sp.z,
          yaw: sp.yaw != null ? sp.yaw : Math.PI
        });
        v._lastEdge = null;
        v.stuckTimer = 0;
        v.reverseTimer = 0;
        v.committedSig = 'none';
        v.committedSigTimer = 0;
      }
    }

    function applyPoliceVisuals() {
      const isPol = (mode === 'POLICE');
      if (isPol) {
        if (heat.heatLevel <= 0) {
          heat.heatLevel = clamp(vehicles.length || 1, 1, 5);
          heat.heatPoints = (heat.heatLevel - 1) * HEAT_PER_STAR + HEAT_PER_STAR / 2;
          heat.evadeMaxTime = evadeDurationForLevel(heat.heatLevel);
          heat.evadeTimer = heat.evadeMaxTime;
          heat.evading = false;
          if (heat.heatLevel >= 3) heat._rbCooldown = 2.0;
        }
        const minCount = Math.max(1, heat.heatLevel);
        if (vehicles.length < minCount && currentTrack) {
          desiredCount = Math.max(desiredCount, minCount);
          while (vehicles.length < minCount) {
            spawnOne(vehicles.length, currentTrack);
          }
        }
      } else {
        clearHeat();
      }
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].visuals && vehicles[i].visuals.setPoliceMode) {
          vehicles[i].visuals.setPoliceMode(isPol);
        }
      }
      syncPoliceSpeedBoost();
    }

    function setMode(newMode) {
      if (AI_MODES.indexOf(newMode) >= 0) {
        mode = newMode;
        applyPoliceVisuals();
      }
    }

    function cycleMode() {
      const idx = (AI_MODES.indexOf(mode) + 1) % AI_MODES.length;
      mode = AI_MODES[idx];
      applyPoliceVisuals();
      return mode;
    }

    function setXRay(enabled) {
      xrayEnabled = !!enabled;
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].visuals && vehicles[i].visuals.setXRay) {
          vehicles[i].visuals.setXRay(xrayEnabled);
        }
      }
    }

    function setThermalVision(enabled) {
      thermalEnabled = !!enabled;
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].visuals && vehicles[i].visuals.setThermalVision) {
          vehicles[i].visuals.setThermalVision(thermalEnabled);
        }
      }
    }

    function setHeadlights(on) {
      headlightsOn = !!on;
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].visuals && vehicles[i].visuals.setHeadlights) {
          vehicles[i].visuals.setHeadlights(headlightsOn);
        }
      }
    }

    function setTuning(tuning) {
      currentTuning = Object.assign({}, currentTuning, tuning);
      heat._boostApplied = false;
      if (mode === 'POLICE' && heat.heatLevel >= 4) {
        syncPoliceSpeedBoost();
      } else {
        for (let i = 0; i < vehicles.length; i++) {
          if (vehicles[i].sim && vehicles[i].sim.setTuning) {
            vehicles[i].sim.setTuning(currentTuning);
          }
        }
      }
    }

    const allSimsScratch = [];
    const othersScratch = [];
    const _stepNoCarColOpts = { skipInternalCarCollisions: true };

    /**
     * PROP-036: Lateral Time-to-Collision (TTC) sensor for cross-traffic within 30 m.
     * Evaluates both physics vehicles (allSims) and ambientTraffic to prevent T-boning at intersections.
     * Returns minimum safe gap if a crossing vehicle has priority / imminent collision, else Infinity.
     */
    function evaluateLateralTTC(entry, sim, fxCar, fzCar, myHL, track, allSims, ambientTraffic) {
      const myVx = sim.vel ? sim.vel.x : 0;
      const myVz = sim.vel ? sim.vel.z : 0;
      const myRx = -fzCar, myRz = fxCar; // right vector of our car
      const roadPrioAt = (rx, rz) => {
        const edge = findNearestRoadEdge(null, track, rx, rz);
        return edge ? (ROAD_PRIORITY[edge.kind] ?? 1) : 1;
      };
      const myEdge = findNearestRoadEdge(entry, track, sim.pos.x, sim.pos.z);
      const myPrio = myEdge ? (ROAD_PRIORITY[myEdge.kind] ?? 1) : 1;
      let ttcGap = Infinity;

      const checkCross = (ox, oz, ovx, ovz, oFx, oFz, oRad, oPrio) => {
        const dx = ox - sim.pos.x, dz = oz - sim.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 30 * 30 || d2 < 1.0) return;
        // Skip vehicles moving nearly parallel in the same or opposite lane
        const align = Math.abs(fxCar * oFx + fzCar * oFz);
        if (align > 0.82) return;
        const rvx = ovx - myVx, rvz = ovz - myVz;
        const rvSq = rvx * rvx + rvz * rvz;
        if (rvSq < 0.25) return;
        const tCPA = clamp(-(dx * rvx + dz * rvz) / rvSq, 0, 2.8);
        if (tCPA <= 0.04) return;
        const cpaX = dx + rvx * tCPA;
        const cpaZ = dz + rvz * tCPA;
        const missD = hypot2(cpaX, cpaZ);
        if (missD < myHL + oRad + 1.8) {
          // Priority check: yield if higher-priority road, on our right (right-hand rule), or already closer to conflict point
          const onMyRight = (dx * myRx + dz * myRz) > 0.4;
          const along = dx * fxCar + dz * fzCar;
          if (along > -1.0 && (oPrio > myPrio || (oPrio === myPrio && onMyRight) || tCPA < 1.1)) {
            const g = Math.max(0.2, Math.sqrt(d2) - myHL - oRad - 2.2);
            if (g < ttcGap) ttcGap = g;
          }
        }
      };

      for (let i = 0; i < allSims.length; i++) {
        const o = allSims[i];
        if (!o || o === sim || !o.pos) continue;
        const dxO = o.pos.x - sim.pos.x, dzO = o.pos.z - sim.pos.z;
        const d2O = dxO * dxO + dzO * dzO;
        if (d2O > 30 * 30 || d2O < 1.0) continue;
        const oFx = -Math.sin(o.yaw || 0), oFz = -Math.cos(o.yaw || 0);
        const oVx = o.vel ? o.vel.x : 0, oVz = o.vel ? o.vel.z : 0;
        const oRad = (o.spec && o.spec.halfLength) ? o.spec.halfLength : 2.3;
        const oPrio = roadPrioAt(o.pos.x, o.pos.z);
        checkCross(o.pos.x, o.pos.z, oVx, oVz, oFx, oFz, oRad, oPrio);
      }

      if (ambientTraffic && ambientTraffic.length) {
        for (let i = 0; i < ambientTraffic.length; i++) {
          const tc = ambientTraffic[i];
          if (!tc) continue;
          const oFx = -Math.sin(tc.yaw || 0), oFz = -Math.cos(tc.yaw || 0);
          const oSpd = tc.speed || 0;
          const oRad = tc.hz || 2.3;
          const dxT = tc.x - sim.pos.x, dzT = tc.z - sim.pos.z;
          const d2T = dxT * dxT + dzT * dzT;
          if (d2T > 30 * 30 || d2T < 1.0) continue;
          let oPrio;
          const edges = track && track.region && track.region.roads && track.region.roads.edges;
          if (edges && tc.edgeId != null && edges[tc.edgeId]) {
            oPrio = ROAD_PRIORITY[edges[tc.edgeId].kind] ?? 1;
          } else {
            oPrio = roadPrioAt(tc.x, tc.z);
          }
          checkCross(tc.x, tc.z, oFx * oSpd, oFz * oSpd, oFx, oFz, oRad, oPrio);
        }
      }

      return ttcGap;
    }

    /** PROP-043 / A15: Verify rear corridor is clear (including static colliders) before reversing. */
    function isRearClear(sim, fxCar, fzCar, myHL, allSims, ambientTraffic, walkers, track) {
      for (let i = 0; i < allSims.length; i++) {
        const o = allSims[i];
        if (!o || o === sim || !o.pos) continue;
        const dx = o.pos.x - sim.pos.x, dz = o.pos.z - sim.pos.z;
        if (dx * dx + dz * dz > 12 * 12) continue;
        const along = dx * fxCar + dz * fzCar;
        if (along < 0 && -along < myHL + 4.5 && Math.abs(dx * fzCar - dz * fxCar) < 2.4) return false;
      }
      if (ambientTraffic) {
        for (let i = 0; i < ambientTraffic.length; i++) {
          const tc = ambientTraffic[i];
          if (!tc) continue;
          const dx = tc.x - sim.pos.x, dz = tc.z - sim.pos.z;
          if (dx * dx + dz * dz > 12 * 12) continue;
          const along = dx * fxCar + dz * fzCar;
          if (along < 0 && -along < myHL + (tc.hz || 2.3) + 2.5 && Math.abs(dx * fzCar - dz * fxCar) < 2.4) return false;
        }
      }
      if (walkers) {
        for (let i = 0; i < walkers.length; i++) {
          const w = walkers[i];
          if (!w) continue;
          const dx = w.x - sim.pos.x, dz = w.z - sim.pos.z;
          if (dx * dx + dz * dz > 8 * 8) continue;
          const along = dx * fxCar + dz * fzCar;
          if (along < 0 && -along < myHL + 3.0 && Math.abs(dx * fzCar - dz * fxCar) < 2.2) return false;
        }
      }
      if (track && typeof track.collidersNear === 'function') {
        const nearCols = track.collidersNear(sim.pos.x, sim.pos.z);
        if (nearCols && nearCols.length) {
          const myHW = (sim.spec && sim.spec.halfWidth) ? sim.spec.halfWidth : 0.95;
          for (let i = 0; i < nearCols.length; i++) {
            const col = nearCols[i];
            if (!col || !col.solid) continue;
            const dx = col.cx - sim.pos.x, dz = col.cz - sim.pos.z;
            const colRad = hypot2(col.hx || 1.0, col.hz || 1.0);
            const maxR = myHL + colRad + 4.5;
            if (dx * dx + dz * dz > maxR * maxR) continue;
            const along = dx * fxCar + dz * fzCar;
            const lat = Math.abs(dx * fzCar - dz * fxCar);
            if (along < 0 && -along < myHL + colRad + 2.8 && lat < myHW + colRad + 0.5) return false;
          }
        }
      }
      return true;
    }

    // A15: 5-whisker obstacle avoidance + RVO separation for POLICE / CHASE pursuits
    const WHISKER_ANGLES = [-0.73, -0.35, 0, 0.35, 0.73]; // -42, -20, 0, +20, +42 deg
    const WHISKER_WEIGHTS = [-0.65, -1.0, 1.25, 1.0, 0.65]; // C02: hit on left whisker -> steer right (-), right -> steer left (+)
    const _pursuitAvoidScratch = { steerDelta: 0, brakeFactor: 0 };

    // scratch for computePursuitAvoidance (no per-call closures or arrays)
    const _avoidCols = { list: new Array(256), n: 0 };
    const _rvo = { px: 0, pz: 0, vx: 0, vz: 0, fx: 0, fz: 0, rx: 0, rz: 0, hw: 0, steer: 0, block: 0 };

    function rvoAgainst(ox, oz, ovx, ovz, oRad, weight) {
      const S = _rvo;
      const dx = ox - S.px, dz = oz - S.pz;
      const d2 = dx * dx + dz * dz;
      if (d2 > 22 * 22 || d2 < 0.25) return;
      const along = dx * S.fx + dz * S.fz;
      if (along < -2.0) return;
      const rvx = S.vx - ovx, rvz = S.vz - ovz;
      const rvSq = rvx * rvx + rvz * rvz;
      const combinedR = S.hw + oRad + 1.15;
      const tCPA = rvSq > 0.25 ? clamp((dx * rvx + dz * rvz) / rvSq, 0, 2.2) : 0;
      const missX = dx - rvx * tCPA;
      const missZ = dz - rvz * tCPA;
      const missSq = missX * missX + missZ * missZ;
      if (missSq >= combinedR * combinedR) return;
      const missD = Math.sqrt(missSq);
      const latSigned = dx * S.rx + dz * S.rz; // >0 on right, <0 on left
      const urg = (1.0 - missD / combinedR) * (1.0 - tCPA / 2.4) * weight;
      // Push laterally away from the colliding neighbor
      S.steer += (latSigned >= 0 ? -1 : 1) * urg * 0.85;
      if (along > 0 && Math.abs(latSigned) < combinedR * 0.7 && tCPA < 1.0) {
        S.block = Math.max(S.block, urg * 0.75);
      }
    }

    function computePursuitAvoidance(sim, playerSim, track, allSims, ambientTraffic, out) {
      const res = out || _pursuitAvoidScratch;
      res.steerDelta = 0;
      res.brakeFactor = 0;

      const spd = sim.vel ? hypot2(sim.vel.x, sim.vel.z) : 0;
      const feelerLen = clamp(9.0 + spd * 0.55, 9.0, 22.0);
      const myHW = (sim.spec && sim.spec.halfWidth) ? sim.spec.halfWidth : 0.95;
      const myHL = (sim.spec && sim.spec.halfLength) ? sim.spec.halfLength : 2.3;
      const fx = -Math.sin(sim.yaw || 0), fz = -Math.cos(sim.yaw || 0);
      const rx = -fz, rz = fx; // right vector

      let steerBias = 0;
      let centerBlocked = 0;

      // 1. 5-whisker static collider feelers. Colliders in reach of the longest whisker are gathered
      // once (with their radius) instead of being re-tested for each whisker.
      if (track && typeof track.collidersNear === 'function') {
        const cols = track.collidersNear(sim.pos.x + fx * (feelerLen * 0.45), sim.pos.z + fz * (feelerLen * 0.45));
        const C = _avoidCols;
        C.n = 0;
        if (cols && cols.length) {
          for (let ci = 0; ci < cols.length && C.n < 256; ci++) {
            const col = cols[ci];
            if (!col || !col.solid) continue;
            const dx = col.cx - sim.pos.x, dz = col.cz - sim.pos.z;
            const chx = col.hx || 1.0, chz = col.hz || 1.0;
            const colRad = Math.sqrt(chx * chx + chz * chz);
            const maxD = feelerLen + colRad + 1.0;
            if (dx * dx + dz * dz > maxD * maxD) continue;
            if (dx * fx + dz * fz < -colRad) continue; // behind: no whisker points there
            C.list[C.n++] = col;
          }
        }
        for (let wi = 0; wi < 5 && C.n > 0; wi++) {
          const ang = (sim.yaw || 0) + WHISKER_ANGLES[wi];
          const wfx = -Math.sin(ang), wfz = -Math.cos(ang);
          const wLen = wi === 2 ? feelerLen : (wi === 1 || wi === 3 ? feelerLen * 0.82 : feelerLen * 0.58);
          let minHit = wLen;
          // exact ray against each rotated box (a long building beside the road no longer reads as a
          // wall across it, which is what made units brake for nothing)
          for (let ci = 0; ci < C.n; ci++) {
            const t = rayHitsCollider(sim.pos.x, sim.pos.z, wfx, wfz, wLen + myHL, C.list[ci], myHW + 0.35);
            if (t < 0) continue;
            const hitD = Math.max(0.5, t - myHL);
            if (hitD < minHit) minHit = hitD;
          }
          if (minHit < wLen) {
            const urg = 1.0 - minHit / wLen;
            if (wi === 2) {
              centerBlocked = Math.max(centerBlocked, urg);
            } else {
              steerBias += WHISKER_WEIGHTS[wi] * urg * 0.65;
            }
          }
        }
      }

      // 2. RVO (Reciprocal Velocity Obstacle) separation from other pursuit AI units & ambient traffic
      const S = _rvo;
      S.px = sim.pos.x; S.pz = sim.pos.z;
      S.vx = sim.vel ? sim.vel.x : 0; S.vz = sim.vel ? sim.vel.z : 0;
      S.fx = fx; S.fz = fz; S.rx = rx; S.rz = rz; S.hw = myHW;
      S.steer = steerBias; S.block = centerBlocked;

      for (let i = 0; i < allSims.length; i++) {
        const o = allSims[i];
        if (!o || o === sim || o === playerSim || !o.pos) continue;
        const oRad = (o.spec && o.spec.halfWidth) ? o.spec.halfWidth : 0.95;
        rvoAgainst(o.pos.x, o.pos.z, o.vel ? o.vel.x : 0, o.vel ? o.vel.z : 0, oRad, 1.0);
      }

      if (ambientTraffic && ambientTraffic.length) {
        for (let i = 0; i < ambientTraffic.length; i++) {
          const tc = ambientTraffic[i];
          if (!tc) continue;
          const ddx = tc.x - S.px, ddz = tc.z - S.pz;
          if (ddx * ddx + ddz * ddz > 22 * 22) continue;
          const oFx = -Math.sin(tc.yaw || 0), oFz = -Math.cos(tc.yaw || 0);
          const oSpd = tc.speed || 0;
          rvoAgainst(tc.x, tc.z, oFx * oSpd, oFz * oSpd, tc.hx || 0.95, 0.85);
        }
      }
      steerBias = S.steer;
      centerBlocked = S.block;

      if (centerBlocked > 0.35 && Math.abs(steerBias) < 0.15) {
        steerBias = (sim._simId & 1 ? 1 : -1) * centerBlocked * 0.75;
      }

      res.steerDelta = clamp(steerBias, -0.85, 0.85);
      res.brakeFactor = centerBlocked > 0.65 ? clamp((centerBlocked - 0.55) * 1.4, 0, 0.75) : 0;
      return res;
    }

    function hasPoliceLOS(sim, playerSim, track) {
      if (!sim || !sim.pos || !playerSim || !playerSim.pos) return false;
      const dx = playerSim.pos.x - sim.pos.x;
      const dz = playerSim.pos.z - sim.pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 >= EVADE_LOS_DIST * EVADE_LOS_DIST) return false;
      if (d2 <= 22.0 * 22.0) return true;
      if (track && typeof track.collidersNear === 'function') {
        const mx = (sim.pos.x + playerSim.pos.x) * 0.5;
        const mz = (sim.pos.z + playerSim.pos.z) * 0.5;
        const cols = track.collidersNear(mx, mz);
        if (cols && cols.length) {
          const dist = Math.sqrt(d2);
          const dirX = dx / dist, dirZ = dz / dist;
          for (let i = 0; i < cols.length; i++) {
            const c = cols[i];
            if (!c || !c.solid || (c.hy || 0) < 2.4) continue;
            const t = rayHitsCollider(sim.pos.x, sim.pos.z, dirX, dirZ, dist - 1.5, c, -0.2);
            if (t > 1.5) return false;
          }
        }
      }
      return true;
    }

    function deployRoadblockAhead(playerSim, track) {
      if (!playerSim || !playerSim.pos) return false;
      const pvx = playerSim.vel ? playerSim.vel.x : 0;
      const pvz = playerSim.vel ? playerSim.vel.z : 0;
      const pSpd = hypot2(pvx, pvz);
      let dirX, dirZ;
      if (pSpd > 2.0) {
        dirX = pvx / pSpd;
        dirZ = pvz / pSpd;
      } else {
        const pyaw = playerSim.yaw || 0;
        dirX = -Math.sin(pyaw);
        dirZ = -Math.cos(pyaw);
      }

      // 75-95 m ahead, following the road the player is on: march along it in short steps and
      // re-snap each step, so the block lands across this street (not on a side street at the next
      // corner) and faces along it. nearestRoadPoint gives the segment yaw, not a tangent, so the old
      // code never turned the barricade to the road at all.
      const aheadDist = 75 + ((heat._rbCycle % 5) * 5);
      heat._rbCycle++;
      let rbX = playerSim.pos.x + dirX * aheadDist;
      let rbZ = playerSim.pos.z + dirZ * aheadDist;
      let rbYaw = Math.atan2(-dirX, -dirZ);

      const g = track && track.region && track.region.ground;
      if (g && typeof g.nearestRoadPoint === 'function') {
        let cx = playerSim.pos.x, cz = playerSim.pos.z, hx = dirX, hz = dirZ;
        let ok = true;
        const STEP = 12;
        for (let walked = 0; walked < aheadDist && ok; walked += STEP) {
          const snap = g.nearestRoadPoint(cx + hx * STEP, cz + hz * STEP, true);
          if (!snap || !Number.isFinite(snap.x) || hypot2(snap.x - (cx + hx * STEP), snap.z - (cz + hz * STEP)) > 14) { ok = false; break; }
          let tx = -Math.sin(snap.yaw || 0), tz = -Math.cos(snap.yaw || 0);
          if (tx * hx + tz * hz < 0) { tx = -tx; tz = -tz; }
          // keep going straight through junctions: only follow the road if it bends gently
          if (tx * hx + tz * hz > 0.7) { hx = tx; hz = tz; }
          cx = snap.x; cz = snap.z;
        }
        if (ok) {
          rbX = cx; rbZ = cz;
          rbYaw = Math.atan2(-hx, -hz);
        } else {
          // the road ends or turns sharply ahead: no believable spot for a block this time
          return false;
        }
      }

      const rbY = sampleGroundY(track, rbX, rbZ, playerSim.pos.y || 0);
      heat.roadblock.active = true;
      heat.roadblock.triggered = false;
      heat.roadblock.age = 0;
      heat.roadblock.x = rbX;
      heat.roadblock.y = rbY;
      heat.roadblock.z = rbZ;
      heat.roadblock.yaw = rbYaw;
      heat.roadblockActive = true;

      if (roadblockVis) {
        roadblockVis.root.position.set(rbX, rbY, rbZ);
        roadblockVis.root.rotation.set(0, rbYaw, 0);
        roadblockVis.root.visible = true;
      }
      staffRoadblock(playerSim, rbX, rbY, rbZ, rbYaw);
      emitDispatchEvent('roadblock_ahead', true);
      return true;
    }

    function applySpikeStripPunctures(playerSim, pSpd) {
      const pYaw = playerSim.yaw || 0;
      const pFx = -Math.sin(pYaw), pFz = -Math.cos(pYaw);
      const pvx = playerSim.vel ? playerSim.vel.x : 0;
      const pvz = playerSim.vel ? playerSim.vel.z : 0;
      const fwdDot = pvx * pFx + pvz * pFz;
      const isReversing = fwdDot < -1.5;
      const isHighSpeed = pSpd > 22.0;

      if (isReversing || isHighSpeed) {
        if (typeof playerSim.punctureAllTires === 'function') {
          playerSim.punctureAllTires();
        } else if (typeof playerSim.punctureTire === 'function') {
          playerSim.punctureTire(0);
          playerSim.punctureTire(1);
          playerSim.punctureTire(2);
          playerSim.punctureTire(3);
        }
      } else {
        if (typeof playerSim.punctureFrontTires === 'function') {
          playerSim.punctureFrontTires();
        } else if (typeof playerSim.punctureTire === 'function') {
          playerSim.punctureTire(0);
          playerSim.punctureTire(1);
        }
      }
    }

    function recycleUnit(e, playerSim) {
      if (!currentTrack || !playerSim || !playerSim.pos || !e.sim) return;
      const sp = pickPoliceSpawn(playerSim, heat.lkpX, heat.lkpZ);
      e.sim.reset({ x: sp.x, y: sp.y, z: sp.z, yaw: sp.yaw });
      e.lostT = 0;
      e.stallT = 0;
      e.bestD = Infinity;
      e.seizedT = 0;
      e.searchSet = false;
      e.reverseTimer = 0;
      e.stuckTimer = 0;
      heat._respawnCd = 1.2;
    }

    function updateHeatAndRoadblock(dt, playerSim, track) {
      if (heat._dispatchClearNextStep) {
        heat.dispatchEvent = null;
        heat._dispatchClearNextStep = false;
      } else if (heat.dispatchEvent != null) {
        heat._dispatchClearNextStep = true;
      }

      if (mode !== 'POLICE' || heat.heatLevel <= 0 || !playerSim || !playerSim.pos) {
        heat.activeUnits = 0;
        heat.evading = false;
        heat.bustedProgress = 0;
        heat.busted = false;
        heat._bustedNotified = false;
        if (heat.roadblock.active) deactivateRoadblock();
        return;
      }

      if (track) currentTrack = track;
      const targetUnits = clamp(heat.heatLevel, 1, 5);
      if (vehicles.length < targetUnits && currentTrack) {
        ensurePoliceUnitsForHeat(heat.heatLevel, playerSim);
      }
      if (heat._recycleBase) {
        // cars that were already in the world (parked rivals) join the chase from a believable place
        heat._recycleBase = false;
        for (let i = 0; i < heat._baseCount && i < vehicles.length; i++) {
          const bs = vehicles[i].sim;
          if (bs && bs.pos && hypot2(bs.pos.x - playerSim.pos.x, bs.pos.z - playerSim.pos.z) > 150) recycleUnit(vehicles[i], playerSim);
        }
        heat._respawnCd = 0;
      }

      let activeCount = 0;
      let anySpotted = false;
      let anyWithinBust = false;
      const bustD2 = BUSTED_PROX_DIST * BUSTED_PROX_DIST;
      heat._respawnCd = Math.max(0, heat._respawnCd - dt);

      for (let i = 0; i < vehicles.length; i++) {
        const e = vehicles[i];
        const s = e.sim;
        if (!s || !s.pos) continue;
        const dx = playerSim.pos.x - s.pos.x;
        const dz = playerSim.pos.z - s.pos.z;
        const d2 = dx * dx + dz * dz;
        if (s.engineSeized) {
          // a wrecked cruiser is replaced by a fresh unit once it is out of the way
          e.seizedT += dt;
          if (e.seizedT > 8 && d2 > 70 * 70 && heat._respawnCd <= 0) recycleUnit(e, playerSim);
          continue;
        }
        e.seizedT = 0;
        activeCount++;
        let sees = false;
        if (d2 <= bustD2) {
          anyWithinBust = true;
          sees = true;
        } else if (hasPoliceLOS(s, playerSim, track)) {
          sees = true;
        }
        if (sees) { anySpotted = true; e.lostT = 0; } else { e.lostT += dt; }
        // "stalled" while chasing = not getting any closer to the player for a while (stuck on a
        // wall, lost in a dead end, circling), measured by distance progress rather than speed.
        // While searching, units legitimately sweep around the last known position, so there it
        // only means sitting still; and "too far" is measured from the search area, not from the
        // live player position they don't know (otherwise they were recycled every few seconds).
        let recycle;
        if (heat.seenAgo > 2) {
          e.bestD = Infinity;
          const spdU = s.vel ? hypot2(s.vel.x, s.vel.z) : 0;
          e.stallT = spdU < 2 ? e.stallT + dt : Math.max(0, e.stallT - dt * 2);
          const lx = s.pos.x - heat.lkpX, lz = s.pos.z - heat.lkpZ;
          const farR = heat.searchRadius + 150;
          recycle = (lx * lx + lz * lz > farR * farR && e.lostT > 6) || (e.stallT > 6 && e.lostT > 4);
        } else {
          const dNow = Math.sqrt(d2);
          if (!(e.bestD < Infinity) || dNow < e.bestD - 8) { e.bestD = dNow; e.stallT = 0; }
          else if (d2 > 20 * 20) e.stallT += dt;
          recycle = (d2 > POLICE_RECYCLE_DIST * POLICE_RECYCLE_DIST && e.lostT > 6) || (e.stallT > 7 && e.lostT > 4);
        }
        // units that fell far behind or got stuck re-enter near the search area, out of view
        if (heat._respawnCd <= 0 && recycle && !e.rbHold) {
          recycleUnit(e, playerSim);
        }
      }
      heat.activeUnits = activeCount;
      let nearestD2 = Infinity;
      heat._nearestIdx = -1;
      for (let i = 0; i < vehicles.length; i++) {
        const s = vehicles[i].sim;
        if (!s || !s.pos || s.engineSeized) continue;
        const ddx = playerSim.pos.x - s.pos.x, ddz = playerSim.pos.z - s.pos.z;
        if (ddx * ddx + ddz * ddz < nearestD2) { nearestD2 = ddx * ddx + ddz * ddz; heat._nearestIdx = i; }
      }

      heat.trackT = Math.max(0, (heat.trackT || 0) - dt);
      if (anySpotted || heat.trackT > 0) {
        if (anySpotted && heat.seenAgo > 2.0 && heat.heatLevel > 0 && heat._lostSightNotified) emitDispatchEvent('spotted', true);
        heat.seenAgo = 0;
        heat._lostSightNotified = false;
        heat.lkpX = playerSim.pos.x;
        heat.lkpZ = playerSim.pos.z;
      } else {
        heat.seenAgo += dt;
        if (!heat._lostSightNotified && heat.seenAgo > 2.0) {
          heat._lostSightNotified = true;
          emitDispatchEvent('heat_cooled', true);
        }
      }
      heat.searchRadius = searchRadiusForStars(heat.heatLevel);

      // Escape: stay unseen for the escape time. Inside the search area the clock runs slowly, so
      // hiding right where you were last seen rarely works; getting out of the area does.
      heat.evading = heat.seenAgo > 2.0;
      if (heat.evading) {
        const ldx = playerSim.pos.x - heat.lkpX, ldz = playerSim.pos.z - heat.lkpZ;
        const outside = ldx * ldx + ldz * ldz > heat.searchRadius * heat.searchRadius;
        heat.evadeTimer = Math.max(0, heat.evadeTimer - dt * (outside ? 1.0 : 0.35));
        if (heat.evadeTimer <= 0) {
          emitDispatchEvent('evaded', true);
          const ev = heat.dispatchEvent;
          clearHeat();
          heat.dispatchEvent = ev; // keep "evaded" rather than the generic "heat cleared"
          heat._dispatchClearNextStep = true;
          return;
        }
      } else {
        heat.evadeMaxTime = evadeDurationForLevel(heat.heatLevel);
        heat.evadeTimer = heat.evadeMaxTime;
      }

      // Busted meter (3.5 s while pinned < 1.6 m/s with cruiser within 6.5 m)
      const pSpd = playerSim.vel ? hypot2(playerSim.vel.x, playerSim.vel.z) : 0;
      if (anyWithinBust && pSpd < BUSTED_SPEED_MAX) {
        heat.bustedProgress = clamp(heat.bustedProgress + dt / BUSTED_DURATION, 0, 1);
        if (heat.bustedProgress >= 1) {
          heat.busted = true;
          if (!heat._bustedNotified) {
            heat._bustedNotified = true;
            emitDispatchEvent('busted', true);
          }
        }
      } else {
        heat.bustedProgress = 0;
        heat.busted = false;
        heat._bustedNotified = false;
      }

      // F05: Roadblock + Spike Strip lifecycle & OBB puncture test (Heat >= 3)
      if (heat.heatLevel >= 3) {
        if (heat.roadblock.active) {
          const rb = heat.roadblock;
          rb.age += dt;
          heat._rbFlashPhase += dt * 11.0;
          if (roadblockVis) roadblockVis.setFlash(heat._rbFlashPhase);

          const rdx = playerSim.pos.x - rb.x;
          const rdz = playerSim.pos.z - rb.z;
          const distSq = rdx * rdx + rdz * rdz;

          if (!rb.triggered && pSpd > SPIKE_MIN_SPEED && distSq < 12 * 12) {
            const cosY = Math.cos(rb.yaw);
            const sinY = Math.sin(rb.yaw);
            const lx = rdx * cosY - rdz * sinY;
            const lz = rdx * sinY + rdz * cosY;
            const pHW = (playerSim.spec && playerSim.spec.halfWidth) ? playerSim.spec.halfWidth : 0.95;
            const pHL = (playerSim.spec && playerSim.spec.halfLength) ? playerSim.spec.halfLength : 2.3;
            if (Math.abs(lx) <= SPIKE_STRIP_HALF_W + pHW && Math.abs(lz) <= SPIKE_STRIP_HALF_D + pHL * 0.5) {
              applySpikeStripPunctures(playerSim, pSpd);
              rb.triggered = true;
              emitDispatchEvent('spike_hit', true);
            }
          }

          const despawnDist = rb.triggered ? 45.0 : 135.0;
          if (rb.age > 35.0 || distSq > despawnDist * despawnDist) {
            deactivateRoadblock();
            heat._rbCooldown = heat.heatLevel >= 5 ? 11.0 : (heat.heatLevel === 4 ? 17.0 : 24.0);
          }
        } else {
          heat._rbCooldown = Math.max(0, heat._rbCooldown - dt);
          if (heat._rbCooldown <= 0 && !heat.evading && pSpd > 4.0) {
            if (!deployRoadblockAhead(playerSim, track)) heat._rbCooldown = 2.0;
          }
        }
      } else if (heat.roadblock.active) {
        deactivateRoadblock();
      }
    }

    function computeInputForAI(entry, dt, playerSim, allSims, track, walkers, ambientTraffic, unitIndex) {
      const sim = entry.sim;
      if (mode === 'IDLE') {
        return setInput(0, 0.45, 0, 1);
      }

      const spd = hypot2(sim.vel.x, sim.vel.z);
      if (entry.reverseTimer > 0) {
        entry.reverseTimer -= dt;
        return setInput(0, 0.9, 0.85 * (entry.reverseSign || 1), 0);
      }

      if (mode === 'TRAFFIC') {
        let path = entry.path;
        if ((!path || path.length === 0) && track) {
          path = assignNewPath(entry, track, sim.pos.x, sim.pos.z, 7);
        }
        if (!path || path.length === 0) {
          return setInput(0.35, 0, 0.25, 0);
        }
        if (entry.wpIdx >= path.length) {
          if (track && typeof track.buildRoadPath === 'function') {
            path = assignNewPath(entry, track, sim.pos.x, sim.pos.z, 13);
          } else {
            entry.wpIdx = 0;
          }
        }

        // Speed-scaled lookahead (5.5–16 m) along pre-smoothed Bézier lane path
        const lookahead = clamp(spd * 0.62, 5.5, 16);
        let nav = _navScratch;
        for (let step = 0; step < 5; step++) {
          const idx = entry.wpIdx % path.length;
          const wp = path[idx];
          const prevWp = idx > 0 ? path[idx - 1] : wp;
          nav = computeSteerToward(sim, wp.x, wp.z, _navScratch, prevWp.x, prevWp.z);
          if (nav.dist < lookahead && entry.wpIdx + 1 < path.length) {
            entry.wpIdx = entry.wpIdx + 1;
          } else {
            if (nav.dist < lookahead) entry.wpIdx = entry.wpIdx + 1;
            break;
          }
        }

        const fxCar = -Math.sin(sim.yaw || 0);
        const fzCar = -Math.cos(sim.yaw || 0);
        const myHL = (sim.spec && sim.spec.halfLength) ? sim.spec.halfLength : 2.3;
        let bestGap = Infinity;
        let leadSpd = 0;
        let walkerGap = Infinity;
        let redOrYellowAhead = false;

        // PROP-036: committedSig state machine (approaching -> committed -> cleared)
        if (entry.committedSigTimer > 0) {
          entry.committedSigTimer -= dt;
          if (entry.committedSigTimer <= 0) entry.committedSig = 'none';
        }
        if (track && typeof track.signalAhead === 'function') {
          const sig = track.signalAhead(sim.pos.x, sim.pos.z, fxCar, fzCar);
          if (sig) {
            const edgeNow = findNearestRoadEdge(entry, track, sim.pos.x, sim.pos.z);
            const roadHalfW = (edgeNow && Number.isFinite(edgeNow.width)) ? edgeNow.width * 0.5 : 6.0;
            const stopLineBack = clamp(roadHalfW + 2.2, 6.2, 9.6);
            const stopDist = sig.dist - stopLineBack - myHL;
            const comfBrakeDist = (spd * spd) / (2 * 4.5) + 1.5;

            if (sig.phase === 'green') {
              if (stopDist < 0.5) {
                entry.committedSig = 'committed';
                entry.committedSigTimer = 3.2;
              } else {
                entry.committedSig = 'approaching';
              }
            } else if (sig.phase === 'yellow') {
              if (entry.committedSig === 'committed' || stopDist <= comfBrakeDist * 0.75) {
                entry.committedSig = 'committed';
                entry.committedSigTimer = 3.2;
              } else if (stopDist > 0 && stopDist < 48) {
                entry.committedSig = 'approaching';
                redOrYellowAhead = stopDist < 22;
                if (stopDist < bestGap) { bestGap = Math.max(0.1, stopDist); leadSpd = 0; }
              }
            } else {
              // Red phase: never slam brakes if already committed past stop line
              if (entry.committedSig !== 'committed' && stopDist > -1.2 && stopDist < 48) {
                entry.committedSig = 'approaching';
                redOrYellowAhead = stopDist < 22;
                const g = Math.max(0.05, stopDist);
                if (g < bestGap) { bestGap = g; leadSpd = 0; }
              }
            }
          } else if (entry.committedSig === 'committed') {
            entry.committedSig = 'cleared';
            entry.committedSigTimer = 0.4;
          }
        }

        // Frontal corridor: other physics sims
        for (let i = 0; i < allSims.length; i++) {
          const o = allSims[i];
          if (!o || o === sim || !o.pos) continue;
          const dx = o.pos.x - sim.pos.x, dz = o.pos.z - sim.pos.z;
          if (dx * dx + dz * dz > 40 * 40) continue;
          const along = dx * fxCar + dz * fzCar;
          if (along <= 0) continue;
          const lat = Math.abs(dx * fzCar - dz * fxCar);
          if (lat < 2.6) {
            const oHL = (o.spec && o.spec.halfLength) ? o.spec.halfLength : 2.3;
            const g = along - myHL - oHL;
            if (g < bestGap) {
              bestGap = g;
              leadSpd = o.vel ? Math.max(0, o.vel.x * fxCar + o.vel.z * fzCar) : 0;
            }
          }
        }

        // Frontal corridor: walkers
        if (walkers) {
          for (let i = 0; i < walkers.length; i++) {
            const w = walkers[i];
            if (!w) continue;
            const dx = w.x - sim.pos.x, dz = w.z - sim.pos.z;
            if (dx * dx + dz * dz > 36 * 36) continue;
            const along = dx * fxCar + dz * fzCar;
            if (along <= 0) continue;
            const lat = Math.abs(dx * fzCar - dz * fxCar);
            if (lat < 2.25) {
              const g = along - myHL - 1.35;
              if (g < walkerGap) walkerGap = g;
              if (g < bestGap) { bestGap = g; leadSpd = 0; }
            }
          }
        }

        // Frontal corridor: ambient traffic
        if (ambientTraffic && ambientTraffic.length) {
          for (let i = 0; i < ambientTraffic.length; i++) {
            const tc = ambientTraffic[i];
            if (!tc) continue;
            const dx = tc.x - sim.pos.x, dz = tc.z - sim.pos.z;
            if (dx * dx + dz * dz > 42 * 42) continue;
            const along = dx * fxCar + dz * fzCar;
            if (along <= 0) continue;
            const lat = Math.abs(dx * fzCar - dz * fxCar);
            const tcW = tc.hx || 0.95;
            if (lat < tcW + 1.45) {
              const tcHL = tc.hz || 2.3;
              const g = along - myHL - tcHL;
              if (g < bestGap) {
                bestGap = g;
                const tFx = -Math.sin(tc.yaw || 0), tFz = -Math.cos(tc.yaw || 0);
                leadSpd = Math.max(0, (tFx * fxCar + tFz * fzCar) * (tc.speed || 0));
              }
            }
          }
        }

        // Frontal corridor: curb-parked vehicles (A43/P82: project rotated OBB into AI's frame)
        if (track && typeof track.collidersNear === 'function') {
          const nearCols = track.collidersNear(sim.pos.x, sim.pos.z);
          if (nearCols && nearCols.length) {
            const myHW = (sim.spec && sim.spec.halfWidth) ? sim.spec.halfWidth : 0.95;
            for (let i = 0; i < nearCols.length; i++) {
              const col = nearCols[i];
              if (!col || col.label !== 'parked') continue;
              const dx = col.cx - sim.pos.x, dz = col.cz - sim.pos.z;
              if (dx * dx + dz * dz > 36 * 36) continue;
              const along = dx * fxCar + dz * fzCar;
              if (along <= 0) continue;
              const lat = Math.abs(dx * fzCar - dz * fxCar);
              const relYaw = (col.yaw || 0) - (sim.yaw || 0);
              const cRel = Math.abs(Math.cos(relYaw));
              const sRel = Math.abs(Math.sin(relYaw));
              const hx = col.hx || 1.1;
              const hz = col.hz || 2.3;
              const projLat = hx * cRel + hz * sRel;
              const projAlong = hx * sRel + hz * cRel;
              if (lat < projLat + myHW) {
                const g = along - myHL - projAlong;
                if (g < bestGap) { bestGap = g; leadSpd = 0; }
              }
            }
          }
        }

        // PROP-036: Lateral TTC avoidance against cross-traffic (prevents T-boning at intersections)
        const latTTCGap = evaluateLateralTTC(entry, sim, fxCar, fzCar, myHL, track, allSims, ambientTraffic);
        if (latTTCGap < bestGap) {
          bestGap = latTTCGap;
          leadSpd = 0;
        }

        let targetSpd = Math.abs(nav.err) > 0.65 ? 10.0 : 17.5;
        let waitingForTraffic = redOrYellowAhead || latTTCGap < 15.0;
        if (bestGap < Infinity) {
          const safeGap = Math.max(0, bestGap - (walkerGap === bestGap ? 2.8 : 1.6));
          const idmSpd = safeGap <= 0.5 ? 0 : Math.min(targetSpd, Math.sqrt(2 * 4.2 * safeGap) + leadSpd * 0.5);
          if (idmSpd < targetSpd) targetSpd = idmSpd;
          // PROP-043: Queue hysteresis — any vehicle/pedestrian within 15 m frontal corridor counts as waiting in queue
          if (bestGap < 15.0 && targetSpd < 2.2) waitingForTraffic = true;
        }
        if (walkerGap < 10.0 && spd > 1.2) {
          return setInput(0, clamp(0.45 + spd * 0.08, 0.45, 1.0), nav.steer, walkerGap < 4.0 && spd < 3.5 ? 1 : 0);
        }

        // PROP-043: Queue hysteresis on stuckTimer + rear clearance check before reversing
        if (!waitingForTraffic && spd < 1.0 && !sim.engineSeized) {
          entry.stuckTimer += dt;
          if (entry.stuckTimer > 2.6) {
            if (isRearClear(sim, fxCar, fzCar, myHL, allSims, ambientTraffic, walkers, track)) {
              entry.reverseSign = -(entry.reverseSign || 1);
              entry.reverseTimer = 1.6;
              entry.stuckTimer = 0;
              return setInput(0, 0.9, 0.85 * entry.reverseSign, 0);
            }
            // Rear is blocked by a follower — hold patiently instead of backing into them
            entry.stuckTimer = 1.8;
          }
        } else {
          entry.stuckTimer = Math.max(0, entry.stuckTimer - dt * 2.0);
        }

        if (targetSpd < 0.8 && spd < 1.4) {
          return setInput(0, 0, nav.steer, 1);
        }
        const overspeed = spd - targetSpd;
        return setInput(
          overspeed < 0 ? clamp((-overspeed) * 0.12 + 0.18, 0.12, 0.72) : 0,
          overspeed > 0.8 ? clamp(overspeed * 0.14, 0.15, 0.92) : 0,
          nav.steer,
          0
        );
      }

      // only a unit that is trying to drive counts as stuck: one parked beside a stopped suspect on
      // purpose used to back away from the arrest every 2 s
      if (spd < 1.0 && !sim.engineSeized && (entry.lastThrottle || 0) > 0.15) {
        entry.stuckTimer += dt;
        if (entry.stuckTimer > 2.2) {
          const fxCar = -Math.sin(sim.yaw || 0);
          const fzCar = -Math.cos(sim.yaw || 0);
          const myHL = (sim.spec && sim.spec.halfLength) ? sim.spec.halfLength : 2.3;
          if (isRearClear(sim, fxCar, fzCar, myHL, allSims, ambientTraffic, walkers, track)) {
            entry.reverseSign = -(entry.reverseSign || 1);
            entry.reverseTimer = 1.8;
            entry.stuckTimer = 0;
            return setInput(0, 0.9, 0.85 * entry.reverseSign, 0);
          }
          entry.stuckTimer = 1.6;
        }
      } else {
        entry.stuckTimer = Math.max(0, entry.stuckTimer - dt * 2);
      }

      if (mode === 'CHASE') {
        const distP = hypot2(playerSim.pos.x - sim.pos.x, playerSim.pos.z - sim.pos.z);
        const leadT = clamp(distP / 30, 0.08, 1.1);
        const tx = playerSim.pos.x + playerSim.vel.x * leadT;
        const tz = playerSim.pos.z + playerSim.vel.z * leadT;
        const goal = routeTarget(entry, track, tx, tz);
        const nav = computeSteerToward(sim, goal.x, goal.z, _navScratch);
        const avoid = computePursuitAvoidance(sim, playerSim, track, allSims, ambientTraffic, _pursuitAvoidScratch);
        const sharp = Math.abs(nav.err) > 1.05;
        return setInput(
          avoid.brakeFactor > 0.3 ? 0.2 : (sharp ? 0.48 : 0.94),
          Math.max(avoid.brakeFactor, sharp && spd > 14 ? 0.45 : 0),
          clamp(nav.steer + avoid.steerDelta, -1, 1),
          (sharp && spd > 12) ? 1 : 0
        );
      }

      if (mode === 'POLICE') {
        // cruisers parked across the road at a roadblock stay put until it is lifted
        if (entry.rbHold) {
          // ...unless the suspect stopped right at the block: then they get out of position to arrest
          const pS = playerSim.vel ? hypot2(playerSim.vel.x, playerSim.vel.z) : 0;
          const dP = hypot2(playerSim.pos.x - sim.pos.x, playerSim.pos.z - sim.pos.z);
          // a driver who stops in front of the barricade gets the officers coming for them, not a standoff
          // (the barricade is between them and the suspect, so the block is lifted and they drive up)
          if (pS < 3.5 && dP < 70) { if (heat.roadblock.active) deactivateRoadblock(); entry.rbHold = false; }
          else return setInput(0, 1, 0, 1);
        }
        // F04: Escalating tactical pursuit by heatLevel (1..5)
        const hl = heat.heatLevel || 1;
        const uIdx = unitIndex || 0;
        const distP = hypot2(playerSim.pos.x - sim.pos.x, playerSim.pos.z - sim.pos.z);
        const pFwdX = -Math.sin(playerSim.yaw || 0);
        const pFwdZ = -Math.cos(playerSim.yaw || 0);
        const pRightX = Math.cos(playerSim.yaw || 0);
        const pRightZ = -Math.sin(playerSim.yaw || 0);
        const sideSign = (uIdx % 2 === 0 ? -1 : 1);

        // Nobody has eyes on the player (radio included): drive to the last sighting and sweep the
        // streets around it instead of homing in on a position the police can't know.
        if (heat.heatLevel > 0 && heat.seenAgo > 2.0) {
          entry.searchT -= dt;
          const sdx = entry.searchX - sim.pos.x, sdz = entry.searchZ - sim.pos.z;
          if (!entry.searchSet || entry.searchT <= 0 || sdx * sdx + sdz * sdz < 18 * 18) {
            entry.searchSet = true;
            entry.searchT = 14;
            let gx = heat.lkpX, gz = heat.lkpZ;
            if (entry._firstSearchDone) {
              const r = heat.searchRadius * (0.35 + ((uIdx * 0.37 + heat.seenAgo * 0.13) % 0.6));
              const a = (uIdx * 2.4) + heat.seenAgo * 0.21;
              gx += Math.cos(a) * r;
              gz += Math.sin(a) * r;
            }
            entry._firstSearchDone = true;
            // search points sit on the street, so units sweep roads instead of nosing into buildings
            const g = track && track.region && track.region.ground;
            if (g && typeof g.nearestRoadPoint === 'function') {
              const rp = g.nearestRoadPoint(gx, gz, true);
              if (rp && Number.isFinite(rp.x)) { gx = rp.x; gz = rp.z; }
            }
            entry.searchX = gx;
            entry.searchZ = gz;
          }
          const goalS = routeTarget(entry, track, entry.searchX, entry.searchZ);
          const navS = computeSteerToward(sim, goalS.x, goalS.z, _navScratch);
          const avoidS = computePursuitAvoidance(sim, playerSim, track, allSims, ambientTraffic, _pursuitAvoidScratch);
          const sharpS = Math.abs(navS.err) > 1.0;
          const cruise = spd > 15 ? 0 : (sharpS ? 0.4 : 0.66);
          return setInput(
            avoidS.brakeFactor > 0.3 ? 0.15 : cruise,
            Math.max(avoidS.brakeFactor, spd > 17 ? 0.3 : 0, sharpS && spd > 11 ? 0.35 : 0),
            clamp(navS.steer + avoidS.steerDelta, -1, 1),
            0
          );
        }
        entry._firstSearchDone = false;

        // The player has stopped (or is crawling): pull up beside them and hold, which is what lets
        // an arrest happen, instead of ramming a parked car at full throttle.
        // A player on foot is never rammed: the units pull up next to them the same way.
        const pSpdNow = playerSim.vel ? hypot2(playerSim.vel.x, playerSim.vel.z) : 0;
        if ((pSpdNow < 3.5 && distP < 45) || (playerSim.onFoot && distP < 90)) {
          // the closest unit pulls up right beside the player; the others park behind it
          const rank = uIdx === heat._nearestIdx ? 0 : 1 + (uIdx % 3);
          const back = 1.0 + rank * 5.0;
          // A player pressed against a wall has no room on that side: a unit aiming for a spot inside
          // the building circles at 15-20 m and never gets close enough to make the arrest. Take the
          // other side, or pull up right behind, whichever is clear (re-checked every second).
          entry.slotT -= dt;
          if (entry.slotT <= 0) {
            entry.slotT = 1.0;
            entry.slotSide = 0;
            for (let k = 0; k < 2; k++) {
              const side = k === 0 ? sideSign : -sideSign;
              const cx = playerSim.pos.x + pRightX * side * 3.4 - pFwdX * back;
              const cz = playerSim.pos.z + pRightZ * side * 3.4 - pFwdZ * back;
              if (!spotBlocked(track, cx, cz, 1.2)) { entry.slotSide = side; break; }
            }
          }
          const slotLat = entry.slotSide * 3.4;
          const slotBack = entry.slotSide === 0 ? 6.0 + rank * 5.5 : back;
          const sx = playerSim.pos.x + pRightX * slotLat - pFwdX * slotBack;
          const sz = playerSim.pos.z + pRightZ * slotLat - pFwdZ * slotBack;
          const navA = computeSteerToward(sim, sx, sz, _navScratch);
          const dStop = hypot2(sx - sim.pos.x, sz - sim.pos.z);
          if (distP < BUSTED_PROX_DIST - 1.0 || dStop < 2.5) {
            return setInput(0, 1, navA.steer, spd < 1 ? 1 : 0);
          }
          // A unit that overshot and has its spot right behind it backs up to it, as a driver would,
          // instead of a U-turn on full lock that wedges it against the kerb or a wall 15-20 m away.
          if (Math.abs(navA.err) > 2.1 && dStop < 26 && !playerSim.onFoot) {
            const rearOff = Math.PI - Math.abs(navA.err);
            const rs = -Math.sign(navA.err) * clamp(rearOff * 1.6, 0, 1);
            return setInput(0, spd < 4.5 ? 0.8 : 0, rs, 0);
          }
          let wantSpd = playerSim.onFoot ? clamp(dStop * 0.4, 2.5, 13) : clamp(dStop * 0.55, 2.5, 13);
          const avoidA = computePursuitAvoidance(sim, playerSim, track, allSims, ambientTraffic, _pursuitAvoidScratch);
          // the suspect's empty car is in the way: slow down and go round it instead of shoving it
          let carSteer = 0;
          const pc = playerSim.onFoot ? playerSim.car : null;
          if (pc && pc.pos) {
            const ufx = -Math.sin(sim.yaw || 0), ufz = -Math.cos(sim.yaw || 0);
            const cdx = pc.pos.x - sim.pos.x, cdz = pc.pos.z - sim.pos.z;
            const along = cdx * ufx + cdz * ufz;
            const lat = cdx * -ufz + cdz * ufx; // >0 on the right
            if (along > 0 && along < 8 + spd * 1.6 && Math.abs(lat) < 3.4) {
              carSteer = (lat >= 0 ? -1 : 1) * clamp(1.15 - Math.abs(lat) / 3.4, 0.35, 1);
              wantSpd = Math.min(wantSpd, clamp(along * 0.5, 2.5, 7));
            }
          }
          // Creeping up to a stopped suspect, a whisker touching the wall or kerb next to them must not
          // hold the car at a standstill (throttle and brake fighting, then backing off): below walking
          // pace a bump is harmless, so the avoidance only brakes once the unit is really moving.
          const avoidBrake = spd > 5 ? avoidA.brakeFactor : avoidA.brakeFactor * clamp((spd - 1.5) / 3.5, 0, 1);
          return setInput(
            spd < wantSpd ? clamp((wantSpd - spd) * 0.15 + 0.2, 0.2, 0.75) : 0,
            Math.max(avoidBrake, spd > wantSpd + 1 ? clamp((spd - wantSpd) * 0.12, 0.2, 1) : 0),
            clamp(navA.steer + avoidA.steerDelta * 0.6 + carSteer, -1, 1),
            0
          );
        }
        let tx, tz;
        let throttleCap = 1.0;

        if (hl <= 1) {
          // Heat 1: 1 cruiser tailing behind player with pursuit pressure
          const tailDist = 6.5 + uIdx * 5.0;
          const leadT = clamp(distP / 34, 0.08, 0.9);
          tx = playerSim.pos.x - pFwdX * tailDist + playerSim.vel.x * leadT * 0.6;
          tz = playerSim.pos.z - pFwdZ * tailDist + playerSim.vel.z * leadT * 0.6;
          throttleCap = 0.92;
        } else if (hl === 2 || (hl === 3 && uIdx < 2)) {
          // Heat 2 (and Heat 3 units 0-1): alternating left/right rear-quarter PIT maneuvers
          if (distP > 13.0) {
            const leadT = clamp(distP / 32, 0.1, 1.0);
            tx = playerSim.pos.x + playerSim.vel.x * leadT + pRightX * sideSign * 2.3;
            tz = playerSim.pos.z + playerSim.vel.z * leadT + pRightZ * sideSign * 2.3;
          } else {
            const pitLat = distP < 4.8 ? (sideSign * 0.45) : (sideSign * 1.95);
            tx = playerSim.pos.x - pFwdX * 1.45 + pRightX * pitLat + playerSim.vel.x * 0.14;
            tz = playerSim.pos.z - pFwdZ * 1.45 + pRightZ * pitLat + playerSim.vel.z * 0.14;
          }
        } else if (hl === 3) {
          // Heat 3 unit 2+: parallel flanker herding player toward roadblock
          const leadT = clamp(distP / 28, 0.12, 0.95);
          tx = playerSim.pos.x + pFwdX * 2.5 + pRightX * sideSign * 3.1 + playerSim.vel.x * leadT;
          tz = playerSim.pos.z + pFwdZ * 2.5 + pRightZ * sideSign * 3.1 + playerSim.vel.z * leadT;
        } else {
          // Heat 4 & 5: aggressive interceptors (+15% speed) with tight box-in flanking
          const leadScale = hl >= 5 ? 24 : 26;
          if (uIdx === 0) {
            // Lead front blocker: get ahead of player and cut across bow
            const aheadOff = distP < 12.0 ? 5.6 : 10.5;
            const leadT = clamp(distP / leadScale, 0.15, 1.05);
            tx = playerSim.pos.x + pFwdX * aheadOff + playerSim.vel.x * leadT;
            tz = playerSim.pos.z + pFwdZ * aheadOff + playerSim.vel.z * leadT;
          } else if (uIdx === 1 || uIdx === 2) {
            // Tight side box-in pinchers
            const pinchLat = distP < 6.0 ? (sideSign * 1.15) : (sideSign * 2.05);
            const fwdOff = hl >= 5 ? 1.1 : 0.2;
            const leadT = clamp(distP / leadScale, 0.1, 0.85);
            tx = playerSim.pos.x + pFwdX * fwdOff + pRightX * pinchLat + playerSim.vel.x * leadT * 0.7;
            tz = playerSim.pos.z + pFwdZ * fwdOff + pRightZ * pinchLat + playerSim.vel.z * leadT * 0.7;
          } else {
            // Rear-quarter PIT & tail pin
            const pitLat = distP < 5.0 ? (sideSign * 0.5) : (sideSign * 1.55);
            tx = playerSim.pos.x - pFwdX * 1.85 + pRightX * pitLat + playerSim.vel.x * 0.18;
            tz = playerSim.pos.z - pFwdZ * 1.85 + pRightZ * pitLat + playerSim.vel.z * 0.18;
          }
        }

        const goal = routeTarget(entry, track, tx, tz);
        const nav = computeSteerToward(sim, goal.x, goal.z, _navScratch);
        const avoid = computePursuitAvoidance(sim, playerSim, track, allSims, ambientTraffic, _pursuitAvoidScratch);
        const sharp = Math.abs(nav.err) > 1.08;
        return setInput(
          avoid.brakeFactor > 0.3 ? 0.25 : (sharp ? 0.54 : throttleCap),
          Math.max(avoid.brakeFactor, sharp && spd > 15 ? 0.40 : 0),
          clamp(nav.steer + avoid.steerDelta, -1, 1),
          (sharp && spd > 14) ? 1 : 0
        );
      }

      // DERBY: hunt nearest active rival (player or another AI); route via road graph when present
      let bestTarget = playerSim;
      let bestDist = Infinity;
      for (let i = 0; i < allSims.length; i++) {
        const cand = allSims[i];
        if (!cand || cand === sim || cand.engineSeized) continue;
        const d = hypot2(cand.pos.x - sim.pos.x, cand.pos.z - sim.pos.z);
        if (d < bestDist) {
          bestDist = d;
          bestTarget = cand;
        }
      }
      if (!bestTarget) bestTarget = playerSim;
      const leadT = clamp(bestDist / 28, 0.08, 0.85);
      const tx = bestTarget.pos.x + bestTarget.vel.x * leadT;
      const tz = bestTarget.pos.z + bestTarget.vel.z * leadT;
      const goal = (track && (track.roadGraph || track.routeToward))
        ? routeTarget(entry, track, tx, tz)
        : (_routedScratch.x = tx, _routedScratch.z = tz, _routedScratch);
      const nav = computeSteerToward(sim, goal.x, goal.z, _navScratch);
      const avoid = computePursuitAvoidance(sim, bestTarget, track, allSims, ambientTraffic, _pursuitAvoidScratch);
      const sharp = Math.abs(nav.err) > 1.1;
      return setInput(
        avoid.brakeFactor > 0.3 ? 0.25 : (sharp ? 0.52 : 0.98),
        Math.max(avoid.brakeFactor, sharp && spd > 15 ? 0.35 : 0),
        clamp(nav.steer + avoid.steerDelta, -1, 1),
        (sharp && spd > 14) ? 1 : 0
      );
    }

    function stepAll(dt, playerSim, track, extraSims, walkers, ambientTraffic, opts) {
      unitBuiltThisStep = false;
      allSimsScratch.length = 0;
      if (playerSim) allSimsScratch.push(playerSim);
      for (let i = 0; i < vehicles.length; i++) {
        allSimsScratch.push(vehicles[i].sim);
      }
      if (extraSims) {
        for (let i = 0; i < extraSims.length; i++) {
          if (extraSims[i]) allSimsScratch.push(extraSims[i]);
        }
      }

      updateHeatAndRoadblock(dt, playerSim, track);
      updateRetire(playerSim);
      sendBaseHome(playerSim);

      const focusX = playerSim && playerSim.pos ? playerSim.pos.x : 0;
      const focusZ = playerSim && playerSim.pos ? playerSim.pos.z : 0;
      const policeSpeedMult = (mode === 'POLICE' && heat.heatLevel >= 4) ? 1.15 : 1.0;

      for (let i = 0; i < vehicles.length; i++) {
        const entry = vehicles[i];
        entry.routed = false;
        const inp = limitRoutedSpeed(entry, computeInputForAI(entry, dt, playerSim, allSimsScratch, track, walkers, ambientTraffic, i), policeSpeedMult);
        if (mode !== 'IDLE' && mode !== 'TRAFFIC' && walkers && walkers.length) {
          const s = entry.sim;
          const vSpd = hypot2(s.vel.x, s.vel.z);
          if (vSpd > 2.5) {
            let nearestWalker = null;
            let nearestAlong = Infinity;
            let nearestLat = 0;
            let nearestSteer = inp.steer || 0;
            for (let wi = 0; wi < walkers.length; wi++) {
              const w = walkers[wi];
              if (!w) continue;
              const dx = w.x - s.pos.x, dz = w.z - s.pos.z;
              if (dx * dx + dz * dz > 16 * 16) continue;
              const sw = computePedestrianSwerveSteerInternal(s, w, inp.steer || 0, _swerveScratch);
              if (sw.along <= 0 || sw.along > 14) continue;
              if (Math.abs(sw.signedLat) < 1.9 && sw.along < nearestAlong) {
                nearestAlong = sw.along;
                nearestLat = sw.signedLat;
                nearestSteer = sw.steer;
                nearestWalker = w;
              }
            }
            if (nearestWalker) {
              inp.throttle = Math.min(inp.throttle, 0.25);
              inp.brake = Math.max(inp.brake, nearestAlong < 8 ? 0.55 : 0.25);
              const fxS = -Math.sin(s.yaw || 0), fzS = -Math.cos(s.yaw || 0);
              const rxS = -fzS, rzS = fxS;
              const swerveDir = nearestLat >= 0 ? 1 : -1;
              const probeAhead = Math.min(nearestAlong, 6.5);
              const probeLat = swerveDir * 2.4;
              const probeX = s.pos.x + fxS * probeAhead + rxS * probeLat;
              const probeZ = s.pos.z + fzS * probeAhead + rzS * probeLat;
              let swerveSafe = true;
              if (track && typeof track.getGroundInfo === 'function') {
                const giP = track.getGroundInfo(probeX, probeZ);
                if (giP && (giP.surface === 'sidewalk' || giP.surface === 'water' || giP.indoor)) {
                  swerveSafe = false;
                }
              }
              if (swerveSafe && track && typeof track.collidersNear === 'function') {
                const nearCols = track.collidersNear(probeX, probeZ);
                if (nearCols && nearCols.length) {
                  const myHW = (s.spec && s.spec.halfWidth) ? s.spec.halfWidth : 0.95;
                  for (let ci = 0; ci < nearCols.length; ci++) {
                    const col = nearCols[ci];
                    if (!col || !col.solid) continue;
                    const cdx = probeX - col.cx, cdz = probeZ - col.cz;
                    const cy = Math.cos(col.yaw || 0), sy = Math.sin(col.yaw || 0);
                    const clx = cdx * cy - cdz * sy;
                    const clz = cdx * sy + cdz * cy;
                    if (Math.abs(clx) < (col.hx || 0.5) + myHW + 0.35 && Math.abs(clz) < (col.hz || 0.5) + myHW + 0.35) {
                      swerveSafe = false;
                      break;
                    }
                  }
                }
              }
              if (swerveSafe) {
                inp.steer = nearestSteer;
              } else {
                inp.throttle = 0;
                inp.brake = Math.max(inp.brake, 0.85);
              }
            }
          }
        }
        // Enable castShadow within 55 m & switch mid-LOD beyond 28 m (A19)
        if (entry.visuals) {
          const dxF = entry.sim.pos.x - focusX, dzF = entry.sim.pos.z - focusZ;
          const d2F = dxF * dxF + dzF * dzF;
          if (typeof entry.visuals.setCastShadow === 'function') entry.visuals.setCastShadow(d2F <= 55 * 55);
          if (typeof entry.visuals.setLodLevel === 'function') {
            // R7: baked 2-draw proxy beyond 45 m (back under 40 m); the lightbar stays live
            const farR = (entry.visuals.getLodLevel && entry.visuals.getLodLevel() === 'far') ? 40 : 45;
            entry.visuals.setLodLevel(d2F > farR * farR ? 'far' : (d2F > 28 * 28 ? 'mid' : 'high'));
          }
        }
        // A suspect who has stopped gets boxed in, not rammed: if a unit closing on them could not
        // stop in the room left, it brakes now (a moving suspect can still be rammed and PIT'd).
        if (mode === 'POLICE' && playerSim && playerSim.vel && entry.sim.vel) {
          const ps = entry.sim, pv = playerSim.vel;
          if (hypot2(pv.x, pv.z) < 3.5) {
            const ddx = playerSim.pos.x - ps.pos.x, ddz = playerSim.pos.z - ps.pos.z;
            const dd = hypot2(ddx, ddz);
            if (dd > 1e-3 && dd < 40) {
              const closing = (ps.vel.x * ddx + ps.vel.z * ddz) / dd;
              const room = dd - 5.0;
              if (closing > 1.5 && closing * closing / (2 * 6.5) > room) {
                inp.throttle = 0;
                inp.brake = 1;
              }
            }
          }
        }
        entry.lastThrottle = inp.throttle; entry.lastBrake = inp.brake; entry.lastSteer = inp.steer;
        entry.sim.step(dt, inp, track, null, _stepNoCarColOpts);
      }
      const skipPairResolution = Boolean(opts && opts.skipPairResolution);
      const VP = registry.VehiclePhysics;
      if (!skipPairResolution && VP && typeof VP.resolveVehiclePairs === 'function' && allSimsScratch.length >= 2) {
        VP.resolveVehiclePairs(allSimsScratch);
      }
    }

    function getAllSims(playerSim) {
      _getAllSimsScratch.length = 0;
      if (playerSim) _getAllSimsScratch.push(playerSim);
      for (let i = 0; i < vehicles.length; i++) _getAllSimsScratch.push(vehicles[i].sim);
      return _getAllSimsScratch;
    }

    function getAISims() {
      _getAISimsScratch.length = 0;
      for (let i = 0; i < vehicles.length; i++) _getAISimsScratch.push(vehicles[i].sim);
      return _getAISimsScratch;
    }

    function dispose() {
      clearHeat();
      clearAll();
      if (roadblockVis) {
        if (scene) scene.remove(roadblockVis.root);
        roadblockVis.dispose();
      }
    }

    return {
      AI_MODES: AI_MODES,
      rebuildFleet: rebuildFleet,
      resetPositions: resetPositions,
      setMode: setMode,
      cycleMode: cycleMode,
      getMode: function () { return mode; },
      getCount: function () { return vehicles.length; },
      getVehicles: function () { return vehicles; },
      getAISims: getAISims,
      getAllSims: getAllSims,
      getHeatState: getHeatState,
      addHeat: addHeat,
      /** An officer on foot caught the player: the same outcome as being boxed in by cruisers. */
      arrest: function () {
        if (heat.heatLevel <= 0 || heat.busted) return false;
        heat.bustedProgress = 1;
        heat.busted = true;
        heat._bustedNotified = true; // the caller shows the arrest itself
        return true;
      },
      /** Lets the open world take a unit back into ordinary traffic when a chase ends. */
      setRetireHandoff: function (fn) { retireHandoff = typeof fn === 'function' ? fn : null; },
      /** Can an officer in a car at (x, z) facing yaw see the player? View cone plus walls in between. */
      patrolCanSee: function (x, z, yaw, playerSim, track) {
        if (!playerSim || !playerSim.pos || !patrolViewCovers(x, z, yaw, playerSim.pos.x, playerSim.pos.z)) return false;
        _patrolEye.pos.x = x; _patrolEye.pos.z = z;
        return hasPoliceLOS(_patrolEye, playerSim, track || currentTrack);
      },
      /**
       * A patrol car from ambient traffic joins the chase where it is: the unit that saw the crime
       * is already on the scene instead of a new one arriving from 100+ m away.
       */
      addPoliceUnitAt: function (sp) {
        if (!currentTrack || !sp || !Number.isFinite(sp.x)) return null;
        const n = vehicles.length;
        spawnOne(n, currentTrack, { x: sp.x, y: sp.y, z: sp.z, yaw: sp.yaw }, POLICE_SPECS[0]);
        const e = vehicles[n];
        if (!e) return null;
        const v = Math.max(0, sp.speed || 0);
        if (e.sim && e.sim.vel) { e.sim.vel.x = -Math.sin(sp.yaw) * v; e.sim.vel.z = -Math.cos(sp.yaw) * v; }
        desiredCount = Math.max(desiredCount, vehicles.length);
        if (e.visuals && e.visuals.setPoliceMode) e.visuals.setPoliceMode(mode === 'POLICE');
        return e.sim;
      },
      /** True when a police unit currently has the player in sight (crimes in front of a cop count). */
      policeCanSee: function (playerSim, track) {
        if (mode !== 'POLICE' && !heat.retiring) return false;
        for (let i = 0; i < vehicles.length; i++) {
          const s = vehicles[i].sim;
          if (s && !s.engineSeized && hasPoliceLOS(s, playerSim, track || currentTrack)) return true;
        }
        return false;
      },
      setHeatLevel: setHeatLevel,
      clearHeat: clearHeat,
      consumeDispatchEvent: consumeDispatchEvent,
      setXRay: setXRay,
      setHeadlights: setHeadlights,
      setThermalVision: setThermalVision,
      setTuning: setTuning,
      stepAll: stepAll,
      clearAll: clearAll,
      dispose: dispose
    };
  }

  registry.PSXAIFleet = {
    AI_MODES: AI_MODES,
    ROAD_PRIORITY: ROAD_PRIORITY,
    createAIFleetManager: createAIFleetManager,
    getSpawnForIndex: getSpawnForIndex,
    computePedestrianSwerveSteer: computePedestrianSwerveSteer,
    starsForPoints: starsForPoints,
    evadeSecondsForStars: evadeSecondsForStars,
    searchRadiusForStars: searchRadiusForStars,
    HEAT_PER_STAR: HEAT_PER_STAR,
    rayHitsCollider: rayHitsCollider,
    spotBlocked: spotBlocked,
    patrolViewCovers: patrolViewCovers
  };
})();

export const computePedestrianSwerveSteer = registry.PSXAIFleet.computePedestrianSwerveSteer;
export default registry.PSXAIFleet;
