import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';
import { resolveCameraCollision } from '../shared/camera.js';
import { getStrings, onLangChange } from '../ui/i18n.js';

/**
 * PSX Cinematic Burnout-Style Crash Camera + Real-Time FLIR Infrared Thermal Vision
 * - Auto-triggers dramatic slow-motion (0.22x) low-angle orbital camera on severe impacts, car splits, or explosions
 * - Critically-damped spring tracking for both focus point and camera position with ground/car anti-clip guards
 * - Instant cancel on steering/throttle/camera/reset input or when player is on foot / inside an interior
 * - Infrared Thermal Vision (I key) shifts world palette to cold indigo and cleanly restores full palette & materials on exit
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXCrashCamThermal = api;
  }
})(registry, function () {
  'use strict';

  const FLIR_BG_HEX = 0x060b26;
  const FLIR_FOG_HEX = 0x090f2e;
  const FLIR_SUN_HEX = 0x3a54c8;
  const FLIR_HEMI_SKY_HEX = 0x283a96;
  const FLIR_HEMI_GND_HEX = 0x10184a;
  const FLIR_AMB_HEX = 0x182566;

  /**
   * Analytical critically-damped 3D spring step (zero heap allocation).
   */
  function stepCriticallyDamped3(pos, vel, tx, ty, tz, omega, dt) {
    const exp = Math.exp(-omega * dt);

    const dx = pos.x - tx;
    const tempX = (vel.x + omega * dx) * dt;
    pos.x = tx + (dx + tempX) * exp;
    vel.x = (vel.x - omega * tempX) * exp;

    const dy = pos.y - ty;
    const tempY = (vel.y + omega * dy) * dt;
    pos.y = ty + (dy + tempY) * exp;
    vel.y = (vel.y - omega * tempY) * exp;

    const dz = pos.z - tz;
    const tempZ = (vel.z + omega * dz) * dt;
    pos.z = tz + (dz + tempZ) * exp;
    vel.z = (vel.z - omega * tempZ) * exp;
  }

  function evalOnFootValue(src) {
    if (!src) return false;
    if (typeof src === 'boolean') return src;
    if (typeof src === 'function') {
      try {
        return Boolean(src());
      } catch (_) {
        return false;
      }
    }
    if (typeof src === 'object') {
      if (src.state && typeof src.state === 'object' && src.state.active) return true;
      if (src.active === true || src.onFoot === true || src.indoor === true) return true;
    }
    return false;
  }

  function createCrashCamAndThermal(hudRoot, scene, lights) {
    // --- 1. CINEMATIC CRASH CAM STATE & PS2 LETTERBOX ---
    let crashCamEnabled = true;
    let crashActive = false;
    let crashTimer = 0;
    let crashDuration = 2.1;
    let crashCooldown = 0;
    let crashOrbitAngle = 0;
    let camInitialized = false;
    let wasHoldingInput = false;
    let onFootProvider = null;

    const focusPt = { x: 0, y: 1, z: 0 };
    const focusVel = { x: 0, y: 0, z: 0 };
    const camPos = { x: 0, y: 2, z: 0 };
    const camVel = { x: 0, y: 0, z: 0 };
    const _crashDesired = { x: 0, y: 2, z: 0 };

    // Letterbox bars + crisp PSX stamp (only visible during crash cam)
    let topBar = null, botBar = null, stampEl = null;
    let thermalOverlay = null, flirBadgeEl = null;
    let unsubLang = null;
    let disposed = false;
    if (typeof document !== 'undefined' && hudRoot) {
      const visStr = getStrings('vision');
      topBar = document.createElement('div');
      topBar.className = 'cc-bar cc-top cc-hidden';
      botBar = document.createElement('div');
      botBar.className = 'cc-bar cc-bot cc-hidden';
      stampEl = document.createElement('span');
      stampEl.className = 'cc-stamp';
      stampEl.textContent = visStr.crashCamBanner || 'SEVERE IMPACT // CINEMATIC CAM';
      botBar.appendChild(stampEl);
      hudRoot.appendChild(topBar);
      hudRoot.appendChild(botBar);

      thermalOverlay = document.createElement('div');
      thermalOverlay.className = 'flir-overlay flir-hidden';
      flirBadgeEl = document.createElement('div');
      flirBadgeEl.className = 'flir-badge';
      flirBadgeEl.textContent = visStr.flirBanner || 'FLIR THERMAL [I]';
      const flirScaleEl = document.createElement('div');
      flirScaleEl.className = 'flir-scale';
      flirScaleEl.innerHTML = '<span>22C</span><i class="flir-grad"></i><span>160C+</span>';
      thermalOverlay.appendChild(flirBadgeEl);
      thermalOverlay.appendChild(flirScaleEl);
      hudRoot.appendChild(thermalOverlay);

      unsubLang = onLangChange(function () {
        const curVis = getStrings('vision');
        if (flirBadgeEl) flirBadgeEl.textContent = curVis.flirBanner || 'FLIR THERMAL [I]';
        if (stampEl && !crashActive) stampEl.textContent = curVis.crashCamBanner || 'SEVERE IMPACT // CINEMATIC CAM';
      });
    }

    function setBarsVisible(vis) {
      if (topBar) topBar.classList.toggle('cc-hidden', !vis);
      if (botBar) botBar.classList.toggle('cc-hidden', !vis);
    }

    function isPlayerOnFootOrIndoor(playerSim, onFootOrOpts) {
      if (evalOnFootValue(onFootOrOpts)) return true;
      if (evalOnFootValue(onFootProvider)) return true;
      if (playerSim) {
        if (playerSim.onFoot === true || playerSim.indoor === true) return true;
        if (playerSim._telScratch && (playerSim._telScratch.onFoot === true || playerSim._telScratch.indoor === true)) {
          return true;
        }
      }
      if (registry) {
        if (registry.onFoot && registry.onFoot.state && registry.onFoot.state.active) return true;
        if (registry.interior) return true;
      }
      if (typeof document !== 'undefined' && document.body && document.body.classList) {
        if (document.body.classList.contains('on-foot')) return true;
      }
      if (typeof window !== 'undefined' && window.__PSX__) {
        if (typeof window.__PSX__.getOnFoot === 'function') {
          const of = window.__PSX__.getOnFoot();
          if (of && of.state && of.state.active) return true;
        }
        if (typeof window.__PSX__.getInterior === 'function' && window.__PSX__.getInterior()) {
          return true;
        }
      }
      return false;
    }

    function sampleGroundY(track, x, z, fallbackY) {
      if (track && typeof track.getGroundInfo === 'function') {
        const gi = track.getGroundInfo(x, z);
        if (gi && Number.isFinite(gi.height)) return gi.height;
      }
      return fallbackY;
    }

    function triggerCrash(worldPoint, reasonLabel, baseYaw, onFootOrOpts) {
      if (!crashCamEnabled || crashCooldown > 0) return false;
      if (isPlayerOnFootOrIndoor(null, onFootOrOpts)) return false;

      crashActive = true;
      crashTimer = 0;
      const visStr = getStrings('vision');
      const isLongCrash = reasonLabel === 'CAR SPLIT' || reasonLabel === 'EXPLOSION' ||
        reasonLabel === visStr.carSplit || reasonLabel === visStr.explosion;
      crashDuration = isLongCrash ? 2.6 : 1.95;
      crashCooldown = 5.5;
      crashOrbitAngle = (Number.isFinite(baseYaw) ? baseYaw : 0) + 0.85;
      camInitialized = false;
      const trigInput = (onFootOrOpts && typeof onFootOrOpts === 'object')
        ? (onFootOrOpts.input || onFootOrOpts.drivingInput || onFootOrOpts.cancelInput ||
          (onFootOrOpts.playerSim && onFootOrOpts.playerSim._lastInput) || null)
        : null;
      wasHoldingInput = hasDrivingOrCameraCancelInput(trigInput, true);
      focusVel.x = 0;
      focusVel.y = 0;
      focusVel.z = 0;
      camVel.x = 0;
      camVel.y = 0;
      camVel.z = 0;

      if (worldPoint) {
        focusPt.x = Number.isFinite(worldPoint.x) ? worldPoint.x : 0;
        focusPt.y = Number.isFinite(worldPoint.y) ? worldPoint.y : 1.0;
        focusPt.z = Number.isFinite(worldPoint.z) ? worldPoint.z : 0;
      }
      if (stampEl) {
        const banner = visStr.crashCamBanner || 'SEVERE IMPACT // CINEMATIC CAM';
        stampEl.textContent = (reasonLabel && reasonLabel !== 'SEVERE IMPACT')
          ? (reasonLabel + ' // ' + banner)
          : banner;
      }
      setBarsVisible(true);
      return true;
    }

    function hasExplicitCancelInput(inp) {
      if (!inp) return false;
      if (inp === true) return true;
      return Boolean(inp.cameraSwitch || inp.cancelCrash || inp.reset);
    }

    function hasDrivingOrCameraCancelInput(inp, allowContinuous) {
      if (!inp) return false;
      if (inp === true) return true;
      if (inp.cameraSwitch || inp.cancelCrash || inp.reset) return true;
      if (!allowContinuous) return false;
      if (Math.abs(inp.steer || 0) > 0.18) return true;
      if ((inp.throttle || 0) > 0.22 || (inp.brake || 0) > 0.22 || (inp.handbrake || 0) > 0.4) return true;
      return false;
    }

    function notifyUserInput(inp) {
      if (!crashActive) return false;
      if (hasExplicitCancelInput(inp)) {
        cancelCrash();
        return true;
      }
      const hasInput = hasDrivingOrCameraCancelInput(inp, true);
      if (wasHoldingInput) {
        if (!hasInput) wasHoldingInput = false;
        return false;
      }
      if (crashTimer >= 0.45 && hasInput) {
        cancelCrash();
        return true;
      }
      return false;
    }

    let onKeyDown = null;
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      onKeyDown = function (ev) {
        if (disposed || !crashActive || !ev) return;
        const code = ev.code || '';
        if (code === 'KeyC' || code === 'KeyR' || code === 'Escape' || code === 'Space') {
          cancelCrash();
        } else if (!ev.repeat && !wasHoldingInput && crashTimer >= 0.45 && (
          code === 'KeyW' || code === 'KeyS' || code === 'KeyA' || code === 'KeyD' ||
          code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight'
        )) {
          cancelCrash();
        }
      };
      window.addEventListener('keydown', onKeyDown);
    }

    function cancelCrash() {
      if (!crashActive) return;
      crashActive = false;
      crashTimer = 0;
      camInitialized = false;
      wasHoldingInput = false;
      focusVel.x = 0;
      focusVel.y = 0;
      focusVel.z = 0;
      camVel.x = 0;
      camVel.y = 0;
      camVel.z = 0;
      setBarsVisible(false);
    }

    function stepCrashCam(realDt, playerSim, camera, track, onFootOrOpts) {
      const dt = clamp(Number.isFinite(realDt) ? realDt : 0, 0, 0.1);
      if (crashCooldown > 0) crashCooldown = Math.max(0, crashCooldown - dt);

      if (isPlayerOnFootOrIndoor(playerSim, onFootOrOpts)) {
        if (crashActive) cancelCrash();
        return 1.0;
      }

      if (!crashActive) return 1.0;

      // B13: Rising-edge Crash Cam cancel (explicit camera/reset cancels immediately;
      // continuous driving input requires release first if held at trigger, then crashTimer >= 0.45)
      const optInput = (onFootOrOpts && typeof onFootOrOpts === 'object')
        ? (onFootOrOpts.input || onFootOrOpts.drivingInput || onFootOrOpts.cancelInput || null)
        : null;
      const simInput = playerSim && playerSim._lastInput ? playerSim._lastInput : null;
      if (hasExplicitCancelInput(optInput) || hasExplicitCancelInput(simInput)) {
        cancelCrash();
        return 1.0;
      }
      const hasInput = hasDrivingOrCameraCancelInput(optInput, true) ||
        hasDrivingOrCameraCancelInput(simInput, true);
      if (!camInitialized && hasInput) {
        wasHoldingInput = true;
      }
      if (wasHoldingInput) {
        if (!hasInput) {
          wasHoldingInput = false;
        }
      } else if (crashTimer >= 0.45 && hasInput) {
        cancelCrash();
        return 1.0;
      }

      crashTimer += dt;
      if (crashTimer >= crashDuration) {
        cancelCrash();
        return 1.0;
      }

      // Compute vehicle speed & bounding radius for speed-adaptive critical damping and car keep-out
      let speedMs = 0;
      let carRadius = 2.45;
      let carHalfHeight = 0.72;
      if (playerSim) {
        if (playerSim.vel) {
          speedMs = Math.hypot(playerSim.vel.x || 0, playerSim.vel.z || 0);
        }
        if (playerSim.spec) {
          const hw = Number.isFinite(playerSim.spec.halfWidth) ? playerSim.spec.halfWidth : 0.9;
          const hl = Number.isFinite(playerSim.spec.halfLength) ? playerSim.spec.halfLength : 2.28;
          carRadius = Math.hypot(hw, hl);
          carHalfHeight = Number.isFinite(playerSim.spec.halfHeight) ? playerSim.spec.halfHeight : 0.72;
        }
      }

      // Critically-damped focus tracking scaled by vehicle speed so violent launches never lose the car
      if (playerSim && playerSim.pos && dt > 0) {
        const omegaFocus = clamp(6.5 + speedMs * 0.45, 6.5, 22.0);
        const targetFx = Number.isFinite(playerSim.pos.x) ? playerSim.pos.x : focusPt.x;
        const targetFy = (Number.isFinite(playerSim.pos.y) ? playerSim.pos.y : focusPt.y) + 0.35;
        const targetFz = Number.isFinite(playerSim.pos.z) ? playerSim.pos.z : focusPt.z;
        stepCriticallyDamped3(focusPt, focusVel, targetFx, targetFy, targetFz, omegaFocus, dt);
      }

      crashOrbitAngle += dt * 0.65;
      const baseOrbitDist = Math.max(carRadius + 1.85, 5.4);
      const dist = baseOrbitDist + Math.sin(crashTimer * 1.2) * 0.6;

      if (camera && camera.position && camera.lookAt) {
        _crashDesired.x = focusPt.x + Math.sin(crashOrbitAngle) * dist;
        _crashDesired.z = focusPt.z + Math.cos(crashOrbitAngle) * dist;
        const desiredGndY = sampleGroundY(track, _crashDesired.x, _crashDesired.z, focusPt.y - carHalfHeight);
        _crashDesired.y = Math.max(desiredGndY + 0.95, focusPt.y + 1.55);

        if (track) {
          resolveCameraCollision(focusPt, _crashDesired, track, { minClearance: 0.65, keepOut: 1.8 });
        }

        if (!camInitialized) {
          const cx = camera.position.x;
          const cy = camera.position.y;
          const cz = camera.position.z;
          const startDist = (Number.isFinite(cx) && Number.isFinite(cy) && Number.isFinite(cz))
            ? Math.hypot(cx - focusPt.x, cy - focusPt.y, cz - focusPt.z)
            : Infinity;
          if (startDist < 40.0) {
            camPos.x = cx;
            camPos.y = cy;
            camPos.z = cz;
          } else {
            camPos.x = _crashDesired.x;
            camPos.y = _crashDesired.y;
            camPos.z = _crashDesired.z;
          }
          camVel.x = 0;
          camVel.y = 0;
          camVel.z = 0;
          camInitialized = true;
        }

        if (dt > 0) {
          const omegaCam = clamp(8.0 + speedMs * 0.25, 8.0, 18.0);
          stepCriticallyDamped3(
            camPos, camVel,
            _crashDesired.x, _crashDesired.y, _crashDesired.z,
            omegaCam, dt
          );
        }

        // A42 / P79: Apply vehicle keep-out push FIRST, then wall/building collision,
        // vertical elevation fallback if trapped between a wall and the vehicle, and final terrain clamp
        const minCarKeepOut = Math.max(2.4, carRadius + 0.65);
        if (playerSim && playerSim.pos) {
          const ox = camPos.x - playerSim.pos.x;
          const oz = camPos.z - playerSim.pos.z;
          const hDist = Math.hypot(ox, oz);
          const vDiff = camPos.y - playerSim.pos.y;
          if (hDist < minCarKeepOut && vDiff < carHalfHeight + 0.9) {
            if (hDist > 1e-4) {
              const push = minCarKeepOut / hDist;
              camPos.x = playerSim.pos.x + ox * push;
              camPos.z = playerSim.pos.z + oz * push;
            } else {
              camPos.x = playerSim.pos.x + Math.sin(crashOrbitAngle) * minCarKeepOut;
              camPos.z = playerSim.pos.z + Math.cos(crashOrbitAngle) * minCarKeepOut;
            }
          }
        }

        if (track) {
          resolveCameraCollision(focusPt, camPos, track, { minClearance: 0.65, keepOut: 1.8 });
        }

        // Vertical elevation fallback if a wall pushed the camera back inside the vehicle keep-out radius
        if (playerSim && playerSim.pos) {
          const trappedHDist = Math.hypot(camPos.x - playerSim.pos.x, camPos.z - playerSim.pos.z);
          const minRoofClearY = playerSim.pos.y + carHalfHeight + 1.15;
          if (trappedHDist < minCarKeepOut && camPos.y < minRoofClearY) {
            camPos.y = minRoofClearY;
            if (camVel.y < 0) camVel.y = 0;
          }
        }

        const camGndY = sampleGroundY(track, camPos.x, camPos.z, desiredGndY);
        if (camPos.y < camGndY + 0.65) {
          camPos.y = camGndY + 0.65;
          if (camVel.y < 0) camVel.y = 0;
        }

        camera.position.set(camPos.x, camPos.y, camPos.z);
        camera.lookAt(focusPt.x, focusPt.y, focusPt.z);
      }

      // Dramatic 0.22x slow-mo during peak impact, easing back to 0.75x near end
      const t = crashTimer / crashDuration;
      return t < 0.72 ? 0.22 : (0.22 + ((t - 0.72) / 0.28) * 0.65);
    }

    // --- 2. INFRARED THERMAL VISION (FLIR) ---
    let thermalActive = false;
    let savedBg = null;
    let hasSavedBg = false;
    let savedEnv = null;
    let hasSavedEnv = false;
    let savedBgHex = null;
    let savedFogHex = null;
    let savedFogNear = null;
    let savedFogFar = null;
    let savedFogDensity = null;
    let savedSunHex = null;
    let savedSunIntensity = null;
    let savedHemiSky = null;
    let savedHemiGnd = null;
    let savedHemiIntensity = null;
    let savedAmbHex = null;
    let savedAmbIntensity = null;

    let inInterior = false;
    let thermalBeforeInterior = false;

    const activeThermalVisuals = new Set();
    const savedMaterials = new Map();

    function clearSavedPalette() {
      savedBg = null;
      hasSavedBg = false;
      savedEnv = null;
      hasSavedEnv = false;
      savedBgHex = null;
      savedFogHex = null;
      savedFogNear = null;
      savedFogFar = null;
      savedFogDensity = null;
      savedSunHex = null;
      savedSunIntensity = null;
      savedHemiSky = null;
      savedHemiGnd = null;
      savedHemiIntensity = null;
      savedAmbHex = null;
      savedAmbIntensity = null;
    }

    function captureOriginalPalette(forceUpdate) {
      if (!scene || inInterior) return;
      const isCurrentlyFlirBg = Boolean(
        scene.background && scene.background.isColor &&
        typeof scene.background.getHex === 'function' &&
        scene.background.getHex() === FLIR_BG_HEX
      );
      if ((!hasSavedBg || forceUpdate) && !isCurrentlyFlirBg) {
        savedBg = (scene.background && scene.background.isColor && typeof scene.background.clone === 'function')
          ? scene.background.clone()
          : scene.background;
        hasSavedBg = true;
      }
      if (!hasSavedEnv || (forceUpdate && scene.environment !== null)) {
        savedEnv = scene.environment !== undefined ? scene.environment : null;
        hasSavedEnv = true;
      }
      if (scene.background && scene.background.getHex) {
        const curBg = scene.background.getHex();
        if ((savedBgHex === null || forceUpdate) && curBg !== FLIR_BG_HEX) {
          savedBgHex = curBg;
        }
      }
      if (scene.fog) {
        if (scene.fog.color && scene.fog.color.getHex) {
          const curFog = scene.fog.color.getHex();
          if ((savedFogHex === null || forceUpdate) && curFog !== FLIR_FOG_HEX) {
            savedFogHex = curFog;
          }
        }
        if (Number.isFinite(scene.fog.near) && (savedFogNear === null || forceUpdate)) {
          savedFogNear = scene.fog.near;
        }
        if (Number.isFinite(scene.fog.far) && (savedFogFar === null || forceUpdate)) {
          savedFogFar = scene.fog.far;
        }
        if (Number.isFinite(scene.fog.density) && (savedFogDensity === null || forceUpdate)) {
          savedFogDensity = scene.fog.density;
        }
      }
      if (lights) {
        if (lights.sun) {
          if (lights.sun.color && lights.sun.color.getHex) {
            const curSun = lights.sun.color.getHex();
            if ((savedSunHex === null || forceUpdate) && curSun !== FLIR_SUN_HEX) {
              savedSunHex = curSun;
            }
          }
          if (Number.isFinite(lights.sun.intensity) && (savedSunIntensity === null || forceUpdate)) {
            savedSunIntensity = lights.sun.intensity;
          }
        }
        if (lights.hemi) {
          if (lights.hemi.color && lights.hemi.color.getHex) {
            const curHemiSky = lights.hemi.color.getHex();
            if ((savedHemiSky === null || forceUpdate) && curHemiSky !== FLIR_HEMI_SKY_HEX) {
              savedHemiSky = curHemiSky;
            }
          }
          if (lights.hemi.groundColor && lights.hemi.groundColor.getHex) {
            const curHemiGnd = lights.hemi.groundColor.getHex();
            if ((savedHemiGnd === null || forceUpdate) && curHemiGnd !== FLIR_HEMI_GND_HEX) {
              savedHemiGnd = curHemiGnd;
            }
          } else if (savedHemiGnd === null) {
            savedHemiGnd = 0x222222;
          }
          if (Number.isFinite(lights.hemi.intensity) && (savedHemiIntensity === null || forceUpdate)) {
            savedHemiIntensity = lights.hemi.intensity;
          }
        }
        if (lights.ambient) {
          if (lights.ambient.color && lights.ambient.color.getHex) {
            const curAmb = lights.ambient.color.getHex();
            if ((savedAmbHex === null || forceUpdate) && curAmb !== FLIR_AMB_HEX) {
              savedAmbHex = curAmb;
            }
          }
          if (Number.isFinite(lights.ambient.intensity) && (savedAmbIntensity === null || forceUpdate)) {
            savedAmbIntensity = lights.ambient.intensity;
          }
        }
      }
    }

    function restoreSavedMaterials() {
      if (savedMaterials.size === 0) return;
      savedMaterials.forEach(function (snap, mat) {
        if (!mat) return;
        if (snap.colorHex !== null && mat.color && mat.color.setHex) {
          mat.color.setHex(snap.colorHex);
        }
        if (snap.emissiveHex !== null && mat.emissive && mat.emissive.setHex) {
          mat.emissive.setHex(snap.emissiveHex);
        }
        if (snap.emissiveIntensity !== null && Number.isFinite(snap.emissiveIntensity)) {
          mat.emissiveIntensity = snap.emissiveIntensity;
        }
      });
      savedMaterials.clear();
    }

    function applyThermalScene(on, forceRecapture) {
      if (!scene) return;
      if (on) {
        captureOriginalPalette(Boolean(forceRecapture));
        scene.background = new THREE.Color(FLIR_BG_HEX);
        scene.environment = null;
        if (scene.fog && scene.fog.color && scene.fog.color.setHex) scene.fog.color.setHex(FLIR_FOG_HEX);
        if (lights && lights.sun && lights.sun.color && lights.sun.color.setHex) lights.sun.color.setHex(FLIR_SUN_HEX);
        if (lights && lights.hemi && lights.hemi.color && lights.hemi.color.setHex) {
          lights.hemi.color.setHex(FLIR_HEMI_SKY_HEX);
          if (lights.hemi.groundColor && lights.hemi.groundColor.setHex) {
            lights.hemi.groundColor.setHex(FLIR_HEMI_GND_HEX);
          }
        }
        if (lights && lights.ambient && lights.ambient.color && lights.ambient.color.setHex) {
          lights.ambient.color.setHex(FLIR_AMB_HEX);
        }
      } else {
        if (hasSavedBg) {
          scene.background = savedBg;
          hasSavedBg = false;
          savedBg = null;
        } else if (savedBgHex !== null && scene.background && scene.background.setHex) {
          scene.background.setHex(savedBgHex);
        }
        if (hasSavedEnv) {
          scene.environment = savedEnv;
          hasSavedEnv = false;
          savedEnv = null;
        }
        if (scene.fog) {
          if (savedFogHex !== null && scene.fog.color && scene.fog.color.setHex) {
            scene.fog.color.setHex(savedFogHex);
          }
          if (savedFogNear !== null && Number.isFinite(scene.fog.near)) scene.fog.near = savedFogNear;
          if (savedFogFar !== null && Number.isFinite(scene.fog.far)) scene.fog.far = savedFogFar;
          if (savedFogDensity !== null && Number.isFinite(scene.fog.density)) scene.fog.density = savedFogDensity;
        }
        if (lights) {
          if (lights.sun) {
            if (savedSunHex !== null && lights.sun.color && lights.sun.color.setHex) {
              lights.sun.color.setHex(savedSunHex);
            }
            if (savedSunIntensity !== null && Number.isFinite(lights.sun.intensity)) {
              lights.sun.intensity = savedSunIntensity;
            }
          }
          if (lights.hemi) {
            if (savedHemiSky !== null && lights.hemi.color && lights.hemi.color.setHex) {
              lights.hemi.color.setHex(savedHemiSky);
            }
            if (savedHemiGnd !== null && lights.hemi.groundColor && lights.hemi.groundColor.setHex) {
              lights.hemi.groundColor.setHex(savedHemiGnd);
            }
            if (savedHemiIntensity !== null && Number.isFinite(lights.hemi.intensity)) {
              lights.hemi.intensity = savedHemiIntensity;
            }
          }
          if (lights.ambient) {
            if (savedAmbHex !== null && lights.ambient.color && lights.ambient.color.setHex) {
              lights.ambient.color.setHex(savedAmbHex);
            }
            if (savedAmbIntensity !== null && Number.isFinite(lights.ambient.intensity)) {
              lights.ambient.intensity = savedAmbIntensity;
            }
          }
        }
        restoreSavedMaterials();
        savedBgHex = null;
        savedFogHex = null;
        savedFogNear = null;
        savedFogFar = null;
        savedFogDensity = null;
        savedSunHex = null;
        savedSunIntensity = null;
        savedHemiSky = null;
        savedHemiGnd = null;
        savedHemiIntensity = null;
        savedAmbHex = null;
        savedAmbIntensity = null;
      }
    }

    // A20: Thermal FLIR material helper so traffic, promoted cars, and pedestrians glow in FLIR
    const registeredThermalObjects = new Map(); // obj/controller -> heat01

    function computeFlirHex(heat01) {
      const h = clamp(Number.isFinite(heat01) ? heat01 : 0.72, 0, 1);
      if (h >= 0.85) return 0xfff2b8; // hot white-yellow (engines / exhaust / headlights)
      if (h >= 0.60) return 0xffb62e; // warm yellow-orange (pedestrians / running cars)
      if (h >= 0.35) return 0xe85a1c; // medium orange-red (body panels)
      return 0x562288;                // cool violet (cold chassis / tires)
    }

    function applyThermalToMaterial(mat, heat01, on) {
      if (!mat) return;
      if (on) {
        if (!savedMaterials.has(mat)) {
          savedMaterials.set(mat, {
            colorHex: (mat.color && typeof mat.color.getHex === 'function') ? mat.color.getHex() : null,
            emissiveHex: (mat.emissive && typeof mat.emissive.getHex === 'function') ? mat.emissive.getHex() : null,
            emissiveIntensity: Number.isFinite(mat.emissiveIntensity) ? mat.emissiveIntensity : null
          });
        }
        const flirHex = computeFlirHex(heat01);
        if (mat.color && typeof mat.color.setHex === 'function') mat.color.setHex(flirHex);
        if (mat.emissive && typeof mat.emissive.setHex === 'function') {
          mat.emissive.setHex(flirHex);
          mat.emissiveIntensity = 0.65 + clamp(heat01 || 0.7, 0, 1) * 0.75;
        }
      } else {
        const snap = savedMaterials.get(mat);
        if (snap) {
          if (snap.colorHex !== null && mat.color && mat.color.setHex) mat.color.setHex(snap.colorHex);
          if (snap.emissiveHex !== null && mat.emissive && mat.emissive.setHex) mat.emissive.setHex(snap.emissiveHex);
          if (snap.emissiveIntensity !== null && Number.isFinite(snap.emissiveIntensity)) mat.emissiveIntensity = snap.emissiveIntensity;
          savedMaterials.delete(mat);
        }
      }
    }

    function applyThermalToObject(target, heat01, on) {
      if (!target) return;
      const enable = on === undefined ? thermalActive : Boolean(on);
      if (typeof target.setThermalVision === 'function') {
        target.setThermalVision(enable);
        if (enable) activeThermalVisuals.add(target);
        else activeThermalVisuals.delete(target);
        return;
      }
      if (target.visuals && typeof target.visuals.setThermalVision === 'function') {
        target.visuals.setThermalVision(enable);
        if (enable) activeThermalVisuals.add(target.visuals);
        else activeThermalVisuals.delete(target.visuals);
        return;
      }
      if (typeof target.traverse === 'function') {
        const baseHeat = Number.isFinite(heat01) ? heat01 : 0.72;
        target.traverse(function (node) {
          if (!node || !node.material) return;
          if (node.userData && (node.userData.isShadowProxy || node.userData.skipThermal)) return;
          let nodeHeat = baseHeat;
          const nm = typeof node.name === 'string' ? node.name.toLowerCase() : '';
          if (nm) {
            if (nm.indexOf('engine') !== -1 || nm.indexOf('exhaust') !== -1 || nm.indexOf('radiator') !== -1 || nm.indexOf('grille') !== -1 || nm.indexOf('hood') !== -1) {
              nodeHeat = Math.max(nodeHeat, 0.88);
            } else if (nm.indexOf('tire') !== -1 || nm.indexOf('wheel') !== -1 || nm.indexOf('brake') !== -1) {
              nodeHeat = Math.max(nodeHeat, 0.64);
            }
          }
          const mats = Array.isArray(node.material) ? node.material : [node.material];
          for (let i = 0; i < mats.length; i++) {
            applyThermalToMaterial(mats[i], nodeHeat, enable);
          }
        });
      } else if (target.material) {
        if (target.userData && (target.userData.isShadowProxy || target.userData.skipThermal)) return;
        const mats = Array.isArray(target.material) ? target.material : [target.material];
        for (let i = 0; i < mats.length; i++) {
          applyThermalToMaterial(mats[i], heat01, enable);
        }
      }
    }

    function registerThermalObject(target, heat01) {
      if (!target) return;
      const h = Number.isFinite(heat01) ? heat01 : 0.72;
      registeredThermalObjects.set(target, h);
      if (thermalActive) applyThermalToObject(target, h, true);
    }

    function unregisterThermalObject(target) {
      if (!target) return;
      if (registeredThermalObjects.has(target)) {
        if (thermalActive) applyThermalToObject(target, registeredThermalObjects.get(target), false);
        registeredThermalObjects.delete(target);
      }
    }

    function applyThermalExtras(extraTargets, on) {
      registeredThermalObjects.forEach(function (heat01, target) {
        applyThermalToObject(target, heat01, on);
      });
      if (Array.isArray(extraTargets)) {
        for (let i = 0; i < extraTargets.length; i++) {
          const item = extraTargets[i];
          if (!item) continue;
          if (item.object) applyThermalToObject(item.object, item.heat != null ? item.heat : 0.72, on);
          else applyThermalToObject(item, 0.72, on);
        }
      }
    }

    function setThermalVision(on, allSims, extraTargets) {
      if (inInterior) {
        thermalBeforeInterior = !!on;
        thermalActive = false;
        if (thermalOverlay) thermalOverlay.classList.add('flir-hidden');
        return false;
      }
      thermalActive = !!on;
      applyThermalScene(thermalActive, false);
      if (thermalOverlay) thermalOverlay.classList.toggle('flir-hidden', !thermalActive);

      if (thermalActive) {
        if (allSims) {
          for (let i = 0; i < allSims.length; i++) {
            const vis = allSims[i] && allSims[i].visuals;
            if (vis && typeof vis.setThermalVision === 'function') {
              vis.setThermalVision(true);
              activeThermalVisuals.add(vis);
            }
          }
        }
        applyThermalExtras(extraTargets, true);
      } else {
        // Restore every previously tinted vehicle visual even if absent from current allSims
        activeThermalVisuals.forEach(function (vis) {
          if (vis && typeof vis.setThermalVision === 'function') {
            vis.setThermalVision(false);
          }
        });
        activeThermalVisuals.clear();
        if (allSims) {
          for (let i = 0; i < allSims.length; i++) {
            const vis = allSims[i] && allSims[i].visuals;
            if (vis && typeof vis.setThermalVision === 'function') {
              vis.setThermalVision(false);
            }
          }
        }
        applyThermalExtras(extraTargets, false);
        restoreSavedMaterials();
      }
      return thermalActive;
    }

    function toggleThermalVision(allSims, extraTargets) {
      return setThermalVision(!thermalActive, allSims, extraTargets);
    }

    function resetSceneTargets() {
      if (thermalActive && !inInterior) {
        applyThermalScene(false, false);
      } else {
        restoreSavedMaterials();
      }
      activeThermalVisuals.forEach(function (vis) {
        if (vis && typeof vis.setThermalVision === 'function') {
          vis.setThermalVision(false);
        }
      });
      activeThermalVisuals.clear();
      registeredThermalObjects.clear();
      savedMaterials.clear();
      clearSavedPalette();
      thermalActive = false;
      inInterior = false;
      thermalBeforeInterior = false;
      if (thermalOverlay) thermalOverlay.classList.add('flir-hidden');
    }

    function suspendForInterior(allSims, extraTargets) {
      if (inInterior) return thermalBeforeInterior;
      thermalBeforeInterior = thermalActive;
      if (thermalActive) {
        setThermalVision(false, allSims, extraTargets);
      }
      inInterior = true;
      return thermalBeforeInterior;
    }

    function resumeFromInterior(allSims, extraTargets) {
      if (!inInterior) return thermalActive;
      const shouldRestore = thermalBeforeInterior || thermalActive;
      inInterior = false;
      thermalBeforeInterior = false;
      if (shouldRestore) {
        return setThermalVision(true, allSims, extraTargets);
      }
      return false;
    }

    function refreshThermalAfterWeather(allSims, extraTargets) {
      if (!thermalActive || inInterior) return;
      // Re-capture updated weather palette (ignoring FLIR hex values) before re-applying FLIR tint
      applyThermalScene(true, true);
      if (allSims) {
        for (let i = 0; i < allSims.length; i++) {
          const vis = allSims[i] && allSims[i].visuals;
          if (vis && typeof vis.setThermalVision === 'function') {
            vis.setThermalVision(true);
            activeThermalVisuals.add(vis);
          }
        }
      }
      applyThermalExtras(extraTargets, true);
    }

    return {
      isCrashActive: function () { return crashActive; },
      isCrashEnabled: function () { return crashCamEnabled; },
      setCrashEnabled: function (v) { crashCamEnabled = !!v; if (!crashCamEnabled) cancelCrash(); },
      setOnFootGuard: function (provider) { onFootProvider = provider || null; },
      setOnFootProvider: function (provider) { onFootProvider = provider || null; },
      triggerCrash: triggerCrash,
      cancelCrash: cancelCrash,
      notifyUserInput: notifyUserInput,
      stepCrashCam: stepCrashCam,
      isThermalActive: function () { return thermalActive; },
      setThermalVision: setThermalVision,
      toggleThermalVision: toggleThermalVision,
      refreshThermalAfterWeather: refreshThermalAfterWeather,
      resetSceneTargets: resetSceneTargets,
      suspendForInterior: suspendForInterior,
      resumeFromInterior: resumeFromInterior,
      applyThermalToObject: applyThermalToObject,
      applyThermalToMaterial: applyThermalToMaterial,
      registerThermalObject: registerThermalObject,
      unregisterThermalObject: unregisterThermalObject,
      dispose: function dispose() {
        if (disposed) return;
        disposed = true;
        cancelCrash();
        resetSceneTargets();
        if (onKeyDown && typeof window !== 'undefined' && typeof window.removeEventListener === 'function') {
          window.removeEventListener('keydown', onKeyDown);
        }
        onKeyDown = null;
        if (typeof unsubLang === 'function') {
          try { unsubLang(); } catch (_) {}
        }
        unsubLang = null;
        if (topBar && topBar.parentNode) topBar.parentNode.removeChild(topBar);
        if (botBar && botBar.parentNode) botBar.parentNode.removeChild(botBar);
        if (thermalOverlay && thermalOverlay.parentNode) thermalOverlay.parentNode.removeChild(thermalOverlay);
        topBar = null;
        botBar = null;
        stampEl = null;
        thermalOverlay = null;
        flirBadgeEl = null;
        onFootProvider = null;
      }
    };
  }

  return {
    createCrashCamAndThermal: createCrashCamAndThermal
  };
});

export default registry.PSXCrashCamThermal;
