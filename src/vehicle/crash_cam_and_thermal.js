import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';
import { resolveCameraCollision } from '../shared/camera.js';

/**
 * PSX Cinematic Burnout-Style Crash Camera + Real-Time FLIR Infrared Thermal Vision
 * - Auto-triggers dramatic slow-motion (0.22x) low-angle orbital camera on severe impacts, car splits, or explosions
 * - Instant cancel on steering/throttle/camera/reset input, with retro PS2 letterbox bars
 * - Infrared Thermal Vision (I key) shifts world palette to cold indigo and maps engine/brakes/tires/fire heat to FLIR colors
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXCrashCamThermal = api;
  }
})(registry, function () {
  'use strict';

  function createCrashCamAndThermal(hudRoot, scene, lights) {
    // --- 1. CINEMATIC CRASH CAM STATE & PS2 LETTERBOX ---
    let crashCamEnabled = true;
    let crashActive = false;
    let crashTimer = 0;
    let crashDuration = 2.1;
    let crashCooldown = 0;
    let crashOrbitAngle = 0;
    const focusPt = { x: 0, y: 1, z: 0 };
    const _crashDesired = { x: 0, y: 2, z: 0 };

    // Letterbox bars + crisp PSX stamp (only visible during crash cam)
    let topBar = null, botBar = null, stampEl = null;
    let thermalOverlay = null;
    if (typeof document !== 'undefined' && hudRoot) {
      topBar = document.createElement('div');
      topBar.className = 'cc-bar cc-top cc-hidden';
      botBar = document.createElement('div');
      botBar.className = 'cc-bar cc-bot cc-hidden';
      stampEl = document.createElement('span');
      stampEl.className = 'cc-stamp';
      stampEl.textContent = 'SEVERE IMPACT // CINEMATIC CAM';
      botBar.appendChild(stampEl);
      hudRoot.appendChild(topBar);
      hudRoot.appendChild(botBar);

      thermalOverlay = document.createElement('div');
      thermalOverlay.className = 'flir-overlay flir-hidden';
      thermalOverlay.innerHTML =
        '<div class="flir-badge">FLIR THERMAL [I]</div>' +
        '<div class="flir-scale"><span>22C</span><i class="flir-grad"></i><span>160C+</span></div>';
      hudRoot.appendChild(thermalOverlay);
    }

    function setBarsVisible(vis) {
      if (topBar) topBar.classList.toggle('cc-hidden', !vis);
      if (botBar) botBar.classList.toggle('cc-hidden', !vis);
    }

    function triggerCrash(worldPoint, reasonLabel, baseYaw) {
      if (!crashCamEnabled || crashCooldown > 0) return false;
      crashActive = true;
      crashTimer = 0;
      crashDuration = reasonLabel === 'CAR SPLIT' || reasonLabel === 'EXPLOSION' ? 2.6 : 1.95;
      crashCooldown = 5.5;
      crashOrbitAngle = (baseYaw || 0) + 0.85;
      if (worldPoint) {
        focusPt.x = Number.isFinite(worldPoint.x) ? worldPoint.x : 0;
        focusPt.y = Number.isFinite(worldPoint.y) ? worldPoint.y : 1.0;
        focusPt.z = Number.isFinite(worldPoint.z) ? worldPoint.z : 0;
      }
      if (stampEl) {
        stampEl.textContent = (reasonLabel || 'SEVERE IMPACT') + ' // CINEMATIC CAM';
      }
      setBarsVisible(true);
      return true;
    }

    function cancelCrash() {
      if (!crashActive) return;
      crashActive = false;
      crashTimer = 0;
      setBarsVisible(false);
    }

    function stepCrashCam(realDt, playerSim, camera, track) {
      if (crashCooldown > 0) crashCooldown = Math.max(0, crashCooldown - realDt);
      if (!crashActive) return 1.0;

      crashTimer += realDt;
      if (crashTimer >= crashDuration) {
        cancelCrash();
        return 1.0;
      }

      // Smoothly track moving wreckage while orbiting low and dramatic
      if (playerSim && playerSim.pos) {
        const alpha = Math.min(1, realDt * 4.0);
        focusPt.x += (playerSim.pos.x - focusPt.x) * alpha;
        focusPt.y += (playerSim.pos.y + 0.35 - focusPt.y) * alpha;
        focusPt.z += (playerSim.pos.z - focusPt.z) * alpha;
      }
      crashOrbitAngle += realDt * 0.65;
      const dist = 5.4 + Math.sin(crashTimer * 1.2) * 0.6;
      if (camera && camera.position && camera.lookAt) {
        _crashDesired.x = focusPt.x + Math.sin(crashOrbitAngle) * dist;
        _crashDesired.y = Math.max(1.1, focusPt.y + 1.55);
        _crashDesired.z = focusPt.z + Math.cos(crashOrbitAngle) * dist;
        if (track) {
          resolveCameraCollision(focusPt, _crashDesired, track, { minClearance: 0.65, keepOut: 1.8 });
        }
        camera.position.set(_crashDesired.x, _crashDesired.y, _crashDesired.z);
        camera.lookAt(focusPt.x, focusPt.y, focusPt.z);
      }

      // Dramatic 0.22x slow-mo during peak impact, easing back to 0.75x near end
      const t = crashTimer / crashDuration;
      return t < 0.72 ? 0.22 : (0.22 + ((t - 0.72) / 0.28) * 0.65);
    }

    // --- 2. INFRARED THERMAL VISION (FLIR) ---
    let thermalActive = false;
    let savedBgHex = null;
    let savedFogHex = null;
    let savedSunHex = null;
    let savedHemiSky = null;
    let savedHemiGnd = null;

    function applyThermalScene(on) {
      if (!scene) return;
      if (on) {
        if (savedBgHex === null && scene.background && scene.background.getHex) {
          savedBgHex = scene.background.getHex();
        }
        if (savedFogHex === null && scene.fog && scene.fog.color && scene.fog.color.getHex) {
          savedFogHex = scene.fog.color.getHex();
        }
        if (lights && lights.sun && savedSunHex === null && lights.sun.color) {
          savedSunHex = lights.sun.color.getHex();
        }
        if (lights && lights.hemi && savedHemiSky === null && lights.hemi.color) {
          savedHemiSky = lights.hemi.color.getHex();
          savedHemiGnd = lights.hemi.groundColor ? lights.hemi.groundColor.getHex() : 0x222222;
        }
        if (scene.background && scene.background.setHex) scene.background.setHex(0x070b22);
        if (scene.fog && scene.fog.color && scene.fog.color.setHex) scene.fog.color.setHex(0x090f2e);
        if (lights && lights.sun && lights.sun.color) lights.sun.color.setHex(0x3a54c8);
        if (lights && lights.hemi && lights.hemi.color) {
          lights.hemi.color.setHex(0x283a96);
          if (lights.hemi.groundColor) lights.hemi.groundColor.setHex(0x10184a);
        }
      } else {
        if (savedBgHex !== null && scene.background && scene.background.setHex) scene.background.setHex(savedBgHex);
        if (savedFogHex !== null && scene.fog && scene.fog.color && scene.fog.color.setHex) scene.fog.color.setHex(savedFogHex);
        if (savedSunHex !== null && lights && lights.sun && lights.sun.color) lights.sun.color.setHex(savedSunHex);
        if (savedHemiSky !== null && lights && lights.hemi && lights.hemi.color) {
          lights.hemi.color.setHex(savedHemiSky);
          if (lights.hemi.groundColor && savedHemiGnd !== null) lights.hemi.groundColor.setHex(savedHemiGnd);
        }
        savedBgHex = null;
        savedFogHex = null;
        savedSunHex = null;
        savedHemiSky = null;
        savedHemiGnd = null;
      }
    }

    function setThermalVision(on, allSims) {
      thermalActive = !!on;
      applyThermalScene(thermalActive);
      if (thermalOverlay) thermalOverlay.classList.toggle('flir-hidden', !thermalActive);
      if (allSims) {
        for (let i = 0; i < allSims.length; i++) {
          const vis = allSims[i] && allSims[i].visuals;
          if (vis && typeof vis.setThermalVision === 'function') {
            vis.setThermalVision(thermalActive);
          }
        }
      }
      return thermalActive;
    }

    function toggleThermalVision(allSims) {
      return setThermalVision(!thermalActive, allSims);
    }

    function refreshThermalAfterWeather(allSims) {
      if (!thermalActive) return;
      savedBgHex = null;
      savedFogHex = null;
      savedSunHex = null;
      savedHemiSky = null;
      savedHemiGnd = null;
      applyThermalScene(true);
      if (allSims) {
        for (let i = 0; i < allSims.length; i++) {
          const vis = allSims[i] && allSims[i].visuals;
          if (vis && typeof vis.setThermalVision === 'function') {
            vis.setThermalVision(true);
          }
        }
      }
    }

    return {
      isCrashActive: function () { return crashActive; },
      isCrashEnabled: function () { return crashCamEnabled; },
      setCrashEnabled: function (v) { crashCamEnabled = !!v; if (!crashCamEnabled) cancelCrash(); },
      triggerCrash: triggerCrash,
      cancelCrash: cancelCrash,
      stepCrashCam: stepCrashCam,
      isThermalActive: function () { return thermalActive; },
      setThermalVision: setThermalVision,
      toggleThermalVision: toggleThermalVision,
      refreshThermalAfterWeather: refreshThermalAfterWeather
    };
  }

  return {
    createCrashCamAndThermal: createCrashCamAndThermal
  };
});

export default registry.PSXCrashCamThermal;
