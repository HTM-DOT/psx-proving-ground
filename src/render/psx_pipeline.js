import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp255, hash2, tileNoise2D } from '../shared/math.js';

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
  const DEFAULT_SNAP_X = 240.0;
  const DEFAULT_SNAP_Y = 180.0;

  let maxAnisotropy = 8;
  const sharedSnapRes = new THREE.Vector2(DEFAULT_SNAP_X, DEFAULT_SNAP_Y);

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
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const n = (rng() - 0.5) * 2 * amount;
        if (Math.abs(n) < amount * 0.25) continue;
        const v = n > 0 ? 255 : 0;
        ctx.fillStyle = 'rgba(' + v + ',' + v + ',' + v + ',' + (alpha * Math.abs(n) / amount).toFixed(3) + ')';
        ctx.fillRect(x, y, 1, 1);
      }
    }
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
    scene.userData.sunOffset = { x: 78, y: 112, z: 52 };

    const camera = new THREE.PerspectiveCamera(58, DEFAULT_WIDTH / DEFAULT_HEIGHT, 0.35, 750);
    camera.position.set(0, 5.5, 72);

    // Warm directional afternoon sun with real PCFSoft shadow map
    const sunLight = new THREE.DirectionalLight(PALETTE.sunKey, 0.98);
    sunLight.position.set(78, 112, 52);
    sunLight.castShadow = true;
    sunLight.shadow.mapSize.width = 1024;
    sunLight.shadow.mapSize.height = 1024;
    sunLight.shadow.bias = -0.0008;
    sunLight.shadow.normalBias = 0.04;
    sunLight.shadow.camera.near = 10;
    sunLight.shadow.camera.far = 320;
    sunLight.shadow.camera.left = -70;
    sunLight.shadow.camera.right = 70;
    sunLight.shadow.camera.top = 70;
    sunLight.shadow.camera.bottom = -70;
    sunLight.shadow.camera.updateProjectionMatrix();
    scene.add(sunLight);
    scene.add(sunLight.target);

    // Cool sky / warm earth hemisphere bounce (balanced to avoid blown-out facades)
    const hemiLight = new THREE.HemisphereLight(PALETTE.hemiSky, PALETTE.hemiGround, 0.56);
    scene.add(hemiLight);

    // Subtle cool counter-fill so dark undersides remain readable in 5-bit color
    const rimLight = new THREE.DirectionalLight(PALETTE.rimFill, 0.20);
    rimLight.position.set(-68, 44, -82);
    scene.add(rimLight);

    function updateSunShadow(focusX, focusY, focusZ) {
      // Snap in 2 m world steps to prevent shadow-edge swimming
      const sx = Math.round((focusX || 0) * 0.5) * 2;
      const sy = Math.round((focusY || 0) * 0.5) * 2;
      const sz = Math.round((focusZ || 0) * 0.5) * 2;
      const off = scene.userData.sunOffset;
      const ox = off ? off.x : 78;
      const oy = off ? off.y : 112;
      const oz = off ? off.z : 52;
      sunLight.target.position.set(sx, sy, sz);
      sunLight.position.set(sx + ox, sy + oy, sz + oz);
      sunLight.target.updateMatrixWorld();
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
      sharedSnapRes.set(Math.max(160, Math.round(rw * 0.5)), Math.max(120, Math.round(rh * 0.5)));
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
      lights: { sun: sunLight, hemi: hemiLight, rim: rimLight },
      setResolution: setResolution,
      syncViewportAspect: syncViewportAspect,
      updateSunShadow: updateSunShadow,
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

    // 4. hazard (64x64) - Yellow/black diagonal crash-barrier stripes with scuffs
    (function () {
      const { canvas, ctx } = makeCanvas(64, 64);
      const rng = createRng(4004);
      ctx.fillStyle = '#dfb21e';
      ctx.fillRect(0, 0, 64, 64);

      // Seamless 45-degree diagonal black stripes (period 32px)
      ctx.fillStyle = '#1b1d20';
      for (let y = 0; y < 64; y++) {
        for (let x = 0; x < 64; x++) {
          if (((x + y) & 31) < 16) {
            ctx.fillRect(x, y, 1, 1);
          }
        }
      }

      // Concrete scuffs and rubber impact streaks
      for (let i = 0; i < 18; i++) {
        const sx = Math.floor(rng() * 56);
        const sy = Math.floor(rng() * 58);
        ctx.fillStyle = rng() > 0.4 ? 'rgba(160,158,148,0.38)' : 'rgba(30,28,28,0.45)';
        ctx.fillRect(sx, sy, 4 + Math.floor(rng() * 10), 2);
      }
      // Bottom road-grime band
      ctx.fillStyle = 'rgba(42,38,32,0.42)';
      ctx.fillRect(0, 54, 64, 10);

      addPixelGrain(ctx, 64, 64, rng, 16, 0.14);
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

    // 6. engineMetal (64x64) - Cast aluminum / machined ribbed engine block
    (function () {
      const { canvas, ctx } = makeCanvas(64, 64);
      const rng = createRng(6006);
      ctx.fillStyle = '#737980';
      ctx.fillRect(0, 0, 64, 64);

      // Machined cooling ribs / valve cover flutes
      for (let y = 2; y < 64; y += 6) {
        ctx.fillStyle = '#9aa1a8';
        ctx.fillRect(0, y, 64, 2);
        ctx.fillStyle = '#3b4046';
        ctx.fillRect(0, y + 2, 64, 2);
      }

      // Vertical casting webs & hex bolt heads
      ctx.fillStyle = '#555b62';
      ctx.fillRect(14, 0, 4, 64);
      ctx.fillRect(46, 0, 4, 64);
      for (let y = 6; y < 64; y += 16) {
        ctx.fillStyle = '#c4cbd2';
        ctx.fillRect(15, y, 2, 2);
        ctx.fillRect(47, y, 2, 2);
        ctx.fillStyle = '#25282c';
        ctx.fillRect(15, y + 2, 2, 1);
        ctx.fillRect(47, y + 2, 2, 1);
      }

      // Oil seepage stains
      for (let i = 0; i < 9; i++) {
        ctx.fillStyle = 'rgba(32,26,20,0.34)';
        ctx.fillRect(Math.floor(rng() * 54), Math.floor(rng() * 54), 6 + Math.floor(rng() * 8), 5 + Math.floor(rng() * 8));
      }

      addPixelGrain(ctx, 64, 64, rng, 14, 0.14);
      textures.engineMetal = finalizeTexture(canvas, true);
    })();

    // 7. radiatorFin (64x64) - Fine dark metal radiator honeycomb/fins
    (function () {
      const { canvas, ctx } = makeCanvas(64, 64);
      const rng = createRng(7007);
      ctx.fillStyle = '#1d2024';
      ctx.fillRect(0, 0, 64, 64);

      // Horizontal cooling fins
      for (let y = 0; y < 64; y += 2) {
        ctx.fillStyle = (y % 4 === 0) ? '#3c4249' : '#292e33';
        ctx.fillRect(0, y, 64, 1);
      }
      // Vertical coolant tubes
      for (let x = 0; x < 64; x += 8) {
        ctx.fillStyle = '#4e555e';
        ctx.fillRect(x, 0, 2, 64);
        ctx.fillStyle = '#14171a';
        ctx.fillRect(x + 2, 0, 1, 64);
      }
      // Perimeter tank frame
      ctx.fillStyle = '#5a6068';
      ctx.fillRect(0, 0, 64, 3);
      ctx.fillRect(0, 61, 64, 3);

      // Dust & bent fin imperfections
      for (let i = 0; i < 16; i++) {
        ctx.fillStyle = 'rgba(130,118,98,0.22)';
        ctx.fillRect(Math.floor(rng() * 58), Math.floor(rng() * 58), 4, 3);
      }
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

    // 9. glass (64x64) - Tinted retro windshield with diagonal scan reflection
    (function () {
      const { canvas, ctx } = makeCanvas(64, 64);
      const rng = createRng(9009);
      ctx.fillStyle = '#2f4554';
      ctx.fillRect(0, 0, 64, 64);

      // Sky gradient reflection
      ctx.fillStyle = '#48687d';
      ctx.fillRect(0, 0, 64, 24);
      ctx.fillStyle = '#395568';
      ctx.fillRect(0, 24, 64, 18);

      // Crisp PSX diagonal reflection streaks
      ctx.fillStyle = 'rgba(195,222,238,0.42)';
      for (let i = 0; i < 64; i++) {
        ctx.fillRect((i + 8) & 63, i, 6, 1);
        ctx.fillRect((i + 22) & 63, i, 2, 1);
      }

      // Dark rubber window gasket border
      ctx.fillStyle = '#181c20';
      ctx.fillRect(0, 0, 64, 3);
      ctx.fillRect(0, 61, 64, 3);
      ctx.fillRect(0, 0, 3, 64);
      ctx.fillRect(61, 0, 3, 64);

      addPixelGrain(ctx, 64, 64, rng, 8, 0.08);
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

    // 12. gantrySteel (64x64) - Industrial painted steel girder with rivets
    (function () {
      const { canvas, ctx } = makeCanvas(64, 64);
      const rng = createRng(1212);
      ctx.fillStyle = '#535c66';
      ctx.fillRect(0, 0, 64, 64);

      // Girder flange bevels
      ctx.fillStyle = '#6f7984';
      ctx.fillRect(0, 0, 64, 5);
      ctx.fillStyle = '#363d45';
      ctx.fillRect(0, 59, 64, 5);

      // Cross-brace plate seam & rivets
      ctx.fillStyle = '#414952';
      ctx.fillRect(30, 0, 4, 64);
      for (let y = 8; y < 58; y += 10) {
        ctx.fillStyle = '#8b95a0';
        ctx.fillRect(6, y, 2, 2);
        ctx.fillRect(26, y, 2, 2);
        ctx.fillRect(36, y, 2, 2);
        ctx.fillRect(56, y, 2, 2);
      }
      addPixelGrain(ctx, 64, 64, rng, 12, 0.12);
      textures.gantrySteel = finalizeTexture(canvas, true);
    })();

    // 13. curbRedWhite (64x64) - Racing/proving ground apex curbing
    (function () {
      const { canvas, ctx } = makeCanvas(64, 64);
      const rng = createRng(1313);
      ctx.fillStyle = '#d4d2c8';
      ctx.fillRect(0, 0, 64, 64);
      ctx.fillStyle = '#b43a2c';
      ctx.fillRect(0, 0, 32, 64);
      ctx.fillStyle = 'rgba(40,36,32,0.22)';
      ctx.fillRect(0, 54, 64, 10);
      addPixelGrain(ctx, 64, 64, rng, 14, 0.14);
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
      return finalizeTexture(canvas, false);
    }

    textures.cloneTiled = cloneTiled;
    textures.makeSignTexture = makeSignTexture;
    return textures;
  }

  // GLSL 4x4 ordered Bayer dithering helper (WebGL1 & WebGL2 safe)
  const BAYER_GLSL = [
    'float psxBayer4x4(vec2 p) {',
    '  vec2 c = floor(mod(p, 4.0));',
    '  float x = c.x;',
    '  float y = c.y;',
    '  float idx = y * 4.0 + x;',
    '  if (idx < 0.5) return 0.0 / 16.0;',
    '  if (idx < 1.5) return 8.0 / 16.0;',
    '  if (idx < 2.5) return 2.0 / 16.0;',
    '  if (idx < 3.5) return 10.0 / 16.0;',
    '  if (idx < 4.5) return 12.0 / 16.0;',
    '  if (idx < 5.5) return 4.0 / 16.0;',
    '  if (idx < 6.5) return 14.0 / 16.0;',
    '  if (idx < 7.5) return 6.0 / 16.0;',
    '  if (idx < 8.5) return 3.0 / 16.0;',
    '  if (idx < 9.5) return 11.0 / 16.0;',
    '  if (idx < 10.5) return 1.0 / 16.0;',
    '  if (idx < 11.5) return 9.0 / 16.0;',
    '  if (idx < 12.5) return 15.0 / 16.0;',
    '  if (idx < 13.5) return 7.0 / 16.0;',
    '  if (idx < 14.5) return 13.0 / 16.0;',
    '  return 5.0 / 16.0;',
    '}'
  ].join('\n');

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
    if (o.emissiveIntensity !== undefined) params.emissiveIntensity = o.emissiveIntensity;
    if (o.fog !== undefined) params.fog = o.fog;
    if (o.flatShading !== undefined) params.flatShading = o.flatShading;
    if (o.vertexColors !== undefined) params.vertexColors = o.vertexColors;
    if (o.depthWrite !== undefined) params.depthWrite = o.depthWrite;
    if (o.polygonOffset !== undefined) params.polygonOffset = o.polygonOffset;
    if (o.polygonOffsetFactor !== undefined) params.polygonOffsetFactor = o.polygonOffsetFactor;
    if (o.polygonOffsetUnits !== undefined) params.polygonOffsetUnits = o.polygonOffsetUnits;

    const usePhong = Boolean(o.usePhong || o.shininess !== undefined || o.specular !== undefined);
    if (usePhong) {
      if (o.shininess !== undefined) params.shininess = o.shininess;
      if (o.specular !== undefined) params.specular = o.specular;
    }

    const mat = usePhong
      ? new THREE.MeshPhongMaterial(params)
      : new THREE.MeshLambertMaterial(params);

    const hasCustomSnap = typeof o.snapX === 'number' || typeof o.snapY === 'number';
    const snapX = typeof o.snapX === 'number' ? o.snapX : DEFAULT_SNAP_X;
    const snapY = typeof o.snapY === 'number' ? o.snapY : DEFAULT_SNAP_Y;

    mat.customProgramCacheKey = function () {
      return hasCustomSnap ? ('psx_snap_' + snapX + '_' + snapY + '_bayer5') : 'psx_snap_shared_bayer5';
    };

    mat.onBeforeCompile = function (shader) {
      shader.uniforms.uPsxSnap = { value: hasCustomSnap ? new THREE.Vector2(snapX, snapY) : sharedSnapRes };

      shader.vertexShader = 'uniform vec2 uPsxSnap;\n' + shader.vertexShader;
      shader.vertexShader = shader.vertexShader.replace(
        '#include <project_vertex>',
        [
          '#include <project_vertex>',
          'if (gl_Position.w > 0.001) {',
          '  vec4 psxSnapped = gl_Position;',
          '  psxSnapped.xyz = gl_Position.xyz / gl_Position.w;',
          '  psxSnapped.x = floor(uPsxSnap.x * psxSnapped.x + 0.5) / uPsxSnap.x;',
          '  psxSnapped.y = floor(uPsxSnap.y * psxSnapped.y + 0.5) / uPsxSnap.y;',
          '  psxSnapped.xyz *= gl_Position.w;',
          '  gl_Position = psxSnapped;',
          '}'
        ].join('\n')
      );

      shader.fragmentShader = BAYER_GLSL + '\n' + shader.fragmentShader;
      shader.fragmentShader = shader.fragmentShader.replace(
        '#include <dithering_fragment>',
        [
          '#include <dithering_fragment>',
          'float psxDither = psxBayer4x4(gl_FragCoord.xy) - 0.5;',
          'gl_FragColor.rgb = clamp(floor(gl_FragColor.rgb * 31.0 + psxDither + 0.5) / 31.0, 0.0, 1.0);'
        ].join('\n')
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
    makePSXMaterial: makePSXMaterial
  };
});

export default registry.PSXPipeline;
