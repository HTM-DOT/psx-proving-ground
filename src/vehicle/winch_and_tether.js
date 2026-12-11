import * as THREE from 'three';
import { registry } from '../registry.js';

/**
 * Item 5: Physical Tow Winch & Elastic Steel Chain Tether
 * Connects player vehicle to nearest AI vehicle or fixed world anchor with
 * spring-damper tension forces, reel-in winching, overload snap, and sagging 3D chain mesh.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXWinchTether = api;
  }
})(registry, function () {
  'use strict';

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  function createWinchManager(scene) {
    const SEGMENTS = 14;
    const links = [];
    const group = (typeof THREE !== 'undefined') ? new THREE.Group() : null;
    if (group) {
      group.name = 'PhysicalWinchChain';
      group.visible = false;
      const linkGeo = new THREE.BoxGeometry(0.10, 0.08, 0.55);
      const linkMat = new THREE.MeshLambertMaterial({ color: 0xc2b288 });
      const hookGeo = new THREE.BoxGeometry(0.24, 0.20, 0.24);
      const hookMat = new THREE.MeshLambertMaterial({ color: 0xd94b2b });
      for (let i = 0; i < SEGMENTS; i++) {
        const m = new THREE.Mesh(linkGeo, linkMat);
        group.add(m);
        links.push(m);
      }
      const hookA = new THREE.Mesh(hookGeo, hookMat);
      const hookB = new THREE.Mesh(hookGeo, hookMat);
      group.add(hookA);
      group.add(hookB);
      group.userData.hookA = hookA;
      group.userData.hookB = hookB;
      if (scene) scene.add(group);
    }

    const state = {
      attached: false,
      targetSim: null,
      anchorPos: { x: 0, y: 0.6, z: 0 },
      restLength: 7.5,
      tension: 0,
      reeling: false,
      snappedTimer: 0
    };

    function getBumperWorld(sim, isRear) {
      const sy = Math.sin(sim.yaw || 0);
      const cy = Math.cos(sim.yaw || 0);
      const hl = (sim.spec && sim.spec.halfLength) ? sim.spec.halfLength : 2.2;
      const sgn = isRear ? 1 : -1;
      return {
        x: sim.pos.x + sy * hl * sgn,
        y: sim.pos.y,
        z: sim.pos.z + cy * hl * sgn
      };
    }

    function attach(playerSim, aiSims) {
      if (!playerSim) return false;
      let bestSim = null;
      let bestDist = 30.0;
      if (Array.isArray(aiSims)) {
        for (let i = 0; i < aiSims.length; i++) {
          const ai = aiSims[i];
          if (!ai || ai === playerSim) continue;
          const d = Math.hypot(ai.pos.x - playerSim.pos.x, ai.pos.z - playerSim.pos.z);
          if (d < bestDist) {
            bestDist = d;
            bestSim = ai;
          }
        }
      }
      state.attached = true;
      state.reeling = false;
      state.tension = 0;
      if (bestSim) {
        state.targetSim = bestSim;
        state.restLength = clamp(bestDist, 3.5, 24.0);
      } else {
        // Attach to a fixed world anchor 16m ahead of player
        const sy = Math.sin(playerSim.yaw || 0);
        const cy = Math.cos(playerSim.yaw || 0);
        state.targetSim = null;
        state.anchorPos.x = playerSim.pos.x - sy * 16.0;
        state.anchorPos.y = Math.max(0.5, playerSim.pos.y);
        state.anchorPos.z = playerSim.pos.z - cy * 16.0;
        state.restLength = 15.5;
      }
      if (group) group.visible = true;
      return true;
    }

    function detach() {
      state.attached = false;
      state.targetSim = null;
      state.reeling = false;
      state.tension = 0;
      if (group) group.visible = false;
    }

    function toggleAttach(playerSim, aiSims) {
      if (state.attached) {
        detach();
        return false;
      }
      return attach(playerSim, aiSims);
    }

    function setReelIn(active) {
      state.reeling = Boolean(active);
    }

    function update(dt, playerSim) {
      if (state.snappedTimer > 0) state.snappedTimer = Math.max(0, state.snappedTimer - dt);
      if (!state.attached || !playerSim) {
        if (group) group.visible = false;
        return state;
      }
      const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));

      // Reel in cable when holding H
      if (state.reeling) {
        state.restLength = Math.max(2.6, state.restLength - stepDt * 6.5);
      }

      const pA = getBumperWorld(playerSim, Boolean(state.targetSim));
      const pB = state.targetSim ? getBumperWorld(state.targetSim, false) : state.anchorPos;

      const dx = pB.x - pA.x;
      const dy = pB.y - pA.y;
      const dz = pB.z - pA.z;
      const dist = Math.hypot(dx, dy, dz) || 0.001;
      const nx = dx / dist;
      const ny = dy / dist;
      const nz = dz / dist;

      const stretch = dist - state.restLength;
      if (stretch > 0) {
        // Snap if massively over-stretched
        if (dist > state.restLength * 2.55 + 8.0) {
          detach();
          state.snappedTimer = 1.5;
          return state;
        }
        const relVx = (state.targetSim ? state.targetSim.vel.x : 0) - playerSim.vel.x;
        const relVy = (state.targetSim ? state.targetSim.vel.y : 0) - playerSim.vel.y;
        const relVz = (state.targetSim ? state.targetSim.vel.z : 0) - playerSim.vel.z;
        const relAlong = relVx * nx + relVy * ny + relVz * nz;

        const springK = 14500;
        const dampC = 2200;
        const force = clamp(stretch * springK + Math.max(0, relAlong) * dampC, 0, 58000);
        state.tension = clamp(force / 42000, 0, 1);

        const imp = force * stepDt;
        const mA = (playerSim.spec && playerSim.spec.mass) ? playerSim.spec.mass : 1320;
        playerSim.vel.x = clamp(playerSim.vel.x + (nx * imp) / mA, -58, 58);
        playerSim.vel.y = clamp(playerSim.vel.y + (ny * imp) / mA, -28, 28);
        playerSim.vel.z = clamp(playerSim.vel.z + (nz * imp) / mA, -58, 58);

        if (state.targetSim) {
          const mB = (state.targetSim.spec && state.targetSim.spec.mass) ? state.targetSim.spec.mass : 1320;
          state.targetSim.vel.x = clamp(state.targetSim.vel.x - (nx * imp) / mB, -58, 58);
          state.targetSim.vel.y = clamp(state.targetSim.vel.y - (ny * imp) / mB, -28, 28);
          state.targetSim.vel.z = clamp(state.targetSim.vel.z - (nz * imp) / mB, -58, 58);
        }
      } else {
        state.tension = 0;
      }

      // Render sagging catenary 3D chain links
      if (group && links.length > 0) {
        group.visible = true;
        const slack = Math.max(0, state.restLength - dist);
        const sag = clamp(slack * 0.28, 0, 1.35);
        const segLen = dist / SEGMENTS;
        for (let i = 0; i < SEGMENTS; i++) {
          const t0 = i / SEGMENTS;
          const t1 = (i + 1) / SEGMENTS;
          const tm = (t0 + t1) * 0.5;
          const sagM = Math.sin(tm * Math.PI) * sag;
          const mx = pA.x + dx * tm;
          const my = Math.max(0.08, pA.y + dy * tm - sagM);
          const mz = pA.z + dz * tm;
          const m = links[i];
          m.position.set(mx, my, mz);
          m.scale.set(1, 1, Math.max(0.25, segLen / 0.52));
          m.lookAt(pA.x + dx * t1, Math.max(0.08, pA.y + dy * t1 - Math.sin(t1 * Math.PI) * sag), pA.z + dz * t1);
        }
        if (group.userData.hookA) group.userData.hookA.position.set(pA.x, pA.y, pA.z);
        if (group.userData.hookB) group.userData.hookB.position.set(pB.x, pB.y, pB.z);
      }
      return state;
    }

    return {
      attach: attach,
      detach: detach,
      toggleAttach: toggleAttach,
      setReelIn: setReelIn,
      update: update,
      reset: detach,
      getState: function () { return state; }
    };
  }

  return {
    createWinchManager: createWinchManager
  };
});

export default registry.PSXWinchTether;
