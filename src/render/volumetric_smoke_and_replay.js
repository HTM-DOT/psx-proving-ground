import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, lerp, hypot2 } from '../shared/math.js';
import { getStrings, onLangChange } from '../ui/i18n.js';

/**
 * PSX Volumetric Billowing Smoke Particle System + 15-Second Instant Replay & Free-Cam Photo Mode
 * - Multi-lobe directional-lit 64x64 procedural Canvas2D cloud sprites with Bayer fringe dither
 * - 260 pooled volumetric billboards (tire burnout smoke, dirt dust, radiator steam, dark oil smoke, nitro/backfire flames) + 96 spark streaks
 * - Zero-allocation 450-frame (15s @ 30Hz) replay ring buffer for player + AI fleet with slow-mo playback & 360 free-fly photo camera
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXVolumetricAndReplay = api;
  }
})(registry, function () {
  'use strict';

  // 4x4 Bayer matrix normalized to [0..1] for authentic PSX volumetric alpha dithering
  const BAYER4 = [
     0 / 16,  8 / 16,  2 / 16, 10 / 16,
    12 / 16,  4 / 16, 14 / 16,  6 / 16,
     3 / 16, 11 / 16,  1 / 16,  9 / 16,
    15 / 16,  7 / 16, 13 / 16,  5 / 16
  ];

  /**
   * Procedurally synthesizes a volumetric, top-lit / bottom-shadowed multi-lobe cloud puff texture.
   */
  function paintVolumetricPuffPixels(data, size, palette, seed) {

    // Deterministic seeded PRNG for consistent billowing cloud lobes
    let s = (seed || 1337) >>> 0;
    function rand() {
      s = (s * 1664525 + 1013904223) >>> 0;
      return s / 4294967296;
    }

    // 8 overlapping metaball lobes forming a rich organic cumulus billow
    const lobes = [
      { x: 0.50, y: 0.50, r: 0.28, w: 1.00 },
      { x: 0.36, y: 0.44, r: 0.22, w: 0.85 },
      { x: 0.64, y: 0.46, r: 0.23, w: 0.85 },
      { x: 0.48, y: 0.33, r: 0.21, w: 0.80 },
      { x: 0.42, y: 0.62, r: 0.20, w: 0.78 },
      { x: 0.60, y: 0.60, r: 0.19, w: 0.75 }
    ];
    for (let i = 0; i < 3; i++) {
      const ang = rand() * Math.PI * 2;
      const dist = 0.12 + rand() * 0.14;
      lobes.push({
        x: 0.5 + Math.cos(ang) * dist,
        y: 0.5 + Math.sin(ang) * dist,
        r: 0.16 + rand() * 0.08,
        w: 0.65 + rand() * 0.25
      });
    }

    const hi = palette.hi;   // [r, g, b] sunlit crown
    const mid = palette.mid; // [r, g, b] cloud body
    const lo = palette.lo;   // [r, g, b] shadowed underside
    const ditherSoft = palette.ditherSoft !== undefined ? palette.ditherSoft : 0.32;

    for (let py = 0; py < size; py++) {
      const ny = (py + 0.5) / size;
      for (let px = 0; px < size; px++) {
        const nx = (px + 0.5) / size;

        // Accumulate smooth metaball density + approximate surface normal for 3D shading
        let density = 0;
        let gradX = 0;
        let gradY = 0;
        for (let i = 0; i < lobes.length; i++) {
          const lb = lobes[i];
          const dx = nx - lb.x;
          const dy = ny - lb.y;
          const d2 = dx * dx + dy * dy;
          const r2 = lb.r * lb.r;
          if (d2 < r2) {
            const t = 1.0 - d2 / r2;
            const contrib = t * t * lb.w;
            density += contrib;
            gradX += (dx / lb.r) * t * lb.w;
            gradY += (dy / lb.r) * t * lb.w;
          }
        }

        // Edge circular falloff so sprite never clips quad borders
        const edgeD = hypot2(nx - 0.5, ny - 0.5);
        const edgeMask = clamp(1.0 - Math.max(0, edgeD - 0.34) / 0.16, 0, 1);
        const rawAlpha = clamp(density * 0.92, 0, 1) * edgeMask;

        const idx = (py * size + px) * 4;
        if (rawAlpha < 0.04) {
          data[idx] = 0; data[idx + 1] = 0; data[idx + 2] = 0; data[idx + 3] = 0;
          continue;
        }

        // Directional top-left key light dot product for true volumetric pillow shading
        const bayer = BAYER4[(py & 3) * 4 + (px & 3)];
        const lightN = clamp(0.56 - gradX * 0.42 - gradY * 0.58 + (0.5 - ny) * 0.35 + (bayer - 0.5) * 0.08, 0, 1);

        let r, g, b;
        if (lightN > 0.55) {
          const t = (lightN - 0.55) / 0.45;
          r = lerp(mid[0], hi[0], t);
          g = lerp(mid[1], hi[1], t);
          b = lerp(mid[2], hi[2], t);
        } else {
          const t = lightN / 0.55;
          r = lerp(lo[0], mid[0], t);
          g = lerp(lo[1], mid[1], t);
          b = lerp(lo[2], mid[2], t);
        }

        // Subtle PSX ordered dither on soft fringes while keeping solid volumetric core
        let finalA = rawAlpha;
        if (rawAlpha < ditherSoft) {
          finalA = rawAlpha > (bayer * ditherSoft) ? clamp(rawAlpha * 1.45, 0, 1) : 0;
        }

        data[idx] = Math.round(clamp(r, 0, 255));
        data[idx + 1] = Math.round(clamp(g, 0, 255));
        data[idx + 2] = Math.round(clamp(b, 0, 255));
        data[idx + 3] = Math.round(clamp(finalA * 255, 0, 255));
      }
    }

  }

  /** PROP-58: Packs all 11 volumetric puff sprites into a single 4x3 (256x192) CanvasTexture atlas. */
  function makeVolumetricPuffAtlas(defs) {
    if (typeof document === 'undefined') return null;
    const cell = 64, cols = 4, rows = 3;
    const c = document.createElement('canvas');
    c.width = cell * cols;
    c.height = cell * rows;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    for (let i = 0; i < defs.length; i++) {
      const col = i % cols;
      const row = Math.floor(i / cols);
      const img = ctx.createImageData(cell, cell);
      paintVolumetricPuffPixels(img.data, cell, defs[i].palette, defs[i].seed);
      ctx.putImageData(img, col * cell, row * cell);
    }
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    return tex;
  }

  /**
   * Drop-in replacement for the old boxy particle pool: renders rich billowing volumetric
   * smoke clouds, dense dirt dust, steam plumes, oil soot, nitro blue jets, backfire bursts,
   * and crisp metallic sparks.
   */
  function createVolumetricSmokeSystem(scene) {
    const group = new THREE.Group();
    group.name = 'VolumetricSmokeAndFX';
    scene.add(group);

    // PROP-58: Pack all 11 volumetric puff sprites into 1 atlas (4x3 grid = 256x192)
    const PUFF_DEFS = [
      { kind: 'smoke',       seed: 101,  palette: { hi: [248, 248, 244], mid: [204, 208, 214], lo: [126, 134, 144], ditherSoft: 0.28 } },
      { kind: 'dust',        seed: 202,  palette: { hi: [216, 186, 142], mid: [164, 132, 92],  lo: [96, 74, 48],    ditherSoft: 0.30 } },
      { kind: 'steam',       seed: 303,  palette: { hi: [255, 255, 255], mid: [222, 236, 248], lo: [162, 182, 202], ditherSoft: 0.34 } },
      { kind: 'darkSmoke',   seed: 404,  palette: { hi: [82, 82, 88],    mid: [40, 40, 46],    lo: [16, 16, 20],    ditherSoft: 0.26 } },
      { kind: 'nitro',       seed: 505,  palette: { hi: [235, 252, 255], mid: [64, 198, 255],  lo: [20, 74, 215],   ditherSoft: 0.22 } },
      { kind: 'backfire',    seed: 606,  palette: { hi: [255, 248, 185], mid: [255, 142, 34],  lo: [205, 42, 12],   ditherSoft: 0.22 } },
      { kind: 'fireCore',    seed: 707,  palette: { hi: [255, 255, 224], mid: [255, 188, 52],  lo: [236, 72, 14],   ditherSoft: 0.20 } },
      { kind: 'fireOuter',   seed: 808,  palette: { hi: [255, 168, 36],  mid: [228, 58, 12],   lo: [110, 16, 6],    ditherSoft: 0.24 } },
      { kind: 'ember',       seed: 909,  palette: { hi: [255, 250, 195], mid: [255, 140, 28],  lo: [180, 40, 10],   ditherSoft: 0.15 } },
      { kind: 'waterSplash', seed: 1010, palette: { hi: [242, 252, 255], mid: [158, 214, 232], lo: [78, 138, 164],  ditherSoft: 0.30 } },
      { kind: 'mudSplash',   seed: 1111, palette: { hi: [138, 104, 68],  mid: [92, 66, 40],    lo: [48, 34, 20],    ditherSoft: 0.28 } },
    ];
    const puffAtlasTex = makeVolumetricPuffAtlas(PUFF_DEFS);
    const uvByKind = {};
    for (let i = 0; i < PUFF_DEFS.length; i++) {
      const col = i % 4, row = Math.floor(i / 4);
      uvByKind[PUFF_DEFS[i].kind] = [col * 0.25, (2 - row) / 3.0];
    }

    const MAX_NORMAL_PUFFS = 240;
    const MAX_ADDITIVE_PUFFS = 100;
    const MAX_SPARKS = 96;

    function makeInstancedPuffPool(maxCount, isAdditive, name) {
      const geo = new THREE.PlaneGeometry(1.0, 1.0);
      const aColor = new THREE.InstancedBufferAttribute(new Float32Array(maxCount * 3), 3);
      const aAlpha = new THREE.InstancedBufferAttribute(new Float32Array(maxCount), 1);
      const aUvOffset = new THREE.InstancedBufferAttribute(new Float32Array(maxCount * 2), 2);
      geo.setAttribute('aColor', aColor);
      geo.setAttribute('aAlpha', aAlpha);
      geo.setAttribute('aUvOffset', aUvOffset);
      const bayerGlsl = (registry.PSXPipeline && registry.PSXPipeline.BAYER_GLSL)
        ? registry.PSXPipeline.BAYER_GLSL
        : 'float psxBayer4x4(vec2 p){vec2 c=floor(mod(p,4.0));vec2 b0=mod(c,2.0);vec2 b1=floor(c*0.5);return (abs(b0.x-b0.y)*8.0+b0.y*4.0+abs(b1.x-b1.y)*2.0+b1.y)/16.0;}';
      const fogSnippet = isAdditive
        ? [
            '#ifdef USE_FOG',
            '  #ifdef FOG_EXP2',
            '    float fogFactor = 1.0 - exp( - fogDensity * fogDensity * fogDepth * fogDepth );',
            '  #else',
            '    float fogFactor = smoothstep( fogNear, fogFar, fogDepth );',
            '  #endif',
            '  gl_FragColor.rgb *= (1.0 - fogFactor);',
            '  gl_FragColor.a *= (1.0 - fogFactor);',
            '#endif'
          ].join('\n')
        : '#include <fog_fragment>';
      const mat = new THREE.ShaderMaterial({
        uniforms: THREE.UniformsUtils.merge([
          THREE.UniformsLib.fog,
          {
            uMap: { value: puffAtlasTex },
            uCellSize: { value: new THREE.Vector2(0.25, 1.0 / 3.0) },
            uHasMap: { value: puffAtlasTex ? 1.0 : 0.0 }
          }
        ]),
        vertexShader: [
          'attribute vec3 aColor;',
          'attribute float aAlpha;',
          'attribute vec2 aUvOffset;',
          'varying vec2 vUv;',
          'varying vec3 vColor;',
          'varying float vAlpha;',
          'uniform vec2 uCellSize;',
          '#include <fog_pars_vertex>',
          'void main() {',
          '  vUv = uv * uCellSize + aUvOffset;',
          '  vColor = aColor;',
          '  vAlpha = aAlpha;',
          '  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);',
          '  gl_Position = projectionMatrix * mvPosition;',
          '  #include <fog_vertex>',
          '}'
        ].join('\n'),
        fragmentShader: [
          'uniform sampler2D uMap;',
          'uniform float uHasMap;',
          'varying vec2 vUv;',
          'varying vec3 vColor;',
          'varying float vAlpha;',
          '#include <fog_pars_fragment>',
          bayerGlsl,
          'void main() {',
          '  vec4 tex = uHasMap > 0.5 ? texture2D(uMap, vUv) : vec4(1.0);',
          '  float alpha = tex.a * vAlpha;',
          '  if (alpha <= 0.008) discard;',
          '  gl_FragColor = vec4(tex.rgb * vColor, alpha);',
          fogSnippet,
          '  float psxSmokeDither = psxBayer4x4(gl_FragCoord.xy) - 0.5;',
          '  gl_FragColor.rgb = clamp(floor(gl_FragColor.rgb * 31.0 + psxSmokeDither + 0.5) / 31.0, 0.0, 1.0);',
          '}'
        ].join('\n'),
        fog: true,
        transparent: true,
        depthWrite: false,
        blending: isAdditive ? THREE.AdditiveBlending : THREE.NormalBlending,
        side: THREE.DoubleSide
      });
      const mesh = new THREE.InstancedMesh(geo, mat, maxCount);
      mesh.count = 0;
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 5; // PROP-59: sea(1) < decals(2) < smoke/fire(5) < rain(8)
      mesh.name = name;
      group.add(mesh);
      return { mesh, aColor, aAlpha, aUvOffset };
    }

    const normalPool = makeInstancedPuffPool(MAX_NORMAL_PUFFS, false, 'instanced-smoke-normal');
    const additivePool = makeInstancedPuffPool(MAX_ADDITIVE_PUFFS, true, 'instanced-smoke-additive');

    const sparkGeo = new THREE.BoxGeometry(0.055, 0.055, 0.24);
    const sparkMat = new THREE.MeshBasicMaterial({ color: 0xffa62b, fog: true });
    if (registry.PSXPipeline && registry.PSXPipeline.applyPSXDitherToMaterial) registry.PSXPipeline.applyPSXDitherToMaterial(sparkMat, 'fx_sparks');
    const sparkMesh = new THREE.InstancedMesh(sparkGeo, sparkMat, MAX_SPARKS);
    sparkMesh.count = 0;
    sparkMesh.visible = false;
    sparkMesh.frustumCulled = false;
    sparkMesh.renderOrder = 5;
    sparkMesh.name = 'instanced-sparks';
    group.add(sparkMesh);

    // Dynamic flickering point light for volumetric vehicle fires & explosions
    const fireLight = typeof THREE.PointLight === 'function'
      ? new THREE.PointLight(0xff7a22, 0, 20)
      : null;
    if (fireLight) {
      // always visible (intensity 0 when idle) so the scene's light count never changes: see seamless_interiors
      fireLight.visible = true;
      fireLight.intensity = 0;
      fireLight.position.set(0, -100, 0);
      group.add(fireLight);
    }
    let fireLightPower = 0;
    let fireClock = 0;
    let fireLightX = 0, fireLightY = 1, fireLightZ = 0;

    const normalPuffs = [];
    const additivePuffs = [];
    function createPuffState(isAdditive) {
      return {
        isAdditive: !!isAdditive,
        active: false,
        kind: isAdditive ? 'fireCore' : 'smoke',
        uOff: 0, vOff: 0,
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        buoyancy: 0.8,
        drag: 1.6,
        curlAmp: 0.4,
        curlPhase: 0,
        spin: 0,
        spinRate: 0,
        startSize: 0.4,
        endSize: 2.2,
        curSize: 0.4,
        curAlpha: 0,
        curR: 1, curG: 1, curB: 1,
        peakAlpha: 0.72,
        life: 0,
        maxLife: 1.4,
        camDistSq: 0
      };
    }
    for (let i = 0; i < MAX_NORMAL_PUFFS; i++) normalPuffs.push(createPuffState(false));
    for (let i = 0; i < MAX_ADDITIVE_PUFFS; i++) additivePuffs.push(createPuffState(true));
    let normalCursor = 0;
    let additiveCursor = 0;

    const sparks = [];
    for (let i = 0; i < MAX_SPARKS; i++) {
      sparks.push({ active: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 0.45 });
    }
    let sparkCursor = 0;

    // Preallocated scratch objects for zero-allocation step()
    const _instMat = new THREE.Matrix4();
    const _instPos = new THREE.Vector3();
    const _instQuat = new THREE.Quaternion();
    const _instScale = new THREE.Vector3();
    const _idQuat = new THREE.Quaternion();
    const _sparkFwdZ = new THREE.Vector3(0, 0, 1);
    const _sparkDir = new THREE.Vector3();
    const _sparkQuat = new THREE.Quaternion();
    const _sortIdx = new Int16Array(MAX_NORMAL_PUFFS);

    function spawnPuff(kind, x, y, z, vx, vy, vz, startSize, endSize, maxLife, peakAlpha, buoyancy, drag, curlAmp, additive) {
      let p;
      if (additive) {
        p = additivePuffs[additiveCursor];
        additiveCursor = (additiveCursor + 1) % MAX_ADDITIVE_PUFFS;
      } else {
        p = normalPuffs[normalCursor];
        normalCursor = (normalCursor + 1) % MAX_NORMAL_PUFFS;
      }
      const uv = uvByKind[kind] || uvByKind.smoke;
      p.active = true;
      p.kind = kind;
      p.uOff = uv[0];
      p.vOff = uv[1];
      p.x = x; p.y = y; p.z = z;
      p.vx = vx; p.vy = vy; p.vz = vz;
      p.startSize = startSize;
      p.endSize = endSize;
      p.curSize = startSize;
      p.maxLife = maxLife;
      p.life = 0;
      p.peakAlpha = peakAlpha;
      p.curAlpha = 0.01;
      p.curR = 1; p.curG = 1; p.curB = 1;
      p.buoyancy = buoyancy;
      p.drag = drag;
      p.curlAmp = curlAmp;
      p.curlPhase = Math.random() * Math.PI * 2;
      if (additive) {
        p.spin = Math.random() * Math.PI * 2;
        p.spinRate = (Math.random() - 0.5) * 1.9;
      } else {
        p.spin = (Math.random() - 0.5) * 0.36;
        p.spinRate = (Math.random() - 0.5) * 0.24;
      }
    }

    /**
     * Compatible emit(kind, x, y, z, vx, vy, vz, size, maxLife) signature used by hud_and_main,
     * realism_fx, and world_props, upgraded to instanced volumetric pools (PROP-58).
     */
    function emit(kind, x, y, z, vx, vy, vz, size, maxLife) {
      if (kind === 'spark') {
        const sp = sparks[sparkCursor];
        sparkCursor = (sparkCursor + 1) % MAX_SPARKS;
        sp.active = true;
        sp.x = x; sp.y = y; sp.z = z;
        sp.vx = vx; sp.vy = vy; sp.vz = vz;
        sp.life = 0;
        sp.maxLife = maxLife || 0.42;
        return;
      }

      const baseSz = Math.max(0.28, size || 0.48);
      if (kind === 'smoke') {
        // Thick volumetric tire burnout smoke: 2 offset billowing lobes per emit for lush density
        const lifeBase = Math.max(1.35, (maxLife || 1.2) * 1.85);
        for (let k = 0; k < 2; k++) {
          spawnPuff(
            'smoke',
            x + (Math.random() - 0.5) * 0.36,
            y + 0.06 + Math.random() * 0.14,
            z + (Math.random() - 0.5) * 0.36,
            (vx || 0) + (Math.random() - 0.5) * 1.15,
            (vy || 0.65) + 0.25 + Math.random() * 0.55,
            (vz || 0) + (Math.random() - 0.5) * 1.15,
            baseSz * (0.95 + Math.random() * 0.35),
            baseSz * (4.2 + Math.random() * 1.6),
            lifeBase * (0.85 + Math.random() * 0.35),
            0.64,
            0.55,
            1.45,
            0.75,
            false
          );
        }
      } else if (kind === 'dust') {
        const lifeBase = Math.max(1.15, (maxLife || 0.9) * 1.6);
        spawnPuff(
          'dust',
          x + (Math.random() - 0.5) * 0.42,
          y + 0.08 + Math.random() * 0.18,
          z + (Math.random() - 0.5) * 0.42,
          (vx || 0) + (Math.random() - 0.5) * 1.5,
          (vy || 0.85) + 0.35 + Math.random() * 0.6,
          (vz || 0) + (Math.random() - 0.5) * 1.5,
          baseSz * 1.05,
          baseSz * (4.4 + Math.random() * 1.4),
          lifeBase,
          0.58,
          0.25,
          1.35,
          0.9,
          false
        );
      } else if (kind === 'steam') {
        spawnPuff(
          'steam',
          x + (Math.random() - 0.5) * 0.24,
          y + Math.random() * 0.12,
          z + (Math.random() - 0.5) * 0.24,
          (vx || 0) + (Math.random() - 0.5) * 0.7,
          (vy || 2.1) + 0.6 + Math.random() * 0.8,
          (vz || 0) + (Math.random() - 0.5) * 0.7,
          baseSz * 0.8,
          baseSz * 3.8,
          Math.max(1.0, (maxLife || 0.9) * 1.4),
          0.56,
          1.6,
          1.2,
          0.95,
          false
        );
      } else if (kind === 'darkSmoke') {
        spawnPuff(
          'darkSmoke',
          x + (Math.random() - 0.5) * 0.35,
          y + Math.random() * 0.18,
          z + (Math.random() - 0.5) * 0.35,
          (vx || 0) + (Math.random() - 0.5) * 0.85,
          (vy || 1.6) + 0.7 + Math.random() * 0.9,
          (vz || 0) + (Math.random() - 0.5) * 0.85,
          baseSz * 1.15,
          baseSz * (5.2 + Math.random() * 1.6),
          Math.max(1.65, (maxLife || 1.1) * 1.8),
          0.78,
          1.35,
          0.95,
          0.85,
          false
        );
      } else {
        spawnPuff(
          kind,
          x, y, z, vx || 0, vy || 1.0, vz || 0,
          baseSz, baseSz * 3.2, maxLife || 1.0, 0.65, 0.8, 1.4, 0.5, false
        );
      }
    }

    function emitNitroFlame(wx, wy, wz, backDirX, backDirZ, carVx, carVz) {
      const spd = 7.5 + Math.random() * 4.5;
      spawnPuff(
        'nitro',
        wx + (Math.random() - 0.5) * 0.08,
        wy + (Math.random() - 0.5) * 0.06,
        wz + (Math.random() - 0.5) * 0.08,
        (carVx || 0) * 0.65 + backDirX * spd,
        0.15 + (Math.random() - 0.5) * 0.35,
        (carVz || 0) * 0.65 + backDirZ * spd,
        0.24,
        0.58,
        0.16 + Math.random() * 0.08,
        0.92,
        0.3,
        3.2,
        0.15,
        true
      );
    }

    function emitBackfire(wx, wy, wz, backDirX, backDirZ, carVx, carVz) {
      for (let i = 0; i < 3; i++) {
        const spd = 4.5 + Math.random() * 5.0;
        spawnPuff(
          'backfire',
          wx + (Math.random() - 0.5) * 0.12,
          wy + (Math.random() - 0.5) * 0.08,
          wz + (Math.random() - 0.5) * 0.12,
          (carVx || 0) * 0.6 + backDirX * spd,
          0.2 + Math.random() * 0.6,
          (carVz || 0) * 0.6 + backDirZ * spd,
          0.28 + Math.random() * 0.14,
          0.78 + Math.random() * 0.25,
          0.18 + Math.random() * 0.10,
          0.95,
          0.6,
          2.8,
          0.25,
          true
        );
      }
      spawnPuff(
        'darkSmoke',
        wx, wy + 0.05, wz,
        (carVx || 0) * 0.4 + backDirX * 2.2,
        0.7,
        (carVz || 0) * 0.4 + backDirZ * 2.2,
        0.26, 1.15, 0.75, 0.52, 0.9, 1.8, 0.45, false
      );
    }

    function emitVolumetricFire(wx, wy, wz, vx, vz, intensity) {
      const k = clamp(intensity || 0.6, 0.15, 1.5);
      // 1. Bright turbulent flame core (additive billowing lobe)
      spawnPuff(
        'fireCore',
        wx + (Math.random() - 0.5) * 0.28,
        wy + Math.random() * 0.14,
        wz + (Math.random() - 0.5) * 0.28,
        (vx || 0) * 0.25 + (Math.random() - 0.5) * 0.7,
        2.1 + Math.random() * 1.6 + k * 0.8,
        (vz || 0) * 0.25 + (Math.random() - 0.5) * 0.7,
        0.38 + k * 0.26,
        0.95 + k * 0.65,
        0.34 + Math.random() * 0.22,
        0.92,
        2.8,
        1.4,
        1.35,
        true
      );
      // 2. Deeper orange-red volumetric flame body rising higher
      spawnPuff(
        'fireOuter',
        wx + (Math.random() - 0.5) * 0.42,
        wy + 0.14 + Math.random() * 0.22,
        wz + (Math.random() - 0.5) * 0.42,
        (vx || 0) * 0.20 + (Math.random() - 0.5) * 1.1,
        2.6 + Math.random() * 1.8 + k * 1.1,
        (vz || 0) * 0.20 + (Math.random() - 0.5) * 1.1,
        0.52 + k * 0.34,
        1.55 + k * 0.95,
        0.48 + Math.random() * 0.28,
        0.82,
        2.4,
        1.25,
        1.65,
        true
      );
      // 3. Rising glowing embers
      if (Math.random() < 0.55) {
        spawnPuff(
          'ember',
          wx + (Math.random() - 0.5) * 0.5,
          wy + 0.3 + Math.random() * 0.4,
          wz + (Math.random() - 0.5) * 0.5,
          (vx || 0) * 0.15 + (Math.random() - 0.5) * 2.2,
          3.4 + Math.random() * 2.4,
          (vz || 0) * 0.15 + (Math.random() - 0.5) * 2.2,
          0.11,
          0.05,
          0.85 + Math.random() * 0.55,
          0.95,
          1.4,
          0.8,
          2.1,
          true
        );
      }
      // Update dynamic fire point light
      if (k * 2.6 >= fireLightPower) {
        fireLightPower = Math.min(4.5, k * 3.0);
        fireLightX = wx; fireLightY = wy + 1.1; fireLightZ = wz;
      }
    }

    function emitExplosionVolumetric(wx, wy, wz) {
      // Multi-layered volumetric fireball + soot mushroom plume + rising embers
      for (let i = 0; i < 12; i++) {
        const ang = (i / 12) * Math.PI * 2 + Math.random() * 0.3;
        const spd = 2.5 + Math.random() * 5.2;
        spawnPuff(
          i % 2 === 0 ? 'fireCore' : 'fireOuter',
          wx + Math.cos(ang) * 0.55,
          wy + 0.25 + Math.random() * 0.65,
          wz + Math.sin(ang) * 0.55,
          Math.cos(ang) * spd,
          3.2 + Math.random() * 4.5,
          Math.sin(ang) * spd,
          0.85 + Math.random() * 0.5,
          3.2 + Math.random() * 1.6,
          0.65 + Math.random() * 0.45,
          0.96,
          2.6,
          1.7,
          1.5,
          true
        );
      }
      for (let i = 0; i < 8; i++) {
        const ang = Math.random() * Math.PI * 2;
        spawnPuff(
          'darkSmoke',
          wx + Math.cos(ang) * 0.8,
          wy + 0.9 + Math.random() * 0.8,
          wz + Math.sin(ang) * 0.8,
          Math.cos(ang) * 2.4,
          2.8 + Math.random() * 2.8,
          Math.sin(ang) * 2.4,
          1.1,
          5.6,
          2.2 + Math.random() * 0.9,
          0.85,
          1.5,
          1.0,
          1.1,
          false
        );
      }
      for (let i = 0; i < 8; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = 2.8 + Math.random() * 4.5;
        spawnPuff(
          'ember',
          wx + Math.cos(ang) * 0.45,
          wy + 0.4 + Math.random() * 0.7,
          wz + Math.sin(ang) * 0.45,
          Math.cos(ang) * spd,
          4.2 + Math.random() * 3.8,
          Math.sin(ang) * spd,
          0.14,
          0.05,
          0.95 + Math.random() * 0.65,
          0.96,
          1.6,
          0.75,
          2.2,
          true
        );
      }
      fireLightPower = 5.5;
      fireLightX = wx; fireLightY = wy + 1.6; fireLightZ = wz;
    }

    function emitWaterSplash(wx, wy, wz, vx, vz, isMud, strength) {
      const s = clamp(strength || 0.7, 0.25, 1.5);
      const kind = isMud ? 'mudSplash' : 'waterSplash';
      for (let i = 0; i < 2; i++) {
        spawnPuff(
          kind,
          wx + (Math.random() - 0.5) * 0.45,
          wy + 0.12,
          wz + (Math.random() - 0.5) * 0.45,
          (vx || 0) * 0.35 + (Math.random() - 0.5) * (2.6 * s),
          1.8 + Math.random() * (2.4 * s),
          (vz || 0) * 0.35 + (Math.random() - 0.5) * (2.6 * s),
          0.32 * s,
          1.45 * s,
          0.55 + Math.random() * 0.35,
          isMud ? 0.78 : 0.72,
          -6.5,
          1.35,
          0.35,
          false
        );
      }
    }

    function emitSparkBurst(x, y, z, count, power) {
      const n = Math.min(count || 12, 24);
      const pwr = power || 1.0;
      for (let i = 0; i < n; i++) {
        const ang = Math.random() * Math.PI * 2;
        const spd = (2.5 + Math.random() * 7.5) * pwr;
        emit(
          'spark',
          x + (Math.random() - 0.5) * 0.35,
          y + (Math.random() - 0.5) * 0.25,
          z + (Math.random() - 0.5) * 0.35,
          Math.cos(ang) * spd,
          1.8 + Math.random() * 5.2 * pwr,
          Math.sin(ang) * spd,
          0.1,
          0.32 + Math.random() * 0.34
        );
      }
    }

    const _camQuat = new THREE.Quaternion();
    const _spinQuat = new THREE.Quaternion();
    const _zAxis = new THREE.Vector3(0, 0, 1);
    const _envTint = new THREE.Color(1, 1, 1);

    function sampleFloorY(track, x, z) {
      if (!track) return 0;
      if (typeof track.sampleHeight === 'function') {
        const h = track.sampleHeight(x, z);
        return Number.isFinite(h) ? h : 0;
      }
      if (typeof track.getGroundInfo === 'function') {
        const gi = track.getGroundInfo(x, z);
        return (gi && Number.isFinite(gi.height)) ? gi.height : 0;
      }
      return 0;
    }

    function step(dt, camera, track) {
      const hasCam = camera && camera.quaternion;
      const camPos = camera && camera.position ? camera.position : null;
      if (hasCam) {
        _camQuat.copy(camera.quaternion);
      }

      // Derive ambient/sun smoke tint from scene fog/sky so puffs match day, sunset, and night lighting
      if (scene && scene.fog && scene.fog.color) {
        const fc = scene.fog.color;
        const lum = Math.max(0.24, Math.min(1.0, 0.32 + (fc.r * 0.30 + fc.g * 0.55 + fc.b * 0.15) * 0.95));
        _envTint.setRGB(
          clamp(lum * 0.65 + fc.r * 0.42, 0.22, 1.05),
          clamp(lum * 0.65 + fc.g * 0.42, 0.22, 1.05),
          clamp(lum * 0.65 + fc.b * 0.42, 0.24, 1.08)
        );
      } else {
        _envTint.setRGB(1, 1, 1);
      }

      // Step normal puffs + collect active indices for back-to-front depth sorting (PROP-58/59)
      let activeNormal = 0;
      for (let i = 0; i < MAX_NORMAL_PUFFS; i++) {
        const p = normalPuffs[i];
        if (!p.active) continue;
        p.life += dt;
        if (p.life >= p.maxLife) { p.active = false; continue; }
        const t = p.life / p.maxLife;
        const damp = Math.exp(-p.drag * dt);
        p.vx *= damp; p.vz *= damp;
        p.vy = p.vy * Math.exp(-p.drag * 0.55 * dt) + p.buoyancy * dt;
        const curlT = p.curlPhase + p.life * 2.6;
        p.x += (p.vx + Math.cos(curlT) * p.curlAmp) * dt;
        p.y += p.vy * dt;
        p.z += (p.vz + Math.sin(curlT) * p.curlAmp) * dt;
        const puffFloor = sampleFloorY(track, p.x, p.z) + 0.14;
        if (p.y < puffFloor) { p.y = puffFloor; p.vy = Math.max(0.1, p.vy * 0.3); }
        p.spin = clamp(p.spin + p.spinRate * dt, -0.32, 0.32);
        const ageShade = lerp(1.0, 0.86, t);
        p.curR = _envTint.r * ageShade;
        p.curG = _envTint.g * ageShade;
        p.curB = _envTint.b * ageShade;
        const growth = 1.0 - Math.pow(1.0 - t, 1.85);
        p.curSize = lerp(p.startSize, p.endSize, growth);
        const fadeIn = clamp(t / 0.12, 0, 1);
        const fadeOut = Math.pow(clamp(1.0 - t, 0, 1), 1.35);
        p.curAlpha = p.peakAlpha * fadeIn * fadeOut;
        if (camPos) {
          const dx = p.x - camPos.x, dy = p.y - camPos.y, dz = p.z - camPos.z;
          p.camDistSq = dx * dx + dy * dy + dz * dz;
        }
        _sortIdx[activeNormal++] = i;
      }
      // Insertion sort active normal puffs back-to-front (nearly sorted frame-to-frame, zero allocations)
      if (camPos && activeNormal > 1) {
        for (let i = 1; i < activeNormal; i++) {
          const keyIdx = _sortIdx[i];
          const keyD = normalPuffs[keyIdx].camDistSq;
          let j = i - 1;
          while (j >= 0 && normalPuffs[_sortIdx[j]].camDistSq < keyD) {
            _sortIdx[j + 1] = _sortIdx[j];
            j--;
          }
          _sortIdx[j + 1] = keyIdx;
        }
      }
      if (activeNormal > 0) {
        const cArr = normalPool.aColor.array;
        const aArr = normalPool.aAlpha.array;
        const uArr = normalPool.aUvOffset.array;
        for (let k = 0; k < activeNormal; k++) {
          const p = normalPuffs[_sortIdx[k]];
          if (hasCam) {
            _spinQuat.setFromAxisAngle(_zAxis, p.spin);
            _instQuat.copy(_camQuat).multiply(_spinQuat);
          } else {
            _instQuat.copy(_idQuat);
          }
          _instMat.compose(_instPos.set(p.x, p.y, p.z), _instQuat, _instScale.set(p.curSize, p.curSize, 1));
          normalPool.mesh.setMatrixAt(k, _instMat);
          cArr[k * 3] = p.curR; cArr[k * 3 + 1] = p.curG; cArr[k * 3 + 2] = p.curB;
          aArr[k] = p.curAlpha;
          uArr[k * 2] = p.uOff; uArr[k * 2 + 1] = p.vOff;
        }
        normalPool.mesh.count = activeNormal;
        normalPool.mesh.visible = true;
        normalPool.mesh.instanceMatrix.needsUpdate = true;
        normalPool.aColor.needsUpdate = true;
        normalPool.aAlpha.needsUpdate = true;
        normalPool.aUvOffset.needsUpdate = true;
      } else {
        normalPool.mesh.count = 0;
        normalPool.mesh.visible = false;
      }

      // Step & pack additive puffs (fire/nitro/backfire/embers)
      let activeAdd = 0;
      const acArr = additivePool.aColor.array;
      const aaArr = additivePool.aAlpha.array;
      const auArr = additivePool.aUvOffset.array;
      for (let i = 0; i < MAX_ADDITIVE_PUFFS; i++) {
        const p = additivePuffs[i];
        if (!p.active) continue;
        p.life += dt;
        if (p.life >= p.maxLife) { p.active = false; continue; }
        const t = p.life / p.maxLife;
        const damp = Math.exp(-p.drag * dt);
        p.vx *= damp; p.vz *= damp;
        p.vy = p.vy * Math.exp(-p.drag * 0.55 * dt) + p.buoyancy * dt;
        const curlT = p.curlPhase + p.life * 2.6;
        p.x += (p.vx + Math.cos(curlT) * p.curlAmp) * dt;
        p.y += p.vy * dt;
        p.z += (p.vz + Math.sin(curlT) * p.curlAmp) * dt;
        const puffFloor = sampleFloorY(track, p.x, p.z) + 0.14;
        if (p.y < puffFloor) { p.y = puffFloor; p.vy = Math.max(0.1, p.vy * 0.3); }
        p.spin += p.spinRate * dt;
        const growth = 1.0 - Math.pow(1.0 - t, 1.85);
        const curSize = lerp(p.startSize, p.endSize, growth);
        const fadeIn = clamp(t / 0.12, 0, 1);
        const fadeOut = Math.pow(clamp(1.0 - t, 0, 1), 1.35);
        const curAlpha = p.peakAlpha * fadeIn * fadeOut;
        if (hasCam) {
          _spinQuat.setFromAxisAngle(_zAxis, p.spin);
          _instQuat.copy(_camQuat).multiply(_spinQuat);
        } else {
          _instQuat.copy(_idQuat);
        }
        _instMat.compose(_instPos.set(p.x, p.y, p.z), _instQuat, _instScale.set(curSize, curSize, 1));
        additivePool.mesh.setMatrixAt(activeAdd, _instMat);
        acArr[activeAdd * 3] = 1; acArr[activeAdd * 3 + 1] = 1; acArr[activeAdd * 3 + 2] = 1;
        aaArr[activeAdd] = curAlpha;
        auArr[activeAdd * 2] = p.uOff; auArr[activeAdd * 2 + 1] = p.vOff;
        activeAdd++;
      }
      if (activeAdd > 0) {
        additivePool.mesh.count = activeAdd;
        additivePool.mesh.visible = true;
        additivePool.mesh.instanceMatrix.needsUpdate = true;
        additivePool.aColor.needsUpdate = true;
        additivePool.aAlpha.needsUpdate = true;
        additivePool.aUvOffset.needsUpdate = true;
      } else {
        additivePool.mesh.count = 0;
        additivePool.mesh.visible = false;
      }

      // A37: Step & pack velocity-aligned metallic sparks
      let activeSparks = 0;
      const _spFwdZ = _sparkFwdZ;
      const _spDir = _sparkDir;
      const _spQuat = _sparkQuat;
      for (let i = 0; i < MAX_SPARKS; i++) {
        const sp = sparks[i];
        if (!sp.active) continue;
        sp.life += dt;
        if (sp.life >= sp.maxLife) { sp.active = false; continue; }
        sp.vy -= 14.5 * dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.z += sp.vz * dt;
        const sparkFloor = sampleFloorY(track, sp.x, sp.z) + 0.05;
        if (sp.y < sparkFloor) {
          sp.y = sparkFloor;
          sp.vy = Math.abs(sp.vy) * 0.35;
          sp.vx *= 0.72;
          sp.vz *= 0.72;
        }
        const sc = Math.max(0.2, 1.0 - sp.life / sp.maxLife);
        const spd = Math.hypot(sp.vx, sp.vy, sp.vz);
        if (spd > 0.15) {
          _spDir.set(sp.vx / spd, sp.vy / spd, sp.vz / spd);
          _spQuat.setFromUnitVectors(_spFwdZ, _spDir);
        } else {
          _spQuat.copy(_idQuat);
        }
        const streakLen = sc * (1.2 + Math.min(2.8, spd * 0.15));
        _instMat.compose(_instPos.set(sp.x, sp.y, sp.z), _spQuat, _instScale.set(sc * 0.85, sc * 0.85, streakLen));
        sparkMesh.setMatrixAt(activeSparks++, _instMat);
      }
      if (activeSparks > 0) {
        sparkMesh.count = activeSparks;
        sparkMesh.visible = true;
        sparkMesh.instanceMatrix.needsUpdate = true;
      } else {
        sparkMesh.count = 0;
        sparkMesh.visible = false;
      }

      if (fireLight) {
        if (fireLightPower > 0.01) {
          fireClock += dt;
          const flicker = 0.82 + Math.sin(fireClock * 29.0) * 0.14 + Math.cos(fireClock * 47.0) * 0.08;
          fireLight.intensity = fireLightPower * flicker;
          fireLight.position.set(fireLightX, fireLightY, fireLightZ);
          fireLightPower = Math.max(0, fireLightPower - dt * 5.2);
        } else {
          fireLight.intensity = 0;
        }
      }
    }

    function clear() {
      for (let i = 0; i < MAX_NORMAL_PUFFS; i++) normalPuffs[i].active = false;
      for (let i = 0; i < MAX_ADDITIVE_PUFFS; i++) additivePuffs[i].active = false;
      for (let i = 0; i < MAX_SPARKS; i++) sparks[i].active = false;
      normalPool.mesh.count = 0; normalPool.mesh.visible = false;
      additivePool.mesh.count = 0; additivePool.mesh.visible = false;
      sparkMesh.count = 0; sparkMesh.visible = false;
      fireLightPower = 0;
      if (fireLight) { fireLight.intensity = 0; fireLight.visible = false; }
    }

    function dispose() {
      clear();
      if (scene) scene.remove(group);
      if (normalPool.mesh.geometry) normalPool.mesh.geometry.dispose();
      if (normalPool.mesh.material) normalPool.mesh.material.dispose();
      if (typeof normalPool.mesh.dispose === 'function') normalPool.mesh.dispose();
      if (additivePool.mesh.geometry) additivePool.mesh.geometry.dispose();
      if (additivePool.mesh.material) additivePool.mesh.material.dispose();
      if (typeof additivePool.mesh.dispose === 'function') additivePool.mesh.dispose();
      if (puffAtlasTex) puffAtlasTex.dispose();
      sparkGeo.dispose();
      sparkMat.dispose();
      if (typeof sparkMesh.dispose === 'function') sparkMesh.dispose();
      if (fireLight) group.remove(fireLight);
    }

    return {
      emit: emit,
      emitSparkBurst: emitSparkBurst,
      emitNitroFlame: emitNitroFlame,
      emitBackfire: emitBackfire,
      emitVolumetricFire: emitVolumetricFire,
      emitExplosionVolumetric: emitExplosionVolumetric,
      emitWaterSplash: emitWaterSplash,
      step: step,
      clear: clear,
      dispose: dispose
    };
  }

  // ===========================================================================
  // 15-SECOND INSTANT REPLAY RING BUFFER & FREE-CAM PHOTO MODE
  // ===========================================================================
  function createReplayPhotoSystem(hudRoot, opts) {
    const defaultGetGroundHeight = (opts && typeof opts.getGroundHeight === 'function') ? opts.getGroundHeight : null;
    const MAX_FRAMES = 450; // 15s at 30 Hz
    const MAX_CARS = 5;     // 0 = player, 1..4 = AI cars
    const STRIDE = 12;      // x, y, z, yaw, pitch, roll, steer, hoodA, doorLA, doorRA, trunkA, speedKmh
    const buffer = new Float32Array(MAX_FRAMES * MAX_CARS * STRIDE);
    const carCounts = new Uint8Array(MAX_FRAMES);

    let writeIdx = 0;
    let totalFrames = 0;
    let recAccum = 0;

    let active = false;
    let playing = false;
    let playbackSpeed = 0.25;
    let cursorFloat = 0; // 0 .. totalFrames - 1 (oldest -> newest)
    let freeCam = true;
    let hudHidden = false;

    const freePos = new THREE.Vector3();
    let freeYaw = 0;
    let freePitch = 0.22;

    // Saved live transforms so exiting Replay returns seamlessly without teleporting
    const savedTransforms = [];

    let RS = getStrings('replay');

    // Retro PSX VCR bar DOM (hidden unless Replay/Photo Mode is active)
    const bar = document.createElement('div');
    bar.id = 'psx-replay-bar';
    bar.className = 'rp-bar rp-hidden';

    const topRow = document.createElement('div');
    topRow.className = 'rp-row';

    const badge = document.createElement('span');
    badge.className = 'rp-badge';
    badge.textContent = RS.banner;

    const btnPlay = document.createElement('button');
    btnPlay.type = 'button';
    btnPlay.className = 'rp-btn';
    btnPlay.textContent = RS.play;

    const spdBtns = [];
    const speeds = [0.1, 0.25, 0.5, 1.0];
    for (let i = 0; i < speeds.length; i++) {
      const sv = speeds[i];
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'rp-btn' + (sv === playbackSpeed ? ' rp-active' : '');
      b.textContent = sv + 'X';
      b.addEventListener('click', function () {
        playbackSpeed = sv;
        for (let j = 0; j < spdBtns.length; j++) {
          spdBtns[j].classList.toggle('rp-active', speeds[j] === playbackSpeed);
        }
      });
      spdBtns.push(b);
    }

    const btnCam = document.createElement('button');
    btnCam.type = 'button';
    btnCam.className = 'rp-btn rp-active';
    btnCam.textContent = RS.freeCam;

    const btnHud = document.createElement('button');
    btnHud.type = 'button';
    btnHud.className = 'rp-btn';
    btnHud.textContent = RS.hideHud;

    const btnExit = document.createElement('button');
    btnExit.type = 'button';
    btnExit.className = 'rp-btn rp-exit';
    btnExit.textContent = RS.exit;

    topRow.appendChild(badge);
    topRow.appendChild(btnPlay);
    for (let i = 0; i < spdBtns.length; i++) topRow.appendChild(spdBtns[i]);
    topRow.appendChild(btnCam);
    topRow.appendChild(btnHud);
    topRow.appendChild(btnExit);

    const botRow = document.createElement('div');
    botRow.className = 'rp-row rp-scrub-row';
    const timeLbl = document.createElement('span');
    timeLbl.className = 'rp-time';
    timeLbl.textContent = '00.0S / 00.0S';
    const scrubber = document.createElement('input');
    scrubber.type = 'range';
    scrubber.className = 'rp-scrubber';
    scrubber.min = '0';
    scrubber.max = '0';
    scrubber.step = '1';
    scrubber.value = '0';
    const hintLbl = document.createElement('span');
    hintLbl.className = 'rp-hint';
    hintLbl.textContent = RS.flyHint;

    botRow.appendChild(timeLbl);
    botRow.appendChild(scrubber);
    botRow.appendChild(hintLbl);

    bar.appendChild(topRow);
    bar.appendChild(botRow);
    if (hudRoot) hudRoot.appendChild(bar);

    btnPlay.addEventListener('click', function () {
      playing = !playing;
      btnPlay.textContent = playing ? RS.pause : RS.play;
      btnPlay.classList.toggle('rp-active', playing);
    });

    btnCam.addEventListener('click', function () {
      freeCam = !freeCam;
      btnCam.textContent = freeCam ? RS.freeCam : RS.follow;
      btnCam.classList.toggle('rp-active', freeCam);
    });

    const unsubLang = onLangChange(function () {
      RS = getStrings('replay');
      badge.textContent = RS.banner;
      btnPlay.textContent = playing ? RS.pause : RS.play;
      btnCam.textContent = freeCam ? RS.freeCam : RS.follow;
      btnHud.textContent = RS.hideHud;
      btnExit.textContent = RS.exit;
      hintLbl.textContent = RS.flyHint;
    });

    function toggleHideHud() {
      if (!active) return false;
      hudHidden = !hudHidden;
      btnHud.classList.toggle('rp-active', hudHidden);
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('psx-photo-hide-hud', hudHidden);
      }
      return hudHidden;
    }

    btnHud.addEventListener('click', function () {
      toggleHideHud();
    });

    scrubber.addEventListener('input', function () {
      playing = false;
      btnPlay.textContent = RS.play;
      btnPlay.classList.remove('rp-active');
      cursorFloat = clamp(parseFloat(scrubber.value) || 0, 0, Math.max(0, totalFrames - 1));
    });

    let onExitCallback = null;
    btnExit.addEventListener('click', function () {
      if (onExitCallback) onExitCallback();
    });

    function recordFrame(dt, allSims, force) {
      if ((!force && active) || !allSims || !allSims.length) return;
      recAccum += dt;
      if (!force && recAccum < (1 / 30)) return;
      recAccum -= (1 / 30);
      if (recAccum > 0.1) recAccum = 0;

      const count = Math.min(allSims.length, MAX_CARS);
      carCounts[writeIdx] = count;
      const base = writeIdx * MAX_CARS * STRIDE;
      for (let c = 0; c < count; c++) {
        const sim = allSims[c];
        const off = base + c * STRIDE;
        buffer[off + 0] = sim.pos.x;
        buffer[off + 1] = sim.pos.y;
        buffer[off + 2] = sim.pos.z;
        buffer[off + 3] = sim.yaw;
        buffer[off + 4] = sim.pitch;
        buffer[off + 5] = sim.roll;
        buffer[off + 6] = sim.steerAngle || 0;
        buffer[off + 7] = sim.hoodAngle || 0;
        buffer[off + 8] = sim.doorLAngle || 0;
        buffer[off + 9] = sim.doorRAngle || 0;
        buffer[off + 10] = sim.trunkAngle || 0;
        buffer[off + 11] = hypot2(sim.vel.x, sim.vel.z) * 3.6;
      }
      writeIdx = (writeIdx + 1) % MAX_FRAMES;
      if (totalFrames < MAX_FRAMES) totalFrames++;
    }

    function lerpAngle(a, b, t) {
      let diff = (b - a) % (Math.PI * 2);
      if (diff > Math.PI) diff -= Math.PI * 2;
      else if (diff < -Math.PI) diff += Math.PI * 2;
      return a + diff * t;
    }

    function applySnapshotToVisuals(frameIndex, allSims) {
      if (totalFrames <= 0 || !allSims) return;
      const oldest = totalFrames < MAX_FRAMES ? 0 : writeIdx;
      const clampedIdx = clamp(frameIndex, 0, totalFrames - 1);
      const i0 = Math.floor(clampedIdx);
      const i1 = Math.min(totalFrames - 1, Math.ceil(clampedIdx));
      const alpha = clampedIdx - i0;
      const slot0 = (oldest + i0) % MAX_FRAMES;
      const slot1 = (oldest + i1) % MAX_FRAMES;
      const count0 = Math.min(carCounts[slot0], allSims.length);
      const count1 = Math.min(carCounts[slot1], allSims.length);
      const base0 = slot0 * MAX_CARS * STRIDE;
      const base1 = slot1 * MAX_CARS * STRIDE;

      for (let c = 0; c < count0; c++) {
        const sim = allSims[c];
        const vis = sim && sim.visuals;
        if (!vis || !vis.root) continue;
        const off0 = base0 + c * STRIDE;
        const useInterp = alpha > 1e-4 && c < count1;
        const off1 = useInterp ? (base1 + c * STRIDE) : off0;
        const t = useInterp ? alpha : 0;

        const px = lerp(buffer[off0 + 0], buffer[off1 + 0], t);
        const py = lerp(buffer[off0 + 1], buffer[off1 + 1], t);
        const pz = lerp(buffer[off0 + 2], buffer[off1 + 2], t);
        const yaw = lerpAngle(buffer[off0 + 3], buffer[off1 + 3], t);
        const pitch = lerpAngle(buffer[off0 + 4], buffer[off1 + 4], t);
        const roll = lerpAngle(buffer[off0 + 5], buffer[off1 + 5], t);
        const steer = lerp(buffer[off0 + 6], buffer[off1 + 6], t);
        const hood = lerp(buffer[off0 + 7], buffer[off1 + 7], t);
        const doorL = lerp(buffer[off0 + 8], buffer[off1 + 8], t);
        const doorR = lerp(buffer[off0 + 9], buffer[off1 + 9], t);
        const trunk = lerp(buffer[off0 + 10], buffer[off1 + 10], t);
        const speedKmh = lerp(buffer[off0 + 11], buffer[off1 + 11], t);

        vis.root.position.set(px, py, pz);
        vis.root.rotation.order = 'YXZ';
        vis.root.rotation.set(pitch, yaw, roll);
        if (typeof vis.updateDynamicParts === 'function') {
          vis.updateDynamicParts(0, {
            rpm: sim.rpm,
            speedMs: speedKmh / 3.6,
            steerAngle: steer,
            coolantTemp: sim.coolantTemp,
            wheelStates: sim.wheelVisualStates,
            hinges: {
              hood: hood,
              doorL: doorL,
              doorR: doorR,
              trunk: trunk
            }
          });
        }
      }
    }

    function enter(allSims, camera, exitCb) {
      if (active) return;
      if (totalFrames === 0) {
        recordFrame(0.05, allSims, true);
      }
      active = true;
      playing = false;
      onExitCallback = exitCb || null;
      btnPlay.textContent = RS.play;
      btnPlay.classList.remove('rp-active');
      if (hudRoot && !bar.isConnected) hudRoot.appendChild(bar);
      bar.classList.remove('rp-hidden');
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.toggle('psx-replay-open', true);
      }

      savedTransforms.length = 0;
      for (let i = 0; i < allSims.length; i++) {
        const sim = allSims[i];
        savedTransforms.push({
          sim: sim,
          x: sim.pos.x, y: sim.pos.y, z: sim.pos.z,
          yaw: sim.yaw, pitch: sim.pitch, roll: sim.roll
        });
      }

      cursorFloat = Math.max(0, totalFrames - 1);
      scrubber.max = String(Math.max(0, totalFrames - 1));
      scrubber.value = String(Math.floor(cursorFloat));

      if (camera) {
        freePos.copy(camera.position);
        const dir = new THREE.Vector3();
        camera.getWorldDirection(dir);
        freeYaw = Math.atan2(-dir.x, -dir.z);
        freePitch = clamp(Math.asin(clamp(dir.y, -0.95, 0.95)), -1.25, 1.25);
      }
    }

    function exit(allSims) {
      if (!active) return;
      active = false;
      playing = false;
      hudHidden = false;
      btnHud.classList.remove('rp-active');
      if (typeof document !== 'undefined' && document.body) {
        document.body.classList.remove('psx-photo-hide-hud');
        document.body.classList.toggle('psx-replay-open', false);
      }
      bar.classList.add('rp-hidden');
      // Restore exact live poses and dynamic parts (hinges, wheel steer)
      for (let i = 0; i < savedTransforms.length; i++) {
        const st = savedTransforms[i];
        const sim = st.sim;
        if (!sim) continue;
        if (sim._syncVisualTransform) {
          sim._syncVisualTransform();
        }
        const vis = sim.visuals;
        if (vis && typeof vis.updateDynamicParts === 'function') {
          const spdMs = sim.vel ? hypot2(sim.vel.x || 0, sim.vel.z || 0) : 0;
          vis.updateDynamicParts(0, {
            rpm: sim.rpm,
            speedMs: spdMs,
            steerAngle: sim.steerAngle || 0,
            coolantTemp: sim.coolantTemp,
            wheelStates: sim.wheelVisualStates,
            hinges: {
              hood: sim.hoodAngle || 0,
              doorL: sim.doorLAngle || 0,
              doorR: sim.doorRAngle || 0,
              trunk: sim.trunkAngle || 0
            }
          });
        }
      }
      void allSims;
    }

    function rotateFreeCam(dx, dy) {
      if (!active) return;
      freeYaw -= dx * 0.0065;
      freePitch = clamp(freePitch - dy * 0.0055, -1.25, 1.25);
    }

    const _fwd = new THREE.Vector3();
    const _right = new THREE.Vector3();
    const _lookPt = new THREE.Vector3();
    let lastTimeText = '';

    function stepReplay(dt, keys, camera, allSims, getGroundHeightOrOpts) {
      if (!active) return;
      if (playing && totalFrames > 1) {
        cursorFloat += dt * 30.0 * playbackSpeed;
        if (cursorFloat >= totalFrames - 1) {
          cursorFloat = 0;
        }
        scrubber.value = String(Math.floor(cursorFloat));
      }

      const curSec = (cursorFloat / 30.0).toFixed(1).padStart(4, '0');
      const totSec = (Math.max(0, totalFrames - 1) / 30.0).toFixed(1).padStart(4, '0');
      const nextTimeText = curSec + 'S / ' + totSec + 'S';
      if (nextTimeText !== lastTimeText) {
        lastTimeText = nextTimeText;
        timeLbl.textContent = nextTimeText;
      }

      applySnapshotToVisuals(cursorFloat, allSims);

      if (camera) {
        if (freeCam) {
          const cp = Math.cos(freePitch);
          _fwd.set(-Math.sin(freeYaw) * cp, Math.sin(freePitch), -Math.cos(freeYaw) * cp);
          _right.set(Math.cos(freeYaw), 0, -Math.sin(freeYaw));
          const moveSpd = (keys.ShiftLeft || keys.ShiftRight) ? 26.0 : 12.0;
          const fwdIn = ((keys.KeyW || keys.ArrowUp) ? 1 : 0) - ((keys.KeyS || keys.ArrowDown) ? 1 : 0);
          const sideIn = ((keys.KeyD || keys.ArrowRight) ? 1 : 0) - ((keys.KeyA || keys.ArrowLeft) ? 1 : 0);
          const upIn = (keys.KeyE ? 1 : 0) - (keys.KeyQ ? 1 : 0);

          freePos.addScaledVector(_fwd, fwdIn * moveSpd * dt);
          freePos.addScaledVector(_right, sideIn * moveSpd * dt);
          let groundFn = defaultGetGroundHeight;
          if (typeof getGroundHeightOrOpts === 'function') {
            groundFn = getGroundHeightOrOpts;
          } else if (getGroundHeightOrOpts && typeof getGroundHeightOrOpts.getGroundHeight === 'function') {
            groundFn = getGroundHeightOrOpts.getGroundHeight;
          } else if (getGroundHeightOrOpts && typeof getGroundHeightOrOpts.sampleHeight === 'function') {
            groundFn = function (gx, gz) { return getGroundHeightOrOpts.sampleHeight(gx, gz); };
          } else if (getGroundHeightOrOpts && typeof getGroundHeightOrOpts.getGroundInfo === 'function') {
            groundFn = function (gx, gz) {
              const gi = getGroundHeightOrOpts.getGroundInfo(gx, gz);
              return (gi && Number.isFinite(gi.height)) ? gi.height : 0;
            };
          }
          let floorY = 0;
          if (groundFn) {
            const gh = groundFn(freePos.x, freePos.z);
            if (Number.isFinite(gh)) floorY = gh;
          }
          freePos.y = Math.max(floorY + 0.45, freePos.y + upIn * moveSpd * 0.75 * dt);

          camera.position.copy(freePos);
          _lookPt.copy(freePos).add(_fwd);
          camera.lookAt(_lookPt);
        } else if (allSims && allSims[0] && allSims[0].visuals && allSims[0].visuals.root) {
          const r = allSims[0].visuals.root;
          const yw = r.rotation.y;
          camera.position.set(
            r.position.x + Math.sin(yw) * 7.2,
            r.position.y + 2.6,
            r.position.z + Math.cos(yw) * 7.2
          );
          camera.lookAt(r.position.x, r.position.y + 0.55, r.position.z);
        }
      }
    }

    function clear() {
      writeIdx = 0;
      totalFrames = 0;
      recAccum = 0;
      cursorFloat = 0;
    }

    return {
      isActive: function () { return active; },
      toggleHideHud: toggleHideHud,
      togglePlay: function () {
        if (!active) return;
        playing = !playing;
        btnPlay.textContent = playing ? RS.pause : RS.play;
        btnPlay.classList.toggle('rp-active', playing);
      },
      recordFrame: recordFrame,
      enter: enter,
      exit: exit,
      rotateFreeCam: rotateFreeCam,
      stepReplay: stepReplay,
      clear: clear,
      dispose: function () {
        if (active) exit();
        unsubLang();
        clear();
        savedTransforms.length = 0;
        if (bar && bar.parentNode) bar.parentNode.removeChild(bar);
      }
    };
  }

  return {
    createVolumetricSmokeSystem: createVolumetricSmokeSystem,
    createReplayPhotoSystem: createReplayPhotoSystem
  };
});

export default registry.PSXVolumetricAndReplay;
