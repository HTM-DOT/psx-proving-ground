import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';
import { VEHICLE_SPECS } from './vehicle_models.js';

(function () {
  'use strict';

  const CLUSTER_W = 256;
  const CLUSTER_H = 128;
  const MIRROR_W = 192;
  const MIRROR_H = 64;
  const CLUSTER_INTERVAL = 0.05; // 20 Hz max GPU upload cadence
  const MIRROR_FRAME_CADENCE = 3; // Render rearview RT every 3rd frame (~20 Hz at 60 fps)

  // Distinct cockpit styling for all 8 vehicles
  const COCKPIT_THEMES = {
    sedan90: {
      dashTop: '#242930',
      dashFace: '#161b22',
      dashTrim: '#546070',
      dialBack: '#0c1016',
      dialTick: '#cfd8e2',
      needle: '#ff5232',
      accent: '#4ea2ff',
      maxSpeed: 220,
      maxRpm: 7500,
      redline: 6500,
      isTruck: false,
      isOpenCage: false,
      hasBoost: false
    },
    coupeGT: {
      dashTop: '#1a1c22',
      dashFace: '#13161d',
      dashTrim: '#b83228',
      dialBack: '#0a0d12',
      dialTick: '#e8eef5',
      needle: '#ff7b24',
      accent: '#ff4838',
      maxSpeed: 280,
      maxRpm: 8500,
      redline: 7400,
      isTruck: false,
      isOpenCage: false,
      hasBoost: true
    },
    rally96: {
      dashTop: '#161b24',
      dashFace: '#121822',
      dashTrim: '#2356b8',
      dialBack: '#090c13',
      dialTick: '#e4ecf5',
      needle: '#f5cc2e',
      accent: '#f5cc2e',
      maxSpeed: 240,
      maxRpm: 9000,
      redline: 7600,
      isTruck: false,
      isOpenCage: false,
      hasBoost: true
    },
    pickup4x4: {
      dashTop: '#2a2621',
      dashFace: '#1b1915',
      dashTrim: '#78634a',
      dialBack: '#10110e',
      dialTick: '#dfd9c7',
      needle: '#ff8a2b',
      accent: '#76c456',
      maxSpeed: 180,
      maxRpm: 6000,
      redline: 5100,
      isTruck: false,
      isOpenCage: false,
      hasBoost: false
    },
    truckT65: {
      dashTop: '#24272b',
      dashFace: '#171a1e',
      dashTrim: '#c89030',
      dialBack: '#0d0f12',
      dialTick: '#dce0e5',
      needle: '#f5a623',
      accent: '#f5a623',
      maxSpeed: 140,
      maxRpm: 4000,
      redline: 3400,
      isTruck: true,
      isOpenCage: false,
      hasBoost: true
    },
    bus88: {
      dashTop: '#282d32',
      dashFace: '#181c21',
      dashTrim: '#d49d2a',
      dialBack: '#0d1115',
      dialTick: '#d8e0e6',
      needle: '#f2a830',
      accent: '#56c2ff',
      maxSpeed: 120,
      maxRpm: 3800,
      redline: 3200,
      isTruck: true,
      isOpenCage: false,
      hasBoost: false
    },
    monster99: {
      dashTop: '#201c1c',
      dashFace: '#181414',
      dashTrim: '#d63a2c',
      dialBack: '#0c0d10',
      dialTick: '#e8e4dc',
      needle: '#ff5c28',
      accent: '#ffca2c',
      maxSpeed: 170,
      maxRpm: 6800,
      redline: 5800,
      isTruck: false,
      isOpenCage: false,
      hasBoost: true
    },
    buggy04: {
      dashTop: '#1d2126',
      dashFace: '#14181d',
      dashTrim: '#e0a224',
      dialBack: '#090c10',
      dialTick: '#e4ecf2',
      needle: '#ff6428',
      accent: '#f0b830',
      maxSpeed: 210,
      maxRpm: 8000,
      redline: 7000,
      isTruck: false,
      isOpenCage: true,
      hasBoost: false
    }
  };

  // A41 / P78: Sync COCKPIT_THEMES maxRpm and redline directly from VEHICLE_SPECS
  for (const specId of Object.keys(COCKPIT_THEMES)) {
    const sp = VEHICLE_SPECS && VEHICLE_SPECS[specId];
    if (!sp) continue;
    if (Number.isFinite(sp.maxRpm)) COCKPIT_THEMES[specId].maxRpm = sp.maxRpm;
    if (Number.isFinite(sp.redline)) COCKPIT_THEMES[specId].redline = sp.redline;
    else if (Number.isFinite(sp.redlineRpm)) COCKPIT_THEMES[specId].redline = sp.redlineRpm;
  }

  // Hoisted static coordinate tables (zero per-frame allocations)
  const SHATTER_CORNERS = [
    { right: false, x0: 16, y0: 12, x1: 48, y1: 12, x2: 22, y2: 54 },
    { right: true,  x0: 16, y0: 12, x1: 52, y1: 12, x2: 24, y2: 58 },
    { right: false, x0: 14, y0: 286, x1: 62, y1: 286, x2: 20, y2: 244 },
    { right: true,  x0: 14, y0: 286, x1: 64, y1: 286, x2: 22, y2: 240 }
  ];
  const CRACK_ORIGINS = [
    { fx: 0.19, y: 218, thr: 0.22 },
    { fx: 0.79, y: 124, thr: 0.48 },
    { fx: 0.30, y: 74,  thr: 0.66 }
  ];
  const WIPER_OFFSETS = [-108, 78];

  // Shared scratch vectors (zero per-frame heap allocation)
  const _eyeLocal = new THREE.Vector3();
  const _eyeWorld = new THREE.Vector3();
  const _lookLocal = new THREE.Vector3();
  const _lookWorld = new THREE.Vector3();
  const _upLocal = new THREE.Vector3();
  const _upWorld = new THREE.Vector3();
  const _mirrorPosLocal = new THREE.Vector3();
  const _mirrorLookLocal = new THREE.Vector3();
  const _mirrorPosWorld = new THREE.Vector3();
  const _mirrorLookWorld = new THREE.Vector3();
  const _worldQuat = new THREE.Quaternion();

  /**
   * Computes calibrated driver-eye local coordinates inside the 3D cabin
   * (PROP-048: clear of windshield, hood, and headliner for all 8 vehicles).
   */
  function resolveEyeLocal(specKey, playerSim, outVec) {
    const visuals = playerSim && playerSim.visuals;
    if (visuals && visuals.internals && visuals.internals.cockpitEyeLocal) {
      outVec.copy(visuals.internals.cockpitEyeLocal);
      return outVec;
    }
    const specs = registry.VEHICLE_SPECS || (registry.VehicleModels && registry.VehicleModels.VEHICLE_SPECS);
    const spec = (playerSim && playerSim.spec) || (specs && specs[specKey]) || (specs && specs.sedan90);
    if (spec && spec.bodyStations) {
      const bs = spec.bodyStations;
      const hw = spec.halfWidth || 0.90;
      const eyeX = -hw * 0.38;
      const eyeY = Math.min(bs.yRoof - 0.14, bs.yBelt + 0.28);
      const eyeZ = Math.min(bs.zCowl + 0.92, Math.max(bs.zCowl + 0.58, bs.zBPillar - 0.10));
      outVec.set(eyeX, eyeY, eyeZ);
      return outVec;
    }
    outVec.set(-0.34, 0.47, 0.14);
    return outVec;
  }

  function createCockpitOverlay(hudRoot, opts) {
    const options = opts || {};
    let W = 480;
    const H = 360;
    const hasDom = typeof document !== 'undefined' && typeof document.createElement === 'function';

    // Lightweight windshield-only 2D overlay canvas (cracks, shatter shards, rain & wipers)
    let canvas = null;
    let ctx = null;
    if (hasDom) {
      canvas = document.createElement('canvas');
      canvas.id = 'psx-cockpit-canvas';
      canvas.width = W;
      canvas.height = H;
      canvas.style.position = 'fixed';
      canvas.style.inset = '0';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.pointerEvents = 'none';
      canvas.style.zIndex = '6';
      canvas.style.imageRendering = 'pixelated';
      canvas.style.display = 'none';
      if (hudRoot && hudRoot.parentNode) {
        hudRoot.parentNode.insertBefore(canvas, hudRoot);
      }
      ctx = canvas.getContext ? canvas.getContext('2d') : null;
      if (ctx) ctx.imageSmoothingEnabled = false;
    }

    // PROP-048: Dynamic 256x128 CanvasTexture for the 3D dashboard instrument cluster
    let clusterCanvas = null;
    let clusterCtx = null;
    let clusterTexture = null;
    if (hasDom) {
      clusterCanvas = document.createElement('canvas');
      clusterCanvas.width = CLUSTER_W;
      clusterCanvas.height = CLUSTER_H;
      clusterCtx = clusterCanvas.getContext ? clusterCanvas.getContext('2d') : null;
      if (clusterCtx) clusterCtx.imageSmoothingEnabled = false;
      clusterTexture = new THREE.CanvasTexture(clusterCanvas);
      clusterTexture.magFilter = THREE.NearestFilter;
      clusterTexture.minFilter = THREE.NearestFilter;
      clusterTexture.generateMipmaps = false;
    }

    // PROP-049 / A18: Lazily allocated 192x64 Rearview Mirror WebGLRenderTarget + rear-facing camera
    let mirrorRT = null;
    function ensureMirrorRT() {
      if (mirrorRT || disposed) return mirrorRT;
      mirrorRT = new THREE.WebGLRenderTarget(MIRROR_W, MIRROR_H, {
        minFilter: THREE.NearestFilter,
        magFilter: THREE.NearestFilter,
        depthBuffer: true,
        stencilBuffer: false,
        generateMipmaps: false
      });
      if (mirrorRT.texture) {
        mirrorRT.texture.generateMipmaps = false;
        mirrorRT.texture.minFilter = THREE.NearestFilter;
        mirrorRT.texture.magFilter = THREE.NearestFilter;
      }
      if (lastBoundVisuals && typeof lastBoundVisuals.setRearviewTexture === 'function') {
        lastBoundVisuals.setRearviewTexture(mirrorRT.texture);
      }
      return mirrorRT;
    }
    const mirrorCamera = new THREE.PerspectiveCamera(58, MIRROR_W / MIRROR_H, 0.35, 160);

    // Optional externally provided or auto-discovered WebGL render context
    const renderCtx = {
      renderer: options.renderer || null,
      scene: options.scene || null,
      camera: options.camera || null
    };

    let disposed = false;
    let visible = false;
    let swayX = 0;
    let swayY = 0;
    let smoothedSteer = 0;
    let wiperPhase = 0;
    let rainClock = 0;
    let shakeClock = 0;
    let lastVw = 0;
    let lastVh = 0;

    // Dirty-check & throttle state for cluster texture (20 Hz) and mirror RT (every 3rd frame)
    let clusterAccum = CLUSTER_INTERVAL;
    let lastClusterHash = '';
    let clusterUploadCount = 0;
    let mirrorFrameCounter = 0;
    let mirrorRenderCount = 0;
    let lastBoundVisuals = null;

    const _resolvedRenderCtx = { renderer: null, scene: null, camera: null };

    function resolveRenderContext(playerSim) {
      let renderer = renderCtx.renderer;
      let scene = renderCtx.scene;
      let camera = renderCtx.camera;
      if ((!renderer || !scene || !camera) && typeof window !== 'undefined' && window.__PSX__ && window.__PSX__.pipe) {
        const pipe = window.__PSX__.pipe;
        if (!renderer) renderer = pipe.renderer || null;
        if (!scene) scene = pipe.scene || null;
        if (!camera) camera = pipe.camera || null;
      }
      if (!scene && playerSim && playerSim.visuals && playerSim.visuals.root && playerSim.visuals.root.parent) {
        scene = playerSim.visuals.root.parent;
      }
      _resolvedRenderCtx.renderer = renderer;
      _resolvedRenderCtx.scene = scene;
      _resolvedRenderCtx.camera = camera;
      return _resolvedRenderCtx;
    }

    function setRenderContext(ctxOrRenderer, sceneArg, cameraArg) {
      if (!ctxOrRenderer && !sceneArg && !cameraArg) return;
      if (arguments.length >= 2 || (ctxOrRenderer && typeof ctxOrRenderer.render === 'function')) {
        if (ctxOrRenderer !== undefined) renderCtx.renderer = ctxOrRenderer;
        if (sceneArg !== undefined) renderCtx.scene = sceneArg;
        if (cameraArg !== undefined) renderCtx.camera = cameraArg;
        return;
      }
      if (typeof ctxOrRenderer === 'object') {
        if (ctxOrRenderer.renderer !== undefined) renderCtx.renderer = ctxOrRenderer.renderer;
        if (ctxOrRenderer.scene !== undefined) renderCtx.scene = ctxOrRenderer.scene;
        if (ctxOrRenderer.camera !== undefined) renderCtx.camera = ctxOrRenderer.camera;
      }
    }

    const camOffsets = { hoodYawOffset: 0, hoodPitchOffset: 0, shakeX: 0, shakeY: 0, shakeZ: 0 };
    function setCameraOffsets(offsets) {
      if (!offsets) {
        camOffsets.hoodYawOffset = 0;
        camOffsets.hoodPitchOffset = 0;
        camOffsets.shakeX = 0;
        camOffsets.shakeY = 0;
        camOffsets.shakeZ = 0;
        return;
      }
      if (Number.isFinite(offsets.hoodYawOffset)) camOffsets.hoodYawOffset = offsets.hoodYawOffset;
      if (Number.isFinite(offsets.hoodPitchOffset)) camOffsets.hoodPitchOffset = offsets.hoodPitchOffset;
      if (offsets.camShake && typeof offsets.camShake === 'object') {
        camOffsets.shakeX = Number.isFinite(offsets.camShake.x) ? offsets.camShake.x : 0;
        camOffsets.shakeY = Number.isFinite(offsets.camShake.y) ? offsets.camShake.y : 0;
        camOffsets.shakeZ = Number.isFinite(offsets.camShake.z) ? offsets.camShake.z : 0;
      } else if (Number.isFinite(offsets.camShake)) {
        const sh = offsets.camShake;
        camOffsets.shakeX = (Math.sin(shakeClock * 57.3) * 0.04) * sh;
        camOffsets.shakeY = (Math.cos(shakeClock * 63.1) * 0.03) * sh;
        camOffsets.shakeZ = 0;
      }
    }

    function resize(vw, vh) {
      const cw = Math.max(1, vw || (typeof window !== 'undefined' ? window.innerWidth : 480));
      const ch = Math.max(1, vh || (typeof window !== 'undefined' ? window.innerHeight : 360));
      if (cw === lastVw && ch === lastVh) return { width: W, height: H };
      lastVw = cw;
      lastVh = ch;
      const nextW = Math.max(320, Math.round(H * (cw / ch)));
      if (nextW !== W) {
        W = nextW;
        if (canvas) {
          canvas.width = W;
          canvas.height = H;
        }
        if (ctx) ctx.imageSmoothingEnabled = false;
      }
      return { width: W, height: H };
    }

    if (typeof window !== 'undefined' && window.innerWidth > 0 && window.innerHeight > 0) {
      resize(window.innerWidth, window.innerHeight);
    }

    function bindVisuals(visuals) {
      if (lastBoundVisuals === visuals) return;
      if (lastBoundVisuals) {
        if (typeof lastBoundVisuals.setDriverVisible === 'function') {
          lastBoundVisuals.setDriverVisible(true);
        }
        if (typeof lastBoundVisuals.setClusterTexture === 'function') {
          lastBoundVisuals.setClusterTexture(null);
        }
        if (typeof lastBoundVisuals.setRearviewTexture === 'function') {
          lastBoundVisuals.setRearviewTexture(null);
        }
      }
      lastBoundVisuals = visuals || null;
      if (lastBoundVisuals) {
        if (typeof lastBoundVisuals.setClusterTexture === 'function' && clusterTexture) {
          lastBoundVisuals.setClusterTexture(clusterTexture);
        }
        if (typeof lastBoundVisuals.setRearviewTexture === 'function' && mirrorRT) {
          lastBoundVisuals.setRearviewTexture(mirrorRT.texture);
        }
        if (typeof lastBoundVisuals.setDriverVisible === 'function') {
          lastBoundVisuals.setDriverVisible(!visible);
        }
        lastClusterHash = '';
        clusterAccum = CLUSTER_INTERVAL;
      }
    }

    function setVisible(v) {
      const next = Boolean(v);
      if (visible === next) return;
      visible = next;
      if (canvas) {
        canvas.style.display = visible ? 'block' : 'none';
      }
      if (lastBoundVisuals && typeof lastBoundVisuals.setDriverVisible === 'function') {
        lastBoundVisuals.setDriverVisible(!visible);
      }
      if (visible) {
        ensureMirrorRT();
        // Force immediate fresh gauge & rearview render on entering cockpit view
        clusterAccum = CLUSTER_INTERVAL;
        mirrorFrameCounter = MIRROR_FRAME_CADENCE;
      } else if (ctx) {
        ctx.clearRect(0, 0, W, H);
      }
    }

    /**
     * Draws a crisp PSX analog dial onto the 256x128 instrument cluster canvas.
     */
    function drawClusterDial(g, cx, cy, r, frac, redStartFrac, theme, label, digitalText) {
      g.fillStyle = '#07090c';
      g.beginPath();
      g.arc(cx, cy, r + 3, 0, Math.PI * 2);
      g.fill();

      g.fillStyle = '#505b6a';
      g.beginPath();
      g.arc(cx, cy, r + 1, 0, Math.PI * 2);
      g.fill();

      g.fillStyle = theme.dialBack;
      g.beginPath();
      g.arc(cx, cy, r - 1, 0, Math.PI * 2);
      g.fill();

      const startA = Math.PI * 0.78;
      const endA = Math.PI * 2.22;
      const span = endA - startA;

      // Redline arc
      const redA = startA + span * redStartFrac;
      g.strokeStyle = '#e03526';
      g.lineWidth = 3;
      g.beginPath();
      g.arc(cx, cy, r - 4, redA, endA);
      g.stroke();

      // Major & minor ticks
      for (let i = 0; i <= 16; i++) {
        const t = i / 16;
        const a = startA + t * span;
        const c = Math.cos(a);
        const s = Math.sin(a);
        const major = (i % 2 === 0);
        const innerR = major ? (r - 10) : (r - 6);
        g.strokeStyle = t >= redStartFrac ? '#ff4a38' : theme.dialTick;
        g.lineWidth = major ? 2 : 1;
        g.beginPath();
        g.moveTo(Math.round(cx + c * innerR), Math.round(cy + s * innerR));
        g.lineTo(Math.round(cx + c * (r - 2)), Math.round(cy + s * (r - 2)));
        g.stroke();
      }

      g.fillStyle = '#9aa8b8';
      g.font = 'bold 9px monospace';
      g.textAlign = 'center';
      g.fillText(label, cx, cy + Math.round(r * 0.42));

      if (digitalText) {
        g.fillStyle = theme.accent;
        g.font = 'bold 11px monospace';
        g.fillText(digitalText, cx, cy + Math.round(r * 0.72));
      }

      // Live glowing needle
      const na = startA + clamp(frac, 0, 1.04) * span;
      g.strokeStyle = theme.needle;
      g.lineWidth = 3;
      g.beginPath();
      g.moveTo(cx - Math.round(Math.cos(na) * 6), cy - Math.round(Math.sin(na) * 6));
      g.lineTo(Math.round(cx + Math.cos(na) * (r - 6)), Math.round(cy + Math.sin(na) * (r - 6)));
      g.stroke();

      g.fillStyle = '#d4dee8';
      g.fillRect(cx - 3, cy - 3, 6, 6);
    }

    /**
     * Updates the 256x128 CanvasTexture instrument cluster with dirty-checking & 20 Hz throttling.
     */
    function updateClusterTexture(dt, specKey, theme, tel, nightAlpha, isThermal) {
      if (!clusterCtx || !clusterTexture) return false;
      clusterAccum += Math.max(0, dt || 0);
      if (clusterAccum < CLUSTER_INTERVAL) return false;

      const spd = Math.max(0, Math.round(tel.speedKmh || 0));
      const rpmQ = Math.max(0, Math.round((tel.rpm || 0) / 50));
      let gearStr = tel.gearLabel;
      if (gearStr === undefined || gearStr === null || gearStr === '') {
        const gNum = tel.gear;
        if (gNum === -1) gearStr = 'R';
        else if (gNum === 0) gearStr = 'N';
        else if (typeof gNum === 'number' && gNum >= 1 && gNum <= 6) gearStr = String(gNum);
        else gearStr = '1';
      } else {
        gearStr = String(gearStr);
      }
      const radWarn = (tel.radiatorHealth < 0.35 || tel.steamRate > 0.15) ? 1 : 0;
      const tempWarn = (tel.coolantTemp > 105 || tel.engineSeized) ? 1 : 0;
      const brkWarn = (tel.brakeTemp > 320) ? 1 : 0;
      const boost01 = tel.nitroActive
        ? 1.0
        : clamp(Math.max(tel.turboBoost || 0, (tel.throttle || 0) * ((tel.rpm || 0) / theme.maxRpm) * 0.7), 0, 1);
      const boostQ = Math.round(boost01 * 20);
      const nightQ = Math.round(nightAlpha * 4);
      const thermQ = isThermal ? 1 : 0;

      const hash = specKey + '|' + spd + '|' + rpmQ + '|' + gearStr + '|' +
        radWarn + tempWarn + brkWarn + '|' + boostQ + '|' + nightQ + '|' + thermQ;

      if (hash === lastClusterHash) return false;
      lastClusterHash = hash;
      clusterAccum = 0;

      const g = clusterCtx;
      // Housing backdrop
      g.fillStyle = theme.dashFace;
      g.fillRect(0, 0, CLUSTER_W, CLUSTER_H);

      // Top trim accent line & inner bezel
      g.fillStyle = theme.dashTrim;
      g.fillRect(0, 0, CLUSTER_W, 4);
      g.fillRect(0, CLUSTER_H - 3, CLUSTER_W, 3);
      g.strokeStyle = '#090c10';
      g.lineWidth = 2;
      g.strokeRect(2, 5, CLUSTER_W - 4, CLUSTER_H - 9);

      // Left dial: Speedometer (KM/H)
      const spdFrac = spd / theme.maxSpeed;
      drawClusterDial(g, 58, 66, 46, spdFrac, 0.84, theme, 'KM/H', String(spd).padStart(3, '0'));

      // Right dial: Tachometer (RPM)
      const rpmFrac = (rpmQ * 50) / theme.maxRpm;
      drawClusterDial(g, 198, 66, 46, rpmFrac, theme.redline / theme.maxRpm, theme, 'RPM', (rpmQ * 0.05).toFixed(1));

      // Center digital gear display
      g.fillStyle = '#080b10';
      g.fillRect(110, 18, 36, 36);
      g.strokeStyle = theme.dashTrim;
      g.lineWidth = 1;
      g.strokeRect(110.5, 18.5, 35, 35);
      g.fillStyle = theme.accent;
      g.font = 'bold 24px monospace';
      g.textAlign = 'center';
      g.fillText(gearStr, 128, 44);

      // Warning indicator lamps (RAD / TEMP / BRK)
      const lampY = 62;
      g.fillStyle = radWarn ? '#ff8b1f' : '#222830';
      g.fillRect(110, lampY, 10, 8);
      g.fillStyle = tempWarn ? '#ff2b2b' : '#222830';
      g.fillRect(123, lampY, 10, 8);
      g.fillStyle = brkWarn ? '#ff5522' : '#222830';
      g.fillRect(136, lampY, 10, 8);

      g.fillStyle = '#7e8c9c';
      g.font = 'bold 7px monospace';
      g.fillText('RAD TMP BRK', 128, lampY + 17);

      // Boost / Nitro bar
      if (theme.hasBoost || (tel.turboBoost || 0) > 0.02 || tel.nitroActive) {
        g.fillStyle = '#0c1016';
        g.fillRect(110, 92, 36, 10);
        g.fillStyle = tel.nitroActive ? '#44e0ff' : '#3ad1ff';
        g.fillRect(111, 93, Math.round(34 * boost01), 8);
        g.fillStyle = '#92b4c8';
        g.font = 'bold 7px monospace';
        g.fillText(tel.nitroActive ? 'N2O' : 'BST', 128, 112);
      }

      if (isThermal) {
        g.fillStyle = 'rgba(12, 30, 72, 0.35)';
        g.fillRect(0, 0, CLUSTER_W, CLUSTER_H);
      } else if (nightAlpha > 0.05) {
        // Subtle green/amber backlight tint at night
        g.fillStyle = 'rgba(18, 28, 44, ' + (0.18 * nightAlpha).toFixed(3) + ')';
        g.fillRect(0, 0, CLUSTER_W, CLUSTER_H);
      }

      clusterTexture.needsUpdate = true;
      clusterUploadCount++;
      return true;
    }

    /**
     * Computes exact 3D cockpit camera position, look target, and up vector inside the cabin.
     */
    function computeCockpitCamera(specKey, playerSim, outPos, outLook, outUp, extraOffsets) {
      if (!playerSim) return false;
      resolveEyeLocal(specKey, playerSim, _eyeLocal);

      // Subtle G-force head sway inside cabin bounds (never clips windshield/pillars)
      const headOffX = clamp(swayX * 0.0045, -0.04, 0.04);
      const headOffY = clamp(-swayY * 0.0035, -0.025, 0.03);
      _eyeLocal.x += headOffX;
      _eyeLocal.y += headOffY;

      const eo = extraOffsets || {};
      const hoodYaw = Number.isFinite(eo.hoodYawOffset) ? eo.hoodYawOffset : camOffsets.hoodYawOffset;
      const hoodPitch = Number.isFinite(eo.hoodPitchOffset) ? eo.hoodPitchOffset : camOffsets.hoodPitchOffset;
      let shakeX = camOffsets.shakeX, shakeY = camOffsets.shakeY, shakeZ = camOffsets.shakeZ;
      if (eo.camShake && typeof eo.camShake === 'object') {
        shakeX = Number.isFinite(eo.camShake.x) ? eo.camShake.x : shakeX;
        shakeY = Number.isFinite(eo.camShake.y) ? eo.camShake.y : shakeY;
        shakeZ = Number.isFinite(eo.camShake.z) ? eo.camShake.z : shakeZ;
      } else if (Number.isFinite(eo.camShake) && eo.camShake > 0) {
        shakeX = Math.sin((shakeClock + 0.13) * 57.3) * 0.04 * eo.camShake;
        shakeY = Math.cos((shakeClock + 0.27) * 63.1) * 0.03 * eo.camShake;
        shakeZ = 0;
      }

      const apexYaw = clamp((playerSim.steerAngle || 0) * 0.14, -0.14, 0.14) + hoodYaw;
      const pitchCos = Math.cos(clamp(hoodPitch, -0.85, 0.85));
      const pitchSin = Math.sin(clamp(hoodPitch, -0.85, 0.85));
      const lookDist = 18.0 * pitchCos;
      _lookLocal.set(
        _eyeLocal.x - Math.sin(apexYaw) * lookDist,
        _eyeLocal.y - 0.65 + 18.0 * pitchSin,
        _eyeLocal.z - Math.cos(apexYaw) * lookDist
      );
      _upLocal.set(0, 1, 0);

      const rootObj = playerSim.visuals && playerSim.visuals.root;
      if (rootObj && typeof rootObj.localToWorld === 'function') {
        if (typeof rootObj.updateMatrixWorld === 'function') rootObj.updateMatrixWorld(true);
        _eyeWorld.copy(_eyeLocal);
        rootObj.localToWorld(_eyeWorld);
        _lookWorld.copy(_lookLocal);
        rootObj.localToWorld(_lookWorld);
        if (typeof rootObj.getWorldQuaternion === 'function') {
          rootObj.getWorldQuaternion(_worldQuat);
          _upWorld.copy(_upLocal).applyQuaternion(_worldQuat);
        } else {
          _upWorld.set(0, 1, 0);
        }
      } else {
        const p = playerSim.pos || { x: 0, y: 0, z: 0 };
        const yaw = playerSim.yaw || 0;
        const cy = Math.cos(yaw);
        const sy = Math.sin(yaw);
        _eyeWorld.set(p.x + _eyeLocal.x * cy + _eyeLocal.z * sy, p.y + _eyeLocal.y, p.z - _eyeLocal.x * sy + _eyeLocal.z * cy);
        _lookWorld.set(p.x + _lookLocal.x * cy + _lookLocal.z * sy, p.y + _lookLocal.y, p.z - _lookLocal.x * sy + _lookLocal.z * cy);
        _upWorld.set(0, 1, 0);
      }

      if (shakeX || shakeY || shakeZ) {
        _eyeWorld.x += shakeX;
        _eyeWorld.y += shakeY;
        _eyeWorld.z += shakeZ;
        _lookWorld.x += shakeX;
        _lookWorld.y += shakeY;
        _lookWorld.z += shakeZ;
      }

      if (outPos) outPos.copy(_eyeWorld);
      if (outLook) outLook.copy(_lookWorld);
      if (outUp) outUp.copy(_upWorld);
      return true;
    }

    /**
     * A18: Single-authority cockpit camera pose computation for main.js camera integration.
     * Supports (sim, dt, outPose) or (specKey, sim, dt, outPose).
     * Preserves additive hoodYawOffset, hoodPitchOffset, and camShake from outPose or stored offsets.
     */
    function computeCockpitPose(simOrSpec, dtOrSim, outPoseOrDt, maybeOutPose) {
      let specKey, playerSim, dt, outPose;
      if (typeof simOrSpec === 'string') {
        specKey = simOrSpec;
        playerSim = dtOrSim;
        dt = outPoseOrDt;
        outPose = maybeOutPose;
      } else {
        playerSim = simOrSpec;
        specKey = (playerSim && (playerSim.specKey || (playerSim.spec && playerSim.spec.key))) || 'sedan90';
        dt = dtOrSim;
        outPose = outPoseOrDt;
      }
      if (!playerSim) return null;
      const pose = outPose || {
        pos: new THREE.Vector3(),
        look: new THREE.Vector3(),
        up: new THREE.Vector3(0, 1, 0)
      };
      if (!pose.pos) pose.pos = new THREE.Vector3();
      if (!pose.look) pose.look = new THREE.Vector3();
      if (!pose.up) pose.up = new THREE.Vector3(0, 1, 0);

      if (!computeCockpitCamera(specKey, playerSim, pose.pos, pose.look, pose.up, pose)) {
        return null;
      }
      const absRoll = Math.abs(playerSim.roll || 0);
      const upBlend = absRoll > 0.9 ? 1.0 : 0.65;
      pose.up.set(
        pose.up.x * upBlend,
        pose.up.y * upBlend + (1.0 - upBlend),
        pose.up.z * upBlend
      ).normalize();
      return pose;
    }

    /**
     * Renders the 192x64 rearview mirror WebGLRenderTarget at throttled cadence (every 3rd frame).
     */
    function updateRearviewMirror(playerSim, specKey) {
      if (!visible || !playerSim) return false;
      if (!mirrorRT) ensureMirrorRT();
      if (!mirrorRT) return false;
      mirrorFrameCounter++;
      if (mirrorFrameCounter < MIRROR_FRAME_CADENCE) return false;
      mirrorFrameCounter = 0;

      const rc = resolveRenderContext(playerSim);
      if (!rc.renderer || !rc.scene) return false;

      const visuals = playerSim.visuals;
      const rootObj = visuals && visuals.root;
      if (!rootObj) return false;

      const spec = playerSim.spec || (registry.VEHICLE_SPECS && registry.VEHICLE_SPECS[specKey]);
      const theme = COCKPIT_THEMES[specKey] || COCKPIT_THEMES.sedan90;
      const isTruckOrPickup = Boolean(theme.isTruck || specKey === 'pickup4x4' || specKey === 'truckT65' || specKey === 'bus88' || specKey === 'monster99');
      const bs = spec && spec.bodyStations;
      const hl = (spec && Number.isFinite(spec.halfLength)) ? spec.halfLength : 2.3;
      const yMirror = isTruckOrPickup
        ? (bs ? (bs.yRoof + 0.18) : 0.85)
        : (bs ? (bs.yRoof - 0.06) : 0.56);
      const zMirror = isTruckOrPickup
        ? Math.max(bs ? (bs.zRoofRear + 0.15) : 1.0, hl - 0.12)
        : (bs ? (bs.zRoofRear + 0.04) : 0.92);

      if (typeof rootObj.updateMatrixWorld === 'function') rootObj.updateMatrixWorld(true);
      _mirrorPosLocal.set(0, yMirror, zMirror);
      _mirrorLookLocal.set(0, yMirror - 0.28, zMirror + 16.0);

      _mirrorPosWorld.copy(_mirrorPosLocal);
      rootObj.localToWorld(_mirrorPosWorld);
      _mirrorLookWorld.copy(_mirrorLookLocal);
      rootObj.localToWorld(_mirrorLookWorld);

      mirrorCamera.position.copy(_mirrorPosWorld);
      if (typeof rootObj.getWorldQuaternion === 'function') {
        rootObj.getWorldQuaternion(_worldQuat);
        _upWorld.set(0, 1, 0).applyQuaternion(_worldQuat);
        mirrorCamera.up.copy(_upWorld);
      } else {
        mirrorCamera.up.set(0, 1, 0);
      }
      mirrorCamera.lookAt(_mirrorLookWorld);
      mirrorCamera.updateMatrixWorld(true);

      const mirrorGrp = visuals.internals && visuals.internals.rearviewMirrorGroup;
      const prevMirrorVis = mirrorGrp ? mirrorGrp.visible : true;
      const prevRootVis = rootObj.visible;
      const hasShadowMap = Boolean(rc.renderer.shadowMap);
      const prevShadowAutoUpdate = hasShadowMap ? rc.renderer.shadowMap.autoUpdate : true;
      const prevRT = typeof rc.renderer.getRenderTarget === 'function' ? rc.renderer.getRenderTarget() : null;
      try {
        if (mirrorGrp) mirrorGrp.visible = false;
        rootObj.visible = false;
        if (hasShadowMap) rc.renderer.shadowMap.autoUpdate = false;
        rc.renderer.setRenderTarget(mirrorRT);
        if (typeof rc.renderer.clear === 'function') rc.renderer.clear();
        rc.renderer.render(rc.scene, mirrorCamera);
        mirrorRenderCount++;
      } finally {
        rootObj.visible = prevRootVis;
        if (mirrorGrp) mirrorGrp.visible = prevMirrorVis;
        if (hasShadowMap) rc.renderer.shadowMap.autoUpdate = prevShadowAutoUpdate;
        rc.renderer.setRenderTarget(prevRT);
      }
      return true;
    }

    function drawCracks(glassStage, glassDamage, ox, oy) {
      if (!ctx || (glassStage <= 0 && glassDamage < 0.22)) return;
      ctx.save();
      if (glassStage >= 3) {
        ctx.fillStyle = 'rgba(205, 228, 244, 0.36)';
        ctx.strokeStyle = 'rgba(235, 248, 255, 0.85)';
        ctx.lineWidth = 1;
        for (let i = 0; i < SHATTER_CORNERS.length; i++) {
          const c = SHATTER_CORNERS[i];
          const x0 = c.right ? (W - c.x0) : c.x0;
          const x1 = c.right ? (W - c.x1) : c.x1;
          const x2 = c.right ? (W - c.x2) : c.x2;
          ctx.beginPath();
          ctx.moveTo(x0 + ox * 0.4, c.y0 + oy * 0.4);
          ctx.lineTo(x1 + ox * 0.4, c.y1 + oy * 0.4);
          ctx.lineTo(x2 + ox * 0.4, c.y2 + oy * 0.4);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
        return;
      }

      ctx.strokeStyle = 'rgba(225, 240, 250, 0.72)';
      ctx.lineWidth = 1;
      const lvl = Math.max(glassDamage, glassStage >= 2 ? 0.65 : 0.32);
      for (let k = 0; k < CRACK_ORIGINS.length; k++) {
        const o = CRACK_ORIGINS[k];
        if (lvl < o.thr) continue;
        const cx = o.fx * W + ox;
        const cy = o.y + oy;
        const rays = lvl > 0.58 ? 8 : 5;
        const reach = 26 + lvl * 42;
        for (let i = 0; i < rays; i++) {
          const ang = (i / rays) * Math.PI * 2 + k * 0.7;
          ctx.beginPath();
          ctx.moveTo(Math.round(cx), Math.round(cy));
          const midR = reach * 0.46;
          ctx.lineTo(Math.round(cx + Math.cos(ang + 0.14) * midR), Math.round(cy + Math.sin(ang + 0.14) * midR));
          ctx.lineTo(Math.round(cx + Math.cos(ang - 0.10) * reach), Math.round(cy + Math.sin(ang - 0.10) * reach));
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    function drawWipers(dt, rainInt, ox, oy, dashY, cx) {
      if (!ctx || rainInt <= 0.05) return;
      wiperPhase += dt * (2.6 + rainInt * 2.2);
      const sweep = 0.5 - 0.5 * Math.cos(wiperPhase);
      ctx.save();
      ctx.strokeStyle = '#12151a';
      ctx.lineWidth = 3;
      for (let i = 0; i < WIPER_OFFSETS.length; i++) {
        const bx = cx + WIPER_OFFSETS[i] + ox;
        const by = dashY + 4;
        const ang = -Math.PI * 0.14 - sweep * Math.PI * 0.62;
        const ex = Math.round(bx + Math.cos(ang) * 118);
        const ey = Math.round(by + Math.sin(ang) * 118);
        ctx.beginPath();
        ctx.moveTo(Math.round(bx), Math.round(by));
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
      ctx.restore();
    }

    function update(dt, specKey, tel, playerSim, aiVehicles, nightMode, thermalActive, camOpts) {
      if (disposed || !visible) return;
      shakeClock += Math.max(0, dt || 0);
      const t = tel || {};
      if (typeof window !== 'undefined' && (window.innerWidth !== lastVw || window.innerHeight !== lastVh)) {
        resize(window.innerWidth, window.innerHeight);
      }
      const theme = COCKPIT_THEMES[specKey] || COCKPIT_THEMES.sedan90;

      // Smooth G-force + suspension bump head sway
      const impKick = clamp((t.suspensionImpulse || 0) * 0.45, 0, 5);
      const steerVal = t.steer ?? t.steerAngle ?? 0;
      const targetSwayX = clamp(-steerVal * (t.speedKmh || 0) * 0.085, -8, 8);
      const targetSwayY = clamp(((t.throttle || 0) - (t.brake || 0)) * 3.5 + impKick, -5, 7);
      const k = Math.min(1, Math.max(0, dt || 0.016) * 9);
      swayX += (targetSwayX - swayX) * k;
      swayY += (targetSwayY - swayY) * k;

      const isThermal = Boolean(thermalActive || t.thermalActive);
      const nightAlpha = typeof nightMode === 'number'
        ? clamp(nightMode, 0, 1)
        : (nightMode ? 1.0 : 0.0);

      // 1. Bind 3D cabin textures, hide driver silhouette, and animate 3D steering wheel (PROP-048)
      const visuals = playerSim && playerSim.visuals;
      if (visuals) {
        bindVisuals(visuals);
        const targetSteer = t.steer ?? t.steerAngle ?? playerSim.steerAngle ?? 0;
        smoothedSteer += (targetSteer - smoothedSteer) * Math.min(1, Math.max(0, dt || 0.016) * 18);
        if (visuals.internals && visuals.internals.steerWheel) {
          visuals.internals.steerWheel.rotation.z = -smoothedSteer * 3.1;
        }
      }

      // 2. Update 256x128 dynamic instrument cluster CanvasTexture (dirty-checked at 20 Hz)
      updateClusterTexture(dt, specKey, theme, t, nightAlpha, isThermal);

      // 3. Align 3D cockpit camera to calibrated cabin driver eye when camera handle is available
      const rc = resolveRenderContext(playerSim);
      if (rc.camera && playerSim) {
        if (computeCockpitCamera(specKey, playerSim, _eyeWorld, _lookWorld, _upWorld, camOpts || t)) {
          rc.camera.position.copy(_eyeWorld);
          if (rc.camera.up && rc.camera.up.copy) {
            const absRoll = Math.abs(playerSim.roll || 0);
            const upBlend = absRoll > 0.9 ? 1.0 : 0.65;
            rc.camera.up.set(
              _upWorld.x * upBlend,
              _upWorld.y * upBlend + (1.0 - upBlend),
              _upWorld.z * upBlend
            ).normalize();
          }
          if (typeof rc.camera.lookAt === 'function') {
            rc.camera.lookAt(_lookWorld);
          }
        }
      }

      // 4. Update 192x64 rearview mirror WebGLRenderTarget (throttled every 3rd frame, PROP-049)
      updateRearviewMirror(playerSim, specKey);

      // 5. Windshield-only 2D overlay (cracks & rain/wipers — zero 2D dashboard/wheel clutter)
      if (ctx) {
        const cx = Math.round(W * 0.5);
        const ox = Math.round(swayX);
        const oy = Math.round(swayY);
        ctx.clearRect(0, 0, W, H);

        const zDmg = t.zones || {};
        const frontZone = Math.max(zDmg.FC || 0, (zDmg.FL || 0) * 0.85, (zDmg.FR || 0) * 0.85, zDmg.front || 0);
        const roofZone = Math.max(zDmg.ROOF || 0, zDmg.roof || 0);
        const glassDamage = Math.max(frontZone, roofZone * 1.15);
        const glassStage = t.glassStage || 0;
        if (!theme.isOpenCage) {
          drawCracks(glassStage, glassDamage, ox, oy);
        }

        const rainInt = t.rainIntensity || 0;
        const dashY = 286 + oy;
        if (!theme.isOpenCage && glassStage < 3 && rainInt > 0.05) {
          rainClock += Math.max(0, dt || 0);
          const dropCount = Math.floor(42 * rainInt);
          const tNow = rainClock;
          const spdPush = Math.min(2.8, (t.speedKmh || 0) / 50);
          const dropSpan = Math.max(64, W - 44);
          for (let d = 0; d < dropCount; d++) {
            const seedX = ((d * 131 + 29) % dropSpan) + 22;
            const phase = (tNow * (1.1 + (d % 5) * 0.25 + spdPush) + d * 0.37) % 1.0;
            const dy = Math.floor(14 + phase * (dashY - 22));
            const dx = Math.floor(seedX + Math.sin(tNow * 2.1 + d) * 2.2);
            ctx.fillStyle = 'rgba(198,226,242,0.52)';
            ctx.fillRect(dx, dy, 2, 5 + Math.floor(spdPush * 2));
            ctx.fillStyle = 'rgba(238,250,255,0.72)';
            ctx.fillRect(dx, dy + 4 + Math.floor(spdPush * 2), 2, 2);
          }
          drawWipers(dt, rainInt, ox, oy, dashY, cx);
        }
      }
    }

    function dispose() {
      if (disposed) return;
      disposed = true;
      visible = false;
      bindVisuals(null);
      if (mirrorRT) {
        if (typeof mirrorRT.dispose === 'function') mirrorRT.dispose();
        mirrorRT = null;
      }
      if (clusterTexture) {
        if (typeof clusterTexture.dispose === 'function') clusterTexture.dispose();
        clusterTexture = null;
      }
      clusterCanvas = null;
      clusterCtx = null;
      if (canvas && canvas.parentNode) {
        canvas.parentNode.removeChild(canvas);
      }
      canvas = null;
      ctx = null;
      renderCtx.renderer = null;
      renderCtx.scene = null;
      renderCtx.camera = null;
    }

    return {
      setVisible: setVisible,
      isVisible: function () { return visible; },
      resize: resize,
      setRenderContext: setRenderContext,
      bindVisuals: bindVisuals,
      computeCockpitCamera: computeCockpitCamera,
      computeCockpitPose: computeCockpitPose,
      setCameraOffsets: setCameraOffsets,
      getClusterTexture: function () { return clusterTexture; },
      getRearviewRenderTarget: function () { return mirrorRT; },
      getStats: function () {
        return {
          clusterWidth: CLUSTER_W,
          clusterHeight: CLUSTER_H,
          mirrorWidth: MIRROR_W,
          mirrorHeight: MIRROR_H,
          clusterUploadCount: clusterUploadCount,
          mirrorRenderCount: mirrorRenderCount,
          disposed: disposed
        };
      },
      update: update,
      dispose: dispose
    };
  }

  registry.PSXCockpitView = {
    createCockpitOverlay: createCockpitOverlay
  };
})();

export default registry.PSXCockpitView;
