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
      if (survival.wave > survival.bestWave) survival.bestWave = survival.wave;
      if (survival.kills > survival.bestKills) survival.bestKills = survival.kills;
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
        survival.gameOver = true;
        saveBest();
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
    const photo = {
      active: false,
      pos: { x: 0, y: 4, z: 10 },
      yaw: 0,
      pitch: -0.15,
      fov: 58,
      filterIdx: 0,
      hideHud: false
    };

    function togglePhotoMode(camera, canvasEl) {
      photo.active = !photo.active;
      if (photo.active && camera) {
        photo.pos.x = camera.position.x;
        photo.pos.y = camera.position.y;
        photo.pos.z = camera.position.z;
        photo.yaw = camera.rotation.y || 0;
        photo.pitch = clamp(camera.rotation.x || -0.15, -1.25, 1.25);
        photo.fov = camera.fov || 58;
      } else {
        photo.hideHud = false;
        if (typeof document !== 'undefined' && document.body) {
          document.body.classList.remove('psx-photo-hide-hud');
        }
        if (camera) {
          camera.fov = 58;
          if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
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

    function updatePhotoCamera(dt, keys, camera, canvasEl) {
      if (!photo.active || !camera) return;
      const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
      const spd = (keys && (keys.ShiftLeft || keys.ShiftRight)) ? 26.0 : 12.0;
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
      photo.pos.y = clamp(photo.pos.y + up * spd * stepDt, 0.45, 95.0);

      camera.position.set(photo.pos.x, photo.pos.y, photo.pos.z);
      camera.rotation.order = 'YXZ';
      camera.rotation.set(photo.pitch, photo.yaw, 0);
      camera.fov = photo.fov;
      if (typeof camera.updateProjectionMatrix === 'function') camera.updateProjectionMatrix();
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
      togglePhotoMode: togglePhotoMode,
      toggleHideHud: toggleHideHud,
      cyclePhotoFilter: cyclePhotoFilter,
      updatePhotoCamera: updatePhotoCamera,
      onPhotoMouseDrag: onPhotoMouseDrag,
      onPhotoWheel: onPhotoWheel,
      jump: jump,
      updateJumpTracker: updateJumpTracker,
      resetJump: resetJump
    };
  }

  return {
    createSurvivalAndPhotoManager: createSurvivalAndPhotoManager
  };
});

export default registry.PSXSurvivalAndPhoto;
