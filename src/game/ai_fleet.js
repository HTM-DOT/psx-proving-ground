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

  function getSpawnForIndex(track, idx) {
    if (track && track.spawns && Array.isArray(track.spawns.aiSpawns) && track.spawns.aiSpawns.length > 0) {
      return track.spawns.aiSpawns[idx % track.spawns.aiSpawns.length];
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

  // Distinct AI fleet presets across the expanded 5-vehicle roster
  const AI_PRESETS = [
    { specKey: 'coupeGT', paintOverride: 'crashTest', name: 'TARGET 01' },
    { specKey: 'rally96', paintOverride: null, name: 'AI RALLY' },
    { specKey: 'pickup4x4', paintOverride: null, name: 'AI 4X4' },
    { specKey: 'truckT65', paintOverride: null, name: 'AI CARGO' }
  ];

  const AI_MODES = ['IDLE', 'TRAFFIC', 'CHASE', 'POLICE', 'DERBY'];

  // On maps with a road router (the open world), pursuers follow roads until they are close.
  function routeTarget(entry, track, tx, tz) {
    entry.routed = false;
    if (!track || !track.routeToward) return { x: tx, z: tz };
    const goal = track.routeToward(entry, entry.sim.pos.x, entry.sim.pos.z, tx, tz);
    entry.routed = goal.x !== tx || goal.z !== tz;
    entry.turnAhead = goal.turn || 0;
    entry.turnDist = goal.turnDist != null ? goal.turnDist : Infinity;
    return goal;
  }

  // While following roads, drive like a road: about 85 km/h, slower into a turn.
  function limitRoutedSpeed(entry, inp) {
    if (!entry.routed) return inp;
    const sim = entry.sim;
    const spd = Math.hypot(sim.vel.x, sim.vel.z);
    const turn = Math.abs(inp.steer || 0);
    let cap = turn > 0.5 ? 13 : turn > 0.25 ? 18 : 24;
    // a corner coming up: slow down before it instead of sliding wide onto the sidewalk
    if (entry.turnAhead > 0.6 && entry.turnDist < 45) cap = Math.min(cap, 7 + entry.turnDist * 0.3 + (Math.PI - entry.turnAhead) * 2);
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
        const disposed = new Set();
        entry.visuals.root.traverse(function (obj) {
          if (obj.geometry && !disposed.has(obj.geometry) && typeof obj.geometry.dispose === 'function') {
            disposed.add(obj.geometry);
            obj.geometry.dispose();
          }
        });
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

      const path = (track && track.spawns && track.spawns.targetPath) || (track && track.targetPath) || [];
      let bestWp = 0;
      let bestD = Infinity;
      for (let i = 0; i < path.length; i++) {
        const d = Math.hypot(path[i].x - spawnPos.x, path[i].z - spawnPos.z);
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
        wpIdx: bestWp,
        laneOffset: (idx % 2 === 0 ? -1.8 : 1.8),
        stuckTimer: 0,
        reverseTimer: 0
      });
    }

    function rebuildFleet(track, count) {
      currentTrack = track;
      desiredCount = clamp(count != null ? count : desiredCount, 0, 4);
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

    function computeInputForAI(entry, dt, playerSim, allSims, track, chase) {
      const sim = entry.sim;
      if (mode === 'IDLE') {
        return { throttle: 0, brake: 0.45, steer: 0, handbrake: 1 };
      }

      const spd = Math.hypot(sim.vel.x, sim.vel.z);
      if (entry.reverseTimer > 0) {
        entry.reverseTimer -= dt;
        return { throttle: 0, brake: 0.9, steer: entry.laneOffset > 0 ? -0.8 : 0.8, handbrake: 0 };
      }
      if (spd < 1.0 && !sim.engineSeized) {
        entry.stuckTimer += dt;
        if (entry.stuckTimer > 2.2) {
          entry.reverseTimer = 1.15;
          entry.stuckTimer = 0;
          return { throttle: 0, brake: 0.9, steer: 0.7, handbrake: 0 };
        }
      } else {
        entry.stuckTimer = Math.max(0, entry.stuckTimer - dt * 2);
      }

      if (mode === 'TRAFFIC') {
        const path = (track && track.spawns && track.spawns.targetPath) || (track && track.targetPath) || [];
        if (path.length === 0) {
          return { throttle: 0.35, brake: 0, steer: 0.25, handbrake: 0 };
        }
        const wp = path[entry.wpIdx % path.length];
        const nav = computeSteerToward(sim, wp.x, wp.z);
        if (nav.dist < 12.0) {
          entry.wpIdx = (entry.wpIdx + 1) % path.length;
        }
        const targetSpd = Math.abs(nav.err) > 0.65 ? 11 : 19;
        return {
          throttle: spd < targetSpd ? 0.70 : 0.14,
          brake: spd > targetSpd + 4 ? 0.35 : 0,
          steer: nav.steer,
          handbrake: 0
        };
      }

      if (chase && chase.onFoot && (mode === 'CHASE' || mode === 'POLICE')) {
        // someone on foot: drive up to them and stop short instead of running them over
        const distF = Math.hypot(chase.pos.x - sim.pos.x, chase.pos.z - sim.pos.z);
        if (distF < 9) return { throttle: 0, brake: 1, steer: 0, handbrake: spd < 2 ? 1 : 0 };
        const goalF = routeTarget(entry, track, chase.pos.x, chase.pos.z);
        const navF = computeSteerToward(sim, goalF.x, goalF.z);
        const want = Math.min(22, 3 + (distF - 9) * 0.6);
        return { throttle: spd < want ? 0.8 : 0, brake: spd > want + 2 ? 0.6 : 0, steer: navF.steer, handbrake: 0 };
      }
      if (chase && !chase.onFoot) playerSim = chase;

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

    /** chase: who CHASE and POLICE cars go after, when that isn't playerSim (the player on foot: {pos, vel, yaw, onFoot: true}) */
    function stepAll(dt, playerSim, track, chase) {
      const allSims = [playerSim];
      for (let i = 0; i < vehicles.length; i++) {
        allSims.push(vehicles[i].sim);
      }

      for (let i = 0; i < vehicles.length; i++) {
        const entry = vehicles[i];
        entry.routed = false; // set again by routeTarget when this frame follows roads
        const inp = limitRoutedSpeed(entry, computeInputForAI(entry, dt, playerSim, allSims, track, chase));
        // Pass all other vehicles so VehicleSim resolves N-vs-N car-to-car collisions cleanly
        const others = [];
        for (let j = 0; j < allSims.length; j++) {
          if (allSims[j] !== entry.sim) others.push(allSims[j]);
        }
        entry.sim.step(dt, inp, track, others);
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
      /** one more car (up to four), without moving the ones already out */
      addOne: function (track) { if (vehicles.length < 4) { currentTrack = track || currentTrack; spawnOne(vehicles.length, currentTrack); desiredCount = vehicles.length; } },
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
    getSpawnForIndex: getSpawnForIndex
  };
})();

export default registry.PSXAIFleet;
