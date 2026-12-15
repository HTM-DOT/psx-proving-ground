import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, lerp, hypot2 } from '../shared/math.js';

// A40 / P74: Centralized sky zenith color owned by volumetric_atmosphere.js (single authority; zero onBeforeRender race)
export const sharedSkyTop = (typeof THREE !== 'undefined') ? new THREE.Color(0x6d8db4) : { r: 0.427, g: 0.553, b: 0.706 };
export const sharedAtmosphereUniforms = {
  uSkyTopColor: { value: sharedSkyTop }
};

/**
 * Items 16, 17, 20: Volumetric PSX Clouds, Volumetric 3D Rain & Wheel Spray,
 * Day / Sunset / Night Cycle, and Persistent Ground Skidmarks & Oil Stains.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXVolumetricAtmosphere = api;
  }
})(registry, function () {
  'use strict';

  const BAYER4 = [
    0, 8, 2, 10,
    12, 4, 14, 6,
    3, 11, 1, 9,
    15, 7, 13, 5
  ];

  // Volumetric multi-lobe cloud puff texture with sunlit crown, soft underside shading & PSX Bayer dither
  function makeVolumetricCloudTex() {
    if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
    const S = 64;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const data = img.data;

    // 4 overlapping internal cloud sub-lobes for billowy cumulus silhouette
    const lobes = [
      { cx: 0.50, cy: 0.48, r: 0.36 },
      { cx: 0.34, cy: 0.56, r: 0.26 },
      { cx: 0.66, cy: 0.55, r: 0.27 },
      { cx: 0.50, cy: 0.35, r: 0.24 }
    ];

    for (let y = 0; y < S; y++) {
      const v = y / S;
      for (let x = 0; x < S; x++) {
        const u = x / S;
        let density = 0;
        for (let i = 0; i < lobes.length; i++) {
          const L = lobes[i];
          const dx = (u - L.cx) / L.r;
          const dy = (v - L.cy) / L.r;
          const d = Math.max(0, 1.0 - (dx * dx + dy * dy));
          density = Math.max(density, d);
        }
        const bayer = (BAYER4[((y & 3) << 2) | (x & 3)] + 0.5) / 16.0;
        const alpha = density > bayer * 0.42 ? clamp(Math.pow(density, 0.72) * 0.88, 0, 0.88) : 0;
        // Top-lit volumetric shading: sunlit crown (top) -> cool shaded underside (bottom)
        const sunGrad = clamp(1.12 - v * 0.46 + density * 0.14, 0.56, 1.0);
        const idx = (y * S + x) * 4;
        data[idx] = Math.round(250 * sunGrad);
        data[idx + 1] = Math.round(248 * sunGrad);
        data[idx + 2] = Math.round(244 * (sunGrad * 0.94 + 0.06));
        data[idx + 3] = Math.round(alpha * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  // Volumetric angled rain-sheet curtain texture (tiled vertically & horizontally)
  // C21: Upgraded to 256x256 with thin 1px streaks, smooth sine alpha envelope, and LinearFilter
  function makeVolumetricRainCurtainTex() {
    if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
    const W = 256, H = 256;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    // Thin 1px diagonal rain streaks with smooth alpha taper
    for (let i = 0; i < 136; i++) {
      const rx = (i * 73 + 11) % W;
      const ry = (i * 107 + 19) % H;
      const len = 18 + (i % 24);
      const baseAlpha = 0.24 + (i % 4) * 0.12;
      for (let s = 0; s < len; s++) {
        const a = baseAlpha * Math.sin(Math.PI * s / len);
        if (a <= 0.005) continue;
        const px = (rx + Math.floor(s * 0.18)) % W;
        const py = (ry + s) % H;
        ctx.fillStyle = 'rgba(188,214,232,' + a.toFixed(3) + ')';
        ctx.fillRect(px, py, 1, 1);
      }
    }
    // Subtle volumetric mist glow patches between rain shafts (soft radial gradients, no hard boxes)
    for (let m = 0; m < 12; m++) {
      const mx = (m * 83 + 17) % W;
      const my = (m * 59 + 29) % H;
      const rad = 24 + (m % 3) * 10;
      const grad = ctx.createRadialGradient(mx, my, 1, mx, my, rad);
      grad.addColorStop(0, 'rgba(175,202,222,0.10)');
      grad.addColorStop(0.55, 'rgba(165,192,212,0.04)');
      grad.addColorStop(1, 'rgba(165,192,212,0.0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(mx, my, rad, 0, Math.PI * 2);
      ctx.fill();
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(8, 4);
    tex.magFilter = THREE.LinearFilter;
    tex.minFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  function makeSprayPuffTex() {
    if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
    const S = 32;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const data = img.data;
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = (x - S * 0.5) / (S * 0.45);
        const dy = (y - S * 0.5) / (S * 0.45);
        const d = Math.max(0, 1.0 - (dx * dx + dy * dy));
        const bayer = (BAYER4[((y & 3) << 2) | (x & 3)] + 0.5) / 16.0;
        const a = d * d > bayer * 0.45 ? clamp(d * 0.62, 0, 0.62) : 0;
        const idx = (y * S + x) * 4;
        data[idx] = 198;
        data[idx + 1] = 216;
        data[idx + 2] = 228;
        data[idx + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  function createVolumetricAtmosphere(scene, lights) {
    const group = (typeof THREE !== 'undefined') ? new THREE.Group() : null;
    if (group) {
      group.name = 'VolumetricAtmosphere';
      if (scene) scene.add(group);
    }

    let indoorMode = false;
    function setIndoorMode(on) {
      indoorMode = !!on;
      if (group) group.visible = !indoorMode;
      if (rainGroup && indoorMode) rainGroup.visible = false;
    }

    const state = {
      timeMode: 'day', // 'day' | 'sunset' | 'night' | 'fog' | 'auto'
      cycleT: 0.0,     // 0=day, 0.33=sunset, 0.66=night
      rainActive: false,
      rainIntensity: 0.0,
      fogActive: false,
      isDark: false
    };

    // --- 1. PROP-45 & PROP-46: Instanced Volumetric 3D PSX Clouds (1 InstancedMesh + distance fade + 5-bit Bayer) ---
    const cloudClusters = [];
    const cloudFadeUniforms = {
      uCloudFadeStart: { value: 480.0 },
      uCloudFadeEnd: { value: 680.0 },
      uCloudOpacity: { value: 1.0 }
    };
    const cloudMat = (typeof THREE !== 'undefined')
      ? new THREE.MeshBasicMaterial({
          map: makeVolumetricCloudTex(),
          color: 0xffffff,
          transparent: true,
          opacity: 0.84,
          depthWrite: false,
          fog: true,
          side: THREE.DoubleSide
        })
      : null;

    if (cloudMat) {
      cloudMat.customProgramCacheKey = function () { return 'psx_inst_cloud_fade_bayer5_v2'; };
      cloudMat.onBeforeCompile = function (shader) {
        shader.uniforms.uCloudFadeStart = cloudFadeUniforms.uCloudFadeStart;
        shader.uniforms.uCloudFadeEnd = cloudFadeUniforms.uCloudFadeEnd;
        shader.uniforms.uCloudOpacity = cloudFadeUniforms.uCloudOpacity;
        shader.vertexShader = 'varying float vCloudDist;\n' + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvCloudDist = length(mvPosition.xyz);'
        );
        const bayerGlsl = (registry.PSXPipeline && registry.PSXPipeline.BAYER_GLSL)
          ? registry.PSXPipeline.BAYER_GLSL
          : 'float psxBayer4x4(vec2 p){vec2 c=floor(mod(p,4.0));vec2 b0=mod(c,2.0);vec2 b1=floor(c*0.5);return (abs(b0.x-b0.y)*8.0+b0.y*4.0+abs(b1.x-b1.y)*2.0+b1.y)/16.0;}';
        shader.fragmentShader = 'varying float vCloudDist;\nuniform float uCloudFadeStart;\nuniform float uCloudFadeEnd;\nuniform float uCloudOpacity;\n'
          + bayerGlsl + '\n' + shader.fragmentShader;
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <dithering_fragment>',
          [
            '#include <dithering_fragment>',
            'float cloudFade = 1.0 - smoothstep(uCloudFadeStart, uCloudFadeEnd, vCloudDist);',
            'gl_FragColor.a *= cloudFade * uCloudOpacity;',
            'if (gl_FragColor.a <= 0.002) discard;',
            'float psxCloudDither = psxBayer4x4(gl_FragCoord.xy) - 0.5;',
            'gl_FragColor.rgb = clamp(floor(gl_FragColor.rgb * 31.0 + psxCloudDither + 0.5) / 31.0, 0.0, 1.0);'
          ].join('\n')
        );
      };
    }

    let cloudInstMesh = null;
    const _cMat = (typeof THREE !== 'undefined') ? new THREE.Matrix4() : null;
    const _cPos = (typeof THREE !== 'undefined') ? new THREE.Vector3() : null;
    const _cScale = (typeof THREE !== 'undefined') ? new THREE.Vector3() : null;
    const _cQuat = (typeof THREE !== 'undefined') ? new THREE.Quaternion() : null;

    if (group && cloudMat) {
      let seed = 1337;
      function rnd() {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      }

      let totalPuffs = 0;
      for (let i = 0; i < 24; i++) {
        const cx = (rnd() - 0.5) * 1920;
        const cy = 240 + rnd() * 80;
        const cz = (rnd() - 0.5) * 1920;
        const puffCount = 5 + (i % 3);
        const puffs = [];
        for (let p = 0; p < puffCount; p++) {
          const w = 44 + rnd() * 42;
          const h = 24 + rnd() * 20;
          puffs.push({
            instIdx: totalPuffs++,
            ox: (rnd() - 0.5) * 54,
            oy: (rnd() - 0.35) * 13,
            oz: (rnd() - 0.5) * 38,
            w: w,
            h: h
          });
        }
        cloudClusters.push({ x: cx, y: cy, z: cz, puffs: puffs, speedX: 1.8 + rnd() * 2.4, speedZ: 0.4 + rnd() * 0.8 });
      }
      cloudInstMesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1), cloudMat, totalPuffs);
      cloudInstMesh.name = 'VolumetricClouds';
      cloudInstMesh.frustumCulled = false;
      for (let i = 0; i < cloudClusters.length; i++) {
        const cl = cloudClusters[i];
        for (let p = 0; p < cl.puffs.length; p++) {
          const pf = cl.puffs[p];
          _cMat.compose(_cPos.set(cl.x + pf.ox, cl.y + pf.oy, cl.z + pf.oz), _cQuat, _cScale.set(pf.w, pf.h, 1));
          cloudInstMesh.setMatrixAt(pf.instIdx, _cMat);
        }
      }
      cloudInstMesh.instanceMatrix.needsUpdate = true;
      group.add(cloudInstMesh);
    }

    // Soft radial overhead rain-canopy texture so looking straight up never reveals a 12-gon sky hole
    function makeOverheadRainCapTex() {
      if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
      const S = 64;
      const c = document.createElement('canvas');
      c.width = S; c.height = S;
      const ctx = c.getContext('2d');
      const g = ctx.createRadialGradient(S * 0.5, S * 0.5, 2, S * 0.5, S * 0.5, S * 0.5);
      g.addColorStop(0.0, 'rgba(182,208,226,0.22)');
      g.addColorStop(0.6, 'rgba(176,202,222,0.16)');
      g.addColorStop(1.0, 'rgba(165,192,212,0.0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, S, S);
      const tex = new THREE.CanvasTexture(c);
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      return tex;
    }

    // --- 2. Volumetric 3D Rain Curtains + Volumetric Wheel Spray ---
    const rainGroup = (typeof THREE !== 'undefined') ? new THREE.Group() : null;
    const rainTex = makeVolumetricRainCurtainTex();
    if (rainTex) {
      rainTex.repeat.set(8, 4);
      rainTex.needsUpdate = true;
    }
    const rainTexFar = rainTex ? rainTex.clone() : null;
    if (rainTexFar) {
      rainTexFar.repeat.set(14, 6);
      rainTexFar.needsUpdate = true;
    }
    const rainTexOuter = rainTexFar ? rainTexFar.clone() : null;
    if (rainTexOuter) {
      rainTexOuter.repeat.set(20, 8);
      rainTexOuter.needsUpdate = true;
    }
    const rainCapTex = makeOverheadRainCapTex();
    // A39 / P73: Preallocated rain shelter occlusion uniforms (up to 8 nearest shelter boxes, zero per-frame GC)
    const MAX_RAIN_SHELTERS = 8;
    const _shelterVecs = [];
    const _shelterRoofs = new Float32Array(MAX_RAIN_SHELTERS);
    for (let i = 0; i < MAX_RAIN_SHELTERS; i++) {
      _shelterVecs.push(typeof THREE !== 'undefined' ? new THREE.Vector4(0, 0, -1, -1) : { x: 0, y: 0, z: -1, w: -1 });
      _shelterRoofs[i] = -1e6;
    }
    const rainShelterUniforms = {
      uShelters: { value: _shelterVecs },
      uShelterRoof: { value: _shelterRoofs },
      uShelterCount: { value: 0 }
    };

    function setRainShelters(boxes) {
      let count = 0;
      if (boxes && boxes.length) {
        const n = Math.min(MAX_RAIN_SHELTERS, boxes.length);
        for (let i = 0; i < n; i++) {
          const b = boxes[i];
          if (!b) continue;
          const cx = Number.isFinite(b.cx) ? b.cx : 0;
          const cz = Number.isFinite(b.cz) ? b.cz : 0;
          const hx = Number.isFinite(b.hx) ? Math.max(0, b.hx) : 0;
          const hz = Number.isFinite(b.hz) ? Math.max(0, b.hz) : 0;
          const yRoof = Number.isFinite(b.yRoof) ? b.yRoof : -1e6;
          if (typeof _shelterVecs[count].set === 'function') {
            _shelterVecs[count].set(cx, cz, hx, hz);
          } else {
            _shelterVecs[count].x = cx; _shelterVecs[count].y = cz;
            _shelterVecs[count].z = hx; _shelterVecs[count].w = hz;
          }
          _shelterRoofs[count] = yRoof;
          count++;
        }
      }
      for (let i = count; i < MAX_RAIN_SHELTERS; i++) {
        if (typeof _shelterVecs[i].set === 'function') _shelterVecs[i].set(0, 0, -1, -1);
        else { _shelterVecs[i].x = 0; _shelterVecs[i].y = 0; _shelterVecs[i].z = -1; _shelterVecs[i].w = -1; }
        _shelterRoofs[i] = -1e6;
      }
      rainShelterUniforms.uShelterCount.value = count;
      return count;
    }

    function applyRainShelterShader(mat, keyTag) {
      if (!mat) return mat;
      mat.customProgramCacheKey = function () { return keyTag; };
      mat.onBeforeCompile = function (shader) {
        shader.uniforms.uShelters = rainShelterUniforms.uShelters;
        shader.uniforms.uShelterRoof = rainShelterUniforms.uShelterRoof;
        shader.uniforms.uShelterCount = rainShelterUniforms.uShelterCount;
        shader.vertexShader = 'varying vec3 vRainWorldPos;\n' + shader.vertexShader;
        shader.vertexShader = shader.vertexShader.replace(
          '#include <project_vertex>',
          'vRainWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;\n#include <project_vertex>'
        );
        shader.fragmentShader = [
          'varying vec3 vRainWorldPos;',
          'uniform vec4 uShelters[8];',
          'uniform float uShelterRoof[8];',
          'uniform int uShelterCount;',
          shader.fragmentShader
        ].join('\n');
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <map_fragment>',
          [
            'for (int si = 0; si < 8; si++) {',
            '  if (si >= uShelterCount) break;',
            '  vec4 sh = uShelters[si];',
            '  if (vRainWorldPos.y < uShelterRoof[si] && abs(vRainWorldPos.x - sh.x) <= sh.z && abs(vRainWorldPos.z - sh.y) <= sh.w) {',
            '    discard;',
            '  }',
            '}',
            '#include <map_fragment>'
          ].join('\n')
        );
      };
      return mat;
    }

    const rainMats = [];
    const rainCapMats = [];
    const innerRainMeshes = [];
    const rainGeos = [];
    const sprayPool = [];
    let sprayGeo = null;
    let sprayMat = null;
    let sprayTex = null;
    let sprayInstMesh = null;
    const MAX_SPRAYS = 24;
    const _spMat = (typeof THREE !== 'undefined') ? new THREE.Matrix4() : null;
    const _spPos = (typeof THREE !== 'undefined') ? new THREE.Vector3() : null;
    const _spScale = (typeof THREE !== 'undefined') ? new THREE.Vector3() : null;
    const _spQuat = (typeof THREE !== 'undefined') ? new THREE.Quaternion() : null;

    if (group && rainGroup && typeof THREE !== 'undefined') {
      rainGroup.name = 'VolumetricRain';
      rainGroup.visible = false;

      // 3 nested volumetric rain cylinders with independent cloned textures + overhead caps
      const radii = [10, 22, 38];
      const heights = [26, 34, 46];
      const texList = [rainTex, rainTexFar, rainTexOuter];
      for (let i = 0; i < radii.length; i++) {
        const tex = texList[i];
        const mat = new THREE.MeshBasicMaterial({
          map: tex,
          color: 0xc2dced,
          transparent: true,
          opacity: 0.42 - i * 0.08,
          depthWrite: false,
          side: THREE.BackSide
        });
        applyRainShelterShader(mat, 'rain_shelter_cyl');
        if (registry.PSXPipeline && registry.PSXPipeline.applyPSXDitherToMaterial) {
          registry.PSXPipeline.applyPSXDitherToMaterial(mat, 'rain');
        }
        rainMats.push({ mat: mat, tex: tex, speed: 2.8 + i * 0.8 });
        const cylGeo = new THREE.CylinderGeometry(radii[i], radii[i], heights[i], 16, 1, true);
        rainGeos.push(cylGeo);
        const cyl = new THREE.Mesh(cylGeo, mat);
        cyl.position.y = 0;
        // PROP-59: Back-to-front sorting across 3 concentric rain cylinders starting at 8 (sea=1, decals=2, smoke=5, rain=8..10)
        cyl.renderOrder = 8 + (radii.length - 1 - i);
        rainGroup.add(cyl);
        if (i === 0) innerRainMeshes.push(cyl);

        // Overhead rain canopy disc closing the top opening cleanly
        const capMat = new THREE.MeshBasicMaterial({
          map: rainCapTex,
          color: 0xc2dced,
          transparent: true,
          opacity: 0.28 - i * 0.05,
          depthWrite: false,
          side: THREE.FrontSide
        });
        applyRainShelterShader(capMat, 'rain_shelter_cap');
        if (registry.PSXPipeline && registry.PSXPipeline.applyPSXDitherToMaterial) {
          registry.PSXPipeline.applyPSXDitherToMaterial(capMat, 'rain_cap');
        }
        rainCapMats.push({ mat: capMat, baseOp: 0.28 - i * 0.05 });
        const capGeo = new THREE.CircleGeometry(radii[i] * 1.04, 16);
        rainGeos.push(capGeo);
        const cap = new THREE.Mesh(capGeo, capMat);
        cap.rotation.x = Math.PI * 0.5;
        cap.position.y = heights[i] * 0.5;
        cap.renderOrder = cyl.renderOrder;
        rainGroup.add(cap);
        if (i === 0) innerRainMeshes.push(cap);
      }
      group.add(rainGroup);

      // PROP-102: Merged volumetric wheel-spray mist plumes (24 separate meshes -> 1 InstancedMesh)
      sprayTex = makeSprayPuffTex();
      sprayGeo = new THREE.PlaneGeometry(1.4, 1.2);
      sprayMat = new THREE.MeshBasicMaterial({
        map: sprayTex,
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
        fog: true,
        side: THREE.DoubleSide
      });
      if (registry.PSXPipeline && registry.PSXPipeline.applyPSXDitherToMaterial) {
        registry.PSXPipeline.applyPSXDitherToMaterial(sprayMat, 'spray');
      }
      sprayInstMesh = new THREE.InstancedMesh(sprayGeo, sprayMat, MAX_SPRAYS);
      sprayInstMesh.name = 'VolumetricWheelSpray';
      sprayInstMesh.count = 0;
      sprayInstMesh.visible = false;
      sprayInstMesh.frustumCulled = false;
      sprayInstMesh.renderOrder = 7;
      group.add(sprayInstMesh);
      for (let i = 0; i < MAX_SPRAYS; i++) {
        sprayPool.push({ active: false, x: 0, y: 0, z: 0, life: 0, maxLife: 0.45, vx: 0, vy: 0, vz: 0 });
      }
    }
    let sprayCursor = 0;

    // --- 3. Skidmarks & Oil Stains are owned exclusively by realism_fx.js (VIS-02) ---
    function clearDecals() {
      // No-op retained for API compatibility with main.js
    }

    function setTimeMode(mode) {
      if (mode === 'day' || mode === 'sunset' || mode === 'night' || mode === 'fog' || mode === 'auto') {
        state.timeMode = mode;
        state.fogActive = (mode === 'fog');
      }
      return state.timeMode;
    }

    function setRainActive(active) {
      state.rainActive = Boolean(active);
      return state.rainActive;
    }

    const _cSky = (typeof THREE !== 'undefined') ? new THREE.Color() : null;
    const _cSkyTop = (typeof THREE !== 'undefined') ? new THREE.Color() : null;
    const _cSun = (typeof THREE !== 'undefined') ? new THREE.Color() : null;
    const _cCloud = (typeof THREE !== 'undefined') ? new THREE.Color() : null;
    const _cRainBase = (typeof THREE !== 'undefined') ? new THREE.Color(0xc2dced) : null;
    const _cRainTint = (typeof THREE !== 'undefined') ? new THREE.Color() : null;
    const _cRimDay = (typeof THREE !== 'undefined') ? new THREE.Color(0x7c97b5) : null;
    const _cRimNight = (typeof THREE !== 'undefined') ? new THREE.Color(0x22324d) : null;
    // C17: Reusable atmosphere uniform payload to avoid per-frame object literal allocations
    const _atmoUniformPayload = {
      skyTop: undefined,
      skyHorizon: undefined,
      wetness: 0,
      nightFactor: 0
    };
    // C17: Cloud sort/upload throttle state
    let cloudFrameCounter = 0;
    let cloudAccumDt = 0;
    let lastCloudCamX = NaN;
    let lastCloudCamY = NaN;
    let lastCloudCamZ = NaN;

    function tintRainMaterials(fogColor, nightFactor) {
      if (!_cRainTint || !_cRainBase) return;
      _cRainTint.copy(_cRainBase);
      if (fogColor && nightFactor > 0.001) {
        _cRainTint.lerp(fogColor, clamp(nightFactor * 0.82, 0, 0.85));
      }
      for (let i = 0; i < rainMats.length; i++) rainMats[i].mat.color.copy(_cRainTint);
      for (let i = 0; i < rainCapMats.length; i++) rainCapMats[i].mat.color.copy(_cRainTint);
    }

    function applySkyPalette(dayT, rainK) {
      if (!scene || !_cSky) return;
      const presetActive = Boolean(scene.userData.weatherPreset) && state.timeMode !== 'auto';

      // When an explicit sandbox_weather.js preset is active, preserve its sky/fog/lights
      // and only tint clouds (plus gentle rain darkening if volumetric rain is toggled on).
      if (presetActive) {
        if (cloudMat) {
          let cloudR = 1.0, cloudG = 0.99, cloudB = 0.97;
          if (scene.userData.weatherPreset === 'sunset') {
            cloudR = 1.0; cloudG = 0.72; cloudB = 0.54;
          } else if (scene.userData.weatherPreset === 'night') {
            cloudR = 0.24; cloudG = 0.28; cloudB = 0.42;
          } else if (scene.userData.weatherPreset === 'fog') {
            cloudR = 0.74; cloudG = 0.78; cloudB = 0.82;
          }
          if (rainK > 0.01) {
            cloudR = lerp(cloudR, 0.44, rainK * 0.75);
            cloudG = lerp(cloudG, 0.48, rainK * 0.75);
            cloudB = lerp(cloudB, 0.54, rainK * 0.75);
          }
          _cCloud.setRGB(cloudR, cloudG, cloudB);
          cloudMat.color.copy(_cCloud);
          cloudMat.opacity = 0.80 + rainK * 0.14;
        }
        if (scene.fog && typeof scene.userData.weatherFogNear === 'number' && typeof scene.userData.weatherFogFar === 'number') {
          scene.fog.near = lerp(scene.userData.weatherFogNear, scene.userData.weatherFogNear * 0.65, rainK);
          scene.fog.far = lerp(scene.userData.weatherFogFar, scene.userData.weatherFogFar * 0.72, rainK);
        }
        const isPresetRain = scene.userData.weatherPreset === 'rain';
        const isPresetFog = scene.userData.weatherPreset === 'fog' || state.timeMode === 'fog';
        state.fogActive = isPresetFog;
        // A39 / P72: sandbox_weather.js is the single authority on weatherFogNear/weatherFogFar (no redundant *0.45/*0.55 pass)
        if (isPresetFog && cloudMat) {
          cloudMat.opacity = 0.90;
        }
        const effWet = Math.max(rainK, isPresetRain ? 0.85 : (isPresetFog ? 0.22 : 0.0));
        const effNight = scene.userData.weatherPreset === 'night' ? 1.0 : (scene.userData.weatherPreset === 'sunset' ? 0.35 : 0.0);
        tintRainMaterials(scene.fog ? scene.fog.color : null, effNight);
        const skyTopCol = (scene.background && scene.background.isColor)
          ? scene.background
          : (scene.fog ? scene.fog.color : null);
        if (skyTopCol && typeof sharedSkyTop.copy === 'function') {
          sharedSkyTop.copy(skyTopCol);
        }
        if (registry.PSXPipeline && registry.PSXPipeline.setAtmosphereUniforms) {
          _atmoUniformPayload.skyTop = sharedSkyTop;
          _atmoUniformPayload.skyHorizon = scene.fog ? scene.fog.color : undefined;
          _atmoUniformPayload.wetness = effWet;
          _atmoUniformPayload.nightFactor = effNight;
          registry.PSXPipeline.setAtmosphereUniforms(_atmoUniformPayload);
        }
        state.isDark = dayT >= 0.42 || scene.userData.weatherPreset === 'night';
        return;
      }

      // dayT: 0 = bright afternoon day, 0.5 = golden sunset, 1.0 = moonlit night
      let skyR, skyG, skyB, topR, topG, topB, sunR, sunG, sunB, sunInt, sunY, cloudR, cloudG, cloudB;
      if (dayT <= 0.5) {
        const k = dayT * 2.0;
        skyR = lerp(0.62, 0.84, k); skyG = lerp(0.70, 0.46, k); skyB = lerp(0.77, 0.34, k);
        topR = lerp(0.24, 0.28, k); topG = lerp(0.44, 0.24, k); topB = lerp(0.72, 0.44, k);
        sunR = lerp(1.00, 1.00, k); sunG = lerp(0.90, 0.56, k); sunB = lerp(0.75, 0.28, k);
        sunInt = lerp(0.98, 0.84, k);
        sunY = lerp(180, 26, k);
        cloudR = lerp(1.00, 1.00, k); cloudG = lerp(0.99, 0.72, k); cloudB = lerp(0.97, 0.54, k);
      } else {
        const k = (dayT - 0.5) * 2.0;
        skyR = lerp(0.84, 0.08, k); skyG = lerp(0.46, 0.11, k); skyB = lerp(0.34, 0.19, k);
        topR = lerp(0.28, 0.03, k); topG = lerp(0.24, 0.05, k); topB = lerp(0.44, 0.12, k);
        sunR = lerp(1.00, 0.46, k); sunG = lerp(0.56, 0.58, k); sunB = lerp(0.28, 0.84, k);
        sunInt = lerp(0.84, 0.38, k);
        sunY = lerp(26, 68, k);
        cloudR = lerp(1.00, 0.24, k); cloudG = lerp(0.72, 0.28, k); cloudB = lerp(0.54, 0.42, k);
      }

      // Stormy overcast darkening during volumetric rain
      if (rainK > 0.01) {
        skyR = lerp(skyR, skyR * 0.52 + 0.14, rainK);
        skyG = lerp(skyG, skyG * 0.55 + 0.16, rainK);
        skyB = lerp(skyB, skyB * 0.60 + 0.19, rainK);
        topR = lerp(topR, topR * 0.50 + 0.12, rainK);
        topG = lerp(topG, topG * 0.54 + 0.14, rainK);
        topB = lerp(topB, topB * 0.58 + 0.17, rainK);
        sunInt *= (1.0 - rainK * 0.42);
        cloudR = lerp(cloudR, 0.44, rainK * 0.75);
        cloudG = lerp(cloudG, 0.48, rainK * 0.75);
        cloudB = lerp(cloudB, 0.54, rainK * 0.75);
      }

      _cSky.setRGB(skyR, skyG, skyB);
      if (_cSkyTop) _cSkyTop.setRGB(topR, topG, topB);
      if (scene.background && scene.background.copy) scene.background.copy(_cSky);
      const isFogMode = state.timeMode === 'fog';
      state.fogActive = isFogMode;
      if (isFogMode) {
        skyR = lerp(skyR, 0.62, 0.78);
        skyG = lerp(skyG, 0.66, 0.78);
        skyB = lerp(skyB, 0.70, 0.78);
        topR = lerp(topR, 0.56, 0.78);
        topG = lerp(topG, 0.61, 0.78);
        topB = lerp(topB, 0.66, 0.78);
        sunInt *= 0.62;
        cloudR = lerp(cloudR, 0.74, 0.75);
        cloudG = lerp(cloudG, 0.78, 0.75);
        cloudB = lerp(cloudB, 0.82, 0.75);
        _cSky.setRGB(skyR, skyG, skyB);
        if (_cSkyTop) _cSkyTop.setRGB(topR, topG, topB);
        if (scene.background && scene.background.copy) scene.background.copy(_cSky);
      }
      if (scene.fog) {
        scene.fog.color.copy(_cSky);
        const fogK = scene.userData.fogScale || 1;
        const baseNear = typeof scene.userData.baseFogNear === 'number' ? scene.userData.baseFogNear : (48 * fogK);
        const baseFar = typeof scene.userData.baseFogFar === 'number' ? scene.userData.baseFogFar : (195 * fogK);
        if (isFogMode) {
          scene.fog.near = baseNear * 0.28;
          scene.fog.far = baseFar * 0.42;
        } else {
          scene.fog.near = lerp(baseNear, baseNear * 0.48, Math.min(1, rainK * 0.8 + (dayT > 0.7 ? 0.25 : 0)));
          scene.fog.far = lerp(baseFar, baseFar * 0.60, Math.min(1, rainK * 0.75 + (dayT > 0.7 ? 0.2 : 0)));
        }
      }
      if (lights && lights.sun) {
        _cSun.setRGB(sunR, sunG, sunB);
        lights.sun.color.copy(_cSun);
        // PROP-27: Smooth twilight shadow/sun attenuation as sun dips near horizon
        const sunFade = (typeof scene.userData.sunShadowFade === 'number') ? scene.userData.sunShadowFade : 1.0;
        lights.sun.intensity = sunInt * lerp(0.72, 1.0, sunFade);
        // PROP-26: Keep sunOffset normalized at constant SUN_DIST = 260 m even at sunset
        const baseOx = 78, baseOz = 52;
        const sunLen = Math.hypot(baseOx, sunY, baseOz) || 1;
        const sunScale = 260.0 / sunLen;
        if (scene.userData.sunOffset) {
          scene.userData.sunOffset.x = baseOx * sunScale;
          scene.userData.sunOffset.y = sunY * sunScale;
          scene.userData.sunOffset.z = baseOz * sunScale;
        } else {
          lights.sun.position.set(baseOx * sunScale, sunY * sunScale, baseOz * sunScale);
        }
      }
      const nightK = clamp((dayT - 0.42) / 0.58, 0, 1);
      if (lights && lights.hemi) {
        // PROP-38: Keep night hemi bounce readable (never #000000 crush)
        lights.hemi.intensity = lerp(0.56, 0.34, nightK) * (1 - rainK * 0.22);
        if (scene && scene.userData) scene.userData.baseHemiIntensity = lights.hemi.intensity;
      }
      if (lights && lights.rim) {
        lights.rim.intensity = lerp(0.20, 0.06, nightK);
        if (scene && scene.userData) scene.userData.baseRimIntensity = lights.rim.intensity;
        if (_cRimDay && _cRimNight) {
          lights.rim.color.copy(_cRimDay).lerp(_cRimNight, nightK);
        }
      }
      tintRainMaterials(scene.fog ? scene.fog.color : _cSky, nightK);
      if ((_cSkyTop || _cSky) && typeof sharedSkyTop.copy === 'function') {
        sharedSkyTop.copy(_cSkyTop || _cSky);
      }
      if (registry.PSXPipeline && registry.PSXPipeline.setAtmosphereUniforms) {
        _atmoUniformPayload.skyTop = sharedSkyTop;
        _atmoUniformPayload.skyHorizon = _cSky;
        _atmoUniformPayload.wetness = rainK;
        _atmoUniformPayload.nightFactor = nightK;
        registry.PSXPipeline.setAtmosphereUniforms(_atmoUniformPayload);
      }
      if (cloudMat) {
        _cCloud.setRGB(cloudR, cloudG, cloudB);
        cloudMat.color.copy(_cCloud);
        cloudMat.opacity = 0.80 + rainK * 0.14;
      }
      state.isDark = dayT >= 0.42;
    }

    function isSheltered(x, y, z, track) {
      if (!track) return false;
      const cols = typeof track.collidersNear === 'function'
        ? track.collidersNear(x, z)
        : (track.colliders || null);
      if (!cols || !cols.length) return false;
      for (let i = 0; i < cols.length; i++) {
        const c = cols[i];
        if (!c) continue;
        // PROP-106: Rotated OBB local-space check (respects collider yaw for bridges/awnings/overhangs)
        const dx = x - c.cx;
        const dz = z - c.cz;
        const yaw = c.yaw || 0;
        let lx = dx, lz = dz;
        if (yaw !== 0) {
          const co = Math.cos(yaw), si = Math.sin(yaw);
          lx = dx * co - dz * si;
          lz = dx * si + dz * co;
        }
        if (Math.abs(lx) <= c.hx && Math.abs(lz) <= c.hz) {
          const roofBot = c.cy - c.hy;
          const roofTop = c.cy + c.hy;
          if (roofBot > y + 0.35 && roofBot < y + 32 && roofTop > y + 1.0) {
            return true;
          }
        }
      }
      return false;
    }

    function update(dt, playerSim, camera, track, camIndex) {
      const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));

      // Smooth rain intensity transition
      const rainTarget = state.rainActive ? 1.0 : 0.0;
      state.rainIntensity += (rainTarget - state.rainIntensity) * Math.min(1, stepDt * 2.2);

      // Day / Sunset / Night sky & lighting cycle
      let dayT = 0.0;
      if (state.timeMode === 'sunset') dayT = 0.5;
      else if (state.timeMode === 'night') dayT = 1.0;
      else if (state.timeMode === 'auto') {
        state.cycleT = (state.cycleT + stepDt / 48.0) % 2.0;
        dayT = state.cycleT <= 1.0 ? state.cycleT : (2.0 - state.cycleT);
      }
      if (indoorMode) {
        if (group) group.visible = false;
        if (rainGroup) rainGroup.visible = false;
        return state;
      }
      if (group) group.visible = true;
      applySkyPalette(dayT, state.rainIntensity);

      // PROP-46: Drift instanced volumetric 3D clouds & sync smooth distance fade before camera.far
      const windBoost = 1.0 + state.rainIntensity * 2.2;
      const camX = camera ? camera.position.x : (playerSim ? playerSim.pos.x : 0);
      const camY = camera ? camera.position.y : (playerSim ? playerSim.pos.y : 0);
      const camZ = camera ? camera.position.z : (playerSim ? playerSim.pos.z : 0);
      if (camera && camera.far > 100) {
        cloudFadeUniforms.uCloudFadeStart.value = camera.far * 0.68;
        cloudFadeUniforms.uCloudFadeEnd.value = camera.far * 0.92;
      }
      const CLOUD_R = 960;
      const CLOUD_SPAN = 1920;
      if (cloudInstMesh && _cMat) {
        // A39 / P72: Smooth cloud opacity fade smoothstep(140.0, 280.0, scene.fog.far) instead of hard 220m pop-out
        const curFogFar = (scene && scene.fog && typeof scene.fog.far === 'number') ? scene.fog.far : 680.0;
        const tCloud = clamp((curFogFar - 140.0) / (280.0 - 140.0), 0.0, 1.0);
        const smoothCloudOp = tCloud * tCloud * (3.0 - 2.0 * tCloud);
        cloudFadeUniforms.uCloudOpacity.value = smoothCloudOp;
        const hideClouds = smoothCloudOp <= 0.001;
        cloudInstMesh.visible = !hideClouds;
        if (!hideClouds) {
          cloudAccumDt = Math.min(0.25, cloudAccumDt + stepDt);
          cloudFrameCounter++;
          const camDeltaSq = Number.isFinite(lastCloudCamX)
            ? ((camX - lastCloudCamX) * (camX - lastCloudCamX) +
               (camY - lastCloudCamY) * (camY - lastCloudCamY) +
               (camZ - lastCloudCamZ) * (camZ - lastCloudCamZ))
            : Infinity;
          // C17: Throttle cloud sort + instanceMatrix GPU upload to every 4 frames or >2m camera jump
          const shouldRefreshClouds = !cloudInstMesh._sortedPuffs || (cloudFrameCounter % 4 === 0) || camDeltaSq > 4.0;
          if (shouldRefreshClouds) {
            const driftDt = cloudAccumDt;
            cloudAccumDt = 0;
            lastCloudCamX = camX;
            lastCloudCamY = camY;
            lastCloudCamZ = camZ;
            if (camera && camera.quaternion) _cQuat.copy(camera.quaternion);
            if (!cloudInstMesh._sortedPuffs) {
              const flat = [];
              for (let i = 0; i < cloudClusters.length; i++) {
                const cl = cloudClusters[i];
                for (let p = 0; p < cl.puffs.length; p++) {
                  flat.push({ cl: cl, pf: cl.puffs[p], distSq: 0 });
                }
              }
              cloudInstMesh._sortedPuffs = flat;
            }
            for (let i = 0; i < cloudClusters.length; i++) {
              const cl = cloudClusters[i];
              cl.x += cl.speedX * windBoost * driftDt;
              cl.z += cl.speedZ * windBoost * driftDt;
              const dx = cl.x - camX;
              if (dx > CLOUD_R) cl.x -= Math.ceil((dx - CLOUD_R) / CLOUD_SPAN) * CLOUD_SPAN;
              else if (dx < -CLOUD_R) cl.x += Math.ceil((-CLOUD_R - dx) / CLOUD_SPAN) * CLOUD_SPAN;
              const dz = cl.z - camZ;
              if (dz > CLOUD_R) cl.z -= Math.ceil((dz - CLOUD_R) / CLOUD_SPAN) * CLOUD_SPAN;
              else if (dz < -CLOUD_R) cl.z += Math.ceil((-CLOUD_R - dz) / CLOUD_SPAN) * CLOUD_SPAN;
            }
            // A37: Sort transparent cloud puffs back-to-front by camera distance (zero-alloc insertion sort)
            const sortedPuffs = cloudInstMesh._sortedPuffs;
            for (let i = 0; i < sortedPuffs.length; i++) {
              const it = sortedPuffs[i];
              const px = it.cl.x + it.pf.ox - camX;
              const py = it.cl.y + it.pf.oy - camY;
              const pz = it.cl.z + it.pf.oz - camZ;
              it.distSq = px * px + py * py + pz * pz;
            }
            for (let i = 1; i < sortedPuffs.length; i++) {
              const key = sortedPuffs[i];
              const kd = key.distSq;
              let j = i - 1;
              while (j >= 0 && sortedPuffs[j].distSq < kd) {
                sortedPuffs[j + 1] = sortedPuffs[j];
                j--;
              }
              sortedPuffs[j + 1] = key;
            }
            for (let i = 0; i < sortedPuffs.length; i++) {
              const it = sortedPuffs[i];
              _cMat.compose(
                _cPos.set(it.cl.x + it.pf.ox, it.cl.y + it.pf.oy, it.cl.z + it.pf.oz),
                _cQuat,
                _cScale.set(it.pf.w, it.pf.h, 1)
              );
              cloudInstMesh.setMatrixAt(i, _cMat);
            }
            cloudInstMesh.instanceMatrix.needsUpdate = true;
          }
        }
      }

      // PROP-89 & PROP-87: Anchor 3D rain curtains to camera.position, check isSheltered,
      // and hide the inner 10 m cylinder in cockpit view (camIndex === 2) to prevent rain doubling
      if (rainGroup) {
        const underRoof = state.rainIntensity > 0.03 ? isSheltered(camX, camY, camZ, track) : false;
        state.isSheltered = underRoof;
        const rainVisScale = underRoof ? 0.08 : 1.0;
        const showRain = state.rainIntensity > 0.03;
        rainGroup.visible = showRain;
        const hideInner = (camIndex === 2) || underRoof;
        for (let m = 0; m < innerRainMeshes.length; m++) {
          innerRainMeshes[m].visible = !hideInner;
        }
        if (showRain) {
          rainGroup.position.set(camX, camY, camZ);
          for (let i = 0; i < rainMats.length; i++) {
            const rm = rainMats[i];
            if (rm.tex) {
              rm.tex.offset.y = (rm.tex.offset.y + stepDt * rm.speed) % 1.0;
              rm.tex.offset.x = (rm.tex.offset.x - stepDt * 0.25) % 1.0;
            }
            rm.mat.opacity = (0.44 - i * 0.08) * state.rainIntensity * rainVisScale;
          }
          for (let i = 0; i < rainCapMats.length; i++) {
            rainCapMats[i].mat.opacity = rainCapMats[i].baseOp * state.rainIntensity * (underRoof ? 0.0 : 1.0);
          }
        }
      }

      // PROP-102: Volumetric wheel-spray mist plumes in rain packed into 1 InstancedMesh
      if (playerSim && state.rainIntensity > 0.15 && sprayPool.length > 0 && sprayInstMesh) {
        const spd = hypot2(playerSim.vel.x, playerSim.vel.z);
        if (spd > 5.0 && Math.random() < clamp(spd / 22.0, 0.2, 0.9)) {
          const wi = (Math.random() < 0.5) ? 2 : 3;
          if (playerSim.wheelGrounded && playerSim.wheelGrounded[wi] && playerSim.wheelWorldPos) {
            const wp = playerSim.wheelWorldPos[wi];
            const sp = sprayPool[sprayCursor];
            sprayCursor = (sprayCursor + 1) % sprayPool.length;
            sp.active = true;
            sp.life = sp.maxLife;
            sp.x = wp.x;
            sp.y = wp.y + 0.32;
            sp.z = wp.z;
            sp.vx = playerSim.vel.x * 0.25 + (Math.random() - 0.5) * 1.6;
            sp.vy = 1.6 + Math.min(3.5, spd * 0.14);
            sp.vz = playerSim.vel.z * 0.25 + (Math.random() - 0.5) * 1.6;
          }
        }
      }
      if (sprayInstMesh && _spMat) {
        if (camera && camera.quaternion) _spQuat.copy(camera.quaternion);
        else _spQuat.set(0, 0, 0, 1);
        let activeSprays = 0;
        for (let i = 0; i < sprayPool.length; i++) {
          const sp = sprayPool[i];
          if (!sp.active) continue;
          sp.life -= stepDt;
          if (sp.life <= 0) {
            sp.active = false;
            continue;
          }
          sp.x += sp.vx * stepDt;
          sp.y += sp.vy * stepDt;
          sp.z += sp.vz * stepDt;
          sp.vy -= 4.2 * stepDt;
          const f = 1.0 - sp.life / sp.maxLife;
          const sc = 0.7 + f * 1.9;
          _spMat.compose(_spPos.set(sp.x, sp.y, sp.z), _spQuat, _spScale.set(sc, sc, 1));
          sprayInstMesh.setMatrixAt(activeSprays++, _spMat);
        }
        if (activeSprays > 0) {
          sprayInstMesh.count = activeSprays;
          sprayInstMesh.visible = true;
          sprayInstMesh.instanceMatrix.needsUpdate = true;
        } else {
          sprayInstMesh.count = 0;
          sprayInstMesh.visible = false;
        }
      }

      // Skidmarks & oil stains handled exclusively by realism_fx.js (VIS-02)

      return state;
    }

    function dispose() {
      if (cloudInstMesh) {
        if (group) group.remove(cloudInstMesh);
        if (cloudInstMesh.geometry) cloudInstMesh.geometry.dispose();
        if (typeof cloudInstMesh.dispose === 'function') cloudInstMesh.dispose();
        cloudInstMesh = null;
      }
      if (cloudMat) {
        if (cloudMat.map) cloudMat.map.dispose();
        cloudMat.dispose();
      }
      for (let i = 0; i < rainGeos.length; i++) rainGeos[i].dispose();
      rainGeos.length = 0;
      for (let i = 0; i < rainMats.length; i++) {
        if (rainMats[i].mat) rainMats[i].mat.dispose();
      }
      rainMats.length = 0;
      for (let i = 0; i < rainCapMats.length; i++) {
        if (rainCapMats[i].mat) rainCapMats[i].mat.dispose();
      }
      rainCapMats.length = 0;
      if (rainTex) rainTex.dispose();
      if (rainTexFar) rainTexFar.dispose();
      if (rainTexOuter) rainTexOuter.dispose();
      if (rainCapTex) rainCapTex.dispose();
      if (sprayInstMesh) {
        if (group) group.remove(sprayInstMesh);
        if (typeof sprayInstMesh.dispose === 'function') sprayInstMesh.dispose();
        sprayInstMesh = null;
      }
      if (sprayGeo) { sprayGeo.dispose(); sprayGeo = null; }
      if (sprayTex) { sprayTex.dispose(); sprayTex = null; }
      if (sprayMat) { sprayMat.dispose(); sprayMat = null; }
      if (group && scene) scene.remove(group);
    }

    return {
      setTimeMode: setTimeMode,
      setRainActive: setRainActive,
      setRainShelters: setRainShelters,
      setIndoorMode: setIndoorMode,
      isSheltered: isSheltered,
      clearDecals: clearDecals,
      update: update,
      dispose: dispose,
      sharedSkyTop: sharedSkyTop,
      getState: function () { return state; }
    };
  }

  return {
    createVolumetricAtmosphere: createVolumetricAtmosphere,
    sharedSkyTop: sharedSkyTop,
    sharedAtmosphereUniforms: sharedAtmosphereUniforms
  };
});

export default registry.PSXVolumetricAtmosphere;
