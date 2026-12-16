import * as THREE from 'three';
import { installShadowSubset } from './shadow_subset.js';
import { registry } from '../registry.js';
import { clamp255, hash2, tileNoise2D, hypot2 } from '../shared/math.js';

/**
 * PSX Visual Pipeline (T3 Retro 3D)
 * Low-res 480x360 framebuffer, NearestFilter procedural Canvas2D textures,
 * clip-space vertex snapping, 4x4 ordered Bayer dithering + 5-bit RGB quantization,
 * and linear PS1 distance fog.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXPipeline = api;
  }
})(registry, function () {
  'use strict';

  const DEFAULT_WIDTH = 480;
  const DEFAULT_HEIGHT = 360;
  const DEFAULT_SNAP_X = DEFAULT_WIDTH;
  const DEFAULT_SNAP_Y = DEFAULT_HEIGHT;

  let maxAnisotropy = 8;
  const sharedSnapRes = new THREE.Vector2(DEFAULT_SNAP_X, DEFAULT_SNAP_Y);
  // PROP-35 / PROP-36 / PROP-38 / A38: Shared reactive atmosphere & visual sun uniforms (zero per-frame allocations)
  const sharedSkyTop = new THREE.Color(0x6d8db4);
  const sharedSkyHorizon = new THREE.Color(0x9fb3c4);
  const sharedWetness = { value: 0.0 };
  const sharedNightFactor = { value: 0.0 };
  const sharedNightAmbient = new THREE.Color(0x1b2436);
  const sharedSunDir = new THREE.Vector3(78, 180, 52).normalize();
  const sharedShadowFade = { value: 1.0 };

  // A37 / P69: Module-level scratch vectors for zero-allocation light-space cascade snapping
  const _snapCamFwd = new THREE.Vector3();
  const _snapLightFwd = new THREE.Vector3();
  const _snapLightRight = new THREE.Vector3();
  const _snapLightUp = new THREE.Vector3();
  const _snapWorldUp = new THREE.Vector3(0, 1, 0);
  const _snapWorldUpAlt = new THREE.Vector3(0, 0, 1);

  function getSunDirection() {
    return sharedSunDir;
  }

  function setAtmosphereUniforms(opts) {
    if (!opts) return;
    if (opts.skyTop) {
      if (opts.skyTop.isColor) sharedSkyTop.copy(opts.skyTop);
      else if (typeof opts.skyTop === 'number') sharedSkyTop.setHex(opts.skyTop);
    }
    if (opts.skyHorizon) {
      if (opts.skyHorizon.isColor) sharedSkyHorizon.copy(opts.skyHorizon);
      else if (typeof opts.skyHorizon === 'number') sharedSkyHorizon.setHex(opts.skyHorizon);
    }
    if (typeof opts.wetness === 'number') {
      sharedWetness.value = Math.max(0, Math.min(1, opts.wetness));
    }
    if (typeof opts.nightFactor === 'number') {
      sharedNightFactor.value = Math.max(0, Math.min(1, opts.nightFactor));
    }
    if (opts.sunDir && opts.sunDir.isVector3) {
      sharedSunDir.copy(opts.sunDir).normalize();
    }
  }

  function setMaxAnisotropy(n) {
    maxAnisotropy = Math.max(1, Math.min(8, Math.floor(n || 8)));
    return maxAnisotropy;
  }

  function getMaxAnisotropy() {
    return maxAnisotropy;
  }

  const PALETTE = {
    skyFog: 0x9fb3c4,
    sunKey: 0xffe6bf,
    hemiSky: 0x8faed0,
    hemiGround: 0x4b4338,
    rimFill: 0x7c97b5
  };

  /**
   * Deterministic Mulberry32 PRNG for crisp, reproducible procedural textures.
   */
  function createRng(seed) {
    let a = seed >>> 0;
    return function next() {
      a |= 0;
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  }

  function makeCanvas(w, h) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const ctx = c.getContext('2d');
    ctx.imageSmoothingEnabled = false;
    return { canvas: c, ctx };
  }

  function finalizeTexture(canvas, tiled) {
    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    // Tiled surfaces get trilinear mipmaps + anisotropic filtering so grazing roads stay crisp
    tex.minFilter = tiled ? THREE.LinearMipmapLinearFilter : THREE.NearestFilter;
    tex.generateMipmaps = !!tiled;
    if (tiled) {
      tex.wrapS = THREE.RepeatWrapping;
      tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = Math.min(8, maxAnisotropy);
    } else {
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
    }
    tex.needsUpdate = true;
    return tex;
  }

  function addPixelGrain(ctx, w, h, rng, amount, alpha) {
    const imgData = ctx.getImageData(0, 0, w, h);
    const data = imgData.data;
    const thresh = amount * 0.25;
    const invAmt = amount > 0 ? (alpha / amount) : 0;
    let idx = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const n = (rng() - 0.5) * 2 * amount;
        if (n > thresh || n < -thresh) {
          const a = (n > 0 ? n : -n) * invAmt;
          const invA = 1 - a;
          if (n > 0) {
            const add = 255 * a;
            data[idx] = clamp255(data[idx] * invA + add);
            data[idx + 1] = clamp255(data[idx + 1] * invA + add);
            data[idx + 2] = clamp255(data[idx + 2] * invA + add);
          } else {
            data[idx] = clamp255(data[idx] * invA);
            data[idx + 1] = clamp255(data[idx + 1] * invA);
            data[idx + 2] = clamp255(data[idx + 2] * invA);
          }
        }
        idx += 4;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  /**
   * Sets up the PSX WebGLRenderer, Scene, Camera, Lighting, and Linear Fog.
   */
  function setupRenderer(canvas) {
    const renderer = new THREE.WebGLRenderer({
      canvas: canvas,
      antialias: false,
      powerPreference: 'high-performance'
    });
    if (renderer.capabilities && typeof renderer.capabilities.getMaxAnisotropy === 'function') {
      setMaxAnisotropy(renderer.capabilities.getMaxAnisotropy());
    }
    renderer.setPixelRatio(1);
    renderer.setSize(DEFAULT_WIDTH, DEFAULT_HEIGHT, false);
    renderer.shadowMap.enabled = true;
    installShadowSubset(renderer);
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    if (canvas && canvas.style) {
      canvas.style.imageRendering = 'pixelated';
      canvas.style.width = '100%';
      canvas.style.height = '100%';
      canvas.style.display = 'block';
    }

    const scene = new THREE.Scene();
    scene.background = new THREE.Color(PALETTE.skyFog);
    scene.fog = new THREE.Fog(PALETTE.skyFog, 260, 680);
    scene.userData.baseFogNear = 260;
    scene.userData.baseFogFar = 680;
    scene.userData.fogScale = 680 / 195;
    scene.userData.sunOffset = { x: 78, y: 180, z: 52 };

    const camera = new THREE.PerspectiveCamera(58, DEFAULT_WIDTH / DEFAULT_HEIGHT, 0.35, 750);
    camera.position.set(0, 5.5, 72);

    // PROP-21 / PROP-26 / PROP-27: 2-Cascade Directional Shadow Maps with fixed 260 m solar standoff & >=18 deg clamp
    const CSM_NEAR_HALF = 40;
    const CSM_FAR_HALF = 140;
    const CSM_FWD_BIAS = 0.55;
    const SUN_DIST = 260.0;
    const MIN_SHADOW_ELEV_RAD = (18.0 * Math.PI) / 180.0;

    const sunLight = new THREE.DirectionalLight(PALETTE.sunKey, 0.98);
    sunLight.position.set(100, 231, 67);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.width = 1024;
    sunLight.shadow.mapSize.height = 1024;
    sunLight.shadow.bias = -0.00055;
    sunLight.shadow.normalBias = 0.032;
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 640;
    sunLight.shadow.camera.left = -CSM_NEAR_HALF;
    sunLight.shadow.camera.right = CSM_NEAR_HALF;
    sunLight.shadow.camera.top = CSM_NEAR_HALF;
    sunLight.shadow.camera.bottom = -CSM_NEAR_HALF;
    sunLight.shadow.camera.updateProjectionMatrix();
    scene.add(sunLight);
    scene.add(sunLight.target);

    // Cascade 1 shadow-only directional light (intensity 0 so it never double-lights; sampled in shader for 45-240 m)
    const sunLightFar = new THREE.DirectionalLight(PALETTE.sunKey, 0.0);
    sunLightFar.position.set(145, 335, 97);
    sunLightFar.castShadow = true;
    sunLightFar.shadow.mapSize.width = 1024;
    sunLightFar.shadow.mapSize.height = 1024;
    sunLightFar.shadow.bias = -0.0010;
    sunLightFar.shadow.normalBias = 0.075;
    sunLightFar.shadow.camera.near = 10;
    sunLightFar.shadow.camera.far = 840;
    sunLightFar.shadow.camera.left = -CSM_FAR_HALF;
    sunLightFar.shadow.camera.right = CSM_FAR_HALF;
    sunLightFar.shadow.camera.top = CSM_FAR_HALF;
    sunLightFar.shadow.camera.bottom = -CSM_FAR_HALF;
    sunLightFar.shadow.camera.updateProjectionMatrix();
    sunLightFar.shadow.autoUpdate = false;
    sunLightFar.shadow.needsUpdate = true;
    let farCascadeTick = 0;
    scene.add(sunLightFar);
    scene.add(sunLightFar.target);
    scene.userData.shadowFocus = { x: 0, z: 0, radius: CSM_FAR_HALF, maxShadowThrow: 60 };
    scene.userData.sunShadowDist = SUN_DIST;
    scene.userData.sunShadowElevDeg = 60;
    scene.userData.sunShadowFade = 1.0;

    // Cool sky / warm earth hemisphere bounce (balanced to avoid blown-out facades)
    const hemiLight = new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 0.56);
    scene.add(hemiLight);

    // Subtle cool counter-fill so dark undersides remain readable in 5-bit color
    const rimLight = new THREE.DirectionalLight(PALETTE.rimFill, 0.20);
    rimLight.position.set(-68, 44, -82);
    scene.add(rimLight);

    // A37 / P69: Origin-centered light-space texel snapping with <= 1 updateMatrixWorld(true) per cascade (2/frame total)
    function snapCascade(light, bx, by, bz, ox, oy, oz) {
      const sc = light.shadow.camera;
      // Pure light-rotation orthonormal basis centered at origin (0, 0, 0)
      _snapLightFwd.set(-ox, -oy, -oz).normalize();
      const refUp = Math.abs(_snapLightFwd.y) > 0.999 ? _snapWorldUpAlt : _snapWorldUp;
      _snapLightRight.crossVectors(_snapLightFwd, refUp).normalize();
      _snapLightUp.crossVectors(_snapLightRight, _snapLightFwd).normalize();

      // Project world focus (bx, by, bz) onto origin-centered light Right / Up / Forward axes
      const lx = bx * _snapLightRight.x + by * _snapLightRight.y + bz * _snapLightRight.z;
      const ly = bx * _snapLightUp.x + by * _snapLightUp.y + bz * _snapLightUp.z;
      const lz = bx * _snapLightFwd.x + by * _snapLightFwd.y + bz * _snapLightFwd.z;

      const texelX = (sc.right - sc.left) / Math.max(1, light.shadow.mapSize.width);
      const texelY = (sc.top - sc.bottom) / Math.max(1, light.shadow.mapSize.height);
      const sx = Math.round(lx / texelX) * texelX;
      const sy = Math.round(ly / texelY) * texelY;

      // Reproject snapped light-space coordinates back to world space
      const wx = _snapLightRight.x * sx + _snapLightUp.x * sy + _snapLightFwd.x * lz;
      const wy = _snapLightRight.y * sx + _snapLightUp.y * sy + _snapLightFwd.y * lz;
      const wz = _snapLightRight.z * sx + _snapLightUp.z * sy + _snapLightFwd.z * lz;

      light.target.position.set(wx, wy, wz);
      light.target.updateMatrix();
      light.target.matrixWorld.copy(light.target.matrix);
      light.position.set(wx + ox, wy + oy, wz + oz);
      light.updateMatrixWorld(true);
    }

    function updateSunShadow(focusX, focusY, focusZ, fwdX, fwdZ) {
      const off = scene.userData.sunOffset;
      const rawOx = off ? off.x : 78;
      const rawOy = off ? off.y : 180;
      const rawOz = off ? off.z : 52;
      const fx = focusX || 0, fy = focusY || 0, fz = focusZ || 0;

      // A38 / P71: Keep visual sun direction at true unclamped preset elevation (e.g. 12.8 deg at sunset)
      const rawLen = Math.hypot(rawOx, rawOy, rawOz) || 1.0;
      sharedSunDir.set(rawOx / rawLen, rawOy / rawLen, rawOz / rawLen);
      const rawHoriz = hypot2(rawOx, rawOz);
      const rawElev = Math.atan2(rawOy, Math.max(1e-4, rawHoriz));
      scene.userData.visualSunDir = sharedSunDir;
      scene.userData.sunVisualElevDeg = (rawElev * 180.0) / Math.PI;

      // Clamp ONLY the directional shadow camera's elevation to >= 18 deg with smooth horizon fade
      const shadowElev = Math.max(MIN_SHADOW_ELEV_RAD, rawElev);
      const cosE = Math.cos(shadowElev);
      const sinE = Math.sin(shadowElev);
      const azX = rawHoriz > 1e-4 ? (rawOx / rawHoriz) : 0.832;
      const azZ = rawHoriz > 1e-4 ? (rawOz / rawHoriz) : 0.555;
      const ox = azX * cosE * SUN_DIST;
      const oy = sinE * SUN_DIST;
      const oz = azZ * cosE * SUN_DIST;

      scene.userData.sunShadowDist = SUN_DIST;
      scene.userData.sunShadowElevDeg = (shadowElev * 180.0) / Math.PI;
      const tFade = Math.max(0.0, Math.min(1.0, (rawElev - 0.07) / (MIN_SHADOW_ELEV_RAD - 0.07)));
      const twilightFade = tFade * tFade * (3.0 - 2.0 * tFade);
      scene.userData.sunShadowFade = twilightFade;
      sharedShadowFade.value = twilightFade;

      // PROP-27: Adaptive normalBias proportional to texel size & solar elevation angle
      const texel0 = (2.0 * CSM_NEAR_HALF) / Math.max(1, sunLight.shadow.mapSize.width);
      const texel1 = (2.0 * CSM_FAR_HALF) / Math.max(1, sunLightFar.shadow.mapSize.width);
      sunLight.shadow.normalBias = texel0 * (0.28 + 0.16 * (1.0 - sinE));
      sunLightFar.shadow.normalBias = texel1 * (0.26 + 0.14 * (1.0 - sinE));

      // PROP-22: Derive camera horizontal forward direction for +0.55 * halfExtent forward bias
      let dirX = fwdX, dirZ = fwdZ;
      if (typeof dirX !== 'number' || typeof dirZ !== 'number') {
        camera.getWorldDirection(_snapCamFwd);
        dirX = _snapCamFwd.x;
        dirZ = _snapCamFwd.z;
      }
      const dl = hypot2(dirX, dirZ);
      if (dl > 1e-4) { dirX /= dl; dirZ /= dl; }
      else { dirX = 0; dirZ = -1; }

      // Cascade 0 (near: 0-55 m, crisp vehicles/NPCs/furniture)
      const bias0 = CSM_FWD_BIAS * CSM_NEAR_HALF;
      snapCascade(sunLight, fx + dirX * bias0, fy, fz + dirZ * bias0, ox, oy, oz);

      // Cascade 1 (far: 45-240 m, buildings/trees/overpasses)
      // The far map covers 280 m with 1024 texels, so redrawing it every other frame is invisible but
      // saves a whole extra pass over every shadow caster. The light only moves on frames where its map
      // is redrawn, so the map and the matrix used to sample it always match.
      const bias1 = CSM_FWD_BIAS * CSM_FAR_HALF;
      const c1x = fx + dirX * bias1;
      const c1z = fz + dirZ * bias1;
      farCascadeTick++;
      if ((farCascadeTick & 1) === 0 || farCascadeTick < 4) {
        snapCascade(sunLightFar, c1x, fy, c1z, ox * 1.45, oy * 1.45, oz * 1.45);
        sunLightFar.shadow.needsUpdate = true;
      }

      const sf = scene.userData.shadowFocus;
      if (sf) {
        sf.x = c1x;
        sf.z = c1z;
        sf.radius = CSM_FAR_HALF;
        const sunH = Math.max(20, Math.abs(oy));
        const sunHoriz = hypot2(ox, oz);
        sf.maxShadowThrow = Math.min(96, Math.max(40, (sunHoriz / sunH) * 45 + 24));
      }
    }

    function setResolution(w, h) {
      const rw = Math.max(160, Math.round(w || DEFAULT_WIDTH));
      const rh = Math.max(120, Math.round(h || DEFAULT_HEIGHT));
      if (canvas) {
        canvas.width = rw;
        canvas.height = rh;
      }
      renderer.setPixelRatio(1);
      renderer.setSize(rw, rh, false);
      camera.aspect = rw / rh;
      camera.updateProjectionMatrix();
      // A38 / P70: 1.0 real pixel snap (rw * 1.0, rh * 1.0) instead of exaggerated 2px jitter
      sharedSnapRes.set(Math.max(160, Math.round(rw * 1.0)), Math.max(120, Math.round(rh * 1.0)));
    }

    function syncViewportAspect(vw, vh, targetH = DEFAULT_HEIGHT) {
      const th = Math.max(120, Math.round(targetH || DEFAULT_HEIGHT));
      const w = Math.max(320, Math.round(th * ((vw || DEFAULT_WIDTH) / Math.max(1, vh || DEFAULT_HEIGHT))));
      setResolution(w, th);
      return { width: w, height: th };
    }

    return {
      renderer: renderer,
      scene: scene,
      camera: camera,
      lights: { sun: sunLight, sunFar: sunLightFar, hemi: hemiLight, rim: rimLight },
      setResolution: setResolution,
      syncViewportAspect: syncViewportAspect,
      updateSunShadow: updateSunShadow,
      updateShadowFocus: updateSunShadow,
      setViewDistance: function (far, fogNear, fogFar) { applyViewDistance(camera, scene, far, fogNear, fogFar); }
    };
  }

  // Far plane and clear-weather fog for the current map. Weather and time of day scale their
  // fog by scene.userData.fogScale, so presets tuned for the 195 m maps still read the same.
  function applyViewDistance(camera, scene, far, fogNear, fogFar) {
    camera.far = far;
    camera.updateProjectionMatrix();
    if (scene.fog) { scene.fog.near = fogNear; scene.fog.far = fogFar; }
    scene.userData.baseFogNear = fogNear;
    scene.userData.baseFogFar = fogFar;
    scene.userData.fogScale = fogFar / 195;
  }

  /**
   * Generates all procedural Canvas2D PSX textures (64x64 / 128x128, NearestFilter).
   */
  function createTextureFactory() {
    const textures = {};

    // Seamless periodic 2D hash & smoothstep value noise for zero-seam tiling PSX textures
    function fbmTile(u, v, baseFreq, octaves, seed) {
      let sum = 0;
      let amp = 0.5;
      let norm = 0;
      let freq = baseFreq;
      for (let o = 0; o < octaves; o++) {
        sum += tileNoise2D(u, v, freq, seed + o * 97) * amp;
        norm += amp;
        amp *= 0.5;
        freq *= 2;
      }
      return sum / norm;
    }

    function setPx(data, w, h, x, y, r, g, b, a) {
      const wx = ((x % w) + w) % w;
      const wy = ((y % h) + h) % h;
      const idx = (wy * w + wx) * 4;
      if (a >= 1) {
        data[idx] = clamp255(r);
        data[idx + 1] = clamp255(g);
        data[idx + 2] = clamp255(b);
        data[idx + 3] = 255;
      } else {
        const inv = 1 - a;
        data[idx] = clamp255(data[idx] * inv + r * a);
        data[idx + 1] = clamp255(data[idx + 1] * inv + g * a);
        data[idx + 2] = clamp255(data[idx + 2] * inv + b * a);
        data[idx + 3] = 255;
      }
    }

    // 1. gridConcrete (256x256) - Weathered grid-pattern concrete slabs with micro-relief, joints, tire scrubs & crosshairs
    (function () {
      const W = 256, H = 256;
      const { canvas, ctx } = makeCanvas(W, H);
      const rng = createRng(1001);
      const img = ctx.createImageData(W, H);
      const data = img.data;

      // Per-slab tonal offsets (4x4 slabs of 64px)
      const slabTone = new Float32Array(16);
      for (let i = 0; i < 16; i++) slabTone[i] = (rng() - 0.5) * 14;

      const hField = new Float32Array(W * H);
      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const n = fbmTile(u, v, 8, 4, 111) * 0.72 + hash2(x, y, 123) * 0.28;
          hField[y * W + x] = n;
        }
      }

      for (let y = 0; y < H; y++) {
        const v = y / H;
        const sy = (y >> 6) & 3;
        const ly = y & 63;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const sx = (x >> 6) & 3;
          const lx = x & 63;
          const h = hField[y * W + x];
          const hx = hField[y * W + ((x + 1) & 255)];
          const hy = hField[((y + 1) & 255) * W + x];
          const bump = ((h - hx) + (h - hy)) * 22;

          // Moisture & grime patches
          const stain = fbmTile(u, v, 4, 3, 149);
          const stainDelta = stain < 0.36 ? -(0.36 - stain) * 46 : (stain > 0.68 ? (stain - 0.68) * 24 : 0);

          // Grime collecting softly near slab expansion joints
          const edgeDist = Math.min(lx, 63 - lx, ly, 63 - ly);
          const jointGrime = edgeDist < 7 ? -(7 - edgeDist) * 2.1 : 0;

          const tone = slabTone[sy * 4 + sx];
          const base = 144 + tone + (h - 0.5) * 24 + bump + stainDelta + jointGrime;
          let r = base + 1;
          let g = base + 3;
          let b = base - 2;

          // Crisp recessed expansion joints (2px groove + 1px sunlit bevel)
          if (lx === 0 || ly === 0 || lx === 1 || ly === 1) {
            r = 74 + (h - 0.5) * 14;
            g = 77 + (h - 0.5) * 14;
            b = 73 + (h - 0.5) * 14;
          } else if (lx === 2 || ly === 2) {
            r += 16; g += 16; b += 14;
          }

          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r);
          data[idx + 1] = clamp255(g);
          data[idx + 2] = clamp255(b);
          data[idx + 3] = 255;
        }
      }

      // Subtle hairline corner shrinkage cracks
      for (let c = 0; c < 6; c++) {
        let cx = ((rng() * 4) | 0) * 64 + 3;
        let cy = ((rng() * 4) | 0) * 64 + 3;
        const dx = rng() > 0.5 ? 1 : -1;
        const dy = rng() > 0.5 ? 1 : -1;
        const len = 10 + ((rng() * 14) | 0);
        for (let s = 0; s < len; s++) {
          setPx(data, W, H, cx, cy, 66, 68, 64, 0.55);
          cx += dx + (rng() > 0.72 ? (rng() > 0.5 ? 1 : -1) : 0);
          cy += dy + (rng() > 0.72 ? (rng() > 0.5 ? 1 : -1) : 0);
        }
      }

      // Faint tire scrub streaks across slabs
      for (let t = 0; t < 4; t++) {
        const tx0 = (rng() * W) | 0;
        const ty0 = (rng() * H) | 0;
        const len = 26 + ((rng() * 34) | 0);
        for (let s = 0; s < len; s++) {
          const a = 0.14 * Math.sin((s / len) * Math.PI);
          setPx(data, W, H, tx0 + (s >> 1), ty0 + s, 46, 48, 46, a);
          setPx(data, W, H, tx0 + (s >> 1) + 1, ty0 + s, 46, 48, 46, a * 0.7);
        }
      }

      ctx.putImageData(img, 0, 0);

      // Grid calibration crosshairs at major intersections
      ctx.fillStyle = '#d8cc9c';
      ctx.fillRect(122, 127, 13, 2);
      ctx.fillRect(127, 122, 2, 13);
      ctx.fillStyle = 'rgba(216,204,156,0.45)';
      ctx.fillRect(60, 63, 9, 1);
      ctx.fillRect(64, 59, 1, 9);
      ctx.fillRect(188, 191, 9, 1);
      ctx.fillRect(192, 187, 1, 9);

      textures.gridConcrete = finalizeTexture(canvas, true);
    })();

    // 2. asphalt (256x256) - High-detail weathered asphalt with mineral aggregate, alligator cracks, tire polish & lane markings
    (function () {
      const W = 256, H = 256;
      const { canvas, ctx } = makeCanvas(W, H);
      const rng = createRng(2002);
      const img = ctx.createImageData(W, H);
      const data = img.data;

      const hField = new Float32Array(W * H);
      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const coarse = fbmTile(u, v, 8, 3, 211);
          const grain = hash2(x, y, 227);
          hField[y * W + x] = coarse * 0.55 + grain * 0.45;
        }
      }

      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const h = hField[y * W + x];
          const hx = hField[y * W + ((x + 1) & 255)];
          const hy = hField[((y + 1) & 255) * W + x];
          const bump = ((h - hx) + (h - hy)) * 28;

          // Soft weathered tire-polish wheel tracks (Gaussian falloff, no boxy edges)
          const dL = (u - 0.26) / 0.11;
          const dR = (u - 0.74) / 0.11;
          const wear = Math.exp(-dL * dL) + Math.exp(-dR * dR);

          // Oil / tar mottling
          const oil = fbmTile(u, v, 4, 3, 251);
          const oilDark = oil < 0.34 ? -(0.34 - oil) * 38 : 0;

          // Fine granite/quartz mineral aggregate flecks
          const fleck = hash2(x, y, 277);
          let agg = 0;
          if (fleck > 0.89) agg = 24;
          else if (fleck > 0.78) agg = 11;
          else if (fleck < 0.14) agg = -16;

          const base = 60 + (h - 0.5) * 18 + bump - wear * 11 + oilDark + agg;
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(base - 1);
          data[idx + 1] = clamp255(base + 1);
          data[idx + 2] = clamp255(base + 4);
          data[idx + 3] = 255;
        }
      }

      // Branching alligator tar cracks with dark sealer + bright aggregate edge
      for (let c = 0; c < 4; c++) {
        let cx = (rng() * W) | 0;
        let cy = (rng() * H) | 0;
        const steps = 42 + ((rng() * 44) | 0);
        let dirX = rng() > 0.5 ? 1 : -1;
        for (let s = 0; s < steps; s++) {
          setPx(data, W, H, cx, cy, 24, 26, 30, 0.82);
          setPx(data, W, H, cx + 1, cy, 86, 89, 94, 0.28);
          if (rng() > 0.88) {
            // Short branch crack
            let bx = cx, by = cy;
            const bDir = -dirX;
            for (let b = 0; b < 12; b++) {
              bx += bDir;
              by += (rng() > 0.4 ? 1 : 0);
              setPx(data, W, H, bx, by, 26, 28, 32, 0.65);
            }
          }
          cy += 1;
          if (rng() > 0.62) cx += dirX;
          if (rng() > 0.90) dirX = -dirX;
        }
      }

      // Weathered dashed yellow center lane markings (with aggregate wear-through)
      for (let y = 0; y < H; y++) {
        const inDash = (y >= 12 && y < 98) || (y >= 140 && y < 226);
        if (inDash) {
          for (let x = 124; x < 132; x++) {
            const wearN = fbmTile(x / W, y / H, 16, 2, 293);
            if (wearN > 0.27) {
              const alpha = clamp255((wearN - 0.22) * 320) / 255;
              setPx(data, W, H, x, y, 214, 190, 108, Math.min(0.92, alpha));
            }
          }
        }
        // Subtle weathered white shoulder edge lines
        for (let x = 6; x < 10; x++) {
          if (hash2(x, y, 307) > 0.18) setPx(data, W, H, x, y, 212, 214, 208, 0.55);
        }
        for (let x = 246; x < 250; x++) {
          if (hash2(x, y, 311) > 0.18) setPx(data, W, H, x, y, 212, 214, 208, 0.55);
        }
      }

      ctx.putImageData(img, 0, 0);
      textures.asphalt = finalizeTexture(canvas, true);
    })();

    // 3. dirt (256x256) - High-craft seamless rally dirt & gravel with multi-octave soil relief, sinuous wheel ruts, 3D pebbles & scrub
    (function () {
      const W = 256, H = 256;
      const { canvas, ctx } = makeCanvas(W, H);
      const rng = createRng(3003);
      const img = ctx.createImageData(W, H);
      const data = img.data;

      const hField = new Float32Array(W * H);
      const rutMask = new Float32Array(W * H);
      const bermMask = new Float32Array(W * H);

      for (let y = 0; y < H; y++) {
        const v = y / H;
        const vRad = v * Math.PI * 2;
        // Organic gently meandering tire rut centers (seamless across v=0..1)
        const meander = Math.sin(vRad) * 0.024 + Math.sin(vRad * 2 + 1.1) * 0.011;
        const rutCenter1 = 0.28 + meander;
        const rutCenter2 = 0.72 + meander * 0.85;

        for (let x = 0; x < W; x++) {
          const u = x / W;
          const warp = (fbmTile(u, v, 4, 2, 317) - 0.5) * 0.045;
          const uw = u + warp;

          // Distance to each wheel rut (periodic)
          const d1 = Math.abs(uw - rutCenter1);
          const d2 = Math.abs(uw - rutCenter2);
          const dMin = Math.min(d1, d2);

          // Recessed wheel trough + pushed-up gravelly shoulder berm
          const rut = Math.exp(-Math.pow(dMin / 0.068, 2));
          const berm = Math.exp(-Math.pow((dMin - 0.095) / 0.036, 2));
          rutMask[y * W + x] = rut;
          bermMask[y * W + x] = berm;

          // Multi-octave organic earth strata + fine gravel grit
          const macro = fbmTile(u, v, 4, 4, 331);
          const mid = fbmTile(u, v, 12, 3, 353);
          const grit = hash2(x, y, 379);

          // Faint diagonal tire-tread chevron imprints inside the soft ruts
          const chevron = Math.sin((v * 28 + Math.abs(dMin) * 42) * Math.PI * 2) * 0.5 + 0.5;
          const treadCut = rut * chevron * 0.07;

          hField[y * W + x] = macro * 0.48 + mid * 0.30 + grit * 0.22 - rut * 0.26 + berm * 0.14 - treadCut;
        }
      }

      // Render multi-stop natural earth palette with directional micro-bump relief
      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const i = y * W + x;
          const h = hField[i];
          const hx = hField[y * W + ((x + 1) & 255)];
          const hy = hField[((y + 1) & 255) * W + x];
          const hx2 = hField[y * W + ((x - 1) & 255)];
          const hy2 = hField[((y - 1) & 255) * W + x];

          // Directional sunlight from top-left for authentic PSX ground relief
          const slope = ((hx2 - hx) + (hy2 - hy)) * 0.5;
          const shade = slope * 78;

          const rut = rutMask[i];
          const berm = bermMask[i];
          const dustNoise = fbmTile(u, v, 6, 3, 389);

          // Blend 4 soil tones by height: damp clay -> red terracotta -> warm ochre loam -> sandy gravel
          const t = Math.max(0, Math.min(1, (h - 0.16) / 0.68));
          let r, g, b;
          if (t < 0.35) {
            const k = t / 0.35;
            r = 76 + (122 - 76) * k;
            g = 50 + (78 - 50) * k;
            b = 32 + (50 - 32) * k;
          } else if (t < 0.72) {
            const k = (t - 0.35) / 0.37;
            r = 122 + (156 - 122) * k;
            g = 78 + (112 - 78) * k;
            b = 50 + (74 - 50) * k;
          } else {
            const k = (t - 0.72) / 0.28;
            r = 156 + (188 - 156) * k;
            g = 112 + (148 - 112) * k;
            b = 74 + (104 - 74) * k;
          }

          // Compacted darker moist soil inside ruts, sun-bleached dusty gravel on berms
          r = r * (1 - rut * 0.16) + berm * 14 + (dustNoise - 0.5) * 14 + shade;
          g = g * (1 - rut * 0.18) + berm * 12 + (dustNoise - 0.5) * 11 + shade * 0.85;
          b = b * (1 - rut * 0.18) + berm * 9 + (dustNoise - 0.5) * 8 + shade * 0.68;

          const idx = i * 4;
          data[idx] = clamp255(r);
          data[idx + 1] = clamp255(g);
          data[idx + 2] = clamp255(b);
          data[idx + 3] = 255;
        }
      }

      // 3D-shaded gravel pebbles & stones (highlight top-left, warm body, cast shadow bottom-right)
      for (let p = 0; p < 280; p++) {
        const px = (rng() * W) | 0;
        const py = (rng() * H) | 0;
        const big = rng() > 0.72;
        const pw = big ? (2 + ((rng() * 3) | 0)) : (1 + ((rng() * 2) | 0));
        const ph = big ? (2 + ((rng() * 2) | 0)) : 1;
        const stoneTone = 128 + ((rng() * 58) | 0);
        const sr = stoneTone + 10;
        const sg = stoneTone - 4;
        const sb = stoneTone - 24;

        // Cast shadow underneath bottom-right
        for (let dy = 0; dy < ph; dy++) {
          for (let dx = 0; dx < pw; dx++) {
            setPx(data, W, H, px + dx + 1, py + dy + 1, 42, 27, 17, 0.52);
          }
        }
        // Stone body + top-left highlight
        for (let dy = 0; dy < ph; dy++) {
          for (let dx = 0; dx < pw; dx++) {
            const hi = (dx === 0 && dy === 0) ? 26 : 0;
            setPx(data, W, H, px + dx, py + dy, sr + hi, sg + hi * 0.85, sb + hi * 0.7, 0.92);
          }
        }
      }

      // Sparse dry grass / scrub tufts along outer dusty edges & median strip
      for (let gIdx = 0; gIdx < 54; gIdx++) {
        const band = rng();
        const gx = band < 0.35
          ? ((rng() * 28) | 0)
          : (band < 0.70 ? (228 + ((rng() * 28) | 0)) : (114 + ((rng() * 28) | 0)));
        const gy = (rng() * H) | 0;
        const blades = 3 + ((rng() * 4) | 0);
        for (let b = 0; b < blades; b++) {
          const bx = gx + ((rng() * 5) | 0) - 2;
          const by = gy + ((rng() * 4) | 0) - 2;
          const dry = rng() > 0.42;
          const gr = dry ? 142 : 94;
          const gg = dry ? 132 : 104;
          const gb = dry ? 74 : 52;
          setPx(data, W, H, bx, by + 1, 46, 32, 20, 0.45);
          setPx(data, W, H, bx, by, gr, gg, gb, 0.82);
          setPx(data, W, H, bx + (rng() > 0.5 ? 1 : -1), by - 1, gr + 16, gg + 14, gb + 6, 0.72);
        }
      }

      ctx.putImageData(img, 0, 0);
      textures.dirt = finalizeTexture(canvas, true);
    })();

    // 4. hazard (128x128) - Weathered yellow/black diagonal crash-barrier stripes with paint chips & tire scrubs
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const rng = createRng(4004);
      const img = ctx.createImageData(W, H);
      const data = img.data;
      for (let y = 0; y < H; y++) {
        const v = y / H;
        const lowerGrime = v > 0.72 ? Math.pow((v - 0.72) / 0.28, 1.35) * 0.48 : 0;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const n = fbmTile(u, v, 8, 3, 4019);
          const grain = (hash2(x, y, 4049) - 0.5) * 14;
          const phase = ((x + y) & 31);
          const isBlack = phase < 16;
          // Chipped concrete showing through worn paint edges
          const edgeWear = (phase === 0 || phase === 15 || phase === 16 || phase === 31) && n > 0.56;
          let r, g, b;
          if (edgeWear || n > 0.78) {
            const c = 148 + grain;
            r = c; g = c - 2; b = c - 6;
          } else if (isBlack) {
            r = 28 + grain * 0.6 + (n - 0.5) * 12;
            g = 30 + grain * 0.6 + (n - 0.5) * 12;
            b = 34 + grain * 0.6 + (n - 0.5) * 12;
          } else {
            const mod = (n - 0.5) * 22;
            r = 222 + mod + grain;
            g = 176 + mod * 0.8 + grain;
            b = 30 + mod * 0.3 + grain * 0.5;
          }
          // Top bevel highlight & horizontal panel seam
          if (y === 0 || y === 1) { r += 18; g += 18; b += 14; }
          else if (y === 64) { r *= 0.65; g *= 0.65; b *= 0.65; }
          if (lowerGrime > 0) {
            r = r * (1 - lowerGrime) + 46 * lowerGrime;
            g = g * (1 - lowerGrime) + 42 * lowerGrime;
            b = b * (1 - lowerGrime) + 36 * lowerGrime;
          }
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r); data[idx + 1] = clamp255(g); data[idx + 2] = clamp255(b); data[idx + 3] = 255;
        }
      }
      // Diagonal rubber tire scuff marks
      for (let i = 0; i < 14; i++) {
        const sx = (rng() * W) | 0, sy = 40 + ((rng() * 76) | 0), len = 10 + ((rng() * 20) | 0);
        for (let s = 0; s < len; s++) {
          const a = 0.45 * Math.sin((s / len) * Math.PI);
          setPx(data, W, H, sx + s, sy + (s >> 3), 24, 24, 26, a);
          setPx(data, W, H, sx + s, sy + (s >> 3) + 1, 32, 32, 34, a * 0.7);
        }
      }
      ctx.putImageData(img, 0, 0);
      textures.hazard = finalizeTexture(canvas, true);
    })();

    // 5. metalBody (128x128) - Neutral metallic-flake car panel base with crisp shutline, horizon reflection & rocker grime
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const img = ctx.createImageData(W, H);
      const data = img.data;

      for (let y = 0; y < H; y++) {
        const v = y / H;
        // Studio horizon reflection band across upper body + rocker-panel darkening at bottom
        const topGlow = v < 0.34 ? (1.0 - v / 0.34) * 18 : 0;
        const midBand = Math.exp(-Math.pow((v - 0.44) / 0.09, 2)) * -12;
        const lowerGrime = v > 0.74 ? Math.pow((v - 0.74) / 0.26, 1.4) * -36 : 0;

        for (let x = 0; x < W; x++) {
          const u = x / W;
          const flake = (hash2(x, y, 509) - 0.5) * 9;
          const subtle = (fbmTile(u, v, 4, 2, 521) - 0.5) * 8;
          const dirtSplatter = v > 0.78 ? (fbmTile(u, v, 12, 2, 541) - 0.5) * 18 : 0;

          let base = 213 + topGlow + midBand + lowerGrime + flake + subtle + dirtSplatter;
          let r = base;
          let g = base + 2;
          let b = base + 5;

          // Crisp recessed panel shutlines with subtle specular lip
          if (y === 63 || x === 63) {
            r *= 0.48; g *= 0.48; b *= 0.50;
          } else if (y === 64 || x === 64) {
            r += 16; g += 16; b += 18;
          }
          // Subtle rubber side-trim molding along beltline
          if (y >= 92 && y <= 95) {
            r = 86 + flake; g = 88 + flake; b = 92 + flake;
          } else if (y === 91) {
            r += 12; g += 12; b += 12;
          }

          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r);
          data[idx + 1] = clamp255(g);
          data[idx + 2] = clamp255(b);
          data[idx + 3] = 255;
        }
      }

      ctx.putImageData(img, 0, 0);
      textures.metalBody = finalizeTexture(canvas, true);
    })();

    // 6. engineMetal (128x128) - Cast aluminum engine block with bevelled cooling ribs, hex bolts & oil seepage
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const img = ctx.createImageData(W, H);
      const data = img.data;
      for (let y = 0; y < H; y++) {
        const v = y / H;
        const rib = y % 12;
        const ribShade = rib < 2 ? 32 : rib < 5 ? 14 : rib < 7 ? -26 : rib < 9 ? -14 : 0;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const cast = (fbmTile(u, v, 10, 3, 6011) - 0.5) * 20;
          const grain = (hash2(x, y, 6037) - 0.5) * 14;
          const oil = fbmTile(u, v, 5, 3, 6073);
          const inWeb = (x >= 26 && x <= 35) || (x >= 92 && x <= 101);
          let base = (inWeb ? 94 : 114 + ribShade) + cast + grain;
          if (x === 26 || x === 92) base += 18;
          if (x === 35 || x === 101) base -= 24;
          let r = base, g = base + 3, b = base + 7;
          if (oil > 0.58) {
            const ok = Math.min(0.62, (oil - 0.58) * 2.4);
            r = r * (1 - ok) + 34 * ok;
            g = g * (1 - ok) + 28 * ok;
            b = b * (1 - ok) + 22 * ok;
          }
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r); data[idx + 1] = clamp255(g); data[idx + 2] = clamp255(b); data[idx + 3] = 255;
        }
      }
      // Machined hex bolt bosses along casting webs
      for (const bx of [30, 96]) {
        for (let by = 12; by < H; by += 32) {
          for (let dy = -3; dy <= 3; dy++) {
            for (let dx = -3; dx <= 3; dx++) {
              if (Math.abs(dx) + Math.abs(dy) > 4) continue;
              const hi = (dx + dy < 0) ? 210 : (dx + dy > 1 ? 48 : 158);
              setPx(data, W, H, bx + dx, by + dy, hi, hi + 4, hi + 8, 0.95);
            }
          }
        }
      }
      ctx.putImageData(img, 0, 0);
      textures.engineMetal = finalizeTexture(canvas, true);
    })();

    // 7. radiatorFin (128x128) - Louvered metal radiator honeycomb with coolant tubes, dust & subtle fin dings
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const img = ctx.createImageData(W, H);
      const data = img.data;
      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const tubeX = x & 15;
          const isTube = tubeX < 3;
          const finPhase = (y + ((x & 3) < 2 ? 0 : 1)) & 3;
          const dust = fbmTile(u, v, 6, 3, 7019);
          const grain = (hash2(x, y, 7043) - 0.5) * 10;
          let r, g, b;
          if (y < 6 || y >= H - 6) {
            const bv = (y === 0 || y === H - 6) ? 24 : (y === 5 || y === H - 1) ? -22 : 0;
            r = 88 + bv + grain; g = 93 + bv + grain; b = 100 + bv + grain;
          } else if (isTube) {
            const hl = tubeX === 0 ? 22 : (tubeX === 2 ? -18 : 4);
            r = 74 + hl + grain; g = 80 + hl + grain; b = 88 + hl + grain;
          } else {
            const finLum = finPhase === 0 ? 64 : finPhase === 1 ? 44 : finPhase === 2 ? 22 : 34;
            r = finLum + grain; g = finLum + 4 + grain; b = finLum + 8 + grain;
          }
          if (dust > 0.62) {
            const dk = Math.min(0.42, (dust - 0.62) * 1.8);
            r = r * (1 - dk) + 132 * dk;
            g = g * (1 - dk) + 120 * dk;
            b = b * (1 - dk) + 98 * dk;
          }
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r); data[idx + 1] = clamp255(g); data[idx + 2] = clamp255(b); data[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      textures.radiatorFin = finalizeTexture(canvas, true);
    })();

    // 8. tireTread (128x128) - Sculpted chevron & block rubber tread with dust-filled sipes & micro-grain
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const img = ctx.createImageData(W, H);
      const data = img.data;
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < W; x++) {
          const grain = (hash2(x, y, 809) - 0.5) * 14;
          const inChannel = (x >= 32 && x <= 39) || (x >= 88 && x <= 95);
          const chevronY = (y + Math.abs(x - 64) * 0.45) % 16;
          const inSipe = chevronY < 3;
          let base = inChannel ? 20 : (inSipe ? 26 : 48);
          const dust = (inChannel || inSipe) ? (fbmTile(x / W, y / H, 8, 2, 821) * 18) : 0;
          const hi = (!inChannel && !inSipe && chevronY < 5) ? 9 : 0;
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(base + hi + grain + dust * 0.9);
          data[idx + 1] = clamp255(base + 2 + hi + grain + dust * 0.8);
          data[idx + 2] = clamp255(base + 4 + hi + grain + dust * 0.6);
          data[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      textures.tireTread = finalizeTexture(canvas, true);
    })();

    // 9. glass (128x128) - Automotive tinted windshield with smooth sky gradient, soft diagonal glare & bevelled rubber gasket
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const img = ctx.createImageData(W, H);
      const data = img.data;
      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const border = Math.min(x, y, W - 1 - x, H - 1 - y);
          const grain = (hash2(x, y, 9013) - 0.5) * 6;
          let r, g, b;
          if (border < 5) {
            const rim = border === 4 ? 14 : 0;
            r = 24 + rim + grain; g = 28 + rim + grain; b = 32 + rim + grain;
          } else {
            // Smooth sky-to-dashboard gradient reflection
            const sky = Math.max(0, 1.0 - v * 1.15);
            const horiz = Math.exp(-Math.pow((v - 0.42) / 0.14, 2));
            r = 40 + sky * 42 + horiz * 18 + grain;
            g = 60 + sky * 56 + horiz * 22 + grain;
            b = 76 + sky * 64 + horiz * 24 + grain;
            // Two soft diagonal environment glare bands
            const d1 = Math.abs((u - v * 0.72) - 0.12);
            const d2 = Math.abs((u - v * 0.72) - 0.30);
            const glare = Math.max(0, 1 - d1 / 0.09) * 0.36 + Math.max(0, 1 - d2 / 0.04) * 0.24;
            r += glare * 145; g += glare * 158; b += glare * 168;
          }
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r); data[idx + 1] = clamp255(g); data[idx + 2] = clamp255(b); data[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      textures.glass = finalizeTexture(canvas, false);
    })();

    // 10. rustChassis (128x128) - Seamless oxidized steel frame with fBm rust patches, weld beads & oil grime
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const img = ctx.createImageData(W, H);
      const data = img.data;
      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const rustN = fbmTile(u, v, 6, 4, 1031);
          const grain = (hash2(x, y, 1049) - 0.5) * 14;
          const isRail = y < 10 || y > 117;
          let r = (isRail ? 44 : 58) + grain;
          let g = (isRail ? 47 : 61) + grain;
          let b = (isRail ? 52 : 66) + grain;
          if (rustN > 0.54) {
            const rk = Math.min(1, (rustN - 0.54) * 3.2);
            r = r * (1 - rk) + (142 + grain) * rk;
            g = g * (1 - rk) + (68 + grain * 0.6) * rk;
            b = b * (1 - rk) + (34 + grain * 0.4) * rk;
          }
          // Machined weld seam along mid-rail
          if (y >= 61 && y <= 66) {
            const bead = ((x >> 2) & 1) ? 26 : -14;
            r += bead; g += bead; b += bead;
          }
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r);
          data[idx + 1] = clamp255(g);
          data[idx + 2] = clamp255(b);
          data[idx + 3] = 255;
        }
      }
      ctx.putImageData(img, 0, 0);
      textures.rustChassis = finalizeTexture(canvas, true);
    })();

    // 11. concreteBarrier (128x128) - Poured Jersey barrier concrete with formwork seams, rust drips & rubber tire scrubs
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const rng = createRng(1111);
      const img = ctx.createImageData(W, H);
      const data = img.data;

      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const mottle = fbmTile(u, v, 6, 3, 1123);
          const grain = (hash2(x, y, 1151) - 0.5) * 14;
          const lowerSplash = v > 0.68 ? Math.pow((v - 0.68) / 0.32, 1.3) * -28 : 0;

          let base = 154 + (mottle - 0.5) * 26 + grain + lowerSplash;
          let r = base + 1;
          let g = base + 2;
          let b = base - 3;

          // Vertical formwork panel seams
          if (x === 0 || x === 1 || x === 64) {
            r -= 38; g -= 38; b -= 36;
          } else if (x === 2 || x === 65) {
            r += 14; g += 14; b += 12;
          }
          // Faint horizontal poured lift line
          if (y === 44 || y === 88) {
            r -= 14; g -= 14; b -= 12;
          }

          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r);
          data[idx + 1] = clamp255(g);
          data[idx + 2] = clamp255(b);
          data[idx + 3] = 255;
        }
      }

      // Formwork tie-rod holes + realistic vertical rust/rainwater drip streaks below each hole
      const holes = [[30, 32], [94, 32], [30, 82], [94, 82]];
      for (let hIdx = 0; hIdx < holes.length; hIdx++) {
        const hx = holes[hIdx][0];
        const hy = holes[hIdx][1];
        for (let dy = 0; dy < 3; dy++) {
          for (let dx = 0; dx < 3; dx++) {
            setPx(data, W, H, hx + dx, hy + dy, 64, 65, 60, 0.92);
          }
        }
        // Rust/mineral drip streak
        const dripLen = 14 + ((rng() * 16) | 0);
        for (let d = 3; d < dripLen; d++) {
          const fade = (1 - d / dripLen) * 0.42;
          setPx(data, W, H, hx + 1, hy + d, 118, 76, 48, fade);
          if (d < dripLen * 0.6) setPx(data, W, H, hx, hy + d, 108, 70, 46, fade * 0.6);
        }
      }

      // Angled black rubber tire scuff streaks along lower half
      for (let i = 0; i < 16; i++) {
        const sx = (rng() * W) | 0;
        const sy = 64 + ((rng() * 52) | 0);
        const len = 14 + ((rng() * 24) | 0);
        for (let s = 0; s < len; s++) {
          const a = 0.44 * Math.sin((s / len) * Math.PI);
          setPx(data, W, H, sx + s, sy + (s >> 3), 32, 32, 34, a);
          setPx(data, W, H, sx + s, sy + (s >> 3) + 1, 36, 36, 38, a * 0.75);
        }
      }

      ctx.putImageData(img, 0, 0);
      textures.concreteBarrier = finalizeTexture(canvas, true);
    })();

    // 12. gantrySteel (128x128) - Brushed industrial painted steel girder with bevelled flanges, rivets & subtle rust
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const img = ctx.createImageData(W, H);
      const data = img.data;
      for (let y = 0; y < H; y++) {
        const v = y / H;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const mottle = (fbmTile(u, v, 6, 3, 1217) - 0.5) * 18;
          const brush = (hash2(x >> 2, y, 1231) - 0.5) * 8;
          const grain = (hash2(x, y, 1249) - 0.5) * 9;
          let r = 84 + mottle + brush + grain;
          let g = 93 + mottle + brush + grain;
          let b = 104 + mottle + brush + grain;
          // Top & bottom I-beam flange bevels
          if (y < 10) { r += 26 - y; g += 28 - y; b += 30 - y; }
          else if (y === 10 || y === 11) { r -= 28; g -= 28; b -= 28; }
          else if (y >= H - 10) { r -= 26; g -= 26; b -= 24; }
          else if (y === H - 11) { r += 16; g += 16; b += 18; }
          // Vertical splice plate & bevelled seam
          if (x >= 59 && x <= 68) { r -= 14; g -= 14; b -= 12; }
          if (x === 59 || x === 68) { r -= 20; g -= 20; b -= 18; }
          if (x === 60 || x === 69) { r += 14; g += 14; b += 16; }
          // Subtle oxidized rust patches near seams
          const rust = fbmTile(u, v, 8, 3, 1277);
          if (rust > 0.64) {
            const rk = Math.min(0.45, (rust - 0.64) * 2.1);
            r = r * (1 - rk) + 132 * rk; g = g * (1 - rk) + 72 * rk; b = b * (1 - rk) + 42 * rk;
          }
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r); data[idx + 1] = clamp255(g); data[idx + 2] = clamp255(b); data[idx + 3] = 255;
        }
      }
      // Shaded 3D rivet heads along girder plates
      for (const rx of [12, 52, 74, 114]) {
        for (let ry = 18; ry < H - 14; ry += 20) {
          for (let dy = -2; dy <= 2; dy++) {
            for (let dx = -2; dx <= 2; dx++) {
              if (dx * dx + dy * dy > 5) continue;
              const hi = (dx + dy < 0) ? 168 : (dx + dy > 1 ? 42 : 118);
              setPx(data, W, H, rx + dx, ry + dy, hi, hi + 6, hi + 12, 0.92);
            }
          }
        }
      }
      ctx.putImageData(img, 0, 0);
      textures.gantrySteel = finalizeTexture(canvas, true);
    })();

    // 13. curbRedWhite (128x128) - Weathered concrete apex curbing with chipped red/white paint, joints & tire marks
    (function () {
      const W = 128, H = 128;
      const { canvas, ctx } = makeCanvas(W, H);
      const rng = createRng(1313);
      const img = ctx.createImageData(W, H);
      const data = img.data;
      for (let y = 0; y < H; y++) {
        const v = y / H;
        const baseGrime = v > 0.78 ? Math.pow((v - 0.78) / 0.22, 1.3) * 0.42 : 0;
        for (let x = 0; x < W; x++) {
          const u = x / W;
          const n = fbmTile(u, v, 8, 3, 1321);
          const grain = (hash2(x, y, 1361) - 0.5) * 16;
          const isRed = x < 64;
          const chipped = n > 0.73 || (Math.abs(x - 64) < 2 && n > 0.48);
          let r, g, b;
          if (chipped) {
            const c = 152 + grain + (n - 0.5) * 20;
            r = c; g = c - 2; b = c - 6;
          } else if (isRed) {
            const m = (n - 0.5) * 22;
            r = 182 + m + grain; g = 58 + m * 0.5 + grain * 0.6; b = 46 + m * 0.4 + grain * 0.5;
          } else {
            const m = (n - 0.5) * 20;
            r = 214 + m + grain; g = 211 + m + grain; b = 200 + m + grain;
          }
          // Concrete block expansion joints
          if (x === 0 || x === 64) { r *= 0.52; g *= 0.52; b *= 0.52; }
          else if (x === 1 || x === 65) { r += 14; g += 14; b += 12; }
          // Curb chamfer lip highlight at top
          if (y < 4) { r += 16; g += 16; b += 14; }
          if (baseGrime > 0) {
            r = r * (1 - baseGrime) + 46 * baseGrime;
            g = g * (1 - baseGrime) + 42 * baseGrime;
            b = b * (1 - baseGrime) + 38 * baseGrime;
          }
          const idx = (y * W + x) * 4;
          data[idx] = clamp255(r); data[idx + 1] = clamp255(g); data[idx + 2] = clamp255(b); data[idx + 3] = 255;
        }
      }
      // Black rubber apex scrub marks
      for (let i = 0; i < 12; i++) {
        const sx = (rng() * W) | 0, sy = 14 + ((rng() * 88) | 0), len = 10 + ((rng() * 18) | 0);
        for (let s = 0; s < len; s++) {
          const a = 0.42 * Math.sin((s / len) * Math.PI);
          setPx(data, W, H, sx + s, sy + (s >> 2), 28, 28, 30, a);
        }
      }
      ctx.putImageData(img, 0, 0);
      textures.curbRedWhite = finalizeTexture(canvas, true);
    })();

    /**
     * Helper to clone a base texture with custom tiling repeat factors.
     */
    function cloneTiled(baseTex, rx, ry) {
      const t = baseTex.clone();
      t.wrapS = THREE.RepeatWrapping;
      t.wrapT = THREE.RepeatWrapping;
      t.magFilter = THREE.NearestFilter;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      t.generateMipmaps = true;
      t.anisotropy = Math.min(8, maxAnisotropy);
      t.repeat.set(rx, ry);
      t.userData = Object.assign({}, t.userData, { disposable: true });
      t.needsUpdate = true;
      return t;
    }

    /**
     * Generates a crisp 128x64 painted industrial sign texture (e.g. "50m", "100m", "IMPACT ZONE").
     */
    function makeSignTexture(label, bgHex, fgHex, accentHex) {
      const { canvas, ctx } = makeCanvas(128, 64);
      const rng = createRng(label.length * 7919 + label.charCodeAt(0) * 31);
      ctx.fillStyle = bgHex || '#1e2328';
      ctx.fillRect(0, 0, 128, 64);

      // Painted industrial frame
      ctx.strokeStyle = accentHex || '#dfb21e';
      ctx.lineWidth = 4;
      ctx.strokeRect(4, 4, 120, 56);

      // Corner mounting bolts
      ctx.fillStyle = '#8b929a';
      ctx.fillRect(8, 8, 3, 3);
      ctx.fillRect(117, 8, 3, 3);
      ctx.fillRect(8, 53, 3, 3);
      ctx.fillRect(117, 53, 3, 3);

      // Crisp retro signage lettering
      ctx.fillStyle = fgHex || '#f0ead6';
      const fontSize = label.length <= 5 ? 30 : (label.length <= 10 ? 18 : 13);
      ctx.font = 'bold ' + fontSize + 'px monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, 64, 34);

      addPixelGrain(ctx, 128, 64, rng, 10, 0.1);
      const tex = finalizeTexture(canvas, false);
      tex.userData = Object.assign({}, tex.userData, { disposable: true });
      return tex;
    }

    textures.cloneTiled = cloneTiled;
    textures.makeSignTexture = makeSignTexture;
    return textures;
  }

  // PROP-44: Branchless GLSL 4x4 ordered Bayer dithering helper (zero branches, WebGL1 & WebGL2 safe)
  const BAYER_GLSL = [
    'float psxBayer4x4(vec2 p) {',
    '  vec2 c = floor(mod(p, 4.0));',
    '  vec2 b0 = mod(c, 2.0);',
    '  vec2 b1 = floor(c * 0.5);',
    '  float x0 = abs(b0.x - b0.y);',
    '  float x1 = abs(b1.x - b1.y);',
    '  return (x0 * 8.0 + b0.y * 4.0 + x1 * 2.0 + b1.y) / 16.0;',
    '}'
  ].join('\n');

  const MACRO_NOISE_GLSL = [
    'float psxHash2(vec2 p) {',
    '  return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);',
    '}',
    'float psxVNoise(vec2 p) {',
    '  vec2 i = floor(p);',
    '  vec2 f = fract(p);',
    '  f = f * f * (3.0 - 2.0 * f);',
    '  return mix(',
    '    mix(psxHash2(i), psxHash2(i + vec2(1.0, 0.0)), f.x),',
    '    mix(psxHash2(i + vec2(0.0, 1.0)), psxHash2(i + vec2(1.0, 1.0)), f.x),',
    '    f.y',
    '  );',
    '}'
  ].join('\n');

  // PROP-104: Regex-safe, whitespace-tolerant shader patcher with one-time defensive warning
  const warnedShaderPatches = new Set();
  function patchShader(srcCode, pattern, replacement, label) {
    if (typeof srcCode !== 'string') return srcCode;
    const next = srcCode.replace(pattern, replacement);
    if (next === srcCode && label && !warnedShaderPatches.has(label)) {
      warnedShaderPatches.add(label);
      if (typeof console !== 'undefined' && typeof console.warn === 'function') {
        console.warn('[PSXPipeline] Shader patch anchor not found: ' + label);
      }
    }
    return next;
  }

  const RE_UV_VERTEX = /#include\s+<uv_vertex>/;
  const RE_PROJECT_VERTEX = /#include\s+<project_vertex>/;
  const RE_MAP_FRAGMENT = /#include\s+<map_fragment>/;
  const RE_EMISSIVE_FRAGMENT = /#include\s+<emissivemap_fragment>/;
  const RE_SHADOWMAP_PARS = /#include\s+<shadowmap_pars_fragment>/;
  const RE_SHADOWMASK_PARS = /#include\s+<shadowmask_pars_fragment>/;
  const RE_LAMBERT_LIGHTS = /#include\s+<lights_lambert_vertex>/;
  const RE_LAMBERT_DIR_IRRAD = /getDirectionalDirectLightIrradiance\(\s*directionalLights\[\s*i\s*\]\s*,\s*geometry\s*,\s*directLight\s*\)\s*;/;
  const RE_LIGHTS_BEGIN = /#include\s+<lights_fragment_begin>/;
  const RE_PHONG_DIR_IRRAD = /getDirectionalDirectLightIrradiance\(\s*directionalLight\s*,\s*geometry\s*,\s*directLight\s*\)\s*;/;
  const RE_OPAQUE_FRAGMENT = /#include\s+<(?:opaque|output)_fragment>/;
  const RE_DITHER_FRAGMENT = /#include\s+<dithering_fragment>/;
  const RE_GET_SHADOW_RETURN = /([ \t]*)(return\s+shadow\s*;\s*\r?\n[ \t]*\})/;
  const RE_PHONG_DIR_SHADOW = /directLight\.color\s*\*=\s*all\(\s*bvec2\(\s*directLight\.visible\s*,\s*receiveShadow\s*\)\s*\)\s*\?\s*getShadow\(\s*directionalShadowMap\[\s*i\s*\]\s*,\s*directionalLightShadow\.shadowMapSize\s*,\s*directionalLightShadow\.shadowBias\s*,\s*directionalLightShadow\.shadowRadius\s*,\s*vDirectionalShadowCoord\[\s*i\s*\]\s*\)\s*:\s*1\.0\s*;/;

  // A38 / P70: Shared PSX depth material for shadow-caster synchronization
  let sharedPSXDepthMaterial = null;
  function getPSXDepthMaterial() {
    if (sharedPSXDepthMaterial) return sharedPSXDepthMaterial;
    const dMat = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    dMat.customProgramCacheKey = function () { return 'psx_depth_snap_v1'; };
    dMat.onBeforeCompile = function (shader) {
      shader.uniforms.uPsxSnap = { value: sharedSnapRes };
      shader.vertexShader = 'uniform vec2 uPsxSnap;\n' + shader.vertexShader;
      shader.vertexShader = patchShader(
        shader.vertexShader,
        RE_PROJECT_VERTEX,
        [
          '#include <project_vertex>',
          'float psxDepthSnapW = smoothstep(2.5, 4.0, gl_Position.w);',
          'if (psxDepthSnapW > 0.001) {',
          '  vec2 psxNdc = gl_Position.xy / gl_Position.w;',
          '  vec2 psxQuant = floor(uPsxSnap * psxNdc + 0.5) / uPsxSnap;',
          '  gl_Position.xy = mix(gl_Position.xy, psxQuant * gl_Position.w, psxDepthSnapW);',
          '}'
        ].join('\n'),
        'depth:project_vertex'
      );
    };
    sharedPSXDepthMaterial = dMat;
    return dMat;
  }

  function attachPSXDepthSnap(target) {
    if (!target) return target;
    const dMat = getPSXDepthMaterial();
    const applyOne = function (obj) {
      if (!obj || !obj.isMesh) return;
      const m = obj.material;
      if (m && !Array.isArray(m) && m.alphaTest > 0 && m.map) return;
      obj.customDepthMaterial = dMat;
    };
    if (typeof target.traverse === 'function') {
      target.traverse(applyOne);
    } else {
      applyOne(target);
    }
    return target;
  }

  /**
   * PROP-45 + A38 / P76: Injects unified 5-bit Bayer dithering into non-snapped atmospheric materials
   * (sky dome, horizon silhouette rings, clouds, rain/spray) with cacheTag in customProgramCacheKey.
   */
  function applyPSXDitherToMaterial(mat, cacheTag) {
    if (!mat) return mat;
    const prevKey = typeof mat.customProgramCacheKey === 'function' ? mat.customProgramCacheKey.bind(mat) : null;
    const prevCompile = typeof mat.onBeforeCompile === 'function' ? mat.onBeforeCompile.bind(mat) : null;
    const tagPart = cacheTag ? ('_' + String(cacheTag)) : '';
    mat.customProgramCacheKey = function () {
      return (prevKey ? prevKey() : '') + tagPart + '_pb5';
    };
    mat.onBeforeCompile = function (shader, renderer) {
      if (prevCompile) prevCompile(shader, renderer);
      if (shader.fragmentShader.indexOf('psxBayer4x4') < 0) {
        shader.fragmentShader = BAYER_GLSL + '\n' + shader.fragmentShader;
      }
      if (RE_DITHER_FRAGMENT.test(shader.fragmentShader)) {
        shader.fragmentShader = patchShader(
          shader.fragmentShader,
          RE_DITHER_FRAGMENT,
          [
            '#include <dithering_fragment>',
            'float psxAtmoDither = psxBayer4x4(gl_FragCoord.xy) - 0.5;',
            'gl_FragColor.rgb = clamp(floor(gl_FragColor.rgb * 31.0 + psxAtmoDither + 0.5) / 31.0, 0.0, 1.0);'
          ].join('\n'),
          'atmo:dithering_fragment'
        );
      }
    };
    return mat;
  }

  /**
   * Creates a PSX-styled MeshLambertMaterial or MeshPhongMaterial with
   * clip-space vertex snapping and 4x4 ordered Bayer dithering + 5-bit RGB quantization.
   */
  function makePSXMaterial(opts) {
    const o = opts || {};
    const params = {};
    if (o.map !== undefined) params.map = o.map;
    if (o.color !== undefined) params.color = o.color;
    if (o.transparent !== undefined) params.transparent = o.transparent;
    if (o.opacity !== undefined) params.opacity = o.opacity;
    if (o.side !== undefined) params.side = o.side;
    if (o.emissive !== undefined) params.emissive = o.emissive;
    if (o.emissiveMap !== undefined) params.emissiveMap = o.emissiveMap;
    if (o.emissiveIntensity !== undefined) params.emissiveIntensity = o.emissiveIntensity;
    if (o.alphaTest !== undefined) params.alphaTest = o.alphaTest;
    if (o.fog !== undefined) params.fog = o.fog;
    if (o.flatShading !== undefined) params.flatShading = o.flatShading;
    if (o.vertexColors !== undefined) params.vertexColors = o.vertexColors;
    if (o.depthWrite !== undefined) params.depthWrite = o.depthWrite;
    if (o.polygonOffset !== undefined) params.polygonOffset = o.polygonOffset;
    if (o.polygonOffsetFactor !== undefined) params.polygonOffsetFactor = o.polygonOffsetFactor;
    if (o.polygonOffsetUnits !== undefined) params.polygonOffsetUnits = o.polygonOffsetUnits;

    const usePhong = Boolean(
      o.usePhong || o.shininess !== undefined || o.specular !== undefined ||
      o.bumpMap !== undefined || o.specularMap !== undefined
    );
    if (usePhong) {
      if (o.shininess !== undefined) params.shininess = o.shininess;
      if (o.specular !== undefined) params.specular = o.specular;
      if (o.bumpMap !== undefined) params.bumpMap = o.bumpMap;
      if (o.bumpScale !== undefined) params.bumpScale = o.bumpScale;
      if (o.specularMap !== undefined) params.specularMap = o.specularMap;
    }

    const mat = usePhong
      ? new THREE.MeshPhongMaterial(params)
      : new THREE.MeshLambertMaterial(params);
    if (o.useBldgSeed) {
      mat.defines = Object.assign({}, mat.defines, { USE_BLDG_SEED: '' });
    }

    const hasCustomSnap = typeof o.snapX === 'number' || typeof o.snapY === 'number';
    const snapX = typeof o.snapX === 'number' ? o.snapX : DEFAULT_SNAP_X;
    const snapY = typeof o.snapY === 'number' ? o.snapY : DEFAULT_SNAP_Y;
    const useInstFade = Boolean(o.instanceFade);
    const useInstFaceUv = Boolean(o.instanceFaceUv);
    // R10: several same-size atlases stacked top to bottom in one texture; aAtlasRow picks the row per instance
    const atlasRows = (o.instanceAtlasRows | 0) > 1 ? (o.instanceAtlasRows | 0) : 0;
    const atlasInset = atlasRows ? (0.5 / Math.max(1, o.atlasRowTexels || 256)) : 0;
    const envReflect = typeof o.envReflect === 'number' ? o.envReflect : 0.0;
    const useWetResponsive = Boolean(o.wetResponsive);
    const wetWeight = useWetResponsive ? 1.0 : 0.0;
    const facadeHashKind = o.facadeWindowHash || null;
    const useFacadeHash = Boolean(facadeHashKind);
    const useBldgSeed = Boolean(o.useBldgSeed);
    const useMacroNoise = Boolean(o.macroNoise);
    const fadeDist = (Array.isArray(o.fadeDist) && o.fadeDist.length === 2) ? o.fadeDist : null;
    const warmBias = facadeHashKind === 'house' ? 0.85 : (facadeHashKind === 'glass' ? 0.38 : 0.58);

    mat.userData = Object.assign({}, mat.userData, {
      psxEnvReflect: envReflect,
      psxWetResponsive: useWetResponsive,
      psxFacadeWindowHash: facadeHashKind,
      psxMacroNoise: useMacroNoise,
      psxFadeDist: fadeDist
    });

    // C13 + D14: Short, deterministic program cache key (uPsxSnap, uFadeRange, uEnvReflect, uWetWeight are standard uniforms)
    const _psxProgKey = 'psx'
      + (useInstFade ? 'F' : '')
      + (useInstFaceUv ? 'U' : '')
      + (atlasRows ? ('A' + atlasRows) : '')
      + (useFacadeHash ? (useBldgSeed ? 'HB' : 'H') : '')
      + (useMacroNoise ? 'M' : '');
    mat.customProgramCacheKey = function () {
      return _psxProgKey;
    };

    mat.onBeforeCompile = function (shader) {
      shader.uniforms.uPsxSnap = { value: hasCustomSnap ? new THREE.Vector2(snapX, snapY) : sharedSnapRes };
      shader.uniforms.uSunDir = { value: sharedSunDir };
      shader.uniforms.uShadowFade = sharedShadowFade;
      shader.uniforms.uEnvReflect = { value: envReflect };
      shader.uniforms.uWetWeight = { value: wetWeight };
      shader.uniforms.uWetness = sharedWetness;
      shader.uniforms.uSkyTopColor = { value: sharedSkyTop };
      shader.uniforms.uSkyHorizonColor = { value: sharedSkyHorizon };
      shader.uniforms.uFadeRange = { value: fadeDist ? new THREE.Vector2(fadeDist[0], fadeDist[1]) : new THREE.Vector2(1e6, 1e6) };
      if (useFacadeHash) {
        shader.uniforms.uPsxWarmBias = { value: warmBias };
        shader.uniforms.uPsxNightFactor = sharedNightFactor;
        shader.uniforms.uPsxNightAmbient = { value: sharedNightAmbient };
      }

      const vertHeader = 'uniform vec2 uPsxSnap;\nuniform vec3 uSunDir;\nvarying float vPsxViewZ;\nvarying vec3 vPsxWorldPos;\nvarying vec3 vPsxWorldNormal;\n'
        + (useInstFade ? 'attribute float aFade;\nvarying float vInstFade;\n' : '')
        + (useInstFaceUv ? 'attribute vec2 aFaceUv;\n' : '')
        + (atlasRows ? 'attribute float aAtlasRow;\n' : '')
        + (useFacadeHash ? '#ifdef USE_BLDG_SEED\nattribute float aBldgSeed;\nvarying float vPsxBldgSeed;\n#endif\n' : '');
      shader.vertexShader = vertHeader + shader.vertexShader;

      if (useInstFaceUv || atlasRows) {
        const inset = atlasInset.toFixed(6);
        shader.vertexShader = patchShader(
          shader.vertexShader,
          RE_UV_VERTEX,
          [
            '#include <uv_vertex>',
            '#ifdef USE_UV',
            useInstFaceUv ? '  if (uv.x < 0.25 && uv.y > 0.75) {\n    vUv += aFaceUv;\n  }' : '',
            atlasRows ? ('  vUv.y = (clamp(vUv.y, ' + inset + ', 1.0 - ' + inset + ') + aAtlasRow) * ' + (1 / atlasRows).toFixed(6) + ';') : '',
            '#endif'
          ].join('\n'),
          'vert:uv_vertex'
        );
      }

      shader.vertexShader = patchShader(
        shader.vertexShader,
        RE_PROJECT_VERTEX,
        [
          '#include <project_vertex>',
          'vPsxViewZ = -mvPosition.z;',
          useInstFade ? 'vInstFade = aFade;' : '',
          useFacadeHash ? '#ifdef USE_BLDG_SEED\n  vPsxBldgSeed = aBldgSeed;\n#endif' : '',
          [
            'vec4 psxWp4 = vec4(transformed, 1.0);',
            '#ifdef USE_INSTANCING',
            '  psxWp4 = instanceMatrix * psxWp4;',
            '#endif',
            'vPsxWorldPos = (modelMatrix * psxWp4).xyz;'
          ].join('\n'),
          [
            'vec3 psxWn3 = objectNormal;',
            '#ifdef USE_INSTANCING',
            '  psxWn3 = mat3(instanceMatrix) * psxWn3;',
            '#endif',
            'vPsxWorldNormal = normalize(mat3(modelMatrix) * psxWn3);'
          ].join('\n'),
          // A38 / P70: Disable vertex snap within < 2.5 m of camera so close A-pillars/hoods never detach from shadows
          'float psxSnapW = smoothstep(2.5, 4.0, gl_Position.w);',
          'if (psxSnapW > 0.001) {',
          '  vec2 psxNdc = gl_Position.xy / gl_Position.w;',
          '  vec2 psxQuant = floor(uPsxSnap * psxNdc + 0.5) / uPsxSnap;',
          '  gl_Position.xy = mix(gl_Position.xy, psxQuant * gl_Position.w, psxSnapW);',
          '}'
        ].filter(Boolean).join('\n'),
        'vert:project_vertex'
      );

      // A38 / P71: Decouple Lambert visual sun direction (uSunDir) from >= 18 deg shadow-camera clamp
      if (RE_LAMBERT_LIGHTS.test(shader.vertexShader) && THREE.ShaderChunk && THREE.ShaderChunk.lights_lambert_vertex) {
        const patchedLambert = patchShader(
          THREE.ShaderChunk.lights_lambert_vertex,
          RE_LAMBERT_DIR_IRRAD,
          'getDirectionalDirectLightIrradiance( directionalLights[ i ], geometry, directLight );\n#if UNROLLED_LOOP_INDEX == 0\ndirectLight.direction = normalize( ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz );\n#endif',
          'chunk:lights_lambert_vertex:sun_dir'
        );
        shader.vertexShader = patchShader(shader.vertexShader, RE_LAMBERT_LIGHTS, patchedLambert, 'vert:lights_lambert_vertex');
      }

      shader.fragmentShader = 'varying float vPsxViewZ;\n'
        + 'varying vec3 vPsxWorldPos;\n'
        + 'varying vec3 vPsxWorldNormal;\n'
        + 'uniform vec3 uSunDir;\n'
        + 'uniform float uShadowFade;\n'
        + 'uniform float uEnvReflect;\n'
        + 'uniform float uWetWeight;\n'
        + 'uniform float uWetness;\n'
        + 'uniform vec3 uSkyTopColor;\n'
        + 'uniform vec3 uSkyHorizonColor;\n'
        + 'uniform vec2 uFadeRange;\n'
        + (useInstFade ? 'varying float vInstFade;\n' : '')
        + (useFacadeHash ? 'uniform float uPsxWarmBias;\nuniform float uPsxNightFactor;\nuniform vec3 uPsxNightAmbient;\n#ifdef USE_BLDG_SEED\nvarying float vPsxBldgSeed;\n#endif\n' : '')
        + BAYER_GLSL + '\n'
        + (useMacroNoise ? (MACRO_NOISE_GLSL + '\n') : '')
        + shader.fragmentShader;

      // PROP-39 + A28 + D14: World-space macro fBM modulation & pre-fog wet diffuse darkening inside <map_fragment>
      if (RE_MAP_FRAGMENT.test(shader.fragmentShader)) {
        shader.fragmentShader = patchShader(
          shader.fragmentShader,
          RE_MAP_FRAGMENT,
          [
            '#include <map_fragment>',
            useMacroNoise ? [
              'float psxM80 = psxVNoise(vPsxWorldPos.xz * 0.0125);',
              'float psxM240 = psxVNoise(vPsxWorldPos.xz * 0.00417 + vec2(13.7, 29.3));',
              'diffuseColor.rgb *= mix(0.84, 1.14, psxM80 * 0.65 + psxM240 * 0.35);'
            ].join('\n') : '',
            'if (uWetWeight > 0.001) { diffuseColor.rgb *= (1.0 - uWetness * 0.22 * uWetWeight); }'
          ].filter(Boolean).join('\n'),
          'frag:map_fragment'
        );
      }

      // PROP-38 + A33: Per-building aBldgSeed & 4-temperature night windows (off, tungsten, cool office, TV glow)
      if (useFacadeHash && RE_EMISSIVE_FRAGMENT.test(shader.fragmentShader)) {
        shader.fragmentShader = patchShader(
          shader.fragmentShader,
          RE_EMISSIVE_FRAGMENT,
          [
            '#include <emissivemap_fragment>',
            '#ifdef USE_UV',
            '  vec2 psxWinCell = floor(vUv * vec2(4.0, 4.0));',
            '  #ifdef USE_BLDG_SEED',
            '    vec2 psxBldgSeed = vec2(vPsxBldgSeed, fract(vPsxBldgSeed * 0.6180339) * 97.0);',
            '  #else',
            '    vec2 psxBldgSeed = floor(vPsxWorldPos.xz * 0.05);',
            '  #endif',
            '  float psxWinH = fract(sin(dot(psxWinCell + psxBldgSeed * 17.3, vec2(127.1, 311.7))) * 43758.5453);',
            '  float psxWinH2 = fract(sin(dot(psxWinCell + psxBldgSeed * 31.7 + vec2(19.1, 7.3), vec2(269.5, 183.3))) * 43758.5453);',
            '  float psxWinH3 = fract(sin(dot(psxWinCell + psxBldgSeed * 53.1 + vec2(5.7, 41.9), vec2(419.2, 371.9))) * 43758.5453);',
            '  float psxWinOn = step(0.40, psxWinH);',
            '  float psxWinDim = 0.56 + 0.44 * psxWinH2;',
            '  vec3 psxTungsten = vec3(1.0, 0.76, 0.38);',
            '  vec3 psxOffice = vec3(0.80, 0.90, 1.0);',
            '  vec3 psxTvGlow = vec3(0.46, 0.74, 1.0);',
            '  vec3 psxWinTint = (psxWinH3 > 0.86) ? psxTvGlow : mix(psxTungsten, psxOffice, step(uPsxWarmBias, psxWinH2));',
            '  totalEmissiveRadiance *= psxWinOn * psxWinDim * psxWinTint;',
            '#endif',
            'totalEmissiveRadiance += uPsxNightAmbient * (uPsxNightFactor * 0.35);'
          ].join('\n'),
          'frag:emissivemap_fragment'
        );
      }

      // PROP-22 + PROP-104: Radial edge fade inside getShadow() using whitespace-tolerant regex patch
      if (RE_SHADOWMAP_PARS.test(shader.fragmentShader) && THREE.ShaderChunk && THREE.ShaderChunk.shadowmap_pars_fragment) {
        const fadedPars = patchShader(
          THREE.ShaderChunk.shadowmap_pars_fragment,
          RE_GET_SHADOW_RETURN,
          '$1float psxEdge = max( abs( shadowCoord.x - 0.5 ), abs( shadowCoord.y - 0.5 ) ) * 2.0;\n' +
          '$1shadow = mix( shadow, 1.0, smoothstep( 0.80, 0.98, psxEdge ) );\n' +
          '$1$2',
          'chunk:shadowmap_pars_fragment:return_shadow'
        );
        shader.fragmentShader = patchShader(shader.fragmentShader, RE_SHADOWMAP_PARS, fadedPars, 'frag:shadowmap_pars_fragment');
      }

      // PROP-103: Distance-branched 2-Cascade CSM (Lambert) — skip >= 240 m, single cascade outside 45..55 m blend band
      if (RE_SHADOWMASK_PARS.test(shader.fragmentShader)) {
        const csmMaskGlsl = [
          'float getShadowMask() {',
          '  float shadow = 1.0;',
          '  #ifdef USE_SHADOWMAP',
          '  #if NUM_DIR_LIGHT_SHADOWS >= 2',
          '    if ( receiveShadow && vPsxViewZ < 240.0 ) {',
          '      vec3 psxC0 = vDirectionalShadowCoord[ 0 ].xyz / max( 1e-5, vDirectionalShadowCoord[ 0 ].w );',
          '      float psxC0Edge = max( abs( psxC0.x - 0.5 ), abs( psxC0.y - 0.5 ) ) * 2.0;',
          '      float psxC0UvCov = 1.0 - smoothstep( 0.78, 0.96, psxC0Edge );',
          '      float psxC0DepthCov = step( 0.0, psxC0.z ) * step( psxC0.z, 1.0 ) * ( 1.0 - smoothstep( 44.0, 56.0, vPsxViewZ ) );',
          '      float psxC0W = psxC0UvCov * psxC0DepthCov;',
          '      float csmVal;',
          '      if ( psxC0W > 0.999 ) {',
          '        csmVal = getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] );',
          '      } else if ( psxC0W < 0.001 ) {',
          '        csmVal = getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] );',
          '      } else {',
          '        float s0 = getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] );',
          '        float s1 = getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] );',
          '        csmVal = mix( s1, s0, psxC0W );',
          '      }',
          '      float distFade = smoothstep( 200.0, 240.0, vPsxViewZ );',
          '      shadow *= mix( 1.0, mix( csmVal, 1.0, distFade ), uShadowFade );',
          '    }',
          '  #elif NUM_DIR_LIGHT_SHADOWS == 1',
          '    if ( receiveShadow && vPsxViewZ < 240.0 ) {',
          '      float s0 = getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] );',
          '      float distFade = smoothstep( 200.0, 240.0, vPsxViewZ );',
          '      shadow *= mix( 1.0, mix( s0, 1.0, distFade ), uShadowFade );',
          '    }',
          '  #endif',
          '  #if NUM_SPOT_LIGHT_SHADOWS > 0',
          '    SpotLightShadow spotLight;',
          '    #pragma unroll_loop_start',
          '    for ( int i = 0; i < NUM_SPOT_LIGHT_SHADOWS; i ++ ) {',
          '      spotLight = spotLightShadows[ i ];',
          '      shadow *= receiveShadow ? getShadow( spotShadowMap[ i ], spotLight.shadowMapSize, spotLight.shadowBias, spotLight.shadowRadius, vSpotShadowCoord[ i ] ) : 1.0;',
          '    }',
          '    #pragma unroll_loop_end',
          '  #endif',
          '  #if NUM_POINT_LIGHT_SHADOWS > 0',
          '    PointLightShadow pointLight;',
          '    #pragma unroll_loop_start',
          '    for ( int i = 0; i < NUM_POINT_LIGHT_SHADOWS; i ++ ) {',
          '      pointLight = pointLightShadows[ i ];',
          '      shadow *= receiveShadow ? getPointShadow( pointShadowMap[ i ], pointLight.shadowMapSize, pointLight.shadowBias, pointLight.shadowRadius, vPointShadowCoord[ i ], pointLight.shadowCameraNear, pointLight.shadowCameraFar ) : 1.0;',
          '    }',
          '    #pragma unroll_loop_end',
          '  #endif',
          '  #endif',
          '  return shadow;',
          '}'
        ].join('\n');
        shader.fragmentShader = patchShader(shader.fragmentShader, RE_SHADOWMASK_PARS, csmMaskGlsl, 'frag:shadowmask_pars_fragment');
      }

      // PROP-103 + PROP-104: Distance-branched 2-Cascade CSM for MeshPhongMaterial with regex-safe chunk patch
      if (RE_LIGHTS_BEGIN.test(shader.fragmentShader) && THREE.ShaderChunk && THREE.ShaderChunk.lights_fragment_begin) {
        const csmDirBlock = [
          'if ( all( bvec2( directLight.visible, receiveShadow ) ) && vPsxViewZ < 240.0 ) {',
          '  #if ( NUM_DIR_LIGHT_SHADOWS >= 2 ) && ( UNROLLED_LOOP_INDEX == 0 )',
          '    vec3 psxC0 = vDirectionalShadowCoord[ 0 ].xyz / max( 1e-5, vDirectionalShadowCoord[ 0 ].w );',
          '    float psxC0Edge = max( abs( psxC0.x - 0.5 ), abs( psxC0.y - 0.5 ) ) * 2.0;',
          '    float psxC0UvCov = 1.0 - smoothstep( 0.78, 0.96, psxC0Edge );',
          '    float psxC0DepthCov = step( 0.0, psxC0.z ) * step( psxC0.z, 1.0 ) * ( 1.0 - smoothstep( 44.0, 56.0, vPsxViewZ ) );',
          '    float psxC0W = psxC0UvCov * psxC0DepthCov;',
          '    float psxCsm;',
          '    if ( psxC0W > 0.999 ) {',
          '      psxCsm = getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] );',
          '    } else if ( psxC0W < 0.001 ) {',
          '      psxCsm = getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] );',
          '    } else {',
          '      float psxS0 = getShadow( directionalShadowMap[ 0 ], directionalLightShadows[ 0 ].shadowMapSize, directionalLightShadows[ 0 ].shadowBias, directionalLightShadows[ 0 ].shadowRadius, vDirectionalShadowCoord[ 0 ] );',
          '      float psxS1 = getShadow( directionalShadowMap[ 1 ], directionalLightShadows[ 1 ].shadowMapSize, directionalLightShadows[ 1 ].shadowBias, directionalLightShadows[ 1 ].shadowRadius, vDirectionalShadowCoord[ 1 ] );',
          '      psxCsm = mix( psxS1, psxS0, psxC0W );',
          '    }',
          '    directLight.color *= mix( 1.0, mix( psxCsm, 1.0, smoothstep( 200.0, 240.0, vPsxViewZ ) ), uShadowFade );',
          '  #else',
          '    float psxS = getShadow( directionalShadowMap[ i ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vDirectionalShadowCoord[ i ] );',
          '    directLight.color *= mix( 1.0, mix( psxS, 1.0, smoothstep( 200.0, 240.0, vPsxViewZ ) ), uShadowFade );',
          '  #endif',
          '}'
        ].join('\n');
        let patchedLights = patchShader(
          THREE.ShaderChunk.lights_fragment_begin,
          RE_PHONG_DIR_IRRAD,
          'getDirectionalDirectLightIrradiance( directionalLight, geometry, directLight );\n#if UNROLLED_LOOP_INDEX == 0\ndirectLight.direction = normalize( ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz );\n#endif',
          'chunk:lights_fragment_begin:sun_dir'
        );
        patchedLights = patchShader(
          patchedLights,
          RE_PHONG_DIR_SHADOW,
          csmDirBlock,
          'chunk:lights_fragment_begin:dir_shadow'
        );
        shader.fragmentShader = patchShader(shader.fragmentShader, RE_LIGHTS_BEGIN, patchedLights, 'frag:lights_fragment_begin');
      }

      // A28 + D14: Apply grazing Fresnel reflection in <opaque_fragment> BEFORE <fog_fragment> so fog attenuates reflections
      if (RE_OPAQUE_FRAGMENT.test(shader.fragmentShader)) {
        shader.fragmentShader = patchShader(
          shader.fragmentShader,
          RE_OPAQUE_FRAGMENT,
          [
            '$&',
            'if (uEnvReflect > 0.001 || uWetWeight > 0.001) {',
            '  vec3 psxN = normalize(vPsxWorldNormal);',
            '  vec3 psxV = normalize(cameraPosition - vPsxWorldPos);',
            '  float psxFres = pow(1.0 - max(dot(psxN, psxV), 0.0), 3.0);',
            '  vec3 psxRefl = reflect(-psxV, psxN);',
            '  vec3 psxSkyCol = mix(uSkyHorizonColor, uSkyTopColor, clamp(psxRefl.y * 0.5 + 0.5, 0.0, 1.0));',
            '  float psxRefAmt = clamp(uEnvReflect + uWetness * 0.42 * uWetWeight, 0.0, 0.85) * psxFres;',
            '  gl_FragColor.rgb = mix(gl_FragColor.rgb, psxSkyCol, psxRefAmt);',
            '}'
          ].join('\n'),
          'frag:opaque_fragment'
        );
      }

      // A28 + D14: Keep ONLY dithered alpha/distance fade & 5-bit Bayer dithering after <dithering_fragment>
      shader.fragmentShader = patchShader(
        shader.fragmentShader,
        RE_DITHER_FRAGMENT,
        [
          '#include <dithering_fragment>',
          useInstFade ? 'if (vInstFade < 0.999 && psxBayer4x4(gl_FragCoord.xy) >= vInstFade) discard;' : '',
          'if (vPsxViewZ > uFadeRange.x) { float psxDA = 1.0 - clamp((vPsxViewZ - uFadeRange.x) / max(1.0, uFadeRange.y - uFadeRange.x), 0.0, 1.0); if (psxDA <= 0.001 || psxBayer4x4(gl_FragCoord.xy) >= psxDA) discard; }',
          'float psxDither = psxBayer4x4(gl_FragCoord.xy) - 0.5;',
          'gl_FragColor.rgb = clamp(floor(gl_FragColor.rgb * 31.0 + psxDither + 0.5) / 31.0, 0.0, 1.0);'
        ].filter(Boolean).join('\n'),
        'frag:dithering_fragment'
      );
    };

    return mat;
  }

  return {
    DEFAULT_WIDTH: DEFAULT_WIDTH,
    DEFAULT_HEIGHT: DEFAULT_HEIGHT,
    PALETTE: PALETTE,
    setMaxAnisotropy: setMaxAnisotropy,
    getMaxAnisotropy: getMaxAnisotropy,
    setupRenderer: setupRenderer,
    applyViewDistance: applyViewDistance,
    createTextureFactory: createTextureFactory,
    makePSXMaterial: makePSXMaterial,
    setAtmosphereUniforms: setAtmosphereUniforms,
    getSunDirection: getSunDirection,
    getPSXDepthMaterial: getPSXDepthMaterial,
    attachPSXDepthSnap: attachPSXDepthSnap,
    applyPSXDitherToMaterial: applyPSXDitherToMaterial,
    BAYER_GLSL: BAYER_GLSL
  };
});

export default registry.PSXPipeline;
