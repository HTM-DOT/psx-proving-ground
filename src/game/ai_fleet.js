import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';

(function () {
  'use strict';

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
    // Fast O(1) cache check on the vehicle's last matched edge
    if (entry._lastEdge && entry._lastEdge.pts && entry._lastEdge.pts.length >= 2) {
      const hw = (entry._lastEdge.width || 10) * 0.5 + 4;
      if (pointToEdgeDistSq(entry._lastEdge, x, z) <= hw * hw) return entry._lastEdge;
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
    if (bestEdge) entry._lastEdge = bestEdge;
    return bestEdge;
  }

  /** Adapt right-hand lane offset to the actual road edge width instead of hardcoded constants. */
  function computeAdaptiveLaneOffset(entry, track, x, z) {
    const edge = findNearestRoadEdge(entry, track, x, z);
    if (!edge || !Number.isFinite(edge.width) || edge.width <= 0) {
      return entry.rightLaneOff || 2.6;
    }
    const halfW = edge.width * 0.5;
    const vehHalfW = (entry.sim && entry.sim.spec && entry.sim.spec.halfWidth) ? entry.sim.spec.halfWidth : 0.95;
    const maxSafe = Math.max(1.2, halfW - vehHalfW - 0.45);
    let desired;
    if (edge.kind === 'avenue') {
      // Leave clearance from curb-parked cars while scaling with actual avenue width
      desired = edge.width * 0.20;
    } else if (edge.kind === 'highway' || edge.kind === 'ring') {
      // Alternate outer/inner travel lanes across AI fleet members, scaled to road width
      desired = entry.lanePref === 1 ? edge.width * 0.16 : edge.width * 0.30;
    } else {
      desired = edge.width * 0.25;
    }
    return clamp(desired, 1.4, maxSafe);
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

  // On maps with a road router (the open world), pursuers follow roads until they are close & LOS is clear.
  function routeTarget(entry, track, tx, tz) {
    entry.routed = false;
    if (!track || !track.routeToward) return { x: tx, z: tz };
    const laneOff = computeAdaptiveLaneOffset(entry, track, entry.sim.pos.x, entry.sim.pos.z);
    const goal = track.routeToward(entry, entry.sim.pos.x, entry.sim.pos.z, tx, tz, laneOff);
    entry.routed = goal.x !== tx || goal.z !== tz;
    return goal;
  }

  // While following roads, drive like a road: about 85 km/h, slower into a turn.
  function limitRoutedSpeed(entry, inp) {
    if (!entry.routed) return inp;
    const sim = entry.sim;
    const spd = Math.hypot(sim.vel.x, sim.vel.z);
    const turn = Math.abs(inp.steer || 0);
    const cap = turn > 0.5 ? 13 : turn > 0.25 ? 18 : 24;
    if (spd > cap) return { throttle: 0, brake: Math.min(1, 0.3 + (spd - cap) * 0.08), steer: inp.steer, handbrake: 0 };
    return inp;
  }

  // Note: Engine forward vector is (-sin(yaw), 0, -cos(yaw)), so desired yaw = atan2(-dx, -dz)
  function computeSteerToward(sim, tx, tz) {
    const dx = tx - sim.pos.x;
    const dz = tz - sim.pos.z;
    const desiredYaw = Math.atan2(-dx, -dz);
    const err = wrapAngle(desiredYaw - sim.yaw);
    // Positive steer turns right (-yaw), negative turns left (+yaw)
    return {
      steer: clamp(-err * 1.45, -1, 1),
      err: err,
      dist: Math.hypot(dx, dz)
    };
  }

  /**
   * PROP-82: Compute lateral swerve steering AWAY from a pedestrian ahead.
   * Engine forward is (-sin yaw, -cos yaw); positive steer turns right (-yaw), negative turns left (+yaw).
   * signedLat = dx * fz - dz * fx is > 0 when walker is on the LEFT, < 0 when on the RIGHT.
   * Therefore: walker on LEFT (signedLat >= 0) -> steer RIGHT (+0.45); walker on RIGHT (< 0) -> steer LEFT (-0.45).
   */
  function computePedestrianSwerveSteer(sim, walker, baseSteer = 0) {
    const fx = -Math.sin(sim.yaw || 0), fz = -Math.cos(sim.yaw || 0);
    const dx = walker.x - sim.pos.x, dz = walker.z - sim.pos.z;
    const along = dx * fx + dz * fz;
    const signedLat = dx * fz - dz * fx;
    const swerveDelta = signedLat >= 0 ? 0.45 : -0.45;
    return {
      along,
      signedLat,
      steer: clamp((baseSteer || 0) + swerveDelta, -1, 1)
    };
  }

  function createAIFleetManager(scene, texFactory, debrisMgr) {
    let vehicles = [];
    let mode = 'IDLE';
    let desiredCount = 1;
    let currentTrack = null;
    let xrayEnabled = false;
    let headlightsOn = false;
    let currentTuning = { gravityScale: 1, powerScale: 1, damageScale: 1, gripScale: 1 };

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


    function spawnOne(idx, track) {
      const VM = registry.VehicleModels;
      const VP = registry.VehiclePhysics;
      if (!VM || !VP) return;

      const preset = AI_PRESETS[idx % AI_PRESETS.length];
      const specKey = VM.VEHICLE_SPECS[preset.specKey] ? preset.specKey : 'coupeGT';
      const sp = getSpawnForIndex(track, idx);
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

      const sim = new VP.VehicleSim(specKey, {
        spec: VM.VEHICLE_SPECS[specKey],
        visuals: visuals,
        debrisManager: debrisMgr,
        spawn: spawnPos,
        isTarget: true
      });
      if (sim.setTuning) sim.setTuning(currentTuning);

      let ownPath = null;
      if (track && typeof track.buildRoadPath === 'function') {
        ownPath = track.buildRoadPath(spawnPos.x, spawnPos.z, idx + 1);
      } else {
        const sharedPath = (track && track.spawns && track.spawns.targetPath) || (track && track.targetPath) || [];
        ownPath = sharedPath.length ? sharedPath.slice() : [];
      }
      let bestWp = 0;
      let bestD = Infinity;
      for (let i = 0; i < ownPath.length; i++) {
        const d = Math.hypot(ownPath[i].x - spawnPos.x, ownPath[i].z - spawnPos.z);
        if (d < bestD) {
          bestD = d;
          bestWp = i;
        }
      }

      vehicles.push({
        id: 'ai_' + idx,
        specKey: specKey,
        name: preset.name,
        visuals: visuals,
        sim: sim,
        path: ownPath,
        pathSeed: idx + 1,
        wpIdx: bestWp,
        laneOffset: (idx % 2 === 0 ? -1.8 : 1.8),
        rightLaneOff: (idx % 2 === 0 ? 2.4 : 3.2),
        lanePref: idx % 2,
        _lastEdge: null,
        reverseSign: (idx % 2 === 0 ? 1 : -1),
        stuckTimer: 0,
        reverseTimer: 0
      });
    }

    function rebuildFleet(track, count) {
      currentTrack = track;
      desiredCount = clamp(count != null ? count : desiredCount, 0, 8);
      clearAll();
      for (let i = 0; i < desiredCount; i++) {
        spawnOne(i, track);
      }
    }

    function resetPositions() {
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
      }
    }

    function applyPoliceVisuals() {
      const isPol = (mode === 'POLICE');
      if (isPol && vehicles.length < 2 && currentTrack) {
        desiredCount = Math.max(desiredCount, 2);
        while (vehicles.length < desiredCount) {
          spawnOne(vehicles.length, currentTrack);
        }
      }
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].visuals && vehicles[i].visuals.setPoliceMode) {
          vehicles[i].visuals.setPoliceMode(isPol);
        }
      }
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
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].visuals && vehicles[i].visuals.setThermalVision) {
          vehicles[i].visuals.setThermalVision(!!enabled);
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
      for (let i = 0; i < vehicles.length; i++) {
        if (vehicles[i].sim && vehicles[i].sim.setTuning) {
          vehicles[i].sim.setTuning(currentTuning);
        }
      }
    }

    const allSimsScratch = [];
    const othersScratch = [];

    function computeInputForAI(entry, dt, playerSim, allSims, track, walkers, ambientTraffic) {
      const sim = entry.sim;
      if (mode === 'IDLE') {
        return { throttle: 0, brake: 0.45, steer: 0, handbrake: 1 };
      }

      const spd = Math.hypot(sim.vel.x, sim.vel.z);
      if (entry.reverseTimer > 0) {
        entry.reverseTimer -= dt;
        return { throttle: 0, brake: 0.9, steer: 0.85 * (entry.reverseSign || 1), handbrake: 0 };
      }

      if (mode === 'TRAFFIC') {
        let path = entry.path;
        if ((!path || path.length === 0) && track) {
          if (typeof track.buildRoadPath === 'function') {
            entry.pathSeed = (entry.pathSeed || 1) + 7;
            path = track.buildRoadPath(sim.pos.x, sim.pos.z, entry.pathSeed);
            entry.path = path;
            entry.wpIdx = 0;
          } else {
            const shared = (track.spawns && track.spawns.targetPath) || track.targetPath || [];
            path = shared;
          }
        }
        if (!path || path.length === 0) {
          return { throttle: 0.35, brake: 0, steer: 0.25, handbrake: 0 };
        }
        if (entry.wpIdx >= path.length) {
          if (track && typeof track.buildRoadPath === 'function') {
            entry.pathSeed = (entry.pathSeed || 1) + 13;
            path = track.buildRoadPath(sim.pos.x, sim.pos.z, entry.pathSeed);
            entry.path = path;
            entry.wpIdx = 0;
          } else {
            entry.wpIdx = 0;
          }
        }
        // Speed-scaled lookahead (6–18 m) so AI tracks tight corners cleanly without cutting curbs
        const lookahead = clamp(spd * 0.65, 6, 18);
        const hasRoadGraph = track && typeof track.buildRoadPath === 'function';
        let tx = sim.pos.x, tz = sim.pos.z;
        let nav = null;
        for (let step = 0; step < 4; step++) {
          const idx = entry.wpIdx % path.length;
          const wp = path[idx];
          // Compute road tangent and apply width-adaptive right-hand lane offset
          const prevWp = idx > 0 ? path[idx - 1] : wp;
          const nextWp = idx + 1 < path.length ? path[idx + 1] : wp;
          const segDx = nextWp.x - prevWp.x;
          const segDz = nextWp.z - prevWp.z;
          const segLen = Math.hypot(segDx, segDz);
          tx = wp.x;
          tz = wp.z;
          if (segLen > 0.5 && hasRoadGraph) {
            const sfx = segDx / segLen, sfz = segDz / segLen;
            const rOff = computeAdaptiveLaneOffset(entry, track, wp.x, wp.z);
            tx -= sfz * rOff;
            tz += sfx * rOff;
          }
          nav = computeSteerToward(sim, tx, tz);
          if (nav.dist < lookahead && entry.wpIdx + 1 < path.length) {
            entry.wpIdx = entry.wpIdx + 1;
          } else {
            if (nav.dist < lookahead) entry.wpIdx = entry.wpIdx + 1;
            break;
          }
        }

        // Respect traffic lights (signalPhase) and IDM-brake behind player, other cars, and pedestrians
        const fxCar = -Math.sin(sim.yaw || 0);
        const fzCar = -Math.cos(sim.yaw || 0);
        const myHL = (sim.spec && sim.spec.halfLength) ? sim.spec.halfLength : 2.3;
        let bestGap = Infinity;
        let leadSpd = 0;

        let walkerGap = Infinity;
        if (track && typeof track.signalAhead === 'function') {
          const sig = track.signalAhead(sim.pos.x, sim.pos.z, fxCar, fzCar);
          if (sig) {
            // Stop cleanly 6-10 m before the intersection center / crosswalk without encroaching
            const edgeNow = findNearestRoadEdge(entry, track, sim.pos.x, sim.pos.z);
            const roadHalfW = (edgeNow && Number.isFinite(edgeNow.width)) ? edgeNow.width * 0.5 : 6.0;
            const stopLineBack = clamp(roadHalfW + 2.2, 6.2, 9.6);
            const stopDist = sig.dist - stopLineBack - myHL;
            const yellowDilemma = sig.phase === 'yellow' && stopDist < 3.5 && spd > 8.5;
            if (!yellowDilemma && stopDist > -1.5 && stopDist < bestGap) {
              bestGap = Math.max(0.1, stopDist);
              leadSpd = 0;
            }
          }
        }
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
        // PROP-82: Include ambient traffic cars in AI TRAFFIC IDM braking cone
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
        // PROP-82: Include curb-parked vehicles in AI TRAFFIC IDM braking cone
        if (track && typeof track.collidersNear === 'function') {
          const nearCols = track.collidersNear(sim.pos.x, sim.pos.z);
          if (nearCols && nearCols.length) {
            for (let i = 0; i < nearCols.length; i++) {
              const col = nearCols[i];
              if (!col || col.label !== 'parked') continue;
              const dx = col.cx - sim.pos.x, dz = col.cz - sim.pos.z;
              if (dx * dx + dz * dz > 36 * 36) continue;
              const along = dx * fxCar + dz * fzCar;
              if (along <= 0) continue;
              const lat = Math.abs(dx * fzCar - dz * fxCar);
              if (lat < (col.hx || 1.1) + 0.95) {
                const g = along - myHL - (col.hz || 2.3);
                if (g < bestGap) { bestGap = g; leadSpd = 0; }
              }
            }
          }
        }

        let targetSpd = Math.abs(nav.err) > 0.65 ? 10.5 : 17.5;
        let waitingForTraffic = false;
        if (bestGap < Infinity) {
          const safeGap = Math.max(0, bestGap - (walkerGap === bestGap ? 2.8 : 1.6));
          const idmSpd = safeGap <= 0.5 ? 0 : Math.min(targetSpd, Math.sqrt(2 * 4.2 * safeGap) + leadSpd * 0.5);
          if (idmSpd < targetSpd) targetSpd = idmSpd;
          if (bestGap < 8.5 && targetSpd < 1.5) waitingForTraffic = true;
        }
        if (walkerGap < 10.0 && spd > 1.2) {
          return {
            throttle: 0,
            brake: clamp(0.45 + spd * 0.08, 0.45, 1.0),
            steer: nav.steer,
            handbrake: walkerGap < 4.0 && spd < 3.5 ? 1 : 0
          };
        }

        if (!waitingForTraffic && spd < 1.0 && !sim.engineSeized) {
          entry.stuckTimer += dt;
          if (entry.stuckTimer > 2.2) {
            entry.reverseSign = -(entry.reverseSign || 1);
            entry.reverseTimer = 1.8;
            entry.stuckTimer = 0;
            return { throttle: 0, brake: 0.9, steer: 0.85 * entry.reverseSign, handbrake: 0 };
          }
        } else {
          entry.stuckTimer = Math.max(0, entry.stuckTimer - dt * 2);
        }

        if (targetSpd < 0.8 && spd < 1.4) {
          return { throttle: 0, brake: 0, steer: nav.steer, handbrake: 1 };
        }
        const overspeed = spd - targetSpd;
        return {
          throttle: overspeed < 0 ? clamp((-overspeed) * 0.12 + 0.18, 0.12, 0.72) : 0,
          brake: overspeed > 0.8 ? clamp(overspeed * 0.14, 0.15, 0.92) : 0,
          steer: nav.steer,
          handbrake: 0
        };
      }

      if (spd < 1.0 && !sim.engineSeized) {
        entry.stuckTimer += dt;
        if (entry.stuckTimer > 2.2) {
          entry.reverseSign = -(entry.reverseSign || 1);
          entry.reverseTimer = 1.8;
          entry.stuckTimer = 0;
          return { throttle: 0, brake: 0.9, steer: 0.85 * entry.reverseSign, handbrake: 0 };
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
        const nav = computeSteerToward(sim, goal.x, goal.z);
        const sharp = Math.abs(nav.err) > 1.05;
        return {
          throttle: sharp ? 0.48 : 0.94,
          brake: sharp && spd > 14 ? 0.45 : 0,
          steer: nav.steer,
          handbrake: (sharp && spd > 12) ? 1 : 0
        };
      }

      if (mode === 'POLICE') {
        // Coordinated PIT maneuver: flank player's rear-left / rear-right quarter and nudge inward
        const distP = Math.hypot(playerSim.pos.x - sim.pos.x, playerSim.pos.z - sim.pos.z);
        const pFwdX = -Math.sin(playerSim.yaw || 0);
        const pFwdZ = -Math.cos(playerSim.yaw || 0);
        const pRightX = Math.cos(playerSim.yaw || 0);
        const pRightZ = -Math.sin(playerSim.yaw || 0);
        const sideSign = entry.laneOffset >= 0 ? 1 : -1;
        let tx, tz;
        if (distP > 13.0) {
          // Intercept phase with lead
          const leadT = clamp(distP / 32, 0.1, 1.0);
          tx = playerSim.pos.x + playerSim.vel.x * leadT + pRightX * sideSign * 2.3;
          tz = playerSim.pos.z + playerSim.vel.z * leadT + pRightZ * sideSign * 2.3;
        } else {
          // PIT strike phase: aim directly at player's rear quarter panel to spin them out
          const pitLat = distP < 4.8 ? (sideSign * 0.45) : (sideSign * 1.95);
          tx = playerSim.pos.x - pFwdX * 1.45 + pRightX * pitLat + playerSim.vel.x * 0.14;
          tz = playerSim.pos.z - pFwdZ * 1.45 + pRightZ * pitLat + playerSim.vel.z * 0.14;
        }
        const goal = routeTarget(entry, track, tx, tz);
        const nav = computeSteerToward(sim, goal.x, goal.z);
        const sharp = Math.abs(nav.err) > 1.08;
        return {
          throttle: sharp ? 0.54 : 1.0,
          brake: sharp && spd > 15 ? 0.40 : 0,
          steer: nav.steer,
          handbrake: (sharp && spd > 14) ? 1 : 0
        };
      }

      // DERBY: hunt nearest active rival (player or another AI)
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
      const nav = computeSteerToward(sim, tx, tz);
      const sharp = Math.abs(nav.err) > 1.1;
      return {
        throttle: sharp ? 0.52 : 0.98,
        brake: sharp && spd > 15 ? 0.35 : 0,
        steer: nav.steer,
        handbrake: (sharp && spd > 14) ? 1 : 0
      };
    }

    function stepAll(dt, playerSim, track, extraSims, walkers, ambientTraffic) {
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

      const focusX = playerSim && playerSim.pos ? playerSim.pos.x : 0;
      const focusZ = playerSim && playerSim.pos ? playerSim.pos.z : 0;

      for (let i = 0; i < vehicles.length; i++) {
        const entry = vehicles[i];
        entry.routed = false; // set again by routeTarget when this frame follows roads
        let inp = limitRoutedSpeed(entry, computeInputForAI(entry, dt, playerSim, allSimsScratch, track, walkers, ambientTraffic));
        if (mode !== 'IDLE' && mode !== 'TRAFFIC' && walkers && walkers.length) {
          const s = entry.sim;
          const vSpd = Math.hypot(s.vel.x, s.vel.z);
          if (vSpd > 2.5) {
            for (let wi = 0; wi < walkers.length; wi++) {
              const w = walkers[wi];
              if (!w) continue;
              const dx = w.x - s.pos.x, dz = w.z - s.pos.z;
              if (dx * dx + dz * dz > 16 * 16) continue;
              const sw = computePedestrianSwerveSteer(s, w, inp.steer || 0);
              if (sw.along <= 0 || sw.along > 14) continue;
              if (Math.abs(sw.signedLat) < 1.9) {
                inp = {
                  throttle: Math.min(inp.throttle, 0.25),
                  brake: Math.max(inp.brake, sw.along < 8 ? 0.55 : 0.25),
                  steer: sw.steer,
                  handbrake: inp.handbrake || 0
                };
                break;
              }
            }
          }
        }
        // PROP-23: Enable castShadow on AI vehicles within Cascade 0 range (55 m)
        if (entry.visuals && typeof entry.visuals.setCastShadow === 'function') {
          const dxF = entry.sim.pos.x - focusX, dzF = entry.sim.pos.z - focusZ;
          entry.visuals.setCastShadow(dxF * dxF + dzF * dzF <= 55 * 55);
        }
        // Pass all other vehicles (player + other AI + promoted traffic) for symmetric N-vs-N collisions
        othersScratch.length = 0;
        for (let j = 0; j < allSimsScratch.length; j++) {
          if (allSimsScratch[j] !== entry.sim) othersScratch.push(allSimsScratch[j]);
        }
        entry.sim.step(dt, inp, track, othersScratch);
      }
    }

    function getAllSims(playerSim) {
      const list = playerSim ? [playerSim] : [];
      for (let i = 0; i < vehicles.length; i++) list.push(vehicles[i].sim);
      return list;
    }

    function getAISims() {
      const list = [];
      for (let i = 0; i < vehicles.length; i++) list.push(vehicles[i].sim);
      return list;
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
      setXRay: setXRay,
      setHeadlights: setHeadlights,
      setThermalVision: setThermalVision,
      setTuning: setTuning,
      stepAll: stepAll,
      clearAll: clearAll
    };
  }

  registry.PSXAIFleet = {
    AI_MODES: AI_MODES,
    createAIFleetManager: createAIFleetManager,
    getSpawnForIndex: getSpawnForIndex,
    computePedestrianSwerveSteer: computePedestrianSwerveSteer
  };
})();

export const computePedestrianSwerveSteer = registry.PSXAIFleet.computePedestrianSwerveSteer;
export default registry.PSXAIFleet;
