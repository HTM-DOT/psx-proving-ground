import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, hypot2 } from '../shared/math.js';

/**
 * Item 5 / A20: Physical Tow Winch & Elastic Steel Chain Tether
 * Connects player vehicle to nearest AI vehicle or fixed world anchor with
 * 3D local bumper anchors, terrain-following sagging 3D chain mesh, spring-damper
 * tension forces, 3D (r x J) pitch/roll/yaw torque, reel-in winching, and overload snap.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXWinchTether = api;
  }
})(registry, function () {
  'use strict';

  const _localAnchor = new THREE.Vector3();
  const _worldAnchorA = new THREE.Vector3();
  const _worldAnchorB = new THREE.Vector3();
  const _euler = new THREE.Euler(0, 0, 0, 'YXZ');
  const _quat = new THREE.Quaternion();
  const _dummy = new THREE.Object3D();
  const _velA = { x: 0, y: 0, z: 0 };
  const _velB = { x: 0, y: 0, z: 0 };
  const MAX_SPRING_DT = 1 / 120;

  function createWinchManager(scene) {
    const SEGMENTS = 14;
    const NODE_COUNT = SEGMENTS + 1; // 15 terrain sample points
    const nodeX = new Float32Array(NODE_COUNT);
    const nodeY = new Float32Array(NODE_COUNT);
    const nodeZ = new Float32Array(NODE_COUNT);
    let linksMesh = null;
    let linkGeo = null;
    let linkMat = null;
    let hookGeo = null;
    let hookMat = null;
    let hookA = null;
    let hookB = null;
    let disposed = false;
    let group = (typeof THREE !== 'undefined') ? new THREE.Group() : null;
    if (group) {
      group.name = 'PhysicalWinchChain';
      group.visible = false;
      // Unit-length cylinder oriented along +Z so scaling Z by segLen yields a uniform-radius steel cable
      linkGeo = new THREE.CylinderGeometry(0.034, 0.034, 1.0, 6, 1, false);
      linkGeo.rotateX(Math.PI * 0.5);
      linkMat = new THREE.MeshLambertMaterial({ color: 0xc2b288 });
      hookGeo = new THREE.BoxGeometry(0.24, 0.20, 0.24);
      hookMat = new THREE.MeshLambertMaterial({ color: 0xd94b2b });
      linksMesh = new THREE.InstancedMesh(linkGeo, linkMat, SEGMENTS);
      linksMesh.frustumCulled = false;
      if (linksMesh.instanceMatrix && typeof linksMesh.instanceMatrix.setUsage === 'function') {
        linksMesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      }
      group.add(linksMesh);
      hookA = new THREE.Mesh(hookGeo, hookMat);
      hookB = new THREE.Mesh(hookGeo, hookMat);
      group.add(hookA);
      group.add(hookB);
      group.userData.hookA = hookA;
      group.userData.hookB = hookB;
      group.userData.linksMesh = linksMesh;
      if (scene) scene.add(group);
    }

    let boundTrack = null;

    const state = {
      attached: false,
      targetSim: null,
      anchorIsRearA: false,
      anchorIsRearB: false,
      anchorPos: { x: 0, y: 0.6, z: 0 },
      restLength: 7.5,
      tension: 0,
      reeling: false,
      snappedTimer: 0
    };

    function sampleGroundY(track, x, z, fallbackY) {
      const tr = track || boundTrack;
      if (tr) {
        if (typeof tr.getGroundInfo === 'function') {
          const gi = tr.getGroundInfo(x, z);
          if (gi && Number.isFinite(gi.height)) return gi.height;
        }
        if (typeof tr.sampleHeight === 'function') {
          const h = tr.sampleHeight(x, z);
          if (Number.isFinite(h)) return h;
        }
      }
      return fallbackY;
    }

    /**
     * A20: Compute 3D world-space bumper anchor from local chassis coordinates
     * transformed by full 3D orientation (yaw, pitch, roll).
     */
    function getBumperWorld(sim, isRear, outVec) {
      const out = outVec || { x: 0, y: 0, z: 0 };
      const spec = sim && sim.spec ? sim.spec : null;
      const hl = (spec && Number.isFinite(spec.halfLength)) ? spec.halfLength : 2.2;
      const hh = (spec && Number.isFinite(spec.halfHeight)) ? spec.halfHeight : 0.72;
      // Front bumper sits at -hl, rear bumper at +hl; bumper beam sits slightly below COM
      const localX = 0;
      const localY = -hh * 0.28;
      const localZ = isRear ? hl : -hl;

      const rootObj = sim && sim.visuals && sim.visuals.root;
      if (rootObj && typeof rootObj.localToWorld === 'function') {
        if (typeof rootObj.updateMatrixWorld === 'function') {
          rootObj.updateMatrixWorld(false);
        }
        _localAnchor.set(localX, localY, localZ);
        rootObj.localToWorld(_localAnchor);
        out.x = _localAnchor.x;
        out.y = _localAnchor.y;
        out.z = _localAnchor.z;
        return out;
      }

      _euler.set(sim.pitch || 0, sim.yaw || 0, sim.roll || 0, 'YXZ');
      _quat.setFromEuler(_euler);
      _localAnchor.set(localX, localY, localZ).applyQuaternion(_quat);
      out.x = (sim.pos ? sim.pos.x : 0) + _localAnchor.x;
      out.y = (sim.pos ? sim.pos.y : 0) + _localAnchor.y;
      out.z = (sim.pos ? sim.pos.z : 0) + _localAnchor.z;
      return out;
    }

    /** Apply 3D impulse J = (jx, jy, jz) at world anchor p to sim (linear + 3D r x J torque). */
    function applyImpulse3D(sim, anchorWorld, jx, jy, jz) {
      const m = (sim.spec && sim.spec.mass) ? sim.spec.mass : 1320;
      const invM = 1 / m;
      sim.vel.x = clamp(sim.vel.x + jx * invM, -58, 58);
      sim.vel.y = clamp(sim.vel.y + jy * invM, -28, 28);
      sim.vel.z = clamp(sim.vel.z + jz * invM, -58, 58);

      if (!sim.angVel) return;
      const rx = anchorWorld.x - sim.pos.x;
      const ry = anchorWorld.y - sim.pos.y;
      const rz = anchorWorld.z - sim.pos.z;

      // World-space torque tau = r x J
      const tauWx = ry * jz - rz * jy;
      const tauWy = rz * jx - rx * jz;
      const tauWz = rx * jy - ry * jx;

      // Project horizontal torque components into vehicle local X (pitch) and local Z (roll)
      const cy = Math.cos(sim.yaw || 0);
      const sy = Math.sin(sim.yaw || 0);
      const tauPitch = tauWx * cy - tauWz * sy;
      const tauRoll = tauWx * sy + tauWz * cy;
      const tauYaw = tauWy;

      const ix = Number.isFinite(sim.inertiaX) && sim.inertiaX > 0 ? sim.inertiaX : (m * 1.45);
      const iy = Number.isFinite(sim.inertiaY) && sim.inertiaY > 0 ? sim.inertiaY : (m * 1.85);
      const iz = Number.isFinite(sim.inertiaZ) && sim.inertiaZ > 0 ? sim.inertiaZ : (m * 0.85);

      sim.angVel.x = clamp(sim.angVel.x + (tauPitch * 0.35) / ix, -5.0, 5.0);
      sim.angVel.y = clamp(sim.angVel.y + (tauYaw * 0.35) / iy, -6.0, 6.0);
      sim.angVel.z = clamp(sim.angVel.z + (tauRoll * 0.35) / iz, -5.0, 5.0);
    }

    function attach(playerSim, aiSims, track) {
      if (!playerSim) return false;
      if (track) boundTrack = track;
      let bestSim = null;
      let bestDist = 30.0;
      if (Array.isArray(aiSims)) {
        for (let i = 0; i < aiSims.length; i++) {
          const ai = aiSims[i];
          if (ai === playerSim || !isTargetSimValid(ai)) continue;
          const d = hypot2(ai.pos.x - playerSim.pos.x, ai.pos.z - playerSim.pos.z);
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
        state.anchorIsRearA = chooseRearBumper(playerSim, bestSim.pos);
        state.anchorIsRearB = chooseRearBumper(bestSim, playerSim.pos);
        state.restLength = clamp(bestDist, 3.5, 24.0);
      } else {
        // Attach to a fixed world anchor 16m ahead of player grounded on terrain
        const sy = Math.sin(playerSim.yaw || 0);
        const cy = Math.cos(playerSim.yaw || 0);
        state.targetSim = null;
        state.anchorPos.x = playerSim.pos.x - sy * 16.0;
        state.anchorPos.z = playerSim.pos.z - cy * 16.0;
        const gndY = sampleGroundY(track, state.anchorPos.x, state.anchorPos.z, Math.max(0.5, playerSim.pos.y - 0.5));
        state.anchorPos.y = gndY + 0.55;
        state.anchorIsRearA = chooseRearBumper(playerSim, state.anchorPos);
        state.anchorIsRearB = false;
        state.restLength = 15.5;
      }
      if (group) group.visible = true;
      return true;
    }

    function detach() {
      state.attached = false;
      state.targetSim = null;
      state.anchorIsRearA = false;
      state.anchorIsRearB = false;
      state.reeling = false;
      state.tension = 0;
      if (group) group.visible = false;
    }

    function toggleAttach(playerSim, aiSims, track) {
      if (state.attached) {
        detach();
        return false;
      }
      return attach(playerSim, aiSims, track);
    }

    function setReelIn(active) {
      state.reeling = Boolean(active);
    }

    function setTrack(track) {
      boundTrack = track || null;
    }

    function chooseRearBumper(sim, targetPos) {
      if (!sim || !sim.pos || !targetPos) return false;
      const fwdX = -Math.sin(sim.yaw || 0);
      const fwdZ = -Math.cos(sim.yaw || 0);
      const dirX = targetPos.x - sim.pos.x;
      const dirZ = targetPos.z - sim.pos.z;
      const dot = dirX * fwdX + dirZ * fwdZ;
      return dot < 0;
    }

    function isTargetSimValid(ts) {
      if (!ts || !ts.pos || !ts.vel) return false;
      if (ts.disposed || ts.removed) return false;
      if (!Number.isFinite(ts.pos.x) || !Number.isFinite(ts.pos.y) || !Number.isFinite(ts.pos.z)) return false;
      if (ts.visuals && ts.visuals.root && ts.visuals.root.parent === null) return false;
      return true;
    }

    /** Computes world-space velocity at anchorWorld: v_com + (omega_world x r). */
    function computeAnchorVel(sim, anchorWorld, out) {
      if (!sim || !sim.vel) {
        out.x = 0;
        out.y = 0;
        out.z = 0;
        return out;
      }
      out.x = sim.vel.x || 0;
      out.y = sim.vel.y || 0;
      out.z = sim.vel.z || 0;
      if (sim.angVel && sim.pos) {
        const rx = anchorWorld.x - sim.pos.x;
        const ry = anchorWorld.y - sim.pos.y;
        const rz = anchorWorld.z - sim.pos.z;
        const cy = Math.cos(sim.yaw || 0);
        const sy = Math.sin(sim.yaw || 0);
        const ax = sim.angVel.x || 0;
        const ay = sim.angVel.y || 0;
        const az = sim.angVel.z || 0;
        const wx = ax * cy + az * sy;
        const wy = ay;
        const wz = -ax * sy + az * cy;
        out.x += wy * rz - wz * ry;
        out.y += wz * rx - wx * rz;
        out.z += wx * ry - wy * rx;
      }
      return out;
    }

    function update(dt, playerSim, track) {
      if (disposed) return state;
      if (track) boundTrack = track;
      if (state.snappedTimer > 0) state.snappedTimer = Math.max(0, state.snappedTimer - dt);
      if (!state.attached || !playerSim) {
        if (group) group.visible = false;
        return state;
      }
      if (state.targetSim && !isTargetSimValid(state.targetSim)) {
        detach();
        return state;
      }

      const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));

      // Reel in cable when holding H
      if (state.reeling) {
        state.restLength = Math.max(2.6, state.restLength - stepDt * 6.5);
      }

      // A42 / P80: Use bumper sides locked at attach() time so anchors never flip mid-tow
      const pA = getBumperWorld(playerSim, state.anchorIsRearA, _worldAnchorA);
      const pB = state.targetSim ? getBumperWorld(state.targetSim, state.anchorIsRearB, _worldAnchorB) : state.anchorPos;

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
        const nSub = Math.max(1, Math.ceil(stepDt / MAX_SPRING_DT));
        const subDt = stepDt / nSub;
        const springK = 14500;
        const dampC = 2200;
        let lastForce = 0;

        for (let sIdx = 0; sIdx < nSub; sIdx++) {
          computeAnchorVel(playerSim, pA, _velA);
          computeAnchorVel(state.targetSim, pB, _velB);
          const relVx = _velB.x - _velA.x;
          const relVy = _velB.y - _velA.y;
          const relVz = _velB.z - _velA.z;
          const relAlong = relVx * nx + relVy * ny + relVz * nz;

          const force = clamp(stretch * springK + Math.max(0, relAlong) * dampC, 0, 58000);
          lastForce = force;
          const imp = force * subDt;
          const jx = nx * imp;
          const jy = ny * imp;
          const jz = nz * imp;

          applyImpulse3D(playerSim, pA, jx, jy, jz);
          if (state.targetSim) {
            applyImpulse3D(state.targetSim, pB, -jx, -jy, -jz);
          }
        }
        state.tension = clamp(lastForce / 42000, 0, 1);
      } else {
        state.tension = 0;
      }

      // Render sagging catenary 3D chain links using 15 ground samples + single InstancedMesh
      if (group && linksMesh) {
        group.visible = true;
        const slack = Math.max(0, state.restLength - dist);
        const sag = clamp(slack * 0.28, 0, 1.35);
        for (let k = 0; k < NODE_COUNT; k++) {
          const t = k / SEGMENTS;
          const px = pA.x + dx * t;
          const pz = pA.z + dz * t;
          const gnd = sampleGroundY(track, px, pz, 0);
          nodeX[k] = px;
          nodeY[k] = Math.max(gnd + 0.08, pA.y + dy * t - Math.sin(t * Math.PI) * sag);
          nodeZ[k] = pz;
        }
        for (let i = 0; i < SEGMENTS; i++) {
          const x0 = nodeX[i], y0 = nodeY[i], z0 = nodeZ[i];
          const x1 = nodeX[i + 1], y1 = nodeY[i + 1], z1 = nodeZ[i + 1];
          const mx = (x0 + x1) * 0.5;
          const my = (y0 + y1) * 0.5;
          const mz = (z0 + z1) * 0.5;
          const segLen = Math.hypot(x1 - x0, y1 - y0, z1 - z0);
          _dummy.position.set(mx, my, mz);
          _dummy.scale.set(1, 1, Math.max(0.02, segLen));
          _dummy.lookAt(x1, y1, z1);
          _dummy.updateMatrix();
          linksMesh.setMatrixAt(i, _dummy.matrix);
        }
        linksMesh.instanceMatrix.needsUpdate = true;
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
      setTrack: setTrack,
      update: update,
      reset: detach,
      dispose: function dispose() {
        if (disposed) return;
        disposed = true;
        detach();
        if (group && group.parent) group.parent.remove(group);
        if (linksMesh && typeof linksMesh.dispose === 'function') linksMesh.dispose();
        if (linkGeo && typeof linkGeo.dispose === 'function') linkGeo.dispose();
        if (linkMat && typeof linkMat.dispose === 'function') linkMat.dispose();
        if (hookGeo && typeof hookGeo.dispose === 'function') hookGeo.dispose();
        if (hookMat && typeof hookMat.dispose === 'function') hookMat.dispose();
        linksMesh = null;
        linkGeo = null;
        linkMat = null;
        hookGeo = null;
        hookMat = null;
        hookA = null;
        hookB = null;
        group = null;
        boundTrack = null;
      },
      getState: function () { return state; }
    };
  }

  return {
    createWinchManager: createWinchManager
  };
});

export default registry.PSXWinchTether;
