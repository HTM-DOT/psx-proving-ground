import * as THREE from 'three';
import { registry } from './registry.js';
import { clamp, wrapAngle } from './shared/math.js';
import { createHorizon } from './render/horizon.js';
import { liftOverCar } from './shared/camera.js';
import { kbSteerStep, kbThrottleStep } from './input/keyboard.js';
import { createTouchControls, isTouchDevice } from './input/touch.js';
import { loadRegion, normalizeSeed } from './world/open/region.js';
import { createTraffic } from './world/open/traffic.js';
import { bailRoute } from './world/open/bailout.js';
import { createCarLights } from './render/car_lights.js';
import { createWanted, rammedCop, MAX_STARS, LOSE_BASE, LOSE_PER_STAR } from './game/wanted.js';
import { createPedestrians, CLOCK_RATE } from './world/open/pedestrians.js';
import { skyAt } from './world/open/daylight.js';
import { createNightSky } from './render/night_sky.js';
import { createMinimap } from './ui/minimap.js';
import { createTitleScreen } from './ui/title.js';
import { createOnFoot } from './game/on_foot.js';
import { createCharacterMesh, lookFor } from './game/character.js';
import { buildInterior, doorNear, seatOccupants, isOpen, opensAtText } from './world/open/interiors.js';
import { keeperGreeting, keeperMore } from './game/shop_talk.js';
import { createEnergy, sway, HUNGRY } from './game/energy.js';
import { menuFor, tryBuy, WARES } from './game/counter.js';
import { pickHail, rideTargets, pickDestination, makeRide, payRide, rideLine, bumpLine, isBump, chatLine, LATE_LINE, HAIL_MIN, QUIT, WAIT } from './game/taxi.js';
import { createWallet, offersWork, pickDropoff, makeJob, payFor, deliveredLine, fineFor, cashText, clockText, MAX_DROP, JOB_GAP, GIVE_UP } from './game/jobs.js';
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

  // ===========================================================================
  // 1. ZERO-ALLOCATION PSX PARTICLE POOL (Smoke, Dust, Steam, Sparks)
  // ===========================================================================
  function createParticlePool(scene, maxCount) {
    const count = maxCount || 140;
    const geo = new THREE.PlaneGeometry(1, 1);
    const mats = {
      smoke: new THREE.MeshBasicMaterial({ color: 0xc8ccd0, transparent: true, opacity: 0.58, depthWrite: false }),
      dust: new THREE.MeshBasicMaterial({ color: 0x9b7958, transparent: true, opacity: 0.55, depthWrite: false }),
      darkSmoke: new THREE.MeshBasicMaterial({ color: 0x26282b, transparent: true, opacity: 0.72, depthWrite: false }),
      steam: new THREE.MeshBasicMaterial({ color: 0xecf2f6, transparent: true, opacity: 0.76, depthWrite: false }),
      spark: new THREE.MeshBasicMaterial({ color: 0xffb838, transparent: true, opacity: 0.95, depthWrite: false })
    };

    const pool = [];
    for (let i = 0; i < count; i++) {
      const mesh = new THREE.Mesh(geo, mats.smoke);
      mesh.visible = false;
      scene.add(mesh);
      pool.push({
        mesh: mesh,
        kind: 'smoke',
        active: false,
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        age: 0,
        life: 1,
        baseSize: 0.3,
        grow: 1.5,
        gravity: 0
      });
    }

    let cursor = 0;

    function emit(kind, x, y, z, vx, vy, vz, size, life) {
      const p = pool[cursor];
      cursor = (cursor + 1) % count;
      p.kind = kind;
      p.active = true;
      p.x = x; p.y = y; p.z = z;
      p.vx = vx; p.vy = vy; p.vz = vz;
      p.age = 0;
      p.life = life || 0.7;
      p.baseSize = size || 0.3;
      p.grow = kind === 'spark' ? -0.6 : 1.9;
      p.gravity = kind === 'spark' ? -13.5 : 0.85;
      p.mesh.material = mats[kind] || mats.smoke;
      p.mesh.position.set(x, y, z);
      p.mesh.scale.set(p.baseSize, p.baseSize, p.baseSize);
      p.mesh.visible = true;
    }

    function emitSparkBurst(x, y, z, countBurst, power) {
      const n = Math.min(24, countBurst || 10);
      const spd = 4.0 + (power || 0.5) * 9.0;
      for (let i = 0; i < n; i++) {
        const a = Math.random() * Math.PI * 2;
        const up = 0.25 + Math.random() * 0.85;
        const r = (0.4 + Math.random() * 0.8) * spd;
        emit(
          'spark',
          x + (Math.random() - 0.5) * 0.25,
          y + (Math.random() - 0.5) * 0.2,
          z + (Math.random() - 0.5) * 0.25,
          Math.cos(a) * r,
          up * spd * 0.75,
          Math.sin(a) * r,
          0.11 + Math.random() * 0.08,
          0.22 + Math.random() * 0.26
        );
      }
    }

    function step(dt, camera) {
      for (let i = 0; i < count; i++) {
        const p = pool[i];
        if (!p.active) continue;
        p.age += dt;
        if (p.age >= p.life) {
          p.active = false;
          p.mesh.visible = false;
          continue;
        }
        p.vy += p.gravity * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        if (p.kind === 'spark' && p.y < 0.05) {
          p.y = 0.05;
          p.vy = -p.vy * 0.35;
        }
        const frac = p.age / p.life;
        const sc = Math.max(0.03, p.baseSize * (1.0 + p.grow * frac));
        p.mesh.position.set(p.x, p.y, p.z);
        p.mesh.scale.set(sc, sc, sc);
        if (camera) {
          p.mesh.quaternion.copy(camera.quaternion);
        }
      }
    }

    function clear() {
      for (let i = 0; i < count; i++) {
        pool[i].active = false;
        pool[i].mesh.visible = false;
      }
    }

    return { emit: emit, emitSparkBurst: emitSparkBurst, step: step, clear: clear };
  }

  // ===========================================================================
  // 2. PROCEDURAL PIXEL-ART CANVAS2D HELPERS & 32x32 ICONS
  // ===========================================================================
  function makePixelCanvas(w, h, cssW, cssH) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.style.width = cssW + 'px';
    c.style.height = cssH + 'px';
    c.style.imageRendering = 'pixelated';
    c.style.display = 'block';
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    return { canvas: c, ctx: ctx };
  }

  let _carbonPattern = null;
  function getCarbonPattern(ctx) {
    if (_carbonPattern) return _carbonPattern;
    const p = document.createElement('canvas');
    p.width = 4;
    p.height = 4;
    const pc = p.getContext('2d');
    pc.fillStyle = '#1f2328';
    pc.fillRect(0, 0, 4, 4);
    pc.fillStyle = '#2d333b';
    pc.fillRect(0, 0, 2, 2);
    pc.fillRect(2, 2, 2, 2);
    pc.fillStyle = '#16191d';
    pc.fillRect(2, 0, 2, 2);
    pc.fillRect(0, 2, 2, 2);
    _carbonPattern = ctx.createPattern(p, 'repeat');
    return _carbonPattern;
  }

  function drawOutlinedText(ctx, text, x, y, fill, align, font, outlineW) {
    ctx.font = font || 'bold 9px "Courier New", monospace';
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'middle';
    const r = outlineW || 1;
    ctx.fillStyle = '#090b0d';
    for (let ox = -r; ox <= r; ox++) {
      for (let oy = -r; oy <= r; oy++) {
        if (ox === 0 && oy === 0) continue;
        ctx.fillText(text, Math.round(x + ox), Math.round(y + oy));
      }
    }
    ctx.fillStyle = fill || '#f4f6f8';
    ctx.fillText(text, Math.round(x), Math.round(y));
  }

  function drawBeveledPoly(ctx, pts, fillStyle, borderOuter, hiColor, loColor) {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) {
      ctx.lineTo(pts[i][0], pts[i][1]);
    }
    ctx.closePath();
    ctx.fillStyle = fillStyle;
    ctx.fill();

    // Inner metallic bevel highlight & shadow
    ctx.lineWidth = 2;
    ctx.strokeStyle = hiColor || '#9aa4b0';
    ctx.stroke();

    ctx.lineWidth = 1;
    ctx.strokeStyle = borderOuter || '#0a0c0e';
    ctx.stroke();
    ctx.restore();
    void loColor;
  }

  function drawRivet(ctx, x, y) {
    ctx.fillStyle = '#0e1114';
    ctx.fillRect(x - 1, y - 1, 3, 3);
    ctx.fillStyle = '#8e98a4';
    ctx.fillRect(x, y, 1, 1);
  }

  /**
   * Draws each procedural 32x32 pixel-art icon for the 7 top-left HUD tiles.
   */
  function drawPixelIcon32(ctx, kind, active) {
    ctx.clearRect(0, 0, 32, 32);
    ctx.imageSmoothingEnabled = false;

    if (kind === 'car') {
      // Crisp 3/4 pixel sport coupe/sedan
      ctx.fillStyle = '#111418';
      ctx.fillRect(4, 15, 24, 9);
      ctx.fillRect(8, 10, 16, 6);
      // Silver-white sculpted bodywork
      ctx.fillStyle = '#dce4ec';
      ctx.fillRect(5, 16, 22, 6);
      ctx.fillRect(9, 11, 14, 5);
      // Shaded lower sill
      ctx.fillStyle = '#8b97a6';
      ctx.fillRect(5, 20, 22, 2);
      // Tinted windshield & side glass
      ctx.fillStyle = '#2b3e50';
      ctx.fillRect(10, 12, 8, 4);
      ctx.fillStyle = '#5a7f9e';
      ctx.fillRect(11, 12, 3, 2);
      // Rear spoiler
      ctx.fillStyle = '#b4c0cc';
      ctx.fillRect(23, 12, 4, 2);
      // Headlights
      ctx.fillStyle = '#ffe878';
      ctx.fillRect(5, 17, 3, 2);
      // Wheels
      ctx.fillStyle = '#101215';
      ctx.fillRect(7, 21, 5, 4);
      ctx.fillRect(20, 21, 5, 4);
      ctx.fillStyle = '#b0bac4';
      ctx.fillRect(9, 22, 2, 2);
      ctx.fillRect(22, 22, 2, 2);
    } else if (kind === 'target') {
      // Bright green sniper crosshair target
      const col = active ? '#88ff9a' : '#52e068';
      ctx.fillStyle = '#0c1f10';
      ctx.fillRect(6, 6, 20, 20);
      ctx.strokeStyle = col;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(16, 16, 8, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = col;
      ctx.fillRect(15, 4, 2, 8);
      ctx.fillRect(15, 20, 2, 8);
      ctx.fillRect(4, 15, 8, 2);
      ctx.fillRect(20, 15, 8, 2);
      ctx.fillStyle = '#e8ffec';
      ctx.fillRect(15, 15, 2, 2);
    } else if (kind === 'xray') {
      // Glowing cyan wireframe pixel car
      const col = active ? '#9ef6ff' : '#4ce0f0';
      ctx.fillStyle = '#0c242e';
      ctx.fillRect(3, 8, 26, 17);
      ctx.fillStyle = col;
      // Outer wireframe body
      ctx.fillRect(5, 15, 22, 1);
      ctx.fillRect(5, 21, 22, 1);
      ctx.fillRect(5, 15, 1, 7);
      ctx.fillRect(26, 15, 1, 7);
      // Roof wireframe
      ctx.fillRect(10, 10, 12, 1);
      ctx.fillRect(9, 11, 1, 4);
      ctx.fillRect(22, 11, 1, 4);
      ctx.fillRect(15, 11, 1, 10);
      // Internal engine & axle ribs
      ctx.fillStyle = '#e0fbff';
      ctx.fillRect(8, 17, 5, 3);
      ctx.fillRect(16, 18, 7, 1);
      ctx.fillRect(8, 22, 4, 2);
      ctx.fillRect(20, 22, 4, 2);
    } else if (kind === 'cam') {
      // Retro pixel cinema/video camera with twin reels
      ctx.fillStyle = '#111418';
      ctx.fillRect(6, 14, 14, 11);
      ctx.fillStyle = '#8b96a4';
      ctx.fillRect(7, 15, 12, 9);
      ctx.fillStyle = '#535c66';
      ctx.fillRect(7, 21, 12, 3);
      // Lens cone
      ctx.fillStyle = '#c2ccd6';
      ctx.fillRect(20, 16, 3, 7);
      ctx.fillRect(23, 14, 4, 11);
      ctx.fillStyle = '#2d3742';
      ctx.fillRect(24, 16, 2, 7);
      // Twin film reels on top
      ctx.fillStyle = '#b8c2ce';
      ctx.fillRect(6, 7, 6, 6);
      ctx.fillRect(14, 7, 6, 6);
      ctx.fillStyle = '#262b32';
      ctx.fillRect(8, 9, 2, 2);
      ctx.fillRect(16, 9, 2, 2);
      // Rec LED
      ctx.fillStyle = active ? '#ff5242' : '#e8a838';
      ctx.fillRect(9, 17, 2, 2);
    } else if (kind === 'slowmo') {
      // Pixel stopwatch with motion lines
      ctx.fillStyle = '#8b96a4';
      ctx.fillRect(3, 13, 5, 1);
      ctx.fillRect(2, 16, 6, 1);
      ctx.fillRect(4, 19, 4, 1);
      // Top crown button
      ctx.fillStyle = '#c8d2dc';
      ctx.fillRect(14, 5, 6, 2);
      ctx.fillRect(16, 7, 2, 2);
      // Outer metallic casing
      ctx.fillStyle = '#111418';
      ctx.fillRect(9, 9, 16, 16);
      ctx.fillStyle = '#b4c0cc';
      ctx.fillRect(10, 10, 14, 14);
      ctx.fillStyle = '#edf2f7';
      ctx.fillRect(12, 12, 10, 10);
      // Clock hands
      ctx.fillStyle = '#181c20';
      ctx.fillRect(16, 13, 2, 5);
      ctx.fillStyle = '#e03e2d';
      ctx.fillRect(17, 16, 4, 2);
    } else if (kind === 'repair') {
      // Crossed metallic wrench & amber-handled screwdriver
      // Wrench diagonal
      ctx.fillStyle = '#c8d2dc';
      for (let i = 0; i < 14; i++) {
        ctx.fillRect(8 + i, 21 - i, 3, 3);
      }
      ctx.fillStyle = '#dce6f0';
      ctx.fillRect(20, 6, 6, 6);
      ctx.fillStyle = '#20242a';
      ctx.fillRect(23, 7, 3, 3);
      // Screwdriver shaft & amber handle
      ctx.fillStyle = '#9aa6b4';
      for (let i = 0; i < 10; i++) {
        ctx.fillRect(7 + i, 8 + i, 2, 2);
      }
      ctx.fillStyle = '#e89824';
      for (let i = 0; i < 6; i++) {
        ctx.fillRect(17 + i, 18 + i, 4, 4);
      }
      ctx.fillStyle = '#ffd068';
      ctx.fillRect(18, 19, 2, 2);
    } else if (kind === 'sound') {
      // Pixel speaker cone + cyan sound waves (or red X when muted)
      ctx.fillStyle = '#9aa6b4';
      ctx.fillRect(5, 12, 5, 8);
      ctx.fillStyle = '#d4dee8';
      ctx.fillRect(10, 10, 3, 12);
      ctx.fillRect(13, 8, 3, 16);
      ctx.fillStyle = '#363e48';
      ctx.fillRect(14, 11, 2, 10);
      if (active) {
        // Muted red X
        ctx.fillStyle = '#f04234';
        for (let i = 0; i < 9; i++) {
          ctx.fillRect(19 + i, 12 + i, 2, 2);
          ctx.fillRect(27 - i, 12 + i, 2, 2);
        }
      } else {
        // Cyan sound waves
        ctx.fillStyle = '#58d8e8';
        ctx.fillRect(19, 13, 2, 6);
        ctx.fillRect(22, 11, 2, 10);
        ctx.fillRect(25, 9, 2, 14);
      }
    } else if (kind === 'sandbox') {
      // Pixel 3-bar tuning sliders / sandbox wrench panel
      ctx.fillStyle = '#0e1114';
      ctx.fillRect(5, 7, 22, 4);
      ctx.fillRect(5, 14, 22, 4);
      ctx.fillRect(5, 21, 22, 4);
      ctx.fillStyle = '#6f7d8c';
      ctx.fillRect(6, 8, 20, 2);
      ctx.fillRect(6, 15, 20, 2);
      ctx.fillRect(6, 22, 20, 2);
      // Bright amber/gold slider knobs
      ctx.fillStyle = active ? '#ffe28a' : '#f2a830';
      ctx.fillRect(18, 6, 5, 6);
      ctx.fillRect(9, 13, 5, 6);
      ctx.fillRect(20, 20, 5, 6);
      ctx.fillStyle = '#fff3c4';
      ctx.fillRect(19, 7, 2, 2);
      ctx.fillRect(10, 14, 2, 2);
      ctx.fillRect(21, 21, 2, 2);
    }
  }

  // ===========================================================================
  // 3. PROCEDURAL PIXEL HUD CLUSTERS (MATCHING MOCKUP)
  // ===========================================================================
  function buildPixelHUD(hudRoot, actions, track) {
    hudRoot.innerHTML = '';

    // --- TOP-LEFT CONTAINER ---
    const topLeft = document.createElement('div');
    topLeft.className = 'hud-tl';
    const plaque = makePixelCanvas(174, 34, 278, 54);
    topLeft.appendChild(plaque.canvas);

    const tileGrid = document.createElement('div');
    tileGrid.className = 'hud-tile-grid';

    const tileDefs = [
      { id: 'car', label: '1-8 CAR', tint: 'steel', fn: actions.toggleCar },
      { id: 'target', label: 'T AI MODE', tint: 'green', fn: actions.cycleTargetMode },
      { id: 'xray', label: 'X X-RAY', tint: 'cyan', fn: actions.toggleXRay },
      { id: 'cam', label: 'C CAM', tint: 'steel', fn: actions.cycleCamera },
      { id: 'slowmo', label: 'L SLOW-MO', tint: 'steel', fn: actions.toggleSlowMo },
      { id: 'repair', label: 'R REPAIR', tint: 'steel', fn: actions.resetAll },
      { id: 'sound', label: 'M SOUND', tint: 'steel', fn: actions.toggleMute },
      { id: 'sandbox', label: 'TAB MENU', tint: 'amber', fn: actions.toggleSandbox }
    ];

    const tileEls = {};
    for (let i = 0; i < tileDefs.length; i++) {
      const td = tileDefs[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'px-tile px-tile-' + td.tint;
      const ic = makePixelCanvas(32, 32, 42, 42);
      drawPixelIcon32(ic.ctx, td.id, false);
      const lbl = document.createElement('span');
      lbl.className = 'px-tile-lbl';
      lbl.textContent = td.label;
      btn.appendChild(ic.canvas);
      btn.appendChild(lbl);
      btn.addEventListener('click', function () {
        if (typeof btn.blur === 'function') btn.blur();
        td.fn();
      });
      tileGrid.appendChild(btn);
      tileEls[td.id] = { btn: btn, ctx: ic.ctx };
    }
    topLeft.appendChild(tileGrid);
    hudRoot.appendChild(topLeft);

    // --- TOP-CENTER SPEEDOMETER + GEAR + RPM PILL ---
    const topCenter = document.createElement('div');
    topCenter.className = 'hud-tc';
    const speedCanvas = makePixelCanvas(196, 68, 314, 108);
    topCenter.appendChild(speedCanvas.canvas);
    hudRoot.appendChild(topCenter);

    // --- TOP-RIGHT THERMAL WING + CIRCULAR ANALOG RPM DIAL ---
    const topRight = document.createElement('div');
    topRight.className = 'hud-tr';
    const tachCanvas = makePixelCanvas(188, 86, 300, 138);
    topRight.appendChild(tachCanvas.canvas);
    hudRoot.appendChild(topRight);

    // --- BOTTOM-LEFT WASD / SETAS + 4 WARNING LAMPS ---
    const botLeft = document.createElement('div');
    botLeft.className = 'hud-bl';
    const warnCanvas = makePixelCanvas(212, 58, 340, 92);
    botLeft.appendChild(warnCanvas.canvas);
    hudRoot.appendChild(botLeft);

    // --- BOTTOM-RIGHT TELEMETRIA (CAR WIREFRAME + PIXEL MINIMAP) ---
    const botRight = document.createElement('div');
    botRight.className = 'hud-br';
    const teleCanvas = makePixelCanvas(174, 104, 278, 166);
    botRight.appendChild(teleCanvas.canvas);
    hudRoot.appendChild(botRight);

    // Short zone names for the HUD tile
    const ZONE_SHORT = {
      'CENTRAL YARD': 'YARD',
      'IMPACT ZONE': 'IMPACT',
      'SUSPENSION TRACK': 'SUSPENSION',
      'JUMP RAMP': 'RAMP',
      'DIRT/TARMAC CIRCUIT': 'CIRCUIT'
    };
    const TARGET_SHORT = {
      parked: 'IDLE', patrol: 'TRAFFIC', headon: 'HEAD-ON',
      IDLE: 'IDLE', TRAFFIC: 'TRAFFIC', CHASE: 'CHASE', POLICE: 'POLICE', DERBY: 'DERBY'
    };
    const CAR_SHORT = {
      sedan90: '92S',
      coupeGT: 'GT-T',
      rally96: 'RLY',
      pickup4x4: '4X4',
      truckT65: 'T65',
      bus88: 'BUS',
      monster99: 'MON',
      buggy04: 'BGY'
    };

    function damageColor(d) {
      if (d < 0.22) return '#4ce868';
      if (d < 0.55) return '#f2b42c';
      return '#f03e30';
    }

    function tempColor(t, warnT, critT) {
      if (t >= critT) return '#ff5244';
      if (t >= warnT) return '#f5c038';
      return '#e8dfd0';
    }

    // 1. Render Top-Left Carbon Plaque
    function renderTopLeftPlaque(uiState) {
      const ctx = plaque.ctx;
      const w = plaque.canvas.width;
      const h = plaque.canvas.height;
      ctx.clearRect(0, 0, w, h);

      const pts = [[2, 2], [w - 2, 2], [w - 14, h - 2], [2, h - 2]];
      drawBeveledPoly(ctx, pts, getCarbonPattern(ctx), '#0b0d10', '#8f9aa6', '#384048');
      drawRivet(ctx, 7, 7);
      drawRivet(ctx, 7, h - 7);

      const zFull = String(uiState.zoneName || 'YARD');
      // the plaque fits ~13 chars before the car tag: long open-region names keep their first word
      const zShort = ZONE_SHORT[zFull] || (zFull.length > 13 ? zFull.split(' ')[0].slice(0, 13) : zFull);
      const tBase = TARGET_SHORT[uiState.targetMode] || 'IDLE';
      const aiCount = uiState.aiCount != null ? uiState.aiCount : 1;
      const tShort = aiCount > 0 ? (tBase + ' x' + aiCount) : 'NO AI';

      drawOutlinedText(ctx, 'ZONE:', 15, 11, '#f2b830', 'left', 'italic bold 10px "Courier New", monospace', 1);
      drawOutlinedText(ctx, zShort, 53, 11, '#f4f6f8', 'left', 'italic bold 10px "Courier New", monospace', 1);

      drawOutlinedText(ctx, 'AI:', 15, 24, '#f2b830', 'left', 'italic bold 10px "Courier New", monospace', 1);
      drawOutlinedText(ctx, tShort, 40, 24, '#f4f6f8', 'left', 'italic bold 10px "Courier New", monospace', 1);

      // Compact car tag on right side of plaque
      const carShort = CAR_SHORT[uiState.carKey] || '92S';
      drawOutlinedText(ctx, carShort, w - 18, 11, '#9cc4e4', 'right', 'bold 8px "Courier New", monospace', 1);
    }

    // 2. Render Top-Center Chrome-Blue Speedometer + Gear Badge + RPM Pill
    function renderTopCenter(tel) {
      const ctx = speedCanvas.ctx;
      const w = speedCanvas.canvas.width;
      const h = speedCanvas.canvas.height;
      ctx.clearRect(0, 0, w, h);

      const spdStr = String(Math.min(999, Math.round(tel.speedKmh))).padStart(3, '0');
      const gearStr = tel.gear === -1 ? 'R' : (tel.gear === 0 ? 'N' : String(tel.gear));
      const rpmStr = String(Math.round(tel.rpm)) + ' RPM';

      // Chrome-blue metallic vertical gradient for speedometer digits
      const grad = ctx.createLinearGradient(0, 4, 0, 34);
      grad.addColorStop(0.0, '#f2fbff');
      grad.addColorStop(0.38, '#8ad2ff');
      grad.addColorStop(0.54, '#2466a8');
      grad.addColorStop(0.76, '#58b4f4');
      grad.addColorStop(1.0, '#d8f2ff');

      ctx.save();
      ctx.font = 'italic 900 32px Impact, "Arial Black", "Courier New", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#070a0e';
      ctx.strokeText(spdStr, 126, 22);
      ctx.fillStyle = grad;
      ctx.fillText(spdStr, 126, 22);

      // KM/H label
      ctx.font = 'italic 900 13px Impact, "Arial Black", "Courier New", monospace';
      ctx.textAlign = 'left';
      ctx.lineWidth = 3;
      ctx.strokeText('KM/H', 130, 26);
      ctx.fillStyle = grad;
      ctx.fillText('KM/H', 130, 26);
      ctx.restore();

      // Orange-framed trapezoidal gear badge
      const gx = 46, gy = 40;
      const gPts = [[gx + 4, gy], [gx + 28, gy], [gx + 24, gy + 22], [gx, gy + 22]];
      drawBeveledPoly(ctx, gPts, '#1b1d20', '#090b0d', '#f28b26', '#7a3c0c');
      // Inner orange highlight rim
      ctx.strokeStyle = '#ffaa3c';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(gx + 5, gy + 2);
      ctx.lineTo(gx + 26, gy + 2);
      ctx.lineTo(gx + 23, gy + 20);
      ctx.lineTo(gx + 2, gy + 20);
      ctx.closePath();
      ctx.stroke();
      drawOutlinedText(ctx, gearStr, gx + 14, gy + 12, '#ffe0a8', 'center', 'italic bold 14px "Courier New", monospace', 1);

      // Dark-steel RPM pill right of gear badge
      const rx = 77, ry = 42;
      const rPts = [[rx + 3, ry], [rx + 74, ry], [rx + 70, ry + 17], [rx, ry + 17]];
      drawBeveledPoly(ctx, rPts, getCarbonPattern(ctx), '#090b0d', '#8c96a4', '#343b42');
      drawOutlinedText(ctx, rpmStr, rx + 36, ry + 9, '#f5c638', 'center', 'italic bold 10px "Courier New", monospace', 1);

      // Transmission mode tag (A/M) left of gear badge + compact pixel NOS bar below
      const tMode = tel.transmissionMode === 'manual' ? 'M' : 'A';
      drawOutlinedText(ctx, tMode, 38, 51, tel.transmissionMode === 'manual' ? '#ff9e38' : '#8fd0f0', 'center', 'bold 10px "Courier New", monospace', 1);

      const nosAmt = tel.nitroAmount !== undefined ? clamp(tel.nitroAmount, 0, 1) : 1.0;
      const nx = 46, ny = 61, nw = 104, nh = 5;
      ctx.fillStyle = '#090b0d';
      ctx.fillRect(nx, ny, nw, nh);
      ctx.fillStyle = tel.nitroActive ? '#7ef4ff' : '#2898e8';
      ctx.fillRect(nx + 1, ny + 1, Math.round((nw - 2) * nosAmt), nh - 2);
      drawOutlinedText(ctx, 'NOS', nx - 4, ny + 3, tel.nitroActive ? '#9cf8ff' : '#70b4e0', 'right', 'bold 7px "Courier New", monospace', 1);
    }

    // 3. Render Top-Right Thermal Wing + Circular Analog RPM Dial
    function renderTopRight(tel) {
      const ctx = tachCanvas.ctx;
      const w = tachCanvas.canvas.width;
      const h = tachCanvas.canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Chamfered left thermal wing seamlessly joined to dial
      const wPts = [[6, 16], [122, 16], [122, 68], [6, 68], [2, 64], [2, 20]];
      drawBeveledPoly(ctx, wPts, getCarbonPattern(ctx), '#0a0c0e', '#8e99a6', '#343b42');

      const rows = [
        { lbl: 'ENGINE', lCol: '#5cd675', val: Math.round(tel.engineTemp) + 'C', vCol: tempColor(tel.engineTemp, 110, 125) },
        { lbl: 'WATER', lCol: '#5ec0e8', val: Math.round(tel.coolantTemp) + 'C', vCol: tempColor(tel.coolantTemp, 102, 115) },
        { lbl: 'OIL', lCol: '#e8b438', val: Math.round(tel.oilTemp) + 'C', vCol: tempColor(tel.oilTemp, 118, 132) },
        { lbl: 'BRAKE', lCol: '#7caad0', val: Math.round(tel.brakeTemp) + 'C', vCol: tempColor(tel.brakeTemp, 350, 500) }
      ];
      for (let i = 0; i < rows.length; i++) {
        const ry = 25 + i * 11;
        drawOutlinedText(ctx, rows[i].lbl, 9, ry, rows[i].lCol, 'left', 'bold 8px "Courier New", monospace', 1);
        drawOutlinedText(ctx, rows[i].val, 97, ry, rows[i].vCol, 'right', 'bold 8px "Courier New", monospace', 1);
      }

      // Circular metallic beveled analog RPM dial
      const cx = 144, cy = 43, rOuter = 40;

      // Outer black rim + brushed steel metallic ring
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
      ctx.fillStyle = '#0a0c0e';
      ctx.fill();

      const rimGrad = ctx.createLinearGradient(cx - rOuter, cy - rOuter, cx + rOuter, cy + rOuter);
      rimGrad.addColorStop(0, '#c8d2dc');
      rimGrad.addColorStop(0.45, '#5c6670');
      rimGrad.addColorStop(1, '#262c32');
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter - 1.5, 0, Math.PI * 2);
      ctx.fillStyle = rimGrad;
      ctx.fill();

      // Inner dark face
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter - 5, 0, Math.PI * 2);
      ctx.fillStyle = '#1b1f24';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#090b0d';
      ctx.stroke();

      // Dial angular mapping: 0..8 across 135° .. 405° (270° sweep)
      const startAng = Math.PI * 0.75;
      const sweep = Math.PI * 1.50;

      // Redline arc (6.5 to 8.0)
      const redStart = startAng + (6.5 / 8.0) * sweep;
      const redEnd = startAng + sweep;
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter - 8.5, redStart, redEnd);
      ctx.strokeStyle = '#df3226';
      ctx.lineWidth = 4;
      ctx.stroke();

      // Major & minor ticks + numerals 0..8
      for (let i = 0; i <= 16; i++) {
        const val = i * 0.5;
        const ang = startAng + (val / 8.0) * sweep;
        const isMajor = (i % 2 === 0);
        const rIn = isMajor ? (rOuter - 12) : (rOuter - 9.5);
        const rOut = rOuter - 6;
        ctx.strokeStyle = val >= 6.5 ? '#ff5244' : '#d8e0e8';
        ctx.lineWidth = isMajor ? 1.5 : 1;
        ctx.beginPath();
        ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
        ctx.lineTo(cx + Math.cos(ang) * rOut, cy + Math.sin(ang) * rOut);
        ctx.stroke();

        if (isMajor) {
          const rNum = rOuter - 18.5;
          const nx = cx + Math.cos(ang) * rNum;
          const ny = cy + Math.sin(ang) * rNum;
          drawOutlinedText(ctx, String(i / 2), nx, ny, val >= 7 ? '#ff6454' : '#f0f4f8', 'center', 'bold 8px "Courier New", monospace', 1);
        }
      }

      drawOutlinedText(ctx, 'RPM', cx, cy + 20, '#b8c2cc', 'center', 'bold 7px "Courier New", monospace', 1);

      // Yellow-amber pixel needle
      const rpmK = clamp(tel.rpm / 1000.0, 0, 8.0);
      const nAng = startAng + (rpmK / 8.0) * sweep;
      const nLen = rOuter - 10;
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(cx - Math.cos(nAng) * 5, cy - Math.sin(nAng) * 5);
      ctx.lineTo(cx + Math.cos(nAng) * nLen, cy + Math.sin(nAng) * nLen);
      ctx.stroke();

      ctx.strokeStyle = '#f8c832';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx - Math.cos(nAng) * 4, cy - Math.sin(nAng) * 4);
      ctx.lineTo(cx + Math.cos(nAng) * nLen, cy + Math.sin(nAng) * nLen);
      ctx.stroke();

      // Center cap
      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#0a0c0e';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#a0aab4';
      ctx.fill();
    }

    // 4. Render Bottom-Left Control Hint + 4 Chunky Beveled Warning Lamps
    function renderBottomLeft(tel, uiState) {
      const ctx = warnCanvas.ctx;
      const w = warnCanvas.canvas.width;
      const h = warnCanvas.canvas.height;
      ctx.clearRect(0, 0, w, h);

      if (uiState && uiState.gamepadConnected) {
        drawOutlinedText(ctx, 'CTRL ACTIVE', 4, 9, '#5cd675', 'left', 'italic bold 9px "Courier New", monospace', 1);
        drawOutlinedText(ctx, 'R-STICK CAM / R3', 78, 9, '#c8d0d8', 'left', 'bold 7px "Courier New", monospace', 1);
      } else {
        drawOutlinedText(ctx, 'WASD / MOUSE', 4, 9, '#f5b832', 'left', 'italic bold 9px "Courier New", monospace', 1);
        drawOutlinedText(ctx, 'Q/E/V CAM / SPACE', 88, 9, '#c8d0d8', 'left', 'bold 7px "Courier New", monospace', 1);
      }

      const lamps = [
        {
          label: 'RADIATOR',
          active: tel.radiatorHealth < 0.65,
          bgOff: '#5c3c12', bgOn: '#d88218', borderOn: '#ffd068', textOn: '#fff8e0'
        },
        {
          label: 'OVERHEAT',
          active: tel.coolantTemp > 105 || tel.engineTemp > 115,
          bgOff: '#1c5c28', bgOn: '#d83622', borderOn: '#ff9668', textOn: '#fff2e8'
        },
        {
          label: 'SEIZED',
          active: Boolean(tel.engineSeized),
          bgOff: '#681c18', bgOn: '#e62418', borderOn: '#ff8a80', textOn: '#ffffff'
        },
        {
          label: 'FADE',
          active: tel.brakeTemp > 350,
          bgOff: '#3b4a5a', bgOn: '#d8681c', borderOn: '#ffc068', textOn: '#fff8e8'
        }
      ];

      const lw = 48, lh = 17, gap = 4, y0 = 19;
      for (let i = 0; i < lamps.length; i++) {
        const lp = lamps[i];
        const x0 = 3 + i * (lw + gap);
        const pts = [[x0 + 2, y0], [x0 + lw - 2, y0], [x0 + lw, y0 + 2], [x0 + lw, y0 + lh - 2], [x0 + lw - 2, y0 + lh], [x0 + 2, y0 + lh], [x0, y0 + lh - 2], [x0, y0 + 2]];
        drawBeveledPoly(
          ctx,
          pts,
          lp.active ? lp.bgOn : lp.bgOff,
          '#090b0d',
          lp.active ? lp.borderOn : '#9aa6b4',
          '#262c32'
        );
        // Subtle glossy top pixel strip
        ctx.fillStyle = lp.active ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.12)';
        ctx.fillRect(x0 + 3, y0 + 2, lw - 6, 3);
        drawOutlinedText(
          ctx,
          lp.label,
          x0 + lw * 0.5,
          y0 + lh * 0.5 + 1,
          lp.active ? lp.textOn : '#e4e8ec',
          'center',
          'bold 8px "Courier New", monospace',
          1
        );
      }

      const anyWheelOut = Array.isArray(tel.wheelDetached) && tel.wheelDetached.some(Boolean);
      const anyTireBlown = Array.isArray(tel.tireBlown) && tel.tireBlown.some(Boolean);
      const lampsRow2 = [
        {
          label: tel.exploded ? 'EXPLODED' : 'FIRE',
          active: (tel.fireIntensity || 0) > 0.05 || Boolean(tel.exploded),
          bgOff: '#3d1c16', bgOn: '#e84214', borderOn: '#ffd658', textOn: '#fff8d8'
        },
        {
          label: anyWheelOut ? 'NO WHEEL' : 'TIRE/RIM',
          active: anyWheelOut || anyTireBlown,
          bgOff: '#2e343c', bgOn: '#d87a1c', borderOn: '#ffd068', textOn: '#fff8e0'
        },
        {
          label: 'SHAFT',
          active: Boolean(tel.driveshaftBroken),
          bgOff: '#2c303a', bgOn: '#d62828', borderOn: '#ff9080', textOn: '#ffffff'
        },
        {
          label: 'STEERING',
          active: Boolean(tel.steeringBroken),
          bgOff: '#2c303a', bgOn: '#d6681c', borderOn: '#ffc868', textOn: '#ffffff'
        }
      ];
      const y1 = 38;
      for (let i = 0; i < lampsRow2.length; i++) {
        const lp = lampsRow2[i];
        const x0 = 3 + i * (lw + gap);
        const pts = [[x0 + 2, y1], [x0 + lw - 2, y1], [x0 + lw, y1 + 2], [x0 + lw, y1 + lh - 2], [x0 + lw - 2, y1 + lh], [x0 + 2, y1 + lh], [x0, y1 + lh - 2], [x0, y1 + 2]];
        drawBeveledPoly(
          ctx,
          pts,
          lp.active ? lp.bgOn : lp.bgOff,
          '#090b0d',
          lp.active ? lp.borderOn : '#788492',
          '#20252b'
        );
        ctx.fillStyle = lp.active ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.10)';
        ctx.fillRect(x0 + 3, y1 + 2, lw - 6, 3);
        drawOutlinedText(
          ctx,
          lp.label,
          x0 + lw * 0.5,
          y1 + lh * 0.5 + 1,
          lp.active ? lp.textOn : '#b8c2cc',
          'center',
          'bold 7px "Courier New", monospace',
          1
        );
      }
    }

    // 5. Render Bottom-Right TELEMETRIA (Car Wireframe + Live Pixel Minimap)
    function renderBottomRight(tel, pSim, tSim, uiState) {
      const ctx = teleCanvas.ctx;
      const w = teleCanvas.canvas.width;
      const h = teleCanvas.canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Stepped chamfered outer shell matching mockup (raised top-right TELEMETRIA tab)
      const shellPts = [
        [6, 18], [62, 18], [66, 2], [w - 6, 2], [w - 2, 6],
        [w - 2, h - 6], [w - 6, h - 2], [6, h - 2], [2, h - 6], [2, 22]
      ];
      drawBeveledPoly(ctx, shellPts, getCarbonPattern(ctx), '#0a0c0e', '#9aa6b4', '#30363e');
      drawOutlinedText(ctx, 'TELEMETRY', 118, 11, '#f4f6f8', 'center', 'bold 9px "Courier New", monospace', 1);

      // Left Bay: Pixel-art Top-Down Wireframe Car Silhouette (8 zones)
      ctx.fillStyle = '#14181c';
      ctx.fillRect(7, 23, 52, 74);
      ctx.strokeStyle = '#3c444d';
      ctx.lineWidth = 1;
      ctx.strokeRect(7.5, 23.5, 51, 73);

      const z = tel.zones;
      const cFL = damageColor(z.FL);
      const cFC = damageColor(z.FC);
      const cFR = damageColor(z.FR);
      const cML = damageColor(z.ML);
      const cMR = damageColor(z.MR);
      const cRL = damageColor(z.RL);
      const cRR = damageColor(z.RR);
      const cRF = damageColor(z.ROOF);

      // Draw crisp pixel top-down car wireframe centered at x=33, y=60
      // Front bumper / nose (FC)
      ctx.fillStyle = cFC;
      ctx.fillRect(23, 27, 20, 2);
      ctx.fillRect(21, 29, 24, 1);
      ctx.fillRect(24, 30, 18, 1);
      // Front-left fender & wheel (FL)
      ctx.fillStyle = cFL;
      ctx.fillRect(18, 29, 3, 18);
      ctx.fillRect(16, 34, 2, 9);
      // Front-right fender & wheel (FR)
      ctx.fillStyle = cFR;
      ctx.fillRect(45, 29, 3, 18);
      ctx.fillRect(48, 34, 2, 9);
      // Mid-left door & mirror (ML)
      ctx.fillStyle = cML;
      ctx.fillRect(18, 48, 2, 25);
      ctx.fillRect(14, 48, 4, 3);
      // Mid-right door & mirror (MR)
      ctx.fillStyle = cMR;
      ctx.fillRect(46, 48, 2, 25);
      ctx.fillRect(48, 48, 4, 3);
      // Greenhouse roof + windshield + rear window (ROOF)
      ctx.strokeStyle = cRF;
      ctx.lineWidth = 1;
      ctx.strokeRect(22.5, 45.5, 21, 28);
      ctx.beginPath();
      ctx.moveTo(20, 46); ctx.lineTo(23, 49);
      ctx.moveTo(46, 46); ctx.lineTo(43, 49);
      ctx.moveTo(20, 73); ctx.lineTo(23, 70);
      ctx.moveTo(46, 73); ctx.lineTo(43, 70);
      ctx.stroke();
      // Rear-left quarter & wheel (RL)
      ctx.fillStyle = cRL;
      ctx.fillRect(18, 74, 3, 17);
      ctx.fillRect(16, 76, 2, 9);
      ctx.fillRect(21, 90, 12, 2);
      // Rear-right quarter & wheel (RR)
      ctx.fillStyle = cRR;
      ctx.fillRect(45, 74, 3, 17);
      ctx.fillRect(48, 76, 2, 9);
      ctx.fillRect(33, 90, 12, 2);

      drawOutlinedText(ctx, 'FRT', 33, 38, cFC, 'center', 'bold 7px "Courier New", monospace', 1);
      drawOutlinedText(ctx, 'ROOF', 33, 60, cRF, 'center', 'bold 7px "Courier New", monospace', 1);
      drawOutlinedText(ctx, 'REAR', 33, 82, damageColor(Math.max(z.RL, z.RR)), 'center', 'bold 7px "Courier New", monospace', 1);

      // Right Bay: Live Pixelized Dynamic Multi-Map Minimap
      const mx = 64, my = 20, mw = 104, mh = 78;
      const activeTrack = uiState.activeTrack || track;
      const mb = (activeTrack && activeTrack.mapBounds) || { minX: -130, maxX: 130, minZ: -130, maxZ: 130 };
      const spanX = Math.max(40, mb.maxX - mb.minX);
      const spanZ = Math.max(40, mb.maxZ - mb.minZ);
      ctx.save();
      ctx.beginPath();
      ctx.rect(mx, my, mw, mh);
      ctx.clip();

      function wxToM(wx) { return mx + ((wx - mb.minX) / spanX) * mw; }
      function wzToM(wz) { return my + ((wz - mb.minZ) / spanZ) * mh; }

      const mapId = uiState.mapId || 'proving';
      if (mapId === 'touge') {
        ctx.fillStyle = '#253226';
        ctx.fillRect(mx, my, mw, mh);
        const path = (activeTrack && activeTrack.targetPath) || (activeTrack && activeTrack.spawns && activeTrack.spawns.targetPath) || [];
        if (path.length > 2) {
          ctx.strokeStyle = '#5c636b';
          ctx.lineWidth = 5;
          ctx.beginPath();
          for (let i = 0; i < path.length; i++) {
            const px0 = wxToM(path[i].x);
            const pz0 = wzToM(path[i].z);
            if (i === 0) ctx.moveTo(px0, pz0);
            else ctx.lineTo(px0, pz0);
          }
          ctx.closePath();
          ctx.stroke();
          ctx.strokeStyle = '#d4aa3c';
          ctx.lineWidth = 1;
          ctx.stroke();
        }
      } else if (mapId === 'derby') {
        ctx.fillStyle = '#3a3026';
        ctx.fillRect(mx, my, mw, mh);
        ctx.strokeStyle = '#6c727a';
        ctx.lineWidth = 4;
        ctx.strokeRect(mx + 6, my + 6, mw - 12, mh - 12);
        // Central X-crossover ramp
        ctx.strokeStyle = '#8b96a0';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(wxToM(-32), wzToM(0)); ctx.lineTo(wxToM(32), wzToM(0));
        ctx.moveTo(wxToM(0), wzToM(-32)); ctx.lineTo(wxToM(0), wzToM(32));
        ctx.stroke();
      } else {
        // Proving Ground
        ctx.fillStyle = '#33383e';
        ctx.fillRect(mx, my, mw, mh);
        ctx.strokeStyle = '#5a5f66';
        ctx.lineWidth = 6;
        ctx.strokeRect(wxToM(-106), wzToM(-106), (212 / spanX) * mw, (212 / spanZ) * mh);
        ctx.strokeStyle = '#806444';
        ctx.lineWidth = 5;
        ctx.beginPath();
        ctx.moveTo(wxToM(106), wzToM(-72));
        ctx.lineTo(wxToM(106), wzToM(106));
        ctx.lineTo(wxToM(-58), wzToM(106));
        ctx.stroke();
        ctx.fillStyle = '#22262b';
        ctx.fillRect(wxToM(-11), wzToM(-95), (22 / spanX) * mw, (190 / spanZ) * mh);
        ctx.fillStyle = '#c8a848';
        ctx.fillRect(Math.round(wxToM(0)), wzToM(-93), 1, (186 / spanZ) * mh);
        ctx.fillStyle = '#9a7e48';
        ctx.fillRect(wxToM(25), wzToM(-56), (14 / spanX) * mw, (112 / spanZ) * mh);
        ctx.fillStyle = '#6c7c8c';
        ctx.fillRect(wxToM(-42), wzToM(-48), (12 / spanX) * mw, (86 / spanZ) * mh);
        ctx.fillStyle = '#e04838';
        ctx.fillRect(wxToM(-12), wzToM(-97), (24 / spanX) * mw, 3);
      }

      // Plot all AI fleet vehicles (amber-yellow squares)
      const aiList = Array.isArray(tSim) ? tSim : (tSim ? [tSim] : []);
      for (let i = 0; i < aiList.length; i++) {
        const asim = aiList[i];
        if (!asim) continue;
        const tx = Math.round(wxToM(asim.pos.x));
        const tz = Math.round(wzToM(asim.pos.z));
        ctx.fillStyle = '#090b0d';
        ctx.fillRect(tx - 3, tz - 3, 6, 6);
        ctx.fillStyle = '#f2b824';
        ctx.fillRect(tx - 2, tz - 2, 4, 4);
      }

      // Player dot (white square + heading tick)
      if (pSim) {
        const px = Math.round(wxToM(pSim.pos.x));
        const pz = Math.round(wzToM(pSim.pos.z));
        const hx = Math.round(-Math.sin(pSim.yaw) * 6);
        const hz = Math.round(-Math.cos(pSim.yaw) * 6);
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(px, pz);
        ctx.lineTo(px + hx, pz + hz);
        ctx.stroke();

        ctx.fillStyle = '#090b0d';
        ctx.fillRect(px - 3, pz - 3, 6, 6);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(px - 2, pz - 2, 4, 4);
      }

      // Zone name label inside minimap
      const zShort = ZONE_SHORT[uiState.zoneName] || String(uiState.zoneName || 'YARD').slice(0, 16);
      drawOutlinedText(ctx, zShort, mx + mw - 4, my + 10, '#f4f6f8', 'right', 'bold 8px "Courier New", monospace', 1);

      ctx.restore();
      ctx.strokeStyle = '#0a0c0e';
      ctx.lineWidth = 1;
      ctx.strokeRect(mx + 0.5, my + 0.5, mw - 1, mh - 1);
      void track;
    }

    let lastMuted = null;
    let lastXray = null;
    let lastSlow = null;
    let lastSandbox = null;

    function updateHUD(tel, uiState, pSim, tSim) {
      renderTopLeftPlaque(uiState);
      renderTopCenter(tel);
      renderTopRight(tel);
      renderBottomLeft(tel, uiState);
      renderBottomRight(tel, pSim, tSim, uiState);

      if (lastXray !== uiState.xray) {
        lastXray = uiState.xray;
        tileEls.xray.btn.classList.toggle('px-tile-active', uiState.xray);
        drawPixelIcon32(tileEls.xray.ctx, 'xray', uiState.xray);
      }
      if (lastSlow !== uiState.slowMo) {
        lastSlow = uiState.slowMo;
        tileEls.slowmo.btn.classList.toggle('px-tile-active', uiState.slowMo);
        drawPixelIcon32(tileEls.slowmo.ctx, 'slowmo', uiState.slowMo);
      }
      if (lastMuted !== uiState.muted) {
        lastMuted = uiState.muted;
        tileEls.sound.btn.classList.toggle('px-tile-active', uiState.muted);
        drawPixelIcon32(tileEls.sound.ctx, 'sound', uiState.muted);
      }
      if (tileEls.sandbox && lastSandbox !== uiState.sandboxOpen) {
        lastSandbox = uiState.sandboxOpen;
        tileEls.sandbox.btn.classList.toggle('px-tile-active', !!uiState.sandboxOpen);
        drawPixelIcon32(tileEls.sandbox.ctx, 'sandbox', !!uiState.sandboxOpen);
      }
    }

    return { updateHUD: updateHUD };
  }

  // ===========================================================================
  // 4. MAIN GAME BOOTSTRAP & DUAL-VEHICLE LOOP
  // ===========================================================================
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
      : createParticlePool(pipe.scene, 190);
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
    let gameMinute = 7 * 60 + 45; // the city's clock: people follow their day by it
    const _camFwd = new THREE.Vector3();
    let minimap = null;
    let forceMapRebuild = false;
    const promoted = []; // traffic cars a crash turned into physics cars: {sim, vis}
    const PROMOTED_MAX = 3;
    let currentWeatherId = 'day';
    let skyFollowsClock = true; // the sky follows the city's clock until a fixed time of day is picked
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
    let walkerBody = null;
    let footCamYaw = 0, footCamPitch = 0.2;
    const footCamDist = 3.6;
    function walkerMakeMat(opts) {
      const P = root.PSXPipeline;
      return P && typeof P.makePSXMaterial === 'function' ? P.makePSXMaterial(opts) : new THREE.MeshLambertMaterial(opts);
    }
    function showWalker(on) {
      if (on && !walkerBody) { walkerBody = createCharacterMesh(walkerMakeMat, myHair != null ? Object.assign(lookFor(7), { hair: myHair }) : lookFor(7)); pipe.scene.add(walkerBody.root); }
      if (walkerBody) walkerBody.root.visible = !!on;
    }
    // inside a shop, home or lobby: a room in a pocket under the map, with its own colliders
    let interior = null, keeperBody = null, nearDoor = null, interiorCam = null, interiorRoom = -1;
    let interiorPeople = [], interiorSay = null; // whoever is in when the player walks in, and what they say
    let keeperHead = 0, keeperTurn = 0, keeperTalk = 0, keeperNear = 0; // how whoever works there is turned and busy
    function closeInterior() {
      if (!interior) return;
      pipe.scene.remove(interior.group);
      interior.dispose();
      if (keeperBody) { pipe.scene.remove(keeperBody.root); keeperBody.dispose(); keeperBody = null; }
      keeperHead = keeperTurn = keeperTalk = keeperNear = 0;
      for (const o of interiorPeople) { pipe.scene.remove(o.body.root); o.body.dispose(); }
      interiorPeople = []; interiorSay = null;
      interior = null; interiorCam = null; interiorRoom = -1;
    }
    /** How many floors a block has: the lift serves floor 2 up to the top. */
    const floorsOf = (d) => Math.max(2, Math.floor(((d.building && d.building.h) || 6) / 3.2));
    /** The floor someone lives or works on, in a block with `floors` floors. */
    const floorOfRes = (res, floors) => 2 + ((Math.imul(res.id + 11, 2246822519) >>> 0) % (floors - 1));
    /** Which floor someone in the block is on now: their own, or for a visitor, the floor of whoever they came to see. */
    const floorOfOcc = (o, inside, floors) => {
      if (o.why === 'home' || o.why === 'work') return floorOfRes(o.res, floors);
      const hosts = inside.filter((p) => p.why === 'home' || p.why === 'work');
      return hosts.length ? floorOfRes(hosts[o.res.id % hosts.length].res, floors) : floorOfRes(o.res, floors);
    };
    let liftRides = 0;
    /** Into a door: from the street (up null), or up the lift to a floor, or back down to the lobby at a lift. */
    function enterDoor(d, up, atLift) {
      const gy = track.getGroundInfo(d.x, d.z).height;
      interior = buildInterior(d, track.mats, gy, up || undefined);
      interior.door = d;
      pipe.scene.add(interior.group);
      const w = onFoot.state;
      const lift = atLift !== undefined && interior.lifts ? interior.lifts[atLift] : null;
      const at = lift ? lift.out : interior.spawn;
      w.pos.x = at.x; w.pos.z = at.z; w.pos.y = interior.floorY;
      w.vel.x = 0; w.vel.z = 0; w.yaw = at.yaw;
      footCamYaw = w.yaw;
      if (interior.keeper) {
        keeperBody = createCharacterMesh(walkerMakeMat, lookFor(interior.keeper.look));
        keeperBody.root.position.set(interior.keeper.x, interior.floorY, interior.keeper.z);
        keeperBody.root.rotation.y = interior.keeper.yaw;
        keeperBody.pose(0, 0);
        pipe.scene.add(keeperBody.root);
      }
      fillInterior(d);
      flashFade();
    }
    /** Up in the lift: most rides stop where someone who is in now lives or works, the rest anywhere. */
    function rideUp() {
      const d = interior.door, floors = floorsOf(d), want = d.use === 'offices' ? 'work' : 'home';
      const here = people && people.insideAt ? people.insideAt(d, gameMinute).filter((o) => o.why === want) : [];
      liftRides++;
      const k = (Math.imul(d.id + 3, 2654435761) + liftRides * 7) >>> 0;
      const floor = here.length && k % 6 !== 0 ? floorOfRes(here[k % here.length].res, floors) : 2 + (k % (floors - 1));
      closeInterior();
      enterDoor(d, { floor, floors });
    }
    function rideDown() {
      const d = interior.door;
      closeInterior();
      enterDoor(d, null, liftRides % 2);
    }
    const nearLift = () => {
      if (!interior || interior.up || !interior.lifts) return false;
      const w = onFoot.state.pos;
      return interior.lifts.some((l) => Math.hypot(w.x - l.x, w.z - l.z) < 1.2);
    };
    const OFFICE_LINES = ['CAN I HELP YOU? THIS FLOOR IS STAFF ONLY.', 'ARE YOU THE GUY FROM IT?', 'IF YOU ARE HERE FOR THE INTERVIEW, IT IS ON THE NEXT FLOOR.', 'SORRY, DO YOU WORK HERE?'];
    const HOME_LINES = ['HEY! WHAT ARE YOU DOING IN MY HOUSE?', 'WHO LET YOU IN?', 'UH... CAN I HELP YOU?', 'THIS IS A PRIVATE HOME, BUDDY.', 'GET OUT BEFORE I CALL THE COPS!'];
    /** Whoever's day has them behind this door now: the family at home, diners, shoppers. */
    function fillInterior(d) {
      if (!people || !people.insideAt) return;
      let inside = people.insideAt(d, gameMinute);
      // upstairs: only whoever lives (or works) on this floor; the lobby keeps the comings and goings
      if (interior.up) { const all = inside; inside = all.filter((o) => floorOfOcc(o, all, interior.up.floors) === interior.up.floor && o.why !== 'shop'); }
      const placed = seatOccupants(interior, inside, gameMinute % (24 * 60));
      for (const o of placed) {
        const s = o.spot, body = createCharacterMesh(walkerMakeMat, lookFor(o.who.look));
        body.root.position.set(s.x, s.y, s.z);
        if (s.lie) { body.root.rotation.order = 'YXZ'; body.root.rotation.set(Math.PI / 2, s.yaw + Math.PI, 0); } // on their back, head on the pillow
        else body.root.rotation.y = s.yaw;
        pipe.scene.add(body.root);
        interiorPeople.push({ body, spot: s, asleep: o.asleep, why: o.who.why, phase: (o.who.res.id * 1.3) % 6.28, head: 0 });
        if (!s.lie && !s.sit) interior.colliders.push({ cx: s.x, cz: s.z, cy: s.y + 0.9, hy: 0.9, hx: 0.25, hz: 0.25, yaw: 0, solid: true, label: 'person' });
      }
      const awake = interiorPeople.filter((o) => !o.asleep);
      const k = (d.id + Math.floor(gameMinute / 30)) >>> 0;
      if (interior.kind === 'office') {
        if (awake.length) interiorSay = { text: OFFICE_LINES[k % OFFICE_LINES.length], t: 0, k };
      } else if (interior.kind === 'home' || interior.kind === 'flat') {
        if (awake.length) interiorSay = { text: HOME_LINES[k % HOME_LINES.length], t: 0, k };
        else if (interiorPeople.length) interiorSay = { text: '(EVERYONE IS ASLEEP)', t: 0, k };
      } else if (interior.keeper) {
        const text = keeperGreeting(interior.kind, gameMinute, k);
        if (text) interiorSay = { text, t: 0, k, keeper: true };
      }
    }
    /** Seated, standing and sleeping people in the room breathe, and the awake ones watch the player. */
    function poseInteriorPeople(dt) {
      const w = onFoot.state;
      for (const o of interiorPeople) {
        const s = o.spot;
        // a shopper browses: turns along the shelf, now and then reaches out for something; someone
        // at a table eats and talks with their hands; at home they sit and watch you
        const homey = interior.kind === 'home' || interior.kind === 'flat';
        const busy = !o.asleep && !s.lie && !homey;
        const t = simClockSec + o.phase * 3;
        const browse = busy && !s.sit ? Math.sin(t * 0.21) * 0.55 : 0;
        const reach = busy ? Math.max(0, Math.sin(t * (s.sit ? 0.9 : 0.45)) - (s.sit ? 0.2 : 0.55)) * (s.sit ? 1.25 : 2.2) : 0;
        let want = 0;
        if (!o.asleep && !s.lie) {
          const dx = w.pos.x - s.x, dz = w.pos.z - s.z, near = homey ? 64 : 9;
          if (dx * dx + dz * dz < near) want = clamp(wrapAngle(Math.atan2(-dx, -dz) - s.yaw - browse), -1.1, 1.1);
        }
        o.head += (want - o.head) * Math.min(1, dt * 4);
        o.body.root.rotation.y = s.lie ? o.body.root.rotation.y : s.yaw + browse;
        o.body.pose(s.lie ? 0 : o.phase + simClockSec * 0.8, s.lie ? 0 : 0.04, { sit: s.sit || 0, headYaw: o.head, talk: Math.min(1, reach), talkT: t });
      }
      if (keeperBody && interior.keeper) poseKeeper(dt);
      if (interiorSay) {
        interiorSay.t += dt;
        if (interiorSay.next && interiorSay.t > 3.8) interiorSay = { text: interiorSay.next, t: 0, k: interiorSay.k, keeper: true, again: true };
        // stay by the counter and whoever's behind it has something more to say
        if (interiorSay.keeper && !interiorSay.again && interiorSay.t > 7 && keeperNear > 5) {
          const more = keeperMore(interior.kind, interiorSay.k + 1);
          if (more) interiorSay = { text: more, t: 0, k: interiorSay.k, keeper: true, again: true };
        }
        // a resident who keeps seeing you in their house gets firmer about it
        if ((interior.kind === 'home' || interior.kind === 'flat') && interiorSay.t > 9 && !interiorSay.again && interiorPeople.some((o) => !o.asleep)) {
          interiorSay = { text: interiorSay.k % 2 ? "I'M SERIOUS. OUT. NOW." : 'OKAY, THAT IS IT. I AM CALLING THE POLICE!', t: 0, k: interiorSay.k, again: true };
        }
      }
    }
    // whoever works here: watches you come in, turns to serve you at the counter, talks with their
    // hands while they speak, and gets on with wiping down the counter when you are off browsing
    function poseKeeper(dt) {
      const kp = interior.keeper, w = onFoot.state;
      const dx = w.pos.x - kp.x, dz = w.pos.z - kp.z, d = Math.hypot(dx, dz);
      const rel = wrapAngle(Math.atan2(-dx, -dz) - kp.yaw);
      keeperNear = d < 3.2 ? keeperNear + dt : 0;
      const turnWant = d < 3.2 ? clamp(rel * 0.6, -0.8, 0.8) : 0;
      keeperTurn += (turnWant - keeperTurn) * Math.min(1, dt * 2.5);
      const headWant = d < 8 ? clamp(rel - keeperTurn, -1.1, 1.1) : Math.sin(simClockSec * 0.4) * 0.3;
      keeperHead += (headWant - keeperHead) * Math.min(1, dt * 4);
      const speaking = interiorSay && interiorSay.keeper && interiorSay.t < 3;
      const wiping = !speaking && d > 4.5 && Math.sin(simClockSec * 0.35 + kp.look) > 0.1;
      keeperTalk += ((speaking || wiping ? 1 : 0) - keeperTalk) * Math.min(1, dt * 4);
      keeperBody.root.rotation.y = kp.yaw + keeperTurn;
      keeperBody.pose(simClockSec * 0.8, 0.04, { headYaw: keeperHead, talk: keeperTalk, talkT: wiping ? simClockSec * 1.6 : simClockSec });
    }
    function leaveDoor() {
      const d = interior.door, w = onFoot.state;
      closeInterior();
      w.pos.x = d.x + d.nx * 1.0; w.pos.z = d.z + d.nz * 1.0;
      w.pos.y = track.getGroundInfo(w.pos.x, w.pos.z).height;
      w.vel.x = 0; w.vel.z = 0; w.yaw = Math.atan2(-d.nx, -d.nz);
      footCamYaw = w.yaw;
      flashFade();
    }
    function leaveOnFoot() { closeInterior(); onFoot.leave(); showWalker(false); }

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

    function buildActiveMap(mapId) {
      horizon.setMap(mapId);
      if (root.PSXMapsRegistry && root.PSXMapsRegistry.buildMap) {
        return root.PSXMapsRegistry.buildMap(mapId, pipe.scene, texFactory, { seed: worldSeed, detail: worldDetail, region: worldRegion });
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
          return hazardsManager.sampleHazardAt(x, z, !!(wCur && wCur.rain));
        };
      }
    }
    attachTrackHazardSampler();
    const crashCamThermal = (root.PSXCrashCamThermal && root.PSXCrashCamThermal.createCrashCamAndThermal)
      ? root.PSXCrashCamThermal.createCrashCamAndThermal(hudRoot, pipe.scene, pipe.lights)
      : null;

    const winchMgr = (root.PSXWinchTether && root.PSXWinchTether.createWinchManager)
      ? root.PSXWinchTether.createWinchManager(pipe.scene)
      : null;
    let worldExtrasMgr = (root.PSXWorldExtras && root.PSXWorldExtras.createWorldExtrasManager)
      ? root.PSXWorldExtras.createWorldExtrasManager(pipe.scene, track, currentMapId)
      : null;
    const nightSky = createNightSky(pipe.scene);
    const atmosphereMgr = (root.PSXVolumetricAtmosphere && root.PSXVolumetricAtmosphere.createVolumetricAtmosphere)
      ? root.PSXVolumetricAtmosphere.createVolumetricAtmosphere(pipe.scene, pipe.lights)
      : null;
    const survivalPhotoMgr = (root.PSXSurvivalAndPhoto && root.PSXSurvivalAndPhoto.createSurvivalAndPhotoManager)
      ? root.PSXSurvivalAndPhoto.createSurvivalAndPhotoManager()
      : null;

    // Compact game-native PSX banner for Jump Distance / Survival Wave / Winch / Photo Mode
    const loadingEl = document.createElement('div');
    loadingEl.id = 'psx-loading';
    loadingEl.textContent = 'LOADING';
    document.body.appendChild(loadingEl);
    const fadeEl = document.createElement('div');
    fadeEl.id = 'psx-fade';
    document.body.appendChild(fadeEl);
    function showLoading(on) { loadingEl.classList.toggle('on', !!on); }
    function flashFade() {
      fadeEl.style.transition = 'none';
      fadeEl.style.opacity = '1';
      void fadeEl.offsetWidth; // restart the transition
      fadeEl.style.transition = 'opacity 0.7s ease-out';
      fadeEl.style.opacity = '0';
    }

    const statusBanner = document.createElement('div');
    statusBanner.id = 'psx-live-banner';
    statusBanner.style.cssText = 'position:absolute;top:52px;left:50%;transform:translateX(-50%);padding:4px 10px;background:#181c22;border:2px solid #d9a02b;color:#f0ead6;font:bold 12px monospace;letter-spacing:1px;display:none;pointer-events:none;text-align:center;z-index:22;';
    hudRoot.appendChild(statusBanner);

    // the time of day in the open city, under the minimap
    const clockEl = document.createElement('div');
    clockEl.id = 'psx-clock';
    clockEl.style.display = 'none';
    hudRoot.appendChild(clockEl);
    let clockShown = '';
    function showClock() {
      const on = !!people;
      clockEl.style.display = on ? 'block' : 'none';
      if (!on) return;
      const m = Math.floor(gameMinute) % (24 * 60), h = Math.floor(m / 60), mm = m % 60;
      const txt = (h % 12 || 12) + ':' + (mm < 10 ? '0' : '') + mm + (h < 12 ? ' AM' : ' PM');
      if (txt !== clockShown) { clockEl.textContent = txt; clockShown = txt; }
    }

    const aiFleet = (root.PSXAIFleet && root.PSXAIFleet.createAIFleetManager)
      ? root.PSXAIFleet.createAIFleetManager(pipe.scene, texFactory, debrisManager)
      : null;

    const cockpit = (root.PSXCockpitView && root.PSXCockpitView.createCockpitOverlay)
      ? root.PSXCockpitView.createCockpitOverlay(hudRoot)
      : null;

    const weather = (root.PSXSandboxWeather && root.PSXSandboxWeather.createWeatherSystem)
      ? root.PSXSandboxWeather.createWeatherSystem(pipe.scene, pipe.lights, hudRoot)
      : null;

    let playerVis = null;
    let playerSim = null;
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
        worldSeed: worldSeed,
        specKey: playerSpecKey,
        weatherId: currentWeatherId,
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
        crashCamEnabled: crashCamEnabled,
        thermalVisionEnabled: thermalVisionEnabled
      });
    }

    function spawnPlayer(specKey, keepPos) {
      const validKey = root.VehicleModels.VEHICLE_SPECS[specKey] ? specKey : 'sedan90';
      const baseSpawn = (track && track.spawns && track.spawns.player)
        ? track.spawns.player
        : { x: 0, y: 0.85, z: 45, yaw: 0 };
      const groundInfo = (track && track.getGroundInfo) ? track.getGroundInfo(baseSpawn.x, baseSpawn.z) : null;
      const groundH = (groundInfo && Number.isFinite(groundInfo.height))
        ? groundInfo.height
        : ((track && track.sampleHeight) ? track.sampleHeight(baseSpawn.x, baseSpawn.z) : 0);
      const prevSpawn = (keepPos && playerSim)
        ? { x: playerSim.pos.x, y: Math.max(groundH + 0.85, playerSim.pos.y + 0.15), z: playerSim.pos.z, yaw: playerSim.yaw }
        : { x: baseSpawn.x, y: Math.max(baseSpawn.y || 0.85, groundH + 0.85), z: baseSpawn.z, yaw: baseSpawn.yaw || 0 };

      if (playerVis && playerVis.root) {
        pipe.scene.remove(playerVis.root);
        const disposedGeos = new Set();
        playerVis.root.traverse(function (obj) {
          if (obj.geometry && !disposedGeos.has(obj.geometry) && typeof obj.geometry.dispose === 'function') {
            disposedGeos.add(obj.geometry);
            obj.geometry.dispose();
          }
        });
      }
      if (playerSim) {
        debrisManager.clearForVehicle(playerSim);
      }

      playerSpecKey = validKey;
      playerVis = root.VehicleModels.buildVehicleVisuals(validKey, texFactory, {});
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
      entry.vis.root.traverse(function (o) { if (o.geometry) o.geometry.dispose(); });
      debrisManager.clearForVehicle(entry.sim);
    }

    // a traffic car was touched: swap it for a real physics car moving at its speed
    function buildTrafficModel(specKey) {
      const VM = root.VehicleModels;
      const vis = VM.buildVehicleVisuals(VM.VEHICLE_SPECS[specKey] ? specKey : 'sedan90', texFactory, {});
      if (vis.setHeadlights) vis.setHeadlights(headlightsOn);
      return vis;
    }

    function promoteTraffic(car) {
      const VM = root.VehicleModels, VP = root.VehiclePhysics;
      const specKey = VM.VEHICLE_SPECS[car.specKey] ? car.specKey : 'sedan90';
      if (promoted.length >= PROMOTED_MAX) releasePromoted(promoted.shift());
      const vis = VM.buildVehicleVisuals(specKey, texFactory, {});
      if (vis.setPaintColor) vis.setPaintColor(car.color);
      if (vis.setXRay) vis.setXRay(xrayEnabled);
      if (vis.setHeadlights) vis.setHeadlights(headlightsOn);
      pipe.scene.add(vis.root);
      const y = track.sampleHeight(car.x, car.z) + 0.75;
      const sim = new VP.VehicleSim(specKey, { spec: VM.VEHICLE_SPECS[specKey], visuals: vis, debrisManager: debrisManager, spawn: { x: car.x, y: y, z: car.z, yaw: car.yaw }, isTarget: true });
      sim.vel.x = -Math.sin(car.yaw) * car.speed;
      sim.vel.z = -Math.cos(car.yaw) * car.speed;
      promoted.push({ sim: sim, vis: vis, specKey: specKey, color: car.color, car: car, driver: true });
      return true;
    }

    // ---- headlights on the road at night: the player's car, the AI and the traffic ----
    let carLights = null;
    const lightList = [], lightPool = [];
    const groundAt = function (x, z) { return track.getGroundInfo ? track.getGroundInfo(x, z).height : track.sampleHeight(x, z); };
    function lightFor(i, x, z, y, yaw, hl, beam, torch) {
      const o = lightPool[i] || (lightPool[i] = { x: 0, z: 0, y: 0, yaw: 0, hl: 0, beam: 1, torch: false });
      o.x = x; o.z = z; o.y = y; o.yaw = yaw; o.hl = hl; o.beam = beam; o.torch = !!torch;
      lightList.push(o);
    }
    function updateCarLights(atmoState) {
      if (!track || !pipe.scene) return;
      if (!carLights) carLights = createCarLights(pipe.scene);
      const dayT = atmoState && atmoState.dayT != null ? atmoState.dayT : (headlightsOn ? 1 : 0);
      const t = clamp((dayT - 0.4) / 0.5, 0, 1), night = t * t * (3 - 2 * t);
      lightList.length = 0;
      let n = 0;
      if (night > 0.04) {
        const fx = playerSim ? playerSim.pos.x : 0, fz = playerSim ? playerSim.pos.z : 0;
        if (playerSim && headlightsOn) lightFor(n++, playerSim.pos.x, playerSim.pos.z, playerSim.pos.y, playerSim.yaw, (playerSim.spec && playerSim.spec.halfLength) || 2.2, playerVis && playerVis.beamLevel ? playerVis.beamLevel() : 1);
        if (torchOn && onFoot.state.active && !interior && owned.has('torch')) lightFor(n++, onFoot.state.pos.x, onFoot.state.pos.z, null, onFoot.state.yaw, 0, 1, true);
        const ai = aiFleet ? aiFleet.getAISims() : [];
        for (let i = 0; i < ai.length; i++) {
          const s = ai[i];
          if (headlightsOn && s && s.pos) lightFor(n++, s.pos.x, s.pos.z, s.pos.y, s.yaw, (s.spec && s.spec.halfLength) || 2.2, 1);
        }
        if (traffic) {
          const tcs = traffic.cars();
          for (let i = 0; i < tcs.length && n < 90; i++) {
            const c = tcs[i];
            if (Math.abs(c.x - fx) > 170 || Math.abs(c.z - fz) > 170) continue;
            lightFor(n++, c.x, c.z, null, c.yaw, c.hz, 1);
          }
        }
      }
      if (traffic) traffic.setNight(night);
      carLights.update(lightList, night, groundAt);
    }

    // ---- taking a car off the street: walk up to one that has stopped and press F ----
    let copRamCool = 0; // seconds before another ram on a police car counts
    let streetSay = null; // what the driver shouts, shown for a moment
    let streetScare = null; // where people nearby were just frightened
    const BAIL_LINES = ["HEY! THAT'S MY CAR!", 'WHAT ARE YOU DOING?! GET OUT!', 'STOP! THIEF!', 'NO NO NO, NOT AGAIN!', 'SOMEBODY CALL THE POLICE! MY CAR!'];
    // what a held-up driver shouts out of the window
    const HONK_FOOT = ['GET OUT OF THE ROAD!', 'MOVE IT, PAL!', "ARE YOU CRAZY?! IT'S A ROAD!", 'HEY! USE THE SIDEWALK!', 'I HAVE PLACES TO BE!'];
    const HONK_CAR = ["YOU CAN'T STOP THERE!", 'MOVE YOUR CAR!', 'NICE PARKING, GENIUS!', 'COME ON, MOVE IT!'];
    let streetHorn = null; // where a horn just sounded, for people to look round
    let streetBlast = null; // where a car just blew up
    const ramBefore = { me: { pos: { x: 0, z: 0 }, vel: { x: 0, z: 0 } }, cops: [] };
    const streetFires = []; // cars burning near the player, for people to keep away from and watch
    // ---- wanted: stars, police that come for you, losing them or getting caught ----
    const wanted = createWanted();
    let fleetBeforeWanted = null; // the sandbox AI as it was before the police came: put back after
    const wantedEl = document.createElement('div');
    wantedEl.id = 'psx-wanted';
    wantedEl.style.display = 'none';
    hudRoot.appendChild(wantedEl);
    let wantedShown = '';
    function updateWantedHud() {
      const lv = wanted.level();
      // the stars flash while the police have lost sight of you
      const full = wanted.cooling() > 0 && wanted.cooling() < LOSE_BASE + LOSE_PER_STAR * lv - 1.5;
      const txt = lv ? '★'.repeat(lv) + '☆'.repeat(MAX_STARS - lv) : '';
      const key = txt + (full ? (Math.floor(performance.now() / 350) % 2) : '');
      if (key === wantedShown) return;
      wantedShown = key;
      wantedEl.style.display = lv ? 'block' : 'none';
      wantedEl.textContent = txt;
      wantedEl.style.opacity = full && Math.floor(performance.now() / 350) % 2 ? '0.25' : '1';
    }
    // ---- money and deliveries: the player's cash, and work from the people behind shop counters ----
    const wallet = createWallet(typeof localStorage !== 'undefined' ? localStorage : null);
    const cashEl = document.createElement('div');
    cashEl.id = 'psx-cash';
    cashEl.style.display = 'none';
    hudRoot.appendChild(cashEl);
    const jobEl = document.createElement('div');
    jobEl.id = 'psx-job';
    jobEl.style.display = 'none';
    hudRoot.appendChild(jobEl);
    let cashShown = '', jobShown = '', cashPop = null; // the last change to the cash, shown beside it for a moment
    // ---- what the player eats, drinks and owns: energy, the counter menu, the barber, the flashlight ----
    const store = typeof localStorage !== 'undefined' ? localStorage : null;
    const energy = createEnergy(store);
    const owned = new Set();
    try { const r = store && store.getItem('psx_pg_items'); if (r) for (const it of JSON.parse(r)) owned.add(String(it)); } catch { /* storage blocked or corrupt */ }
    const saveOwned = () => { try { if (store) store.setItem('psx_pg_items', JSON.stringify([...owned])); } catch { /* storage blocked */ } };
    let myHair = null;
    try { const r = store && store.getItem('psx_pg_hair'); if (r !== null && r !== undefined && Number.isFinite(Number(r))) myHair = Number(r); } catch { /* storage blocked */ }
    let torchOn = false, eatT = 0, hungerWarned = false, energyMinute = null, energyShown = '', menuAxis = 0;
    /** @type {{items: any[], sel: number} | null} the counter menu, while it's open */
    let counterMenu = null;
    const energyEl = document.createElement('div');
    energyEl.id = 'psx-energy';
    energyEl.style.display = 'none';
    hudRoot.appendChild(energyEl);
    const menuEl = document.createElement('div');
    menuEl.id = 'psx-menu';
    menuEl.style.display = 'none';
    hudRoot.appendChild(menuEl);
    function drawMenu() {
      if (!counterMenu) { menuEl.style.display = 'none'; return; }
      menuEl.style.display = 'block';
      menuEl.textContent = '';
      const head = document.createElement('div');
      head.className = 'head';
      head.textContent = (interior && interior.label) || 'COUNTER';
      menuEl.appendChild(head);
      counterMenu.items.forEach((it, i) => {
        const row = document.createElement('div');
        const have = it.item && owned.has(it.item);
        row.className = 'row' + (i === counterMenu.sel ? ' sel' : '') + (it.price > wallet.cash || have ? ' dim' : '');
        const name = document.createElement('span');
        name.textContent = (i === counterMenu.sel ? '> ' : '  ') + it.name;
        const price = document.createElement('span');
        price.className = 'price';
        price.textContent = have ? 'OWNED' : it.price ? cashText(it.price) : '';
        row.appendChild(name); row.appendChild(price);
        menuEl.appendChild(row);
      });
      const foot = document.createElement('div');
      foot.className = 'foot';
      foot.textContent = '[W/S] CHOOSE  [F] OK  [ESC] BACK';
      menuEl.appendChild(foot);
    }
    function openCounter() { counterMenu = { items: menuFor(interior.kind, gameMinute), sel: 0 }; drawMenu(); }
    function closeCounter() { counterMenu = null; drawMenu(); }
    function moveMenu(d) {
      if (!counterMenu) return;
      const n = counterMenu.items.length;
      counterMenu.sel = (counterMenu.sel + d + n) % n;
      drawMenu();
    }
    /** The player takes what's picked on the menu: pays, and eats it, drinks it, wears it or pockets it. */
    function pickMenu() {
      const it = counterMenu.items[counterMenu.sel];
      if (it.id === 'leave') { closeCounter(); return; }
      if (it.id === 'work') { closeCounter(); askForWork(); return; }
      const r = tryBuy(it, wallet.cash, owned);
      keeperSays(r.say);
      if (!r.ok) { drawMenu(); return; }
      payOut(it.price);
      closeCounter();
      if (it.energy || it.tipsy || it.sober) {
        energy.take({ energy: it.energy || 0, tipsy: (it.tipsy || 0) - (it.sober || 0) });
        if (it.energy || it.tipsy) eatT = 2.4; // a moment to eat or drink it, hand to mouth
      }
      if (it.item) { owned.add(it.item); saveOwned(); }
      if (it.hair != null) {
        // in the chair while the clock moves on, and out with a new head of hair
        myHair = it.hair;
        try { if (store) store.setItem('psx_pg_hair', String(it.hair)); } catch { /* storage blocked */ }
        if (walkerBody && walkerBody.setTint) walkerBody.setTint('hair', it.hair);
        flashFade();
        gameMinute += 25;
      }
    }
    function updateEnergy(dt) {
      const on = !!people;
      if (on) {
        if (energyMinute === null) energyMinute = gameMinute;
        const gm = clamp(gameMinute - energyMinute, 0, 600);
        energyMinute = gameMinute;
        const w = onFoot.state, sp = w.active ? Math.hypot(w.vel.x, w.vel.z) : 0;
        energy.tick(dt, gm, w.active ? (sp > 3 ? 'run' : sp > 0.4 ? 'walk' : 'still') : 'drive');
        if (energy.value < HUNGRY && !hungerWarned) { hungerWarned = true; streetSay = { text: 'YOUR STOMACH GROWLS. TIME TO EAT SOMETHING.', t: 0, plain: true }; }
        else if (energy.value > HUNGRY + 10) hungerWarned = false;
      }
      if (eatT > 0) eatT -= dt;
      if (counterMenu && (!interior || !atCounter())) closeCounter();
      // a gamepad stick or the touch pad moves through the menu a step at a time
      if (counterMenu) {
        const ax = gpInput.throttle - gpInput.brake + touchInput.throttle - touchInput.brake;
        const step = ax > 0.5 ? -1 : ax < -0.5 ? 1 : 0;
        if (step && step !== menuAxis) moveMenu(step);
        menuAxis = step;
      }
      const v = energy.value, cells = Math.round(v / 12.5);
      const label = energy.label();
      const et = on ? 'FOOD ' + '\u25A0'.repeat(cells) + '\u00B7'.repeat(8 - cells) + (label ? ' ' + label : '') : '';
      if (et !== energyShown) {
        energyShown = et;
        energyEl.style.display = on ? 'block' : 'none';
        energyEl.textContent = et;
        energyEl.className = v < HUNGRY ? 'low' : energy.tipsy > 0.15 ? 'tipsy' : '';
      }
    }
    /** @type {any} the delivery under way: what, from which counter, to which door, and how long it has taken */
    let job = null;
    let starsSeen = 0; // how many stars the police were after you with, for the fine when they catch you
    const workGiven = new Map(); // shop door id -> game minute that counter last handed out work
    let parcelMesh = null, marker = null, recipient = null;
    const stepParcels = []; // parcels left on a doorstep when nobody was home
    let parcelTex = null;
    function makeParcelTexture() {
      const c = document.createElement('canvas');
      c.width = c.height = 32;
      const x = c.getContext('2d');
      x.fillStyle = '#a5784a'; x.fillRect(0, 0, 32, 32);
      for (let i = 0; i < 70; i++) { x.fillStyle = Math.random() < 0.5 ? '#9a6e42' : '#b08352'; x.fillRect((Math.random() * 32) | 0, (Math.random() * 32) | 0, 1, 1); }
      x.fillStyle = '#8a5e36'; x.fillRect(0, 0, 32, 1); x.fillRect(0, 31, 32, 1); x.fillRect(0, 0, 1, 32); x.fillRect(31, 0, 1, 32);
      x.fillStyle = '#d6c49a'; x.fillRect(13, 0, 6, 32); // packing tape
      x.fillStyle = '#c2b088'; x.fillRect(13, 0, 1, 32);
      x.fillStyle = '#eee8d8'; x.fillRect(3, 19, 8, 6); // the address label
      x.fillStyle = '#3a3a3a'; x.fillRect(4, 20, 6, 1); x.fillRect(4, 22, 5, 1);
      const t = new THREE.CanvasTexture(c);
      t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter;
      return t;
    }
    function makeParcel() {
      if (!parcelTex) parcelTex = makeParcelTexture();
      const m = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.3, 0.34), walkerMakeMat({ map: parcelTex }));
      m.name = 'parcel';
      return m;
    }
    function dropMesh(m) { if (!m) return; if (m.parent) m.parent.remove(m); m.geometry.dispose(); m.material.dispose(); }
    function holdParcel(on) {
      if (on && !parcelMesh && walkerBody) {
        parcelMesh = makeParcel();
        parcelMesh.position.set(0, 1.06, -0.36); // against the chest, in both hands
        walkerBody.root.add(parcelMesh);
      }
      if (!on && parcelMesh) { dropMesh(parcelMesh); parcelMesh = null; }
    }
    function makeMarker() {
      const g = new THREE.Group();
      g.name = 'job-marker';
      const mat = new THREE.MeshBasicMaterial({ color: 0xffd23f, fog: false });
      const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.1, 4), mat);
      arrow.rotation.x = Math.PI; // point down at the door
      const edge = new THREE.Mesh(new THREE.ConeGeometry(0.66, 1.3, 4), new THREE.MeshBasicMaterial({ color: 0x111111, fog: false, side: THREE.BackSide }));
      edge.rotation.x = Math.PI;
      const spin = new THREE.Group();
      spin.add(arrow); spin.add(edge);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.75, 1.05, 12), new THREE.MeshBasicMaterial({ color: 0xffd23f, fog: false, transparent: true, opacity: 0.55, depthWrite: false, side: THREE.DoubleSide }));
      ring.rotation.x = -Math.PI / 2;
      g.add(spin); g.add(ring);
      g.userData = { spin, ring };
      return g;
    }
    function clearMarker() {
      if (!marker) return;
      pipe.scene.remove(marker);
      marker.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      marker = null;
    }
    function endJob() {
      job = null;
      holdParcel(false);
      clearMarker();
      if (minimap) minimap.setTarget(null);
    }
    function earn(n) { wallet.add(n); cashPop = { text: '+' + cashText(n), t: 0, good: true }; }
    function payOut(n) { const got = wallet.take(n); if (got) cashPop = { text: '-' + cashText(got), t: 0, good: false }; return got; }
    /** Close enough to whoever works here to talk to them over the counter. */
    function atCounter() {
      if (!interior || !interior.keeper) return false;
      const w = onFoot.state.pos;
      return Math.hypot(w.x - interior.keeper.x, w.z - interior.keeper.z) < 3.2;
    }
    function keeperSays(text, extra) { interiorSay = Object.assign({ text, t: 0, k: interiorSay ? interiorSay.k : 0, keeper: true, again: true }, extra || {}); }
    /** The player asks whoever is behind the counter for work: a parcel to take to someone's home. */
    function askForWork() {
      const d = interior.door, kind = interior.kind;
      if (!offersWork(kind)) { keeperSays(kind === 'bar' ? "I DON'T NEED A HAND, I NEED CUSTOMERS." : 'SORRY, NOTHING FOR YOU HERE.'); return; }
      if (job) { keeperSays(job.from.id === d.id ? 'WHAT ARE YOU STILL DOING HERE? GO!' : "FINISH THE DELIVERY YOU'RE ON FIRST."); return; }
      const last = workGiven.get(d.id);
      if (last !== undefined && gameMinute - last < JOB_GAP) { keeperSays('NOTHING RIGHT NOW. TRY ME AGAIN LATER.'); return; }
      const k = (d.id * 31 + Math.floor(gameMinute / JOB_GAP)) >>> 0;
      const to = track.doorsWithin ? pickDropoff(track.doorsWithin(d.x, d.z, MAX_DROP), d, k) : null;
      if (!to) { keeperSays('NOTHING TO SEND OUT TODAY, SORRY.'); return; }
      const j = makeJob(kind, d, to, k);
      job = Object.assign(j, { from: d, to, t: 0 });
      workGiven.set(d.id, gameMinute);
      keeperSays(j.line, { next: cashText(j.pay) + ' IF IT GETS THERE IN ' + clockText(j.limit) + ". IT'S ON YOUR MAP." });
      holdParcel(true);
      if (minimap) minimap.setTarget(to);
    }
    /** At the door of the home the parcel is for: whoever is in comes out and takes it, and pays. */
    function deliver() {
      const d = job.to, w = onFoot.state;
      const inside = people && people.insideAt ? people.insideAt(d, gameMinute) : [];
      const home = inside.length > 0; // whoever ordered is waiting up for it, even late
      const pay = payFor(job, job.t);
      const line = deliveredLine(job, job.t, home);
      earn(pay);
      streetSay = { text: line, t: 0, plain: !home };
      const gy = track.getGroundInfo(d.x, d.z).height;
      holdParcel(false);
      if (home) {
        if (recipient) { pipe.scene.remove(recipient.body.root); recipient.body.dispose(); }
        const body = createCharacterMesh(walkerMakeMat, lookFor(inside[0].look));
        body.root.position.set(d.x + d.nx * 0.35, gy, d.z + d.nz * 0.35);
        body.root.rotation.y = Math.atan2(-d.nx, -d.nz); // out of the door, towards the street
        const box = makeParcel();
        box.position.set(0, 1.06, -0.36);
        box.visible = false;
        body.root.add(box);
        pipe.scene.add(body.root);
        recipient = { body, box, t: 0, yaw: body.root.rotation.y, head: 0 };
      } else {
        const box = makeParcel();
        box.position.set(d.x + d.nx * 0.7, gy + 0.15, d.z + d.nz * 0.7);
        box.rotation.y = Math.atan2(d.nx, d.nz) + 0.3;
        pipe.scene.add(box);
        stepParcels.push({ mesh: box, t: 0 });
      }
      // stand back off the step, facing the door, to hand it over
      w.vel.x = 0; w.vel.z = 0;
      w.pos.x = d.x + d.nx * 1.45; w.pos.z = d.z + d.nz * 1.45; w.yaw = Math.atan2(d.nx, d.nz);
      const job0 = job;
      endJob();
      return job0;
    }
    /** The clock on the delivery, the marker over the door, the cash, and anyone at a door. */
    function updateJobs(dt) {
      if (job) {
        job.t += dt;
        if (job.t > job.limit * GIVE_UP) {
          endJob();
          streetSay = { text: 'THE CUSTOMER CALLED THE STORE AND CANCELLED. NO PAY.', t: 0, plain: true };
        }
      }
      const mAt = job ? { x: job.to.x + job.to.nx * 1.1, z: job.to.z + job.to.nz * 1.1 } : fareMarkAt();
      if (!mAt && marker) clearMarker();
      if (mAt && track && track.getGroundInfo) {
        if (!marker) { marker = makeMarker(); pipe.scene.add(marker); }
        const mx = mAt.x, mz = mAt.z, gy = track.getGroundInfo(mx, mz).height;
        const cam = pipe.camera.position;
        const far = Math.hypot(cam.x - mx, cam.z - mz);
        const s = clamp(far / 40, 1, 6); // stays the same size on screen from across town
        marker.position.set(mx, gy, mz);
        marker.userData.spin.position.y = 2.4 + s * 1.2 + Math.sin(simClockSec * 3) * 0.15 * s;
        marker.userData.spin.scale.setScalar(s);
        marker.userData.spin.rotation.y += dt * 1.8;
        marker.userData.ring.position.y = 0.05;
        marker.userData.ring.visible = far < 60;
        marker.visible = !interior;
      }
      if (recipient) {
        const r = recipient, w = onFoot.state.pos;
        r.t += dt;
        // they come to the door, look at you, take it with both hands, and go back in
        const rp = r.body.root.position;
        const rel = wrapAngle(Math.atan2(-(w.x - rp.x), -(w.z - rp.z)) - r.yaw);
        r.head += (clamp(rel, -1, 1) - r.head) * Math.min(1, dt * 4);
        const taking = r.t > 1.2;
        r.box.visible = taking;
        // then turn round and go back in with it
        const going = r.t > 3.6;
        if (going) {
          r.body.root.rotation.y = r.yaw + Math.PI;
          rp.x += Math.sin(r.yaw) * dt * 1.1; rp.z += Math.cos(r.yaw) * dt * 1.1;
        }
        r.body.pose(going ? simClockSec * 7 : 0, going ? 0.3 : 0, { headYaw: going ? 0 : r.head, talk: taking ? 0 : 1, talkT: simClockSec, carry: taking ? 1 : 0 });
        if (r.t > 4.6 || Math.hypot(w.x - rp.x, w.z - rp.z) > 40) {
          pipe.scene.remove(r.body.root); dropMesh(r.box); r.body.dispose(); recipient = null;
        }
      }
      for (let i = stepParcels.length - 1; i >= 0; i--) {
        const p = stepParcels[i];
        p.t += dt;
        const w = onFoot.state.active ? onFoot.state.pos : playerSim ? playerSim.pos : null;
        // someone takes it in once you've gone
        if (p.t > 120 || (w && Math.hypot(w.x - p.mesh.position.x, w.z - p.mesh.position.z) > 150)) { dropMesh(p.mesh); stepParcels.splice(i, 1); }
      }
      // the cash, under the clock, and how the delivery is going under that
      const on = !!people;
      if (cashPop) { cashPop.t += dt; if (cashPop.t > 3) cashPop = null; }
      const ct = on ? cashText(wallet.cash) + (cashPop ? ' ' + cashPop.text : '') : '';
      if (ct !== cashShown) {
        cashShown = ct;
        cashEl.style.display = on ? 'block' : 'none';
        cashEl.textContent = ct;
        cashEl.className = cashPop ? (cashPop.good ? 'up' : 'down') : '';
      }
      let jt = '';
      if (on && job) {
        const late = job.t > job.limit;
        const me = onFoot.state.active ? onFoot.state.pos : playerSim.pos;
        const m = Math.round(Math.hypot(job.to.x - me.x, job.to.z - me.z) / 10) * 10;
        jt = job.item + ' · ' + (late ? 'LATE' : clockText(job.limit - job.t)) + ' · ' + m + 'M';
        if (late !== jobEl.classList.contains('late')) jobEl.classList.toggle('late', late);
      } else if (on && fare) {
        jt = fareHud();
        const late = !!(fare.stage === 'ride' && fare.rideT > fare.ride.limit);
        if (late !== jobEl.classList.contains('late')) jobEl.classList.toggle('late', late);
      }
      if (jt !== jobShown) { jobShown = jt; jobEl.style.display = jt ? 'block' : 'none'; jobEl.textContent = jt; }
    }
    // ---- fares: people on the sidewalk who wave your car down and pay for the ride ----
    /** @type {any} the fare: coming out to the curb, waving, getting in, riding, or getting out and going */
    let fare = null;
    let fareCool = 25; // seconds of driving before someone waves you down
    let lastCarSpeed = 0, faresDone = 0;
    function carFwd() { return { x: -Math.sin(playerSim.yaw), z: -Math.cos(playerSim.yaw) }; }
    function fareTarget(t) { if (minimap && !job) minimap.setTarget(t); }
    function fareBody(F, x, z) {
      if (F.body) return;
      F.body = createCharacterMesh(walkerMakeMat, lookFor(F.look));
      F.x = x; F.z = z;
      pipe.scene.add(F.body.root);
    }
    function dropFareBody(F) { if (!F.body) return; pipe.scene.remove(F.body.root); F.body.dispose(); F.body = null; }
    function endFare() {
      if (!fare) return;
      dropFareBody(fare);
      fare = null;
      if (!job) { clearMarker(); if (minimap) minimap.setTarget(null); }
    }
    /** Someone comes out of a door up ahead and waves; where they are going is settled now. */
    function trySpawnFare() {
      const p = playerSim.pos, f = carFwd();
      const d = pickHail(track.doorsWithin(p.x + f.x * 70, p.z + f.z * 70, 50), p, f);
      const curb = d && track.curbFor(d);
      if (!curb || (curb.x - p.x) * f.x + (curb.z - p.z) * f.z < HAIL_MIN - 5) return false;
      const k = (d.id * 131 + faresDone * 17 + Math.floor(gameMinute)) >>> 0;
      let to = null, toCurb = null;
      for (const t of rideTargets(d, k)) {
        const c = pickDestination(track.doorsWithin(t.x, t.z, 90), d, t);
        const cc = c && track.curbFor(c);
        if (cc) { to = c; toCurb = cc; break; }
      }
      if (!to) return false;
      const ride = makeRide(d, to, k, gameMinute);
      fare = { stage: 'out', door: d, curb, to, toCurb, ride, look: 5000 + (k % 997), body: null, x: 0, z: 0, yaw: 0, t: 0, rideT: 0, bumps: 0, phase: 0, head: 0, aim: null, chat: 0, saidLate: false };
      fareBody(fare, d.x + d.nx * 0.4, d.z + d.nz * 0.4);
      fare.yaw = Math.atan2(-d.nx, -d.nz);
      streetSay = { text: 'SOMEONE UP AHEAD IS WAVING FOR A RIDE', t: 0, plain: true };
      fareTarget(curb);
      return true;
    }
    /** Walk the fare toward a point; returns how far is left. */
    function walkFare(F, tx, tz, dt, speed) {
      const dx = tx - F.x, dz = tz - F.z, r = Math.hypot(dx, dz);
      if (r < 0.05) return 0;
      const s = Math.min(r, speed * dt);
      F.x += (dx / r) * s; F.z += (dz / r) * s;
      F.yaw = Math.atan2(-dx, -dz);
      F.phase += s * 6;
      return r - s;
    }
    /** The side of the car nearer to a point, a step out from the doors. */
    function carSide(x, z) {
      const p = playerSim.pos, rx = Math.cos(playerSim.yaw), rz = -Math.sin(playerSim.yaw);
      const s = (x - p.x) * rx + (z - p.z) * rz >= 0 ? 1 : -1;
      return { x: p.x + rx * 1.35 * s, z: p.z + rz * 1.35 * s };
    }
    /** The fare climbs out beside the car and heads for (tx, tz). */
    function fareOut(F, tx, tz, via) {
      const sd = carSide(via ? via.x : tx, via ? via.z : tz);
      fareBody(F, sd.x, sd.z);
      F.aim = { x: tx, z: tz };
      F.via = via || null; // up onto the curb in front of the door first, so they use the gate
      F.stage = 'leave'; F.t = 0;
      if (!job) { clearMarker(); if (minimap) minimap.setTarget(null); }
    }
    function updateFares(dt) {
      const spd = playerSim ? Math.hypot(playerSim.vel.x, playerSim.vel.z) : 0;
      const bumped = !!playerSim && isBump(lastCarSpeed, spd, dt);
      lastCarSpeed = spd;
      const driving = !!(people && playerSim && !onFoot.state.active && !interior && track && track.doorsWithin && track.curbFor);
      if (!fare) {
        if (!driving || job || wanted.level()) return;
        fareCool -= dt * (spd > 3 ? 1 : 0.3); // they wave at cars going by, not parked ones
        if (fareCool <= 0) fareCool = trySpawnFare() ? 0 : 4;
        return;
      }
      const F = fare, car = playerSim ? playerSim.pos : null;
      F.t += dt;
      let walking = 0, hail = 0, headTo = null;
      if (F.stage === 'out') {
        walking = 1.3;
        if (walkFare(F, F.curb.x, F.curb.z, dt, walking) <= 0) { F.stage = 'wave'; F.t = 0; }
      } else if (F.stage === 'wave') {
        hail = 1;
        if (car) { F.yaw = Math.atan2(-(car.x - F.x), -(car.z - F.z)); headTo = car; }
        const dCar = car ? Math.hypot(car.x - F.x, car.z - F.z) : Infinity;
        if (driving && spd < 1.6 && dCar < 9.5) { F.stage = 'board'; F.t = 0; }
        else if (job || wanted.level() || dCar > 220 || (F.t > WAIT && dCar > 40)) {
          // they give up on you and go back in
          F.aim = { x: F.door.x, z: F.door.z }; F.stage = 'leave'; F.t = 0;
          if (!job) { clearMarker(); if (minimap) minimap.setTarget(null); }
        }
      } else if (F.stage === 'board') {
        const sd = carSide(F.x, F.z);
        walking = 1.6;
        const left = walkFare(F, sd.x, sd.z, dt, walking);
        if (!driving || spd > 2.5) {
          F.stage = 'wave'; F.t = 0;
          streetSay = { text: 'HEY! WAIT FOR ME!', t: 0 };
        } else if (left < 0.35) {
          dropFareBody(F);
          F.stage = 'ride'; F.rideT = 0;
          streetSay = { text: F.ride.line, t: 0 };
          fareTarget(F.toCurb);
        }
      } else if (F.stage === 'ride') {
        F.rideT += dt;
        if (bumped) { F.bumps++; streetSay = { text: bumpLine(F.bumps), t: 0 }; }
        // they pass the time, and say so once you're late
        else if (!F.saidLate && F.rideT > F.ride.limit) { F.saidLate = true; streetSay = { text: LATE_LINE, t: 0 }; }
        else if (!streetSay && F.chat < 3 && F.rideT > 14 + F.chat * 35) streetSay = { text: chatLine(F.chat++, F.look, gameMinute), t: 0 };
        const away = { x: F.toCurb.x, z: F.toCurb.z };
        if (!playerSim) { endFare(); return; }
        if (onFoot.state.active) {
          // you got out mid-ride: they get out too and set off towards where they were going
          streetSay = { text: "FINE, I'LL WALK. YOU'RE NOT GETTING A CENT.", t: 0 };
          const p = playerSim.pos, gx = F.toCurb.x - p.x, gz = F.toCurb.z - p.z, gl = Math.hypot(gx, gz) || 1;
          fareOut(F, p.x + (gx / gl) * 10, p.z + (gz / gl) * 10);
        } else if (wanted.level() || F.rideT > F.ride.limit * QUIT) {
          F.stage = 'bail';
          streetSay = { text: wanted.level() ? 'THE POLICE? LET ME OUT OF HERE!' : "FORGET IT. LET ME OUT HERE, I'LL WALK.", t: 0 };
        } else if (spd < 1.6 && Math.hypot(car.x - away.x, car.z - away.z) < 12) {
          const pay = payRide(F.ride, F.rideT, F.bumps);
          earn(pay);
          faresDone++;
          streetSay = { text: rideLine(F.ride, F.rideT, F.bumps), t: 0 };
          fareOut(F, F.to.x + F.to.nx * 0.3, F.to.z + F.to.nz * 0.3, F.toCurb);
        }
      } else if (F.stage === 'bail') {
        if (!playerSim) { endFare(); return; }
        if (onFoot.state.active || spd < 2) {
          const p = playerSim.pos, rx = Math.cos(playerSim.yaw), rz = -Math.sin(playerSim.yaw);
          const sd = carSide(p.x + rx, p.z + rz);
          fareOut(F, p.x + (sd.x - p.x) * 7, p.z + (sd.z - p.z) * 7);
        }
      } else if (F.stage === 'leave') {
        walking = 1.4;
        if (F.via && walkFare(F, F.via.x, F.via.z, dt, walking) <= 0.1) F.via = null;
        const left = F.via ? 1 : walkFare(F, F.aim.x, F.aim.z, dt, walking);
        if (left <= 0 || F.t > 20) { endFare(); fareCool = 30 + Math.random() * 45; return; }
      }
      if (F.body && track && track.getGroundInfo) {
        const r = F.body.root;
        r.position.set(F.x, track.getGroundInfo(F.x, F.z).height, F.z);
        r.rotation.y = F.yaw;
        if (headTo) {
          const rel = wrapAngle(Math.atan2(-(headTo.x - F.x), -(headTo.z - F.z)) - F.yaw);
          F.head += (clamp(rel, -1, 1) - F.head) * Math.min(1, dt * 4);
        } else F.head *= Math.max(0, 1 - dt * 4);
        F.body.pose(walking ? F.phase : 0, walking ? 0.3 : 0, { headYaw: F.head, hail, talkT: simClockSec });
      }
    }
    /** Where the arrow goes for a fare: over them while they wave, at the curb you're taking them to. */
    function fareMarkAt() {
      if (!fare) return null;
      if (fare.stage === 'wave' || fare.stage === 'out' || fare.stage === 'board') return { x: fare.curb.x, z: fare.curb.z };
      if (fare.stage === 'ride') return { x: fare.toCurb.x, z: fare.toCurb.z };
      return null;
    }
    function fareHud() {
      if (!fare || !playerSim) return '';
      const p = playerSim.pos;
      if (fare.stage === 'out' || fare.stage === 'wave' || fare.stage === 'board') return 'FARE WAITING · ' + Math.round(Math.hypot(fare.curb.x - p.x, fare.curb.z - p.z) / 10) * 10 + 'M';
      if (fare.stage !== 'ride') return '';
      const late = fare.rideT > fare.ride.limit;
      return fare.ride.name + ' · ' + (late ? 'LATE' : clockText(fare.ride.limit - fare.rideT)) + ' · ' + Math.round(Math.hypot(fare.toCurb.x - p.x, fare.toCurb.z - p.z) / 10) * 10 + 'M';
    }
    function restoreFleet() {
      if (!fleetBeforeWanted) return;
      const prev = fleetBeforeWanted;
      fleetBeforeWanted = null;
      aiFleet.rebuildFleet(track, prev.count);
      aiFleet.setMode(prev.mode);
      aiFleet.setXRay(xrayEnabled);
      aiFleet.setHeadlights(headlightsOn);
      applyAllTuning();
      syncDrawer();
    }
    function onWanted(ev) {
      if (ev.type === 'up') {
        starsSeen = Math.max(starsSeen, ev.level);
        if (!fleetBeforeWanted) {
          fleetBeforeWanted = { count: aiFleet.getCount(), mode: aiFleet.getMode() };
          aiFleet.rebuildFleet(freshSpawns(track), ev.level + 1);
          aiFleet.setMode('POLICE');
        } else {
          while (aiFleet.getCount() < Math.min(4, ev.level + 1)) aiFleet.addOne(freshSpawns(track));
        }
        aiFleet.setXRay(xrayEnabled);
        aiFleet.setHeadlights(headlightsOn);
        applyAllTuning();
        syncDrawer();
        if (!streetSay || streetSay.plain) streetSay = { text: copRamCool > 2 ? 'YOU RAMMED A POLICE CAR! MORE POLICE ON THE WAY' : ev.level === 1 ? 'THE POLICE ARE COMING' : 'MORE POLICE ON THE WAY', t: 0, plain: true };
      } else {
        restoreFleet();
        if (ev.type === 'busted') {
          // the fine comes out of your pocket, and whatever you were delivering stays with them
          const got = payOut(fineFor(starsSeen));
          const lost = !!job;
          if (lost) endJob();
          streetSay = { text: 'BUSTED! ' + (got ? cashText(got) + ' FINE' : 'YOU COULD NOT PAY THE FINE') + (lost ? ', AND THEY KEPT THE PARCEL' : ''), t: 0, plain: true };
        } else streetSay = { text: 'YOU LOST THEM', t: 0, plain: true };
        starsSeen = 0;
      }
    }
    let honkLine = 0;
    /** Traffic honking at whoever holds it up: the sound, people looking round, and a shout at the player. */
    function hearHonks(events, ear) {
      for (let i = 0; i < events.length; i++) {
        const ev = events[i];
        if (ev.type !== 'honk') continue;
        const d = Math.hypot(ev.x - ear.x, ev.z - ear.z);
        if (audio && audio.playHorn) audio.playHorn(Math.max(0, 1 - d / 90), ev.long ? 0.85 : 0.22, 0.92 + ((ev.id * 37) % 17) / 100);
        if (d < 60) streetHorn = { x: ev.x, z: ev.z };
        if (d < 26 && !streetSay && ((ev.at === 'player' && onFoot.state.active) || (ev.at === 'playercar' && !onFoot.state.active))) {
          const lines = ev.at === 'player' ? HONK_FOOT : HONK_CAR;
          streetSay = { text: lines[honkLine++ % lines.length], t: 0 };
        }
      }
    }
    /** The car the player on foot can get into from where they stand: their own, a stopped traffic car, or a crashed one. */
    function carWithinReach() {
      const w = onFoot.state;
      if (!w.active || w.down > 0 || interior) return null;
      let best = null;
      const consider = function (o, x, z, hl, speed) {
        const d = Math.hypot(x - w.pos.x, z - w.pos.z);
        if (d > hl + 1.6 || speed > 2.5) return;
        if (!best || d < best.d) { o.d = d; best = o; }
      };
      if (playerSim) consider({ kind: 'mine' }, playerSim.pos.x, playerSim.pos.z, (playerSim.spec && playerSim.spec.halfLength) || 2.2, Math.hypot(playerSim.vel.x, playerSim.vel.z));
      for (let i = 0; i < promoted.length; i++) {
        const ps = promoted[i].sim, up = Math.abs(ps.roll || 0) < 0.9 && Math.abs(ps.pitch || 0) < 0.9;
        if (up) consider({ kind: 'parked', entry: promoted[i] }, ps.pos.x, ps.pos.z, (ps.spec && ps.spec.halfLength) || 2.2, Math.hypot(ps.vel.x, ps.vel.z));
      }
      if (traffic) {
        const tcs = traffic.cars();
        for (let i = 0; i < tcs.length; i++) consider({ kind: 'traffic', id: tcs[i].id }, tcs[i].x, tcs[i].z, tcs[i].hz, tcs[i].speed);
      }
      return best;
    }
    /** Swap the player into another car; the one they came in stays where they left it. */
    function takeCar(t) {
      const VM = root.VehicleModels, VP = root.VehiclePhysics;
      let sim, vis, specKey, color, driverAt = null;
      if (t.kind === 'traffic') {
        const c = traffic.take(t.id);
        if (!c) return false;
        specKey = VM.VEHICLE_SPECS[c.specKey] ? c.specKey : 'sedan90';
        vis = VM.buildVehicleVisuals(specKey, texFactory, {});
        if (vis.setPaintColor) vis.setPaintColor(c.color);
        pipe.scene.add(vis.root);
        const y = track.sampleHeight(c.x, c.z) + 0.75;
        sim = new VP.VehicleSim(specKey, { spec: VM.VEHICLE_SPECS[specKey], visuals: vis, debrisManager: debrisManager, spawn: { x: c.x, y: y, z: c.z, yaw: c.yaw } });
        color = c.color; driverAt = c;
      } else {
        const e = t.entry;
        promoted.splice(promoted.indexOf(e), 1);
        sim = e.sim; vis = e.vis; specKey = e.specKey; color = e.color;
        sim.isTarget = false;
        if (e.driver && e.car) driverAt = { x: sim.pos.x, z: sim.pos.z, yaw: sim.yaw, hx: e.car.hx || 0.9, hz: e.car.hz || 2.2, edge: e.car.edge, id: e.car.id };
      }
      // the car you came in stays parked where you left it (until you are far away)
      if (promoted.length >= PROMOTED_MAX) releasePromoted(promoted.shift());
      promoted.push({ sim: playerSim, vis: playerVis, specKey: playerSpecKey, color: playerPaintHex, car: null, driver: false });
      playerSim = sim; playerVis = vis; playerSpecKey = specKey;
      playerPaintHex = color == null ? null : color;
      if (vis.setXRay) vis.setXRay(xrayEnabled);
      if (vis.setHeadlights) vis.setHeadlights(headlightsOn);
      if (vis.setThermalVision) vis.setThermalVision(thermalVisionEnabled);
      if (audio && audio.setEngineProfile) audio.setEngineProfile(specKey);
      applyAllTuning();
      syncDrawer();
      if (driverAt && people && people.addStray) {
        // whoever was driving gets out, shouts at you, and runs off down the sidewalk
        const route = bailRoute(track.region, driverAt);
        people.addStray({ route: route, look: ((driverAt.id || 1) * 2654435761) >>> 0, faceX: sim.pos.x, faceZ: sim.pos.z, startle: 1.4 });
        streetSay = { text: BAIL_LINES[(driverAt.id || 0) % BAIL_LINES.length], t: 0 };
        wanted.report('theft', sim.pos.x, sim.pos.z); // the driver calls it in
        streetScare = { x: sim.pos.x, z: sim.pos.z, r: 14 };
      }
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
      if (minimap && job) minimap.setTarget(job.to);
      else if (minimap) { const t = fareMarkAt(); if (t) minimap.setTarget(t); }
    }

    function rebuildTraffic() {
      rebuildMinimap();
      if (traffic) { traffic.dispose(); traffic = null; }
      if (people) { people.dispose(); people = null; }
      while (promoted.length) releasePromoted(promoted.pop());
      if (track && track.update && track.region) {
        people = createPedestrians(track.region, pipe.scene, { ground: track });
        traffic = createTraffic(track.region, pipe.scene, {
          count: worldDetail === 'low' ? 20 : 56, onPromote: promoteTraffic,
          near: { count: worldDetail === 'low' ? 3 : 6, radius: 90, build: buildTrafficModel },
        });
      }
    }

    function switchMap(newMapId) {
      leaveOnFoot();
      wanted.clear(); fleetBeforeWanted = null; updateWantedHud(); starsSeen = 0;
      endJob();
      endFare();
      pendingMapId = newMapId;
      if (newMapId === currentMapId && track && !forceMapRebuild) { showLoading(false); return; }
      if (newMapId === 'cityCross' && !(worldRegion && worldRegion.seed === worldSeed)) {
        showLoading(true);
        loadRegion(worldSeed, worldDetail).then(function (r) {
          if (!r || pendingMapId !== 'cityCross') return; // a newer request took over
          worldRegion = r;
          switchMap('cityCross');
        }).catch(function (err) {
          showLoading(false);
          console.error('open world failed to load', err);
        });
        return;
      }
      showLoading(false);
      forceMapRebuild = false;
      currentMapId = newMapId;
      if (propsManager && propsManager.dispose) propsManager.dispose();
      if (track && track.dispose) track.dispose();
      else if (track && track.group) pipe.scene.remove(track.group);

      debrisManager.clearAll();
      particles.clear();
      if (realismFX) realismFX.clear();

      track = buildActiveMap(currentMapId);
      if (track.update) { if (worldDetail === 'low') pipe.setViewDistance(640, 90, 580); else pipe.setViewDistance(900, 120, 820); }
      else pipe.setViewDistance(240, 48, 195);
      if (weather && currentWeatherId !== 'auto') weather.apply(currentWeatherId === 'rain' || currentWeatherId === 'clock' ? 'day' : currentWeatherId); // re-scale weather fog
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
      if (winchMgr) winchMgr.reset();
      if (atmosphereMgr) atmosphereMgr.clearDecals();
      if (survivalPhotoMgr) survivalPhotoMgr.resetJump();
      attachTrackHazardSampler();
      if (crashCamThermal) crashCamThermal.cancelCrash();

      spawnPlayer(playerSpecKey, false);
      if (aiFleet) {
        // Default to 3 cars in Derby mode if user switches to Arena Derby with <= 1 car
        const nextCount = (currentMapId === 'derby' && aiFleet.getCount() < 2) ? 3 : aiFleet.getCount();
        aiFleet.rebuildFleet(freshSpawns(track), nextCount);
        if (currentMapId === 'derby' && aiFleet.getMode() === 'IDLE') {
          aiFleet.setMode('DERBY');
        }
        aiFleet.setXRay(xrayEnabled);
        aiFleet.setHeadlights(headlightsOn);
        if (aiFleet.setThermalVision) aiFleet.setThermalVision(thermalVisionEnabled);
      }
      applyAllTuning();
      syncDrawer();
    }

    function applyWeather(wId) {
      currentWeatherId = wId;
      if (wId === 'clock') skyFollowsClock = true;
      else if (wId !== 'rain') skyFollowsClock = false;
      if (atmosphereMgr) {
        if (wId === 'clock') {
          atmosphereMgr.setRainActive(false);
        } else if (wId === 'rain') {
          atmosphereMgr.setRainActive(!atmosphereMgr.getState().rainActive);
        } else {
          atmosphereMgr.setTimeMode(wId);
          if (wId === 'day') atmosphereMgr.setRainActive(false);
        }
      }
      if (weather && wId !== 'auto') {
        const p = weather.apply(wId === 'rain' || wId === 'clock' ? 'day' : wId);
        headlightsOn = !!(p.headlights || (atmosphereMgr && atmosphereMgr.getState().isDark));
        if (playerVis && playerVis.setHeadlights) playerVis.setHeadlights(headlightsOn);
        if (aiFleet && aiFleet.setHeadlights) aiFleet.setHeadlights(headlightsOn);
      }
      if (crashCamThermal && crashCamThermal.isThermalActive()) {
        const allS = aiFleet ? aiFleet.getAllSims(playerSim) : (playerSim ? [playerSim] : []);
        crashCamThermal.refreshThermalAfterWeather(allS);
      }
      applyAllTuning();
      syncDrawer();
    }

    spawnPlayer('sedan90', false);
    if (aiFleet) {
      aiFleet.rebuildFleet(freshSpawns(track), 1);
      aiFleet.setMode('IDLE');
    }
    applyWeather('clock');

    // Controls & Hotkeys
    const keys = {};
    const controls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };

    function unlockAudio() {
      if (audio) audio.unlock();
    }

    const actions = {
      toggleCar: function () {
        unlockAudio();
        const idx = (VEHICLE_LIST.indexOf(playerSpecKey) + 1) % VEHICLE_LIST.length;
        spawnPlayer(VEHICLE_LIST[idx], true);
      },
      selectCar: function (key) {
        unlockAudio();
        if (playerSpecKey !== key) spawnPlayer(key, true);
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
        camIndex = (camIndex + 1) % 4;
        if (cockpit) cockpit.setVisible(camIndex === 2);
        // the cockpit dash has its own gauges: drop the HUD tachometer so there are not two
        document.body.classList.toggle('psx-cockpit', camIndex === 2);
      },
      toggleSlowMo: function () {
        unlockAudio();
        slowMoEnabled = !slowMoEnabled;
      },
      resetAll: function () {
        unlockAudio();
        leaveOnFoot();
        if (winchMgr) winchMgr.reset();
        if (worldExtrasMgr) worldExtrasMgr.reset();
        if (atmosphereMgr) atmosphereMgr.clearDecals();
        if (survivalPhotoMgr) survivalPhotoMgr.resetJump();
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
          crashCamThermal.setThermalVision(thermalVisionEnabled, allS);
        }
        syncDrawer();
      },
      toggleOnFoot: function () {
        unlockAudio();
        if (!playerSim || !track) return;
        if (onFoot.state.active) {
          const w = onFoot.state;
          if (interior) {
            if (counterMenu) pickMenu();
            else if (Math.hypot(w.pos.x - interior.exit.x, w.pos.z - interior.exit.z) < 1.4) { if (interior.up) rideDown(); else leaveDoor(); }
            else if (nearLift()) rideUp();
            else if (atCounter()) { if (WARES[interior.kind]) openCounter(); else askForWork(); }
            return;
          }
          if (job && nearDoor && nearDoor.id === job.to.id) { deliver(); return; }
          const reach = carWithinReach();
          const doorD = nearDoor ? Math.hypot(nearDoor.x - w.pos.x, nearDoor.z - w.pos.z) : Infinity;
          if (nearDoor && (!reach || doorD < reach.d - 1.5)) {
            // a shut shop: the handle turns but the door doesn't give
            if (!isOpen(nearDoor, gameMinute)) { streetSay = { text: "IT'S LOCKED", t: 0, plain: true }; return; }
            enterDoor(nearDoor); return;
          }
          if (!reach) return;
          if (reach.kind !== 'mine' && !takeCar(reach)) return;
          leaveOnFoot(); flashFade();
          return;
        }
        const upright = Math.abs(playerSim.roll || 0) < 0.9 && Math.abs(playerSim.pitch || 0) < 0.9;
        if (!upright) { actions.flipUpright(); return; }
        if (Math.hypot(playerSim.vel.x, playerSim.vel.z) > 3) return;
        if (onFoot.exitCar(playerSim, track)) {
          showWalker(true);
          footCamYaw = onFoot.state.yaw;
          footCamPitch = 0.2;
        }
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
      toggleReplay: function () {
        unlockAudio();
        if (!replaySys) return;
        const allSims = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
        if (replaySys.isActive()) {
          replaySys.exit(allSims);
        } else {
          replaySys.enter(allSims, pipe.camera, function () {
            const curAll = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
            replaySys.exit(curAll);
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
      onVehicle: function () { actions.toggleCar(); return playerSim.spec.name; },
      onMap: function () {
        const i = MAPS.findIndex(function (m) { return m.id === currentMapId; });
        if (MAPS.length) switchMap(MAPS[(i + 1) % MAPS.length].id);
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
          if (worldExtrasMgr) worldExtrasMgr.setTornadoActive(!worldExtrasMgr.isTornadoActive());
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
                aiFleet.rebuildFleet(freshSpawns(track), Math.min(4, 1 + wave));
                aiFleet.setMode('POLICE');
                applyAllTuning();
              }
            });
          }
        },
        onTogglePhoto: function () {
          unlockAudio();
          if (survivalPhotoMgr) survivalPhotoMgr.togglePhotoMode(pipe.camera, canvas);
        }
      });
      syncDrawer();
    }

    window.addEventListener('keydown', function (e) {
      unlockAudio();
      const code = e.code;
      keys[code] = true;
      if (code === 'Space' || code === 'Tab' || code === 'ArrowUp' || code === 'ArrowDown' || code === 'ArrowLeft' || code === 'ArrowRight') {
        e.preventDefault();
      }
      if (counterMenu) {
        // the counter menu takes the walking keys while it's open
        if (code === 'KeyW' || code === 'ArrowUp') { moveMenu(-1); return; }
        if (code === 'KeyS' || code === 'ArrowDown') { moveMenu(1); return; }
        if (code === 'Escape' || code === 'Backspace') { closeCounter(); return; }
      }
      if (e.repeat) return;
      if (code === 'KeyH' && onFoot.state.active && owned.has('torch')) { torchOn = !torchOn; return; }
      if (code === 'Digit1') actions.selectCar('sedan90');
      else if (code === 'Digit2') actions.selectCar('coupeGT');
      else if (code === 'Digit3') actions.selectCar('rally96');
      else if (code === 'Digit4') actions.selectCar('pickup4x4');
      else if (code === 'Digit5') actions.selectCar('truckT65');
      else if (code === 'Digit6') actions.selectCar('bus88');
      else if (code === 'Digit7') actions.selectCar('monster99');
      else if (code === 'Digit8') actions.selectCar('buggy04');
      else if (code === 'KeyU' && winchMgr && playerSim) winchMgr.toggleAttach(playerSim, aiFleet ? aiFleet.getAISims() : []);
      else if (code === 'KeyJ' && worldExtrasMgr && playerSim) worldExtrasMgr.deploySpikeStripNear(playerSim);
      else if (code === 'KeyZ' && worldExtrasMgr) worldExtrasMgr.setTornadoActive(!worldExtrasMgr.isTornadoActive());
      else if (code === 'KeyO' && survivalPhotoMgr) survivalPhotoMgr.togglePhotoMode(pipe.camera, canvas);
      else if (code === 'Tab') actions.toggleSandbox();
      else if (code === 'KeyB' && propsManager && playerSim) propsManager.spawnPropInFront('barrel_explosive', playerSim);
      else if (code === 'KeyT') actions.cycleTargetMode();
      else if (code === 'BracketRight' && people) gameMinute += 60; // an hour later
      else if (code === 'KeyX') actions.toggleXRay();
      else if (code === 'KeyC') actions.cycleCamera();
      else if (code === 'KeyL') actions.toggleSlowMo();
      else if (code === 'KeyR') actions.resetAll();
      else if (code === 'KeyM') actions.toggleMute();
      else if (code === 'KeyV') actions.recenterCamera();
      else if (code === 'KeyF') {
        if (survivalPhotoMgr && survivalPhotoMgr.photo.active) survivalPhotoMgr.cyclePhotoFilter(canvas);
        else actions.toggleOnFoot();
      }
      else if (code === 'KeyG') actions.toggleTransmission();
      else if (code === 'KeyP') actions.toggleReplay();
      else if (code === 'KeyK') actions.toggleCrashCam();
      else if (code === 'KeyI') actions.toggleThermalVision();
      else if (code === 'Space' && replaySys && replaySys.isActive()) replaySys.togglePlay();
      else if ((code === 'BracketRight' || code === 'PageUp') && playerSim && tuning.transmissionMode === 'manual') playerSim.shiftUp();
      else if ((code === 'BracketLeft' || code === 'PageDown') && playerSim && tuning.transmissionMode === 'manual') playerSim.shiftDown();
    });

    window.addEventListener('keyup', function (e) {
      keys[e.code] = false;
    });

    function isUiTarget(target) {
      if (!target || !target.closest) return false;
      return !!(target.closest('button') || target.closest('input') || target.closest('#psx-touch') || target.closest('#psx-sandbox-drawer') || target.closest('#psx-replay-bar'));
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

    window.addEventListener('pointerdown', function (e) {
      unlockAudio();
      if (isUiTarget(e.target)) return;
      if (e.button !== 0 && e.button !== 2) return;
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
        footCamPitch = clamp(footCamPitch + dy * 0.006, -0.25, 1.1);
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
    window.addEventListener('blur', stopDrag, { passive: true });

    window.addEventListener('wheel', function (e) {
      if (isUiTarget(e.target)) return;
      if (survivalPhotoMgr && survivalPhotoMgr.photo.active) {
        survivalPhotoMgr.onPhotoWheel(e.deltaY);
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
    const gpInput = { throttle: 0, brake: 0, steer: 0, handbrake: 0, camX: 0, camY: 0 };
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
      gpInput.handbrake = 0;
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
      const dLeft = (btns[14] && btns[14].pressed) ? 1 : 0;
      const dRight = (btns[15] && btns[15].pressed) ? 1 : 0;
      gpInput.steer = Math.abs(lx) > 0.001 ? lx : (dRight - dLeft);

      const rtVal = btns[7] ? (btns[7].value || (btns[7].pressed ? 1 : 0)) : 0;
      const aVal = (btns[0] && btns[0].pressed) ? 1 : 0;
      gpInput.throttle = Math.max(rtVal, aVal);

      const ltVal = btns[6] ? (btns[6].value || (btns[6].pressed ? 1 : 0)) : 0;
      const xVal = (btns[2] && btns[2].pressed) ? 1 : 0;
      gpInput.brake = Math.max(ltVal, xVal);

      const bVal = (btns[1] && btns[1].pressed) ? 1 : 0;
      const rbVal = (btns[5] && btns[5].pressed) ? 1 : 0;
      gpInput.handbrake = Math.max(bVal, rbVal);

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
    let lastTs = performance.now();

    function resolveZoneName(x, z) {
      const zs = (track && track.zones) || [];
      let best = (track && track.defaultZone) || 'CENTRAL YARD';
      let bestDist = Infinity;
      for (let i = 0; i < zs.length; i++) {
        const zn = zs[i];
        const d = Math.hypot(x - zn.x, z - zn.z);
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
        if (isPlayer) {
          const impScale = clamp((ev.impulse || 0) / 14000, power * 0.65, 1.0);
          triggerRumble(110 + impScale * 240, clamp(impScale * 0.9, 0.25, 1.0), clamp(impScale * 1.05, 0.3, 1.0), true);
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
          streetBlast = { x: wp.x, z: wp.z };
          if (realismFX) realismFX.emitExplosionFireball(wp.x, wp.y, wp.z, particles);
          if (audio && audio.playExplosion) audio.playExplosion(1.0);
          if (0.65 > camShake) camShake = 0.65;
          triggerRumble(420, 1.0, 1.0, true);
          if (isPlayer && crashCamEnabled && crashCamThermal) {
            crashCamThermal.triggerCrash(wp, 'EXPLOSION', sim.yaw);
          }
        } else if (ev.type === 'split_half') {
          if (sim.visuals && sim.visuals.splitVehicleHalf) sim.visuals.splitVehicleHalf(sim.vel);
          if (audio && audio.playExplosion) audio.playExplosion(0.75);
          particles.emitSparkBurst(wp.x, wp.y + 0.2, wp.z, 26, 1.0);
          if (0.6 > camShake) camShake = 0.6;
          if (isPlayer) {
            triggerRumble(380, 1.0, 1.0, true);
            if (crashCamEnabled && crashCamThermal) {
              crashCamThermal.triggerCrash(wp, 'CAR SPLIT', sim.yaw);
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

    // Zero-allocation 3D Segment-vs-OBB camera collision solver + terrain clearance
    function clipCameraToWorld(px, py, pz, outVec) {
      if (!track) return false;
      const dx = outVec.x - px;
      const dy = outVec.y - py;
      const dz = outVec.z - pz;
      const segLen = Math.hypot(dx, dy, dz);
      if (segLen < 0.05) return false;

      let bestT = 1.0;
      const margin = 0.60;
      const colliders = track.colliders;
      if (colliders && colliders.length > 0) {
        for (let i = 0; i < colliders.length; i++) {
          const c = colliders[i];
          if (!c || !c.solid) continue;
          const yaw = c.yaw || 0;
          const cosY = Math.cos(-yaw);
          const sinY = Math.sin(-yaw);
          // Transform segment origin & direction into collider OBB local frame
          const oxW = px - c.cx;
          const oyW = py - c.cy;
          const ozW = pz - c.cz;
          const ox = oxW * cosY - ozW * sinY;
          const oz = oxW * sinY + ozW * cosY;
          const dLx = dx * cosY - dz * sinY;
          const dLz = dx * sinY + dz * cosY;

          const ex = (c.hx || 0.5) + margin;
          const ey = (c.hy || 1.0) + margin;
          const ez = (c.hz || 0.5) + margin;

          // Slab intersection against [-ex..ex, -ey..ey, -ez..ez]
          let tMin = 0.0;
          let tMax = bestT;

          // X slab
          if (Math.abs(dLx) < 1e-6) {
            if (ox < -ex || ox > ex) continue;
          } else {
            const inv = 1.0 / dLx;
            let t1 = (-ex - ox) * inv;
            let t2 = (ex - ox) * inv;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            if (t1 > tMin) tMin = t1;
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) continue;
          }

          // Y slab
          if (Math.abs(dy) < 1e-6) {
            if (oyW < -ey || oyW > ey) continue;
          } else {
            const inv = 1.0 / dy;
            let t1 = (-ey - oyW) * inv;
            let t2 = (ey - oyW) * inv;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            if (t1 > tMin) tMin = t1;
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) continue;
          }

          // Z slab
          if (Math.abs(dLz) < 1e-6) {
            if (oz < -ez || oz > ez) continue;
          } else {
            const inv = 1.0 / dLz;
            let t1 = (-ez - oz) * inv;
            let t2 = (ez - oz) * inv;
            if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
            if (t1 > tMin) tMin = t1;
            if (t2 < tMax) tMax = t2;
            if (tMin > tMax) continue;
          }

          if (tMin > 0.02 && tMin < bestT) {
            bestT = tMin;
          }
        }
      }

      // Also clip against outer mapBounds so camera never exits perimeter walls
      const mb = track.mapBounds;
      if (mb) {
        const bMargin = 0.85;
        const minX = mb.minX + bMargin, maxX = mb.maxX - bMargin;
        const minZ = mb.minZ + bMargin, maxZ = mb.maxZ - bMargin;
        if (dx < -1e-5 && outVec.x < minX) bestT = Math.min(bestT, Math.max(0.05, (minX - px) / dx));
        else if (dx > 1e-5 && outVec.x > maxX) bestT = Math.min(bestT, Math.max(0.05, (maxX - px) / dx));
        if (dz < -1e-5 && outVec.z < minZ) bestT = Math.min(bestT, Math.max(0.05, (minZ - pz) / dz));
        else if (dz > 1e-5 && outVec.z > maxZ) bestT = Math.min(bestT, Math.max(0.05, (maxZ - pz) / dz));
      }

      let clipped = false;
      if (bestT < 0.999) {
        const safeT = Math.max(0.18, bestT - 0.02);
        outVec.set(px + dx * safeT, py + dy * safeT, pz + dz * safeT);
        clipped = true;
        // pulled in closer than the car itself: rise over the roof instead of ending up inside the body
        liftOverCar(px, py, pz, outVec, playerSim && playerSim.spec ? playerSim.spec.halfLength + 1.2 : 3.4);
      }

      // Ground / ramp / hillside clearance so camera never dips under terrain
      if (typeof track.getGroundInfo === 'function') {
        const gi = track.getGroundInfo(outVec.x, outVec.z);
        if (gi && Number.isFinite(gi.height)) {
          const minCamY = gi.height + 0.62;
          if (outVec.y < minCamY) {
            outVec.y = minCamY;
            clipped = true;
          }
        }
      }
      return clipped;
    }

    function updateInteriorCamera(dt) {
      const w = onFoot.state;
      // the corner of the walker's room farthest from them sees them across it; stepping through
      // a doorway into another room cuts straight to that room's camera, as the old games did
      const r = interior.roomAt ? interior.roomAt(w.pos.x, w.pos.z) : -1;
      if (r >= 0 && r !== interiorRoom) { if (interiorRoom >= 0) interiorCam = null; interiorRoom = r; }
      const cams = interiorRoom >= 0 && interior.rooms[interiorRoom].cams.length ? interior.rooms[interiorRoom].cams : interior.cameras;
      let best = cams[0], bd = -1;
      for (const c of cams) { const d = Math.hypot(c.x - w.pos.x, c.z - w.pos.z); if (d > bd) { bd = d; best = c; } }
      if (!interiorCam) interiorCam = { x: best.x, y: best.y, z: best.z };
      const k = Math.min(1, dt * 2.5);
      interiorCam.x += (best.x - interiorCam.x) * k; interiorCam.y += (best.y - interiorCam.y) * k; interiorCam.z += (best.z - interiorCam.z) * k;
      pipe.camera.position.set(interiorCam.x, interiorCam.y, interiorCam.z);
      if (pipe.camera.up && pipe.camera.up.set) pipe.camera.up.set(0, 1, 0);
      if (pipe.camera.fov !== undefined && Math.abs(pipe.camera.fov - 66) > 0.05) { pipe.camera.fov = 66; pipe.camera.updateProjectionMatrix(); }
      _camLook.set(w.pos.x, w.pos.y + 1.1, w.pos.z);
      pipe.camera.lookAt(_camLook);
    }

    function updateFootCamera(dt) {
      const w = onFoot.state;
      if (interior) { updateInteriorCamera(dt); return; }
      const yawRate = ((keys.KeyQ ? 1 : 0) - (keys.KeyE ? 1 : 0)) * 1.9 - gpInput.camX * 2.4;
      const pitchRate = gpInput.camY * 1.5;
      if (Math.abs(yawRate) > 0.001 || Math.abs(pitchRate) > 0.001) {
        lastCamInputSec = simClockSec;
        footCamYaw = wrapAngle(footCamYaw + yawRate * dt);
        footCamPitch = clamp(footCamPitch + pitchRate * dt, -0.25, 1.1);
      } else if (w.speed > 0.8 && simClockSec - lastCamInputSec > 1.5 && Math.cos(wrapAngle(w.yaw - footCamYaw)) > 0.6) {
        // drift back behind the walker while they move
        footCamYaw = wrapAngle(footCamYaw + wrapAngle(w.yaw - footCamYaw) * Math.min(1, dt * 1.4));
      }
      const down = w.down > 0 ? 1 : 0;
      const pivotY = w.pos.y + (down ? 0.5 : 1.55);
      const cp = Math.cos(footCamPitch);
      _camCurrent.set(
        w.pos.x + Math.sin(footCamYaw) * cp * footCamDist,
        pivotY + Math.sin(footCamPitch) * footCamDist,
        w.pos.z + Math.cos(footCamYaw) * cp * footCamDist
      );
      clipCameraToWorld(w.pos.x, pivotY, w.pos.z, _camCurrent);
      if (track && track.getGroundInfo) {
        const gy = track.getGroundInfo(_camCurrent.x, _camCurrent.z).height + 0.35;
        if (_camCurrent.y < gy) _camCurrent.y = gy;
      }
      if (camShake > 0.002) {
        _camCurrent.x += (Math.random() - 0.5) * camShake; _camCurrent.y += (Math.random() - 0.5) * camShake;
        camShake = Math.max(0, camShake - dt * 1.6);
      }
      pipe.camera.position.copy(_camCurrent);
      if (pipe.camera.up && pipe.camera.up.set) pipe.camera.up.set(0, 1, 0);
      if (pipe.camera.fov !== undefined && Math.abs(pipe.camera.fov - 60) > 0.05) {
        pipe.camera.fov += (60 - pipe.camera.fov) * Math.min(1, dt * 6);
        pipe.camera.updateProjectionMatrix();
      }
      _camLook.set(w.pos.x - Math.sin(footCamYaw) * 2.0, pivotY - 0.1, w.pos.z - Math.cos(footCamYaw) * 2.0);
      pipe.camera.lookAt(_camLook);
    }

    function updateCamera(dt) {
      const p = playerSim.pos;
      const yaw = playerSim.yaw;
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const pivotY = p.y + (playerSpecKey === 'truckT65' || playerSpecKey === 'bus88' ? 1.45 : (playerSpecKey === 'monster99' ? 1.25 : 0.78));

      const keyCamYaw = (keys.KeyQ ? 1 : 0) - (keys.KeyE ? 1 : 0);
      const stickYaw = -gpInput.camX;
      const stickPitch = gpInput.camY;
      const yawRate = keyCamYaw * 1.9 + stickYaw * 2.4 + (titleScreen.open ? 0.32 : 0);
      const pitchRate = stickPitch * 1.5;

      if (Math.abs(yawRate) > 0.001 || Math.abs(pitchRate) > 0.001) {
        lastCamInputSec = simClockSec;
        if (camIndex === 0) {
          chaseYawOffset = wrapAngle(chaseYawOffset + yawRate * dt);
          chasePitch = clamp(chasePitch + pitchRate * dt, 0.06, 1.15);
        } else if (camIndex === 1 || camIndex === 2) {
          hoodYawOffset = clamp(hoodYawOffset + yawRate * dt, -1.65, 1.65);
          hoodPitchOffset = clamp(hoodPitchOffset - pitchRate * 0.65 * dt, -0.25, 0.35);
        } else {
          orbitYaw = wrapAngle(orbitYaw + yawRate * dt);
          orbitPitch = clamp(orbitPitch + pitchRate * dt, 0.06, 1.25);
        }
      }

      if (camIndex === 0) {
        const horizSpeed = Math.hypot(playerSim.vel.x, playerSim.vel.z);
        const fwdSpeed = playerSim.vel.x * fwdX + playerSim.vel.z * fwdZ;
        if (!dragging && fwdSpeed > 1.8 && (simClockSec - lastCamInputSec) > 2.5) {
          const recenterAlpha = 1.0 - Math.exp(-2.2 * dt);
          chaseYawOffset = wrapAngle(chaseYawOffset) * (1.0 - recenterAlpha);
          if (Math.abs(chaseYawOffset) < 0.004) chaseYawOffset = 0;
        }
        const speedBoost = clamp(horizSpeed * 0.055, 0, 1.8);
        const specDistBoost = (playerSpecKey === 'truckT65' || playerSpecKey === 'bus88') ? 2.3 : (playerSpecKey === 'monster99' ? 1.4 : (playerSpecKey === 'pickup4x4' ? 0.9 : 0));
        const effDist = chaseDist + speedBoost + specDistBoost;

        // Blend chassis heading with velocity heading during drifts so corners stay readable
        let dynamicYaw = yaw;
        if (fwdSpeed > 3.5 && horizSpeed > 4.0) {
          const velYaw = Math.atan2(-playerSim.vel.x, -playerSim.vel.z);
          const yawDiff = wrapAngle(velYaw - yaw);
          const blendW = clamp((horizSpeed - 3.5) / 14.0, 0, 0.42);
          dynamicYaw = wrapAngle(yaw + yawDiff * blendW);
        }
        const worldCamYaw = dynamicYaw + chaseYawOffset;
        const cp = Math.cos(chasePitch);
        _camDesired.set(
          p.x + Math.sin(worldCamYaw) * cp * effDist,
          p.y + Math.sin(chasePitch) * effDist + ((playerSpecKey === 'truckT65' || playerSpecKey === 'bus88') ? 1.15 : 0.35),
          p.z + Math.cos(worldCamYaw) * cp * effDist
        );
        const desiredClipped = clipCameraToWorld(p.x, pivotY, p.z, _camDesired);
        // Fast pull-in when approaching a wall, smooth spring-out when clear
        const followRate = desiredClipped ? 26.0 : (dragging ? 18.0 : 9.5);
        const alpha = 1.0 - Math.exp(-followRate * dt);
        _camCurrent.lerp(_camDesired, alpha);
        clipCameraToWorld(p.x, pivotY, p.z, _camCurrent);

        // Look-to-apex anticipation into turns
        const apexYaw = yaw + clamp((playerSim.steerAngle || 0) * 0.42, -0.25, 0.25);
        const apexFwdX = -Math.sin(apexYaw);
        const apexFwdZ = -Math.cos(apexYaw);
        const lookAhead = 3.6 * Math.max(0, Math.cos(chaseYawOffset));
        _camLook.set(p.x + apexFwdX * lookAhead, p.y + (playerSpecKey === 'truckT65' ? 1.15 : 0.58), p.z + apexFwdZ * lookAhead);
      } else if (camIndex === 1 || camIndex === 2) {
        // Full 3D chassis-aligned basis (yaw + pitch + roll) so hood & interior follow ramps, banking, and rollovers
        const cp = Math.cos(playerSim.pitch || 0);
        const sp = Math.sin(playerSim.pitch || 0);
        const cy = Math.cos(yaw);
        const sy = Math.sin(yaw);
        const cr = Math.cos(playerSim.roll || 0);
        const sr = Math.sin(playerSim.roll || 0);
        // Local X (right), Y (up), -Z (forward) in world space (YXZ Euler matching chassis)
        const r00 = cy * cr + sy * sp * sr, r10 = cp * sr, r20 = -sy * cr + cy * sp * sr;
        const r01 = -cy * sr + sy * sp * cr, r11 = cp * cr, r21 = sy * sr + cy * sp * cr;
        const r02 = sy * cp, r12 = -sp, r22 = cy * cp;

        // Per-vehicle calibrated driver eye / hood mount (all 8 vehicles, zero roof/glass clipping, hood visible)
        const seats = {
          sedan90:   { sx: -0.22, hy: 0.90, hz: -0.62, cy: 0.84, cz: -0.78 },
          coupeGT:   { sx: -0.20, hy: 0.78, hz: -0.65, cy: 0.74, cz: -0.82 },
          rally96:   { sx: -0.22, hy: 0.88, hz: -0.60, cy: 0.82, cz: -0.76 },
          pickup4x4: { sx: -0.26, hy: 1.24, hz: -0.68, cy: 1.18, cz: -0.85 },
          truckT65:  { sx: -0.32, hy: 1.94, hz: -1.75, cy: 1.88, cz: -1.95 },
          bus88:     { sx: -0.36, hy: 1.84, hz: -3.20, cy: 1.78, cz: -3.55 },
          monster99: { sx: -0.26, hy: 1.76, hz: -0.72, cy: 1.70, cz: -0.88 },
          buggy04:   { sx:  0.00, hy: 0.86, hz: -0.46, cy: 0.80, cz: -0.62 }
        };
        const st = seats[playerSpecKey] || seats.sedan90;
        const isCockpit = camIndex === 2;
        const lxSeat = isCockpit ? st.sx : 0;
        const lySeat = isCockpit ? st.cy : st.hy;
        const lzSeat = isCockpit ? st.cz : st.hz;

        _camCurrent.set(
          p.x + lxSeat * r00 + lySeat * r01 + lzSeat * r02,
          p.y + lxSeat * r10 + lySeat * r11 + lzSeat * r12,
          p.z + lxSeat * r20 + lySeat * r21 + lzSeat * r22
        );

        // Look-to-apex anticipation + free look (Q/E, mouse drag, or right stick)
        const apexLook = isCockpit ? clamp((playerSim.steerAngle || 0) * 0.16, -0.14, 0.14) : 0;
        const relYaw = hoodYawOffset + apexLook;
        const relPitch = clamp(hoodPitchOffset * 0.65 - (isCockpit ? 0.035 : 0.05), -0.32, 0.32);
        const lDirX = -Math.sin(relYaw) * Math.cos(relPitch);
        const lDirY = Math.sin(relPitch);
        const lDirZ = -Math.cos(relYaw) * Math.cos(relPitch);
        const wDirX = lDirX * r00 + lDirY * r01 + lDirZ * r02;
        const wDirY = lDirX * r10 + lDirY * r11 + lDirZ * r12;
        const wDirZ = lDirX * r20 + lDirY * r21 + lDirZ * r22;

        _camLook.set(
          _camCurrent.x + wDirX * 18.0,
          _camCurrent.y + wDirY * 18.0,
          _camCurrent.z + wDirZ * 18.0
        );

        // Horizon-stabilized camera roll (65% roll when upright for comfort, 100% full tilt on rollover)
        const absRoll = Math.abs(playerSim.roll || 0);
        const upBlend = absRoll > 0.9 ? 1.0 : 0.65;
        if (pipe.camera.up && pipe.camera.up.set) {
          pipe.camera.up.set(r01 * upBlend, r11 * upBlend + (1.0 - upBlend), r21 * upBlend).normalize();
        }
      } else {
        const cp = Math.cos(orbitPitch);
        const effOrbit = orbitDist + ((playerSpecKey === 'truckT65' || playerSpecKey === 'bus88') ? 2.2 : (playerSpecKey === 'monster99' ? 1.2 : 0));
        _camCurrent.set(
          p.x + Math.sin(orbitYaw) * cp * effOrbit,
          p.y + Math.sin(orbitPitch) * effOrbit + 0.5,
          p.z + Math.cos(orbitYaw) * cp * effOrbit
        );
        clipCameraToWorld(p.x, pivotY, p.z, _camCurrent);
        _camLook.set(p.x, p.y + 0.35, p.z);
      }

      if (camShake > 0.002) {
        pipe.camera.position.set(
          _camCurrent.x + (Math.random() - 0.5) * camShake,
          _camCurrent.y + (Math.random() - 0.5) * camShake,
          _camCurrent.z + (Math.random() - 0.5) * camShake
        );
        if (camIndex === 0 || camIndex === 3) {
          clipCameraToWorld(p.x, pivotY, p.z, pipe.camera.position);
        }
        camShake = Math.max(0, camShake - dt * 1.6);
      } else {
        pipe.camera.position.copy(_camCurrent);
      }
      if (camIndex !== 1 && camIndex !== 2 && pipe.camera.up && pipe.camera.up.set) {
        pipe.camera.up.set(0, 1, 0);
      }
      if (pipe.camera.fov !== undefined && typeof pipe.camera.updateProjectionMatrix === 'function') {
        const horizSpd = Math.hypot(playerSim.vel.x, playerSim.vel.z);
        const targetFov = camIndex === 2
          ? clamp(68 + horizSpd * 0.22 + (playerSim.nitroActive ? 4.5 : 0), 68, 78)
          : (camIndex === 1 ? clamp(62 + horizSpd * 0.16, 62, 70) : 58);
        if (Math.abs(pipe.camera.fov - targetFov) > 0.05) {
          pipe.camera.fov += (targetFov - pipe.camera.fov) * Math.min(1, dt * 8.0);
          pipe.camera.updateProjectionMatrix();
        }
      }
      pipe.camera.lookAt(_camLook);
    }

    function frame(now) {
      requestAnimationFrame(frame);
      const rawDt = (now - lastTs) * 0.001;
      lastTs = now;
      const clampedDt = Math.min(Math.max(rawDt, 0), 0.05);
      simClockSec += clampedDt;
      const ccScale = (crashCamThermal && crashCamThermal.isCrashActive())
        ? crashCamThermal.stepCrashCam(clampedDt, playerSim, pipe.camera)
        : (crashCamThermal ? crashCamThermal.stepCrashCam(clampedDt, playerSim, pipe.camera) : 1.0);
      const simDt = clampedDt * (slowMoEnabled ? 0.25 : 1.0) * ccScale;

      pollGamepad(clampedDt);

      if (survivalPhotoMgr && survivalPhotoMgr.photo.active) {
        survivalPhotoMgr.updatePhotoCamera(clampedDt, keys, pipe.camera, canvas);
        const pf = survivalPhotoMgr.PHOTO_FILTERS[survivalPhotoMgr.photo.filterIdx];
        statusBanner.style.display = 'block';
        statusBanner.textContent = 'PHOTO MODE [O EXIT] | WASD/Q/E FLY | [F] FILTER: ' + pf.name;
        pipe.renderer.render(pipe.scene, pipe.camera);
        return;
      }

      if (replaySys && replaySys.isActive()) {
        const allRep = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
        replaySys.stepReplay(clampedDt, keys, pipe.camera, allRep);
        pipe.renderer.render(pipe.scene, pipe.camera);
        return;
      }

      smoothKbThrottle = kbThrottleStep(smoothKbThrottle, (keys.KeyW || keys.ArrowUp) ? 1 : 0, clampedDt);
      const kbThrottle = smoothKbThrottle;
      const kbBrake = (keys.KeyS || keys.ArrowDown) ? 1 : 0;
      const steerL = (keys.KeyA || keys.ArrowLeft) ? 1 : 0;
      const steerR = (keys.KeyD || keys.ArrowRight) ? 1 : 0;
      const curSpdMs = playerSim ? Math.hypot(playerSim.vel.x, playerSim.vel.z) : 0;
      smoothKbSteer = kbSteerStep(smoothKbSteer, steerR - steerL, curSpdMs, clampedDt);
      const kbHandbrake = keys.Space ? 1 : 0;

      controls.throttle = Math.max(kbThrottle, gpInput.throttle, touchInput.throttle);
      controls.brake = Math.max(kbBrake, gpInput.brake, touchInput.brake);
      controls.steer = Math.abs(gpInput.steer) > 0.001 ? gpInput.steer
        : (Math.abs(touchInput.steer) > 0.001 ? touchInput.steer : smoothKbSteer);
      controls.handbrake = Math.max(kbHandbrake, gpInput.handbrake, touchInput.handbrake);
      controls.nitro = (keys.ShiftLeft || keys.ShiftRight || keys.KeyN) ? 1 : 0;
      let footMove = null;
      if (onFoot.state.active) {
        // the parked car holds on its handbrake; the sticks and keys walk
        const mx = clamp(steerR - steerL + gpInput.steer + touchInput.steer, -1, 1);
        const my = clamp(((keys.KeyW || keys.ArrowUp) ? 1 : 0) - kbBrake + gpInput.throttle - gpInput.brake + touchInput.throttle - touchInput.brake, -1, 1);
        const fx = -Math.sin(footCamYaw), fz = -Math.cos(footCamYaw), rx = Math.cos(footCamYaw), rz = -Math.sin(footCamYaw);
        footMove = { x: fx * my + rx * mx, z: fz * my + rz * mx, run: !!(keys.ShiftLeft || keys.ShiftRight || gpInput.handbrake > 0.5 || touchInput.handbrake > 0.5), runScale: energy.runFactor() };
        if (counterMenu || eatT > 0) { footMove.x = 0; footMove.z = 0; footMove.run = false; }
        const sw = sway(energy.tipsy, simClockSec); // a few drinks in, the walk wanders
        if (sw.turn) { const c = Math.cos(sw.turn), sn = Math.sin(sw.turn), x = footMove.x, z = footMove.z; footMove.x = x * c - z * sn; footMove.z = x * sn + z * c; }
        controls.throttle = 0; controls.brake = 0; controls.steer = 0; controls.handbrake = 1; controls.nitro = 0;
      }
      if (titleScreen.open) {
        // gamepad A / right trigger starts from the title; nothing drives the car behind it
        if (gpInput.throttle > 0.5) titleScreen.close();
        controls.throttle = 0; controls.brake = 0; controls.steer = 0; controls.handbrake = 0; controls.nitro = 0;
      }

      const focus = interior ? interior.door : onFoot.state.active ? onFoot.state.pos : playerSim.pos;
      const focusYaw = onFoot.state.active ? onFoot.state.yaw : playerSim.yaw;
      if (track.update) track.update(focus.x, focus.z, focusYaw, clampedDt);
      if (track.isOutOfBounds) {
        // in the sea or past the ridge for a second: back onto the nearest road
        outOfBoundsSec = track.isOutOfBounds(playerSim.pos.x, playerSim.pos.y, playerSim.pos.z) ? outOfBoundsSec + clampedDt : 0;
        if (outOfBoundsSec > 1.0) {
          outOfBoundsSec = 0;
          const rp = track.respawnPoint(playerSim.pos.x, playerSim.pos.z);
          playerSim.reset({ x: rp.x, y: rp.y, z: rp.z, yaw: rp.yaw });
          flashFade();
        }
      }

      const aiSims = aiFleet ? aiFleet.getAISims() : [];
      for (let i = 0; i < promoted.length; i++) aiSims.push(promoted[i].sim);
      if (fleetBeforeWanted) {
        // how fast the player and the police were going going into this step, for telling who rammed whom
        ramBefore.me.pos = playerSim.pos; ramBefore.me.vel.x = playerSim.vel.x; ramBefore.me.vel.z = playerSim.vel.z;
        ramBefore.cops = aiFleet.getAISims().map((c) => ({ pos: c.pos, vel: { x: c.vel.x, z: c.vel.z } }));
      }
      playerSim.step(simDt, controls, track, aiSims);
      if (aiFleet) aiFleet.stepAll(simDt, playerSim, track, onFoot.state.active && !interior ? { pos: onFoot.state.pos, vel: { x: 0, z: 0 }, yaw: onFoot.state.yaw, onFoot: true } : null);
      if (promoted.length) {
        // crashed traffic coasts and brakes; released once far away and stopped
        for (let i = promoted.length - 1; i >= 0; i--) {
          const ps = promoted[i].sim;
          // holding brake at a standstill would engage reverse, so park on the handbrake instead
          const moving = Math.hypot(ps.vel.x, ps.vel.z) > 2;
          const coast = { throttle: 0, brake: moving ? 0.35 : 0, steer: 0, handbrake: moving ? 0 : 1, nitro: 0 };
          const others = [playerSim].concat(aiSims.filter(function (s) { return s !== ps; }));
          ps.step(simDt, coast, track, others);
          const far = Math.hypot(ps.pos.x - playerSim.pos.x, ps.pos.z - playerSim.pos.z) > 250;
          if (far && Math.hypot(ps.vel.x, ps.vel.z) < 1) releasePromoted(promoted.splice(i, 1)[0]);
        }
      }
      let roadWalkers = onFoot.state.active && !interior ? [{ x: onFoot.state.pos.x, z: onFoot.state.pos.z, player: true }] : null;
      if (people) roadWalkers = (roadWalkers || []).concat(people.inRoad());
      // while the police are after the player, traffic sees their cars (to brake for, or be hit by)
      // and hears their sirens (to pull over for)
      const copSims = fleetBeforeWanted && aiFleet ? aiFleet.getAISims() : [];
      const sirens = copSims.map(function (sm) { return { x: sm.pos.x, z: sm.pos.z, vx: sm.vel.x, vz: sm.vel.z }; });
      const tev = traffic ? traffic.update(focus.x, focus.z, simDt, playerSim, promoted.map(function (p) { return p.sim; }).concat(copSims), roadWalkers, sirens) : null;
      if (tev) hearHonks(tev, focus);
      if (people && aiFleet && !(survivalPhotoMgr && survivalPhotoMgr.survival.active)) {
        // the police: stars, a chase that you can lose or that ends in an arrest
        const pol = fleetBeforeWanted && !interior ? aiFleet.getAISims().map(function (sm) { return sm.pos; }) : [];
        const me = onFoot.state.active ? onFoot.state.pos : playerSim.pos;
        const wev = wanted.update(simDt, { x: me.x, z: me.z, speed: onFoot.state.active ? 0 : Math.hypot(playerSim.vel.x, playerSim.vel.z), onFoot: onFoot.state.active, police: pol });
        if (wev) onWanted(wev);
        updateWantedHud();
      }
      // the player's own horn: people nearby look round, and those in the road get out of it
      const wnH = winchMgr ? winchMgr.getState() : null;
      const hornOn = !!keys.KeyH && !onFoot.state.active && !interior && !(wnH && wnH.attached);
      if (audio && audio.setPlayerHorn) audio.setPlayerHorn(hornOn);
      if (hornOn) streetHorn = { x: playerSim.pos.x, z: playerSim.pos.z };
      gameMinute += simDt * CLOCK_RATE / 60;
      if (people) {
        // everything with wheels near the player, for people to dodge or be hit by
        const wheels = [];
        const simsAll = [playerSim].concat(aiSims);
        for (let i = 0; i < simsAll.length; i++) {
          const sm = simsAll[i];
          if (!sm || !sm.pos || Math.abs(sm.pos.x - focus.x) > 160 || Math.abs(sm.pos.z - focus.z) > 160) continue;
          wheels.push({ x: sm.pos.x, z: sm.pos.z, yaw: sm.yaw, hw: sm.spec.halfWidth, hl: sm.spec.halfLength, vx: sm.vel.x, vz: sm.vel.z, player: sm === playerSim });
        }
        if (traffic) {
          const tcs = traffic.cars();
          for (let i = 0; i < tcs.length; i++) {
            const c = tcs[i];
            if (Math.abs(c.x - focus.x) > 160 || Math.abs(c.z - focus.z) > 160) continue;
            wheels.push({ x: c.x, z: c.z, yaw: c.yaw, hw: c.hx, hl: c.hz, vx: -Math.sin(c.yaw) * c.speed, vz: -Math.cos(c.yaw) * c.speed });
          }
        }
        streetFires.length = 0;
        const burning = simsAll; // the player's car, the police and the cars left about
        for (let i = 0; i < burning.length; i++) {
          const sm = burning[i];
          if (sm && sm.pos && (sm.fireIntensity || 0) > 0.05 && Math.abs(sm.pos.x - focus.x) < 160 && Math.abs(sm.pos.z - focus.z) < 160) streetFires.push({ x: sm.pos.x, z: sm.pos.z });
        }
        pipe.camera.getWorldDirection(_camFwd);
        const pev = people.update(focus.x, focus.z, simDt, gameMinute, wheels, onFoot.state.active && !interior ? onFoot.state.pos : null, { x: _camFwd.x, z: _camFwd.z },
          { crash: streetScare, horn: streetHorn, blast: streetBlast, fires: streetFires, rain: !!(atmosphereMgr && atmosphereMgr.getState().rainActive), wanted: wanted.level() });
        streetScare = null;
        streetHorn = null;
        streetBlast = null;
        for (let i = 0; i < pev.length; i++) {
          if (pev[i].type === 'say') {
            // a passer-by says something to you, or you overhear two people talking
            const w = onFoot.state.pos;
            if (!streetSay && Math.hypot(pev[i].x - w.x, pev[i].z - w.z) < 9) streetSay = { text: pev[i].text, t: 0 };
            continue;
          }
          if (!pev[i].player) continue;
          if (pev[i].type === 'hit') wanted.report('hit', pev[i].x, pev[i].z); // somebody always sees that
          camShake = Math.max(camShake, 0.25);
          if (audio && audio.playBrickSmash) audio.playBrickSmash(Math.min(0.6, pev[i].speed / 25));
        }
      }
      showClock();
      if (minimap) minimap.update(focus.x, focus.z, focusYaw);
      if (onFoot.state.active && footMove) {
        const bump = [];
        const simsNear = [playerSim].concat(aiSims);
        for (let i = 0; i < simsNear.length; i++) {
          const sm = simsNear[i];
          if (!sm || !sm.pos || Math.abs(sm.pos.x - focus.x) > 12 || Math.abs(sm.pos.z - focus.z) > 12) continue;
          bump.push({ x: sm.pos.x, z: sm.pos.z, yaw: sm.yaw, hw: sm.spec.halfWidth, hl: sm.spec.halfLength, vx: sm.vel.x, vz: sm.vel.z });
        }
        if (traffic) {
          const tc = traffic.cars();
          for (let i = 0; i < tc.length; i++) {
            const c = tc[i];
            if (Math.abs(c.x - focus.x) > 12 || Math.abs(c.z - focus.z) > 12) continue;
            bump.push({ x: c.x, z: c.z, yaw: c.yaw, hw: c.hx, hl: c.hz, vx: -Math.sin(c.yaw) * c.speed, vz: -Math.cos(c.yaw) * c.speed });
          }
        }
        const fev = onFoot.step(simDt, footMove, interior || track, interior ? [] : bump);
        nearDoor = !interior && track.doorsNear ? doorNear(track.doorsNear(focus.x, focus.z), focus.x, focus.z, onFoot.state.yaw) : null;
        if (interior) poseInteriorPeople(simDt);
        if (fev && fev.type === 'hit') {
          camShake = Math.max(camShake, 0.35);
          if (audio && audio.playBrickSmash) audio.playBrickSmash(Math.min(1, fev.speed / 15));
        }
        if (walkerBody) {
          const w = onFoot.state;
          walkerBody.root.position.set(w.pos.x, w.pos.y, w.pos.z);
          if (w.down > 0) {
            walkerBody.root.rotation.set(0, 0, 0);
            walkerBody.root.rotation.order = 'YXZ';
            walkerBody.root.rotation.y = w.downYaw + Math.PI;
            walkerBody.root.rotation.x = -Math.PI / 2 * Math.min(1, (2.2 - w.down) * 5);
            walkerBody.root.position.y += 0.18;
            walkerBody.pose(0, 0);
          } else {
            walkerBody.root.rotation.set(0, w.yaw, 0);
            walkerBody.pose(w.phase, onFoot.gait(), eatT > 0 ? { phone: 0.78 + 0.22 * Math.sin(eatT * 9) } : parcelMesh ? { carry: 1 } : undefined);
          }
        }
      }
      debrisManager.step(simDt, track);

      const allSims = aiFleet ? aiFleet.getAllSims(playerSim) : [playerSim];
      for (let i = 0; i < promoted.length; i++) allSims.push(promoted[i].sim);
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
        winchMgr.setReelIn(!!keys.KeyH);
        winchMgr.update(simDt, playerSim);
      }
      let extrasState;
      if (worldExtrasMgr) {
        extrasState = worldExtrasMgr.update(simDt, allSims, pipe.camera);
        if (audio && audio.updateTornadoWind) {
          audio.updateTornadoWind(extrasState.tornadoActive ? Math.max(0.18, extrasState.tornadoProximity) : 0);
        }
      }
      let atmoState = null;
      if (atmosphereMgr) {
        if (skyFollowsClock) {
          // in the city the sky keeps the same time as its people; elsewhere it stays afternoon
          const sky = people ? skyAt(gameMinute) : null;
          atmosphereMgr.setClock(sky ? sky.dayT : 0, sky ? sky.sunAz : null);
        }
        atmoState = atmosphereMgr.update(clampedDt, playerSim, pipe.camera, track);
        // stars and the moon come out with the dark (not indoors, where the room has no sky)
        if (interior) nightSky.group.visible = false;
        else nightSky.update(pipe.camera, { dayT: atmoState.dayT, rain: atmoState.rainIntensity, moonAz: Math.PI * 0.35 });
        if (interior && pipe.lights) {
          // indoors the lamps are on whatever the hour: the rooms keep their warm afternoon light
          const L = pipe.lights;
          if (L.sun) { L.sun.color.setRGB(1, 0.9, 0.75); L.sun.intensity = 1.4; L.sun.position.set(65, 112, 45); }
          if (L.hemi) L.hemi.intensity = 0.85;
        }
        if (playerSim && playerSim.tuning) {
          playerSim.tuning.weatherGripScale = atmoState.rainActive ? 0.76 : 1.0;
        }
        if (atmoState.isDark !== headlightsOn && (skyFollowsClock || currentWeatherId === 'auto' || currentWeatherId === 'night' || currentWeatherId === 'sunset')) {
          headlightsOn = atmoState.isDark;
          if (playerVis && playerVis.setHeadlights) playerVis.setHeadlights(headlightsOn);
          if (aiFleet && aiFleet.setHeadlights) aiFleet.setHeadlights(headlightsOn);
        }
      }
      updateCarLights(atmoState);
      if (survivalPhotoMgr) {
        survivalPhotoMgr.updateJumpTracker(simDt, playerSim);
        survivalPhotoMgr.updateSurvival(simDt, playerSim, aiSims, function (wave) {
          if (aiFleet) {
            aiFleet.rebuildFleet(freshSpawns(track), Math.min(4, 1 + wave));
            aiFleet.setMode('POLICE');
            applyAllTuning();
          }
        });
        const sv = survivalPhotoMgr.survival;
        const jp = survivalPhotoMgr.jump;
        const wn = winchMgr ? winchMgr.getState() : null;
        if (sv.active) {
          statusBanner.style.display = 'block';
          statusBanner.textContent = sv.gameOver
            ? ('SURVIVAL OVER | WAVE ' + sv.wave + ' | WRECKS: ' + sv.kills + ' | BEST: ' + sv.bestKills + ' [R RESTART]')
            : ('SURVIVAL WAVE ' + sv.wave + ' | WRECKS: ' + sv.kills + ' | TIME: ' + Math.floor(sv.timeAlive) + 'S | REC: ' + sv.bestKills);
        } else if (jp.airborne && jp.currentDist >= 4) {
          statusBanner.style.display = 'block';
          statusBanner.textContent = 'AIRTIME: ' + jp.currentDist.toFixed(1) + ' M | BEST: ' + jp.bestDist.toFixed(1) + ' M';
        } else if (jp.bannerTimer > 0) {
          statusBanner.style.display = 'block';
          statusBanner.textContent = 'LANDED! DISTANCE: ' + jp.lastDist.toFixed(1) + ' M | BEST: ' + jp.bestDist.toFixed(1) + ' M';
        } else if (wn && wn.attached) {
          statusBanner.style.display = 'block';
          statusBanner.textContent = 'WINCH HOOKED [H REEL IN | U RELEASE] | TENSION: ' + Math.round(wn.tension * 100) + '%';
        } else if (streetSay) {
          statusBanner.style.display = 'block';
          statusBanner.textContent = streetSay.plain ? streetSay.text : '"' + streetSay.text + '"';
        } else {
          statusBanner.style.display = 'none';
        }
      }

      const pTel = playerSim.getTelemetry();
      handleImpactEvents(pTel.lastEvents, true);
      copRamCool = Math.max(0, copRamCool - clampedDt);
      if (fleetBeforeWanted && !onFoot.state.active && copRamCool <= 0 && pTel.lastEvents) {
        // driving into a police car while they are after you only makes it worse
        for (let i = 0; i < pTel.lastEvents.length; i++) {
          const rc = rammedCop(pTel.lastEvents[i], ramBefore.me, ramBefore.cops);
          if (!rc) continue;
          wanted.report('copHit', rc.pos.x, rc.pos.z);
          copRamCool = 3;
          break;
        }
      }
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
      particles.step(simDt, pipe.camera);
      if (realismFX) {
        realismFX.updateVehiclesFX(simDt, allSims, track, particles);
        realismFX.step(simDt, track, pipe.camera);
      }

      if (audio) {
        audio.update(pTel);
        if (audio.updateRealismLoops) {
          audio.updateRealismLoops({
            scrapeIntensity: pTel.scrapeIntensity || 0,
            fireIntensity: pTel.fireIntensity || 0,
            rimGrindIntensity: pTel.rimGrindIntensity || 0,
            nitroActive: !!pTel.nitroActive
          });
        }
        if (audio.setPoliceSiren) {
          const isPolice = !!(aiFleet && aiFleet.getMode && aiFleet.getMode() === 'POLICE' && aiSims.length > 0);
          let minPolDist = 999;
          if (isPolice) {
            for (let i = 0; i < aiSims.length; i++) {
              if (aiSims[i].engineSeized) continue;
              const d = Math.hypot(aiSims[i].pos.x - playerSim.pos.x, aiSims[i].pos.z - playerSim.pos.z);
              if (d < minPolDist) minPolDist = d;
            }
          }
          audio.setPoliceSiren(isPolice && minPolDist < 140, minPolDist);
        }
      }
      if (weather) weather.update(clampedDt, pTel.speedKmh);
      if (onFoot.state.active) {
        updateFootCamera(clampedDt);
        const sw = sway(energy.tipsy, simClockSec);
        if (sw.roll) pipe.camera.rotateZ(sw.roll);
      } else if (!(crashCamThermal && crashCamThermal.isCrashActive())) {
        updateCamera(clampedDt);
      }
      if (streetSay) { streetSay.t += clampedDt; if (streetSay.t > 4) streetSay = null; }
      updateFares(clampedDt);
      updateJobs(clampedDt);
      updateEnergy(clampedDt);
      if (track && track.setMinute) track.setMinute(gameMinute);
      if (onFoot.state.active) {
        statusBanner.style.display = 'block';
        const w = onFoot.state;
        const footReach = interior || nearDoor ? null : carWithinReach();
        statusBanner.textContent = w.down > 0 ? 'KNOCKED DOWN'
          : streetSay && !interior ? (streetSay.plain ? streetSay.text : '"' + streetSay.text + '"')
          : interior ? ((interiorSay && interiorSay.t < 6 ? '"' + interiorSay.text + '"' : (interior.label || 'INSIDE')) + (Math.hypot(w.pos.x - interior.exit.x, w.pos.z - interior.exit.z) < 1.4 ? (interior.up ? ' | [F] LIFT DOWN' : ' | [F] LEAVE') : nearLift() ? ' | [F] TAKE THE LIFT' : atCounter() && !counterMenu ? (WARES[interior.kind] ? ' | [F] COUNTER' : !job ? ' | [F] ASK FOR WORK' : '') : ''))
            : job && nearDoor && nearDoor.id === job.to.id ? '[F] DELIVER THE ' + job.item
            : nearDoor ? (isOpen(nearDoor, gameMinute) ? '[F] ENTER ' + (nearDoor.label || 'BUILDING')
              : (nearDoor.label || 'SHOP') + ' | CLOSED, OPENS ' + opensAtText(nearDoor))
              : footReach ? (footReach.kind === 'mine' ? 'ON FOOT | [F] GET IN THE CAR | [SHIFT] RUN' : '[F] TAKE THIS CAR')
                : 'ON FOOT | WASD WALK | [SHIFT] RUN | [Q/E] OR DRAG: LOOK' + (owned.has('torch') && atmosphereMgr && atmosphereMgr.getState().isDark ? ' | [H] FLASHLIGHT' : '');
      }

      if (cockpit && camIndex === 2) {
        const wCur = weather ? weather.getCurrent() : null;
        cockpit.update(
          clampedDt,
          playerSpecKey,
          {
            speedKmh: pTel.speedKmh,
            rpm: pTel.rpm,
            gearLabel: pTel.gear === -1 ? 'R' : (pTel.gear === 0 ? 'N' : String(pTel.gear)),
            steerAngle: playerSim.steerAngle || (controls.steer * 0.55),
            throttle: controls.throttle,
            brake: controls.brake,
            suspensionImpulse: pTel.suspensionImpulse || 0,
            radiatorLeaking: pTel.radiatorHealth < 0.72,
            coolantTemp: pTel.coolantTemp,
            brakeTemp: pTel.brakeTemp || 40,
            engineSeized: pTel.engineSeized,
            turboBoost: pTel.turboBoost || 0,
            nitroActive: !!pTel.nitroActive,
            glassStage: pTel.glassStage || 0,
            rainIntensity: (atmoState ? atmoState.rainIntensity : 0),
            zones: pTel.zones || {}
          },
          playerSim,
          aiFleet ? aiFleet.getVehicles() : [],
          !!(wCur && wCur.nightMode)
        );
      }

      // Render procedural pixel HUD at ~20 Hz
      hudTimer += clampedDt;
      if (hudTimer >= 0.05) {
        hudTimer = 0;
        hud.updateHUD(pTel, {
          carKey: playerSpecKey,
          carName: playerSim.spec.name,
          mapId: currentMapId,
          activeTrack: track,
          zoneName: resolveZoneName(playerSim.pos.x, playerSim.pos.z),
          targetMode: aiFleet ? aiFleet.getMode() : 'IDLE',
          aiCount: aiFleet ? aiFleet.getCount() : 0,
          camIndex: camIndex,
          xray: xrayEnabled,
          slowMo: slowMoEnabled,
          muted: audio ? audio.isMuted() : false,
          sandboxOpen: sandboxDrawer ? sandboxDrawer.isOpen() : false,
          gamepadConnected: gamepadConnected
        }, playerSim, aiSims);
      }

      pipe.renderer.render(pipe.scene, pipe.camera);
    }

    let proofShotActive = false;
    window.__FORGE_PROOF__ = {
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
        if (!id) { proofShotActive = false; return; }
        proofShotActive = true;
        if (titleScreen && titleScreen.close) titleScreen.close();
        if (currentMapId !== 'cityCross') switchMap('cityCross');
        if (!track || !track.region) return;
        const r = track.region;
        const aveEdge = r.roads.edges.find((e) => e.kind === 'avenue') || r.roads.edges[0];
        const cx = 0, cz = 0;
        let cam = [0, 10, 24], look = [0, 2, 0];
        if (id === 'avenue' && aveEdge) {
          const p0 = aveEdge.pts[Math.floor(aveEdge.pts.length * 0.4)];
          const p1 = aveEdge.pts[Math.min(aveEdge.pts.length - 1, Math.floor(aveEdge.pts.length * 0.4) + 1)];
          const dx = p1.x - p0.x, dz = p1.z - p0.z, dl = Math.hypot(dx, dz) || 1;
          const ux = dx / dl, uz = dz / dl, rx = -uz, rz = ux;
          const gy = track.sampleHeight(p0.x, p0.z);
          cam = [p0.x - ux * 13 + rx * 4.5, gy + 4.4, p0.z - uz * 13 + rz * 4.5];
          look = [p0.x + ux * 18 + rx * 2.5, gy + 2.4, p0.z + uz * 18 + rz * 2.5];
        } else if (id === 'junction') {
          const n = r.roads.nodes.find((nd) => Math.hypot(nd.x, nd.z) < 260) || r.roads.nodes[0];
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
          if (traffic) traffic.update(cam[0], cam[2], 1 / 30, null);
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
      getInterior: function () { return interior; },
      getInteriorPeople: function () { return interiorPeople.map((o) => o.spot.kind + (o.asleep ? ':asleep' : '') + ':' + o.why).join(',') + (interiorSay ? ' say ' + interiorSay.text : ''); },
      getNearDoor: function () { return nearDoor; },
      getCash: function () { return wallet.cash; },
      getEnergy: function () { return { value: energy.value, tipsy: energy.tipsy, label: energy.label(), eating: eatT > 0, torch: torchOn, owned: [...owned], hair: myHair }; },
      setEnergy: function (v, t) { energy.set(v, t); },
      getMenu: function () { return counterMenu ? { items: counterMenu.items.map((i) => i.name), sel: counterMenu.sel } : null; },
      menuMove: function (d) { moveMenu(d); },
      setTorch: function (on) { torchOn = !!on; },
      getHud: function () { return { banner: statusBanner.textContent, cash: cashShown, job: jobShown, energy: energyShown }; },
      getMinimapCanvas: function () { return document.getElementById('psx-minimap'); },
      setCash: function (n) { wallet.set(n); },
      getJob: function () { return job ? { item: job.item, pay: job.pay, limit: job.limit, t: job.t, dist: job.dist, from: job.from.id, to: { id: job.to.id, x: job.to.x, z: job.to.z, nx: job.to.nx, nz: job.to.nz } } : null; },
      setJobTime: function (t) { if (job) job.t = t; },
      getPeople: function () { return people; },
      getClock: function () { return gameMinute; },
      setClock: function (m) { gameMinute = m; if (people) people.reset(); },
      getAIFleet: function () { return aiFleet; },
      getHazards: function () { return hazardsManager; },
      getCrashCamThermal: function () { return crashCamThermal; },
      actions: actions,
      getPropsManager: function () { return propsManager; },
      getTraffic: function () { return { traffic: traffic, promoted: promoted }; },
      getStreetSay: function () { return streetSay ? streetSay.text : null; },
      getWanted: function () { return wanted; },
      getFare: function () { return fare ? { stage: fare.stage, t: fare.t, rideT: fare.rideT, bumps: fare.bumps, ride: fare.ride, door: { id: fare.door.id, x: fare.door.x, z: fare.door.z }, curb: fare.curb, to: { id: fare.to.id, x: fare.to.x, z: fare.to.z, use: fare.to.use }, toCurb: fare.toCurb, x: fare.x, z: fare.z } : null; },
      setFareCool: function (s) { fareCool = s; },
      switchMap: switchMap,
      applyWeather: applyWeather
    };

    requestAnimationFrame(frame);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(registry);
