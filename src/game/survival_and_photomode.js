import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';

/**
 * Items 11, 18, 19: Survival Demolition Waves, Photo Mode / Free Cam, and Live Jump Distance Tracker
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXSurvivalAndPhoto = api;
  }
})(registry, function () {
  'use strict';

  const PHOTO_FILTERS = [
    { id: 'psx', name: 'PSX DEFAULT', css: 'none' },
    { id: 'vhs', name: 'VHS 1998', css: 'contrast(1.18) saturate(1.35) hue-rotate(-6deg)' },
    { id: 'noir', name: 'NOIR B&W', css: 'grayscale(1) contrast(1.38)' },
    { id: 'sepia', name: 'SEPIA 96', css: 'sepia(0.82) contrast(1.14)' }
  ];

  // A23: Framing presets for Photo Mode (FOV, pitch, relative offset from target)
  const PHOTO_PRESETS = [
    { id: 'free', name: 'FREE CAM', fov: 58, pitch: -0.15, dist: 0, height: 0, side: 0 },
    { id: 'hero_low', name: 'HERO LOW', fov: 46, pitch: 0.14, dist: 3.4, height: -0.45, side: 1.1 },
    { id: 'wide_35', name: 'WIDE 35MM', fov: 72, pitch: -0.08, dist: 4.8, height: 0.65, side: -1.3 },
    { id: 'telephoto', name: 'TELEPHOTO', fov: 32, pitch: -0.04, dist: 6.2, height: 0.35, side: 0.9 },
    { id: 'overhead', name: 'OVERHEAD', fov: 56, pitch: -0.92, dist: 2.2, height: 4.5, side: 0.0 },
    { id: 'portrait', name: 'PORTRAIT', fov: 40, pitch: 0.02, dist: 2.4, height: 0.15, side: 0.55 }
  ];

  /**
   * A23: Clamp a 3D camera position strictly inside either an axis-aligned box
   * ({ minX, maxX, minY, maxY, minZ, maxZ }) or a room OBB
   * ({ cx, cz, hx, hz, yaw, floorY, ceilH }).
   */
  function clampPhotoPosition(pos, bounds, getGroundHeight) {
    let groundFloorY = 0.45;
    if (typeof getGroundHeight === 'function') {
      const gh = getGroundHeight(pos.x, pos.z);
      if (Number.isFinite(gh)) groundFloorY = Math.max(groundFloorY, gh + 0.35);
    }
    if (!bounds) {
      pos.y = clamp(pos.y, groundFloorY, Math.max(groundFloorY, 95.0));
      return pos;
    }
    const pad = typeof bounds.pad === 'number' ? bounds.pad : 0.22;
    let minY = typeof bounds.minY === 'number'
      ? bounds.minY
      : (typeof bounds.floorY === 'number' ? bounds.floorY + 0.3 : groundFloorY);
    if (typeof bounds.floorY !== 'number' && typeof getGroundHeight === 'function') {
      minY = Math.max(minY, groundFloorY);
    }
    const maxY = typeof bounds.maxY === 'number'
      ? bounds.maxY
      : (typeof bounds.floorY === 'number' && typeof bounds.ceilH === 'number'
        ? bounds.floorY + bounds.ceilH - 0.25
        : 95.0);
    pos.y = clamp(pos.y, minY, Math.max(minY, maxY));

    if (
      typeof bounds.cx === 'number' && typeof bounds.cz === 'number' &&
      typeof bounds.hx === 'number' && typeof bounds.hz === 'number'
    ) {
      const yaw = typeof bounds.yaw === 'number' ? bounds.yaw : 0;
      const cs = Math.cos(yaw);
      const sn = Math.sin(yaw);
      const dx = pos.x - bounds.cx;
      const dz = pos.z - bounds.cz;
      // World -> local room frame (inverse of x*cs + z*sn, -x*sn + z*cs)
      const lx = dx * cs - dz * sn;
      const lz = dx * sn + dz * cs;
      const limX = Math.max(0.1, bounds.hx - pad);
      const limZ = Math.max(0.1, bounds.hz - pad);
      const clx = clamp(lx, -limX, limX);
      const clz = clamp(lz, -limZ, limZ);
      pos.x = bounds.cx + clx * cs + clz * sn;
      pos.z = bounds.cz - clx * sn + clz * cs;
      return pos;
    }

    if (typeof bounds.minX === 'number' && typeof bounds.maxX === 'number') {
      pos.x = clamp(pos.x, bounds.minX, Math.max(bounds.minX, bounds.maxX));
    }
    if (typeof bounds.minZ === 'number' && typeof bounds.maxZ === 'number') {
      pos.z = clamp(pos.z, bounds.minZ, Math.max(bounds.minZ, bounds.maxZ));
    }
    return pos;
  }

  function createSurvivalAndPhotoManager() {
    // --- Item 18: Survival Waves ---
    let bestWave = 1;
    let bestKills = 0;
    try {
      if (typeof localStorage !== 'undefined') {
        const raw = localStorage.getItem('psx_pg_survival_best');
        if (raw) {
          const parsed = JSON.parse(raw);
          if (parsed && Number.isFinite(parsed.wave)) bestWave = parsed.wave;
          if (parsed && Number.isFinite(parsed.kills)) bestKills = parsed.kills;
        }
      }
    } catch (_) { /* storage blocked or corrupt: start fresh */ }

    const survival = {
      active: false,
      wave: 1,
      kills: 0,
      timeAlive: 0,
      bestWave: bestWave,
      bestKills: bestKills,
      wreckedIds: new Set(),
      waveClearCooldown: 0,
      gameOver: false
    };

    function saveBest() {
      let improved = false;
      if (survival.wave > survival.bestWave) { survival.bestWave = survival.wave; improved = true; }
      if (survival.kills > survival.bestKills) { survival.bestKills = survival.kills; improved = true; }
      if (!improved) return;
      try {
        if (typeof localStorage !== 'undefined') {
          localStorage.setItem('psx_pg_survival_best', JSON.stringify({
            wave: survival.bestWave,
            kills: survival.bestKills
          }));
        }
      } catch (_) { /* storage blocked: keep the record in memory */ }
    }

    function startSurvival(onSpawnWave) {
      survival.active = true;
      survival.wave = 1;
      survival.kills = 0;
      survival.timeAlive = 0;
      survival.wreckedIds.clear();
      survival.waveClearCooldown = 0;
      survival.gameOver = false;
      if (typeof onSpawnWave === 'function') onSpawnWave(1);
    }

    function stopSurvival() {
      survival.active = false;
      survival.gameOver = false;
      survival.wreckedIds.clear();
    }

    function updateSurvival(dt, playerSim, aiSims, onSpawnWave) {
      if (!survival.active) return survival;
      const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
      if (playerSim && (playerSim.engineSeized || playerSim.exploded)) {
        if (!survival.gameOver) {
          survival.gameOver = true;
          saveBest();
        }
        return survival;
      }
      survival.timeAlive += stepDt;

      // Count newly wrecked AI cars in this wave
      let aliveCount = 0;
      if (Array.isArray(aiSims)) {
        for (let i = 0; i < aiSims.length; i++) {
          const ai = aiSims[i];
          if (!ai) continue;
          const tel = typeof ai.getTelemetry === 'function' ? ai.getTelemetry() : null;
          const isWrecked = Boolean(ai.engineSeized || ai.exploded || (tel && tel.overallIntegrity < 0.28));
          if (isWrecked) {
            if (!survival.wreckedIds.has(ai)) {
              survival.wreckedIds.add(ai);
              survival.kills++;
              saveBest();
            }
          } else {
            aliveCount++;
          }
        }
      }

      if (aliveCount === 0 && aiSims && aiSims.length > 0) {
        survival.waveClearCooldown += stepDt;
        if (survival.waveClearCooldown >= 2.2) {
          survival.waveClearCooldown = 0;
          survival.wave++;
          survival.wreckedIds.clear();
          saveBest();
          if (typeof onSpawnWave === 'function') onSpawnWave(survival.wave);
        }
      } else {
        survival.waveClearCooldown = 0;
      }
      return survival;
    }

    // --- Item 19: Photo Mode / Free Cam ---
    const _dir = new THREE.Vector3();
    const photo = {
      active: false,
      pos: { x: 0, y: 4, z: 10 },
      yaw: 0,
      pitch: -0.15,
      fov: 58,
      prevFov: 58,
      prevOrder: 'XYZ',
      filterIdx: 0,
      presetIdx: 0,
      hideHud: false
    };

    function togglePhotoMode(camera, canvasEl, bounds, getGroundHeight) {
      photo.active = !photo.active;
      if (photo.active && camera) {
        photo.pos.x = camera.position.x;
        photo.pos.y = camera.position.y;
        photo.pos.z = camera.position.z;
        photo.prevFov = typeof camera.fov === 'number' && Number.isFinite(camera.fov) ? camera.fov : 58;
        photo.prevOrder = (camera.rotation && camera.rotation.order) ? camera.rotation.order : 'XYZ';
        if (typeof camera.getWorldDirection === 'function') {
          camera.getWorldDirection(_dir);
          photo.yaw = Math.atan2(-_dir.x, -_dir.z);
          photo.pitch = clamp(Math.asin(clamp(_dir.y, -1, 1)), -1.35, 1.35);
        } else {
          photo.yaw = (camera.rotation && camera.rotation.y) || 0;
          photo.pitch = clamp((camera.rotation && camera.rotation.x) || -0.15, -1.25, 1.25);
        }
        photo.fov = photo.prevFov;
        photo.presetIdx = 0;
        if (bounds || typeof getGroundHeight === 'function') clampPhotoPosition(photo.pos, bounds, getGroundHeight);
      } else {
        photo.hideHud = false;
        if (typeof document !== 'undefined' && document.body) {
          document.body.classList.remove('psx-photo-hide-hud');
        }
        if (camera) {
          if (camera.rotation && photo.prevOrder) camera.rotation.order = photo.prevOrder;
          if (camera.fov !== photo.prevFov) {
            camera.fov = photo.prevFov;
            if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
          }
        }
        if (canvasEl && canvasEl.style) canvasEl.style.filter = 'none';
      }
      return photo.active;
    }

    function toggleHideHud() {
      if (!photo.active) return false;
      photo.hideHud = !photo.hideHud;
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('psx-photo-hide-hud', photo.hideHud);
      }
      return photo.hideHud;
    }

    function cyclePhotoFilter(canvasEl) {
      photo.filterIdx = (photo.filterIdx + 1) % PHOTO_FILTERS.length;
      const f = PHOTO_FILTERS[photo.filterIdx];
      if (canvasEl && canvasEl.style) {
        canvasEl.style.filter = photo.active ? f.css : 'none';
      }
      return f;
    }

    function applyPhotoPreset(presetIdxOrId, targetPos, targetYaw, bounds, getGroundHeight) {
      let idx = 0;
      if (typeof presetIdxOrId === 'number') {
        idx = ((Math.floor(presetIdxOrId) % PHOTO_PRESETS.length) + PHOTO_PRESETS.length) % PHOTO_PRESETS.length;
      } else if (typeof presetIdxOrId === 'string') {
        const found = PHOTO_PRESETS.findIndex((p) => p.id === presetIdxOrId);
        idx = found >= 0 ? found : 0;
      }
      photo.presetIdx = idx;
      const p = PHOTO_PRESETS[idx];
      photo.fov = p.fov;
      if (p.id !== 'free' && targetPos) {
        const baseYaw = typeof targetYaw === 'number' ? targetYaw : photo.yaw;
        const sy = Math.sin(baseYaw);
        const cy = Math.cos(baseYaw);
        const tx = targetPos.x || 0;
        const ty = typeof targetPos.y === 'number' ? targetPos.y : photo.pos.y;
        const tz = targetPos.z || 0;
        photo.pos.x = tx + sy * p.dist + cy * p.side;
        photo.pos.z = tz + cy * p.dist - sy * p.side;
        photo.pos.y = ty + 1.35 + p.height;
        clampPhotoPosition(photo.pos, bounds, getGroundHeight);
        const dx = tx - photo.pos.x;
        const dz = tz - photo.pos.z;
        const horiz = Math.max(0.01, Math.hypot(dx, dz));
        photo.yaw = Math.atan2(-dx, -dz);
        const aimY = (ty + 1.1) - photo.pos.y;
        photo.pitch = clamp(Math.atan2(aimY, horiz) + p.pitch * 0.25, -1.35, 1.35);
      } else {
        photo.pitch = clamp(p.pitch, -1.35, 1.35);
        if (bounds || typeof getGroundHeight === 'function') clampPhotoPosition(photo.pos, bounds, getGroundHeight);
      }
      return p;
    }

    function cyclePhotoPreset(targetPos, targetYaw, bounds, getGroundHeight) {
      return applyPhotoPreset(photo.presetIdx + 1, targetPos, targetYaw, bounds, getGroundHeight);
    }

    function updatePhotoCamera(dt, keys, camera, canvasEl, bounds, getGroundHeight) {
      if (!photo.active || !camera) return;
      const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
      const isIndoor = Boolean(bounds);
      const baseSpd = isIndoor ? 5.5 : 12.0;
      const fastSpd = isIndoor ? 11.0 : 26.0;
      const spd = (keys && (keys.ShiftLeft || keys.ShiftRight)) ? fastSpd : baseSpd;
      const sy = Math.sin(photo.yaw);
      const cy = Math.cos(photo.yaw);

      let fwd = 0, right = 0, up = 0;
      if (keys) {
        if (keys.KeyW || keys.ArrowUp) fwd += 1;
        if (keys.KeyS || keys.ArrowDown) fwd -= 1;
        if (keys.KeyD || keys.ArrowRight) right += 1;
        if (keys.KeyA || keys.ArrowLeft) right -= 1;
        if (keys.KeyE || keys.Space) up += 1;
        if (keys.KeyQ || keys.ControlLeft) up -= 1;
      }

      photo.pos.x += (-sy * fwd + cy * right) * spd * stepDt;
      photo.pos.z += (-cy * fwd - sy * right) * spd * stepDt;
      photo.pos.y += up * spd * stepDt;
      clampPhotoPosition(photo.pos, bounds, getGroundHeight);

      camera.position.set(photo.pos.x, photo.pos.y, photo.pos.z);
      camera.rotation.order = 'YXZ';
      camera.rotation.set(photo.pitch, photo.yaw, 0);
      if (camera.fov !== photo.fov) {
        camera.fov = photo.fov;
        if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
      }
      if (canvasEl && canvasEl.style) {
        canvasEl.style.filter = PHOTO_FILTERS[photo.filterIdx].css;
      }
    }

    function onPhotoMouseDrag(dx, dy) {
      if (!photo.active) return;
      photo.yaw -= dx * 0.0055;
      photo.pitch = clamp(photo.pitch - dy * 0.0045, -1.35, 1.35);
    }

    function onPhotoWheel(deltaY) {
      if (!photo.active) return;
      photo.fov = clamp(photo.fov + deltaY * 0.03, 24, 92);
    }

    // --- Item 11: Live Jump Distance Tracker ---
    const jump = {
      airborne: false,
      startX: 0,
      startZ: 0,
      peakY: 0,
      currentDist: 0,
      lastDist: 0,
      bestDist: 0,
      bannerTimer: 0
    };

    function updateJumpTracker(dt, playerSim) {
      if (jump.bannerTimer > 0) jump.bannerTimer = Math.max(0, jump.bannerTimer - dt);
      if (!playerSim || !playerSim.wheelGrounded) return jump;
      const anyGround = playerSim.wheelGrounded[0] || playerSim.wheelGrounded[1] || playerSim.wheelGrounded[2] || playerSim.wheelGrounded[3];
      if (!anyGround) {
        if (!jump.airborne) {
          jump.airborne = true;
          jump.startX = playerSim.pos.x;
          jump.startZ = playerSim.pos.z;
          jump.peakY = playerSim.pos.y;
          jump.currentDist = 0;
        } else {
          jump.currentDist = Math.hypot(playerSim.pos.x - jump.startX, playerSim.pos.z - jump.startZ);
          if (playerSim.pos.y > jump.peakY) jump.peakY = playerSim.pos.y;
        }
      } else if (jump.airborne) {
        jump.airborne = false;
        if (jump.currentDist >= 8.0) {
          jump.lastDist = jump.currentDist;
          if (jump.lastDist > jump.bestDist) jump.bestDist = jump.lastDist;
          jump.bannerTimer = 3.2;
        }
        jump.currentDist = 0;
      }
      return jump;
    }

    function resetJump() {
      jump.airborne = false;
      jump.currentDist = 0;
      jump.bannerTimer = 0;
    }

    return {
      survival: survival,
      startSurvival: startSurvival,
      stopSurvival: stopSurvival,
      updateSurvival: updateSurvival,
      photo: photo,
      PHOTO_FILTERS: PHOTO_FILTERS,
      PHOTO_PRESETS: PHOTO_PRESETS,
      togglePhotoMode: togglePhotoMode,
      toggleHideHud: toggleHideHud,
      cyclePhotoFilter: cyclePhotoFilter,
      applyPhotoPreset: applyPhotoPreset,
      cyclePhotoPreset: cyclePhotoPreset,
      updatePhotoCamera: updatePhotoCamera,
      clampPhotoPosition: clampPhotoPosition,
      onPhotoMouseDrag: onPhotoMouseDrag,
      onPhotoWheel: onPhotoWheel,
      jump: jump,
      updateJumpTracker: updateJumpTracker,
      resetJump: resetJump
    };
  }

  return {
    createSurvivalAndPhotoManager: createSurvivalAndPhotoManager,
    PHOTO_FILTERS: PHOTO_FILTERS,
    PHOTO_PRESETS: PHOTO_PRESETS
  };
});

export default registry.PSXSurvivalAndPhoto;
