import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';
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
      const span = Math.hypot(pN.x - p0.x, pN.z - p0.z) * 0.5 + 45;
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
        const L = Math.hypot(dx, dz) || 1;
        const rOff = computeAdaptiveLaneOffset(entry, track, wp.x, wp.z);
        out.push({ x: wp.x - (dz / L) * rOff, z: wp.z + (dx / L) * rOff });
        continue;
      }

      const prev = rawPath[i - 1];
      const next = rawPath[i + 1];
      const inDx = wp.x - prev.x, inDz = wp.z - prev.z;
      const outDx = next.x - wp.x, outDz = next.z - wp.z;
      const inL = Math.hypot(inDx, inDz) || 1;
      const outL = Math.hypot(outDx, outDz) || 1;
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
        const d1 = Math.hypot(p1x - wp.x, p1z - wp.z);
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
        const avgL = Math.hypot(avgX, avgZ) || 1;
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
    const spd = Math.hypot(sim.vel.x, sim.vel.z);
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
    const dist = Math.hypot(dx, dz);
    const desiredYaw = Math.atan2(-dx, -dz);
    const speed = sim.vel ? Math.hypot(sim.vel.x, sim.vel.z) : 0;
    const angVelY = (sim.angVel && Number.isFinite(sim.angVel.y)) ? sim.angVel.y : 0;

    let headingErr = wrapAngle(desiredYaw - sim.yaw);
    let crossTrackErr = 0;

    if (segPrevX !== undefined && segPrevZ !== undefined) {
      const sdx = tx - segPrevX, sdz = tz - segPrevZ;
      const segL = Math.hypot(sdx, sdz);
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
    const HEAT_MAX_POINTS = 500;
    const EVADE_LOS_DIST = 55.0;
    const BUSTED_SPEED_MAX = 1.6;
    const BUSTED_PROX_DIST = 6.5;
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
      dispatchEvent: null
    };

    const roadblockVis = scene ? buildRoadblockAndSpikeStrip() : null;
    if (roadblockVis && scene) scene.add(roadblockVis.root);

    function evadeDurationForLevel(lvl) {
      if (lvl <= 0) return 0;
      return clamp(12 + (lvl - 1) * 2.5, 12, 22);
    }

    function heatLevelFromPoints(pts) {
      if (pts <= 0) return 0;
      return Math.min(5, Math.floor(pts / 100) + 1);
    }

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

    function spawnOne(idx, track, customSpawn) {
      const VM = registry.VehicleModels;
      const VP = registry.VehiclePhysics;
      if (!VM || !VP) return;

      const preset = AI_PRESETS[idx % AI_PRESETS.length];
      const specKey = VM.VEHICLE_SPECS[preset.specKey] ? preset.specKey : 'coupeGT';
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
        const d = Math.hypot(smoothPath[i].x - spawnPos.x, smoothPath[i].z - spawnPos.z);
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

    function ensurePoliceUnitsForHeat(lvl, playerSim) {
      const targetUnits = clamp(lvl, 1, 5);
      if (currentTrack && vehicles.length < targetUnits) {
        desiredCount = Math.max(desiredCount, targetUnits);
        while (vehicles.length < targetUnits) {
          let customSp = null;
          if (playerSim && playerSim.pos) {
            const idx = vehicles.length;
            const pYaw = playerSim.yaw || 0;
            const pFx = -Math.sin(pYaw), pFz = -Math.cos(pYaw);
            const pRx = -pFz, pRz = pFx;
            const backDist = 56 + (idx % 3) * 10;
            const lat = (idx % 2 === 0 ? -1 : 1) * 3.5;
            let sx = playerSim.pos.x - pFx * backDist + pRx * lat;
            let sz = playerSim.pos.z - pFz * backDist + pRz * lat;
            let syaw = pYaw;
            const g = currentTrack.region && currentTrack.region.ground;
            if (g && typeof g.nearestRoadPoint === 'function') {
              const snap = g.nearestRoadPoint(sx, sz, true);
              if (snap && Number.isFinite(snap.x) && Number.isFinite(snap.z)) {
                const sd = Math.hypot(snap.x - sx, snap.z - sz);
                if (sd < 32) {
                  sx = snap.x;
                  sz = snap.z;
                  syaw = Math.atan2(-(playerSim.pos.x - sx), -(playerSim.pos.z - sz));
                }
              }
            }
            const sy = sampleGroundY(currentTrack, sx, sz, 0) + 0.75;
            customSp = { x: sx, y: sy, z: sz, yaw: syaw };
          }
          spawnOne(vehicles.length, currentTrack, customSp);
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
      deactivateRoadblock();
      syncPoliceSpeedBoost();
      if (hadHeat) emitDispatchEvent('heat_cleared', false);
    }

    function setHeatLevel(lvl, playerSim) {
      const nextLvl = clamp(Math.floor(Number(lvl) || 0), 0, 5);
      if (nextLvl <= 0) {
        clearHeat();
        return getHeatState();
      }
      const prevLvl = heat.heatLevel;
      heat.heatLevel = nextLvl;
      const midPts = nextLvl === 1 ? 50 : (nextLvl - 1) * 100 + 50;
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

    function addHeat(points, reason, playerSim) {
      const delta = Number(points);
      if (!Number.isFinite(delta) || delta === 0) return getHeatState();
      const prevLvl = heat.heatLevel;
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
          heat.heatPoints = heat.heatLevel === 1 ? 50 : (heat.heatLevel - 1) * 100 + 50;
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
        const missD = Math.hypot(cpaX, cpaZ);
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
            const colRad = Math.hypot(col.hx || 1.0, col.hz || 1.0);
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

    function computePursuitAvoidance(sim, playerSim, track, allSims, ambientTraffic, out) {
      const res = out || _pursuitAvoidScratch;
      res.steerDelta = 0;
      res.brakeFactor = 0;

      const spd = sim.vel ? Math.hypot(sim.vel.x, sim.vel.z) : 0;
      const feelerLen = clamp(9.0 + spd * 0.55, 9.0, 22.0);
      const myHW = (sim.spec && sim.spec.halfWidth) ? sim.spec.halfWidth : 0.95;
      const myHL = (sim.spec && sim.spec.halfLength) ? sim.spec.halfLength : 2.3;
      const fx = -Math.sin(sim.yaw || 0), fz = -Math.cos(sim.yaw || 0);
      const rx = -fz, rz = fx; // right vector

      let steerBias = 0;
      let centerBlocked = 0;

      // 1. 5-whisker static collider feelers
      if (track && typeof track.collidersNear === 'function') {
        const cols = track.collidersNear(sim.pos.x + fx * (feelerLen * 0.45), sim.pos.z + fz * (feelerLen * 0.45));
        if (cols && cols.length) {
          for (let wi = 0; wi < 5; wi++) {
            const ang = (sim.yaw || 0) + WHISKER_ANGLES[wi];
            const wfx = -Math.sin(ang), wfz = -Math.cos(ang);
            const wLen = wi === 2 ? feelerLen : (wi === 1 || wi === 3 ? feelerLen * 0.82 : feelerLen * 0.58);
            let minHit = wLen;
            for (let ci = 0; ci < cols.length; ci++) {
              const col = cols[ci];
              if (!col || !col.solid) continue;
              const dx = col.cx - sim.pos.x, dz = col.cz - sim.pos.z;
              const colRad = Math.hypot(col.hx || 1.0, col.hz || 1.0);
              const maxD = wLen + colRad + 1.0;
              if (dx * dx + dz * dz > maxD * maxD) continue;
              const along = dx * wfx + dz * wfz;
              if (along <= 0 || along > wLen + colRad) continue;
              const lat = Math.abs(dx * wfz - dz * wfx);
              if (lat < myHW + colRad + 0.35) {
                const hitD = Math.max(0.5, along - colRad - myHL);
                if (hitD < minHit) minHit = hitD;
              }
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
      }

      // 2. RVO (Reciprocal Velocity Obstacle) separation from other pursuit AI units & ambient traffic
      const myVx = sim.vel ? sim.vel.x : 0;
      const myVz = sim.vel ? sim.vel.z : 0;
      const evalRVO = (ox, oz, ovx, ovz, oRad, weight) => {
        const dx = ox - sim.pos.x, dz = oz - sim.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 > 22 * 22 || d2 < 0.25) return;
        const along = dx * fx + dz * fz;
        if (along < -2.0) return;
        const rvx = myVx - ovx, rvz = myVz - ovz;
        const rvSq = rvx * rvx + rvz * rvz;
        const combinedR = myHW + oRad + 1.15;
        let tCPA = 0;
        if (rvSq > 0.25) {
          tCPA = clamp((dx * rvx + dz * rvz) / rvSq, 0, 2.2);
        }
        const missX = dx - rvx * tCPA;
        const missZ = dz - rvz * tCPA;
        const missD = Math.hypot(missX, missZ);
        if (missD < combinedR) {
          const latSigned = dx * rx + dz * rz; // >0 on right, <0 on left
          const urg = (1.0 - missD / combinedR) * (1.0 - tCPA / 2.4) * weight;
          // Push laterally away from the colliding neighbor
          steerBias += (latSigned >= 0 ? -1 : 1) * urg * 0.85;
          if (along > 0 && Math.abs(latSigned) < combinedR * 0.7 && tCPA < 1.0) {
            centerBlocked = Math.max(centerBlocked, urg * 0.75);
          }
        }
      };

      for (let i = 0; i < allSims.length; i++) {
        const o = allSims[i];
        if (!o || o === sim || o === playerSim || !o.pos) continue;
        const oRad = (o.spec && o.spec.halfWidth) ? o.spec.halfWidth : 0.95;
        evalRVO(o.pos.x, o.pos.z, o.vel ? o.vel.x : 0, o.vel ? o.vel.z : 0, oRad, 1.0);
      }

      if (ambientTraffic && ambientTraffic.length) {
        for (let i = 0; i < ambientTraffic.length; i++) {
          const tc = ambientTraffic[i];
          if (!tc) continue;
          const oFx = -Math.sin(tc.yaw || 0), oFz = -Math.cos(tc.yaw || 0);
          const oSpd = tc.speed || 0;
          evalRVO(tc.x, tc.z, oFx * oSpd, oFz * oSpd, tc.hx || 0.95, 0.85);
        }
      }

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
            const cx = c.cx - sim.pos.x, cz = c.cz - sim.pos.z;
            const along = cx * dirX + cz * dirZ;
            if (along <= 1.5 || along >= dist - 1.5) continue;
            const lat = Math.abs(cx * dirZ - cz * dirX);
            const rad = Math.max(c.hx || 1.0, c.hz || 1.0);
            if (lat < rad * 0.85) return false;
          }
        }
      }
      return true;
    }

    function deployRoadblockAhead(playerSim, track) {
      if (!playerSim || !playerSim.pos) return false;
      const pvx = playerSim.vel ? playerSim.vel.x : 0;
      const pvz = playerSim.vel ? playerSim.vel.z : 0;
      const pSpd = Math.hypot(pvx, pvz);
      let dirX, dirZ;
      if (pSpd > 2.0) {
        dirX = pvx / pSpd;
        dirZ = pvz / pSpd;
      } else {
        const pyaw = playerSim.yaw || 0;
        dirX = -Math.sin(pyaw);
        dirZ = -Math.cos(pyaw);
      }

      // 75-95 m ahead along velocity/road direction
      const aheadDist = 75 + ((heat._rbCycle % 5) * 5);
      heat._rbCycle++;
      let rbX = playerSim.pos.x + dirX * aheadDist;
      let rbZ = playerSim.pos.z + dirZ * aheadDist;
      let rbYaw = Math.atan2(-dirX, -dirZ);

      const g = track && track.region && track.region.ground;
      if (g && typeof g.nearestRoadPoint === 'function') {
        const snap = g.nearestRoadPoint(rbX, rbZ, true);
        if (snap && Number.isFinite(snap.x) && Number.isFinite(snap.z)) {
          const snapDist = Math.hypot(snap.x - rbX, snap.z - rbZ);
          if (snapDist < 26.0) {
            rbX = snap.x;
            rbZ = snap.z;
            if (Number.isFinite(snap.tx) && Number.isFinite(snap.tz)) {
              const tl = Math.hypot(snap.tx, snap.tz);
              if (tl > 1e-4) {
                rbYaw = Math.atan2(-(snap.tx / tl), -(snap.tz / tl));
              }
            }
          }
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

      let activeCount = 0;
      let anySpotted = false;
      let anyWithinBust = false;
      const bustD2 = BUSTED_PROX_DIST * BUSTED_PROX_DIST;

      for (let i = 0; i < vehicles.length; i++) {
        const s = vehicles[i].sim;
        if (!s || s.engineSeized || !s.pos) continue;
        activeCount++;
        const dx = playerSim.pos.x - s.pos.x;
        const dz = playerSim.pos.z - s.pos.z;
        const d2 = dx * dx + dz * dz;
        if (d2 <= bustD2) {
          anyWithinBust = true;
          anySpotted = true;
        } else if (!anySpotted && hasPoliceLOS(s, playerSim, track)) {
          anySpotted = true;
        }
      }
      heat.activeUnits = activeCount;

      // Evade state & countdown (12-22 s)
      heat.evading = !anySpotted;
      if (heat.evading) {
        heat.evadeTimer = Math.max(0, heat.evadeTimer - dt);
        if (heat.evadeTimer <= 0) {
          if (heat.heatLevel > 1) {
            heat.heatLevel -= 1;
            heat.heatPoints = Math.min(heat.heatPoints, heat.heatLevel * 100 - 25);
            heat.evadeMaxTime = evadeDurationForLevel(heat.heatLevel);
            heat.evadeTimer = heat.evadeMaxTime;
            if (heat.heatLevel < 3 && heat.roadblock.active) deactivateRoadblock();
            syncPoliceSpeedBoost();
            emitDispatchEvent('heat_cooled', true);
          } else {
            heat.heatLevel = 0;
            heat.heatPoints = 0;
            heat.evading = false;
            heat.evadeTimer = 0;
            heat.evadeMaxTime = 0;
            heat.bustedProgress = 0;
            heat.busted = false;
            heat._bustedNotified = false;
            heat.activeUnits = 0;
            deactivateRoadblock();
            syncPoliceSpeedBoost();
            emitDispatchEvent('evaded', true);
            return;
          }
        }
      } else {
        heat.evadeMaxTime = evadeDurationForLevel(heat.heatLevel);
        heat.evadeTimer = heat.evadeMaxTime;
      }

      // Busted meter (3.5 s while pinned < 1.6 m/s with cruiser within 6.5 m)
      const pSpd = playerSim.vel ? Math.hypot(playerSim.vel.x, playerSim.vel.z) : 0;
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
            deployRoadblockAhead(playerSim, track);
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

      const spd = Math.hypot(sim.vel.x, sim.vel.z);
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

      if (spd < 1.0 && !sim.engineSeized) {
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
        const distP = Math.hypot(playerSim.pos.x - sim.pos.x, playerSim.pos.z - sim.pos.z);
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
        // F04: Escalating tactical pursuit by heatLevel (1..5)
        const hl = heat.heatLevel || 1;
        const uIdx = unitIndex || 0;
        const distP = Math.hypot(playerSim.pos.x - sim.pos.x, playerSim.pos.z - sim.pos.z);
        const pFwdX = -Math.sin(playerSim.yaw || 0);
        const pFwdZ = -Math.cos(playerSim.yaw || 0);
        const pRightX = Math.cos(playerSim.yaw || 0);
        const pRightZ = -Math.sin(playerSim.yaw || 0);
        const sideSign = (uIdx % 2 === 0 ? -1 : 1);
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
        const d = Math.hypot(cand.pos.x - sim.pos.x, cand.pos.z - sim.pos.z);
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

      const focusX = playerSim && playerSim.pos ? playerSim.pos.x : 0;
      const focusZ = playerSim && playerSim.pos ? playerSim.pos.z : 0;
      const policeSpeedMult = (mode === 'POLICE' && heat.heatLevel >= 4) ? 1.15 : 1.0;

      for (let i = 0; i < vehicles.length; i++) {
        const entry = vehicles[i];
        entry.routed = false;
        const inp = limitRoutedSpeed(entry, computeInputForAI(entry, dt, playerSim, allSimsScratch, track, walkers, ambientTraffic, i), policeSpeedMult);
        if (mode !== 'IDLE' && mode !== 'TRAFFIC' && walkers && walkers.length) {
          const s = entry.sim;
          const vSpd = Math.hypot(s.vel.x, s.vel.z);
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
          if (typeof entry.visuals.setLodLevel === 'function') entry.visuals.setLodLevel(d2F > 28 * 28 ? 'mid' : 'high');
        }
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
    computePedestrianSwerveSteer: computePedestrianSwerveSteer
  };
})();

export const computePedestrianSwerveSteer = registry.PSXAIFleet.computePedestrianSwerveSteer;
export default registry.PSXAIFleet;
