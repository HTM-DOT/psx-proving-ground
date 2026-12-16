import * as THREE from 'three';
import { clamp, wrapAngle, hypot2 } from '../shared/math.js';
import {
  SEATS,
  clipCameraToWorld as rigClipCameraToWorld,
  clipInteriorCamera,
  getInteriorCamDist
} from './camera_rig.js';

/**
 * A25 / P48 / A38 / P76 / P77 / P88 / P90:
 * Modular Camera Controller extracted from main.js:
 *  - Unified BASE_FOV = 58 (no 58° <-> 60° drift)
 *  - Cockpit near plane clamped to 0.18 (never 0.08) + tightened far plane (<= 900)
 *  - Always restores camera.near = 0.35 & exterior far when leaving cockpit, on foot, or switching maps
 *  - Propagates active world-space / pocket interior and real camYaw to clipCameraToWorld
 *  - Updates 3D audio listener pose each frame via audio.setListenerPose(x, y, z, camYaw)
 */

export const BASE_FOV = 58;
export const COCKPIT_NEAR = 0.18;
export const EXTERIOR_NEAR = 0.35;
export const COCKPIT_FAR_MAX = 900;

export function createCameraController(deps) {
  const _camFwd = new THREE.Vector3();
  let savedExteriorFar = null;
  let cockpitFarActive = false;

  function applyNearFar(camera, isCockpit) {
    if (!camera || typeof camera.updateProjectionMatrix !== 'function') return false;
    let dirty = false;
    const targetNear = isCockpit ? COCKPIT_NEAR : EXTERIOR_NEAR;
    if (Math.abs((camera.near || EXTERIOR_NEAR) - targetNear) > 0.002) {
      camera.near = targetNear;
      dirty = true;
    }
    if (isCockpit) {
      if (!cockpitFarActive && Number.isFinite(camera.far)) {
        savedExteriorFar = camera.far;
      }
      cockpitFarActive = true;
      const targetFar = Math.min(savedExteriorFar || camera.far || 1400, COCKPIT_FAR_MAX);
      if (Number.isFinite(camera.far) && Math.abs(camera.far - targetFar) > 1.0) {
        camera.far = targetFar;
        dirty = true;
      }
    } else if (cockpitFarActive) {
      cockpitFarActive = false;
      if (Number.isFinite(savedExteriorFar) && Math.abs((camera.far || savedExteriorFar) - savedExteriorFar) > 1.0) {
        camera.far = savedExteriorFar;
        dirty = true;
      }
      savedExteriorFar = null;
    }
    if (dirty) camera.updateProjectionMatrix();
    return dirty;
  }

  function resetExteriorCamera(camera, resetFov = true) {
    if (!camera || typeof camera.updateProjectionMatrix !== 'function') return;
    let dirty = false;
    if (Math.abs((camera.near || EXTERIOR_NEAR) - EXTERIOR_NEAR) > 0.002) {
      camera.near = EXTERIOR_NEAR;
      dirty = true;
    }
    if (cockpitFarActive) {
      cockpitFarActive = false;
      if (Number.isFinite(savedExteriorFar) && Math.abs((camera.far || savedExteriorFar) - savedExteriorFar) > 1.0) {
        camera.far = savedExteriorFar;
        dirty = true;
      }
      savedExteriorFar = null;
    }
    if (resetFov && camera.fov !== undefined && Math.abs(camera.fov - BASE_FOV) > 0.01) {
      camera.fov = BASE_FOV;
      dirty = true;
    }
    if (dirty) camera.updateProjectionMatrix();
  }

  function noteMapViewDistance(farVal) {
    if (Number.isFinite(farVal) && farVal > 0) {
      savedExteriorFar = farVal;
      cockpitFarActive = false;
    }
  }

  function clipCameraToWorld(px, py, pz, outVec, isOnFoot, camYaw) {
    const track = deps.getTrack();
    const activeInterior = deps.getActiveInterior ? deps.getActiveInterior() : null;
    return rigClipCameraToWorld(px, py, pz, outVec, track, isOnFoot, activeInterior, camYaw);
  }

  function updateInteriorCamera(dt, state) {
    const camera = deps.getCamera();
    const w = state.onFoot.state;
    const interior = state.interior;
    const keys = state.keys;
    const gpInput = state.gpInput;

    applyNearFar(camera, false);

    // A23: Decouple KeyE from camera yaw so [E] interact never jerks camera right
    const yawRate = (keys.KeyQ ? 1 : 0) * 1.9 - gpInput.camX * 2.4;
    const pitchRate = gpInput.camY * 1.5;
    if (Math.abs(yawRate) > 0.001 || Math.abs(pitchRate) > 0.001) {
      state.lastCamInputSec = state.simClockSec;
      state.footCamYaw = wrapAngle(state.footCamYaw + yawRate * dt);
      state.footCamPitch = clamp(state.footCamPitch + pitchRate * dt, -0.35, 0.95);
    }

    const pivX = w.pos.x, pivY = w.pos.y + (w.seated ? 1.15 : 1.55), pivZ = w.pos.z;
    let clippedNow = false;
    if (state.footFirstPerson) {
      if (state.walkerBody) state.walkerBody.root.visible = false;
      state._camDesired.set(w.pos.x, w.pos.y + (w.seated ? 1.22 : 1.62), w.pos.z);
      clipInteriorCamera(pivX, pivY, pivZ, state._camDesired, interior, state.footCamYaw);
    } else {
      if (state.walkerBody) state.walkerBody.root.visible = true;
      const dist = getInteriorCamDist(state.footCamDist, interior);
      const cp = Math.cos(state.footCamPitch);
      state._camDesired.set(
        pivX + Math.sin(state.footCamYaw) * cp * dist,
        pivY + Math.sin(state.footCamPitch) * dist,
        pivZ + Math.cos(state.footCamYaw) * cp * dist
      );
      clippedNow = clipInteriorCamera(pivX, pivY, pivZ, state._camDesired, interior, state.footCamYaw);
    }

    if (!state.interiorCam || state.footFirstPerson) {
      state.interiorCam = state.interiorCam || { x: state._camDesired.x, y: state._camDesired.y, z: state._camDesired.z };
      state.interiorCam.x = state._camDesired.x;
      state.interiorCam.y = state._camDesired.y;
      state.interiorCam.z = state._camDesired.z;
    } else {
      const k = Math.min(1, dt * (clippedNow ? 20 : 11));
      state.interiorCam.x += (state._camDesired.x - state.interiorCam.x) * k;
      state.interiorCam.y += (state._camDesired.y - state.interiorCam.y) * k;
      state.interiorCam.z += (state._camDesired.z - state.interiorCam.z) * k;
      clipInteriorCamera(pivX, pivY, pivZ, state.interiorCam, interior, state.footCamYaw);
    }

    camera.position.set(state.interiorCam.x, state.interiorCam.y, state.interiorCam.z);
    if (camera.up && camera.up.set) camera.up.set(0, 1, 0);
    const targetFov = state.footFirstPerson ? 68 : 64;
    if (camera.fov !== undefined && Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 8);
      camera.updateProjectionMatrix();
    }
    if (state.footFirstPerson) {
      const cp = Math.cos(state.footCamPitch);
      state._camLook.set(
        state.interiorCam.x - Math.sin(state.footCamYaw) * cp * 3.0,
        state.interiorCam.y - Math.sin(state.footCamPitch) * 3.0,
        state.interiorCam.z - Math.cos(state.footCamYaw) * cp * 3.0
      );
    } else {
      state._camLook.set(
        w.pos.x - Math.sin(state.footCamYaw) * 2.6,
        w.pos.y + 1.42,
        w.pos.z - Math.cos(state.footCamYaw) * 2.6
      );
    }
    camera.lookAt(state._camLook);
  }

  function updateFootCamera(dt, state) {
    const camera = deps.getCamera();
    const track = deps.getTrack();
    const w = state.onFoot.state;
    if (state.interior) {
      updateInteriorCamera(dt, state);
      return;
    }
    // P48: Always guarantee exterior near plane (0.35) on foot
    applyNearFar(camera, false);

    const keys = state.keys;
    const gpInput = state.gpInput;
    const yawRate = (keys.KeyQ ? 1 : 0) * 1.9 - gpInput.camX * 2.4;
    const pitchRate = gpInput.camY * 1.5;
    if (Math.abs(yawRate) > 0.001 || Math.abs(pitchRate) > 0.001) {
      state.lastCamInputSec = state.simClockSec;
      state.footCamYaw = wrapAngle(state.footCamYaw + yawRate * dt);
      state.footCamPitch = clamp(state.footCamPitch + pitchRate * dt, -0.45, 1.1);
    } else if (!state.footFirstPerson && w.speed > 0.8 && state.simClockSec - state.lastCamInputSec > 1.5 && Math.cos(wrapAngle(w.yaw - state.footCamYaw)) > 0.6) {
      state.footCamYaw = wrapAngle(state.footCamYaw + wrapAngle(w.yaw - state.footCamYaw) * Math.min(1, dt * 1.4));
    }

    const down = w.down > 0 ? 1 : 0;
    if (state.footFirstPerson && !down) {
      if (state.walkerBody) state.walkerBody.root.visible = false;
      state._camCurrent.set(w.pos.x, w.pos.y + 1.62, w.pos.z);
      camera.position.copy(state._camCurrent);
      if (camera.up && camera.up.set) camera.up.set(0, 1, 0);
      const fpFov = state.binocularsZoomed ? 28 : 68;
      if (camera.fov !== undefined && Math.abs(camera.fov - fpFov) > 0.05) {
        camera.fov += (fpFov - camera.fov) * Math.min(1, dt * 8);
        camera.updateProjectionMatrix();
      }
      const cp = Math.cos(state.footCamPitch);
      state._camLook.set(
        w.pos.x - Math.sin(state.footCamYaw) * cp * 4.0,
        w.pos.y + 1.62 - Math.sin(state.footCamPitch) * 4.0,
        w.pos.z - Math.cos(state.footCamYaw) * cp * 4.0
      );
      camera.lookAt(state._camLook);
      return;
    }

    if (state.walkerBody) state.walkerBody.root.visible = true;
    const pivotY = w.pos.y + (down ? 0.5 : 1.55);
    const wsInterior = deps.getActiveInterior ? deps.getActiveInterior() : null;
    const targetDist = wsInterior ? getInteriorCamDist(state.footCamDist, wsInterior) : state.footCamDist;
    const cp = Math.cos(state.footCamPitch);
    state._camCurrent.set(
      w.pos.x + Math.sin(state.footCamYaw) * cp * targetDist,
      pivotY + Math.sin(state.footCamPitch) * targetDist,
      w.pos.z + Math.cos(state.footCamYaw) * cp * targetDist
    );
    clipCameraToWorld(w.pos.x, pivotY, w.pos.z, state._camCurrent, true, state.footCamYaw);
    if (!wsInterior && track && track.getGroundInfo) {
      const gy = track.getGroundInfo(state._camCurrent.x, state._camCurrent.z).height + 0.35;
      if (state._camCurrent.y < gy) state._camCurrent.y = gy;
    }
    if (state.camShake > 0.002) {
      state._camCurrent.x += (Math.random() - 0.5) * state.camShake;
      state._camCurrent.y += (Math.random() - 0.5) * state.camShake;
      state.camShake = Math.max(0, state.camShake - dt * 1.6);
    }
    if (state.footCamBlendT > 0) {
      state.footCamBlendT = Math.max(0, state.footCamBlendT - dt);
      const raw = clamp(1 - state.footCamBlendT / state.FOOT_CAM_BLEND_DUR, 0, 1);
      const u = raw * raw * (3 - 2 * raw);
      state._camCurrent.lerpVectors(state.footCamFromPos, state._camCurrent, u);
    }
    camera.position.copy(state._camCurrent);
    if (camera.up && camera.up.set) camera.up.set(0, 1, 0);
    const targetFov = state.binocularsZoomed ? 28 : BASE_FOV;
    if (camera.fov !== undefined && Math.abs(camera.fov - targetFov) > 0.05) {
      camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 6);
      camera.updateProjectionMatrix();
    }
    state._camLook.set(w.pos.x - Math.sin(state.footCamYaw) * 2.0, pivotY - 0.1, w.pos.z - Math.cos(state.footCamYaw) * 2.0);
    camera.lookAt(state._camLook);
  }

  function updateVehicleCamera(dt, state) {
    const camera = deps.getCamera();
    const playerSim = state.playerSim;
    const playerVis = state.playerVis;
    const playerSpecKey = state.playerSpecKey;
    const keys = state.keys;
    const gpInput = state.gpInput;
    const p = playerSim.pos;
    const yaw = playerSim.yaw;
    const fwdX = -Math.sin(yaw);
    const fwdZ = -Math.cos(yaw);
    const pivotY = p.y + (playerSpecKey === 'truckT65' || playerSpecKey === 'bus88' ? 1.45 : (playerSpecKey === 'monster99' ? 1.25 : 0.78));

    const keyCamYaw = (keys.KeyQ ? 1 : 0) - (keys.KeyE ? 1 : 0);
    const stickYaw = -gpInput.camX;
    const stickPitch = gpInput.camY;
    const yawRate = keyCamYaw * 1.9 + stickYaw * 2.4 + (state.titleOpen ? 0.32 : 0);
    const pitchRate = stickPitch * 1.5;

    if (Math.abs(yawRate) > 0.001 || Math.abs(pitchRate) > 0.001) {
      state.lastCamInputSec = state.simClockSec;
      if (state.camIndex === 0) {
        state.chaseYawOffset = wrapAngle(state.chaseYawOffset + yawRate * dt);
        state.chasePitch = clamp(state.chasePitch + pitchRate * dt, 0.06, 1.15);
      } else if (state.camIndex === 1 || state.camIndex === 2) {
        state.hoodYawOffset = clamp(state.hoodYawOffset + yawRate * dt, -1.65, 1.65);
        state.hoodPitchOffset = clamp(state.hoodPitchOffset - pitchRate * 0.65 * dt, -0.25, 0.35);
      } else {
        state.orbitYaw = wrapAngle(state.orbitYaw + yawRate * dt);
        state.orbitPitch = clamp(state.orbitPitch + pitchRate * dt, 0.06, 1.25);
      }
    }

    let resolvedCamYaw = yaw;
    if (state.camIndex === 0) {
      const horizSpeed = hypot2(playerSim.vel.x, playerSim.vel.z);
      const fwdSpeed = playerSim.vel.x * fwdX + playerSim.vel.z * fwdZ;
      if (!state.dragging && fwdSpeed > 1.8 && (state.simClockSec - state.lastCamInputSec) > 2.5) {
        const recenterAlpha = 1.0 - Math.exp(-2.2 * dt);
        state.chaseYawOffset = wrapAngle(state.chaseYawOffset) * (1.0 - recenterAlpha);
        if (Math.abs(state.chaseYawOffset) < 0.004) state.chaseYawOffset = 0;
      }
      const speedBoost = clamp(horizSpeed * 0.055, 0, 1.8);
      const specDistBoost = (playerSpecKey === 'truckT65' || playerSpecKey === 'bus88') ? 2.3 : (playerSpecKey === 'monster99' ? 1.4 : (playerSpecKey === 'pickup4x4' ? 0.9 : 0));
      const effDist = state.chaseDist + speedBoost + specDistBoost;

      let dynamicYaw = yaw;
      if (fwdSpeed > 3.5 && horizSpeed > 4.0) {
        const velYaw = Math.atan2(-playerSim.vel.x, -playerSim.vel.z);
        const yawDiff = wrapAngle(velYaw - yaw);
        const blendW = clamp((horizSpeed - 3.5) / 14.0, 0, 0.42);
        dynamicYaw = wrapAngle(yaw + yawDiff * blendW);
      }
      const worldCamYaw = dynamicYaw + state.chaseYawOffset;
      resolvedCamYaw = worldCamYaw;
      const cp = Math.cos(state.chasePitch);
      state._camDesired.set(
        p.x + Math.sin(worldCamYaw) * cp * effDist,
        p.y + Math.sin(state.chasePitch) * effDist + ((playerSpecKey === 'truckT65' || playerSpecKey === 'bus88') ? 1.15 : 0.35),
        p.z + Math.cos(worldCamYaw) * cp * effDist
      );
      const desiredClipped = clipCameraToWorld(p.x, pivotY, p.z, state._camDesired, false, worldCamYaw);
      const followRate = desiredClipped ? 26.0 : (state.dragging ? 18.0 : 9.5);
      const alpha = 1.0 - Math.exp(-followRate * dt);
      state._camCurrent.lerp(state._camDesired, alpha);
      clipCameraToWorld(p.x, pivotY, p.z, state._camCurrent, false, worldCamYaw);

      const apexYaw = yaw + clamp((playerSim.steerAngle || 0) * 0.42, -0.25, 0.25);
      const apexFwdX = -Math.sin(apexYaw);
      const apexFwdZ = -Math.cos(apexYaw);
      const lookAhead = 3.6 * Math.max(0, Math.cos(state.chaseYawOffset));
      state._camLook.set(p.x + apexFwdX * lookAhead, p.y + (playerSpecKey === 'truckT65' ? 1.15 : 0.58), p.z + apexFwdZ * lookAhead);
    } else if (state.camIndex === 1 || state.camIndex === 2) {
      const cp = Math.cos(playerSim.pitch || 0);
      const sp = Math.sin(playerSim.pitch || 0);
      const cy = Math.cos(yaw);
      const sy = Math.sin(yaw);
      const cr = Math.cos(playerSim.roll || 0);
      const sr = Math.sin(playerSim.roll || 0);
      const r00 = cy * cr + sy * sp * sr, r10 = cp * sr, r20 = -sy * cr + cy * sp * sr;
      const r01 = -cy * sr + sy * sp * cr, r11 = cp * cr, r21 = sy * sr + cy * sp * cr;
      const r02 = sy * cp, r12 = -sp, r22 = cy * cp;

      const st = SEATS[playerSpecKey] || SEATS.sedan90;
      const isCockpit = state.camIndex === 2;
      const eye3d = isCockpit && playerVis && playerVis.internals && playerVis.internals.cockpitEyeLocal;
      const lxSeat = isCockpit ? (eye3d ? eye3d.x : st.sx) : 0;
      const lySeat = isCockpit ? (eye3d ? eye3d.y : st.cy) : st.hy;
      const lzSeat = isCockpit ? (eye3d ? eye3d.z : st.cz) : st.hz;

      state._camCurrent.set(
        p.x + lxSeat * r00 + lySeat * r01 + lzSeat * r02,
        p.y + lxSeat * r10 + lySeat * r11 + lzSeat * r12,
        p.z + lxSeat * r20 + lySeat * r21 + lzSeat * r22
      );

      const apexLook = isCockpit ? clamp((playerSim.steerAngle || 0) * 0.16, -0.14, 0.14) : 0;
      const relYaw = state.hoodYawOffset + apexLook;
      const relPitch = clamp(state.hoodPitchOffset * 0.65 - (isCockpit ? 0.085 : 0.05), -0.32, 0.32);
      const lDirX = -Math.sin(relYaw) * Math.cos(relPitch);
      const lDirY = Math.sin(relPitch);
      const lDirZ = -Math.cos(relYaw) * Math.cos(relPitch);
      const wDirX = lDirX * r00 + lDirY * r01 + lDirZ * r02;
      const wDirY = lDirX * r10 + lDirY * r11 + lDirZ * r12;
      const wDirZ = lDirX * r20 + lDirY * r21 + lDirZ * r22;

      state._camLook.set(
        state._camCurrent.x + wDirX * 18.0,
        state._camCurrent.y + wDirY * 18.0,
        state._camCurrent.z + wDirZ * 18.0
      );

      const absRoll = Math.abs(playerSim.roll || 0);
      const upBlend = absRoll > 0.9 ? 1.0 : 0.65;
      if (camera.up && camera.up.set) {
        camera.up.set(r01 * upBlend, r11 * upBlend + (1.0 - upBlend), r21 * upBlend).normalize();
      }
    } else {
      resolvedCamYaw = state.orbitYaw;
      const cp = Math.cos(state.orbitPitch);
      const effOrbit = state.orbitDist + ((playerSpecKey === 'truckT65' || playerSpecKey === 'bus88') ? 2.2 : (playerSpecKey === 'monster99' ? 1.2 : 0));
      state._camCurrent.set(
        p.x + Math.sin(state.orbitYaw) * cp * effOrbit,
        p.y + Math.sin(state.orbitPitch) * effOrbit + 0.5,
        p.z + Math.cos(state.orbitYaw) * cp * effOrbit
      );
      clipCameraToWorld(p.x, pivotY, p.z, state._camCurrent, false, state.orbitYaw);
      state._camLook.set(p.x, p.y + 0.35, p.z);
    }

    if (state.camShake > 0.002) {
      camera.position.set(
        state._camCurrent.x + (Math.random() - 0.5) * state.camShake,
        state._camCurrent.y + (Math.random() - 0.5) * state.camShake,
        state._camCurrent.z + (Math.random() - 0.5) * state.camShake
      );
      if (state.camIndex === 0 || state.camIndex === 3) {
        clipCameraToWorld(p.x, pivotY, p.z, camera.position, false, resolvedCamYaw);
      }
      state.camShake = Math.max(0, state.camShake - dt * 1.6);
    } else {
      camera.position.copy(state._camCurrent);
    }
    if (state.camIndex !== 1 && state.camIndex !== 2 && camera.up && camera.up.set) {
      camera.up.set(0, 1, 0);
    }
    if (camera.fov !== undefined && typeof camera.updateProjectionMatrix === 'function') {
      const horizSpd = hypot2(playerSim.vel.x, playerSim.vel.z);
      const targetFov = state.camIndex === 2
        ? clamp(72 + horizSpd * 0.22 + (playerSim.nitroActive ? 4.5 : 0), 72, 82)
        : (state.camIndex === 1 ? clamp(62 + horizSpd * 0.16, 62, 70) : BASE_FOV);
      if (Math.abs(camera.fov - targetFov) > 0.05) {
        camera.fov += (targetFov - camera.fov) * Math.min(1, dt * 8.0);
        camera.updateProjectionMatrix();
      }
      // A25 / P48: Clamp cockpit near to 0.18 (and far <= 900), restore 0.35 & exterior far outside cockpit
      applyNearFar(camera, state.camIndex === 2);
    }
    camera.lookAt(state._camLook);
  }

  /**
   * A45 / P88: Sync 3D audio listener pose from active camera transform.
   */
  function syncAudioListenerPose(audio, camera) {
    if (!audio || typeof audio.setListenerPose !== 'function' || !camera) return;
    camera.getWorldDirection(_camFwd);
    const camYaw = Math.atan2(-_camFwd.x, -_camFwd.z);
    audio.setListenerPose(camera.position.x, camera.position.y, camera.position.z, camYaw);
  }

  return {
    BASE_FOV,
    COCKPIT_NEAR,
    EXTERIOR_NEAR,
    applyNearFar,
    resetExteriorCamera,
    noteMapViewDistance,
    clipCameraToWorld,
    updateInteriorCamera,
    updateFootCamera,
    updateVehicleCamera,
    syncAudioListenerPose
  };
}
