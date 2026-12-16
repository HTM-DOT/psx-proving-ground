import * as THREE from 'three';
import './render/skip_hidden_matrices.js';
import { registry } from './registry.js';
import { clamp, wrapAngle, hypot2 } from './shared/math.js';
import { createHorizon } from './render/horizon.js';
import { liftOverCar } from './shared/camera.js';
import { buildPixelHUD } from './ui/hud_canvas.js';
import { BASE_FOV, createCameraController } from './core/camera_controller.js';
import { createInteriorController } from './core/interior_controller.js';
import { createHudBridge } from './core/hud_bridge.js';
import { attachInputRouter } from './core/input_router.js';
import { createWeatherController } from './core/world_session.js';
import { createFrameScratch, createFixedTimestepLoop } from './core/loop.js';
import { kbSteerStep, kbThrottleStep } from './input/keyboard.js';
import { createTouchControls, isTouchDevice } from './input/touch.js';
import { loadRegion, normalizeSeed } from './world/open/region.js';
import { createTraffic } from './world/open/traffic.js';
import { createPedestrians, CLOCK_RATE } from './world/open/pedestrians.js';
import { createMinimap } from './ui/minimap.js';
import { createTitleScreen } from './ui/title.js';
import { createOnFoot } from './game/on_foot.js';
import { createMelee, MELEE } from './game/melee.js';
import { createCharacterMesh, lookFor } from './game/character.js';
import {
  buildInterior, buildRoofAccessBox, doorNear, getDoorScheduleInfo, getKeeperLine, isDoorOpen,
  createPlayerEconomy, SHOP_CATALOG, JUKEBOX_TRACKS, generateNoticeContracts
} from './world/open/interiors.js';
import { createEmergencyDirector } from './world/open/emergency.js';
import { GARAGE_SERVICES, applyGarageService } from './world/open/seamless_interiors.js';
import { t, getStrings, getLang, onLangChange } from './ui/i18n.js';
import { streetscape } from './world/open/streetscape.js';
import './render/psx_pipeline.js';
import './world/proving_ground.js';
import './world/maps_registry.js';
import './world/world_props.js';
import './world/world_hazards_and_walls.js';
import './vehicle/vehicle_models.js';
import './vehicle/vehicle_physics.js';
import './audio/audio_engine.js';
import './vehicle/cockpit_view.js';
import './game/ai_fleet.js';
import './world/sandbox_weather.js';
import './render/realism_fx.js';
import './render/volumetric_smoke_and_replay.js';
import './vehicle/crash_cam_and_thermal.js';
import './vehicle/winch_and_tether.js';
import './world/world_extras_and_tornado.js';
import './render/volumetric_atmosphere.js';
import './game/survival_and_photomode.js';

/**
 * Procedural Pixelized PS1/PS2 Arcade-Sim HUD, Zero-Allocation PSX Particle Pool,
 * 3 Camera Modes, Dual-Vehicle Loop & Interactive Controls.
 */
(function (root) {
  'use strict';

  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  if (window.__PSX_BOOTED__) return;
  window.__PSX_BOOTED__ = true;

  // A45 / P90: Dead createParticlePool removed (PSXVolumetricAndReplay provides the active smoke/particle system)

  // ===========================================================================
  // 2. PROCEDURAL PIXEL-ART CANVAS2D HELPERS & 32x32 ICONS
  // ===========================================================================
  // PROP-96: Procedural PSX Pixel HUD extracted to src/ui/hud_canvas.js

  function boot() {
    const canvas = document.getElementById('psx-canvas');
    const hudRoot = document.getElementById('hud-root');
    if (!canvas || !hudRoot || typeof THREE === 'undefined') return;
    if (!root.PSXPipeline || !root.VehicleModels || !root.VehiclePhysics) return;

    const pipe = root.PSXPipeline.setupRenderer(canvas);
    const horizon = createHorizon(pipe.scene);
    const texFactory = root.PSXPipeline.createTextureFactory();
    const debrisManager = new root.VehiclePhysics.DetachedDebrisManager(pipe.scene);
    const particles = (root.PSXVolumetricAndReplay && root.PSXVolumetricAndReplay.createVolumetricSmokeSystem)
      ? root.PSXVolumetricAndReplay.createVolumetricSmokeSystem(pipe.scene)
      : { emit: function () {}, emitSparkBurst: function () {}, step: function () {}, clear: function () {} };
    const replaySys = (root.PSXVolumetricAndReplay && root.PSXVolumetricAndReplay.createReplayPhotoSystem)
      ? root.PSXVolumetricAndReplay.createReplayPhotoSystem(hudRoot)
      : null;
    const realismFX = (root.PSXRealismFX && root.PSXRealismFX.createRealismFX)
      ? root.PSXRealismFX.createRealismFX(pipe.scene)
      : null;
    const audio = root.AudioEngine ? new root.AudioEngine() : null;

    const VEHICLE_LIST = (root.VehicleModels.VEHICLE_ORDER && root.VehicleModels.VEHICLE_ORDER.length)
      ? root.VehicleModels.VEHICLE_ORDER
      : ['sedan90', 'coupeGT', 'rally96', 'pickup4x4', 'truckT65'];

    let currentMapId = 'proving';
    // open world (map id cityCross): region generated off-thread, seed kept between visits
    const WORLD_SEED_KEY = 'psx_pg_world_seed';
    let worldSeed = 1234;
    try { worldSeed = normalizeSeed(localStorage.getItem(WORLD_SEED_KEY) || 1234); } catch { /* storage blocked */ }
    const worldDetail = isTouchDevice(window) ? 'low' : 'high';
    let worldRegion = null;
    let pendingMapId = null;
    let outOfBoundsSec = 0;
    let traffic = null;
    let people = null; // residents out and about near the player
    let ems = null; // A03: Emergency Services director (ambulance + paramedics)
    const playerEconomy = createPlayerEconomy(); // A25: Cash, inventory & contracts
    let jukeboxTrackIdx = -1;
    let shopBuyCursor = 0;
    let binocularsZoomed = false;
    let gameMinute = 7 * 60 + 45; // the city's clock: people follow their day by it
    const _camFwd = new THREE.Vector3();
    const _camRightScratch = new THREE.Vector3();
    const _frustumScratch = new THREE.Frustum();
    const _projScreenScratch = new THREE.Matrix4();
    const _worldEventsScratch = { horns: [], sirens: [], crashes: [], frustum: null, horn: null, siren: null, crash: null, npcBubbles: null };
    const _npcBubbleAdapter = {
      spawn: function () {
        return (people && typeof people.spawnBubble === 'function') ? people.spawnBubble.apply(people, arguments) : null;
      }
    };
    const _trackUpdateOptsScratch = { gameMinute: 0, npcBubbles: null, audio: null, lang: 'en' };
    const _seamExtEvtScratch = { type: 'crash', x: 0, z: 0 };
    let _lastSirenSeamNotifySec = -10;
    function getNpcBubblesRef() {
      if (!people) return null;
      if (people.bubbles) return people.bubbles;
      return typeof people.spawnBubble === 'function' ? _npcBubbleAdapter : null;
    }
    function notifySeamlessEvent(type, x, z) {
      if (type === 'explosion' && people && typeof people.notifyBlast === 'function') people.notifyBlast(x, z, 1);
      if (track && track.seamlessInteriors && typeof track.seamlessInteriors.notifyExternalEvent === 'function') {
        _seamExtEvtScratch.type = type;
        _seamExtEvtScratch.x = x;
        _seamExtEvtScratch.z = z;
        track.seamlessInteriors.notifyExternalEvent(_seamExtEvtScratch);
      }
    }
    function handlePedDoorPass(doorX, doorZ) {
      if (track && track.seamlessInteriors && typeof track.seamlessInteriors.notifyPedestrianDoorPass === 'function') {
        track.seamlessInteriors.notifyPedestrianDoorPass(doorX, doorZ);
      }
    }
    const _sirenEvtScratch = { x: 0, z: 0 };
    const _emsSirenEvtScratch = { x: 0, z: 0 };
    const _hazardQueryScratch = { gap: Infinity, leadSpeed: 0, stopForSignal: false, signalPhase: 'green', walkerAhead: false, hazardType: 'none' };
    const _hazardCtxScratch = { track: null, walkers: null, traffic: null, out: _hazardQueryScratch };
    const _thermalExtrasScratch = [];
    const _emptyArr = [];
    const _emsMiniArr = [null];
    let _claimedTrafficPose = null;
    let _lastFrameWorkMs = 0;
    let _worldDtAcc = 0;
    // a few frames after a map is built, compile every material in the scene at once (behind the
    // loading fade) instead of one by one the first time each comes into view while driving
    let _shaderWarmFrames = 0;
    let minimap = null;
    let forceMapRebuild = false;
    const promoted = []; // traffic cars a crash turned into physics cars: {sim, vis, idleSec, recoverMode}
    const PROMOTED_MAX = 10;
    const _promotedSimsScratch = [];
    const _trafficOtherSimsScratch = [];
    const _aiSimsScratch = [];
    const _roadWalkersScratch = [];
    const _promotedInputScratch = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };
    const _viewDirScratch = { x: 0, z: -1, frustum: null };
    let currentWeatherId = 'day';
    let playerSpecKey = 'sedan90';
    let xrayEnabled = false;
    let slowMoEnabled = false;
    let headlightsOn = false;
    let camIndex = 0; // 0: chase, 1: hood, 2: cockpit, 3: orbit
    let chaseYawOffset = 0.0;
    let chasePitch = 0.34;
    let chaseDist = 6.6;
    let hoodYawOffset = 0.0;
    let hoodPitchOffset = 0.0;
    let orbitYaw = 0.65;
    let orbitPitch = 0.28;
    let orbitDist = 5.4;
    let lastCamInputSec = -10.0;
    let camShake = 0;

    // on foot: F gets out of a stopped car and back in beside it
    const onFoot = createOnFoot();
    const melee = createMelee();
    let punchHintShown = false;
    // like GTA: each punch turns to whoever is right in front and steps in if they are just out of reach
    function meleeLockOn() {
      const w = onFoot.state;
      if (!people || typeof people.meleeTargetNear !== 'function') return;
      const tg = people.meleeTargetNear(w.pos.x, w.pos.z, w.yaw, 2.4);
      if (!tg) return;
      w.yaw = Math.atan2(-(tg.x - w.pos.x), -(tg.z - w.pos.z));
      const tdx = tg.x - w.pos.x, tdz = tg.z - w.pos.z, td = hypot2(tdx, tdz);
      if (td > 1.0) { const lunge = Math.min(4, (td - 0.8) * 4); w.vel.x += tdx / td * lunge; w.vel.z += tdz / td * lunge; }
    }
    let walkerBody = null;
    let footCamYaw = 0, footCamPitch = 0.2;
    let footCamDist = 3.6;
    let footFirstPerson = false;
    let hudFull = false;
    let footNoticeText = '';
    let footNoticeTimer = 0;
    const _footMoveScratch = { x: 0, z: 0, run: false, jump: false };
    const _frameScratch = createFrameScratch();
    function pushFootBump(bx, by, bz, byaw, bhw, bhl, bh, bvx, bvz, id, yawRate) {
      _frameScratch.pushFootBump(bx, by, bz, byaw, bhw, bhl, bh, bvx, bvz);
      const bObj = _frameScratch.footBumps[_frameScratch.footBumps.length - 1];
      if (bObj) {
        bObj.id = id != null ? id : null;
        bObj.yawRate = Number.isFinite(yawRate) ? yawRate : 0;
      }
    }
    let _lastFootStepIdx = 0;
    const _allSimsScratch = [];
    const _audioRealismScratch = { scrapeIntensity: 0, fireIntensity: 0, rimGrindIntensity: 0, nitroActive: false, firePos: null };
    const _cockpitDataScratch = {
      speedKmh: 0, rpm: 0, gearLabel: 'N', steerAngle: 0, throttle: 0, brake: 0,
      suspensionImpulse: 0, radiatorLeaking: false, coolantTemp: 80, brakeTemp: 40,
      engineSeized: false, turboBoost: 0, nitroActive: false, glassStage: 0,
      rainIntensity: 0, zones: {}
    };
    const _fogCullFwd = new THREE.Vector3();
    const _hudUiStateScratch = {
      carKey: 'sedan90', carName: '', mapId: 'proving', activeTrack: null, zoneName: '',
      targetMode: 'IDLE', aiCount: 0, camIndex: 0, xray: false, slowMo: false,
      muted: false, sandboxOpen: false, hudFull: false, onFoot: false, gamepadConnected: false,
      rendererInfo: null, playerHp: 1.0, playerStamina: 1.0, frameMs: 16.67,
      heatLevel: 0, heatEvading: false, bustedProgress: 0,
      puncturedCount: 0, fuelLeakRate: 0, fireIntensity: 0,
      activeContract: null, quickItemLabel: '', quickItemCount: 0
    };
    const _contractTargetScratch = { x: 0, z: 0, label: '' };
    const _hudActiveContractScratch = { active: false, kind: '', title: '', distanceM: 0, reward: 0, timeLeftSec: 0 };
    let proofShotActive = false;
    let pendingProofShot = null;
    // A44 / P84 / P90: Modular HUD bridge (zero conflicting inline cssText on #psx-live-banner)
    const hudBridge = createHudBridge(hudRoot);
    const statusBanner = hudBridge.statusBanner;
    const setText = hudBridge.setText;
    const setDisplay = hudBridge.setDisplay;
    const showSubtitle = hudBridge.showSubtitle;
    let streetCrimeCount = 0, thievesStopped = 0;
    function setDiegeticPrompt(worldX, worldY, worldZ, text, isClosed) {
      hudBridge.setDiegeticPrompt(worldX, worldY, worldZ, text, isClosed, pipe && pipe.camera);
    }
    function showClock() {
      hudBridge.updateClock(!!people, gameMinute);
    }
    // A20 / P33-P46 / P90: Seamless walk-in interior & modular camera controllers
    const interiorCtrl = createInteriorController();
    const cameraCtrl = createCameraController({
      getCamera: function () { return pipe.camera; },
      getTrack: function () { return track; },
      getActiveInterior: function () { return interior || interiorCtrl.getActiveWorldInterior(); }
    });
    const _cockpitCamOffsetsScratch = { hoodYawOffset: 0, hoodPitchOffset: 0, camShake: 0 };
    const _seamSyncCtxScratch = { audio: null, atmosphereMgr: null, lights: null, scene: null, legacyInterior: null };
    const _interiorBgColor = new THREE.Color(0x111318);
    const _outdoorBgColor = new THREE.Color(0x7a99b8);
    let savedOutdoorFog = null;
    let savedOutdoorBgHex = null;
    let savedOutdoorLights = null;
    let savedHorizonVisible = true;
    function walkerMakeMat(opts) {
      const P = root.PSXPipeline;
      return P && typeof P.makePSXMaterial === 'function' ? P.makePSXMaterial(opts) : new THREE.MeshLambertMaterial(opts);
    }
    function showWalker(on) {
      if (on && !walkerBody) { walkerBody = createCharacterMesh(walkerMakeMat, lookFor(7)); pipe.scene.add(walkerBody.root); }
      if (walkerBody) walkerBody.root.visible = !!on;
    }
    // inside a shop, home, station, warehouse, barn, garage or lobby: a room in a pocket under the map
    let interior = null, keeperBody = null, nearDoor = null, interiorCam = null;
    let activeRoofAccess = null;
    let nearBench = null, nearInteriorProp = null, nearRoofProp = null;
    let patronBodies = [];
    let keeperHeadYaw = 0, walkerFallBlend = 0;
    const FOOT_CAM_BLEND_DUR = 0.35;
    let footCamBlendT = 0;
    const footCamFromPos = new THREE.Vector3();
    let boardingTarget = null, boardingT = 0;
    const boardingStart = { x: 0, z: 0 };
    let _doorAnimSide = -1, _doorAnimTimer = 0;
    let fadeState = 'IDLE'; // PROP-67: IDLE | FADE_OUT | LOAD_INTERIOR | FADE_IN | INSIDE
    let fadeSafetyTimer = null;
    const _exitCarsScratch = [];
    const _enterCarsScratch = [];
    const _benchScratch = { x: 0, y: 0, z: 0, yaw: 0, dist: Infinity };
    const _roofGiScratch = { height: 0, normal: { x: 0, y: 1, z: 0 }, surface: 'concrete', grip: 1, indoor: false };
    const _roofColsScratch = [];
    const _roofTrackWrapper = {
      getGroundInfo(x, z) {
        if (activeRoofAccess) {
          const b = activeRoofAccess.deckBounds;
          if (x >= b.minX - 0.5 && x <= b.maxX + 0.5 && z >= b.minZ - 0.5 && z <= b.maxZ + 0.5) {
            _roofGiScratch.height = activeRoofAccess.roofY;
            return _roofGiScratch;
          }
        }
        return track && track.getGroundInfo ? track.getGroundInfo(x, z) : _roofGiScratch;
      },
      sampleHeight(x, z) {
        return this.getGroundInfo(x, z).height;
      },
      collidersNear(x, z, r) {
        _roofColsScratch.length = 0;
        if (activeRoofAccess && activeRoofAccess.colliders) {
          for (let i = 0; i < activeRoofAccess.colliders.length; i++) _roofColsScratch.push(activeRoofAccess.colliders[i]);
        }
        // A22: Hybrid roof collider merge once player drops below deck lip
        const deckY = activeRoofAccess ? (activeRoofAccess.deckY != null ? activeRoofAccess.deckY : activeRoofAccess.roofY) : 0;
        if (activeRoofAccess && onFoot.state.pos.y < deckY - 1.5 && track && typeof track.collidersNear === 'function') {
          const baseCols = track.collidersNear(x, z, r);
          if (baseCols) {
            for (let i = 0; i < baseCols.length; i++) _roofColsScratch.push(baseCols[i]);
          }
        }
        return _roofColsScratch;
      },
      respawnPoint(x, z) {
        return activeRoofAccess ? activeRoofAccess.spawn : (track && track.respawnPoint ? track.respawnPoint(x, z) : null);
      }
    };
    function clearRoofAccess() {
      if (!activeRoofAccess) return;
      pipe.scene.remove(activeRoofAccess.group);
      activeRoofAccess.dispose();
      activeRoofAccess = null;
    }
    function isNearRoofReturn() {
      if (!activeRoofAccess || !activeRoofAccess.exitDoor || !onFoot.state.active || interior) return false;
      const w = onFoot.state, ed = activeRoofAccess.exitDoor;
      return hypot2(w.pos.x - ed.x, w.pos.z - ed.z) < 2.1 && Math.abs(w.pos.y - ed.y) < 2.0;
    }
    function findNearestBench(px, pz) {
      if (!track || !track.region || interior) return null;
      const S = streetscape(track.region);
      if (!S || typeof S.chunk !== 'function') return null;
      const cx = Math.floor(px / 256), cz = Math.floor(pz / 256);
      let bestD = 1.85, found = false;
      for (let i = -1; i <= 1; i++) {
        for (let j = -1; j <= 1; j++) {
          const ch = S.chunk(cx + i, cz + j);
          if (!ch || !ch.spots) continue;
          for (let k = 0; k < ch.spots.length; k++) {
            const sp = ch.spots[k];
            if (!sp || sp.kind !== 'bench') continue;
            const d = hypot2(sp.x - px, sp.z - pz);
            if (d < bestD) {
              bestD = d;
              _benchScratch.x = sp.x;
              _benchScratch.z = sp.z;
              _benchScratch.yaw = sp.yaw || 0;
              _benchScratch.y = track.getGroundInfo ? track.getGroundInfo(sp.x, sp.z).height : 0;
              _benchScratch.dist = d;
              found = true;
            }
          }
        }
      }
      return found ? _benchScratch : null;
    }
    function findNearestInteriorProp() {
      if (!interior || !interior.interactables || !interior.interactables.length || !onFoot.state.active) return null;
      const w = onFoot.state;
      let best = null, bestD = 2.1;
      for (let i = 0; i < interior.interactables.length; i++) {
        const it = interior.interactables[i];
        const d = hypot2(w.pos.x - it.x, w.pos.z - it.z);
        if (d < bestD) { bestD = d; best = it; }
      }
      return best;
    }
    function findNearestRoofProp() {
      if (!activeRoofAccess || !activeRoofAccess.interactables || !activeRoofAccess.interactables.length || !onFoot.state.active || interior) return null;
      const w = onFoot.state;
      let best = null, bestD = 2.6;
      for (let i = 0; i < activeRoofAccess.interactables.length; i++) {
        const it = activeRoofAccess.interactables[i];
        const d = hypot2(w.pos.x - it.x, w.pos.z - it.z);
        if (d < bestD) { bestD = d; best = it; }
      }
      return best;
    }
    function getPhotoModeBounds() {
      if (interior && interior.roomBounds) return interior.roomBounds;
      if (activeRoofAccess && activeRoofAccess.deckObb) return activeRoofAccess.deckObb;
      return null;
    }
    function getPhotoModeGroundHeight(x, z) {
      return (track && typeof track.sampleHeight === 'function') ? track.sampleHeight(x, z) : 0;
    }
    function gatherNearbyCarsForFoot(px, pz) {
      _exitCarsScratch.length = 0;
      if (playerSim && playerSim.pos && Math.abs(playerSim.pos.x - px) <= 14 && Math.abs(playerSim.pos.z - pz) <= 14) {
        _exitCarsScratch.push({ x: playerSim.pos.x, z: playerSim.pos.z, yaw: playerSim.yaw, hw: (playerSim.spec && playerSim.spec.halfWidth) || 0.9, hl: (playerSim.spec && playerSim.spec.halfLength) || 2.2 });
      }
      const aiList = aiFleet ? aiFleet.getAISims() : [];
      for (let i = 0; i < aiList.length; i++) {
        const sm = aiList[i];
        if (!sm || !sm.pos || Math.abs(sm.pos.x - px) > 14 || Math.abs(sm.pos.z - pz) > 14) continue;
        _exitCarsScratch.push({ x: sm.pos.x, z: sm.pos.z, yaw: sm.yaw, hw: (sm.spec && sm.spec.halfWidth) || 0.9, hl: (sm.spec && sm.spec.halfLength) || 2.2 });
      }
      for (let i = 0; i < promoted.length; i++) {
        const sm = promoted[i].sim;
        if (!sm || !sm.pos || Math.abs(sm.pos.x - px) > 14 || Math.abs(sm.pos.z - pz) > 14) continue;
        _exitCarsScratch.push({ x: sm.pos.x, z: sm.pos.z, yaw: sm.yaw, hw: (sm.spec && sm.spec.halfWidth) || 0.9, hl: (sm.spec && sm.spec.halfLength) || 2.2 });
      }
      if (traffic) {
        const tcs = traffic.cars();
        for (let i = 0; i < tcs.length; i++) {
          const c = tcs[i];
          if (Math.abs(c.x - px) > 14 || Math.abs(c.z - pz) > 14) continue;
          _exitCarsScratch.push({ x: c.x, z: c.z, yaw: c.yaw, hw: c.hx, hl: c.hz });
        }
      }
      return _exitCarsScratch;
    }
    function standUpWalker() {
      const w = onFoot.state;
      const activeFootTrack = interior || (activeRoofAccess ? _roofTrackWrapper : track);
      const cars = interior ? null : gatherNearbyCarsForFoot(w.pos.x, w.pos.z);
      onFoot.standUp(activeFootTrack, cars);
    }
    function getExteriorNightFactor() {
      const wCur = weather && weather.getCurrent ? weather.getCurrent() : null;
      if (wCur && wCur.nightMode) return 1.0;
      if (wCur && (wCur.id === 'sunset' || wCur.id === 'dusk')) return 0.55;
      if (typeof gameMinute === 'number') {
        const h = (((gameMinute % 1440) + 1440) % 1440) / 60;
        if (h >= 20.5 || h < 5.2) return 1.0;
        if (h >= 18.0) return (h - 18.0) / 2.5;
        if (h < 7.0) return 1.0 - (h - 5.2) / 1.8;
      }
      return 0.0;
    }
    function closeInterior() {
      if (!interior) return;
      pipe.scene.remove(interior.group);
      interior.dispose();
      if (keeperBody) { pipe.scene.remove(keeperBody.root); keeperBody.dispose(); keeperBody = null; }
      for (let i = 0; i < patronBodies.length; i++) {
        pipe.scene.remove(patronBodies[i].mesh.root);
        patronBodies[i].mesh.dispose();
      }
      patronBodies.length = 0;
      interior = null; interiorCam = null;
      fadeState = 'IDLE';
      // Restore outdoor lights, horizon, fog, sky background, rain and clouds (INT-01)
      if (savedOutdoorLights && pipe && pipe.lights) {
        if (pipe.lights.sun) { pipe.lights.sun.intensity = savedOutdoorLights.sunInt; pipe.lights.sun.visible = savedOutdoorLights.sunVis; }
        if (pipe.lights.hemi) { pipe.lights.hemi.intensity = savedOutdoorLights.hemiInt; pipe.lights.hemi.visible = savedOutdoorLights.hemiVis; }
        if (pipe.lights.rim) { pipe.lights.rim.intensity = savedOutdoorLights.rimInt; pipe.lights.rim.visible = savedOutdoorLights.rimVis; }
        savedOutdoorLights = null;
      }
      if (horizon && horizon.root) {
        horizon.root.visible = savedHorizonVisible;
      }
      pipe.scene.fog = savedOutdoorFog;
      if (savedOutdoorBgHex !== null) {
        _outdoorBgColor.setHex(savedOutdoorBgHex);
        pipe.scene.background = _outdoorBgColor;
      }
      if (audio && audio.playJukeboxTrack && jukeboxTrackIdx >= 0) {
        audio.playJukeboxTrack(0, false);
        jukeboxTrackIdx = -1;
      }
      if (audio && audio.setIndoor) audio.setIndoor(false);
      if (atmosphereMgr && atmosphereMgr.setIndoorMode) atmosphereMgr.setIndoorMode(false);
      if (weather && weather.setIndoorMode) weather.setIndoorMode(false);
      if (crashCamThermal && typeof crashCamThermal.resumeFromInterior === 'function') {
        const allS = aiFleet ? aiFleet.getAllSims(playerSim) : (playerSim ? [playerSim] : []);
        const resumedThermal = crashCamThermal.resumeFromInterior(allS, getThermalExtraTargets());
        thermalVisionEnabled = Boolean(resumedThermal);
        if (people && typeof people.setThermalVision === 'function') people.setThermalVision(thermalVisionEnabled);
        syncDrawer();
      }
    }
    function enterDoor(d, opts) {
      // PROP-087: Enforce business hours BEFORE entry and show diegetic closed prompt
      const bypassSched = !!(opts && opts.bypassSchedule);
      if (!bypassSched) {
        const sched = getDoorScheduleInfo(d, typeof gameMinute === 'number' ? gameMinute : 720);
        if (!sched.open) {
          if (audio && audio.playDoorFoley) audio.playDoorFoley('car_open');
          footNoticeText = sched.closedPrompt || t('prompts', 'closed');
          footNoticeTimer = 2.6;
          return false;
        }
      }
      clearRoofAccess();
      // A20 / P33-P46: World-space seamless walk-in doorway (no fade-to-black, no Y = -400 teleport)
      if (interiorCtrl.isSeamlessDoor(d, track, opts)) {
        return interiorCtrl.triggerSeamlessDoor(d, onFoot.state, track, {
          audio: audio,
          stepAcross: !!(opts && opts.stepAcross)
        });
      }
      if (audio && audio.playDoorFoley) {
        const dType = (d && d.shop && d.shop.type) || (d && d.use) || '';
        const foleyKind = (dType === 'diner' || dType === 'cafe' || dType === 'bar' || dType === 'grocery' || dType === 'pharmacy' || dType === 'barber' || dType === 'shop') ? 'shop_door' : 'house_door';
        audio.playDoorFoley(foleyKind);
      }
      const gy = track.getGroundInfo(d.x, d.z).height;
      interior = buildInterior(d, track.mats, gy, opts);
      interior.door = d;
      if (interior.setExteriorNight) interior.setExteriorNight(getExteriorNightFactor(), gameMinute);
      if (audio && audio.setIndoor) audio.setIndoor(true);
      keeperHeadYaw = 0;
      walkerFallBlend = 0;
      pipe.scene.add(interior.group);
      // C03 / D04: Suspend FLIR before saving outdoor lights/fog/bg so interior entry never corrupts outdoor state
      if (crashCamThermal && typeof crashCamThermal.suspendForInterior === 'function') {
        const allS = aiFleet ? aiFleet.getAllSims(playerSim) : (playerSim ? [playerSim] : []);
        crashCamThermal.suspendForInterior(allS, getThermalExtraTargets());
        thermalVisionEnabled = false;
        if (people && typeof people.setThermalVision === 'function') people.setThermalVision(false);
        syncDrawer();
      }
      // Isolate interior from outdoor lights, horizon, fog, rain, clouds and sky bleed (INT-01)
      if (pipe && pipe.lights) {
        savedOutdoorLights = {
          sunInt: pipe.lights.sun ? pipe.lights.sun.intensity : 0,
          sunVis: pipe.lights.sun ? pipe.lights.sun.visible : true,
          hemiInt: pipe.lights.hemi ? pipe.lights.hemi.intensity : 0,
          hemiVis: pipe.lights.hemi ? pipe.lights.hemi.visible : true,
          rimInt: pipe.lights.rim ? pipe.lights.rim.intensity : 0,
          rimVis: pipe.lights.rim ? pipe.lights.rim.visible : true
        };
        if (pipe.lights.sun) { pipe.lights.sun.intensity = 0; pipe.lights.sun.visible = false; }
        if (pipe.lights.hemi) { pipe.lights.hemi.intensity = 0; pipe.lights.hemi.visible = false; }
        if (pipe.lights.rim) { pipe.lights.rim.intensity = 0; pipe.lights.rim.visible = false; }
      }
      if (horizon && horizon.root) {
        savedHorizonVisible = horizon.root.visible;
        horizon.root.visible = false;
      }
      savedOutdoorFog = pipe.scene.fog;
      savedOutdoorBgHex = (pipe.scene.background && pipe.scene.background.getHex) ? pipe.scene.background.getHex() : 0x7a99b8;
      pipe.scene.fog = null;
      _interiorBgColor.setHex(0x111318);
      pipe.scene.background = _interiorBgColor;
      if (atmosphereMgr && atmosphereMgr.setIndoorMode) atmosphereMgr.setIndoorMode(true);
      if (weather && weather.setIndoorMode) weather.setIndoorMode(true);
      if (cockpit) cockpit.setVisible(false);
      document.body.classList.remove('psx-cockpit');
      const w = onFoot.state;
      w.pos.x = interior.spawn.x; w.pos.z = interior.spawn.z; w.pos.y = interior.floorY;
      w.vel.x = 0; w.vel.z = 0; w.vy = 0; w.grounded = true; w.yaw = interior.spawn.yaw;
      footCamYaw = w.yaw;
      footCamPitch = 0.06;
      interiorCam = null;
      if (interior.keeper) {
        keeperBody = createCharacterMesh(walkerMakeMat, lookFor(interior.keeper.look));
        keeperBody.root.position.set(interior.keeper.x, interior.floorY, interior.keeper.z);
        keeperBody.root.rotation.y = interior.keeper.yaw;
        keeperBody.pose(0, 0, { counterIdle: true, idleTime: simClockSec });
        pipe.scene.add(keeperBody.root);
      }
      // PROP-086: Spawn living interior patrons (real sit=1 seated pose & waypoint browsing routines)
      if (interior.patrons && interior.patrons.length) {
        for (let i = 0; i < interior.patrons.length; i++) {
          const pt = interior.patrons[i];
          const pm = createCharacterMesh(walkerMakeMat, lookFor(pt.look));
          pm.root.position.set(pt.x, interior.floorY, pt.z);
          pm.root.rotation.y = pt.yaw;
          pm.pose(0, 0, { counterIdle: !pt.seated, sit: pt.seated ? 1 : 0, idleTime: simClockSec + i * 1.7 });
          pipe.scene.add(pm.root);
          patronBodies.push({
            mesh: pm,
            seated: !!pt.seated,
            x: pt.x,
            z: pt.z,
            yaw: pt.yaw,
            headYaw: 0,
            phase: i * 1.7,
            walkPhase: 0,
            waypoints: pt.waypoints || null,
            wpIdx: 0,
            pauseT: 1.5 + (i % 3) * 1.1,
          });
        }
      }
      fadeState = 'LOAD_INTERIOR';
      flashFade();
      return true;
    }
    function isExitBlocked(x, z) {
      const margin = 0.45;
      const checkBox = (cx, cz, yaw, hw, hl, pad) => {
        const dx = x - cx, dz = z - cz;
        const m = pad != null ? pad : margin;
        const lim = Math.max(hw, hl) + m + 0.5;
        if (dx > lim || dx < -lim || dz > lim || dz < -lim) return false;
        const co = Math.cos(yaw || 0), si = Math.sin(yaw || 0);
        const lx = dx * co - dz * si, lz = dx * si + dz * co;
        return Math.abs(lx) < hw + m && Math.abs(lz) < hl + m;
      };
      if (playerSim && playerSim.pos) {
        const hw = (playerSim.spec && playerSim.spec.halfWidth) || 0.9;
        const hl = (playerSim.spec && playerSim.spec.halfLength) || 2.2;
        if (checkBox(playerSim.pos.x, playerSim.pos.z, playerSim.yaw, hw, hl, margin)) return true;
      }
      const aiList = aiFleet ? aiFleet.getAISims() : [];
      for (let i = 0; i < aiList.length; i++) {
        const sm = aiList[i];
        if (!sm || !sm.pos) continue;
        if (checkBox(sm.pos.x, sm.pos.z, sm.yaw, (sm.spec && sm.spec.halfWidth) || 0.9, (sm.spec && sm.spec.halfLength) || 2.2, margin)) return true;
      }
      for (let i = 0; i < promoted.length; i++) {
        const sm = promoted[i].sim;
        if (!sm || !sm.pos) continue;
        if (checkBox(sm.pos.x, sm.pos.z, sm.yaw, (sm.spec && sm.spec.halfWidth) || 0.9, (sm.spec && sm.spec.halfLength) || 2.2, margin)) return true;
      }
      if (traffic) {
        const tcs = traffic.cars();
        for (let i = 0; i < tcs.length; i++) {
          const c = tcs[i];
          if (checkBox(c.x, c.z, c.yaw, c.hx, c.hz, margin)) return true;
        }
      }
      const gi = track && track.getGroundInfo ? track.getGroundInfo(x, z) : null;
      const gy = gi ? gi.height : 0;
      if (gi && (gi.surface === 'water' || ((track.region || track.mapId === 'cityCross') && gy < -0.45))) return true;
      // Check world colliders (parked cars, buildings, poles, trees) at pedestrian height so player never spawns inside obstacles
      const cols = track ? (typeof track.collidersNear === 'function' ? track.collidersNear(x, z) : track.colliders) : null;
      if (cols && cols.length) {
        for (let i = 0; i < cols.length; i++) {
          const c = cols[i];
          if (!c || !c.solid) continue;
          if (c.cy + c.hy < gy + 0.35 || c.cy - c.hy > gy + 1.8) continue;
          if (checkBox(c.cx, c.cz, c.yaw || 0, c.hx || 0.45, c.hz || 0.45, 0.42)) return true;
        }
      }
      return false;
    }
    function leaveDoor() {
      const d = interior.door, w = onFoot.state;
      if (audio && audio.playDoorFoley) audio.playDoorFoley('house_door');
      closeInterior();
      // Check for parked cars, moving vehicles, and solid colliders across the doorway and nudge along sidewalk
      const tx = -d.nz, tz = d.nx;
      const candidates = [
        [0, 1.15], [1.3, 1.15], [-1.3, 1.15], [2.4, 1.15], [-2.4, 1.15],
        [0, 2.2], [1.6, 2.2], [-1.6, 2.2], [3.5, 1.3], [-3.5, 1.3],
        [0, 3.2], [2.6, 2.8], [-2.6, 2.8]
      ];
      let sx = d.x + d.nx * 1.15, sz = d.z + d.nz * 1.15;
      let found = false;
      for (let i = 0; i < candidates.length; i++) {
        const cx = d.x + tx * candidates[i][0] + d.nx * candidates[i][1];
        const cz = d.z + tz * candidates[i][0] + d.nz * candidates[i][1];
        if (!isExitBlocked(cx, cz)) { sx = cx; sz = cz; found = true; break; }
      }
      if (!found && track && typeof track.respawnPoint === 'function') {
        const rp = track.respawnPoint(d.x, d.z);
        if (rp) { sx = rp.x; sz = rp.z; }
      }
      w.pos.x = sx; w.pos.z = sz;
      w.pos.y = track.getGroundInfo(w.pos.x, w.pos.z).height;
      w.vel.x = 0; w.vel.z = 0; w.vy = 0; w.grounded = true;
      w.yaw = Math.atan2(-d.nx, -d.nz);
      footCamYaw = w.yaw;
      flashFade();
    }
    function isNearKeeper() {
      if (!interior || !interior.keeper || !onFoot.state.active) return false;
      return hypot2(onFoot.state.pos.x - interior.keeper.x, onFoot.state.pos.z - interior.keeper.z) < 2.6;
    }
    function nearElevator() {
      if (!interior || !interior.elevators || !interior.elevators.length || !onFoot.state.active) return null;
      const w = onFoot.state;
      for (let i = 0; i < interior.elevators.length; i++) {
        const el = interior.elevators[i];
        if (hypot2(w.pos.x - el.x, w.pos.z - el.z) < 1.85) return el;
      }
      return null;
    }
    function useElevator(el) {
      if (!el || !interior) return false;
      const d = interior.door;
      const gy = (track && track.getGroundInfo) ? track.getGroundInfo(d.x, d.z).height : 0;
      const targetFloor = typeof el.targetFloor === 'number' ? el.targetFloor : 2;
      if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
      if (targetFloor === 1) {
        // PROP-082: Enter PANORAMIC OFFICE floor with 360° skyline view
        closeInterior();
        enterDoor(d, { floorIdx: 1, bypassSchedule: true });
        footNoticeText = 'PANORAMIC OFFICE — EXECUTIVE FLOOR';
        footNoticeTimer = 2.6;
        return true;
      }
      if (targetFloor === 0) {
        // Return to Ground Lobby
        closeInterior();
        enterDoor(d, { floorIdx: 0, bypassSchedule: true });
        footNoticeText = 'GROUND LOBBY';
        footNoticeTimer = 2.2;
        return true;
      }
      // PROP-082: Rooftop Helipad with solid floor deck, penthouse return door, and crown-clear spawn
      closeInterior();
      clearRoofAccess();
      activeRoofAccess = buildRoofAccessBox(d, track.mats, gy);
      pipe.scene.add(activeRoofAccess.group);
      const w = onFoot.state;
      w.pos.x = activeRoofAccess.spawn.x;
      w.pos.z = activeRoofAccess.spawn.z;
      w.pos.y = activeRoofAccess.spawn.y;
      w.vel.x = 0; w.vel.z = 0; w.vy = 0; w.grounded = true;
      w.yaw = activeRoofAccess.spawn.yaw;
      footCamYaw = w.yaw;
      flashFade();
      footNoticeText = 'ROOFTOP HELIPAD — ' + Math.round(activeRoofAccess.roofY) + ' M | [E] AT PENTHOUSE DOOR TO RETURN';
      footNoticeTimer = 3.2;
      return true;
    }
    // R11: carjacking. The stolen car is already the player's car (parked where the victim stopped);
    // the player walks to the nearer front door, the occupant is thrown out of it, then the
    // player gets in. A cop pulled out of a cruiser goes after the player on foot and the theft
    // is reported at once; anyone else either fights back or runs off and reports the car.
    let lastCarjack = null;
    function carjack(cx, cz, yaw, police) {
      lastCarjack = { x: cx, z: cz, police: !!police };
      const w = onFoot.state;
      const co = Math.cos(yaw), sn = Math.sin(yaw);
      const hw = ((playerSim.spec && playerSim.spec.halfWidth) || 0.9) + 0.5;
      const lx = cx - co * hw, lz = cz + sn * hw;
      const rx = cx + co * hw, rz = cz - sn * hw;
      const useL = hypot2(w.pos.x - lx, w.pos.z - lz) <= hypot2(w.pos.x - rx, w.pos.z - rz);
      boardingTarget = { x: useL ? lx : rx, z: useL ? lz : rz, yaw, side: useL ? -1 : 1, jack: true };
      boardingStart.x = w.pos.x; boardingStart.z = w.pos.z;
      boardingT = FOOT_CAM_BLEND_DUR;
      _doorAnimSide = useL ? -1 : 1;
      _doorAnimTimer = 0.6;
      playerSim.parkedHandbrake = true;
      if (audio && audio.playDoorFoley) audio.playDoorFoley('car_open');
      if (audio && audio.playBodyImpact) audio.playBodyImpact(0.25);
      const side = useL ? -1 : 1;
      if (people) {
        if (police && typeof people.spawnOfficer === 'function') {
          const o = people.spawnOfficer(cx, cz, yaw, -side, { yanked: true }); // spawnOfficer's side 1 is the left door
          if (o) _officers.push(o);
        } else if (typeof people.spawnDriver === 'function') {
          people.spawnDriver(cx, cz, yaw, 'jacked', { side, yanked: true });
        }
      }
      carjackCount++;
      if (traffic && typeof traffic.notifyViolence === 'function') traffic.notifyViolence(cx, cz);
      // people on the pavement right there scatter
      if (people && typeof people.emitPanicPulse === 'function') people.emitPanicPulse(cx, cz, 0.6, 1, 3.5, 14);
      const where = { x: cx, z: cz };
      if (police) escalateHeat(140, 'carjack', where);
      else escalateIfWitnessedByPolice(45, 'carjack');
      showSubtitle(t('subtitle', police ? 'carjackPolice' : 'carjack', police ? 'POLICE CAR STOLEN' : 'CAR JACKED'), 2.4, false);
    }
    let carjackCount = 0;
    function leaveOnFoot() {
      boardingTarget = null;
      boardingT = 0;
      clearRoofAccess();
      closeInterior();
      if (typeof clearFade === 'function') clearFade();
      onFoot.leave();
      showWalker(false);
      footFirstPerson = false;
      document.body.classList.remove('on-foot');
      if (cockpit) cockpit.setVisible(camIndex === 2);
      document.body.classList.toggle('psx-cockpit', camIndex === 2);
    }

    const tuning = {
      gravityScale: 1.0,
      powerScale: 1.0,
      damageScale: 1.0,
      gripScale: 1.0,
      steerAssist: true,
      absEnabled: true,
      transmissionMode: 'auto',
      rideHeightScale: 1.0,
      tireCompound: 'street'
    };
    let playerPaintHex = null;
    let crashCamEnabled = true;
    let thermalVisionEnabled = false;
    let smoothKbSteer = 0;
    let smoothKbThrottle = 0;
    const _hornPos = { x: 0, z: 0 };
    const _crashPos = { x: 0, z: 0 };
    const _pedEnv = {
      rain: false, rainIntensity: 0, horn: null, crash: null, siren: null, signalTime: null,
      openDoors: null, onPedDoorPass: null, playerHorn: false, playerBurnout: false,
      playerSmoking: false, playerPos: null,
      heatLevel: 0, policeSirenActive: false, gameMinute: 465,
      suspectDoor: null, suspectCarSpeed: 0
    };
    // the driver's door of the player's car, where officers on foot go to pull a stopped suspect out
    const _suspectDoor = { x: 0, z: 0 };
    let _playerStoppedT = 0;
    const _walkerPoseMod = { airborne: false, idleTime: 0, rainPose: 0, stagger: 0, tired: 0, lookYaw: 0, umbrella: 0, flashlight: 0, faceExpr: 0, sit: 0, punch: 0, punchSide: -1, guard: 0 };
    const _walkerRagdollMod = { ragdoll: 0, ragdollTime: 0, airborne: false, idleTime: 0, faceExpr: 2 };
    const _patronPoseMod = { counterIdle: true, sit: 0, idleTime: 0, headYaw: 0 };
    const _minimapExtra = { onFoot: false, hasCar: false, carX: 0, carZ: 0, doors: null, interior: null, traffic: null, police: null, ems: _emptyArr, contractTarget: null };
    let hornTimer = 0;
    let crashTimer = 0;

    function buildActiveMap(mapId) {
      document.body.classList.toggle('psx-open-world', mapId === 'cityCross');
      horizon.setMap(mapId);
      if (root.PSXMapsRegistry && root.PSXMapsRegistry.buildMap) {
        return root.PSXMapsRegistry.buildMap(mapId, pipe.scene, texFactory, { seed: worldSeed, detail: worldDetail, region: worldRegion, renderer: pipe.renderer });
      }
      return root.ProvingGround.buildTrack(pipe.scene, texFactory);
    }

    let track = buildActiveMap(currentMapId);
    let propsManager = (root.PSXWorldProps && root.PSXWorldProps.createWorldPropsManager)
      ? root.PSXWorldProps.createWorldPropsManager(pipe.scene, texFactory, track)
      : null;
    let hazardsManager = (root.PSXWorldHazards && root.PSXWorldHazards.createWorldHazardsManager)
      ? root.PSXWorldHazards.createWorldHazardsManager(pipe.scene, track, currentMapId)
      : null;
    function attachTrackHazardSampler() {
      if (track && hazardsManager) {
        track.sampleHazardAt = function (x, z) {
          const wCur = weather ? weather.getCurrent() : null;
          const isRaining = !!(
            (weatherCtrl && weatherCtrl.isRainActive()) ||
            (atmosphereMgr && atmosphereMgr.getState && atmosphereMgr.getState().rainActive) ||
            (wCur && wCur.rain)
          );
          return hazardsManager.sampleHazardAt(x, z, isRaining);
        };
      }
    }
    attachTrackHazardSampler();
    const crashCamThermal = (root.PSXCrashCamThermal && root.PSXCrashCamThermal.createCrashCamAndThermal)
      ? root.PSXCrashCamThermal.createCrashCamAndThermal(hudRoot, pipe.scene, pipe.lights)
      : null;
    if (crashCamThermal && typeof crashCamThermal.setOnFootGuard === 'function') {
      crashCamThermal.setOnFootGuard(function () {
        return { active: !!onFoot.state.active, onFoot: !!onFoot.state.active, indoor: !!interior };
      });
    }

    const winchMgr = (root.PSXWinchTether && root.PSXWinchTether.createWinchManager)
      ? root.PSXWinchTether.createWinchManager(pipe.scene)
      : null;
    if (winchMgr && typeof winchMgr.setTrack === 'function') winchMgr.setTrack(track);
    let worldExtrasMgr = (root.PSXWorldExtras && root.PSXWorldExtras.createWorldExtrasManager)
      ? root.PSXWorldExtras.createWorldExtrasManager(pipe.scene, track, currentMapId)
      : null;
    const atmosphereMgr = (root.PSXVolumetricAtmosphere && root.PSXVolumetricAtmosphere.createVolumetricAtmosphere)
      ? root.PSXVolumetricAtmosphere.createVolumetricAtmosphere(pipe.scene, pipe.lights)
      : null;
    const survivalPhotoMgr = (root.PSXSurvivalAndPhoto && root.PSXSurvivalAndPhoto.createSurvivalAndPhotoManager)
      ? root.PSXSurvivalAndPhoto.createSurvivalAndPhotoManager()
      : null;

    // Compact game-native PSX banner for Jump Distance / Survival Wave / Winch / Photo Mode
    const loadingEl = document.createElement('div');
    loadingEl.id = 'psx-loading';
    loadingEl.textContent = getStrings('common').loading || 'LOADING';
    onLangChange(function () {
      loadingEl.textContent = getStrings('common').loading || 'LOADING';
    });
    document.body.appendChild(loadingEl);
    const fadeEl = document.createElement('div');
    fadeEl.id = 'psx-fade';
    document.body.appendChild(fadeEl);
    function showLoading(on) { loadingEl.classList.toggle('on', !!on); }
    function clearFade() {
      if (fadeSafetyTimer !== null) {
        clearTimeout(fadeSafetyTimer);
        fadeSafetyTimer = null;
      }
      fadeEl.style.transition = 'none';
      fadeEl.style.opacity = '0';
      fadeState = interior ? 'INSIDE' : 'IDLE';
    }
    let fadeAnim = null;
    function flashFade() {
      if (fadeSafetyTimer !== null) {
        clearTimeout(fadeSafetyTimer);
        fadeSafetyTimer = null;
      }
      if (fadeAnim && typeof fadeAnim.cancel === 'function') {
        fadeAnim.cancel();
        fadeAnim = null;
      }
      fadeState = 'FADE_IN';
      // PROP-083 / PROP-099: Smooth 220 ms screen fade via Web Animations API (zero forced reflow)
      if (typeof fadeEl.animate === 'function') {
        fadeEl.style.transition = 'none';
        fadeAnim = fadeEl.animate(
          [{ opacity: 1 }, { opacity: 0 }],
          { duration: 220, easing: 'ease-out', fill: 'forwards' }
        );
        fadeAnim.onfinish = function () {
          fadeEl.style.opacity = '0';
          fadeState = interior ? 'INSIDE' : 'IDLE';
        };
      } else {
        fadeEl.style.opacity = '0';
        fadeState = interior ? 'INSIDE' : 'IDLE';
      }
      // PROP-67: 500 ms safety timeout guarantees #psx-fade is never stuck dark
      fadeSafetyTimer = setTimeout(function () {
        fadeSafetyTimer = null;
        if (fadeAnim && typeof fadeAnim.cancel === 'function') { fadeAnim.cancel(); fadeAnim = null; }
        fadeEl.style.transition = 'none';
        fadeEl.style.opacity = '0';
        fadeState = interior ? 'INSIDE' : 'IDLE';
      }, 500);
    }

    // A44 / P84: Diegetic prompt, subtitle, live banner & clock managed by src/core/hud_bridge.js

    let aiFleet = (root.PSXAIFleet && root.PSXAIFleet.createAIFleetManager)
      ? root.PSXAIFleet.createAIFleetManager(pipe.scene, texFactory, debrisManager)
      : null;

    // Parte 3: Police Heat escalation, radio dispatch subtitles & busted release
    let _lastImpactHeatSec = -10;
    let _bustedReleaseTimer = 0;
    let _nearGarageBayPrompt = false;

    // Who the police are after: the player's car, or the player themself once they are on foot
    // (the empty car stays where it is; the units come for the person, not the parked car).
    const _footHeatTarget = { pos: null, vel: null, yaw: 0, spec: { halfWidth: 0.35, halfLength: 0.35 }, onFoot: true, car: null };
    function heatTarget() {
      if (onFoot && onFoot.state && onFoot.state.active && onFoot.state.pos && onFoot.state.vel) {
        _footHeatTarget.pos = onFoot.state.pos;
        _footHeatTarget.vel = onFoot.state.vel;
        _footHeatTarget.yaw = onFoot.state.yaw || 0;
        _footHeatTarget.car = playerSim;
        return _footHeatTarget;
      }
      return playerSim;
    }

    // Officers on foot: when the player is out of the car and a cruiser has stopped near them, the
    // officers get out and run after them (two at three stars or more).
    let _officerDeployed = new WeakSet();
    const _officers = [];
    function deployOfficers(dt) {
      if (!aiFleet || !people || typeof people.spawnOfficer !== 'function') return;
      const hs = typeof aiFleet.getHeatState === 'function' ? aiFleet.getHeatState() : null;
      const wanted = !!(hs && hs.heatLevel > 0);
      for (let i = _officers.length - 1; i >= 0; i--) {
        const o = _officers[i];
        if (!o || o.gone || !o.officer) { _officers.splice(i, 1); continue; }
        if (!wanted) o.officerT = 0; // the chase is over: they head back
      }
      if (!wanted) { _officerDeployed = new WeakSet(); _playerStoppedT = 0; return; }
      if (interior || _officers.length >= 4) return;
      // GTA-style: a suspect who pulls over in the car gets officers walking up to the driver's door,
      // not only cruisers parking around them
      const inCar = !onFoot.state.active;
      if (inCar) {
        if (!playerSim || hypot2(playerSim.vel.x, playerSim.vel.z) > 1.6) { _playerStoppedT = 0; return; }
        _playerStoppedT += dt;
        if (_playerStoppedT < 1.5) return;
      }
      const w = inCar ? playerSim.pos : onFoot.state.pos;
      const sims = aiFleet.getAISims();
      for (let i = 0; i < sims.length; i++) {
        const s = sims[i];
        if (!s || !s.pos || _officerDeployed.has(s) || s.engineSeized) continue;
        if (hypot2(s.vel.x, s.vel.z) > 2.0 || hypot2(s.pos.x - w.x, s.pos.z - w.z) > (inCar ? 25 : 35)) continue;
        _officerDeployed.add(s);
        const n = hs.heatLevel >= 3 ? 2 : 1;
        for (let k = 0; k < n && _officers.length < 4; k++) {
          const o = people.spawnOfficer(s.pos.x, s.pos.z, s.yaw || 0, k === 0 ? 1 : -1);
          if (o) _officers.push(o);
        }
        return; // one cruiser per frame
      }
    }

    function escalateHeat(points, reason, where) {
      if (aiFleet && typeof aiFleet.addHeat === 'function' && playerSim) {
        aiFleet.addHeat(points, reason, heatTarget(), where);
      }
    }

    // A crash or a hit person only raises the wanted level on the spot when a police unit sees it or
    // the player is already wanted; otherwise it is up to a witness calling it in (one star, and the
    // police start from the scene of the crime).
    // A police car that drives into the player is not a new crime by the player.
    function rammedByPolice(p) {
      if (!aiFleet || !p || !playerSim || !aiFleet.getMode) return false;
      const onPatrol = typeof aiFleet.isPatrolling === 'function' && aiFleet.isPatrolling();
      if (aiFleet.getMode() !== 'POLICE' && !onPatrol) return false;
      const sims = aiFleet.getAISims();
      const pSpd = hypot2(playerSim.vel.x, playerSim.vel.z);
      for (let i = 0; i < sims.length; i++) {
        const s = sims[i];
        if (!s || !s.pos) continue;
        if (hypot2(s.pos.x - p.x, s.pos.z - p.z) < 6.5 && hypot2(s.vel.x, s.vel.z) >= pSpd - 1) return true;
      }
      return false;
    }

    // A patrol cruiser in ordinary traffic whose officers can see the player right now, or null.
    function trafficPatrolWitness() {
      if (!traffic || typeof traffic.cars !== 'function' || !aiFleet || typeof aiFleet.patrolCanSee !== 'function' || !playerSim) return null;
      const list = traffic.cars();
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (c.police && aiFleet.patrolCanSee(c.x, c.z, c.yaw, heatTarget(), track)) return c;
      }
      return null;
    }

    // The patrol car leaves traffic and becomes a pursuit unit right where it is.
    function trafficPatrolJoinsChase(id) {
      if (!traffic || typeof traffic.consumeCarById !== 'function' || !aiFleet || typeof aiFleet.addPoliceUnitAt !== 'function') return false;
      const got = traffic.consumeCarById(id);
      if (!got || !got.ok) return false;
      const y = track && track.sampleHeight ? track.sampleHeight(got.x, got.z) + 0.75 : (got.y || 0) + 0.75;
      return !!aiFleet.addPoliceUnitAt({ x: got.x, y: y, z: got.z, yaw: got.yaw, speed: got.speed });
    }

    function escalateIfWitnessedByPolice(points, reason) {
      if (!aiFleet || !playerSim) return;
      const hs = typeof aiFleet.getHeatState === 'function' ? aiFleet.getHeatState() : null;
      // a crash only counts when a cruiser saw it (or has you in sight right now); smashing into
      // things while hiding no longer resets the escape timer or adds stars out of nowhere
      const inSightNow = hs && hs.heatLevel > 0 && hs.seen;
      const seen = inSightNow || (typeof aiFleet.policeCanSee === 'function' && aiFleet.policeCanSee(heatTarget(), track));
      if (seen) { escalateHeat(points, reason); return; }
      // GTA-style: a patrol car driving by saw it. Its officers call it in and come after you.
      const witness = trafficPatrolWitness();
      if (witness) {
        const id = witness.id;
        escalateHeat(points, reason);
        trafficPatrolJoinsChase(id);
      }
    }

    // After a chase, a unit drives back into ordinary traffic as a patrol car.
    function _retireToTraffic(sim) {
      return !!(traffic && traffic.reabsorbPromotedCar(sim, 0xe8edf2, 'sedan', true));
    }

    // While you are wanted, patrol cars in traffic close by join the chase (one per frame, and not
    // more than the wanted level calls for plus two).
    function pullNearbyPatrolsIntoChase() {
      if (!aiFleet || !traffic || !playerSim || typeof traffic.cars !== 'function') return;
      const hs = typeof aiFleet.getHeatState === 'function' ? aiFleet.getHeatState() : null;
      if (!hs || hs.heatLevel <= 0 || aiFleet.getCount() >= hs.heatLevel + 2) return;
      const list = traffic.cars();
      const tp = heatTarget().pos;
      for (let i = 0; i < list.length; i++) {
        const c = list[i];
        if (!c.police || hypot2(c.x - tp.x, c.z - tp.z) > 140) continue;
        trafficPatrolJoinsChase(c.id);
        return;
      }
    }

    function handlePoliceDispatchEvent(rawEv) {
      if (!rawEv) return;
      const evStr = String(rawEv);
      const colonIdx = evStr.indexOf(':');
      const baseEv = colonIdx >= 0 ? evStr.slice(0, colonIdx) : evStr;
      let msg = '';
      if (baseEv === 'heat_level_1') msg = t('police.heat1') || 'DISPATCH: SUSPECT SPOTTED — UNIT RESPONDING';
      else if (baseEv === 'heat_level_2') msg = t('police.heat2') || 'DISPATCH: ACTIVE PURSUIT — INTERCEPTORS DEPLOYED';
      else if (baseEv === 'heat_level_3') msg = t('police.heat3') || 'DISPATCH: HEAT 3 — ROADBLOCKS AUTHORIZED';
      else if (baseEv === 'heat_level_4') msg = t('police.heat4') || 'DISPATCH: HEAT 4 — SPIKE STRIPS & HEAVY UNITS';
      else if (baseEv === 'heat_level_5') msg = t('police.heat5') || 'DISPATCH: HEAT 5 — ALL UNITS! MAXIMUM FORCE!';
      else if (baseEv === 'roadblock_ahead') msg = t('police.roadblock') || 'DISPATCH: ROADBLOCK DEPLOYED AHEAD';
      else if (baseEv === 'spike_hit') msg = t('police.spikeStripHit') || 'TIRE PUNCTURED — SPIKE STRIP HIT!';
      else if (baseEv === 'evaded') msg = t('police.escaped') || 'PURSUIT EVADED — HEAT CLEARED';
      else if (baseEv === 'heat_cleared') msg = t('garage.heatCleared') || t('police.escaped') || 'HEAT CLEARED';
      else if (baseEv === 'heat_cooled') msg = t('police.evadingSub') || 'OUT OF SIGHT — STAY LOW TO ESCAPE';
      else if (baseEv === 'spotted') msg = t('police.spotted') || 'DISPATCH: SUSPECT SPOTTED — ALL UNITS CLOSE IN';
      else if (baseEv === 'busted') {
        msg = onFoot.state.active
          ? (t('police.bustedFootSub') || 'BUSTED — YOU WERE ARRESTED')
          : (t('police.bustedSub') || 'BUSTED — VEHICLE IMPOUNDED');
        if (aiFleet && typeof aiFleet.clearHeat === 'function') aiFleet.clearHeat();
        _bustedReleaseTimer = 1.4;
      }
      if (msg) showSubtitle(msg, 3.4, true);
    }

    // Parte 3: Functional Walk-In & Drive-Up Garage Tuning Overlay (#psx-garage-menu)
    let garageMenuOpen = false;
    let _lastGarageCashShown = -1;
    const garageMenuEl = document.createElement('div');
    garageMenuEl.id = 'psx-garage-menu';
    garageMenuEl.setAttribute('role', 'dialog');
    garageMenuEl.setAttribute('aria-modal', 'false');

    const gmHeader = document.createElement('div');
    gmHeader.className = 'gm-header';
    const gmTitleEl = document.createElement('div');
    gmTitleEl.className = 'gm-title';
    const gmCashEl = document.createElement('div');
    gmCashEl.className = 'gm-cash';
    const gmCloseBtn = document.createElement('button');
    gmCloseBtn.type = 'button';
    gmCloseBtn.className = 'gm-close';
    gmCloseBtn.addEventListener('click', function () { closeGarageMenu(); });
    gmHeader.appendChild(gmTitleEl);
    gmHeader.appendChild(gmCashEl);
    gmHeader.appendChild(gmCloseBtn);

    const gmListEl = document.createElement('div');
    gmListEl.className = 'gm-list';
    const gmButtons = [];
    for (let gi = 0; gi < GARAGE_SERVICES.length; gi++) {
      const svc = GARAGE_SERVICES[gi];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'gm-btn';
      btn.dataset.serviceId = svc.id;

      const keySpan = document.createElement('span');
      keySpan.className = 'gm-key';
      keySpan.textContent = '[' + svc.key + ']';

      const mainSpan = document.createElement('span');
      mainSpan.className = 'gm-main';
      const labelSpan = document.createElement('span');
      labelSpan.className = 'gm-label';
      const descSpan = document.createElement('span');
      descSpan.className = 'gm-desc';
      mainSpan.appendChild(labelSpan);
      mainSpan.appendChild(descSpan);

      const metaSpan = document.createElement('span');
      metaSpan.className = 'gm-meta';
      const costSpan = document.createElement('span');
      costSpan.className = 'gm-cost';
      const stageSpan = document.createElement('span');
      stageSpan.className = 'gm-stage';
      metaSpan.appendChild(costSpan);
      metaSpan.appendChild(stageSpan);

      btn.appendChild(keySpan);
      btn.appendChild(mainSpan);
      btn.appendChild(metaSpan);
      btn.addEventListener('click', function () {
        runGarageService(svc.id);
      });
      gmListEl.appendChild(btn);
      gmButtons.push({ svc: svc, btn: btn, labelEl: labelSpan, descEl: descSpan, costEl: costSpan, stageEl: stageSpan });
    }

    const gmStatusEl = document.createElement('div');
    gmStatusEl.className = 'gm-status';
    const gmFooterEl = document.createElement('div');
    gmFooterEl.className = 'gm-footer';

    garageMenuEl.appendChild(gmHeader);
    garageMenuEl.appendChild(gmListEl);
    garageMenuEl.appendChild(gmStatusEl);
    garageMenuEl.appendChild(gmFooterEl);
    hudRoot.appendChild(garageMenuEl);

    function refreshGarageMenu(statusMsg, isErr) {
      const cashVal = playerEconomy && typeof playerEconomy.cash === 'number' ? Math.round(playerEconomy.cash) : 0;
      _lastGarageCashShown = cashVal;
      gmTitleEl.textContent = t('garage.title') || 'PSX GARAGE & TUNING';
      gmCashEl.textContent = (t('garage.cash') || 'CASH') + ' $' + cashVal;
      gmCloseBtn.textContent = t('garage.closeBtn') || '[ESC] CLOSE';
      gmFooterEl.textContent = t('garage.closeHint') || '[1-5] SELECT  |  [ESC] CLOSE';

      const upgrades = (playerSim && playerSim.garageUpgrades) ? playerSim.garageUpgrades : null;
      const stgLbl = t('garage.stageLabel') || 'STG';
      const maxLbl = t('garage.maxStage') || 'MAX STAGE';
      for (let i = 0; i < gmButtons.length; i++) {
        const entry = gmButtons[i];
        const svc = entry.svc;
        const curStage = (upgrades && typeof upgrades[svc.id] === 'number') ? upgrades[svc.id] : 0;
        const isMaxed = svc.maxStage > 0 && curStage >= svc.maxStage;
        const cantAfford = !isMaxed && cashVal < svc.cost;
        entry.labelEl.textContent = t('garage.' + svc.labelKey) || svc.id.toUpperCase();
        entry.descEl.textContent = t('garage.' + svc.descKey) || '';
        entry.costEl.textContent = isMaxed ? maxLbl : ('$' + svc.cost);
        entry.stageEl.textContent = svc.maxStage > 0 ? (stgLbl + ' ' + curStage + '/' + svc.maxStage) : '';
        entry.btn.classList.toggle('gm-maxed', isMaxed);
        entry.btn.classList.toggle('gm-cant-afford', cantAfford);
      }
      if (typeof statusMsg === 'string') {
        gmStatusEl.textContent = statusMsg;
        gmStatusEl.classList.toggle('gm-err', Boolean(isErr));
      }
    }

    function openGarageMenu(initialStatus) {
      garageMenuOpen = true;
      garageMenuEl.classList.add('gm-open');
      refreshGarageMenu(typeof initialStatus === 'string' ? initialStatus : '', false);
    }

    function closeGarageMenu() {
      if (!garageMenuOpen) return;
      garageMenuOpen = false;
      garageMenuEl.classList.remove('gm-open');
    }

    function runGarageService(serviceId) {
      unlockAudio();
      const res = applyGarageService(serviceId, playerSim, playerEconomy, aiFleet, audio);
      if (res && res.ok) {
        if (res.paintHex != null) {
          playerPaintHex = res.paintHex;
          if (playerVis && typeof playerVis.setPaintColor === 'function') {
            playerVis.setPaintColor(res.paintHex);
          }
        }
        if (res.serviceId === 'repair' && playerVis && typeof playerVis.resetDeformation === 'function') {
          playerVis.resetDeformation();
        }
      }
      refreshGarageMenu((res && res.message) ? res.message : '', !(res && res.ok));
      if (res && res.message) {
        showSubtitle(res.message, 2.8, !(res && res.ok));
      }
      return res;
    }

    onLangChange(function () {
      refreshGarageMenu();
    });

    const cockpit = (root.PSXCockpitView && root.PSXCockpitView.createCockpitOverlay)
      ? root.PSXCockpitView.createCockpitOverlay(hudRoot)
      : null;
    if (cockpit && typeof cockpit.setRenderContext === 'function') {
      cockpit.setRenderContext({ renderer: pipe.renderer, scene: pipe.scene, camera: pipe.camera });
    }

    const weather = (root.PSXSandboxWeather && root.PSXSandboxWeather.createWeatherSystem)
      ? root.PSXSandboxWeather.createWeatherSystem(pipe.scene, pipe.lights, hudRoot)
      : null;

    function syncViewportSize() {
      const vw = window.innerWidth || 640;
      const vh = window.innerHeight || 360;
      hudBridge.syncViewport(vw, vh);
      if (pipe && typeof pipe.syncViewportAspect === 'function') {
        pipe.syncViewportAspect(vw, vh, 360);
      }
      if (cockpit && typeof cockpit.resize === 'function') {
        cockpit.resize(vw, vh);
      }
    }
    syncViewportSize();
    window.addEventListener('resize', syncViewportSize, { passive: true });

    let playerVis = null;
    let playerSim = null;
    refreshGarageMenu('', false);

    // Parte 4: Shop & Consumable Inventory Overlay (#psx-shop-menu) + Quick-Use [Q]
    let shopMenuOpen = false;
    let _lastShopCashShown = -1;
    let _lastShopInvCount = -1;
    const shopMenuEl = document.createElement('div');
    shopMenuEl.id = 'psx-shop-menu';
    shopMenuEl.setAttribute('role', 'dialog');
    shopMenuEl.setAttribute('aria-modal', 'false');

    const smHeader = document.createElement('div');
    smHeader.className = 'sm-header';
    const smTitleEl = document.createElement('div');
    smTitleEl.className = 'sm-title';
    const smCashEl = document.createElement('div');
    smCashEl.className = 'sm-cash';
    const smCloseBtn = document.createElement('button');
    smCloseBtn.type = 'button';
    smCloseBtn.className = 'sm-close';
    smCloseBtn.addEventListener('click', function () { closeShopMenu(); });
    smHeader.appendChild(smTitleEl);
    smHeader.appendChild(smCashEl);
    smHeader.appendChild(smCloseBtn);

    const smBody = document.createElement('div');
    smBody.className = 'sm-body';

    const smBuySection = document.createElement('div');
    smBuySection.className = 'sm-section';
    const smBuyTitleEl = document.createElement('div');
    smBuyTitleEl.className = 'sm-sec-title';
    const smBuyListEl = document.createElement('div');
    smBuyListEl.className = 'sm-list';
    const smBuyButtons = [];
    for (let si = 0; si < SHOP_CATALOG.length; si++) {
      const item = SHOP_CATALOG[si];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sm-btn';
      btn.dataset.itemId = item.id;

      const keySpan = document.createElement('span');
      keySpan.className = 'sm-key';
      keySpan.textContent = '[' + (si + 1) + ']';

      const mainSpan = document.createElement('span');
      mainSpan.className = 'sm-main';
      const labelSpan = document.createElement('span');
      labelSpan.className = 'sm-label';
      const descSpan = document.createElement('span');
      descSpan.className = 'sm-desc';
      mainSpan.appendChild(labelSpan);
      mainSpan.appendChild(descSpan);

      const metaSpan = document.createElement('span');
      metaSpan.className = 'sm-meta';
      const costSpan = document.createElement('span');
      costSpan.className = 'sm-cost';
      const qtySpan = document.createElement('span');
      qtySpan.className = 'sm-qty';
      metaSpan.appendChild(costSpan);
      metaSpan.appendChild(qtySpan);

      btn.appendChild(keySpan);
      btn.appendChild(mainSpan);
      btn.appendChild(metaSpan);
      btn.addEventListener('click', function () {
        buyShopItem(item.id);
      });
      smBuyListEl.appendChild(btn);
      smBuyButtons.push({ item: item, btn: btn, labelEl: labelSpan, descEl: descSpan, costEl: costSpan, qtyEl: qtySpan });
    }
    smBuySection.appendChild(smBuyTitleEl);
    smBuySection.appendChild(smBuyListEl);

    const smInvSection = document.createElement('div');
    smInvSection.className = 'sm-section';
    const smInvTitleEl = document.createElement('div');
    smInvTitleEl.className = 'sm-sec-title';
    const smInvListEl = document.createElement('div');
    smInvListEl.className = 'sm-list';
    smInvSection.appendChild(smInvTitleEl);
    smInvSection.appendChild(smInvListEl);

    smBody.appendChild(smBuySection);
    smBody.appendChild(smInvSection);

    const smStatusEl = document.createElement('div');
    smStatusEl.className = 'sm-status';
    const smFooterEl = document.createElement('div');
    smFooterEl.className = 'sm-footer';

    shopMenuEl.appendChild(smHeader);
    shopMenuEl.appendChild(smBody);
    shopMenuEl.appendChild(smStatusEl);
    shopMenuEl.appendChild(smFooterEl);
    hudRoot.appendChild(shopMenuEl);

    function getOwnedQty(itemId) {
      if (!playerEconomy || !Array.isArray(playerEconomy.items)) return 0;
      for (let i = 0; i < playerEconomy.items.length; i++) {
        if (playerEconomy.items[i] && playerEconomy.items[i].id === itemId) {
          return playerEconomy.items[i].qty || 1;
        }
      }
      return 0;
    }

    function refreshShopMenu(statusMsg, isErr) {
      const cashVal = playerEconomy && typeof playerEconomy.cash === 'number' ? Math.round(playerEconomy.cash) : 0;
      const items = (playerEconomy && Array.isArray(playerEconomy.items)) ? playerEconomy.items : [];
      _lastShopCashShown = cashVal;
      _lastShopInvCount = items.length;

      smTitleEl.textContent = t('shop.title') || 'CORNER SHOP & INVENTORY';
      smCashEl.textContent = (t('shop.cash') || 'CASH') + ' $' + cashVal;
      smCloseBtn.textContent = t('shop.closeBtn') || '[ESC] CLOSE';
      smBuyTitleEl.textContent = t('shop.buyHeader') || 'BUY ITEMS';
      smInvTitleEl.textContent = t('shop.inventoryHeader') || 'MY INVENTORY';
      smFooterEl.textContent = t('shop.closeHint') || '[1-6] BUY  |  [Q] USE  |  [ESC] CLOSE';

      for (let i = 0; i < smBuyButtons.length; i++) {
        const entry = smBuyButtons[i];
        const it = entry.item;
        const owned = getOwnedQty(it.id);
        const cantAfford = cashVal < (it.price || 0);
        entry.labelEl.textContent = t('shop.' + it.id) || it.name || it.id.toUpperCase();
        entry.descEl.textContent = t('shop.' + it.id + 'Desc') || (it.effect ? String(it.effect).toUpperCase() : '');
        entry.costEl.textContent = '$' + (it.price || 0);
        entry.qtyEl.textContent = owned > 0 ? ('x' + owned) : '';
        entry.btn.classList.toggle('sm-cant-afford', cantAfford);
      }

      smInvListEl.textContent = '';
      if (items.length === 0) {
        const emptyEl = document.createElement('div');
        emptyEl.className = 'sm-empty';
        emptyEl.textContent = t('shop.empty') || 'INVENTORY EMPTY';
        smInvListEl.appendChild(emptyEl);
      } else {
        const useLbl = t('shop.quickUse') || '[Q] USE';
        for (let i = 0; i < items.length; i++) {
          const ownedItem = items[i];
          if (!ownedItem) continue;
          const slotIdx = i;
          const rowBtn = document.createElement('button');
          rowBtn.type = 'button';
          rowBtn.className = 'sm-item';

          const mainSpan = document.createElement('span');
          mainSpan.className = 'sm-main';
          const lblSpan = document.createElement('span');
          lblSpan.className = 'sm-label';
          lblSpan.textContent = t('shop.' + ownedItem.id) || ownedItem.name || ownedItem.id.toUpperCase();
          const descSpan = document.createElement('span');
          descSpan.className = 'sm-desc';
          descSpan.textContent = t('shop.' + ownedItem.id + 'Desc') || '';
          mainSpan.appendChild(lblSpan);
          mainSpan.appendChild(descSpan);

          const metaSpan = document.createElement('span');
          metaSpan.className = 'sm-meta';
          const cntSpan = document.createElement('span');
          cntSpan.className = 'sm-count';
          cntSpan.textContent = 'x' + (ownedItem.qty || 1);
          const useTag = document.createElement('span');
          useTag.className = 'sm-use-btn';
          useTag.textContent = slotIdx === 0 ? useLbl : (useLbl.replace('[Q] ', '') || 'USE');
          metaSpan.appendChild(cntSpan);
          metaSpan.appendChild(useTag);

          rowBtn.appendChild(mainSpan);
          rowBtn.appendChild(metaSpan);
          rowBtn.addEventListener('click', function () {
            useInventorySlot(slotIdx);
          });
          smInvListEl.appendChild(rowBtn);
        }
      }

      if (typeof statusMsg === 'string') {
        smStatusEl.textContent = statusMsg;
        smStatusEl.classList.toggle('sm-err', Boolean(isErr));
      }
    }

    function openShopMenu(shopKind) {
      if (garageMenuOpen) closeGarageMenu();
      shopMenuOpen = true;
      shopMenuEl.classList.add('sm-open');
      refreshShopMenu('', false);
    }

    function closeShopMenu() {
      if (!shopMenuOpen) return;
      shopMenuOpen = false;
      shopMenuEl.classList.remove('sm-open');
    }

    function buyShopItem(itemId) {
      unlockAudio();
      const res = playerEconomy.buyItem(itemId);
      let msg = '';
      let isErr = false;
      if (res && res.ok) {
        const localizedName = t('shop.' + itemId) || (res.item && res.item.name) || itemId.toUpperCase();
        msg = (t('shop.bought') || 'ITEM PURCHASED') + ': ' + localizedName;
        if (audio && typeof audio.playAlertCue === 'function') audio.playAlertCue('ui_click');
        else if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      } else {
        isErr = true;
        if (res && res.reason === 'INSUFFICIENT_FUNDS') {
          msg = (t('shop.noCash') || 'INSUFFICIENT FUNDS') + (res.needed ? (' ($' + res.needed + ')') : '');
        } else if (res && res.reason === 'INVENTORY_FULL') {
          msg = 'INVENTORY FULL (' + playerEconomy.items.length + '/' + playerEconomy.maxSlots + ')';
        } else {
          msg = t('shop.noCash') || 'CANNOT BUY ITEM';
        }
      }
      refreshShopMenu(msg, isErr);
      if (msg) showSubtitle(msg, 2.5, isErr);
      return res;
    }

    function useInventorySlot(slotIdx) {
      unlockAudio();
      const res = playerEconomy.useItem(slotIdx, { onFoot: onFoot, playerSim: playerSim, heatCtrl: aiFleet, audio: audio });
      let msg = '';
      let isErr = false;
      if (res && res.ok) {
        if (res.itemId === 'paint_can' && playerSim && playerSim.paintHex != null) {
          playerPaintHex = playerSim.paintHex;
          if (playerVis && typeof playerVis.setPaintColor === 'function') {
            playerVis.setPaintColor(playerSim.paintHex);
          }
        }
        if (res.itemId === 'repair_kit' && playerVis && typeof playerVis.resetDeformation === 'function') {
          playerVis.resetDeformation();
        }
        const locName = t('shop.' + res.itemId) || res.name || 'ITEM';
        msg = (t('shop.used') || 'ITEM USED') + ': ' + locName;
      } else {
        isErr = true;
        msg = (res && res.reason === 'EMPTY_SLOT')
          ? (t('shop.empty') || 'INVENTORY EMPTY')
          : ((res && res.message) || t('shop.empty') || 'INVENTORY EMPTY');
      }
      if (shopMenuOpen) refreshShopMenu(msg, isErr);
      if (msg) showSubtitle(msg, 2.6, isErr);
      return res;
    }

    function useQuickItem() {
      return useInventorySlot(0);
    }

    onLangChange(function () {
      refreshShopMenu();
    });
    refreshShopMenu('', false);

    // Parte 4: Single Reused 3D PSX Checkpoint Beacon Pillar (zero per-frame alloc)
    const contractBeaconGroup = new THREE.Group();
    contractBeaconGroup.visible = false;
    const contractBeaconOuterGeo = new THREE.CylinderGeometry(1.15, 1.85, 42, 12, 1, true);
    const contractBeaconOuterMat = new THREE.MeshBasicMaterial({
      color: 0x48f0ff,
      transparent: true,
      opacity: 0.28,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const contractBeaconOuterMesh = new THREE.Mesh(contractBeaconOuterGeo, contractBeaconOuterMat);
    contractBeaconOuterMesh.position.y = 21;
    contractBeaconGroup.add(contractBeaconOuterMesh);

    const contractBeaconInnerGeo = new THREE.CylinderGeometry(0.45, 0.75, 40, 10, 1, true);
    const contractBeaconInnerMat = new THREE.MeshBasicMaterial({
      color: 0xf5b832,
      transparent: true,
      opacity: 0.36,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending
    });
    const contractBeaconInnerMesh = new THREE.Mesh(contractBeaconInnerGeo, contractBeaconInnerMat);
    contractBeaconInnerMesh.position.y = 20;
    contractBeaconGroup.add(contractBeaconInnerMesh);

    const contractBeaconRingGeo = new THREE.RingGeometry(2.6, 3.8, 20);
    const contractBeaconRingMat = new THREE.MeshBasicMaterial({
      color: 0xf5b832,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false
    });
    const contractBeaconRing = new THREE.Mesh(contractBeaconRingGeo, contractBeaconRingMat);
    contractBeaconRing.rotation.x = -Math.PI * 0.5;
    contractBeaconRing.position.y = 0.18;
    contractBeaconGroup.add(contractBeaconRing);
    pipe.scene.add(contractBeaconGroup);

    function disposeContractBeacon() {
      if (pipe && pipe.scene) pipe.scene.remove(contractBeaconGroup);
      contractBeaconOuterGeo.dispose();
      contractBeaconOuterMat.dispose();
      contractBeaconInnerGeo.dispose();
      contractBeaconInnerMat.dispose();
      contractBeaconRingGeo.dispose();
      contractBeaconRingMat.dispose();
    }

    function startContractWithDestination(contract) {
      if (!contract) return { ok: false, reason: 'INVALID_CONTRACT' };
      const fx = (onFoot && onFoot.state.active) ? onFoot.state.pos.x : (playerSim && playerSim.pos ? playerSim.pos.x : 0);
      const fz = (onFoot && onFoot.state.active) ? onFoot.state.pos.z : (playerSim && playerSim.pos ? playerSim.pos.z : 0);
      const fyaw = (onFoot && onFoot.state.active) ? onFoot.state.yaw : (playerSim ? playerSim.yaw : 0);
      const desiredDist = (typeof contract.targetDist === 'number' && contract.targetDist >= 110) ? contract.targetDist : 260;

      let bestDoor = null;
      let bestErr = Infinity;
      let bestDist = desiredDist;
      if (track && typeof track.doorsNear === 'function') {
        const candidates = track.doorsNear(fx, fz, 550);
        if (candidates && candidates.length) {
          for (let i = 0; i < candidates.length; i++) {
            const d = candidates[i];
            if (!d || typeof d.x !== 'number' || typeof d.z !== 'number') continue;
            const dist = hypot2(d.x - fx, d.z - fz);
            if (dist < 110) continue;
            const err = Math.abs(dist - desiredDist);
            if (err < bestErr) {
              bestErr = err;
              bestDoor = d;
              bestDist = dist;
            }
          }
        }
      }

      let targetX, targetZ, targetLabel;
      if (bestDoor) {
        targetX = bestDoor.x;
        targetZ = bestDoor.z;
        targetLabel = (bestDoor.shop && bestDoor.shop.name) || bestDoor.label || (bestDoor.use ? String(bestDoor.use).toUpperCase() : 'DROP ZONE');
      } else {
        const ang = fyaw || 0;
        targetX = fx - Math.sin(ang) * desiredDist;
        targetZ = fz - Math.cos(ang) * desiredDist;
        targetLabel = 'DROP ZONE';
      }
      const timeLimitSec = Math.max(75, Math.min(240, Math.round(bestDist * 0.45 + 45)));
      const res = playerEconomy.acceptContract(contract, {
        targetX: targetX,
        targetZ: targetZ,
        targetLabel: targetLabel,
        timeLimitSec: timeLimitSec
      });
      if (res && res.ok && res.contract) {
        const cTitle = (res.contract.kind && t('contract.' + res.contract.kind)) || res.contract.title || 'CONTRACT';
        showSubtitle((t('contract.accepted') || 'CONTRACT ACCEPTED') + ': ' + cTitle + ' (+$' + (res.contract.reward || 0) + ')', 3.4, false);
      }
      return res;
    }
    let sandboxDrawer = null;

    function applyAllTuning() {
      const wPreset = weather ? weather.getCurrent() : null;
      const effGrip = tuning.gripScale * (wPreset ? wPreset.gripScale : 1.0);
      const eff = {
        gravityScale: tuning.gravityScale,
        powerScale: tuning.powerScale,
        damageScale: tuning.damageScale,
        gripScale: effGrip,
        steerAssist: tuning.steerAssist,
        absEnabled: tuning.absEnabled,
        transmissionMode: tuning.transmissionMode,
        rideHeightScale: tuning.rideHeightScale,
        tireCompound: tuning.tireCompound,
        engineSwap: tuning.engineSwap || 'stock',
        bullbar: !!tuning.bullbar,
        rollcage: !!tuning.rollcage,
        spoiler: !!tuning.spoiler,
        weatherGripScale: (atmosphereMgr && atmosphereMgr.getState().rainActive) ? 0.76 : 1.0
      };
      if (playerSim && playerSim.setTuning) playerSim.setTuning(eff);
      if (aiFleet && aiFleet.setTuning) aiFleet.setTuning(eff);
      if (debrisManager && debrisManager.setGravityScale) debrisManager.setGravityScale(tuning.gravityScale);
    }

    function syncDrawer() {
      if (!sandboxDrawer) return;
      sandboxDrawer.syncState({
        mapId: currentMapId,
        mapViewAvailable: Boolean(minimap),
        worldSeed: worldSeed,
        specKey: playerSpecKey,
        weatherId: weatherCtrl ? weatherCtrl.getTimeId() : currentWeatherId,
        rainActive: weatherCtrl ? weatherCtrl.isRainActive() : false,
        aiCount: aiFleet ? aiFleet.getCount() : 0,
        aiMode: aiFleet ? aiFleet.getMode() : 'IDLE',
        gravityScale: tuning.gravityScale,
        powerScale: tuning.powerScale,
        damageScale: tuning.damageScale,
        steerAssist: tuning.steerAssist,
        absEnabled: tuning.absEnabled,
        transmissionMode: tuning.transmissionMode,
        paintColor: playerPaintHex,
        rideHeightScale: tuning.rideHeightScale,
        tireCompound: tuning.tireCompound,
        engineSwap: tuning.engineSwap || 'stock',
        crashCamEnabled: crashCamEnabled,
        thermalVisionEnabled: thermalVisionEnabled
      });
    }

    function spawnPlayer(specKey, keepPos) {
      const validKey = root.VehicleModels.VEHICLE_SPECS[specKey] ? specKey : 'sedan90';
      const baseSpawn = (track && track.spawns && track.spawns.player)
        ? track.spawns.player
        : { x: 0, y: 0.85, z: 45, yaw: 0 };
      const sampleX = (keepPos && playerSim && playerSim.pos) ? playerSim.pos.x : baseSpawn.x;
      const sampleZ = (keepPos && playerSim && playerSim.pos) ? playerSim.pos.z : baseSpawn.z;
      const groundInfo = (track && track.getGroundInfo) ? track.getGroundInfo(sampleX, sampleZ) : null;
      const groundH = (groundInfo && Number.isFinite(groundInfo.height))
        ? groundInfo.height
        : ((track && track.sampleHeight) ? track.sampleHeight(sampleX, sampleZ) : 0);
      const prevSpawn = (keepPos && playerSim)
        ? { x: playerSim.pos.x, y: Math.max(groundH + 0.85, playerSim.pos.y + 0.15), z: playerSim.pos.z, yaw: playerSim.yaw }
        : { x: baseSpawn.x, y: Math.max(baseSpawn.y || 0.85, groundH + 0.85), z: baseSpawn.z, yaw: baseSpawn.yaw || 0 };

      if (playerVis && playerVis.root) {
        pipe.scene.remove(playerVis.root);
        if (cockpit && typeof cockpit.bindVisuals === 'function') cockpit.bindVisuals(null);
        if (typeof playerVis.dispose === 'function') {
          playerVis.dispose();
        } else {
          const disposedGeos = new Set();
          playerVis.root.traverse(function (obj) {
            if (obj.geometry && !disposedGeos.has(obj.geometry) && typeof obj.geometry.dispose === 'function') {
              disposedGeos.add(obj.geometry);
              obj.geometry.dispose();
            }
          });
        }
      }
      if (playerSim) {
        debrisManager.clearForVehicle(playerSim);
      }

      playerSpecKey = validKey;
      playerVis = root.VehicleModels.buildVehicleVisuals(validKey, texFactory, { enableSpotlights: true });
      if (playerVis.setCastShadow) playerVis.setCastShadow(true);
      playerVis.setXRay(xrayEnabled);
      if (playerVis.setHeadlights) playerVis.setHeadlights(headlightsOn);
      if (playerPaintHex !== null && playerVis.setPaintColor) playerVis.setPaintColor(playerPaintHex);
      if (playerVis.setThermalVision) playerVis.setThermalVision(thermalVisionEnabled);
      pipe.scene.add(playerVis.root);

      playerSim = new root.VehiclePhysics.VehicleSim(validKey, {
        spec: root.VehicleModels.VEHICLE_SPECS[validKey],
        visuals: playerVis,
        debrisManager: debrisManager,
        spawn: prevSpawn
      });
      if (audio && audio.setEngineProfile) audio.setEngineProfile(validKey);
      applyAllTuning();
      syncDrawer();
    }

    // open map: AI spawn points follow the player, so re-center them right before AI cars are placed
    function freshSpawns(t) {
      if (t && t.refreshSpawns && playerSim) t.refreshSpawns(playerSim.pos.x, playerSim.pos.z);
      return t;
    }

    function releasePromoted(entry) {
      pipe.scene.remove(entry.vis.root);
      if (typeof entry.vis.dispose === 'function') {
        entry.vis.dispose();
      } else {
        entry.vis.root.traverse(function (o) { if (o.geometry) o.geometry.dispose(); });
      }
      debrisManager.clearForVehicle(entry.sim);
    }

    // a traffic car was touched: swap it for a real physics car moving at its speed
    function buildTrafficModel(specKey) {
      const VM = root.VehicleModels;
      const vis = VM.buildVehicleVisuals(VM.VEHICLE_SPECS[specKey] ? specKey : 'sedan90', texFactory, { isTraffic: true });
      if (vis.setHeadlights) vis.setHeadlights(headlightsOn);
      return vis;
    }

    function promoteTraffic(car) {
      // A21: If player just possessed this ambient traffic car, consume it cleanly without spawning a duplicate
      if (_claimedTrafficPose && simClockSec < _claimedTrafficPose.expires) {
        if (hypot2(car.x - _claimedTrafficPose.x, car.z - _claimedTrafficPose.z) < 4.5) {
          _claimedTrafficPose = null;
          return true;
        }
      }
      // A13: Reject glancing low-speed distant impacts so STOPPED_HAZARD/FLEE_PANIC/REJOIN_TRAFFIC stay reachable
      const focusX = playerSim && playerSim.pos ? playerSim.pos.x : car.x;
      const focusZ = playerSim && playerSim.pos ? playerSim.pos.z : car.z;
      const dist = hypot2(car.x - focusX, car.z - focusZ);
      const impactSpeed = typeof car.impactSeverity === 'number' ? car.impactSeverity * 18.0 : (car.speed || 0);
      if (impactSpeed < 6.5 && dist > 45) return false;
      // ramming a patrol car is a crime the officers inside saw: they come straight after you
      if (car.police && dist < 16 && impactSpeed >= 3.0 && aiFleet && typeof aiFleet.addPoliceUnitAt === 'function') {
        _lastImpactHeatSec = simClockSec;
        escalateHeat(70, 'assault_officer');
        const y0 = track.sampleHeight(car.x, car.z) + 0.75;
        if (aiFleet.addPoliceUnitAt({ x: car.x, y: y0, z: car.z, yaw: car.yaw, speed: car.speed })) return true;
      }
      if (impactSpeed >= 10.0 && dist < 14 && (simClockSec - _lastImpactHeatSec) > 2.5) {
        _lastImpactHeatSec = simClockSec;
        escalateIfWitnessedByPolice(55, 'traffic_impact');
      }
      const VM = root.VehicleModels, VP = root.VehiclePhysics;
      const specKey = VM.VEHICLE_SPECS[car.specKey] ? car.specKey : 'sedan90';
      if (promoted.length >= PROMOTED_MAX) {
        const refX = pipe && pipe.camera ? pipe.camera.position.x : (playerSim ? playerSim.pos.x : car.x);
        const refZ = pipe && pipe.camera ? pipe.camera.position.z : (playerSim ? playerSim.pos.z : car.z);
        let farIdx = 0, farD2 = -1;
        for (let i = 0; i < promoted.length; i++) {
          const ps = promoted[i].sim;
          const dx = ps.pos.x - refX, dz = ps.pos.z - refZ;
          const d2 = dx * dx + dz * dz;
          if (d2 > farD2) { farD2 = d2; farIdx = i; }
        }
        releasePromoted(promoted.splice(farIdx, 1)[0]);
      }
      const vis = VM.buildVehicleVisuals(specKey, texFactory, {});
      if (vis.setPaintColor) vis.setPaintColor(car.color);
      if (car.police && vis.setPoliceMode) vis.setPoliceMode(true, true);
      if (vis.setXRay) vis.setXRay(xrayEnabled);
      if (vis.setHeadlights) vis.setHeadlights(headlightsOn);
      const isFlirActive = Boolean(thermalVisionEnabled || (crashCamThermal && crashCamThermal.isThermalActive && crashCamThermal.isThermalActive()));
      if (isFlirActive) {
        if (crashCamThermal && typeof crashCamThermal.applyThermalToObject === 'function') {
          crashCamThermal.applyThermalToObject(vis, 0.78, true);
        } else if (vis.setThermalVision) {
          vis.setThermalVision(true);
        }
      }
      pipe.scene.add(vis.root);
      const y = track.sampleHeight(car.x, car.z) + 0.75;
      const sim = new VP.VehicleSim(specKey, { spec: VM.VEHICLE_SPECS[specKey], visuals: vis, debrisManager: debrisManager, spawn: { x: car.x, y: y, z: car.z, yaw: car.yaw }, isTarget: true });
      sim.pitch = car.pitch || 0;
      sim.roll = car.roll || 0;
      sim.vel.x = -Math.sin(car.yaw) * car.speed;
      sim.vel.z = -Math.cos(car.yaw) * car.speed;
      vis.root.position.set(sim.pos.x, sim.pos.y, sim.pos.z);
      vis.root.rotation.set(sim.pitch, sim.yaw, sim.roll, 'YXZ');
      // A real knock from the player (close by, not a scrape) makes the driver get out once the car stops
      const hitByPlayer = dist < 16 && impactSpeed >= 3.0;
      promoted.push({ sim: sim, vis: vis, color: car.color, idleSec: 0, recoverMode: false, stuckSec: 0, reverseSec: 0, roadDirSign: 0, hitByPlayer: hitByPlayer, impact: impactSpeed, settleSec: 0, driverOut: false });
      return true;
    }

    // R12: taking another car leaves the one the player came in parked where it stood (as in GTA)
    // instead of it vanishing. It becomes an ordinary parked physics car nobody is in; the player
    // can walk back and take it again.
    function leaveOldCarBehind() {
      if (!playerSim || !playerSim.pos || !track || playerSim.exploded) return false;
      const w = onFoot.state;
      if (!w.active || hypot2(playerSim.pos.x - w.pos.x, playerSim.pos.z - w.pos.z) > 80) return false;
      const VM = root.VehicleModels, VP = root.VehiclePhysics;
      const specKey = VM.VEHICLE_SPECS[playerSpecKey] ? playerSpecKey : 'sedan90';
      if (promoted.length >= PROMOTED_MAX) {
        let farIdx = 0, farD2 = -1;
        for (let i = 0; i < promoted.length; i++) {
          const ps = promoted[i].sim;
          const dx = ps.pos.x - w.pos.x, dz = ps.pos.z - w.pos.z;
          const d2 = dx * dx + dz * dz;
          if (d2 > farD2) { farD2 = d2; farIdx = i; }
        }
        releasePromoted(promoted.splice(farIdx, 1)[0]);
      }
      const vis = VM.buildVehicleVisuals(specKey, texFactory, {});
      if (playerPaintHex !== null && vis.setPaintColor) vis.setPaintColor(playerPaintHex);
      if (vis.setXRay) vis.setXRay(xrayEnabled);
      if (vis.setHeadlights) vis.setHeadlights(false);
      if (vis.setThermalVision && thermalVisionEnabled) vis.setThermalVision(true);
      pipe.scene.add(vis.root);
      const sim = new VP.VehicleSim(specKey, {
        spec: VM.VEHICLE_SPECS[specKey], visuals: vis, debrisManager: debrisManager,
        spawn: { x: playerSim.pos.x, y: playerSim.pos.y + 0.05, z: playerSim.pos.z, yaw: playerSim.yaw || 0 }, isTarget: true,
      });
      sim.pitch = playerSim.pitch || 0;
      sim.roll = playerSim.roll || 0;
      // the mechanical state goes with the car (body dents start fresh)
      if (Number.isFinite(playerSim.engineHealth)) sim.engineHealth = playerSim.engineHealth;
      if (Number.isFinite(playerSim.radiatorHealth)) sim.radiatorHealth = playerSim.radiatorHealth;
      sim.engineSeized = !!playerSim.engineSeized;
      sim.parkedHandbrake = true;
      vis.root.position.set(sim.pos.x, sim.pos.y, sim.pos.z);
      vis.root.rotation.set(sim.pitch, sim.yaw, sim.roll, 'YXZ');
      promoted.push({ sim: sim, vis: vis, color: playerPaintHex, idleSec: 0, recoverMode: false, stuckSec: 0, reverseSec: 0, roadDirSign: 0, hitByPlayer: false, impact: 0, settleSec: 0, driverOut: true, abandoned: true, leftByPlayer: true });
      return true;
    }

    function setWorldSeed(seed) {
      worldSeed = normalizeSeed(seed);
      try { localStorage.setItem(WORLD_SEED_KEY, String(worldSeed)); } catch { /* storage may be blocked */ }
      forceMapRebuild = currentMapId === 'cityCross'; // same map, new world
      switchMap('cityCross');
    }

    function rebuildMinimap() {
      if (minimap) { minimap.dispose(); minimap = null; }
      if (track && track.update && track.region) minimap = createMinimap(track.region, hudRoot, { touch: isTouchDevice(window) });
      if (sandboxDrawer && sandboxDrawer.setMapViewAvailable) sandboxDrawer.setMapViewAvailable(Boolean(minimap));
    }

    function rebuildTraffic() {
      rebuildMinimap();
      if (ems) { ems.dispose(); ems = null; }
      if (traffic) { traffic.dispose(); traffic = null; }
      if (people) { people.dispose(); people = null; }
      while (promoted.length) releasePromoted(promoted.pop());
      if (track && track.update && track.region) {
        people = createPedestrians(track.region, pipe.scene, { ground: track, track });
        traffic = createTraffic(track.region, pipe.scene, {
          count: worldDetail === 'low' ? 20 : 56, onPromote: promoteTraffic,
          near: { count: worldDetail === 'low' ? 6 : 14, radius: 150, build: buildTrafficModel },
        });
        if (traffic && traffic.setHeadlights) traffic.setHeadlights(headlightsOn);
        ems = createEmergencyDirector({ scene: pipe.scene, track, traffic, people, audio });
      }
    }

    function switchMap(newMapId) {
      closeGarageMenu();
      _bustedReleaseTimer = 0;
      _nearGarageBayPrompt = false;
      clearRoofAccess();
      leaveOnFoot();
      pendingMapId = newMapId;
      if (newMapId === currentMapId && track && !forceMapRebuild) { showLoading(false); return; }
      if (newMapId === 'cityCross' && !(worldRegion && worldRegion.seed === worldSeed)) {
        showLoading(true);
        loadRegion(worldSeed, worldDetail).then(function (r) {
          if (!r || pendingMapId !== 'cityCross') return; // a newer request took over
          worldRegion = r;
          switchMap('cityCross');
          if (pendingProofShot && window.__FORGE_PROOF__) {
            const sId = pendingProofShot;
            pendingProofShot = null;
            window.__FORGE_PROOF__.setShot(sId);
          }
        }).catch(function (err) {
          showLoading(false);
          console.error('open world failed to load', err);
        });
        return;
      }
      showLoading(false);
      forceMapRebuild = false;
      _shaderWarmFrames = 4;
      currentMapId = newMapId;
      const wasThermalActive = Boolean(thermalVisionEnabled || (crashCamThermal && crashCamThermal.isThermalActive && crashCamThermal.isThermalActive()));
      if (crashCamThermal && typeof crashCamThermal.resetSceneTargets === 'function') {
        crashCamThermal.resetSceneTargets();
      }
      thermalVisionEnabled = false;
      if (typeof titleScreen !== 'undefined' && titleScreen && titleScreen.refresh) titleScreen.refresh();
      if (propsManager && propsManager.dispose) propsManager.dispose();
      if (track && track.dispose) track.dispose();
      else if (track && track.group) pipe.scene.remove(track.group);

      debrisManager.clearAll();
      particles.clear();
      if (realismFX) realismFX.clear();

      track = buildActiveMap(currentMapId);
      let mapFar = 750;
      if (track.fogConfig) { mapFar = track.fogConfig.far; pipe.setViewDistance(track.fogConfig.far, track.fogConfig.fogNear, track.fogConfig.fogFar); }
      else if (track.update) { if (worldDetail === 'low') { mapFar = 1000; pipe.setViewDistance(1000, 244, 580); } else { mapFar = 1400; pipe.setViewDistance(1400, 403, 960); } }
      else pipe.setViewDistance(750, 260, 680);
      cameraCtrl.noteMapViewDistance(mapFar);
      interiorCtrl.reset(pipe.lights, atmosphereMgr, audio);
      if (weatherCtrl) weatherCtrl.reapplyAfterMapSwitch();
      rebuildTraffic();
      propsManager = (root.PSXWorldProps && root.PSXWorldProps.createWorldPropsManager)
        ? root.PSXWorldProps.createWorldPropsManager(pipe.scene, texFactory, track)
        : null;
      if (hazardsManager && hazardsManager.dispose) hazardsManager.dispose();
      hazardsManager = (root.PSXWorldHazards && root.PSXWorldHazards.createWorldHazardsManager)
        ? root.PSXWorldHazards.createWorldHazardsManager(pipe.scene, track, currentMapId)
        : null;
      if (worldExtrasMgr && worldExtrasMgr.dispose) worldExtrasMgr.dispose();
      worldExtrasMgr = (root.PSXWorldExtras && root.PSXWorldExtras.createWorldExtrasManager)
        ? root.PSXWorldExtras.createWorldExtrasManager(pipe.scene, track, currentMapId)
        : null;
      if (winchMgr) {
        winchMgr.reset();
        if (typeof winchMgr.setTrack === 'function') winchMgr.setTrack(track);
      }
      if (atmosphereMgr) atmosphereMgr.clearDecals();
      if (replaySys) {
        if (replaySys.isActive()) {
          const curAll = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
          replaySys.exit(curAll);
        }
        replaySys.clear();
      }
      if (survivalPhotoMgr) {
        if (survivalPhotoMgr.photo && survivalPhotoMgr.photo.active) {
          survivalPhotoMgr.togglePhotoMode(pipe.camera, (pipe && pipe.renderer && pipe.renderer.domElement) || canvas, getPhotoModeBounds(), getPhotoModeGroundHeight);
          document.body.classList.remove('psx-photo-open');
        }
        if (survivalPhotoMgr.survival && survivalPhotoMgr.survival.active && typeof survivalPhotoMgr.stopSurvival === 'function') {
          survivalPhotoMgr.stopSurvival();
        }
        survivalPhotoMgr.resetJump();
      }
      binocularsZoomed = false;
      if (pipe && pipe.camera) {
        cameraCtrl.resetExteriorCamera(pipe.camera, true);
      }
      if (audio) {
        if (typeof audio.updateTornadoWind === 'function') audio.updateTornadoWind(0);
        if (typeof audio.setPoliceSiren === 'function') audio.setPoliceSiren(false, 999, 0, 0);
      }
      attachTrackHazardSampler();
      if (crashCamThermal) crashCamThermal.cancelCrash();

      spawnPlayer(playerSpecKey, false);
      if (track && typeof track.preloadAround === 'function' && playerSim) {
        track.preloadAround(playerSim.pos.x, playerSim.pos.z, playerSim.yaw);
      }
      if (aiFleet) {
        const prevCount = aiFleet.getCount();
        const prevMode = aiFleet.getMode ? aiFleet.getMode() : 'IDLE';
        if (typeof aiFleet.dispose === 'function') aiFleet.dispose();
        if (root.PSXAIFleet && root.PSXAIFleet.createAIFleetManager) {
          aiFleet = root.PSXAIFleet.createAIFleetManager(pipe.scene, texFactory, debrisManager);
        }
        // Default to 3 cars in Derby mode if user switches to Arena Derby with <= 1 car
        const nextCount = (currentMapId === 'derby' && prevCount < 2) ? 3 : prevCount;
        aiFleet.rebuildFleet(freshSpawns(track), nextCount);
        if (currentMapId === 'derby' && prevMode === 'IDLE') {
          aiFleet.setMode('DERBY');
        } else if (prevMode && prevMode !== 'POLICE' && aiFleet.setMode) {
          aiFleet.setMode(prevMode);
        }
        aiFleet.setXRay(xrayEnabled);
        aiFleet.setHeadlights(headlightsOn);
      }
      if (wasThermalActive) {
        thermalVisionEnabled = true;
        if (crashCamThermal && typeof crashCamThermal.setThermalVision === 'function') {
          const allS = aiFleet ? aiFleet.getAllSims(playerSim) : (playerSim ? [playerSim] : []);
          crashCamThermal.setThermalVision(true, allS, getThermalExtraTargets());
        }
        if (aiFleet && aiFleet.setThermalVision) aiFleet.setThermalVision(true);
        if (people && typeof people.setThermalVision === 'function') people.setThermalVision(true);
      }
      applyAllTuning();
      syncDrawer();
    }

    function setAllHeadlights(on) {
      headlightsOn = !!on;
      if (playerVis && playerVis.setHeadlights) playerVis.setHeadlights(headlightsOn);
      if (aiFleet && aiFleet.setHeadlights) aiFleet.setHeadlights(headlightsOn);
      if (traffic && traffic.setHeadlights) traffic.setHeadlights(headlightsOn);
      for (let i = 0; i < promoted.length; i++) {
        if (promoted[i].vis && promoted[i].vis.setHeadlights) promoted[i].vis.setHeadlights(headlightsOn);
      }
    }

    function getThermalExtraTargets() {
      _thermalExtrasScratch.length = 0;
      if (traffic) _thermalExtrasScratch.push(traffic);
      if (people) _thermalExtrasScratch.push(people);
      for (let i = 0; i < promoted.length; i++) {
        if (promoted[i] && promoted[i].sim) _thermalExtrasScratch.push(promoted[i].sim);
      }
      return _thermalExtrasScratch;
    }

    const weatherCtrl = createWeatherController({
      weather: weather,
      atmosphereMgr: atmosphereMgr,
      scene: pipe ? pipe.scene : null,
      setAllHeadlights: setAllHeadlights,
      onAfterChange: function (timeId) {
        currentWeatherId = timeId;
        if (crashCamThermal && crashCamThermal.isThermalActive()) {
          const allS = aiFleet ? aiFleet.getAllSims(playerSim) : (playerSim ? [playerSim] : []);
          crashCamThermal.refreshThermalAfterWeather(allS, getThermalExtraTargets());
        }
        applyAllTuning();
        syncDrawer();
      }
    });

    function applyWeather(wId) {
      weatherCtrl.applySelection(wId);
    }

    spawnPlayer('sedan90', false);
    if (aiFleet) {
      aiFleet.rebuildFleet(freshSpawns(track), 1);
      aiFleet.setMode('IDLE');
    }
    applyWeather('day');

    // Controls & Hotkeys
    const keys = {};
    const controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };

    function unlockAudio() {
      if (audio) audio.unlock();
    }

    const actions = {
      toggleCar: function () {
        unlockAudio();
        if (interior) leaveDoor();
        const idx = (VEHICLE_LIST.indexOf(playerSpecKey) + 1) % VEHICLE_LIST.length;
        spawnPlayer(VEHICLE_LIST[idx], true);
      },
      selectCar: function (key) {
        unlockAudio();
        if (interior) leaveDoor();
        if (playerSpecKey !== key) {
          spawnPlayer(key, true);
          if (onFoot.state.active && track) {
            const w = onFoot.state;
            const gi = track.getGroundInfo ? track.getGroundInfo(w.pos.x, w.pos.z) : null;
            if (gi && Number.isFinite(gi.height)) w.pos.y = gi.height;
            w.vel.x = 0; w.vel.z = 0; w.vy = 0; w.grounded = true;
          }
        }
      },
      cycleTargetMode: function () {
        unlockAudio();
        if (aiFleet) {
          if (aiFleet.getCount() === 0) aiFleet.rebuildFleet(freshSpawns(track), 1);
          aiFleet.cycleMode();
          syncDrawer();
        }
      },
      toggleXRay: function () {
        unlockAudio();
        xrayEnabled = !xrayEnabled;
        if (playerVis) playerVis.setXRay(xrayEnabled);
        if (aiFleet) aiFleet.setXRay(xrayEnabled);
      },
      cycleCamera: function () {
        unlockAudio();
        if (onFoot.state.active) {
          footFirstPerson = !footFirstPerson;
          if (cockpit) cockpit.setVisible(false);
          document.body.classList.remove('psx-cockpit');
          cameraCtrl.applyNearFar(pipe.camera, false);
          return;
        }
        camIndex = (camIndex + 1) % 4;
        if (cockpit) cockpit.setVisible(camIndex === 2);
        if (playerVis && typeof playerVis.setDriverVisible === 'function') playerVis.setDriverVisible(camIndex !== 2);
        cameraCtrl.applyNearFar(pipe.camera, camIndex === 2);
        // the cockpit dash has its own gauges: drop the HUD tachometer so there are not two
        document.body.classList.toggle('psx-cockpit', camIndex === 2);
      },
      toggleFullHUD: function () {
        unlockAudio();
        hudFull = !hudFull;
        document.body.classList.toggle('psx-hud-full', hudFull);
      },
      punch: function () {
        unlockAudio();
        const w = onFoot.state;
        if (!w.active || w.seated || w.down > 0 || w.mantling || interior || activeRoofAccess || boardingTarget) return false;
        melee.press();
        return true;
      },
      interact: function () {
        unlockAudio();
        if (!onFoot.state.active) return false;
        const w = onFoot.state;
        // 1. Inside interior: exit door, elevator, or living keeper services (PROP-66/69)
        if (interior) {
          if (interior.kind !== 'panoramic_office' && hypot2(w.pos.x - interior.exit.x, w.pos.z - interior.exit.z) < 1.55) {
            leaveDoor();
            return true;
          }
          const el = nearElevator();
          if (el) {
            return useElevator(el);
          }
          const iProp = findNearestInteriorProp();
          if (!isNearKeeper()) {
            if (w.seated) { standUpWalker(); return true; }
            if (iProp) {
              if (iProp.type === 'jukebox') {
                const tracks = JUKEBOX_TRACKS && JUKEBOX_TRACKS.length ? JUKEBOX_TRACKS : [{ title: 'CLASSIC 90S GROOVE' }];
                jukeboxTrackIdx = (jukeboxTrackIdx + 1) % tracks.length;
                if (audio && typeof audio.playJukeboxTrack === 'function') {
                  audio.playJukeboxTrack(jukeboxTrackIdx, true);
                } else if (audio && audio.playDoorFoley) {
                  audio.playDoorFoley('shop_door');
                }
                const tr = tracks[jukeboxTrackIdx];
                footNoticeText = (iProp.label || 'JUKEBOX') + ' — PLAYING: ' + (tr && tr.title ? tr.title : 'TRACK ' + (jukeboxTrackIdx + 1));
                footNoticeTimer = 3.2;
                return true;
              }
              if (iProp.type === 'atm') {
                const res = playerEconomy.withdrawAtm(50);
                if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
                footNoticeText = res.message || ('ATM: +$50 (BALANCE $' + playerEconomy.cash + ')');
                footNoticeTimer = 3.0;
                return true;
              }
              if (iProp.type === 'shop_counter') {
                const cat = SHOP_CATALOG && SHOP_CATALOG.length ? SHOP_CATALOG : [];
                const itemDef = cat.length ? cat[shopBuyCursor++ % cat.length] : null;
                const res = itemDef ? playerEconomy.buyItem(itemDef.id) : { ok: false, reason: 'EMPTY' };
                if (res.ok) {
                  if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
                  footNoticeText = 'BOUGHT ' + res.item.name + ' ($' + res.item.price + ') — CASH $' + res.cash;
                } else if (res.reason === 'INSUFFICIENT_FUNDS') {
                  footNoticeText = 'NEED $' + res.needed + ' (CASH $' + res.cash + ')';
                } else {
                  footNoticeText = 'INVENTORY FULL (' + playerEconomy.items.length + '/' + playerEconomy.maxSlots + ')';
                }
                footNoticeTimer = 3.0;
                return true;
              }
              if (iProp.type === 'notice_board') {
                const boardSeed = (worldSeed || 1) + Math.floor(gameMinute / 60);
                const contracts = generateNoticeContracts(boardSeed, 3);
                let accepted = null;
                for (let ci = 0; ci < contracts.length; ci++) {
                  const res = startContractWithDestination(contracts[ci]);
                  if (res.ok) { accepted = res.contract; break; }
                }
                if (accepted) {
                  footNoticeText = 'CONTRACT ACCEPTED: ' + accepted.title + ' (+$' + accepted.reward + ')';
                } else {
                  const act = playerEconomy.contracts.filter(function (c) { return c.status === 'active'; });
                  footNoticeText = 'NOTICE BOARD: ' + act.length + ' ACTIVE CONTRACT' + (act.length === 1 ? '' : 'S');
                }
                footNoticeTimer = 3.4;
                return true;
              }
              if (iProp.type === 'garage_station') {
                if (playerSim) {
                  playerSim.radiatorHealth = 1.0;
                  playerSim.coolantTemp = 82;
                  playerSim.engineTemp = 82;
                  playerSim.brakeTemp = 40;
                  playerSim.engineSeized = false;
                  playerSim.fireIntensity = 0;
                  playerSim.exploded = false;
                  playerSim.steeringBroken = false;
                  playerSim.driveshaftBroken = false;
                  if (Array.isArray(playerSim.tireBlown)) playerSim.tireBlown.fill(false);
                }
                if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
                footNoticeText = (iProp.label || 'GARAGE') + ' — VEHICLE SERVICED & REPAIRED';
                footNoticeTimer = 3.0;
                return true;
              }
              if (iProp.type === 'coffee_station') {
                if (typeof onFoot.heal === 'function') onFoot.heal(35);
                if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
                footNoticeText = (iProp.label || 'COFFEE BAR') + ' — FRESH BREW (+35 HP & STAMINA)';
                footNoticeTimer = 2.8;
                return true;
              }
              if (iProp.type === 'clinic_station') {
                if (typeof onFoot.heal === 'function') onFoot.heal(100);
                if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
                footNoticeText = (iProp.label || 'CLINIC') + ' — FULL TREATMENT (+100 HP & STAMINA)';
                footNoticeTimer = 3.0;
                return true;
              }
              if (iProp.type === 'vending') {
                if (typeof onFoot.heal === 'function') onFoot.heal(25);
                if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
                footNoticeText = iProp.label + ' — REFRESHED (+25 HP & STAMINA)';
                footNoticeTimer = 2.6;
                return true;
              }
              if (iProp.type === 'bench') {
                onFoot.sitAt(iProp.x, interior.floorY, iProp.z, iProp.yaw);
                footNoticeText = t('prompts', 'sittingHint');
                footNoticeTimer = 2.2;
                return true;
              }
            }
            return false;
          }
          const k = interior.keeper;
          k.visitCount = (k.visitCount || 0) + 1;
          const isNight = getExteriorNightFactor() > 0.5;
          const isRain = !!(weather && weather.getCurrent && weather.getCurrent() && weather.getCurrent().rain);
          let suffix = '';
          if (k.service === 'repair' && playerSim) {
            playerSim.radiatorHealth = 1.0;
            playerSim.coolantTemp = 82;
            playerSim.engineTemp = 82;
            playerSim.brakeTemp = 40;
            playerSim.engineSeized = false;
            playerSim.fireIntensity = 0;
            playerSim.exploded = false;
            playerSim.steeringBroken = false;
            playerSim.driveshaftBroken = false;
            if (Array.isArray(playerSim.tireBlown)) playerSim.tireBlown.fill(false);
            suffix = ' [VEHICLE REPAIRED]';
          } else if (k.service === 'heal') {
            if (typeof onFoot.heal === 'function') onFoot.heal(100);
            suffix = ' [HP & STAMINA RESTORED]';
          } else if (k.service === 'style') {
            if (walkerBody) {
              const nextLook = ((k.visitCount || 1) * 5 + 7) % 32;
              pipe.scene.remove(walkerBody.root);
              walkerBody.dispose();
              walkerBody = createCharacterMesh(walkerMakeMat, lookFor(nextLook));
              walkerBody.root.position.set(w.pos.x, w.pos.y, w.pos.z);
              walkerBody.root.rotation.y = w.yaw;
              pipe.scene.add(walkerBody.root);
            }
            suffix = ' [NEW OUTFIT APPLIED]';
          } else if (k.service === 'gadgets') {
            w.umbrella = !w.umbrella;
            suffix = w.umbrella ? ' [UMBRELLA EQUIPPED]' : ' [UMBRELLA STOWED]';
          }
          footNoticeText = getKeeperLine(k.kind, { rain: isRain, hour: isNight ? 22 : 12, carDamaged: !!(playerSim && playerSim.radiatorHealth < 0.7), visitCount: k.visitCount }) + suffix;
          footNoticeTimer = 3.6;
          return true;
        }
        // 2. Outside on foot: stand up from bench, roof return/props, building door, bench sit, or talk to nearby ped
        if (w.seated) {
          standUpWalker();
          return true;
        }
        if (isNearRoofReturn()) {
          const returnDoor = activeRoofAccess.door;
          binocularsZoomed = false;
          clearRoofAccess();
          enterDoor(returnDoor, { floorIdx: 1, bypassSchedule: true });
          footNoticeText = 'RETURNED TO PANORAMIC OFFICE';
          footNoticeTimer = 2.2;
          return true;
        }
        const rProp = nearRoofProp || findNearestRoofProp();
        if (rProp) {
          if (rProp.type === 'binoculars') {
            binocularsZoomed = !binocularsZoomed;
            if (pipe && pipe.camera && pipe.camera.fov !== undefined) {
              pipe.camera.fov = binocularsZoomed ? 28 : BASE_FOV;
              pipe.camera.updateProjectionMatrix();
            }
            footNoticeText = binocularsZoomed ? t('prompts', 'binocularsOn') : t('prompts', 'binocularsOff');
            footNoticeTimer = 2.8;
            return true;
          }
          if (rProp.type === 'radio_tower') {
            if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
            footNoticeText = 'RADIO TOWER — SIGNAL BOOSTED ACROSS SECTOR';
            footNoticeTimer = 3.0;
            return true;
          }
          if (rProp.type === 'helipad') {
            if (audio && audio.playDoorFoley) audio.playDoorFoley('shop_door');
            footNoticeText = 'HELIPAD — CLEAR FOR LANDING | SECTOR READY';
            footNoticeTimer = 3.0;
            return true;
          }
        }
        // E03 / E01: World-space seamless interior stations & locked/closed door feedback
        const seamMgr = track && track.seamlessInteriors;
        if (seamMgr && typeof seamMgr.interactNearestStation === 'function') {
          const stRes = seamMgr.interactNearestStation(w.pos, playerEconomy, audio);
          if (stRes && stRes.handled) {
            if (stRes.action === 'heal' && typeof onFoot.heal === 'function') {
              onFoot.heal(stRes.amount || 35);
            } else if (stRes.action === 'repair' && playerSim) {
              playerSim.radiatorHealth = 1.0;
              playerSim.coolantTemp = 82;
              playerSim.engineTemp = 82;
              playerSim.brakeTemp = 40;
              playerSim.engineSeized = false;
              playerSim.fireIntensity = 0;
              playerSim.exploded = false;
              playerSim.steeringBroken = false;
              playerSim.driveshaftBroken = false;
              if (Array.isArray(playerSim.tireBlown)) playerSim.tireBlown.fill(false);
            } else if (stRes.action === 'sit' && stRes.seat) {
              onFoot.sitAt(stRes.seat.x, stRes.seat.y, stRes.seat.z, stRes.seat.yaw);
            } else if (stRes.action === 'style' && walkerBody) {
              const nextLook = (Math.floor(simClockSec * 7) + 11) % 32;
              pipe.scene.remove(walkerBody.root);
              walkerBody.dispose();
              walkerBody = createCharacterMesh(walkerMakeMat, lookFor(nextLook));
              walkerBody.root.position.set(w.pos.x, w.pos.y, w.pos.z);
              walkerBody.root.rotation.y = w.yaw;
              pipe.scene.add(walkerBody.root);
            } else if (stRes.action === 'gadgets') {
              w.umbrella = !w.umbrella;
            } else if (stRes.action === 'open_garage') {
              openGarageMenu(stRes.message || '');
            } else if (stRes.action === 'open_shop') {
              openShopMenu(stRes.shopKind);
            } else if (stRes.action === 'accept_contract' && stRes.contract) {
              startContractWithDestination(stRes.contract);
            } else if (stRes.action === 'jukebox') {
              const jbMsg = stRes.playing
                ? ((t('jukebox.nowPlaying') || 'JUKEBOX:') + ' ' + (stRes.trackName || ''))
                : (t('jukebox.stopped') || 'JUKEBOX STOPPED');
              showSubtitle(jbMsg, 2.8, false);
            }
            footNoticeText = stRes.message || stRes.label || t('interior', 'pressInteract');
            footNoticeTimer = 3.2;
            if (stRes.stationType === 'keeper' && stRes.message) {
              showSubtitle(stRes.message, 3.0, false);
            }
            return true;
          }
        }
        if (seamMgr && typeof seamMgr.getDoorStatusNear === 'function') {
          const dStat = seamMgr.getDoorStatusNear(w.pos, 3.0);
          if (dStat && !dStat.open) {
            if (audio && audio.playDoorFoley) audio.playDoorFoley('house_door');
            footNoticeText = dStat.closedPrompt || ((dStat.label || 'DOOR') + ' — ' + t('prompts', 'closed'));
            footNoticeTimer = 2.8;
            return true;
          }
        }
        if (!nearDoor && track && track.doorsNear) {
          const cols = typeof track.collidersNear === 'function' ? track.collidersNear(w.pos.x, w.pos.z) : track.colliders;
          const lookYaw = footFirstPerson ? footCamYaw : w.yaw;
          nearDoor = doorNear(track.doorsNear(w.pos.x, w.pos.z), w.pos.x, w.pos.z, lookYaw, 1.85, cols, w.pos.y);
        }
        if (nearDoor) {
          enterDoor(nearDoor);
          return true;
        }
        const bench = nearBench || findNearestBench(w.pos.x, w.pos.z);
        if (bench) {
          onFoot.sitAt(bench.x, bench.y, bench.z, bench.yaw);
          gameMinute += 30;
          footNoticeText = 'RESTING ON BENCH (+30 MIN | HP & STAMINA RECOVERING)';
          footNoticeTimer = 2.8;
          return true;
        }
        if (people && typeof people.interactWithNearbyPed === 'function') {
          const pedRes = people.interactWithNearbyPed(w.pos.x, w.pos.z, 3.2);
          if (pedRes) {
            const roleTag = pedRes.role ? pedRes.role.toUpperCase() : 'PEDESTRIAN';
            const line = roleTag + ': ' + (pedRes.text || 'HEY THERE!');
            showSubtitle(line, 3.0, false);
            footNoticeText = line;
            footNoticeTimer = 2.8;
            return true;
          }
        }
        return false;
      },
      toggleSlowMo: function () {
        unlockAudio();
        slowMoEnabled = !slowMoEnabled;
      },
      resetAll: function () {
        unlockAudio();
        leaveOnFoot();
        if (winchMgr) winchMgr.reset();
        if (ems && typeof ems.reset === 'function') ems.reset();
        if (worldExtrasMgr) worldExtrasMgr.reset();
        if (atmosphereMgr) atmosphereMgr.clearDecals();
        if (survivalPhotoMgr) {
          if (survivalPhotoMgr.photo && survivalPhotoMgr.photo.active) {
            survivalPhotoMgr.togglePhotoMode(pipe.camera, (pipe && pipe.renderer && pipe.renderer.domElement) || canvas, getPhotoModeBounds(), getPhotoModeGroundHeight);
            document.body.classList.remove('psx-photo-open');
          }
          survivalPhotoMgr.resetJump();
        }
        if (replaySys) {
          if (replaySys.isActive()) {
            const curAll = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
            replaySys.exit(curAll);
          }
          replaySys.clear();
        }
        smoothKbSteer = 0;
        smoothKbThrottle = 0;
        camShake = 0;
        debrisManager.clearAll();
        particles.clear();
        if (realismFX) realismFX.clear();
        if (hazardsManager) hazardsManager.reset();
        if (crashCamThermal) crashCamThermal.cancelCrash();
        // the open world resets onto the nearest road instead of driving back to the city
        const baseSpawn = (track && track.respawnPoint && playerSim)
          ? track.respawnPoint(playerSim.pos.x, playerSim.pos.z)
          : (track && track.spawns && track.spawns.player)
            ? track.spawns.player
            : { x: 0, y: 0.85, z: 45, yaw: 0 };
        const groundInfo = (track && track.getGroundInfo) ? track.getGroundInfo(baseSpawn.x, baseSpawn.z) : null;
      const groundH = (groundInfo && Number.isFinite(groundInfo.height))
        ? groundInfo.height
        : ((track && track.sampleHeight) ? track.sampleHeight(baseSpawn.x, baseSpawn.z) : 0);
        playerSim.reset({
          x: baseSpawn.x,
          y: Math.max(baseSpawn.y || 0.85, groundH + 0.85),
          z: baseSpawn.z,
          yaw: baseSpawn.yaw || 0
        });
        if (aiFleet) { freshSpawns(track); aiFleet.resetPositions(); }
        applyAllTuning();
      },
      toggleMute: function () {
        unlockAudio();
        if (audio) audio.setMuted(!audio.isMuted());
      },
      toggleSandbox: function () {
        unlockAudio();
        if (sandboxDrawer) sandboxDrawer.toggle();
      },
      toggleCrashCam: function () {
        unlockAudio();
        crashCamEnabled = !crashCamEnabled;
        if (crashCamThermal && crashCamThermal.setCrashEnabled) {
          crashCamThermal.setCrashEnabled(crashCamEnabled);
        }
        syncDrawer();
      },
      toggleThermalVision: function () {
        unlockAudio();
        thermalVisionEnabled = !thermalVisionEnabled;
        if (crashCamThermal) {
          const allS = aiFleet ? aiFleet.getAllSims(playerSim) : (playerSim ? [playerSim] : []);
          crashCamThermal.setThermalVision(thermalVisionEnabled, allS, getThermalExtraTargets());
        }
        if (people && typeof people.setThermalVision === 'function') {
          people.setThermalVision(thermalVisionEnabled);
        }
        syncDrawer();
      },
      toggleOnFoot: function () {
        unlockAudio();
        if (!playerSim || !track) return;
        if (onFoot.state.active) {
          const w = onFoot.state;
          if (interior) {
            if (interior.kind !== 'panoramic_office' && hypot2(w.pos.x - interior.exit.x, w.pos.z - interior.exit.z) < 1.55) { leaveDoor(); return; }
            const el = nearElevator();
            if (el) { useElevator(el); return; }
            if (isNearKeeper() || findNearestInteriorProp()) { actions.interact(); return; }
            footNoticeText = interior.kind === 'panoramic_office' ? t('prompts', 'useElevator') : t('prompts', 'moveToExit');
            footNoticeTimer = 1.6;
            return;
          }
          if (isNearRoofReturn()) { actions.interact(); return; }
          if (w.seated) { standUpWalker(); return; }
          const carD = hypot2(playerSim.pos.x - w.pos.x, playerSim.pos.z - w.pos.z);
          const doorD = nearDoor ? hypot2(nearDoor.x - w.pos.x, nearDoor.z - w.pos.z) : Infinity;
          // A21: Unified search across playerSim, promoted, aiFleet, and ambient traffic.cars()
          _enterCarsScratch.length = 0;
          const aiE = aiFleet ? aiFleet.getAISims() : [];
          for (let i = 0; i < aiE.length; i++) if (aiE[i]) _enterCarsScratch.push(aiE[i]);
          for (let i = 0; i < promoted.length; i++) if (promoted[i] && promoted[i].sim) _enterCarsScratch.push(promoted[i].sim);
          if (traffic && typeof traffic.cars === 'function') {
            const tCars = traffic.cars();
            for (let i = 0; i < tCars.length; i++) {
              const tc = tCars[i];
              if (!tc || Math.abs(tc.x - w.pos.x) > 10 || Math.abs(tc.z - w.pos.z) > 10) continue;
              const ty = track.sampleHeight ? track.sampleHeight(tc.x, tc.z) + 0.65 : w.pos.y;
              _enterCarsScratch.push({
                id: tc.id, specKey: tc.specKey, color: tc.color,
                x: tc.x, y: ty, z: tc.z, yaw: tc.yaw || 0,
                hw: tc.hx || 0.9, hl: tc.hz || 2.2,
                vx: -Math.sin(tc.yaw || 0) * (tc.speed || 0),
                vz: -Math.cos(tc.yaw || 0) * (tc.speed || 0),
                _src: 'traffic', _trafficCar: tc
              });
            }
          }
          const bestRes = typeof onFoot.findEnterableCar === 'function'
            ? onFoot.findEnterableCar(playerSim, _enterCarsScratch, track)
            : (onFoot.canEnter(playerSim, track) ? { car: playerSim, isPlayerCar: true, dist: carD } : null);
          const bestDist = bestRes && bestRes.car ? bestRes.dist : Infinity;
          if (nearDoor && (doorD < bestDist - 1.5 || !bestRes || !bestRes.car)) { enterDoor(nearDoor); return; }
          if (bestRes && bestRes.car && bestRes.isPlayerCar) {
            // PROP-091: Smooth 0.35 s door-open boarding transition into player vehicle
            const co = Math.cos(playerSim.yaw || 0), sn = Math.sin(playerSim.yaw || 0);
            const hw = ((playerSim.spec && playerSim.spec.halfWidth) || 0.9) + 0.5;
            const lx = playerSim.pos.x - co * hw, lz = playerSim.pos.z + sn * hw;
            const rx = playerSim.pos.x + co * hw, rz = playerSim.pos.z - sn * hw;
            const useL = hypot2(w.pos.x - lx, w.pos.z - lz) <= hypot2(w.pos.x - rx, w.pos.z - rz);
            boardingTarget = { x: useL ? lx : rx, z: useL ? lz : rz, yaw: playerSim.yaw || 0, side: useL ? -1 : 1 };
            boardingStart.x = w.pos.x; boardingStart.z = w.pos.z;
            boardingT = FOOT_CAM_BLEND_DUR;
            _doorAnimSide = useL ? -1 : 1;
            _doorAnimTimer = 0.42;
            if (audio && audio.playDoorFoley) audio.playDoorFoley('car_open');
            return;
          }
          if (bestRes && bestRes.car) {
            // A21: Cleanly detach/relocate target AI, promoted, or traffic vehicle before transferring pose/chassis/color
            const ac = bestRes.car;
            let acx = ac.pos ? ac.pos.x : ac.x;
            let acy = ac.pos ? ac.pos.y : (ac.y || 0);
            let acz = ac.pos ? ac.pos.z : ac.z;
            let acYaw = ac.yaw || 0;
            let nextSpecKey = (ac.spec && ac.spec.key) || ac.specKey || (ac._trafficCar && ac._trafficCar.specKey) || null;
            let nextColor = ac.color != null ? ac.color : (ac._trafficCar && ac._trafficCar.color != null ? ac._trafficCar.color : null);
            let srcLabel = 'VEHICLE';
            let handled = false;
            // R11: somebody is still behind the wheel of a traffic or AI car (not one whose driver
            // already got out after a crash): the player pulls them out, GTA-style
            let hadDriver = false, jackedPolice = false;
            for (let i = 0; i < promoted.length; i++) {
              if (promoted[i] && promoted[i].sim === ac) {
                hadDriver = !promoted[i].driverOut && !promoted[i].abandoned;
                nextColor = promoted[i].color != null ? promoted[i].color : null;
                releasePromoted(promoted.splice(i, 1)[0]);
                srcLabel = 'TRAFFIC VEHICLE';
                handled = true;
                break;
              }
            }
            if (!handled && ac._src === 'traffic') {
              const tcId = ac.id != null ? ac.id : (ac._trafficCar ? ac._trafficCar.id : null);
              hadDriver = true;
              if (ac._trafficCar && ac._trafficCar.police) jackedPolice = true;
              if (tcId != null && traffic && typeof traffic.consumeCarById === 'function') {
                const consumed = traffic.consumeCarById(tcId);
                if (consumed && consumed.ok) {
                  if (consumed.police) jackedPolice = true;
                  if (consumed.specKey) nextSpecKey = consumed.specKey;
                  if (consumed.color != null) nextColor = consumed.color;
                  if (Number.isFinite(consumed.x)) acx = consumed.x;
                  if (Number.isFinite(consumed.z)) acz = consumed.z;
                  if (Number.isFinite(consumed.yaw)) acYaw = consumed.yaw;
                  acy = track.sampleHeight ? track.sampleHeight(acx, acz) + 0.65 : (Number.isFinite(consumed.y) ? consumed.y + 0.65 : acy);
                }
              } else {
                _claimedTrafficPose = { x: acx, z: acz, expires: simClockSec + 0.6 };
              }
              srcLabel = 'TRAFFIC VEHICLE';
              handled = true;
            }
            if (!handled && aiFleet && typeof aiFleet.getVehicles === 'function') {
              const fleetList = aiFleet.getVehicles();
              for (let i = 0; i < fleetList.length; i++) {
                if (fleetList[i] && fleetList[i].sim === ac) {
                  const away = (track && track.respawnPoint)
                    ? track.respawnPoint(acx + 120, acz + 120)
                    : { x: acx + 90, y: acy + 0.5, z: acz + 90, yaw: acYaw };
                  ac.reset({ x: away.x, y: away.y || (acy + 0.5), z: away.z, yaw: away.yaw || 0 });
                  hadDriver = true;
                  jackedPolice = !!(aiFleet.getMode && aiFleet.getMode() === 'POLICE');
                  srcLabel = 'AI VEHICLE';
                  handled = true;
                  break;
                }
              }
            }
            leaveOldCarBehind();
            if (nextSpecKey && nextSpecKey !== playerSpecKey && root.VehicleModels && root.VehicleModels.VEHICLE_SPECS[nextSpecKey]) {
              spawnPlayer(nextSpecKey, true);
            }
            if (nextColor != null) {
              playerPaintHex = nextColor;
              if (playerVis && playerVis.setPaintColor) playerVis.setPaintColor(nextColor);
            }
            playerSim.reset({ x: acx, y: acy, z: acz, yaw: acYaw });
            if (hadDriver) {
              carjack(acx, acz, acYaw, jackedPolice);
              return;
            }
            if (audio && audio.playDoorFoley) audio.playDoorFoley('car_close');
            leaveOnFoot();
            flashFade();
            footNoticeText = 'ENTERED ' + srcLabel;
            footNoticeTimer = 2.2;
            showSubtitle('ENTERED ' + srcLabel, 2.2, false);
            return;
          }
          const reach = ((playerSim.spec && playerSim.spec.halfLength) || 2.2) + 1.6;
          if (carD < reach + 2.4) {
            const carSpd = hypot2((playerSim.vel && playerSim.vel.x) || 0, (playerSim.vel && playerSim.vel.z) || 0);
            if (w.down > 0) footNoticeText = t('prompts', 'recoveringImpact');
            else if (Math.abs(playerSim.roll || 0) >= 0.9 || Math.abs(playerSim.pitch || 0) >= 0.9) footNoticeText = t('prompts', 'vehicleOverturned');
            else if (carSpd >= 3.5) footNoticeText = t('prompts', 'vehicleTooFast');
            else if (Math.abs(playerSim.pos.y - w.pos.y) >= 1.8) footNoticeText = t('prompts', 'vehicleOutOfReach');
            else footNoticeText = t('prompts', 'moveToDoor');
            footNoticeTimer = 2.0;
          }
          return;
        }
        const upright = Math.abs(playerSim.roll || 0) < 0.9 && Math.abs(playerSim.pitch || 0) < 0.9;
        if (!upright) { actions.flipUpright(); return; }
        // Gather nearby dynamic vehicles (AI, promoted, traffic) to avoid exiting into them
        _exitCarsScratch.length = 0;
        const px = playerSim.pos.x, pz = playerSim.pos.z;
        const aiList = aiFleet ? aiFleet.getAISims() : [];
        for (let i = 0; i < aiList.length; i++) {
          const sm = aiList[i];
          if (!sm || !sm.pos || Math.abs(sm.pos.x - px) > 14 || Math.abs(sm.pos.z - pz) > 14) continue;
          _exitCarsScratch.push({ x: sm.pos.x, z: sm.pos.z, yaw: sm.yaw, hw: (sm.spec && sm.spec.halfWidth) || 0.9, hl: (sm.spec && sm.spec.halfLength) || 2.2 });
        }
        for (let i = 0; i < promoted.length; i++) {
          const sm = promoted[i].sim;
          if (!sm || !sm.pos || Math.abs(sm.pos.x - px) > 14 || Math.abs(sm.pos.z - pz) > 14) continue;
          _exitCarsScratch.push({ x: sm.pos.x, z: sm.pos.z, yaw: sm.yaw, hw: (sm.spec && sm.spec.halfWidth) || 0.9, hl: (sm.spec && sm.spec.halfLength) || 2.2 });
        }
        if (traffic) {
          const tcs = traffic.cars();
          for (let i = 0; i < tcs.length; i++) {
            const c = tcs[i];
            if (Math.abs(c.x - px) > 14 || Math.abs(c.z - pz) > 14) continue;
            _exitCarsScratch.push({ x: c.x, z: c.z, yaw: c.yaw, hw: c.hx, hl: c.hz });
          }
        }
        // PROP-60 & PROP-61: Safe raycasted exit (stationary auto-handbrake or moving-car roll eject) + 0.28s smooth camera blend
        if (onFoot.exitCar(playerSim, track, _exitCarsScratch, propsManager ? propsManager.props : null)) {
          showWalker(true);
          footFirstPerson = false;
          walkerFallBlend = 0;
          footCamYaw = playerSim.yaw;
          footCamPitch = 0.2;
          footCamFromPos.copy(pipe.camera.position);
          footCamBlendT = FOOT_CAM_BLEND_DUR;
          _doorAnimSide = onFoot.state.exitSide || -1;
          _doorAnimTimer = 0.48;
          if (audio && audio.playDoorFoley) audio.playDoorFoley('car_open');
          if (cockpit) cockpit.setVisible(false);
          cameraCtrl.resetExteriorCamera(pipe.camera, false);
          document.body.classList.remove('psx-cockpit');
          document.body.classList.add('on-foot');
          melee.cancel();
          if (!punchHintShown) { punchHintShown = true; footNoticeText = t('prompts', 'punchHint'); footNoticeTimer = 3.2; }
        } else {
          footNoticeText = t('prompts', 'doorLocked');
          footNoticeTimer = 2.0;
        }
      },
      honk: function () {
        unlockAudio();
        if (!playerSim || !playerSim.pos) return;
        const style = (playerSim.spec && playerSim.spec.mass > 4000) ? 'truck' : 'car';
        if (audio && audio.playHorn) audio.playHorn(style);
        _hornPos.x = playerSim.pos.x;
        _hornPos.z = playerSim.pos.z;
        hornTimer = 0.75;
        const yaw = playerSim.yaw || 0;
        const hx = -Math.sin(yaw), hz = -Math.cos(yaw);
        const spd = playerSim.vel ? hypot2(playerSim.vel.x || 0, playerSim.vel.z || 0) : 0;
        if (traffic && typeof traffic.notifyHorn === 'function') {
          traffic.notifyHorn(playerSim.pos.x, playerSim.pos.z, hx, hz);
        }
        if (people && typeof people.notifyHorn === 'function') {
          people.notifyHorn(playerSim.pos.x, playerSim.pos.z, yaw, spd);
        }
        notifySeamlessEvent('horn', playerSim.pos.x, playerSim.pos.z);
      },
      flipUpright: function () {
        unlockAudio();
        if (playerSim && typeof playerSim.flipUpright === 'function') {
          playerSim.flipUpright(track);
        }
      },
      toggleTransmission: function () {
        unlockAudio();
        tuning.transmissionMode = tuning.transmissionMode === 'manual' ? 'auto' : 'manual';
        applyAllTuning();
        syncDrawer();
      },
      togglePhotoMode: function () {
        unlockAudio();
        if (!survivalPhotoMgr) return;
        if (replaySys && replaySys.isActive()) {
          const curAll = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
          replaySys.exit(curAll);
        }
        survivalPhotoMgr.togglePhotoMode(
          pipe.camera,
          (pipe && pipe.renderer && pipe.renderer.domElement) || canvas,
          getPhotoModeBounds(),
          getPhotoModeGroundHeight
        );
        const photoOpen = Boolean(survivalPhotoMgr.photo && survivalPhotoMgr.photo.active);
        document.body.classList.toggle('psx-photo-open', photoOpen);
        if (cockpit) {
          const showCk = camIndex === 2 && !onFoot.state.active && !interior && !photoOpen &&
            !(replaySys && replaySys.isActive()) &&
            !(crashCamThermal && crashCamThermal.isCrashActive());
          cockpit.setVisible(showCk);
        }
      },
      toggleReplay: function () {
        unlockAudio();
        if (!replaySys) return;
        if (survivalPhotoMgr && survivalPhotoMgr.photo && survivalPhotoMgr.photo.active) {
          survivalPhotoMgr.togglePhotoMode(
            pipe.camera,
            (pipe && pipe.renderer && pipe.renderer.domElement) || canvas,
            getPhotoModeBounds(),
            getPhotoModeGroundHeight
          );
          document.body.classList.remove('psx-photo-open');
        }
        const allSims = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
        if (replaySys.isActive()) {
          replaySys.exit(allSims);
          if (cockpit) {
            cockpit.setVisible(camIndex === 2 && !onFoot.state.active && !interior && !(crashCamThermal && crashCamThermal.isCrashActive()));
          }
        } else {
          if (cockpit) cockpit.setVisible(false);
          replaySys.enter(allSims, pipe.camera, function () {
            const curAll = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
            replaySys.exit(curAll);
            if (cockpit) {
              cockpit.setVisible(camIndex === 2 && !onFoot.state.active && !interior && !(crashCamThermal && crashCamThermal.isCrashActive()));
            }
          });
        }
      },
      recenterCamera: function () {
        chaseYawOffset = 0.0;
        chasePitch = 0.34;
        chaseDist = 6.6;
        hoodYawOffset = 0.0;
        hoodPitchOffset = 0.0;
        orbitYaw = playerSim ? (playerSim.yaw + 0.65) : 0.65;
        orbitPitch = 0.28;
        orbitDist = 5.4;
        lastCamInputSec = -10.0;
      }
    };

    const touchInput = createTouchControls(actions);
    if (touchInput.active) {
      // phones: half the smoke/dust particles keeps the frame rate up
      const emitAll = particles.emit.bind(particles);
      let emitN = 0;
      particles.emit = function (...a) { if ((emitN++ & 1) === 0) return emitAll(...a); };
    }

    // title screen over the live scene: orbit camera slowly circles the car until Drive
    const MAPS = (root.PSXMapsRegistry && root.PSXMapsRegistry.MAP_LIST) || [];
    camIndex = 3;
    const titleScreen = createTitleScreen({
      onDrive: function () { unlockAudio(); camIndex = 0; if (cockpit) cockpit.setVisible(false); document.body.classList.remove('psx-cockpit'); },
      onVehicle: function (dir = 1) {
        unlockAudio();
        const step = dir === -1 ? -1 : 1;
        const n = VEHICLE_LIST.length;
        const idx = ((VEHICLE_LIST.indexOf(playerSpecKey) + step) % n + n) % n;
        spawnPlayer(VEHICLE_LIST[idx], true);
        return playerSim.spec.name;
      },
      onMap: function (dir = 1) {
        const step = dir === -1 ? -1 : 1;
        const i = MAPS.findIndex(function (m) { return m.id === currentMapId; });
        if (MAPS.length) {
          const nextIdx = ((i + step) % MAPS.length + MAPS.length) % MAPS.length;
          switchMap(MAPS[nextIdx].id);
        }
        return '';
      },
      onOptions: function () { actions.toggleSandbox(); },
      vehicleName: function () { return playerSim ? playerSim.spec.name : ''; },
      mapName: function () { const m = MAPS.find(function (x) { return x.id === currentMapId; }); return m ? m.name : ''; }
    });

    const hud = buildPixelHUD(hudRoot, actions, track);

    if (root.PSXSandboxWeather && root.PSXSandboxWeather.createSandboxDrawer) {
      sandboxDrawer = root.PSXSandboxWeather.createSandboxDrawer(hudRoot, {
        onSelectMap: function (mId) { unlockAudio(); switchMap(mId); },
        onApplySeed: function (v) { if (String(v).trim()) setWorldSeed(String(v).trim()); },
        onNewSeed: function () { setWorldSeed(Math.floor(Math.random() * 4294967295)); },
        onOpenMap: function () {
          if (!minimap) return;
          if (sandboxDrawer) sandboxDrawer.setOpen(false);
          minimap.openFullMap();
        },
        onSelectCar: function (spec) { actions.selectCar(spec); },
        onSelectWeather: function (wId) { unlockAudio(); applyWeather(wId); },
        onSelectAICount: function (cnt) {
          unlockAudio();
          if (aiFleet) {
            aiFleet.rebuildFleet(freshSpawns(track), cnt);
            aiFleet.setXRay(xrayEnabled);
            aiFleet.setHeadlights(headlightsOn);
            applyAllTuning();
            syncDrawer();
          }
        },
        onSelectAIMode: function (m) {
          unlockAudio();
          if (aiFleet) {
            if (aiFleet.getCount() === 0 && m !== 'IDLE') aiFleet.rebuildFleet(freshSpawns(track), 2);
            aiFleet.setMode(m);
            syncDrawer();
          }
        },
        onSpawnProp: function (kind) {
          unlockAudio();
          if (propsManager && playerSim) propsManager.spawnPropInFront(kind, playerSim);
        },
        onResetProps: function () {
          unlockAudio();
          if (propsManager) propsManager.reset();
        },
        onSetGravity: function (g) { tuning.gravityScale = g; applyAllTuning(); syncDrawer(); },
        onSetPower: function (p) { tuning.powerScale = p; applyAllTuning(); syncDrawer(); },
        onSetDamage: function (d) { tuning.damageScale = d; applyAllTuning(); syncDrawer(); },
        onSetSteerAssist: function (v) { tuning.steerAssist = !!v; applyAllTuning(); syncDrawer(); },
        onSetABS: function (v) { tuning.absEnabled = !!v; applyAllTuning(); syncDrawer(); },
        onFlipUpright: function () { actions.flipUpright(); },
        onSetTransmission: function (m) { tuning.transmissionMode = m === 'manual' ? 'manual' : 'auto'; applyAllTuning(); syncDrawer(); },
        onToggleReplay: function () { actions.toggleReplay(); },
        onSpawnBrickWall: function () {
          unlockAudio();
          if (hazardsManager && playerSim) hazardsManager.spawnBrickWallInFront(playerSim);
        },
        onSetPaint: function (hex) {
          unlockAudio();
          playerPaintHex = hex;
          if (playerVis && playerVis.setPaintColor) playerVis.setPaintColor(hex);
          syncDrawer();
        },
        onSetRideHeight: function (scale) {
          unlockAudio();
          tuning.rideHeightScale = scale;
          applyAllTuning();
          syncDrawer();
        },
        onSetTireCompound: function (comp) {
          unlockAudio();
          tuning.tireCompound = comp;
          applyAllTuning();
          syncDrawer();
        },
        onToggleCrashCam: function () { actions.toggleCrashCam(); },
        onToggleThermal: function () { actions.toggleThermalVision(); },
        onSetEngineSwap: function (sw) {
          unlockAudio();
          tuning.engineSwap = sw;
          applyAllTuning();
          syncDrawer();
        },
        onToggleGaragePart: function (part) {
          unlockAudio();
          if (part === 'bullbar') tuning.bullbar = !tuning.bullbar;
          else if (part === 'rollcage') tuning.rollcage = !tuning.rollcage;
          else if (part === 'spoiler') tuning.spoiler = !tuning.spoiler;
          applyAllTuning();
          syncDrawer();
        },
        onToggleTornado: function () {
          unlockAudio();
          if (worldExtrasMgr) {
            const anchor = (onFoot && onFoot.state.active) ? onFoot.state.pos : (playerSim ? playerSim.pos : null);
            worldExtrasMgr.setTornadoActive(!worldExtrasMgr.isTornadoActive(), anchor);
          }
        },
        onToggleWinch: function () {
          unlockAudio();
          if (winchMgr && playerSim) winchMgr.toggleAttach(playerSim, aiFleet ? aiFleet.getAISims() : []);
        },
        onDeploySpikes: function () {
          unlockAudio();
          if (worldExtrasMgr && playerSim) worldExtrasMgr.deploySpikeStripNear(playerSim);
        },
        onToggleSurvival: function () {
          unlockAudio();
          if (!survivalPhotoMgr) return;
          if (survivalPhotoMgr.survival.active) {
            survivalPhotoMgr.stopSurvival();
          } else {
            survivalPhotoMgr.startSurvival(function (wave) {
              if (aiFleet) {
                aiFleet.rebuildFleet(freshSpawns(track), Math.min(8, 1 + wave));
                aiFleet.setMode('POLICE');
                applyAllTuning();
              }
            });
          }
        },
        onTogglePhoto: function () {
          actions.togglePhotoMode();
        }
      });
      syncDrawer();
    }

    function isModalCaptureActive() {
      const photoActive = Boolean(survivalPhotoMgr && survivalPhotoMgr.photo && survivalPhotoMgr.photo.active);
      const replayActive = Boolean(replaySys && replaySys.isActive && replaySys.isActive());
      return photoActive || replayActive;
    }

    // Parte 3: Garage Tuning Overlay modal keys (Digit1..Digit5, Escape/KeyE) & Drive-Up [E] trigger
    window.addEventListener('keydown', function (e) {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      const tgt = e.target;
      if (tgt && (tgt.tagName === 'INPUT' || tgt.tagName === 'TEXTAREA' || tgt.isContentEditable)) return;
      if (shopMenuOpen) {
        if (e.code === 'Escape' || e.code === 'KeyE') {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeShopMenu();
          return;
        }
        if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3' || e.code === 'Digit4' || e.code === 'Digit5' || e.code === 'Digit6') {
          e.preventDefault();
          e.stopImmediatePropagation();
          const itemIdx = Number(e.code.charAt(5)) - 1;
          if (SHOP_CATALOG[itemIdx]) buyShopItem(SHOP_CATALOG[itemIdx].id);
          return;
        }
        if (e.code === 'KeyQ') {
          e.preventDefault();
          e.stopImmediatePropagation();
          useQuickItem();
          return;
        }
        return;
      }
      if (garageMenuOpen) {
        if (e.code === 'Escape' || e.code === 'KeyE') {
          e.preventDefault();
          e.stopImmediatePropagation();
          closeGarageMenu();
          return;
        }
        if (e.code === 'Digit1' || e.code === 'Digit2' || e.code === 'Digit3' || e.code === 'Digit4' || e.code === 'Digit5') {
          e.preventDefault();
          e.stopImmediatePropagation();
          const svcIdx = Number(e.code.charAt(5)) - 1;
          if (GARAGE_SERVICES[svcIdx]) runGarageService(GARAGE_SERVICES[svcIdx].id);
          return;
        }
        return;
      }
      if (e.code === 'KeyQ') {
        if (isModalCaptureActive()) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        useQuickItem();
        return;
      }
      if (e.code !== 'KeyE') return;
      if (isModalCaptureActive()) return;
      if (onFoot.state.active) {
        actions.interact();
      } else if (!interior && playerSim && playerSim.pos && track && track.seamlessInteriors && typeof track.seamlessInteriors.getGarageBayNear === 'function') {
        const nearBay = track.seamlessInteriors.getGarageBayNear(playerSim.pos, 7.5);
        if (nearBay) {
          e.preventDefault();
          e.stopImmediatePropagation();
          openGarageMenu();
        }
      }
    }, true);

    // PROP-95 / PROP-96 / P90: Sanitized input router with preallocated state scratch (0 GC/key)
    const _inputRouterStateScratch = {
      unlockAudio: unlockAudio,
      winchMgr: null,
      playerSim: null,
      aiFleet: null,
      worldExtrasMgr: null,
      survivalPhotoMgr: null,
      camera: pipe.camera,
      canvas: canvas,
      replaySys: null,
      propsManager: null,
      people: null,
      tuning: tuning,
      onFoot: onFoot,
      advanceClock: function (mins) { gameMinute += mins; }
    };
    attachInputRouter({
      keys: keys,
      actions: actions,
      onStopDrag: function () { dragging = false; },
      getState: function () {
        _inputRouterStateScratch.winchMgr = winchMgr;
        _inputRouterStateScratch.playerSim = playerSim;
        _inputRouterStateScratch.aiFleet = aiFleet;
        _inputRouterStateScratch.worldExtrasMgr = worldExtrasMgr;
        _inputRouterStateScratch.survivalPhotoMgr = survivalPhotoMgr;
        _inputRouterStateScratch.camera = pipe.camera;
        _inputRouterStateScratch.replaySys = replaySys;
        _inputRouterStateScratch.propsManager = propsManager;
        _inputRouterStateScratch.people = people;
        return _inputRouterStateScratch;
      }
    });

    function isUiTarget(target) {
      if (!target || !target.closest) return false;
      return !!(target.closest('button') || target.closest('input') || target.closest('#psx-touch') || target.closest('#psx-sandbox-drawer') || target.closest('#psx-replay-bar') || target.closest('#psx-garage-menu') || target.closest('#psx-shop-menu'));
    }

    // Free 360-degree camera orbit & zoom across ALL 4 camera modes (left/right drag + wheel)
    let dragging = false;
    let lastMouseX = 0;
    let lastMouseY = 0;
    let simClockSec = 0;

    canvas.addEventListener('contextmenu', function (e) { e.preventDefault(); });
    window.addEventListener('contextmenu', function (e) {
      if (!isUiTarget(e.target)) e.preventDefault();
    });

    let clickDownX = 0, clickDownY = 0, clickDownSec = -1;
    window.addEventListener('pointerup', function (e) {
      if (e.button !== 0 || clickDownSec < 0 || e.pointerType === 'touch') return;
      const quick = simClockSec - clickDownSec < 0.35;
      const still = Math.abs(e.clientX - clickDownX) + Math.abs(e.clientY - clickDownY) < 8;
      clickDownSec = -1;
      if (quick && still && onFoot.state.active && !isModalCaptureActive()) actions.punch();
    }, { passive: true });
    window.addEventListener('pointerdown', function (e) {
      unlockAudio();
      if (isUiTarget(e.target)) return;
      if (e.button !== 0 && e.button !== 2) return;
      if (e.button === 0) { clickDownX = e.clientX; clickDownY = e.clientY; clickDownSec = simClockSec; }
      dragging = true;
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
      lastCamInputSec = simClockSec;
    }, { passive: true });

    window.addEventListener('pointermove', function (e) {
      if (!dragging) return;
      const dx = e.clientX - lastMouseX;
      const dy = e.clientY - lastMouseY;
      lastMouseX = e.clientX;
      lastMouseY = e.clientY;
      lastCamInputSec = simClockSec;
      if (survivalPhotoMgr && survivalPhotoMgr.photo.active) {
        survivalPhotoMgr.onPhotoMouseDrag(dx, dy);
        return;
      }
      if (replaySys && replaySys.isActive()) {
        replaySys.rotateFreeCam(dx, dy);
        return;
      }
      if (onFoot.state.active) {
        footCamYaw = wrapAngle(footCamYaw - dx * 0.008);
        footCamPitch = clamp(footCamPitch + dy * 0.006, -0.75, 1.1);
        lastCamInputSec = simClockSec;
        return;
      }
      if (camIndex === 0) {
        chaseYawOffset = wrapAngle(chaseYawOffset - dx * 0.008);
        chasePitch = clamp(chasePitch + dy * 0.006, 0.06, 1.15);
      } else if (camIndex === 1 || camIndex === 2) {
        hoodYawOffset = clamp(hoodYawOffset - dx * 0.007, -1.65, 1.65);
        hoodPitchOffset = clamp(hoodPitchOffset - dy * 0.004, -0.25, 0.35);
      } else {
        orbitYaw = wrapAngle(orbitYaw - dx * 0.008);
        orbitPitch = clamp(orbitPitch + dy * 0.006, 0.06, 1.25);
      }
    }, { passive: true });

    function stopDrag() { dragging = false; }
    window.addEventListener('pointerup', stopDrag, { passive: true });
    window.addEventListener('pointercancel', stopDrag, { passive: true });

    window.addEventListener('wheel', function (e) {
      if (isUiTarget(e.target)) return;
      if (survivalPhotoMgr && survivalPhotoMgr.photo.active) {
        survivalPhotoMgr.onPhotoWheel(e.deltaY);
        return;
      }
      if (onFoot.state.active && !footFirstPerson) {
        footCamDist = clamp(footCamDist + e.deltaY * 0.004, 2.2, 6.0);
        lastCamInputSec = simClockSec;
        return;
      }
      if (camIndex === 0) {
        chaseDist = clamp(chaseDist + e.deltaY * 0.005, 5.0, 14.0);
        lastCamInputSec = simClockSec;
      } else if (camIndex === 3) {
        orbitDist = clamp(orbitDist + e.deltaY * 0.005, 2.8, 14.0);
      }
    }, { passive: true });

    // =========================================================================
    // FULL WEB GAMEPAD API SUPPORT (ZERO PER-FRAME ALLOCATIONS + DUAL RUMBLE)
    // =========================================================================
    let gamepadConnected = false;
    let activeGamepadIndex = -1;
    const gpPrevButtons = new Uint8Array(20);
    const gpInput = { throttle: 0, brake: 0, steer: 0, moveY: 0, handbrake: 0, jump: 0, camX: 0, camY: 0 };
    const _rumbleOpts = { startDelay: 0, duration: 120, weakMagnitude: 0, strongMagnitude: 0 };
    let rumbleBusyUntil = 0;
    let lastSuspRumbleSec = -10;
    let lastSurfaceRumbleSec = -10;

    function applyDeadzoneQuad(val, dz) {
      const a = Math.abs(val);
      if (a <= dz) return 0;
      const norm = (a - dz) / (1.0 - dz);
      const curved = norm * (0.45 + 0.55 * norm);
      return val < 0 ? -curved : curved;
    }

    function getActiveGamepad() {
      if (typeof navigator === 'undefined' || typeof navigator.getGamepads !== 'function') return null;
      const pads = navigator.getGamepads();
      if (!pads) return null;
      if (activeGamepadIndex >= 0 && pads[activeGamepadIndex] && pads[activeGamepadIndex].connected) {
        return pads[activeGamepadIndex];
      }
      for (let i = 0; i < pads.length; i++) {
        if (pads[i] && pads[i].connected) {
          activeGamepadIndex = i;
          return pads[i];
        }
      }
      activeGamepadIndex = -1;
      return null;
    }

    function triggerRumble(durationMs, weakMag, strongMag, priority) {
      if (!gamepadConnected) return;
      if (!priority && simClockSec < rumbleBusyUntil) return;
      const gp = getActiveGamepad();
      if (!gp || !gp.vibrationActuator || typeof gp.vibrationActuator.playEffect !== 'function') return;
      _rumbleOpts.startDelay = 0;
      _rumbleOpts.duration = Math.round(clamp(durationMs, 30, 500));
      _rumbleOpts.weakMagnitude = clamp(weakMag, 0, 1);
      _rumbleOpts.strongMagnitude = clamp(strongMag, 0, 1);
      if (priority) {
        rumbleBusyUntil = simClockSec + (_rumbleOpts.duration * 0.001);
      }
      try {
        gp.vibrationActuator.playEffect('dual-rumble', _rumbleOpts);
      } catch (_err) {
        // Ignore unsupported browsers
      }
    }

    window.addEventListener('gamepadconnected', function (e) {
      if (e && e.gamepad) {
        activeGamepadIndex = e.gamepad.index;
        gamepadConnected = true;
      }
    });
    window.addEventListener('gamepaddisconnected', function (e) {
      if (e && e.gamepad && e.gamepad.index === activeGamepadIndex) {
        activeGamepadIndex = -1;
        gamepadConnected = false;
        gpPrevButtons.fill(0);
      }
    });

    function pollGamepad(dt) {
      gpInput.throttle = 0;
      gpInput.brake = 0;
      gpInput.steer = 0;
      gpInput.moveY = 0;
      gpInput.handbrake = 0;
      gpInput.jump = 0;
      gpInput.camX = 0;
      gpInput.camY = 0;

      const gp = getActiveGamepad();
      if (!gp) {
        gamepadConnected = false;
        return;
      }
      gamepadConnected = true;

      const btns = gp.buttons || [];
      const axes = gp.axes || [];

      for (let i = 0; i < btns.length; i++) {
        if (btns[i] && btns[i].pressed) {
          unlockAudio();
          break;
        }
      }

      const lx = axes.length > 0 ? applyDeadzoneQuad(axes[0], 0.12) : 0;
      const ly = axes.length > 1 ? applyDeadzoneQuad(axes[1], 0.14) : 0;
      const dLeft = (btns[14] && btns[14].pressed) ? 1 : 0;
      const dRight = (btns[15] && btns[15].pressed) ? 1 : 0;
      gpInput.steer = Math.abs(lx) > 0.001 ? lx : (dRight - dLeft);

      const rtVal = btns[7] ? (btns[7].value || (btns[7].pressed ? 1 : 0)) : 0;
      const aVal = (btns[0] && btns[0].pressed) ? 1 : 0;
      const ltVal = btns[6] ? (btns[6].value || (btns[6].pressed ? 1 : 0)) : 0;
      const xVal = (btns[2] && btns[2].pressed) ? 1 : 0;

      if (onFoot.state.active) {
        gpInput.moveY = -ly;
        gpInput.jump = aVal;
        gpInput.throttle = rtVal;
        gpInput.brake = ltVal;
        if (xVal && !gpPrevButtons[2]) {
          if (!actions.interact()) actions.toggleOnFoot();
        }
      } else {
        gpInput.throttle = Math.max(rtVal, aVal);
        gpInput.brake = Math.max(ltVal, xVal);
      }
      gpPrevButtons[2] = xVal;

      const bVal = (btns[1] && btns[1].pressed) ? 1 : 0;
      const rbVal = (btns[5] && btns[5].pressed) ? 1 : 0;
      if (onFoot.state.active) {
        // on foot B throws a punch (RB still runs)
        if (bVal && !gpPrevButtons[1]) actions.punch();
        gpPrevButtons[1] = bVal;
        gpInput.handbrake = rbVal;
      } else {
        gpPrevButtons[1] = bVal;
        gpInput.handbrake = Math.max(bVal, rbVal);
      }

      gpInput.camX = axes.length > 2 ? applyDeadzoneQuad(axes[2], 0.14) : 0;
      gpInput.camY = axes.length > 3 ? applyDeadzoneQuad(axes[3], 0.14) : 0;

      const bY = (btns[3] && btns[3].pressed) ? 1 : 0;
      const bLB = (btns[4] && btns[4].pressed) ? 1 : 0;
      const bBack = (btns[8] && btns[8].pressed) ? 1 : 0;
      const bStart = (btns[9] && btns[9].pressed) ? 1 : 0;
      const bR3 = (btns[11] && btns[11].pressed) ? 1 : 0;
      const bDUp = (btns[12] && btns[12].pressed) ? 1 : 0;
      const bDDown = (btns[13] && btns[13].pressed) ? 1 : 0;

      if (bY && !gpPrevButtons[3]) actions.cycleCamera();
      if (bLB && !gpPrevButtons[4]) actions.toggleXRay();
      if (bBack && !gpPrevButtons[8]) actions.toggleSlowMo();
      if (bStart && !gpPrevButtons[9]) actions.resetAll();
      const bL3 = (btns[10] && btns[10].pressed) ? 1 : 0;
      if (bL3 && !gpPrevButtons[10]) actions.toggleOnFoot();
      if (bR3 && !gpPrevButtons[11]) actions.recenterCamera();
      if (bDUp && !gpPrevButtons[12]) actions.toggleCar();
      if (bDDown && !gpPrevButtons[13]) actions.cycleTargetMode();
      gpPrevButtons[10] = bL3;

      gpPrevButtons[3] = bY;
      gpPrevButtons[4] = bLB;
      gpPrevButtons[8] = bBack;
      gpPrevButtons[9] = bStart;
      gpPrevButtons[11] = bR3;
      gpPrevButtons[12] = bDUp;
      gpPrevButtons[13] = bDDown;
      void dt;
    }

    const _camDesired = new THREE.Vector3();
    const _camLook = new THREE.Vector3();
    const _camCurrent = new THREE.Vector3(0, 4, 70);
    let hudTimer = 0.1;
    let particleTimer = 0;

    function resolveZoneName(x, z) {
      const zs = (track && track.zones) || [];
      let best = (track && track.defaultZone) || 'CENTRAL YARD';
      let bestDist = Infinity;
      for (let i = 0; i < zs.length; i++) {
        const zn = zs[i];
        if (zn.minX !== undefined) {
          if (x >= zn.minX && x <= zn.maxX && z >= zn.minZ && z <= zn.maxZ) return zn.name;
          continue;
        }
        const d = hypot2(x - zn.x, z - zn.z);
        if (d < zn.radius && d < bestDist) {
          bestDist = d;
          best = zn.name;
        }
      }
      return best;
    }

    function emitVehicleParticles(sim, tel) {
      const cy = Math.cos(sim.yaw);
      const sy = Math.sin(sim.yaw);
      const fwdX = -sy;
      const fwdZ = -cy;

      if (tel.tireSlip > 0.22 || (tel.surface === 'dirt' && tel.speedKmh > 18)) {
        const kind = tel.surface === 'dirt' ? 'dust' : 'smoke';
        const rx = sim.pos.x - fwdX * 1.25;
        const rz = sim.pos.z - fwdZ * 1.25;
        particles.emit(
          kind,
          rx + (Math.random() - 0.5) * 1.3,
          sim.pos.y - 0.42,
          rz + (Math.random() - 0.5) * 0.3,
          (Math.random() - 0.5) * 0.8,
          0.6 + Math.random() * 0.7,
          (Math.random() - 0.5) * 0.8,
          0.28 + tel.tireSlip * 0.35,
          0.55 + Math.random() * 0.35
        );
      }

      if (tel.steamRate > 0.02) {
        const hx = sim.pos.x + fwdX * 1.65;
        const hz = sim.pos.z + fwdZ * 1.65;
        particles.emit(
          'steam',
          hx + (Math.random() - 0.5) * 0.5,
          sim.pos.y + 0.32,
          hz + (Math.random() - 0.5) * 0.4,
          sim.vel.x * 0.25 + (Math.random() - 0.5) * 0.6,
          1.6 + tel.steamRate * 2.2,
          sim.vel.z * 0.25 + (Math.random() - 0.5) * 0.6,
          0.32 + tel.steamRate * 0.32,
          0.75 + Math.random() * 0.4
        );
      }

      if (tel.nitroActive && particles && particles.emitNitroFlame) {
        const hl = (sim.spec && sim.spec.halfLength) || 2.2;
        const hh = (sim.spec && sim.spec.halfHeight) || 0.68;
        const exX = sim.pos.x - fwdX * hl * 0.96;
        const exY = sim.pos.y - hh * 0.42;
        const exZ = sim.pos.z - fwdZ * hl * 0.96;
        particles.emitNitroFlame(exX, exY, exZ, -fwdX, -fwdZ, sim.vel.x, sim.vel.z);
      }

      if ((tel.hazardType === 'water' || tel.hazardType === 'mud') && tel.speedKmh > 9 && particles && particles.emitWaterSplash) {
        const isMud = tel.hazardType === 'mud';
        const splInt = clamp(tel.speedKmh / 65.0, 0.25, 1.0);
        particles.emitWaterSplash(sim.pos.x, sim.pos.y - 0.32, sim.pos.z, sim.vel.x, sim.vel.z, isMud, splInt);
        if (sim === playerSim && audio && audio.playWaterSplash) audio.playWaterSplash(splInt);
      }

      if (tel.smokeRate > 0.05) {
        const hx = sim.pos.x + fwdX * 1.25;
        const hz = sim.pos.z + fwdZ * 1.25;
        particles.emit(
          'darkSmoke',
          hx + (Math.random() - 0.5) * 0.45,
          sim.pos.y + 0.36,
          hz + (Math.random() - 0.5) * 0.45,
          sim.vel.x * 0.2 + (Math.random() - 0.5) * 0.5,
          1.1 + tel.smokeRate * 1.5,
          sim.vel.z * 0.2 + (Math.random() - 0.5) * 0.5,
          0.35 + tel.smokeRate * 0.35,
          0.85 + Math.random() * 0.4
        );
      }
    }

    function handleImpactEvents(events, isPlayer) {
      if (!events || !events.length) return;
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        const power = clamp((ev.speedMs || 6) / 25.0, 0.2, 1.0);
        if (ev.worldPoint) {
          particles.emitSparkBurst(ev.worldPoint.x, ev.worldPoint.y, ev.worldPoint.z, Math.round(8 + power * 14), power);
        }
        if (audio) audio.triggerImpact(ev.impulse || 4000, !!ev.isCarToCar);
        if (power * 0.35 > camShake) camShake = power * 0.35;
        if ((ev.speedMs || 0) >= 8.0 || (ev.impulse || 0) >= 6000) {
          const cwp = ev.worldPoint || (playerSim && playerSim.pos);
          if (cwp) {
            _crashPos.x = cwp.x; _crashPos.z = cwp.z; crashTimer = Math.max(crashTimer, 1.5);
            if (traffic && typeof traffic.notifyCrash === 'function') traffic.notifyCrash(cwp.x, cwp.z);
            notifySeamlessEvent('crash', cwp.x, cwp.z);
          }
        }
        if (isPlayer) {
          const impScale = clamp((ev.impulse || 0) / 14000, power * 0.65, 1.0);
          triggerRumble(110 + impScale * 240, clamp(impScale * 0.9, 0.25, 1.0), clamp(impScale * 1.05, 0.3, 1.0), true);
          if (ev.isCarToCar && ((ev.speedMs || 0) >= 13.0 || (ev.impulse || 0) >= 11000) && (simClockSec - _lastImpactHeatSec) > 2.5) {
            _lastImpactHeatSec = simClockSec;
            if (!rammedByPolice(ev.worldPoint || playerSim.pos)) escalateIfWitnessedByPolice(55, 'traffic_impact');
          }
          if (crashCamEnabled && crashCamThermal && (ev.speedMs || 0) >= 16.5) {
            crashCamThermal.triggerCrash(ev.worldPoint || playerSim.pos, 'SEVERE IMPACT', playerSim.yaw);
          }
        }
      }
    }

    function handleRealismAndVisualEvents(sim, tel, isPlayer) {
      // 1. Visual events (glass shattering -> 3D flying shards + crystalline shatter audio)
      if (sim && sim.visuals && typeof sim.visuals.consumeVisualEvents === 'function') {
        const vEvs = sim.visuals.consumeVisualEvents();
        for (let i = 0; i < vEvs.length; i++) {
          const ev = vEvs[i];
          if (ev.type === 'glass_shatter') {
            const wp = ev.worldPos || sim.pos;
            if (realismFX) realismFX.spawnGlassShatter(wp.x, wp.y, wp.z, sim.vel.x, sim.vel.z, 24);
            if (audio && audio.playGlassShatter) audio.playGlassShatter(isPlayer ? 1.0 : 0.65);
            if (isPlayer) triggerRumble(120, 0.55, 0.35, false);
          }
        }
      }
      // 2. Systemic mechanical failure events (tire pop, wheel detach, driveshaft snap, fuel explosion)
      const rEvs = tel && tel.realismEvents;
      if (rEvs && rEvs.length && audio) {
        for (let ri = 0; ri < rEvs.length; ri++) {
          const ev = rEvs[ri];
          if (ev.type === 'bov_pssh' && audio.playTurboBov) audio.playTurboBov();
          else if (ev.type === 'glass_shatter') { const wp = ev.worldPoint || sim.pos; if (realismFX && realismFX.spawnGlassShatter) realismFX.spawnGlassShatter(wp.x, wp.y, wp.z, sim.vel.x, sim.vel.z, 34); if (audio && audio.playGlassShatter) audio.playGlassShatter(isPlayer ? 1.0 : 0.7); }
        }
      }
      if (!rEvs || !rEvs.length) return;
      for (let i = 0; i < rEvs.length; i++) {
        const ev = rEvs[i];
        const wp = ev.worldPoint || sim.pos;
        if (ev.type === 'tire_pop') {
          if (audio && audio.playTirePop) audio.playTirePop(isPlayer ? 1.0 : 0.6);
          particles.emit('darkSmoke', wp.x, wp.y + 0.15, wp.z, 0, 1.4, 0, 0.5, 0.65);
          if (isPlayer) triggerRumble(140, 0.7, 0.55, true);
        } else if (ev.type === 'wheel_detach') {
          if (audio && audio.playGadgetThud) audio.playGadgetThud(0.85);
          particles.emitSparkBurst(wp.x, wp.y + 0.15, wp.z, 14, 0.85);
          if (isPlayer) {
            if (0.35 > camShake) camShake = 0.35;
            triggerRumble(220, 0.85, 0.9, true);
          }
        } else if (ev.type === 'driveshaft_snap') {
          if (audio && audio.playDriveshaftSnap) audio.playDriveshaftSnap();
          particles.emitSparkBurst(wp.x, wp.y, wp.z, 10, 0.7);
          if (isPlayer) triggerRumble(180, 0.65, 0.85, true);
        } else if (ev.type === 'backfire') {
          const sy = Math.sin(sim.yaw || 0);
          const cy = Math.cos(sim.yaw || 0);
          if (particles && particles.emitBackfire) {
            particles.emitBackfire(wp.x, wp.y, wp.z, sy, cy, sim.vel.x, sim.vel.z);
          }
          if (isPlayer && audio && audio.playBackfire) audio.playBackfire();
          if (isPlayer) triggerRumble(70, 0.35, 0.25, false);
        } else if (ev.type === 'fuel_explosion') {
          _crashPos.x = wp.x; _crashPos.z = wp.z; crashTimer = Math.max(crashTimer, 2.0);
          if (traffic && typeof traffic.notifyCrash === 'function') traffic.notifyCrash(wp.x, wp.z);
          notifySeamlessEvent('explosion', wp.x, wp.z);
          if (realismFX) realismFX.emitExplosionFireball(wp.x, wp.y, wp.z, particles);
          else if (particles && typeof particles.emitExplosionVolumetric === 'function') particles.emitExplosionVolumetric(wp.x, wp.y, wp.z);
          if (audio && audio.playExplosion) audio.playExplosion(1.0);
          else if (audio && audio.triggerImpact) audio.triggerImpact(18000, true);
          escalateHeat(90, 'fuel_explosion');
          if (0.65 > camShake) camShake = 0.65;
          triggerRumble(420, 1.0, 1.0, true);
          if (isPlayer && crashCamEnabled && crashCamThermal) {
            crashCamThermal.triggerCrash(wp, getStrings('vision').explosion || 'EXPLOSION', sim.yaw);
          }
        } else if (ev.type === 'split_half') {
          if (sim.visuals && sim.visuals.splitVehicleHalf) sim.visuals.splitVehicleHalf(sim.vel);
          if (audio && audio.playExplosion) audio.playExplosion(0.75);
          particles.emitSparkBurst(wp.x, wp.y + 0.2, wp.z, 26, 1.0);
          if (0.6 > camShake) camShake = 0.6;
          if (isPlayer) {
            triggerRumble(380, 1.0, 1.0, true);
            if (crashCamEnabled && crashCamThermal) {
              crashCamThermal.triggerCrash(wp, getStrings('vision').carSplit || 'CAR SPLIT', sim.yaw);
            }
          }
        } else if (ev.type === 'hydrolock') {
          if (particles && particles.emitWaterSplash) particles.emitWaterSplash(wp.x, wp.y, wp.z, 0, 0, false, 1.0);
          if (audio && audio.playWaterSplash) audio.playWaterSplash(1.0);
          if (isPlayer) triggerRumble(260, 0.85, 0.85, true);
        }
      }
    }

    function handleWorldPropEvents(events) {
      if (!events || !events.length) return;
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        const inten = clamp(ev.intensity || 0.7, 0.2, 1.0);
        if (ev.type === 'explosion') {
          const ex = (typeof ev.x === 'number') ? ev.x : (ev.worldPoint ? ev.worldPoint.x : (playerSim && playerSim.pos ? playerSim.pos.x : 0));
          const ez = (typeof ev.z === 'number') ? ev.z : (ev.worldPoint ? ev.worldPoint.z : (playerSim && playerSim.pos ? playerSim.pos.z : 0));
          notifySeamlessEvent('explosion', ex, ez);
          escalateHeat(90, 'barrel_explosion');
          if (audio && audio.playExplosion) audio.playExplosion(inten);
          else if (audio) audio.triggerImpact(16000 * inten, true);
          if (0.55 * inten > camShake) camShake = 0.55 * inten;
          triggerRumble(320, 0.95 * inten, 1.0 * inten, true);
        } else if (ev.type === 'gadget_hit') {
          if (audio && audio.playGadgetThud) audio.playGadgetThud(inten);
          else if (audio) audio.triggerImpact(12000 * inten, true);
          if (0.4 * inten > camShake) camShake = 0.4 * inten;
          triggerRumble(210, 0.7 * inten, 0.9 * inten, true);
        } else if (ev.type === 'prop_hit') {
          if (audio) audio.triggerImpact(3600 * inten, false);
          triggerRumble(85, 0.35 * inten, 0.4 * inten, false);
        }
      }
    }

    // A25 / A38 / P48 / P76 / P77 / P90: Modular camera controller bridge (zero per-frame allocations)
    const _camStateScratch = {
      onFoot: onFoot,
      interior: null,
      keys: keys,
      gpInput: gpInput,
      lastCamInputSec: -10.0,
      simClockSec: 0,
      footCamYaw: 0,
      footCamPitch: 0.2,
      footCamDist: 3.6,
      footFirstPerson: false,
      walkerBody: null,
      interiorCam: null,
      binocularsZoomed: false,
      camShake: 0,
      footCamBlendT: 0,
      FOOT_CAM_BLEND_DUR: FOOT_CAM_BLEND_DUR,
      footCamFromPos: footCamFromPos,
      playerSim: null,
      playerVis: null,
      playerSpecKey: 'sedan90',
      titleOpen: false,
      camIndex: 0,
      chaseYawOffset: 0,
      chasePitch: 0.34,
      chaseDist: 6.6,
      hoodYawOffset: 0,
      hoodPitchOffset: 0,
      orbitYaw: 0.65,
      orbitPitch: 0.28,
      orbitDist: 5.4,
      dragging: false,
      _camDesired: _camDesired,
      _camCurrent: _camCurrent,
      _camLook: _camLook
    };

    function syncCamStateIn() {
      _camStateScratch.interior = interior;
      _camStateScratch.lastCamInputSec = lastCamInputSec;
      _camStateScratch.simClockSec = simClockSec;
      _camStateScratch.footCamYaw = footCamYaw;
      _camStateScratch.footCamPitch = footCamPitch;
      _camStateScratch.footCamDist = footCamDist;
      _camStateScratch.footFirstPerson = footFirstPerson;
      _camStateScratch.walkerBody = walkerBody;
      _camStateScratch.interiorCam = interiorCam;
      _camStateScratch.binocularsZoomed = binocularsZoomed;
      _camStateScratch.camShake = camShake;
      _camStateScratch.footCamBlendT = footCamBlendT;
      _camStateScratch.playerSim = playerSim;
      _camStateScratch.playerVis = playerVis;
      _camStateScratch.playerSpecKey = playerSpecKey;
      _camStateScratch.titleOpen = !!(titleScreen && titleScreen.open);
      _camStateScratch.camIndex = camIndex;
      _camStateScratch.chaseYawOffset = chaseYawOffset;
      _camStateScratch.chasePitch = chasePitch;
      _camStateScratch.chaseDist = chaseDist;
      _camStateScratch.hoodYawOffset = hoodYawOffset;
      _camStateScratch.hoodPitchOffset = hoodPitchOffset;
      _camStateScratch.orbitYaw = orbitYaw;
      _camStateScratch.orbitPitch = orbitPitch;
      _camStateScratch.orbitDist = orbitDist;
      _camStateScratch.dragging = dragging;
    }

    function syncCamStateOut() {
      lastCamInputSec = _camStateScratch.lastCamInputSec;
      footCamYaw = _camStateScratch.footCamYaw;
      footCamPitch = _camStateScratch.footCamPitch;
      interiorCam = _camStateScratch.interiorCam;
      camShake = _camStateScratch.camShake;
      footCamBlendT = _camStateScratch.footCamBlendT;
      chaseYawOffset = _camStateScratch.chaseYawOffset;
      chasePitch = _camStateScratch.chasePitch;
      hoodYawOffset = _camStateScratch.hoodYawOffset;
      hoodPitchOffset = _camStateScratch.hoodPitchOffset;
      orbitYaw = _camStateScratch.orbitYaw;
      orbitPitch = _camStateScratch.orbitPitch;
    }

    function updateFootCamera(dt) {
      syncCamStateIn();
      cameraCtrl.updateFootCamera(dt, _camStateScratch);
      syncCamStateOut();
    }

    function updateCamera(dt) {
      syncCamStateIn();
      cameraCtrl.updateVehicleCamera(dt, _camStateScratch);
      syncCamStateOut();
    }

    const _freeCamFwd = new THREE.Vector3();
    let _frameStartMs = 0;
    let frameEmaMs = 16.67;
    let _frameCcScale = 1.0;
    let _frameFootMove = null;
    let _frameDoorsNear = null;
    let _frameSeamState = null;

    function beforeFrame(rawDt) {
      _frameStartMs = performance.now();
      frameEmaMs = frameEmaMs * 0.88 + clamp(rawDt * 1000, 1, 250) * 0.12;
      const clampedDt = Math.min(Math.max(rawDt, 0), 0.05);

      pollGamepad(clampedDt);

      if (survivalPhotoMgr && survivalPhotoMgr.photo.active) {
        if (audio && audio.setPaused && (!audio.isPaused || !audio.isPaused())) audio.setPaused(true);
        if (cockpit) cockpit.setVisible(false);
        survivalPhotoMgr.updatePhotoCamera(clampedDt, keys, pipe.camera, canvas, getPhotoModeBounds(), getPhotoModeGroundHeight);
        // PROP-29: Camera-guided shadow focus & chunk streamer in Photo Mode
        pipe.camera.getWorldDirection(_freeCamFwd);
        const pFx = pipe.camera.position.x + _freeCamFwd.x * 25;
        const pFy = pipe.camera.position.y + _freeCamFwd.y * 25;
        const pFz = pipe.camera.position.z + _freeCamFwd.z * 25;
        const pYaw = Math.atan2(-_freeCamFwd.x, -_freeCamFwd.z);
        if (track && track.update) track.update(pFx, pFz, pYaw, 0);
        if (pipe.updateSunShadow) pipe.updateSunShadow(pFx, pFy, pFz, _freeCamFwd.x, _freeCamFwd.z);
        const pf = survivalPhotoMgr.PHOTO_FILTERS[survivalPhotoMgr.photo.filterIdx];
        const photoLabel = t('banner', 'photoMode', 'PHOTO MODE');
        setDisplay(statusBanner, 'block');
        setText(statusBanner, photoLabel + ' [O EXIT] | WASD/Q/E FLY | [F] FILTER: ' + pf.name + ' | [H] HIDE HUD');
        pipe.renderer.render(pipe.scene, pipe.camera);
        return false;
      }

      if (replaySys && replaySys.isActive()) {
        if (audio && audio.setPaused && (!audio.isPaused || !audio.isPaused())) audio.setPaused(true);
        if (cockpit) cockpit.setVisible(false);
        const allRep = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
        replaySys.stepReplay(clampedDt, keys, pipe.camera, allRep, (track && track.sampleHeight) ? track.sampleHeight : null);
        // PROP-29: Camera-guided shadow focus & chunk streamer in Replay Mode
        pipe.camera.getWorldDirection(_freeCamFwd);
        const rFx = pipe.camera.position.x + _freeCamFwd.x * 25;
        const rFy = pipe.camera.position.y + _freeCamFwd.y * 25;
        const rFz = pipe.camera.position.z + _freeCamFwd.z * 25;
        const rYaw = Math.atan2(-_freeCamFwd.x, -_freeCamFwd.z);
        if (track && track.update) track.update(rFx, rFz, rYaw, 0);
        if (pipe.updateSunShadow) pipe.updateSunShadow(rFx, rFy, rFz, _freeCamFwd.x, _freeCamFwd.z);
        pipe.renderer.render(pipe.scene, pipe.camera);
        return false;
      }

      simClockSec += clampedDt;
      _frameCcScale = crashCamThermal
        ? crashCamThermal.stepCrashCam(clampedDt, playerSim, pipe.camera, track)
        : 1.0;

      if (audio && audio.setPaused && audio.isPaused && audio.isPaused()) audio.setPaused(false);
      smoothKbThrottle = kbThrottleStep(smoothKbThrottle, (keys.KeyW || keys.ArrowUp) ? 1 : 0, clampedDt);
      const kbThrottle = smoothKbThrottle;
      const kbBrake = (keys.KeyS || keys.ArrowDown) ? 1 : 0;
      const steerL = (keys.KeyA || keys.ArrowLeft) ? 1 : 0;
      const steerR = (keys.KeyD || keys.ArrowRight) ? 1 : 0;
      const curSpdMs = playerSim ? hypot2(playerSim.vel.x, playerSim.vel.z) : 0;
      smoothKbSteer = kbSteerStep(smoothKbSteer, steerR - steerL, curSpdMs, clampedDt);
      const kbHandbrake = keys.Space ? 1 : 0;

      controls.throttle = Math.max(kbThrottle, gpInput.throttle, touchInput.throttle);
      controls.brake = Math.max(kbBrake, gpInput.brake, touchInput.brake);
      controls.steer = Math.abs(gpInput.steer) > 0.001 ? gpInput.steer
        : (Math.abs(touchInput.steer) > 0.001 ? touchInput.steer : smoothKbSteer);
      controls.handbrake = Math.max(kbHandbrake, gpInput.handbrake, touchInput.handbrake);
      controls.nitro = (keys.ShiftLeft || keys.ShiftRight || keys.KeyN) ? 1 : 0;
      _frameFootMove = null;
      if (footNoticeTimer > 0) footNoticeTimer = Math.max(0, footNoticeTimer - clampedDt);
      if (onFoot.state.active) {
        // the parked car holds on its handbrake; the sticks and keys walk relative to footCamYaw
        const mx = clamp(steerR - steerL + gpInput.steer + touchInput.steer, -1, 1);
        const my = clamp(
          ((keys.KeyW || keys.ArrowUp) ? 1 : 0) - kbBrake +
          gpInput.moveY + gpInput.throttle - gpInput.brake +
          (touchInput.moveY || 0) + touchInput.throttle - touchInput.brake,
          -1, 1
        );
        const fx = -Math.sin(footCamYaw), fz = -Math.cos(footCamYaw), rx = Math.cos(footCamYaw), rz = -Math.sin(footCamYaw);
        _footMoveScratch.x = fx * my + rx * mx;
        _footMoveScratch.z = fz * my + rz * mx;
        _footMoveScratch.run = !!(keys.ShiftLeft || keys.ShiftRight || gpInput.handbrake > 0.5 || touchInput.handbrake > 0.5);
        _footMoveScratch.jump = !!(keys.Space || gpInput.jump > 0.5 || (touchInput.jump || 0) > 0.5);
        _frameFootMove = _footMoveScratch;
        if (playerSim && playerSim.parkedHandbrake === false) {
          const cSpd = hypot2((playerSim.vel && playerSim.vel.x) || 0, (playerSim.vel && playerSim.vel.z) || 0);
          if (cSpd < 1.5) playerSim.parkedHandbrake = true;
        }
        controls.throttle = 0; controls.brake = 0; controls.steer = 0; controls.handbrake = (playerSim && playerSim.parkedHandbrake === false) ? 0 : 1; controls.nitro = 0;
      }
      if (titleScreen.open) {
        // gamepad A / right trigger starts from the title; nothing drives the car behind it
        if (gpInput.throttle > 0.5) titleScreen.close();
        controls.throttle = 0; controls.brake = 0; controls.steer = 0; controls.handbrake = 0; controls.nitro = 0;
      }

      return true;
    }

    function stepFixed(fixedDt, lastSubstep) {
      const simDt = fixedDt * (slowMoEnabled ? 0.25 : 1.0) * _frameCcScale;
      // Heavy world systems (streaming, traffic, pedestrians, EMS) run once per rendered frame, on its
      // last fixed substep, with the time of all substeps of that frame. Running them on every substep
      // multiplied their cost exactly when the frame was already late (2-3 substeps), which fed the stutter.
      _worldDtAcc += simDt;
      const worldTick = lastSubstep !== false;
      const worldDt = worldTick ? _worldDtAcc : 0;
      if (worldTick) _worldDtAcc = 0;
      const footMove = _frameFootMove;
      const focus = proofShotActive ? pipe.camera.position : (interior ? interior.door : onFoot.state.active ? onFoot.state.pos : playerSim.pos);
      const focusYaw = onFoot.state.active ? onFoot.state.yaw : playerSim.yaw;
      const frameWorkMs = Math.max(performance.now() - _frameStartMs, _lastFrameWorkMs);
      if (track.update && worldTick) {
        _trackUpdateOptsScratch.gameMinute = gameMinute;
        _trackUpdateOptsScratch.npcBubbles = getNpcBubblesRef();
        _trackUpdateOptsScratch.audio = audio;
        _trackUpdateOptsScratch.lang = getLang();
        track.update(focus.x, focus.z, focusYaw, worldDt, frameWorkMs, _trackUpdateOptsScratch);
      }
      const curNightFactor = getExteriorNightFactor();
      if (!interior && track && track.mats) {
        if (typeof track.mats.updateWater === 'function') track.mats.updateWater(simDt, true);
        if (typeof track.mats.setNightFactor === 'function') track.mats.setNightFactor(curNightFactor);
      }
      if (track.isOutOfBounds && !interior) {
        // in the sea or past the ridge for a second: back onto the nearest road (driving or on foot)
        const oobPos = onFoot.state.active ? onFoot.state.pos : playerSim.pos;
        outOfBoundsSec = track.isOutOfBounds(oobPos.x, oobPos.y, oobPos.z) ? outOfBoundsSec + fixedDt : 0;
        if (outOfBoundsSec > 1.0) {
          outOfBoundsSec = 0;
          const rp = track.respawnPoint(oobPos.x, oobPos.z);
          if (onFoot.state.active) {
            const w = onFoot.state;
            w.pos.x = rp.x; w.pos.z = rp.z;
            w.pos.y = track.getGroundInfo(rp.x, rp.z).height;
            w.vel.x = 0; w.vel.z = 0; w.vy = 0; w.grounded = true;
          } else {
            playerSim.reset({ x: rp.x, y: rp.y, z: rp.z, yaw: rp.yaw });
          }
          flashFade();
        }
      }

      _roadWalkersScratch.length = 0;
      if (onFoot.state.active && !interior) {
        const fp = onFoot.state.pos;
        const gi = track && track.getGroundInfo ? track.getGroundInfo(fp.x, fp.z) : null;
        const inRoad = gi ? (gi.inRoad !== undefined ? !!gi.inRoad : gi.surface === 'asphalt') : false;
        if (inRoad) _roadWalkersScratch.push(fp);
      }
      if (people && !interior) {
        const pInRoad = people.inRoad();
        for (let i = 0; i < pInRoad.length; i++) _roadWalkersScratch.push(pInRoad[i]);
      }
      const roadWalkers = _roadWalkersScratch.length ? _roadWalkersScratch : null;

      const aiFleetSims = aiFleet ? aiFleet.getAISims() : [];
      _promotedSimsScratch.length = 0;
      _aiSimsScratch.length = 0;
      for (let i = 0; i < aiFleetSims.length; i++) _aiSimsScratch.push(aiFleetSims[i]);
      for (let i = 0; i < promoted.length; i++) {
        _promotedSimsScratch.push(promoted[i].sim);
        _aiSimsScratch.push(promoted[i].sim);
      }
      const aiSims = _aiSimsScratch;
      // A16/C04: Step player & AI without duplicate pair collision pass; resolveVehiclePairs runs once symmetrically below
      playerSim.step(simDt, controls, track, null);
      if (aiFleet && !interior) pullNearbyPatrolsIntoChase();
      if (aiFleet && typeof aiFleet.setRetireHandoff === 'function') {
        aiFleet.setRetireHandoff(traffic && typeof traffic.reabsorbPromotedCar === 'function' ? _retireToTraffic : null);
      }
      // on foot, the parked car is just another car the units steer around
      if (onFoot.state.active && playerSim) _promotedSimsScratch.push(playerSim);
      if (aiFleet && !interior) aiFleet.stepAll(simDt, heatTarget(), track, _promotedSimsScratch, roadWalkers, traffic ? traffic.cars() : null, { skipPairResolution: true });
      if (aiFleet && !interior) deployOfficers(simDt);
      if (aiFleet && typeof aiFleet.consumeDispatchEvent === 'function') {
        const dispatchEv = aiFleet.consumeDispatchEvent();
        if (dispatchEv) handlePoliceDispatchEvent(dispatchEv);
      }
      if (_bustedReleaseTimer > 0) {
        _bustedReleaseTimer -= simDt;
        if (_bustedReleaseTimer <= 0) {
          _bustedReleaseTimer = 0;
          if (playerSim) {
            playerSim.fireIntensity = 0;
            playerSim.fireTimer = 0;
            playerSim.exploded = false;
            playerSim.engineSeized = false;
            playerSim.engineHealth = Math.max(playerSim.engineHealth || 0, 0.85);
            playerSim.radiatorHealth = Math.max(playerSim.radiatorHealth || 0, 0.85);
            playerSim.fuelLeak = 0;
            if ('fuelLeakRate' in playerSim) playerSim.fuelLeakRate = 0;
            if (Array.isArray(playerSim.tirePunctured)) playerSim.tirePunctured.fill(false);
            if (Array.isArray(playerSim.tireBlown)) playerSim.tireBlown.fill(false);
            if (Array.isArray(playerSim.tirePressure)) playerSim.tirePressure.fill(1.0);
            if (playerSim.vel) { playerSim.vel.x = 0; playerSim.vel.y = 0; playerSim.vel.z = 0; }
            playerSim.parkedHandbrake = false;
          }
          if (aiFleet && typeof aiFleet.resetPositions === 'function') aiFleet.resetPositions();
        }
      }
      pipe.camera.getWorldDirection(_camFwd);
      pipe.camera.updateMatrixWorld();
      _projScreenScratch.multiplyMatrices(pipe.camera.projectionMatrix, pipe.camera.matrixWorldInverse);
      _frustumScratch.setFromProjectionMatrix(_projScreenScratch);
      _viewDirScratch.x = _camFwd.x;
      _viewDirScratch.z = _camFwd.z;
      _viewDirScratch.frustum = _frustumScratch;
      if (promoted.length && !interior) {
        // Crashed traffic coasts initially; if still drivable after 3.5 s stopped/slow, resumes AI road driving (TRF-01)
        const groundApi = track && track.region && track.region.ground;
        for (let i = promoted.length - 1; i >= 0; i--) {
          const entry = promoted[i];
          const ps = entry.sim;
          const spd = hypot2(ps.vel.x, ps.vel.z);
          const isFlipped = Math.abs(ps.roll || 0) > 1.15 || Math.abs(ps.pitch || 0) > 1.15;
          const isDisabled = !!(ps.disabled || ps.engineSeized || ps.exploded || isFlipped);
          if (!isDisabled) {
            if (spd < 2.0) entry.idleSec += simDt;
            if (entry.idleSec >= 3.5) entry.recoverMode = true;
          } else {
            entry.recoverMode = false;
          }
          // GTA-style: after a real crash the driver gets out. A hothead walks up to argue (and shoves
          // back if the player is on foot); anyone shaken, or facing a wanted player, runs and calls it in.
          if (entry.hitByPlayer && !entry.driverOut && !ps.exploded) {
            entry.settleSec = spd < 1.2 ? entry.settleSec + simDt : 0;
            if (entry.settleSec > 1.3) {
              entry.driverOut = true;
              const dFocus = hypot2(ps.pos.x - focus.x, ps.pos.z - focus.z);
              if (dFocus < 45 && people && typeof people.spawnDriver === 'function') {
                const heat = (aiFleet && typeof aiFleet.getHeatState === 'function') ? aiFleet.getHeatState() : null;
                const stars = heat ? (heat.heatLevel || 0) : 0;
                const temperRoll = ((Math.floor(ps.pos.x * 7.3) ^ Math.floor(ps.pos.z * 3.1)) & 0xff) / 255;
                const shaken = isDisabled || entry.impact > 15 || stars >= 3;
                const mood = !shaken && temperRoll < 0.65 ? 'angry' : 'scared';
                const drv = people.spawnDriver(ps.pos.x, ps.pos.z, ps.yaw || 0, mood);
                if (drv) entry.abandoned = true;
              }
            }
          }
          if (entry.abandoned) entry.recoverMode = false;

          const inp = _promotedInputScratch;
          inp.nitro = 0;
          if (entry.recoverMode && !isDisabled) {
            const fx = -Math.sin(ps.yaw || 0), fz = -Math.cos(ps.yaw || 0);
            let steer = 0;
            let absErr = 0;
            if (groundApi && typeof groundApi.nearestRoadPoint === 'function') {
              entry.roadQueryTimer = (entry.roadQueryTimer || 0) - simDt;
              if (!entry.cachedRoadPt || entry.roadQueryTimer <= 0) {
                entry.cachedRoadPt = groundApi.nearestRoadPoint(ps.pos.x, ps.pos.z, true);
                entry.roadQueryTimer = 0.4;
              }
              const rp = entry.cachedRoadPt;
              if (rp) {
                let rfx = -Math.sin(rp.yaw || 0), rfz = -Math.cos(rp.yaw || 0);
                const dot = rfx * fx + rfz * fz;
                if (!entry.roadDirSign) {
                  entry.roadDirSign = dot < 0 ? -1 : 1;
                } else if (Math.abs(dot) > 0.45) {
                  entry.roadDirSign = dot < 0 ? -1 : 1;
                }
                rfx *= entry.roadDirSign;
                rfz *= entry.roadDirSign;
                // Look 18 m ahead along the road on the right-hand lane (+2.6 m)
                const tx = rp.x + rfx * 18 - rfz * 2.6;
                const tz = rp.z + rfz * 18 + rfx * 2.6;
                const err = wrapAngle(Math.atan2(-(tx - ps.pos.x), -(tz - ps.pos.z)) - (ps.yaw || 0));
                absErr = Math.abs(err);
                steer = clamp(-err * 1.4, -1, 1);
              }
            }
            // Brake if player or another vehicle is directly ahead, plus A14 traffic.queryForwardHazards
            let blockedAhead = false;
            for (let j = -1; j < aiSims.length; j++) {
              const other = j < 0 ? playerSim : aiSims[j];
              if (!other || other === ps || !other.pos) continue;
              const dx = other.pos.x - ps.pos.x, dz = other.pos.z - ps.pos.z;
              if (dx * dx + dz * dz > 16 * 16) continue;
              const along = dx * fx + dz * fz;
              const lat = Math.abs(dx * fz - dz * fx);
              if (along > 0 && along < 12 && lat < 2.5) { blockedAhead = true; break; }
            }
            if (!blockedAhead && traffic && typeof traffic.queryForwardHazards === 'function') {
              _hazardCtxScratch.track = track;
              _hazardCtxScratch.walkers = roadWalkers;
              _hazardCtxScratch.traffic = traffic;
              const haz = traffic.queryForwardHazards(ps.pos.x, ps.pos.z, ps.yaw || 0, spd, _hazardCtxScratch);
              if (haz && (haz.stopForSignal || haz.walkerAhead || haz.gap < 10.5)) {
                blockedAhead = true;
              }
            }
            if (entry.reverseSec > 0) {
              entry.reverseSec = Math.max(0, entry.reverseSec - simDt);
              inp.throttle = 0;
              inp.brake = 0.7;
              inp.handbrake = 0;
              inp.steer = steer >= 0 ? -0.85 : 0.85;
            } else if (blockedAhead) {
              entry.stuckSec = 0;
              inp.throttle = 0;
              inp.brake = spd > 1.5 ? 0.65 : 0;
              inp.handbrake = spd > 1.5 ? 0 : 1;
              inp.steer = steer;
            } else {
              if (spd < 0.8) {
                entry.stuckSec = (entry.stuckSec || 0) + simDt;
                if (entry.stuckSec > 1.6) {
                  entry.stuckSec = 0;
                  entry.reverseSec = 1.1;
                }
              } else {
                entry.stuckSec = 0;
              }
              inp.throttle = absErr > 1.0 ? (spd < 6 ? 0.35 : 0.05) : (spd < 12 ? 0.55 : 0.1);
              inp.brake = spd > 15 ? 0.25 : 0;
              inp.handbrake = 0;
              inp.steer = steer;
            }
          } else {
            // holding brake at a standstill would engage reverse, so park on the handbrake instead
            const moving = spd > 2;
            inp.throttle = 0;
            inp.brake = moving ? 0.35 : 0;
            inp.steer = 0;
            inp.handbrake = moving ? 0 : 1;
          }

          // A16: Step promoted sim without duplicate pair collision pass; resolveVehiclePairs runs once below
          ps.step(simDt, inp, track, null);
          const distToFocus = hypot2(ps.pos.x - focus.x, ps.pos.z - focus.z);
          // same detail rules as police units: engine bay, cabin and suspension only up close
          if (entry.vis) {
            if (typeof entry.vis.setLodLevel === 'function') {
              const farR = (entry.vis.getLodLevel && entry.vis.getLodLevel() === 'far') ? 40 : 45;
              entry.vis.setLodLevel(distToFocus > farR ? 'far' : (distToFocus > 28 ? 'mid' : 'high'));
            }
            if (typeof entry.vis.setCastShadow === 'function') entry.vis.setCastShadow(distToFocus <= 55);
          }
          // A14: Reabsorb recovered promoted car back into ambient kinematic traffic once > 35 m away
          if (entry.recoverMode && !isDisabled && distToFocus > 35 && traffic && typeof traffic.reabsorbPromotedCar === 'function') {
            if (traffic.reabsorbPromotedCar(ps, entry.color)) {
              releasePromoted(promoted.splice(i, 1)[0]);
              continue;
            }
          }
          const toCamX = ps.pos.x - pipe.camera.position.x;
          const toCamZ = ps.pos.z - pipe.camera.position.z;
          const behindCam = (toCamX * _camFwd.x + toCamZ * _camFwd.z) < -0.2 * distToFocus;
          if (
            distToFocus > 260 ||
            (entry.recoverMode && distToFocus > 175) ||
            (behindCam && distToFocus > 95 && (entry.recoverMode || isDisabled || entry.idleSec > 5.0))
          ) {
            releasePromoted(promoted.splice(i, 1)[0]);
          }
        }
      }
      // A16: Symmetric single-phase pairwise vehicle collision resolution
      _allSimsScratch.length = 0;
      if (playerSim) _allSimsScratch.push(playerSim);
      for (let i = 0; i < aiFleetSims.length; i++) _allSimsScratch.push(aiFleetSims[i]);
      for (let i = 0; i < promoted.length; i++) _allSimsScratch.push(promoted[i].sim);
      if (root.VehiclePhysics && root.VehiclePhysics.VehicleSim && typeof root.VehiclePhysics.VehicleSim.resolveVehiclePairs === 'function') {
        root.VehiclePhysics.VehicleSim.resolveVehiclePairs(_allSimsScratch);
      }

      _trafficOtherSimsScratch.length = 0;
      for (let i = 0; i < aiFleetSims.length; i++) _trafficOtherSimsScratch.push(aiFleetSims[i]);
      for (let i = 0; i < promoted.length; i++) _trafficOtherSimsScratch.push(promoted[i].sim);

      // A13: Populate preallocated _worldEventsScratch and pass as 8th arg to traffic.update
      _worldEventsScratch.horns.length = 0;
      _worldEventsScratch.sirens.length = 0;
      _worldEventsScratch.crashes.length = 0;
      _worldEventsScratch.frustum = _frustumScratch;
      _worldEventsScratch.horn = hornTimer > 0 ? _hornPos : null;
      _worldEventsScratch.crash = crashTimer > 0 ? _crashPos : null;
      _worldEventsScratch.siren = null;
      _worldEventsScratch.npcBubbles = getNpcBubblesRef();
      if (hornTimer > 0) _worldEventsScratch.horns.push(_hornPos);
      if (crashTimer > 0) _worldEventsScratch.crashes.push(_crashPos);
      if (!interior && aiFleet && aiFleet.getMode && aiFleet.getMode() === 'POLICE' && aiFleetSims.length > 0) {
        let bestPol = null, bestPolD = 140;
        for (let i = 0; i < aiFleetSims.length; i++) {
          const ps = aiFleetSims[i];
          if (!ps || ps.engineSeized || !ps.pos) continue;
          const d = hypot2(ps.pos.x - focus.x, ps.pos.z - focus.z);
          if (d < bestPolD) { bestPolD = d; bestPol = ps; }
          // every cruiser in earshot clears traffic, not only the closest one (a second unit used
          // to plough through cars that never heard it)
          if (d < 140 && traffic && typeof traffic.notifySiren === 'function') traffic.notifySiren(ps.pos.x, ps.pos.z);
        }
        if (bestPol) {
          _sirenEvtScratch.x = bestPol.pos.x;
          _sirenEvtScratch.z = bestPol.pos.z;
          _worldEventsScratch.siren = _sirenEvtScratch;
          _worldEventsScratch.sirens.push(_sirenEvtScratch);
          if (simClockSec - _lastSirenSeamNotifySec > 2.5) {
            _lastSirenSeamNotifySec = simClockSec;
            notifySeamlessEvent('siren', bestPol.pos.x, bestPol.pos.z);
          }
        }
      }
      const emsWorldSiren = (!interior && ems && typeof ems.getActiveSirenSource === 'function')
        ? ems.getActiveSirenSource()
        : null;
      if (emsWorldSiren && emsWorldSiren.active) {
        _emsSirenEvtScratch.x = emsWorldSiren.x;
        _emsSirenEvtScratch.z = emsWorldSiren.z;
        if (!_worldEventsScratch.siren) _worldEventsScratch.siren = _emsSirenEvtScratch;
        _worldEventsScratch.sirens.push(_emsSirenEvtScratch);
        if (traffic && typeof traffic.notifySiren === 'function') {
          const emsSpd = hypot2(emsWorldSiren.vx || 0, emsWorldSiren.vz || 0);
          const emsYaw = emsSpd > 0.1 ? Math.atan2(-(emsWorldSiren.vx || 0), -(emsWorldSiren.vz || 0)) : 0;
          traffic.notifySiren(emsWorldSiren.x, emsWorldSiren.z, emsYaw, emsSpd, true);
        }
        if (simClockSec - _lastSirenSeamNotifySec > 2.5) {
          _lastSirenSeamNotifySec = simClockSec;
          notifySeamlessEvent('siren', emsWorldSiren.x, emsWorldSiren.z);
        }
      }

      let sharedSigTime = null;
      let trafficHorn = null;
      if (traffic && worldTick) {
        traffic.update(focus.x, focus.z, worldDt, playerSim, _trafficOtherSimsScratch, roadWalkers, _viewDirScratch, _worldEventsScratch);
        if (traffic.getSimTime) sharedSigTime = traffic.getSimTime();
        if (traffic.consumeHorn) {
          trafficHorn = traffic.consumeHorn();
          if (trafficHorn && !interior && audio && typeof audio.playTrafficHorn === 'function') {
            const hdx = trafficHorn.x - focus.x, hdz = trafficHorn.z - focus.z;
            const hDist = hypot2(hdx, hdz);
            if (hDist < 85) {
              _camRightScratch.set(1, 0, 0).applyQuaternion(pipe.camera.quaternion);
              const hPan = clamp((hdx * _camRightScratch.x + hdz * _camRightScratch.z) / Math.max(1, hDist), -1, 1);
              const hPitch = 0.88 + ((Math.abs(Math.floor(trafficHorn.x * 7 + trafficHorn.z * 13)) % 7) * 0.04);
              audio.playTrafficHorn(hDist, hPan, hPitch);
            }
          }
        }
      }
      if (sharedSigTime != null) {
        if (track.setSignalTime) track.setSignalTime(sharedSigTime);
        if (people && people.setSignalTime) people.setSignalTime(sharedSigTime);
      }
      gameMinute += simDt * CLOCK_RATE / 60;
      const stepHeatState = (aiFleet && typeof aiFleet.getHeatState === 'function') ? aiFleet.getHeatState() : null;
      _pedEnv.heatLevel = stepHeatState ? (stepHeatState.heatLevel || 0) : 0;
      _pedEnv.policeSirenActive = Boolean(stepHeatState && stepHeatState.heatLevel > 0 && stepHeatState.activeUnits > 0);
      if (people && !interior && worldTick) {
        // PROP-96: Hoisted zero-allocation wheel pool (no per-frame closure)
        _frameScratch.resetPedWheels();
        const pushWheel = _frameScratch.pushPedWheel;
        if (playerSim && playerSim.pos && Math.abs(playerSim.pos.x - focus.x) <= 160 && Math.abs(playerSim.pos.z - focus.z) <= 160) {
          pushWheel(playerSim.pos.x, playerSim.pos.z, playerSim.yaw, playerSim.spec.halfWidth, playerSim.spec.halfLength, playerSim.vel.x, playerSim.vel.z, true);
        }
        for (let i = 0; i < aiSims.length; i++) {
          const sm = aiSims[i];
          if (!sm || !sm.pos || Math.abs(sm.pos.x - focus.x) > 160 || Math.abs(sm.pos.z - focus.z) > 160) continue;
          pushWheel(sm.pos.x, sm.pos.z, sm.yaw, sm.spec.halfWidth, sm.spec.halfLength, sm.vel.x, sm.vel.z, false);
        }
        if (traffic) {
          const tcs = traffic.cars();
          for (let i = 0; i < tcs.length; i++) {
            const c = tcs[i];
            if (Math.abs(c.x - focus.x) > 160 || Math.abs(c.z - focus.z) > 160) continue;
            pushWheel(c.x, c.z, c.yaw, c.hx, c.hz, -Math.sin(c.yaw) * c.speed, -Math.cos(c.yaw) * c.speed, false);
          }
        }
        const emsPedCol = (ems && typeof ems.getVehicleCollider === 'function') ? ems.getVehicleCollider() : null;
        if (emsPedCol) {
          pushWheel(emsPedCol.x, emsPedCol.z, emsPedCol.yaw, emsPedCol.hw, emsPedCol.hl, emsPedCol.vx, emsPedCol.vz, false);
        }
        hornTimer = Math.max(0, hornTimer - worldDt);
        crashTimer = Math.max(0, crashTimer - worldDt);
        if (keys.KeyY && !onFoot.state.active && playerSim && hornTimer <= 0.18) actions.honk();
        const atmoSt = (atmosphereMgr && atmosphereMgr.getState) ? atmosphereMgr.getState() : null;
        const rainInt = (atmoSt && Number.isFinite(atmoSt.rainIntensity)) ? atmoSt.rainIntensity : (currentWeatherId === 'rain' ? 1.0 : 0);
        const isRaining = !!(currentWeatherId === 'rain' || (atmoSt && atmoSt.rainActive) || rainInt > 0.1);
        const pTelNow = (playerSim && playerSim.getTelemetry) ? playerSim.getTelemetry() : null;
        const pSpd = (playerSim && playerSim.vel) ? hypot2(playerSim.vel.x || 0, playerSim.vel.z || 0) : 0;
        const isBurnout = Boolean(!onFoot.state.active && playerSim && controls.throttle > 0.65 && (controls.brake > 0.35 || controls.handbrake > 0.5 || (pTelNow && (pTelNow.slipRatio || 0) > 0.35)) && pSpd < 14);
        const isSmoking = Boolean(playerSim && ((playerSim.fireIntensity || 0) > 0.05 || (playerSim.coolantTemp || 0) > 106 || (playerSim.radiatorHealth != null && playerSim.radiatorHealth < 0.45)));
        _pedEnv.rain = isRaining;
        _pedEnv.rainIntensity = rainInt;
        _pedEnv.horn = hornTimer > 0 ? _hornPos : (trafficHorn || null);
        _pedEnv.crash = crashTimer > 0 ? _crashPos : null;
        _pedEnv.siren = _worldEventsScratch.siren || null;
        _pedEnv.signalTime = sharedSigTime;
        _pedEnv.openDoors = (track && track.seamlessInteriors && typeof track.seamlessInteriors.getOpenDoorsNear === 'function')
          ? track.seamlessInteriors.getOpenDoorsNear(focus.x, focus.z, 28)
          : null;
        _pedEnv.onPedDoorPass = handlePedDoorPass;
        _pedEnv.playerHorn = hornTimer > 0;
        _pedEnv.playerBurnout = isBurnout;
        _pedEnv.playerSmoking = isSmoking;
        _pedEnv.playerPos = playerSim ? playerSim.pos : null;
        _pedEnv.gameMinute = gameMinute;
        if (playerSim && !onFoot.state.active) {
          // left side of the car (engine forward is -sin/-cos yaw, right is +cos/-sin)
          const sideOff = ((playerSim.spec && playerSim.spec.halfWidth) || 0.95) + 0.7;
          _suspectDoor.x = playerSim.pos.x - Math.cos(playerSim.yaw || 0) * sideOff;
          _suspectDoor.z = playerSim.pos.z + Math.sin(playerSim.yaw || 0) * sideOff;
          _pedEnv.suspectDoor = _suspectDoor;
          _pedEnv.suspectCarSpeed = hypot2(playerSim.vel.x, playerSim.vel.z);
        } else {
          _pedEnv.suspectDoor = null;
          _pedEnv.suspectCarSpeed = 0;
        }
        const pev = people.update(focus.x, focus.z, worldDt, gameMinute, _frameScratch.pedWheels, onFoot.state.active ? onFoot.state.pos : null, _viewDirScratch, _pedEnv);
        for (let i = 0; i < pev.length; i++) {
          const ev = pev[i];
          if (ev.type === 'bark' && ev.text) {
            if (onFoot.state.active || hypot2((ev.x || 0) - focus.x, (ev.z || 0) - focus.z) < 16) {
              showSubtitle((ev.role ? ev.role.toUpperCase() + ': ' : '') + ev.text, 2.4, ev.kind === 'panic');
            }
            continue;
          }
          if (ev.type === 'emergency_call') {
            if (ems && typeof ems.dispatch === 'function') ems.dispatch(ev.x, ev.z, ev.victimId);
            showSubtitle(t('subtitle', 'witness911', 'WITNESS CALLING 911...'), 3.4, true);
            continue;
          }
          if (ev.type === 'wanted_alert') {
            showSubtitle(t('subtitle', 'witnessPolice', 'POLICE DISPATCHED TO YOUR LOCATION'), 3.4, true);
            escalateHeat(100, 'witness', Number.isFinite(ev.x) ? { x: ev.x, z: ev.z } : null);
            continue;
          }
          // shoved twice, a scared passer-by calls the police on the player (one star, search starts there)
          // an officer on foot caught up with the player: arrested
          if (ev.type === 'officer_grab') {
            // on foot, or pulled out of a car that is standing still at the driver's door
            const canGrab = onFoot.state.active || (playerSim && hypot2(playerSim.vel.x, playerSim.vel.z) < 2.0);
            if (canGrab && aiFleet && typeof aiFleet.arrest === 'function' && aiFleet.arrest()) handlePoliceDispatchEvent('busted');
            continue;
          }
          // a bag snatch on the pavement nearby, and the end of it
          if (ev.type === 'street_crime') {
            streetCrimeCount++;
            showSubtitle(t('subtitle', 'streetCrime', 'STOP, THIEF!'), 2.2, false);
            continue;
          }
          if (ev.type === 'thief_stopped') {
            if (ev.byPlayer) { thievesStopped++; showSubtitle(t('subtitle', 'thiefStoppedPlayer', 'YOU STOPPED THE THIEF'), 2.6, false); }
            else showSubtitle(t('subtitle', 'thiefCaught', 'THE POLICE CAUGHT THE THIEF'), 2.4, false);
            continue;
          }
          if (ev.type === 'driver_bang') {
            if (!onFoot.state.active && playerSim) { camShake = Math.max(camShake, 0.08); if (audio && audio.playBodyImpact) audio.playBodyImpact(0.18); }
            continue;
          }
          if (ev.type === 'assault_call') {
            showSubtitle(t('subtitle', 'witnessPolice', 'POLICE DISPATCHED TO YOUR LOCATION'), 3.4, true);
            escalateHeat(40, ev.kind || 'assault', Number.isFinite(ev.x) ? { x: ev.x, z: ev.z } : null);
            continue;
          }
          // ...or a hothead shoves the player back
          // someone fighting the player lands a punch
          if (ev.type === 'ped_punch') {
            const w = onFoot.state;
            if (w.active && w.down <= 0 && hypot2(w.pos.x - ev.x, w.pos.z - ev.z) < 1.6) {
              w.vel.x += (ev.dx || 0) * 2.2;
              w.vel.z += (ev.dz || 0) * 2.2;
              w.staggerT = Math.max(w.staggerT || 0, 0.3);
              camShake = Math.max(camShake, 0.14);
              if (audio && audio.playBodyImpact) audio.playBodyImpact(0.3);
              w.hp = Math.max(0, w.hp - (ev.damage || 8));
              if (w.hp <= 12) {
                // beaten: down on the ground for a moment, and they walk off satisfied
                w.hp = 25;
                w.down = 3.2;
                w.downYaw = Math.atan2(ev.dx || 0, ev.dz || 1);
                melee.cancel();
                if (people && typeof people.endFightsNear === 'function') people.endFightsNear(w.pos.x, w.pos.z, 18);
              }
            }
            continue;
          }
          if (ev.type === 'ped_shove') {
            if (onFoot.state.active && onFoot.state.down <= 0) {
              onFoot.state.vel.x += (ev.dx || 0) * 4.2;
              onFoot.state.vel.z += (ev.dz || 0) * 4.2;
              onFoot.state.staggerT = Math.max(onFoot.state.staggerT || 0, 0.45);
              camShake = Math.max(camShake, 0.12);
              if (audio && audio.playBodyImpact) audio.playBodyImpact(0.25);
            }
            continue;
          }
          if (ev.type === 'splash') {
            if (realismFX && realismFX.spawnWaterSplash) realismFX.spawnWaterSplash(ev.x, ev.y, ev.z, ev.intensity || 1.0);
            continue;
          }
          if (ev.heavy || ev.tier === 'medium') { _crashPos.x = ev.x; _crashPos.z = ev.z; crashTimer = Math.max(crashTimer, ev.heavy ? 1.8 : 1.0); }
          if (!ev.player) continue;
          const isLight = ev.tier === 'light';
          if (ev.heavy && (simClockSec - _lastImpactHeatSec) > 2.0) {
            _lastImpactHeatSec = simClockSec;
            escalateIfWitnessedByPolice(55, 'pedestrian_impact');
          }
          camShake = Math.max(camShake, ev.heavy ? 0.32 : isLight ? 0.10 : 0.22);
          if (audio) {
            const impAmt = Math.min(0.85, (isLight ? 0.22 : ev.speed / 22));
            if (audio.playBodyImpact) audio.playBodyImpact(impAmt);
            if (audio.playNpcReaction) audio.playNpcReaction(isLight ? 'startle' : 'hit');
          }
          if (playerSim && playerSim.vel) {
            const carMass = (playerSim.spec && playerSim.spec.mass) || 1400;
            const impulseFactor = ev.heavy ? 1.35 : isLight ? 0.45 : 1.0;
            const decel = Math.max(0.84, 1 - (75 / carMass) * impulseFactor);
            playerSim.vel.x *= decel;
            playerSim.vel.z *= decel;
          }
        }
      }
      if (ems && !interior && worldTick && typeof ems.update === 'function') {
        const emsEvents = ems.update(worldDt, focus.x, focus.z, _pedEnv);
        if (emsEvents && emsEvents.length) {
          for (let ei = 0; ei < emsEvents.length; ei++) {
            const eEv = emsEvents[ei];
            if (eEv.type === 'ems_arrived') showSubtitle(t('subtitle', 'emsArrived'), 3.2, false);
            else if (eEv.type === 'ems_treated') showSubtitle(t('subtitle', 'emsTreated'), 3.4, false);
            else if (eEv.type === 'ems_aborted') showSubtitle(t('subtitle', 'emsAborted'), 3.2, true);
          }
        }
      }
      const emsCol = (ems && typeof ems.getVehicleCollider === 'function') ? ems.getVehicleCollider() : null;
      // A24: Query track.doorsNear ONCE per step and reuse for minimap + door interaction
      const frameDoorsNear = (onFoot.state.active && !interior && !activeRoofAccess && track && track.doorsNear)
        ? track.doorsNear(focus.x, focus.z)
        : null;
      _frameDoorsNear = frameDoorsNear;
      if (onFoot.state.active && footMove) {
        _frameScratch.resetFootBumps();
        if (!interior) {
          if (playerSim && playerSim.pos && Math.abs(playerSim.pos.x - focus.x) <= 12 && Math.abs(playerSim.pos.z - focus.z) <= 12) {
            const ph = (playerSim.spec && (playerSim.spec.bodyHeight || (playerSim.spec.mass > 4000 ? 2.4 : 1.42))) || 1.42;
            pushFootBump(playerSim.pos.x, playerSim.pos.y, playerSim.pos.z, playerSim.yaw, playerSim.spec.halfWidth, playerSim.spec.halfLength, ph, playerSim.vel.x, playerSim.vel.z, playerSim, (playerSim.angVel && playerSim.angVel.y) || 0);
          }
          for (let i = 0; i < aiSims.length; i++) {
            const sm = aiSims[i];
            if (!sm || !sm.pos || Math.abs(sm.pos.x - focus.x) > 12 || Math.abs(sm.pos.z - focus.z) > 12) continue;
            const ah = (sm.spec && (sm.spec.bodyHeight || (sm.spec.mass > 4000 ? 2.4 : 1.42))) || 1.42;
            pushFootBump(sm.pos.x, sm.pos.y, sm.pos.z, sm.yaw, sm.spec.halfWidth, sm.spec.halfLength, ah, sm.vel.x, sm.vel.z, sm, (sm.angVel && sm.angVel.y) || 0);
          }
          if (traffic) {
            const tc = traffic.cars();
            for (let i = 0; i < tc.length; i++) {
              const c = tc[i];
              if (Math.abs(c.x - focus.x) > 12 || Math.abs(c.z - focus.z) > 12) continue;
              const ty = (typeof c.y === 'number') ? c.y : (track && track.getGroundInfo ? track.getGroundInfo(c.x, c.z).height : focus.y);
              pushFootBump(c.x, ty, c.z, c.yaw, c.hx, c.hz, c.h || 1.45, -Math.sin(c.yaw) * c.speed, -Math.cos(c.yaw) * c.speed, c.id != null ? c.id : c, c.yawRate || 0);
            }
          }
          if (emsCol && Math.abs(emsCol.x - focus.x) <= 12 && Math.abs(emsCol.z - focus.z) <= 12) {
            pushFootBump(emsCol.x, emsCol.y, emsCol.z, emsCol.yaw, emsCol.hw, emsCol.hl, 2.25, emsCol.vx, emsCol.vz, 'ems_ambulance', emsCol.yawRate || 0);
          }
        }
        // PROP-091: Smooth 0.35 s door-open boarding animation into vehicle
        if (boardingTarget) {
          boardingT -= simDt;
          const u = clamp(1 - boardingT / 0.35, 0, 1);
          const s = u * u * (3 - 2 * u);
          const w = onFoot.state;
          w.pos.x = boardingStart.x + (boardingTarget.x - boardingStart.x) * s;
          w.pos.z = boardingStart.z + (boardingTarget.z - boardingStart.z) * s;
          w.yaw = boardingTarget.yaw;
          w.speed = 2.4;
          w.phase += simDt * 7.5;
          if (boardingT <= 0) {
            boardingTarget = null;
            if (playerSim) playerSim.parkedHandbrake = false;
            if (audio && audio.playDoorFoley) audio.playDoorFoley('car_close');
            leaveOnFoot();
            flashFade();
          }
        }
        const activeFootTrack = interior || (activeRoofAccess ? _roofTrackWrapper : track);
        const fev = boardingTarget ? null : onFoot.step(simDt, footMove, activeFootTrack, _frameScratch.footBumps, (interior || activeRoofAccess) ? null : (propsManager ? propsManager.props : null));
        if (onFoot.state.down > 0 || onFoot.state.seated) melee.cancel();
        if (melee.state.justStarted) { melee.state.justStarted = false; if (!interior && !activeRoofAccess) meleeLockOn(); }
        const swing = melee.step(simDt);
        if (swing && people && !interior && !activeRoofAccess && typeof people.strikeFromPlayer === 'function') {
          const w = onFoot.state;
          const res = people.strikeFromPlayer(w.pos.x, w.pos.y, w.pos.z, w.yaw, MELEE.REACH, swing.damage, swing.heavy);
          if (res.hit) {
            camShake = Math.max(camShake, swing.heavy ? 0.16 : 0.08);
            if (audio && audio.playBodyImpact) audio.playBodyImpact(swing.heavy ? 0.55 : 0.32);
            const where = { x: res.x, z: res.z };
            if (traffic && typeof traffic.notifyViolence === 'function') traffic.notifyViolence(res.x, res.z);
            if (res.thief) { if (res.killed) escalateIfWitnessedByPolice(240, 'assault'); }
            else if (res.officer) escalateHeat(140, 'assault_officer', where);
            else if (res.copSaw) escalateHeat(res.killed ? 240 : res.ko ? 90 : 60, 'assault', where);
            else escalateIfWitnessedByPolice(res.killed ? 240 : res.ko ? 90 : 45, 'assault');
          }
        }
        // PROP-91: Surface-aware footsteps synced to on_foot stride phase
        if (audio && audio.playFootstep && onFoot.state.grounded && !onFoot.state.seated && onFoot.state.down <= 0 && onFoot.state.speed > 0.45) {
          const stepIdx = Math.floor(onFoot.state.phase / Math.PI);
          if (stepIdx !== _lastFootStepIdx) {
            _lastFootStepIdx = stepIdx;
            let footSurf = 'asphalt';
            if (interior) {
              footSurf = interior.surface || 'tile';
            } else if (activeRoofAccess) {
              footSurf = 'concrete';
            } else if (track && typeof track.getGroundInfo === 'function') {
              const gi = track.getGroundInfo(onFoot.state.pos.x, onFoot.state.pos.z);
              if (gi && gi.surface) footSurf = gi.surface;
            }
            audio.playFootstep(footSurf, onFoot.state.speed > 3.2);
          }
        }
        // A22: Auto-exit roof access if player falls > 4.0 m below the roof deck
        if (activeRoofAccess && !interior) {
          const deckY = activeRoofAccess.deckY != null ? activeRoofAccess.deckY : activeRoofAccess.roofY;
          if (onFoot.state.pos.y < deckY - 4.0) {
            binocularsZoomed = false;
            clearRoofAccess();
          }
        }
        const lookYaw = footFirstPerson ? footCamYaw : onFoot.state.yaw;
        const doorCols = (!interior && !activeRoofAccess && track) ? (typeof track.collidersNear === 'function' ? track.collidersNear(focus.x, focus.z) : track.colliders) : null;
        nearDoor = frameDoorsNear ? doorNear(frameDoorsNear, focus.x, focus.z, lookYaw, 1.85, doorCols, onFoot.state.pos.y) : null;
        nearBench = (!interior && !activeRoofAccess && !onFoot.state.seated) ? findNearestBench(focus.x, focus.z) : null;
        nearInteriorProp = interior ? findNearestInteriorProp() : null;
        nearRoofProp = (activeRoofAccess && !interior) ? findNearestRoofProp() : null;
        if (interior) {
          if (interior.setExteriorNight) interior.setExteriorNight(curNightFactor, gameMinute);
          if (interior.updateWindowParallax) interior.updateWindowParallax(pipe.camera.position, gameMinute, curNightFactor);
          if (typeof interior.updateOccupants === 'function') {
            const occRes = interior.updateOccupants(simDt, onFoot.state.pos);
            if (occRes && occRes.playerPush) {
              onFoot.state.pos.x += occRes.playerPush.dx || 0;
              onFoot.state.pos.z += occRes.playerPush.dz || 0;
            }
          }
        }
        if (keeperBody && interior && interior.keeper) {
          const wPos = onFoot.state.pos;
          const kdx = wPos.x - interior.keeper.x, kdz = wPos.z - interior.keeper.z;
          const kDist = hypot2(kdx, kdz);
          let targetHeadYaw = 0;
          if (kDist > 0.2 && kDist < 5.5) {
            const worldAim = Math.atan2(-kdx, -kdz);
            targetHeadYaw = clamp(wrapAngle(worldAim - interior.keeper.yaw), -0.85, 0.85);
          }
          keeperHeadYaw += (targetHeadYaw - keeperHeadYaw) * Math.min(1, simDt * 5.0);
          _frameScratch.poseOpts.idleTime = simClockSec;
          _frameScratch.poseOpts.headYaw = keeperHeadYaw;
          keeperBody.pose(0, 0, _frameScratch.poseOpts);
        }
        // PROP-086/C02: Sync patron mesh transforms & headYaw directly from interior.patrons[i] (simulated by updateOccupants)
        const patrons = interior && interior.patrons ? interior.patrons : null;
        for (let i = 0; i < patronBodies.length; i++) {
          const pb = patronBodies[i];
          const pt = patrons && patrons[i] ? patrons[i] : null;
          let walkAmp = 0;
          if (pt) {
            const prevX = pb.x, prevZ = pb.z;
            pb.x = pt.x;
            pb.z = pt.z;
            pb.yaw = pt.yaw;
            pb.seated = !!pt.seated;
            const moved = hypot2(pb.x - prevX, pb.z - prevZ);
            if (!pb.seated && moved > 1e-4) {
              pb.walkPhase += simDt * 4.2;
              walkAmp = 0.42;
            }
            pb.mesh.root.position.set(pb.x, interior.floorY, pb.z);
            pb.mesh.root.rotation.y = pb.yaw;
            pb.headYaw = typeof pt.headYaw === 'number' ? pt.headYaw : 0;
          }
          _patronPoseMod.counterIdle = !pb.seated && walkAmp < 0.05;
          _patronPoseMod.sit = pb.seated ? 1 : 0;
          _patronPoseMod.idleTime = simClockSec + pb.phase;
          _patronPoseMod.headYaw = pb.headYaw;
          pb.mesh.pose(pb.walkPhase, walkAmp, _patronPoseMod);
        }
        if (fev && fev.type === 'fatal_hit') {
          camShake = Math.max(camShake, 0.55);
          if (audio) {
            if (audio.playBodyImpact) audio.playBodyImpact(1.0);
            if (audio.playNpcReaction) audio.playNpcReaction('hit');
          }
          flashFade();
          const rp = (track && track.respawnPoint) ? track.respawnPoint(onFoot.state.pos.x, onFoot.state.pos.z) : null;
          if (rp) {
            onFoot.state.pos.x = rp.x + 4.5;
            onFoot.state.pos.z = rp.z;
            onFoot.state.pos.y = track.getGroundInfo(onFoot.state.pos.x, onFoot.state.pos.z).height;
          }
          if (typeof onFoot.heal === 'function') onFoot.heal(100);
          footNoticeText = t('prompts', 'criticalImpact');
          footNoticeTimer = 3.0;
        } else if (fev && fev.type === 'hit') {
          camShake = Math.max(camShake, 0.35);
          if (audio) {
            if (audio.playBodyImpact) audio.playBodyImpact(Math.min(1, fev.speed / 15));
            if (audio.playNpcReaction) audio.playNpcReaction('hit');
          }
        } else if (fev && fev.type === 'water_respawn') {
          flashFade();
          footNoticeText = t('prompts', 'waterTooDeep');
          footNoticeTimer = 2.2;
        }
        if (walkerBody) {
          const w = onFoot.state;
          walkerBody.root.position.set(w.pos.x, w.pos.y, w.pos.z);
          if (w.down > 0) {
            walkerFallBlend = Math.min(1, walkerFallBlend + simDt * 5.0);
            walkerBody.root.rotation.set(0, w.downYaw + Math.PI, 0);
            if (walkerBody.setFallPitch) walkerBody.setFallPitch(-Math.PI / 2 * walkerFallBlend, 0.24 * walkerFallBlend);
            _walkerRagdollMod.ragdoll = Math.max(0.05, walkerFallBlend);
            _walkerRagdollMod.ragdollTime = Math.max(0, 2.2 - w.down);
            _walkerRagdollMod.airborne = false;
            _walkerRagdollMod.idleTime = simClockSec;
            _walkerRagdollMod.faceExpr = (w && typeof w.faceExpr === 'number') ? w.faceExpr : 2;
            walkerBody.pose(0, 0, _walkerRagdollMod);
          } else if (walkerFallBlend > 0.001) {
            walkerFallBlend = Math.max(0, walkerFallBlend - simDt * 3.2);
            const standYaw = wrapAngle(w.yaw + wrapAngle((w.downYaw + Math.PI) - w.yaw) * walkerFallBlend);
            walkerBody.root.rotation.set(0, standYaw, 0);
            if (walkerBody.setFallPitch) walkerBody.setFallPitch(-Math.PI / 2 * walkerFallBlend, 0.24 * walkerFallBlend);
            _walkerRagdollMod.ragdoll = walkerFallBlend * 0.45;
            _walkerRagdollMod.ragdollTime = 0;
            _walkerRagdollMod.airborne = false;
            _walkerRagdollMod.idleTime = simClockSec;
            _walkerRagdollMod.faceExpr = (w && typeof w.faceExpr === 'number') ? w.faceExpr : 2;
            walkerBody.pose(w.phase, onFoot.gait() * (1 - walkerFallBlend), _walkerRagdollMod);
          } else {
            walkerBody.root.rotation.set(0, w.yaw, 0);
            if (walkerBody.setFallPitch) walkerBody.setFallPitch(0, 0);
            // PROP-20 / PROP-090 / A07: Forward rainPose, umbrella, flashlight, faceExpr, stagger, tired, sit, lookYaw
            const isRainingNow = !!(_pedEnv.rain || currentWeatherId === 'rain');
            const isNightNow = curNightFactor > 0.55;
            _walkerPoseMod.airborne = !!(w && w.airborne);
            _walkerPoseMod.idleTime = simClockSec;
            const isIndoorsNow = Boolean(interior || (_frameSeamState && _frameSeamState.indoorBlend > 0.5));
            _walkerPoseMod.rainPose = (!isIndoorsNow && isRainingNow) ? 1 : 0;
            _walkerPoseMod.stagger = (w && w.staggerT > 0) ? Math.min(1, w.staggerT * 1.5) : 0;
            _walkerPoseMod.tired = (w && typeof w.stamina === 'number' && w.stamina < 0.25) ? (1 - w.stamina / 0.25) : 0;
            _walkerPoseMod.lookYaw = (w && typeof w.lookYaw === 'number') ? w.lookYaw : 0;
            _walkerPoseMod.umbrella = (!isIndoorsNow && (isRainingNow || (w && w.umbrella))) ? 1 : 0;
            _walkerPoseMod.flashlight = (!isIndoorsNow && isNightNow) ? 1 : 0;
            _walkerPoseMod.faceExpr = (w && typeof w.faceExpr === 'number') ? w.faceExpr : 0;
            _walkerPoseMod.sit = (w && w.seated) ? 1 : 0;
            const mp = melee.pose();
            _walkerPoseMod.punch = mp.punch; _walkerPoseMod.punchSide = mp.punchSide; _walkerPoseMod.guard = mp.guard;
            walkerBody.pose(w.phase, onFoot.gait(), _walkerPoseMod);
          }
        }
      }
      // PROP-091: Smooth physical car door hinge swing during enter/exit transition
      if (_doorAnimTimer > 0 && playerSim) {
        _doorAnimTimer = Math.max(0, _doorAnimTimer - simDt);
        const swing = Math.sin(clamp(_doorAnimTimer / 0.45, 0, 1) * Math.PI) * 1.05;
        if (_doorAnimSide < 0) playerSim.doorLAngle = Math.max(playerSim.doorLAngle || 0, swing);
        else playerSim.doorRAngle = Math.max(playerSim.doorRAngle || 0, swing);
        if (_doorAnimTimer === 0 && !playerSim.doorLUnlatched && _doorAnimSide < 0) playerSim.doorLAngle = 0;
        if (_doorAnimTimer === 0 && !playerSim.doorRUnlatched && _doorAnimSide > 0) playerSim.doorRAngle = 0;
      }
      debrisManager.step(simDt, track);

      _allSimsScratch.length = 0;
      if (playerSim) _allSimsScratch.push(playerSim);
      for (let i = 0; i < aiSims.length; i++) _allSimsScratch.push(aiSims[i]);
      const allSims = _allSimsScratch;
      if (replaySys) replaySys.recordFrame(simDt, allSims);
      if (propsManager) {
        const propEvs = propsManager.step(simDt, allSims, particles);
        handleWorldPropEvents(propEvs);
      }
      if (hazardsManager) {
        const hazEvs = hazardsManager.step(simDt, allSims, particles, realismFX);
        for (let i = 0; i < hazEvs.length; i++) {
          const he = hazEvs[i];
          if (he.type === 'brick_smash') {
            if (audio && audio.playBrickSmash) audio.playBrickSmash(he.intensity || 0.8);
            if (0.28 > camShake) camShake = 0.28;
            if (he.isPlayer) triggerRumble(140, 0.65, 0.75, true);
          } else if (he.type === 'glass_barrier_shatter') {
            if (audio && audio.playGlassShatter) audio.playGlassShatter(he.intensity || 0.9);
            if (he.isPlayer) triggerRumble(110, 0.5, 0.35, false);
          }
        }
      }

      if (winchMgr) {
        winchMgr.setReelIn(!!keys.KeyJ);
        winchMgr.update(simDt, playerSim);
      }
      let extrasState;
      if (worldExtrasMgr) {
        extrasState = worldExtrasMgr.update(simDt, allSims, pipe.camera, !!interior);
        if (audio && audio.updateTornadoWind) {
          audio.updateTornadoWind((extrasState.tornadoActive && !interior) ? Math.max(0.18, extrasState.tornadoProximity) : 0, extrasState.tornadoPos || null);
        }
      }
      if (survivalPhotoMgr) {
        survivalPhotoMgr.updateJumpTracker(simDt, playerSim);
        survivalPhotoMgr.updateSurvival(simDt, playerSim, aiSims, function (wave) {
          if (aiFleet) {
            aiFleet.rebuildFleet(freshSpawns(track), Math.min(8, 1 + wave));
            aiFleet.setMode('POLICE');
            applyAllTuning();
          }
        });
      }

      if (onFoot && onFoot.state && onFoot.state.sprintBoostTimer > 0) {
        onFoot.state.sprintBoostTimer = Math.max(0, onFoot.state.sprintBoostTimer - simDt);
        if (onFoot.state.sprintBoostTimer > 0) {
          onFoot.state.stamina = Math.max(onFoot.state.stamina || 0, 0.92);
        }
      }
      const activeCtrStep = playerEconomy.getActiveContract();
      if (activeCtrStep) {
        activeCtrStep.elapsedSec = (activeCtrStep.elapsedSec || 0) + simDt;
        const cpx = onFoot.state.active ? onFoot.state.pos.x : (playerSim && playerSim.pos ? playerSim.pos.x : focus.x);
        const cpz = onFoot.state.active ? onFoot.state.pos.z : (playerSim && playerSim.pos ? playerSim.pos.z : focus.z);
        const cDist = hypot2(activeCtrStep.targetX - cpx, activeCtrStep.targetZ - cpz);
        if (cDist <= 9.5) {
          const compRes = playerEconomy.completeActiveContract();
          contractBeaconGroup.visible = false;
          if (audio && typeof audio.playAlertCue === 'function') audio.playAlertCue('ui_click');
          else if (audio && typeof audio.playGarageService === 'function') audio.playGarageService('repair');
          const compFmt = t('contract.completedFmt');
          const compMsg = compFmt
            ? compFmt.replace('{reward}', String(compRes.reward || 0))
            : ((t('contract.completed') || 'CONTRACT COMPLETE! +$') + (compRes.reward || 0));
          showSubtitle(compMsg, 3.6, false);
          if (shopMenuOpen) refreshShopMenu();
          if (garageMenuOpen) refreshGarageMenu();
        } else if (activeCtrStep.elapsedSec >= (activeCtrStep.timeLimitSec || 150)) {
          activeCtrStep.status = 'expired';
          contractBeaconGroup.visible = false;
          showSubtitle(t('contract.expired') || 'CONTRACT EXPIRED', 3.4, true);
        }
      }
      const pTel = playerSim.getTelemetry();
      handleImpactEvents(pTel.lastEvents, true);
      handleRealismAndVisualEvents(playerSim, pTel, true);
      for (let i = 0; i < aiSims.length; i++) {
        const aTel = aiSims[i].getTelemetry();
        handleImpactEvents(aTel.lastEvents, false);
        handleRealismAndVisualEvents(aiSims[i], aTel, false);
      }

      // Suspension bottom-out & dirt/bump haptic rumble feedback
      if (gamepadConnected) {
        const restLen = (playerSim.spec && playerSim.spec.restLength) ? playerSim.spec.restLength : 0.42;
        const wc = playerSim.wheelCompression;
        if (wc && (simClockSec - lastSuspRumbleSec) > 0.18) {
          let maxComp = 0;
          for (let i = 0; i < wc.length; i++) {
            if (wc[i] > maxComp) maxComp = wc[i];
          }
          if (maxComp >= restLen * 0.88) {
            lastSuspRumbleSec = simClockSec;
            triggerRumble(85, 0.35, 0.55, false);
          }
        }
        if ((pTel.surface === 'dirt' || pTel.surface === 'bump') && pTel.speedKmh > 14 && (simClockSec - lastSurfaceRumbleSec) > 0.12) {
          lastSurfaceRumbleSec = simClockSec;
          const spdFactor = clamp(pTel.speedKmh / 100.0, 0.2, 1.0);
          const isBump = pTel.surface === 'bump';
          triggerRumble(75, (isBump ? 0.24 : 0.14) * spdFactor, (isBump ? 0.18 : 0.08) * spdFactor, false);
        }
      }

      particleTimer += simDt;
      if (particleTimer >= 0.045) {
        particleTimer = 0;
        emitVehicleParticles(playerSim, pTel);
        for (let i = 0; i < aiSims.length; i++) {
          emitVehicleParticles(aiSims[i], aiSims[i].getTelemetry());
        }
      }
      particles.step(simDt, pipe.camera, track);
      if (realismFX) {
        const fxLightScale = 1.0 - getExteriorNightFactor() * 0.72;
        realismFX.updateVehiclesFX(simDt, allSims, track, particles);
        realismFX.step(simDt, track, pipe.camera, fxLightScale);
      }
    }

    function render(_alpha, rawDt) {
      const clampedDt = Math.min(Math.max(rawDt, 0), 0.05);
      if (_shaderWarmFrames > 0 && --_shaderWarmFrames === 0 && pipe.renderer.compile) {
        try { pipe.renderer.compile(pipe.scene, pipe.camera); } catch { /* best effort */ }
      }
      const focus = proofShotActive ? pipe.camera.position : (interior ? interior.door : onFoot.state.active ? onFoot.state.pos : playerSim.pos);
      const focusYaw = onFoot.state.active ? onFoot.state.yaw : playerSim.yaw;
      const aiSims = _aiSimsScratch;
      const pTel = playerSim.getTelemetry();

      hudBridge.stepSubtitle(clampedDt);
      showClock();
      let atmoState = null;
      if (atmosphereMgr) {
        atmoState = atmosphereMgr.update(clampedDt, playerSim, pipe.camera, track, camIndex);
        if (playerSim && playerSim.tuning) {
          playerSim.tuning.weatherGripScale = atmoState.rainActive ? 0.76 : 1.0;
        }
        if (atmoState.isDark !== headlightsOn && (currentWeatherId === 'auto' || currentWeatherId === 'night' || currentWeatherId === 'sunset')) {
          headlightsOn = atmoState.isDark;
          if (playerVis && playerVis.setHeadlights) playerVis.setHeadlights(headlightsOn);
          if (aiFleet && aiFleet.setHeadlights) aiFleet.setHeadlights(headlightsOn);
          if (traffic && traffic.setHeadlights) traffic.setHeadlights(headlightsOn);
          for (let i = 0; i < promoted.length; i++) {
            if (promoted[i].vis && promoted[i].vis.setHeadlights) promoted[i].vis.setHeadlights(headlightsOn);
          }
        }
      }

      // A20 / D03: Sync seamless interior AFTER atmosphereMgr.update so scene.userData base light intensities are fresh
      _seamSyncCtxScratch.audio = audio;
      _seamSyncCtxScratch.atmosphereMgr = atmosphereMgr;
      _seamSyncCtxScratch.lights = pipe ? pipe.lights : null;
      _seamSyncCtxScratch.scene = pipe ? pipe.scene : null;
      _seamSyncCtxScratch.legacyInterior = interior;
      _frameSeamState = interiorCtrl.syncSeamlessFrame(track, _seamSyncCtxScratch);
      const isIndoorsAny = Boolean(interior || (_frameSeamState && _frameSeamState.indoorBlend > 0.5));

      const activeCtrFrame = playerEconomy.getActiveContract();
      if (activeCtrFrame && !interior) {
        const by = (track && typeof track.sampleHeight === 'function') ? track.sampleHeight(activeCtrFrame.targetX, activeCtrFrame.targetZ) : 0;
        contractBeaconGroup.position.set(activeCtrFrame.targetX, by, activeCtrFrame.targetZ);
        contractBeaconGroup.visible = true;
        const pulse = 0.85 + 0.25 * Math.sin(simClockSec * 4.5);
        contractBeaconRing.scale.set(pulse, pulse, 1);
        contractBeaconOuterMat.opacity = 0.22 + 0.10 * Math.sin(simClockSec * 3.2);
        contractBeaconInnerMat.opacity = 0.28 + 0.14 * Math.cos(simClockSec * 4.0);
      } else {
        contractBeaconGroup.visible = false;
      }

      if (minimap) {
        const emsCol = (ems && typeof ems.getVehicleCollider === 'function') ? ems.getVehicleCollider() : null;
        _minimapExtra.onFoot = !!onFoot.state.active;
        _minimapExtra.hasCar = !!(playerSim && playerSim.pos);
        if (_minimapExtra.hasCar) { _minimapExtra.carX = playerSim.pos.x; _minimapExtra.carZ = playerSim.pos.z; }
        _minimapExtra.doors = _frameDoorsNear;
        _minimapExtra.interior = interior || interiorCtrl.getActiveWorldInterior() || null;
        _minimapExtra.traffic = (traffic && typeof traffic.cars === 'function') ? traffic.cars() : null;
        _minimapExtra.police = (aiFleet && aiFleet.getMode && aiFleet.getAISims && (aiFleet.getMode() === 'POLICE' || (aiFleet.isPatrolling && aiFleet.isPatrolling()))) ? aiFleet.getAISims() : null;
        if (emsCol) { _emsMiniArr[0] = emsCol; _minimapExtra.ems = _emsMiniArr; }
        else { _minimapExtra.ems = _emptyArr; }
        if (activeCtrFrame) {
          _contractTargetScratch.x = activeCtrFrame.targetX;
          _contractTargetScratch.z = activeCtrFrame.targetZ;
          _contractTargetScratch.label = activeCtrFrame.targetLabel || '';
          _minimapExtra.contractTarget = _contractTargetScratch;
        } else {
          _minimapExtra.contractTarget = null;
        }
        minimap.update(focus.x, focus.z, focusYaw, _minimapExtra);
      }
      if (survivalPhotoMgr) {
        const sv = survivalPhotoMgr.survival;
        const jp = survivalPhotoMgr.jump;
        const wn = winchMgr ? winchMgr.getState() : null;
        if (sv.active) {
          setDisplay(statusBanner, 'block');
          const survLbl = t('banner', 'survival', 'SURVIVAL WAVES');
          setText(statusBanner, sv.gameOver
            ? (survLbl + ' OVER | WAVE ' + sv.wave + ' | WRECKS: ' + sv.kills + ' | BEST: ' + sv.bestKills + ' [R]')
            : (survLbl + ' ' + sv.wave + ' | WRECKS: ' + sv.kills + ' | TIME: ' + Math.floor(sv.timeAlive) + 'S | REC: ' + sv.bestKills));
        } else if (jp.airborne && jp.currentDist >= 4) {
          setDisplay(statusBanner, 'block');
          setText(statusBanner, t('banner', 'airtime', 'AIRTIME') + ': ' + jp.currentDist.toFixed(1) + ' M | BEST: ' + jp.bestDist.toFixed(1) + ' M');
        } else if (jp.bannerTimer > 0) {
          setDisplay(statusBanner, 'block');
          setText(statusBanner, t('banner', 'airtime', 'AIRTIME') + ' — ' + jp.lastDist.toFixed(1) + ' M | BEST: ' + jp.bestDist.toFixed(1) + ' M');
        } else if (wn && wn.attached) {
          setDisplay(statusBanner, 'block');
          setText(statusBanner, t('banner', 'winchHooked', 'WINCH HOOKED') + ' [J / U] | ' + Math.round(wn.tension * 100) + '%');
        } else {
          setDisplay(statusBanner, 'none');
        }
      }

      if (weather) weather.update(clampedDt, pTel.speedKmh);
      if (!proofShotActive) {
        if (onFoot.state.active) updateFootCamera(clampedDt);
        else if (!(crashCamThermal && crashCamThermal.isCrashActive())) {
          updateCamera(clampedDt);
        }
      }

      // A45 / P88: Sync 3D audio listener pose from active camera every frame
      cameraCtrl.syncAudioListenerPose(audio, pipe.camera);

      if (audio) {
        const curIndoorBlend = _frameSeamState ? _frameSeamState.indoorBlend : (interior ? 1 : 0);
        const curRoomType = _frameSeamState ? _frameSeamState.roomType : (interior ? interior.kind : 'small');
        pTel.onFoot = !!onFoot.state.active;
        pTel.indoor = isIndoorsAny;
        pTel.carPos = playerSim ? playerSim.pos : null;
        pTel.indoorBlend = curIndoorBlend;
        pTel.roomType = curRoomType;
        pTel.listenerDist = onFoot.state.active && playerSim && playerSim.pos
          ? hypot2(onFoot.state.pos.x - playerSim.pos.x, onFoot.state.pos.z - playerSim.pos.z)
          : 0;
        audio.update(pTel);
        if (audio.updateCityAmbience) {
          const ao = _frameScratch.ambienceOpts;
          ao.indoor = isIndoorsAny;
          ao.indoorBlend = curIndoorBlend;
          ao.roomType = curRoomType;
          ao.rainIntensity = atmoState ? (atmoState.rainIntensity || 0) : 0;
          ao.nightFactor = getExteriorNightFactor();
          ao.urbanFactor = currentMapId === 'cityCross' ? 0.78 : 0.35;
          ao.coastalFactor = (currentMapId === 'cityCross' && focus && hypot2(focus.x, focus.z) > 2200) ? 0.7 : 0.1;
          ao.sheltered = !!(isIndoorsAny || (atmoState && atmoState.isSheltered));
          audio.updateCityAmbience(ao);
        }
        if (audio.updateRealismLoops) {
          _audioRealismScratch.scrapeIntensity = pTel.scrapeIntensity || 0;
          _audioRealismScratch.fireIntensity = pTel.fireIntensity || 0;
          _audioRealismScratch.rimGrindIntensity = pTel.rimGrindIntensity || 0;
          _audioRealismScratch.nitroActive = !!pTel.nitroActive;
          _audioRealismScratch.firePos = playerSim ? playerSim.pos : null;
          audio.updateRealismLoops(_audioRealismScratch);
        }
        if (audio.setPoliceSiren) {
          const camPos = pipe.camera.position;
          const isPolice = !interior && !!(aiFleet && aiFleet.getMode && aiFleet.getMode() === 'POLICE' && aiSims.length > 0);
          let bestSirenDist = 999;
          let bestSirenX = 0, bestSirenZ = 0, bestSirenVx = 0, bestSirenVz = 0;
          let hasActiveSiren = false;
          if (isPolice) {
            for (let i = 0; i < aiSims.length; i++) {
              if (aiSims[i].engineSeized) continue;
              const d = hypot2(aiSims[i].pos.x - camPos.x, aiSims[i].pos.z - camPos.z);
              if (d < bestSirenDist) {
                bestSirenDist = d;
                bestSirenX = aiSims[i].pos.x;
                bestSirenZ = aiSims[i].pos.z;
                bestSirenVx = (aiSims[i].vel && aiSims[i].vel.x) || 0;
                bestSirenVz = (aiSims[i].vel && aiSims[i].vel.z) || 0;
                hasActiveSiren = true;
              }
            }
          }
          const emsSiren = (!interior && ems && typeof ems.getActiveSirenSource === 'function')
            ? ems.getActiveSirenSource()
            : null;
          if (emsSiren && emsSiren.active) {
            const d = hypot2(emsSiren.x - camPos.x, emsSiren.z - camPos.z);
            if (d < bestSirenDist) {
              bestSirenDist = d;
              bestSirenX = emsSiren.x;
              bestSirenZ = emsSiren.z;
              bestSirenVx = emsSiren.vx || 0;
              bestSirenVz = emsSiren.vz || 0;
              hasActiveSiren = true;
            }
          }
          if (hasActiveSiren && bestSirenDist < 140) {
            const pdx = bestSirenX - camPos.x;
            const pdz = bestSirenZ - camPos.z;
            const invD = 1 / Math.max(1, bestSirenDist);
            _camRightScratch.set(1, 0, 0).applyQuaternion(pipe.camera.quaternion);
            const pan = clamp((pdx * _camRightScratch.x + pdz * _camRightScratch.z) * invD, -1, 1);
            const lvx = onFoot.state.active ? (onFoot.state.vel.x || 0) : ((playerSim && playerSim.vel && playerSim.vel.x) || 0);
            const lvz = onFoot.state.active ? (onFoot.state.vel.z || 0) : ((playerSim && playerSim.vel && playerSim.vel.z) || 0);
            const relSpeed = ((lvx - bestSirenVx) * pdx + (lvz - bestSirenVz) * pdz) * invD;
            audio.setPoliceSiren(true, bestSirenDist, pan, relSpeed);
          } else {
            audio.setPoliceSiren(false, 999, 0, 0);
          }
        }
        const jb = (track && track.seamlessInteriors && track.seamlessInteriors.getActiveJukeboxState)
          ? track.seamlessInteriors.getActiveJukeboxState()
          : null;
        if (audio && audio.updateJukeboxSpatial) {
          audio.updateJukeboxSpatial(jb && jb.playing ? jb : null, _frameSeamState ? _frameSeamState.indoorBlend : (interior ? 1 : 0));
        }
      }
      const nearSeamStation = (onFoot.state.active && !interior && !activeRoofAccess && track && track.seamlessInteriors && typeof track.seamlessInteriors.getNearestStation === 'function')
        ? track.seamlessInteriors.getNearestStation(onFoot.state.pos)
        : null;
      if (footNoticeTimer > 0) {
        setDisplay(statusBanner, 'block');
        setText(statusBanner, footNoticeText);
      } else if (onFoot.state.active) {
        setDisplay(statusBanner, 'block');
        const w = onFoot.state;
        if (w.down > 0) {
          setText(statusBanner, t('prompts', 'knockedDown'));
        } else if (w.seated) {
          setText(statusBanner, t('prompts', 'sittingHint'));
        } else if (interior) {
          const atExit = interior.kind !== 'panoramic_office' && hypot2(w.pos.x - interior.exit.x, w.pos.z - interior.exit.z) < 1.55;
          const atElev = nearElevator();
          const atKeeper = isNearKeeper();
          const commonStr = getStrings('common');
          const repairLbl = commonStr.repair || 'REPAIR';
          const healLbl = commonStr.heal || 'HEAL';
          const talkLbl = commonStr.talk || 'TALK';
          const elevLbl = commonStr.elevator || 'ELEVATOR';
          const kPrompt = (atKeeper && !atExit)
            ? (interior.keeper.service === 'repair' ? (' | [E] ' + repairLbl + ' / ' + talkLbl)
              : interior.keeper.service === 'heal' ? (' | [E] COFFEE / ' + healLbl)
              : interior.keeper.service === 'style' ? (' | [E] STYLE / ' + talkLbl)
              : interior.keeper.service === 'gadgets' ? (' | [E] GEAR / ' + talkLbl)
              : (' | [E] ' + talkLbl))
            : '';
          const pPrompt = (nearInteriorProp && !atExit && !atKeeper) ? (' | [E] ' + nearInteriorProp.label) : '';
          setText(statusBanner, (interior.label || 'INSIDE')
            + (atElev && !atExit ? (' | [E] ' + (atElev.label || elevLbl)) : '')
            + kPrompt + pPrompt
            + (atExit ? ' | [E] LEAVE' : ''));
        } else if (isNearRoofReturn()) {
          setText(statusBanner, t('prompts', 'roofAccess'));
        } else if (nearRoofProp) {
          setText(statusBanner, '[E] ' + (nearRoofProp.label || nearRoofProp.type.toUpperCase()));
        } else if (nearSeamStation) {
          setText(statusBanner, nearSeamStation.stationType === 'locked_door'
            ? nearSeamStation.label
            : ('[E] ' + (nearSeamStation.label || t('interior', 'pressInteract'))));
        } else if (nearDoor) {
          const sched = getDoorScheduleInfo(nearDoor, typeof gameMinute === 'number' ? gameMinute : 720);
          nearDoor._cachedSched = sched;
          setText(statusBanner, sched.open ? (t('prompts', 'enterBuilding') + ' — ' + (nearDoor.label || 'BUILDING') + ' (' + t('prompts', 'openTag') + ')') : sched.closedPrompt);
        } else if (nearBench) {
          setText(statusBanner, t('prompts', 'sitOnBench'));
        } else if (onFoot.canEnter(playerSim, track)) {
          setText(statusBanner, t('banner', 'onFoot', 'ON FOOT') + ' | ' + t('prompts', 'enterVehicle') + ' | [SPACE] JUMP / [SHIFT] RUN');
        } else {
          const hpTag = (typeof w.hp === 'number' && w.hp < 100) ? (' | ' + t('hud', 'hp', 'HP') + ' ' + Math.round(w.hp)) : '';
          setText(statusBanner, t('banner', 'onFoot', 'ON FOOT') + hpTag + ' | WASD | [SPACE] JUMP | [E] INTERACT | [C] CAM');
        }
      } else if (!interior && _nearGarageBayPrompt) {
        setDisplay(statusBanner, 'block');
        setText(statusBanner, t('prompts.garageDriveUp') || '[E] GARAGE / TUNING');
      }
      // PROP-092 / A24: Project compact world-space diegetic prompt over nearest interactable (reuse cached schedule)
      const nearDoorSched = nearDoor ? (nearDoor._cachedSched || getDoorScheduleInfo(nearDoor, typeof gameMinute === 'number' ? gameMinute : 720)) : null;
      if (nearDoor) nearDoor._cachedSched = null;
      if (onFoot.state.active && !proofShotActive && onFoot.state.down <= 0 && !onFoot.state.seated) {
        const w = onFoot.state;
        if (interior) {
          const atExit = interior.kind !== 'panoramic_office' && hypot2(w.pos.x - interior.exit.x, w.pos.z - interior.exit.z) < 1.85;
          const atElev = nearElevator();
          const atKeeper = isNearKeeper();
          const commonStr = getStrings('common');
          const elevLbl = commonStr.elevator || 'ELEVATOR';
          const healLbl = commonStr.heal || 'HEAL';
          const repairLbl = commonStr.repair || 'REPAIR';
          const talkLbl = commonStr.talk || 'TALK';
          if (atExit) setDiegeticPrompt(interior.exit.x, interior.floorY + 1.55, interior.exit.z, t('prompts', 'exitBuilding'), false);
          else if (atElev) setDiegeticPrompt(atElev.x, interior.floorY + 1.65, atElev.z, '[E] ' + (atElev.label || elevLbl), false);
          else if (atKeeper && interior.keeper) setDiegeticPrompt(interior.keeper.x, interior.floorY + 1.95, interior.keeper.z, '[E] ' + interior.keeper.role + (interior.keeper.service === 'heal' ? (' — ' + healLbl) : interior.keeper.service === 'repair' ? (' — ' + repairLbl) : (' — ' + talkLbl)), false);
          else if (nearInteriorProp) setDiegeticPrompt(nearInteriorProp.x, interior.floorY + 1.35, nearInteriorProp.z, '[E] ' + nearInteriorProp.label, false);
          else setDiegeticPrompt(0, 0, 0, '', false);
        } else if (isNearRoofReturn()) {
          const ed = activeRoofAccess.exitDoor;
          setDiegeticPrompt(ed.x, ed.y + 1.7, ed.z, t('prompts', 'roofAccess'), false);
        } else if (nearRoofProp) {
          setDiegeticPrompt(nearRoofProp.x, (activeRoofAccess ? activeRoofAccess.roofY : w.pos.y) + 1.45, nearRoofProp.z, '[E] ' + (nearRoofProp.label || nearRoofProp.type.toUpperCase()), false);
        } else if (nearSeamStation) {
          const isLocked = nearSeamStation.stationType === 'locked_door';
          setDiegeticPrompt(
            nearSeamStation.x,
            (typeof nearSeamStation.floorY === 'number' ? nearSeamStation.floorY : w.pos.y) + 1.45,
            nearSeamStation.z,
            isLocked ? nearSeamStation.label : ('[E] ' + (nearSeamStation.label || t('interior', 'pressInteract'))),
            isLocked
          );
        } else if (nearDoor && nearDoorSched) {
          setDiegeticPrompt(nearDoor.x, w.pos.y + 1.85, nearDoor.z, nearDoorSched.open ? (t('prompts', 'enterBuilding') + ' — ' + (nearDoor.label || 'DOOR') + ' (' + t('prompts', 'openTag') + ')') : nearDoorSched.closedPrompt, !nearDoorSched.open);
        } else if (onFoot.canEnter(playerSim, track)) {
          setDiegeticPrompt(playerSim.pos.x, playerSim.pos.y + 1.65, playerSim.pos.z, t('prompts', 'enterVehicle'), false);
        } else if (nearBench) {
          setDiegeticPrompt(nearBench.x, nearBench.y + 1.15, nearBench.z, '[E] ' + (getStrings('common').sitAndRest || 'SIT & REST'), false);
        } else {
          setDiegeticPrompt(0, 0, 0, '', false);
        }
      } else {
        setDiegeticPrompt(0, 0, 0, '', false);
      }

      const crashCamActive = Boolean(crashCamThermal && crashCamThermal.isCrashActive());
      const showCockpit = camIndex === 2 && !onFoot.state.active && !interior && !crashCamActive;
      if (cockpit) cockpit.setVisible(showCockpit);
      if (cockpit && showCockpit) {
        const wCur = weather ? weather.getCurrent() : null;
        _cockpitDataScratch.speedKmh = pTel.speedKmh;
        _cockpitDataScratch.rpm = pTel.rpm;
        _cockpitDataScratch.gearLabel = pTel.gear === -1 ? 'R' : (pTel.gear === 0 ? 'N' : String(pTel.gear));
        _cockpitDataScratch.steerAngle = playerSim.steerAngle || (controls.steer * 0.55);
        _cockpitDataScratch.throttle = controls.throttle;
        _cockpitDataScratch.brake = controls.brake;
        _cockpitDataScratch.suspensionImpulse = pTel.suspensionImpulse || 0;
        _cockpitDataScratch.radiatorLeaking = pTel.radiatorHealth < 0.72;
        _cockpitDataScratch.coolantTemp = pTel.coolantTemp;
        _cockpitDataScratch.brakeTemp = pTel.brakeTemp || 40;
        _cockpitDataScratch.engineSeized = pTel.engineSeized;
        _cockpitDataScratch.turboBoost = pTel.turboBoost || 0;
        _cockpitDataScratch.nitroActive = !!pTel.nitroActive;
        _cockpitDataScratch.glassStage = pTel.glassStage || 0;
        _cockpitDataScratch.rainIntensity = atmoState ? atmoState.rainIntensity : 0;
        _cockpitDataScratch.zones = pTel.zones || {};
        const ckNight = Math.max(
          (wCur && wCur.nightMode) ? 1.0 : 0.0,
          (atmoState && atmoState.isDark) ? 1.0 : 0.0,
          getExteriorNightFactor()
        );
        const ckThermal = Boolean(crashCamThermal && crashCamThermal.isThermalActive());
        _cockpitDataScratch.thermalActive = ckThermal;
        if (typeof cockpit.setCameraOffsets === 'function') {
          _cockpitCamOffsetsScratch.hoodYawOffset = hoodYawOffset;
          _cockpitCamOffsetsScratch.hoodPitchOffset = hoodPitchOffset;
          _cockpitCamOffsetsScratch.camShake = camShake;
          cockpit.setCameraOffsets(_cockpitCamOffsetsScratch);
        }
        cockpit.update(
          clampedDt,
          playerSpecKey,
          _cockpitDataScratch,
          playerSim,
          aiFleet ? aiFleet.getVehicles() : _emptyArr,
          ckNight,
          ckThermal
        );
      }

      // Render procedural pixel HUD at ~20 Hz
      hudTimer += clampedDt;
      if (hudTimer >= 0.05) {
        hudTimer = 0;
        _hudUiStateScratch.carKey = playerSpecKey;
        _hudUiStateScratch.carName = playerSim.spec.name;
        _hudUiStateScratch.mapId = currentMapId;
        _hudUiStateScratch.activeTrack = track;
        _hudUiStateScratch.zoneName = resolveZoneName(playerSim.pos.x, playerSim.pos.z);
        _hudUiStateScratch.targetMode = aiFleet ? aiFleet.getMode() : 'IDLE';
        _hudUiStateScratch.aiCount = aiFleet ? aiFleet.getCount() : 0;
        _hudUiStateScratch.camIndex = camIndex;
        _hudUiStateScratch.xray = xrayEnabled;
        _hudUiStateScratch.slowMo = slowMoEnabled;
        _hudUiStateScratch.muted = audio ? audio.isMuted() : false;
        _hudUiStateScratch.sandboxOpen = sandboxDrawer ? sandboxDrawer.isOpen() : false;
        _hudUiStateScratch.hudFull = hudFull;
        _hudUiStateScratch.onFoot = onFoot.state.active;
        _hudUiStateScratch.gamepadConnected = gamepadConnected;
        _hudUiStateScratch.rendererInfo = pipe.renderer.info;
        _hudUiStateScratch.playerHp = onFoot && onFoot.state ? (onFoot.state.hp / (onFoot.state.maxHp || 100)) : 1.0;
        _hudUiStateScratch.playerStamina = onFoot && onFoot.state ? onFoot.state.stamina : 1.0;
        _hudUiStateScratch.frameMs = frameEmaMs;
        const heatState = (aiFleet && typeof aiFleet.getHeatState === 'function') ? aiFleet.getHeatState() : null;
        _hudUiStateScratch.heatLevel = heatState ? (heatState.heatLevel || 0) : 0;
        _hudUiStateScratch.heatEvading = Boolean(heatState && (heatState.evading || heatState.heatEvading));
        _hudUiStateScratch.bustedProgress = heatState ? (heatState.bustedProgress || 0) : 0;
        _hudUiStateScratch.puncturedCount = (pTel && typeof pTel.puncturedCount === 'number') ? pTel.puncturedCount : 0;
        _hudUiStateScratch.fuelLeakRate = (pTel && typeof pTel.fuelLeakRate === 'number') ? pTel.fuelLeakRate : 0;
        _hudUiStateScratch.fireIntensity = (pTel && typeof pTel.fireIntensity === 'number') ? pTel.fireIntensity : 0;
        _nearGarageBayPrompt = Boolean(
          !onFoot.state.active && !interior && playerSim && playerSim.pos &&
          track && track.seamlessInteriors && typeof track.seamlessInteriors.getGarageBayNear === 'function' &&
          track.seamlessInteriors.getGarageBayNear(playerSim.pos, 7.5)
        );
        if (activeCtrFrame) {
          const hpx = onFoot.state.active ? onFoot.state.pos.x : (playerSim && playerSim.pos ? playerSim.pos.x : 0);
          const hpz = onFoot.state.active ? onFoot.state.pos.z : (playerSim && playerSim.pos ? playerSim.pos.z : 0);
          _hudActiveContractScratch.active = true;
          _hudActiveContractScratch.kind = activeCtrFrame.kind || '';
          _hudActiveContractScratch.title = (activeCtrFrame.kind && t('contract.' + activeCtrFrame.kind)) || activeCtrFrame.title || 'CONTRACT';
          _hudActiveContractScratch.distanceM = hypot2(activeCtrFrame.targetX - hpx, activeCtrFrame.targetZ - hpz);
          _hudActiveContractScratch.reward = activeCtrFrame.reward || 0;
          _hudActiveContractScratch.timeLeftSec = Math.max(0, (activeCtrFrame.timeLimitSec || 150) - (activeCtrFrame.elapsedSec || 0));
          _hudUiStateScratch.activeContract = _hudActiveContractScratch;
        } else {
          _hudUiStateScratch.activeContract = null;
        }
        const qItem = (playerEconomy && playerEconomy.items && playerEconomy.items.length > 0) ? playerEconomy.items[0] : null;
        _hudUiStateScratch.quickItemLabel = qItem ? (t('shop.' + qItem.id) || qItem.name || qItem.id) : '';
        _hudUiStateScratch.quickItemCount = qItem ? (qItem.qty || 1) : 0;
        if (garageMenuOpen && playerEconomy && Math.round(playerEconomy.cash) !== _lastGarageCashShown) {
          refreshGarageMenu();
        }
        if (shopMenuOpen && playerEconomy && (Math.round(playerEconomy.cash) !== _lastShopCashShown || playerEconomy.items.length !== _lastShopInvCount)) {
          refreshShopMenu();
        }
        hud.updateHUD(pTel, _hudUiStateScratch, playerSim, aiSims);
      }

      if (pipe.updateSunShadow) {
        const fx = onFoot.state.active ? onFoot.state.pos.x : (playerSim ? playerSim.pos.x : pipe.camera.position.x);
        const fy = onFoot.state.active ? onFoot.state.pos.y : (playerSim ? playerSim.pos.y : pipe.camera.position.y);
        const fz = onFoot.state.active ? onFoot.state.pos.z : (playerSim ? playerSim.pos.z : pipe.camera.position.z);
        pipe.updateSunShadow(fx, fy, fz);
      }
      // R10: engine bay under a shut hood and underbody seen from above are not drawn
      if (playerVis && playerVis.cullHiddenInternals) playerVis.cullHiddenInternals(pipe.camera.position);
      for (let i = 0; i < aiSims.length; i++) {
        const v = aiSims[i] && aiSims[i].visuals;
        if (v && v.cullHiddenInternals) v.cullHiddenInternals(pipe.camera.position);
      }
      // R11: far chunks already fully inside the fog are not drawn
      if (track && track.streamer && track.streamer.cullFogged && pipe.scene.fog && pipe.scene.fog.isFog) {
        pipe.camera.getWorldDirection(_fogCullFwd);
        track.streamer.cullFogged(pipe.camera.position, _fogCullFwd, pipe.scene.fog.far);
      }
      pipe.renderer.render(pipe.scene, pipe.camera);
      _lastFrameWorkMs = performance.now() - _frameStartMs;
    }
    if (import.meta.env.DEV) window.__FORGE_PROOF__ = {
      getShots: function () {
        return [
          { id: 'avenue',   label: '01 AVENUE SCALE & TRAFFIC' },
          { id: 'junction', label: '02 SIGNALIZED JUNCTION & POLES' },
          { id: 'npcs',     label: '03 ARTICULATED NPCs & ATLAS' },
          { id: 'skyline',  label: '04 SKYLINE & 128m GLASS TOWERS' },
          { id: 'horizon',  label: '05 NORTH RIDGE / SOUTH OCEAN' },
          { id: 'night',    label: '06 DUSK & URBAN EMISSIVES' },
        ];
      },
      setShot: function (id) {
        if (!id) { proofShotActive = false; pendingProofShot = null; return; }
        proofShotActive = true;
        if (titleScreen && titleScreen.close) titleScreen.close();
        if (currentMapId !== 'cityCross' || !track || !track.region) {
          pendingProofShot = id;
          switchMap('cityCross');
          return;
        }
        pendingProofShot = null;
        const r = track.region;
        const aveEdge = r.roads.edges.find((e) => e.kind === 'avenue' && e.pts.length >= 2 && hypot2(e.pts[0].x, e.pts[0].z) < 350)
          || r.roads.edges.find((e) => e.kind === 'avenue') || r.roads.edges[0];
        const cx = 0, cz = 0;
        let cam = [0, 10, 24], look = [0, 2, 0];
        if (id === 'avenue' && aveEdge) {
          const idx = Math.max(0, Math.min(aveEdge.pts.length - 2, Math.floor(aveEdge.pts.length * 0.4)));
          const p0 = aveEdge.pts[idx];
          const p1 = aveEdge.pts[idx + 1];
          const dx = p1.x - p0.x, dz = p1.z - p0.z, dl = hypot2(dx, dz) || 1;
          const ux = dx / dl, uz = dz / dl, rx = -uz, rz = ux;
          const camX = p0.x + ux * 2.0 + rx * 2.5, camZ = p0.z + uz * 2.0 + rz * 2.5;
          const gy = Math.max(track.sampleHeight(p0.x, p0.z), track.sampleHeight(camX, camZ));
          cam = [camX, gy + 3.4, camZ];
          look = [p0.x + ux * 32 + rx * 1.0, gy + 2.0, p0.z + uz * 32 + rz * 1.0];
        } else if (id === 'junction') {
          const n = r.roads.nodes.find((nd) => hypot2(nd.x, nd.z) < 260) || r.roads.nodes[0];
          const gy = track.sampleHeight(n.x, n.z);
          cam = [n.x - 21, gy + 7.2, n.z + 21];
          look = [n.x + 2, gy + 4.0, n.z - 2];
        } else if (id === 'npcs') {
          const list = people ? people.people() : [];
          const a = list[0] || { x: cx, z: cz };
          const gy = track.sampleHeight(a.x, a.z);
          cam = [a.x - 3.6, gy + 1.5, a.z - 3.6];
          look = [a.x, gy + 1.0, a.z];
        } else if (id === 'skyline') {
          const gy = track.sampleHeight(cx, cz);
          cam = [cx - 120, gy + 56, cz + 140];
          look = [cx + 10, gy + 28, cz - 10];
        } else if (id === 'horizon') {
          const gy = track.sampleHeight(0, 1400);
          cam = [0, gy + 26, 1400];
          look = [0, gy + 10, 600];
        } else if (id === 'night') {
          if (typeof applyWeather === 'function') applyWeather('night');
          if (track.setAtmosphere) track.setAtmosphere(1);
          const gy = track.sampleHeight(cx, cz);
          cam = [cx - 48, gy + 14, cz + 56];
          look = [cx + 6, gy + 12, cz - 12];
        }
        if (id !== 'night' && typeof applyWeather === 'function') applyWeather('day');
        if (id !== 'night' && track.setAtmosphere) track.setAtmosphere(0);
        for (let i = 0; i < 40; i++) {
          track.update(cam[0], cam[2], 0);
          if (traffic) {
            traffic.update(cam[0], cam[2], 1 / 30, null);
            if (traffic.getSimTime) {
              const st = traffic.getSimTime();
              if (track.setSignalTime) track.setSignalTime(st);
              if (people && people.setSignalTime) people.setSignalTime(st);
            }
          }
          if (people) people.update(cam[0], cam[2], 1 / 30, 9.5 * 60 + i / 60, [], null);
        }
        pipe.camera.position.set(cam[0], cam[1], cam[2]);
        pipe.camera.lookAt(look[0], look[1], look[2]);
        pipe.camera.updateMatrixWorld(true);
        pipe.renderer.render(pipe.scene, pipe.camera);
      }
    };

    if (import.meta.env.DEV) window.__PSX__ = { // debug hook, dev builds only
      pipe: pipe,
      closeTitle: function () { titleScreen.close(); },
      getTrack: function () { return track; },
      getPlayer: function () { return playerSim; },
      getOnFoot: function () { return onFoot; },
      getInterior: function () { return interior || interiorCtrl.getActiveWorldInterior(); },
      getSeamlessState: function () { return interiorCtrl.getState(); },
      enterBuilding: function (door, opts) {
        const target = door || nearDoor;
        if (!target) return false;
        const merged = Object.assign({ stepAcross: true, bypassSchedule: true }, opts || {});
        return enterDoor(target, merged);
      },
      exitBuilding: function () {
        if (interior) { leaveDoor(); return true; }
        return interiorCtrl.stepExitSeamless(onFoot.state, track, { audio: audio });
      },
      getNearDoor: function () { return nearDoor; },
      getPeople: function () { return people; },
      getEms: function () { return ems; },
      getEconomy: function () { return playerEconomy; },
      get interior() { return interior; },
      get onFoot() { return onFoot; },
      get traffic() { return traffic; },
      /** Test hook: a crime that counts only if police (a chasing unit or a patrol car) can see it. */
      reportCrimeIfSeen: function (points, reason) { escalateIfWitnessedByPolice(points, reason); },
      get pedestrians() { return people; },
      get roofAccess() { return activeRoofAccess; },
      getClock: function () { return gameMinute; },
      setClock: function (m) { gameMinute = m; if (people) { people.reset(); if (traffic && traffic.getSimTime && people.setSignalTime) people.setSignalTime(traffic.getSimTime()); } },
      getAIFleet: function () { return aiFleet; },
      getHazards: function () { return hazardsManager; },
      getCrashCamThermal: function () { return crashCamThermal; },
      actions: actions,
      getPropsManager: function () { return propsManager; },
      getTraffic: function () { return { traffic: traffic, promoted: promoted }; },
      getCarjacks: function () { return { count: carjackCount, last: lastCarjack }; },
      getStreetCrimes: function () { return { count: streetCrimeCount, stopped: thievesStopped }; },
      switchMap: switchMap,
      applyWeather: applyWeather,
      openGarageMenu: openGarageMenu,
      closeGarageMenu: closeGarageMenu,
      applyGarageService: function (serviceId) { return runGarageService(serviceId); },
      getHeatState: function () { return (aiFleet && typeof aiFleet.getHeatState === 'function') ? aiFleet.getHeatState() : null; },
      openShopMenu: openShopMenu,
      closeShopMenu: closeShopMenu,
      acceptDemoContract: function () {
        const list = generateNoticeContracts(Math.floor(gameMinute) + 17, 3);
        return (list && list[0]) ? startContractWithDestination(list[0]) : { ok: false, reason: 'NO_CONTRACTS' };
      },
      useQuickItem: useQuickItem,
      getActiveJukeboxState: function () {
        return (track && track.seamlessInteriors && typeof track.seamlessInteriors.getActiveJukeboxState === 'function')
          ? track.seamlessInteriors.getActiveJukeboxState()
          : null;
      }
    };

    window.addEventListener('pagehide', () => {
      disposeContractBeacon();
      if (aiFleet && typeof aiFleet.dispose === 'function') aiFleet.dispose();
      if (hud && hud.dispose) hud.dispose();
      if (audio && audio.dispose) audio.dispose();
    });

    const mainLoop = createFixedTimestepLoop({
      beforeFrame: beforeFrame,
      stepFixed: stepFixed,
      render: render
    });
    mainLoop.start();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(registry);
