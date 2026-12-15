import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';

(function () {
  'use strict';

  function createRealismFX(scene) {
    const group = new THREE.Group();
    group.name = 'RealismFXGroup';
    scene.add(group);

    // Preallocated scratch objects for zero-allocation hot loops
    const _mat4 = new THREE.Matrix4();
    const _pos = new THREE.Vector3();
    const _quat = new THREE.Quaternion();
    const _euler = new THREE.Euler();
    const _scale = new THREE.Vector3();
    const _idQuat = new THREE.Quaternion();

    // =========================================================================
    // 1. INSTANCED 3D SHATTERED GLASS SHARDS POOL (120 -> 1 InstancedMesh)
    // =========================================================================
    const MAX_SHARDS = 120;
    const shardGeo = new THREE.BufferGeometry();
    const sVerts = new Float32Array([
      -0.06, -0.04, 0,
       0.07, -0.02, 0,
       0.01,  0.06, 0
    ]);
    shardGeo.setAttribute('position', new THREE.BufferAttribute(sVerts, 3));
    shardGeo.computeVertexNormals();

    const shardMat = new THREE.MeshBasicMaterial({
      color: 0xdaf2ff,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false
    });

    if (registry.PSXPipeline && registry.PSXPipeline.applyPSXDitherToMaterial) registry.PSXPipeline.applyPSXDitherToMaterial(shardMat, 'fx_shards');
    const shardMesh = new THREE.InstancedMesh(shardGeo, shardMat, MAX_SHARDS);
    shardMesh.count = 0;
    shardMesh.visible = false;
    shardMesh.frustumCulled = false;
    shardMesh.renderOrder = 5;
    shardMesh.name = 'instanced-glass-shards';
    group.add(shardMesh);

    const shards = [];
    for (let i = 0; i < MAX_SHARDS; i++) {
      shards.push({
        active: false,
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        sc: 1, life: 0, maxLife: 2.5
      });
    }
    let shardCursor = 0;

    function spawnGlassShatter(wx, wy, wz, baseVx, baseVz, count) {
      const n = Math.min(count || 22, 32);
      for (let i = 0; i < n; i++) {
        const sh = shards[shardCursor];
        shardCursor = (shardCursor + 1) % MAX_SHARDS;
        sh.active = true;
        sh.x = wx + (Math.random() - 0.5) * 0.9;
        sh.y = wy + (Math.random() - 0.5) * 0.35;
        sh.z = wz + (Math.random() - 0.5) * 0.6;
        const ang = Math.random() * Math.PI * 2;
        const spd = 2.0 + Math.random() * 5.8;
        sh.vx = (baseVx || 0) * 0.45 + Math.cos(ang) * spd;
        sh.vy = 1.6 + Math.random() * 4.2;
        sh.vz = (baseVz || 0) * 0.45 + Math.sin(ang) * spd;
        sh.rx = Math.random() * 6.28;
        sh.ry = Math.random() * 6.28;
        sh.rz = Math.random() * 6.28;
        sh.vrx = (Math.random() - 0.5) * 18;
        sh.vry = (Math.random() - 0.5) * 18;
        sh.vrz = (Math.random() - 0.5) * 18;
        sh.life = 0;
        sh.maxLife = 1.8 + Math.random() * 1.4;
        sh.sc = 0.65 + Math.random() * 1.15;
      }
    }

    // =========================================================================
    // 2. INSTANCED SKIDMARKS & FLUID PUDDLES POOL (260 -> 1 InstancedMesh)
    // =========================================================================
    const MAX_DECALS = 260;
    const decalGeo = new THREE.PlaneGeometry(0.32, 0.72);
    decalGeo.rotateX(-Math.PI * 0.5);

    /** PROP-58: Combined 128x64 decal atlas (left half = feathered skidmark, right half = fluid puddle). */
    function makeDecalAtlasTex() {
      if (typeof document === 'undefined') return null;
      const W = 128, H = 64;
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      const img = ctx.createImageData(W, H);
      const d = img.data;
      // Left half [0..63]: feathered skidmark with tire tread ribs
      for (let y = 0; y < H; y++) {
        const ty = y / (H - 1);
        const endFade = Math.sin(Math.min(1, Math.max(0, ty)) * Math.PI);
        const lenMask = Math.pow(endFade, 0.45);
        for (let x = 0; x < 64; x++) {
          const tx = (x / 63) * 2 - 1;
          const edgeFade = Math.max(0, 1 - Math.pow(Math.abs(tx), 2.4));
          const rib = 0.78 + 0.22 * Math.cos(tx * Math.PI * 5);
          const a = Math.max(0, Math.min(1, edgeFade * lenMask * rib));
          const i = (y * W + x) * 4;
          d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; d[i + 3] = Math.round(a * 255);
        }
      }
      // Right half [64..127]: organic fluid puddle
      for (let y = 0; y < H; y++) {
        for (let x = 0; x < 64; x++) {
          const dx = (x - 32) / (64 * 0.46);
          const dy = (y - 32) / (64 * 0.46);
          const ang = Math.atan2(dy, dx);
          const wobble = 1.0 + 0.14 * Math.sin(ang * 3 + 0.5) + 0.08 * Math.cos(ang * 5 - 1.1);
          const r = Math.hypot(dx, dy) / wobble;
          const a = r >= 1.0 ? 0 : Math.pow(1.0 - r * r, 1.35);
          const i = (y * W + (64 + x)) * 4;
          d[i] = 255; d[i + 1] = 255; d[i + 2] = 255; d[i + 3] = Math.round(a * 255);
        }
      }
      ctx.putImageData(img, 0, 0);
      const tex = new THREE.CanvasTexture(c);
      tex.magFilter = THREE.LinearFilter;
      tex.minFilter = THREE.LinearFilter;
      tex.generateMipmaps = false;
      tex.needsUpdate = true;
      return tex;
    }

    const decalAtlasTex = makeDecalAtlasTex();
    const decalColorAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DECALS * 3), 3);
    const decalAlphaAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DECALS), 1);
    const decalUvAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_DECALS * 2), 2);
    decalGeo.setAttribute('aColor', decalColorAttr);
    decalGeo.setAttribute('aAlpha', decalAlphaAttr);
    decalGeo.setAttribute('aUvOffset', decalUvAttr);

    const bayerGlsl = (registry.PSXPipeline && registry.PSXPipeline.BAYER_GLSL)
      ? registry.PSXPipeline.BAYER_GLSL
      : 'float psxBayer4x4(vec2 p){vec2 c=floor(mod(p,4.0));vec2 b0=mod(c,2.0);vec2 b1=floor(c*0.5);return (abs(b0.x-b0.y)*8.0+b0.y*4.0+abs(b1.x-b1.y)*2.0+b1.y)/16.0;}';

    const decalMat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([
        THREE.UniformsLib.fog,
        {
          uMap: { value: decalAtlasTex },
          uHasMap: { value: decalAtlasTex ? 1.0 : 0.0 },
          uLightScale: { value: 1.0 }
        }
      ]),
      vertexShader: [
        'attribute vec3 aColor;',
        'attribute float aAlpha;',
        'attribute vec2 aUvOffset;',
        'varying vec2 vUv;',
        'varying vec3 vColor;',
        'varying float vAlpha;',
        '#include <fog_pars_vertex>',
        'void main() {',
        '  vUv = vec2(uv.x * 0.5 + aUvOffset.x, uv.y);',
        '  vColor = aColor;',
        '  vAlpha = aAlpha;',
        '  vec4 mvPosition = modelViewMatrix * instanceMatrix * vec4(position, 1.0);',
        '  gl_Position = projectionMatrix * mvPosition;',
        '  gl_Position.z -= 0.00035 * gl_Position.w;',
        '  #include <fog_vertex>',
        '}'
      ].join('\n'),
      fragmentShader: [
        'uniform sampler2D uMap;',
        'uniform float uHasMap;',
        'uniform float uLightScale;',
        'varying vec2 vUv;',
        'varying vec3 vColor;',
        'varying float vAlpha;',
        '#include <fog_pars_fragment>',
        bayerGlsl,
        'void main() {',
        '  vec4 tex = uHasMap > 0.5 ? texture2D(uMap, vUv) : vec4(1.0);',
        '  float a = tex.a * vAlpha;',
        '  if (a <= 0.01) discard;',
        '  gl_FragColor = vec4(tex.rgb * vColor * uLightScale, a);',
        '  #include <fog_fragment>',
        '  float psxDecalDither = psxBayer4x4(gl_FragCoord.xy) - 0.5;',
        '  gl_FragColor.rgb = clamp(floor(gl_FragColor.rgb * 31.0 + psxDecalDither + 0.5) / 31.0, 0.0, 1.0);',
        '}'
      ].join('\n'),
      fog: true,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4
    });

    const decalMesh = new THREE.InstancedMesh(decalGeo, decalMat, MAX_DECALS);
    decalMesh.count = 0;
    decalMesh.visible = false;
    decalMesh.frustumCulled = false;
    decalMesh.renderOrder = 2; // PROP-59: sea(1) < decals(2) < smoke/fire(5) < rain(8)
    decalMesh.name = 'instanced-decals';
    group.add(decalMesh);

    let decalCursor = 0;
    let decalCount = 0;
    // B25: Accumulate up to 2 disjoint dirty slot ranges (supporting ring-buffer wraparound)
    // and flush clearUpdateRanges() + addUpdateRange() once per frame before render.
    let dirty0Min = Infinity, dirty0Max = -1;
    let dirty1Min = Infinity, dirty1Max = -1;

    function recordDirtyDecalSlot(slot) {
      if (dirty0Max < 0) {
        dirty0Min = slot;
        dirty0Max = slot;
      } else if (slot >= dirty0Min - 1 && slot <= dirty0Max + 1) {
        if (slot < dirty0Min) dirty0Min = slot;
        if (slot > dirty0Max) dirty0Max = slot;
      } else if (dirty1Max < 0) {
        dirty1Min = slot;
        dirty1Max = slot;
      } else if (slot >= dirty1Min - 1 && slot <= dirty1Max + 1) {
        if (slot < dirty1Min) dirty1Min = slot;
        if (slot > dirty1Max) dirty1Max = slot;
      } else {
        dirty0Min = 0;
        dirty0Max = MAX_DECALS - 1;
        dirty1Min = Infinity;
        dirty1Max = -1;
      }
      if (dirty1Max >= 0 && dirty0Max + 1 >= dirty1Min && dirty1Max + 1 >= dirty0Min) {
        dirty0Min = Math.min(dirty0Min, dirty1Min);
        dirty0Max = Math.max(dirty0Max, dirty1Max);
        dirty1Min = Infinity;
        dirty1Max = -1;
      }
    }

    function applyAttrDirtyRanges(attr, itemSize) {
      if (typeof attr.clearUpdateRanges === 'function') {
        attr.clearUpdateRanges();
      }
      if (typeof attr.addUpdateRange === 'function') {
        attr.addUpdateRange(dirty0Min * itemSize, (dirty0Max - dirty0Min + 1) * itemSize);
        if (dirty1Max >= 0) {
          attr.addUpdateRange(dirty1Min * itemSize, (dirty1Max - dirty1Min + 1) * itemSize);
        }
      } else if (attr.updateRange) {
        const mn = dirty1Max >= 0 ? Math.min(dirty0Min, dirty1Min) : dirty0Min;
        const mx = dirty1Max >= 0 ? Math.max(dirty0Max, dirty1Max) : dirty0Max;
        attr.updateRange.offset = mn * itemSize;
        attr.updateRange.count = (mx - mn + 1) * itemSize;
      }
      attr.needsUpdate = true;
    }

    function flushDecalDirtyRanges() {
      if (dirty0Max < 0) return;
      applyAttrDirtyRanges(decalMesh.instanceMatrix, 16);
      applyAttrDirtyRanges(decalColorAttr, 3);
      applyAttrDirtyRanges(decalAlphaAttr, 1);
      applyAttrDirtyRanges(decalUvAttr, 2);
      dirty0Min = Infinity; dirty0Max = -1;
      dirty1Min = Infinity; dirty1Max = -1;
    }

    decalMesh.onBeforeRender = flushDecalDirtyRanges;

    const _decalUp = new THREE.Vector3(0, 1, 0);
    const _decalNorm = new THREE.Vector3();
    const _decalQAlign = new THREE.Quaternion();
    const _decalQYaw = new THREE.Quaternion();

    function writeDecalInstance(slot, wx, wy, wz, yaw, offset, normal, sx, sz, r, g, b, alpha, uOff) {
      _decalQYaw.setFromAxisAngle(_decalUp, yaw);
      if (normal && Number.isFinite(normal.x) && Number.isFinite(normal.y) && Number.isFinite(normal.z)) {
        _decalNorm.set(normal.x, normal.y, normal.z);
        const lenSq = _decalNorm.lengthSq();
        if (lenSq > 0.0001) {
          _decalNorm.multiplyScalar(1 / Math.sqrt(lenSq));
          _decalQAlign.setFromUnitVectors(_decalUp, _decalNorm);
          _quat.copy(_decalQAlign).multiply(_decalQYaw);
          _pos.set(wx + _decalNorm.x * offset, wy + _decalNorm.y * offset, wz + _decalNorm.z * offset);
        } else {
          _quat.copy(_decalQYaw);
          _pos.set(wx, wy + offset, wz);
        }
      } else {
        _quat.copy(_decalQYaw);
        _pos.set(wx, wy + offset, wz);
      }
      _mat4.compose(_pos, _quat, _scale.set(sx, 1, sz));
      decalMesh.setMatrixAt(slot, _mat4);
      decalColorAttr.array[slot * 3] = r;
      decalColorAttr.array[slot * 3 + 1] = g;
      decalColorAttr.array[slot * 3 + 2] = b;
      decalAlphaAttr.array[slot] = alpha;
      decalUvAttr.array[slot * 2] = uOff;
      decalUvAttr.array[slot * 2 + 1] = 0;
      if (slot + 1 > decalCount) decalCount = slot + 1;
      decalMesh.count = decalCount;
      decalMesh.visible = true;
      recordDirtyDecalSlot(slot);
    }

    function spawnSkidmark(wx, wy, wz, yaw, surface, widthScale, normal) {
      const slot = decalCursor;
      decalCursor = (decalCursor + 1) % MAX_DECALS;
      const isDirt = surface === 'dirt';
      writeDecalInstance(
        slot, wx, wy, wz, yaw, 0.018, normal, widthScale || 1.0, 1.0,
        isDirt ? 0.29 : 0.082, isDirt ? 0.22 : 0.090, isDirt ? 0.14 : 0.102,
        isDirt ? 0.62 : 0.68, 0.0
      );
    }

    function spawnFluidPuddle(wx, wy, wz, kind, normal) {
      const slot = decalCursor;
      decalCursor = (decalCursor + 1) % MAX_DECALS;
      const isFuel = kind === 'fuel';
      const sc = 1.4 + Math.random() * 1.1;
      writeDecalInstance(
        slot, wx, wy, wz, Math.random() * Math.PI * 2, 0.024, normal, sc, sc * 0.75,
        isFuel ? 0.23 : 0.047, isFuel ? 0.17 : 0.055, isFuel ? 0.10 : 0.071,
        isFuel ? 0.70 : 0.80, 0.5
      );
    }

    let lastTrack = null;

    function spawnScorchDecal(wx, wy, wz, normal) {
      const slot = decalCursor;
      decalCursor = (decalCursor + 1) % MAX_DECALS;
      writeDecalInstance(
        slot, wx, wy, wz, Math.random() * Math.PI * 2, 0.028, normal, 3.8, 3.5,
        0.032, 0.028, 0.026,
        0.92, 0.5
      );
    }

    // =========================================================================
    // 3. INSTANCED ENGINE/FUEL FIRE FLAMES POOL (64 -> 1 InstancedMesh)
    // =========================================================================
    const MAX_FLAMES = 64;
    const flameGeo = new THREE.PlaneGeometry(0.45, 0.55);
    const flameMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0.86, side: THREE.DoubleSide, depthWrite: false
    });
    if (registry.PSXPipeline && registry.PSXPipeline.applyPSXDitherToMaterial) registry.PSXPipeline.applyPSXDitherToMaterial(flameMat, 'fx_flames');
    const flameMesh = new THREE.InstancedMesh(flameGeo, flameMat, MAX_FLAMES);
    flameMesh.setColorAt(0, new THREE.Color(1, 0.5, 0.1));
    flameMesh.count = 0;
    flameMesh.visible = false;
    flameMesh.frustumCulled = false;
    flameMesh.renderOrder = 5;
    flameMesh.name = 'instanced-flames';
    group.add(flameMesh);

    const _flameHot = new THREE.Color(0xffd042);
    const _flameOrange = new THREE.Color(0xff5a18);
    const _flameRed = new THREE.Color(0xc82210);

    const flames = [];
    for (let i = 0; i < MAX_FLAMES; i++) {
      flames.push({
        active: false, x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 0.45, baseSize: 0.8, color: _flameOrange
      });
    }
    let flameCursor = 0;

    function emitFlame(wx, wy, wz, vx, vz, size, hot) {
      const f = flames[flameCursor];
      flameCursor = (flameCursor + 1) % MAX_FLAMES;
      f.active = true;
      f.x = wx; f.y = wy; f.z = wz;
      f.vx = (vx || 0) * 0.25 + (Math.random() - 0.5) * 0.8;
      f.vy = 2.2 + Math.random() * 2.4;
      f.vz = (vz || 0) * 0.25 + (Math.random() - 0.5) * 0.8;
      f.life = 0;
      f.maxLife = 0.28 + Math.random() * 0.26;
      f.baseSize = size || 0.9;
      f.color = hot ? _flameHot : (Math.random() > 0.35 ? _flameOrange : _flameRed);
    }

    function emitExplosionFireball(wx, wy, wz, particlePool, trackOpt) {
      if (particlePool && typeof particlePool.emitExplosionVolumetric === 'function') {
        particlePool.emitExplosionVolumetric(wx, wy, wz);
      } else {
        for (let i = 0; i < 16; i++) {
          const ang = Math.random() * Math.PI * 2;
          const r = Math.random() * 1.4;
          emitFlame(wx + Math.cos(ang) * r, wy + Math.random() * 1.2, wz + Math.sin(ang) * r, Math.cos(ang) * 7, Math.sin(ang) * 7, 1.4 + Math.random() * 1.5, i % 3 === 0);
        }
      }
      if (particlePool && particlePool.emitSparkBurst) {
        particlePool.emitSparkBurst(wx, wy + 0.5, wz, 28, 1.0);
      }
      const trk = trackOpt || lastTrack;
      const gi = (trk && typeof trk.getGroundInfo === 'function') ? trk.getGroundInfo(wx, wz) : null;
      const gY = (gi && Number.isFinite(gi.height)) ? gi.height : Math.max(0, wy - 0.5);
      const lift = (gi && Number.isFinite(gi.roadDecalLift)) ? gi.roadDecalLift : ((trk && Number.isFinite(trk.roadDecalLift)) ? trk.roadDecalLift : 0);
      spawnScorchDecal(wx, gY + lift, wz, gi ? gi.normal : null);
    }

    // =========================================================================
    // 4. INSTANCED WATER SPLASH FOAM POOL (64 -> 1 InstancedMesh)
    // =========================================================================
    const MAX_SPLASH = 64;
    const splashGeo = new THREE.BoxGeometry(0.14, 0.14, 0.14);
    const splashMat = new THREE.MeshBasicMaterial({
      color: 0xdcf4ff, transparent: true, opacity: 0.82, depthWrite: false
    });
    if (registry.PSXPipeline && registry.PSXPipeline.applyPSXDitherToMaterial) registry.PSXPipeline.applyPSXDitherToMaterial(splashMat, 'fx_splash');
    const splashMesh = new THREE.InstancedMesh(splashGeo, splashMat, MAX_SPLASH);
    splashMesh.count = 0;
    splashMesh.visible = false;
    splashMesh.frustumCulled = false;
    splashMesh.renderOrder = 5;
    splashMesh.name = 'instanced-water-splashes';
    group.add(splashMesh);

    const splashes = [];
    for (let i = 0; i < MAX_SPLASH; i++) {
      splashes.push({
        active: false, x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 0.9, baseSize: 1.0
      });
    }
    let splashCursor = 0;

    // Night lighting attenuation for unlit FX materials (decals, glass shards, water splashes)
    const _baseShardColor = new THREE.Color(0xdaf2ff);
    const _baseSplashColor = new THREE.Color(0xdcf4ff);
    let currentLightScale = 1.0;

    function setLightScale(scale) {
      const s = Number.isFinite(scale) ? clamp(scale, 0.12, 1.5) : 1.0;
      if (Math.abs(s - currentLightScale) < 1e-4) return;
      currentLightScale = s;
      if (decalMat.uniforms && decalMat.uniforms.uLightScale) {
        decalMat.uniforms.uLightScale.value = s;
      }
      shardMat.color.copy(_baseShardColor).multiplyScalar(s);
      splashMat.color.copy(_baseSplashColor).multiplyScalar(s);
    }

    function spawnWaterSplash(wx, wy, wz, intensity) {
      const pwr = clamp((intensity || 3.0) / 5.0, 0.5, 2.2);
      const n = Math.min(18, Math.max(8, Math.round(10 * pwr)));
      for (let i = 0; i < n; i++) {
        const sp = splashes[splashCursor];
        splashCursor = (splashCursor + 1) % MAX_SPLASH;
        sp.active = true;
        const ang = (i / n) * Math.PI * 2 + Math.random() * 0.4;
        const spd = (1.2 + Math.random() * 2.6) * pwr;
        sp.x = wx + (Math.random() - 0.5) * 0.4;
        sp.y = (wy != null ? wy : -0.05) + 0.08;
        sp.z = wz + (Math.random() - 0.5) * 0.4;
        sp.vx = Math.cos(ang) * spd;
        sp.vy = (2.2 + Math.random() * 3.0) * pwr;
        sp.vz = Math.sin(ang) * spd;
        sp.life = 0;
        sp.maxLife = 0.55 + Math.random() * 0.45;
        sp.baseSize = 0.7 + Math.random() * 1.1;
      }
    }

    let skidAccum = 0;
    let puddleAccum = 0;
    let flameAccum = 0;
    let scrapeAccum = 0;

    function updateVehiclesFX(dt, sims, track, particlePool) {
      if (track) lastTrack = track;
      skidAccum += dt;
      puddleAccum += dt;
      flameAccum += dt;
      scrapeAccum += dt;

      const doSkid = skidAccum >= 0.045;
      const doPuddle = puddleAccum >= 0.35;
      const doFlame = flameAccum >= 0.04;
      const doScrape = scrapeAccum >= 0.035;
      if (doSkid) skidAccum = 0;
      if (doPuddle) puddleAccum = 0;
      if (doFlame) flameAccum = 0;
      if (doScrape) scrapeAccum = 0;

      for (let sIdx = 0; sIdx < sims.length; sIdx++) {
        const sim = sims[sIdx];
        if (!sim || !sim.getTelemetry) continue;
        const tel = sim.getTelemetry();

        const trackDecalLift = (track && Number.isFinite(track.roadDecalLift)) ? track.roadDecalLift : 0;

        if (doSkid && tel.wheelSkid && tel.wheelWorldPos && tel.speedKmh > 6) {
          for (let w = 0; w < 4; w++) {
            if (tel.wheelSkid[w] > 0.25 && !(tel.wheelDetached && tel.wheelDetached[w])) {
              const wp = tel.wheelWorldPos[w];
              if (wp && Number.isFinite(wp.x)) {
                const gi = track && track.getGroundInfo ? track.getGroundInfo(wp.x, wp.z) : null;
                const lift = (gi && Number.isFinite(gi.roadDecalLift)) ? gi.roadDecalLift : trackDecalLift;
                const baseY = (gi && Number.isFinite(gi.height)) ? gi.height : wp.y;
                spawnSkidmark(wp.x, baseY + lift, wp.z, sim.yaw || 0, tel.surface, tel.tireBlown && tel.tireBlown[w] ? 0.55 : 1.0, gi ? gi.normal : null);
              }
            }
          }
        }

        const fuelLeakVal = tel.fuelLeakRate !== undefined ? tel.fuelLeakRate : (tel.fuelLeak || 0);
        if (doPuddle && (tel.oilLeak > 0.25 || fuelLeakVal > 0.25)) {
          const cy = Math.cos(sim.yaw || 0);
          const sy = Math.sin(sim.yaw || 0);
          const fwdX = -sy, fwdZ = -cy;
          if (tel.oilLeak > 0.25) {
            const ox = sim.pos.x + fwdX * 1.1;
            const oz = sim.pos.z + fwdZ * 1.1;
            const ogi = track && track.getGroundInfo ? track.getGroundInfo(ox, oz) : null;
            const oGroundH = ogi ? (ogi.height || 0) : 0;
            const oLift = (ogi && Number.isFinite(ogi.roadDecalLift)) ? ogi.roadDecalLift : trackDecalLift;
            if (Math.abs(sim.pos.y - oGroundH) < 1.6) {
              spawnFluidPuddle(ox, oGroundH + oLift, oz, 'oil', ogi ? ogi.normal : null);
            }
          }
          if (fuelLeakVal > 0.25) {
            const fx = sim.pos.x - fwdX * 1.3;
            const fz = sim.pos.z - fwdZ * 1.3;
            const fgi = track && track.getGroundInfo ? track.getGroundInfo(fx, fz) : null;
            const fGroundH = fgi ? (fgi.height || 0) : 0;
            const fLift = (fgi && Number.isFinite(fgi.roadDecalLift)) ? fgi.roadDecalLift : trackDecalLift;
            if (Math.abs(sim.pos.y - fGroundH) < 1.6) {
              spawnFluidPuddle(fx, fGroundH + fLift, fz, 'fuel', fgi ? fgi.normal : null);
            }
          }
        }

        if (doFlame && tel.fireIntensity > 0.05) {
          const cy = Math.cos(sim.yaw || 0);
          const sy = Math.sin(sim.yaw || 0);
          const fwdX = -sy, fwdZ = -cy;
          const cnt = tel.fireIntensity > 0.6 ? 2 : 1;
          for (let k = 0; k < cnt; k++) {
            const offsetFwd = tel.fuelLeak > 0.4 && k === 0 ? -1.1 : 1.15;
            const fx = sim.pos.x + fwdX * offsetFwd + (Math.random() - 0.5) * 0.55;
            const fz = sim.pos.z + fwdZ * offsetFwd + (Math.random() - 0.5) * 0.55;
            if (particlePool && typeof particlePool.emitVolumetricFire === 'function') {
              particlePool.emitVolumetricFire(fx, sim.pos.y + 0.32, fz, sim.vel.x, sim.vel.z, tel.fireIntensity);
            } else {
              emitFlame(fx, sim.pos.y + 0.35, fz, sim.vel.x, sim.vel.z, 0.7 + tel.fireIntensity * 0.9, k === 0);
            }
          }
          if (particlePool && particlePool.emit) {
            const smokeCnt = tel.fireIntensity > 0.45 ? 2 : 1;
            for (let sk = 0; sk < smokeCnt; sk++) {
              particlePool.emit(
                'darkSmoke',
                sim.pos.x + fwdX * (sk === 0 ? 1.05 : -0.6) + (Math.random() - 0.5) * 0.6,
                sim.pos.y + 0.85,
                sim.pos.z + fwdZ * (sk === 0 ? 1.05 : -0.6) + (Math.random() - 0.5) * 0.6,
                sim.vel.x * 0.2, 2.1 + tel.fireIntensity * 1.8, sim.vel.z * 0.2,
                0.60 + tel.fireIntensity * 0.65, 1.05 + tel.fireIntensity * 0.35
              );
            }
          }
        }

        if (doScrape && particlePool) {
          if (particlePool.emitSparkBurst) {
            const scrape = Math.max(tel.scrapeIntensity || 0, tel.rimGrindIntensity || 0);
            if (scrape > 0.12 && tel.scrapePoint) {
              particlePool.emitSparkBurst(
                tel.scrapePoint.x,
                tel.scrapePoint.y + 0.08,
                tel.scrapePoint.z,
                Math.round(2 + scrape * 5),
                clamp(scrape * 0.75, 0.2, 0.85)
              );
            }
          }
          // Continuous bright orange rim-scrape sparks for punctured wheels rolling > 4.5 m/s on asphalt/concrete
          if (tel.wheelWorldPos && (tel.rimSpark || tel.wheels)) {
            const svx = sim.vel ? (sim.vel.x || 0) : 0;
            const svz = sim.vel ? (sim.vel.z || 0) : 0;
            const spdMs = tel.speedMs || Math.hypot(svx, svz);
            const invSpd = spdMs > 0.1 ? (1.0 / spdMs) : 0;
            const backX = -svx * invSpd;
            const backZ = -svz * invSpd;
            for (let w = 0; w < 4; w++) {
              const isRimSparking = (tel.wheels && tel.wheels[w] && tel.wheels[w].rimSpark) || (tel.rimSpark && tel.rimSpark[w]);
              if (!isRimSparking) continue;
              const wp = tel.wheelWorldPos[w];
              if (!wp || !Number.isFinite(wp.x)) continue;
              const nSparks = spdMs > 14 ? 4 : 3;
              if (particlePool.emit) {
                for (let k = 0; k < nSparks; k++) {
                  const spray = 3.2 + Math.random() * clamp(spdMs * 0.45, 2.5, 8.5);
                  const sideJitter = (Math.random() - 0.5) * 2.6;
                  particlePool.emit(
                    'spark',
                    wp.x + (Math.random() - 0.5) * 0.14,
                    wp.y + 0.06,
                    wp.z + (Math.random() - 0.5) * 0.14,
                    svx * 0.25 + backX * spray - backZ * sideJitter,
                    1.2 + Math.random() * 2.8,
                    svz * 0.25 + backZ * spray + backX * sideJitter,
                    0.12,
                    0.22 + Math.random() * 0.22
                  );
                }
              } else if (particlePool.emitSparkBurst) {
                particlePool.emitSparkBurst(wp.x, wp.y + 0.06, wp.z, nSparks, clamp(spdMs / 22, 0.45, 0.95));
              }
            }
          }
        }
      }
    }

    function step(dt, track, camera, lightScale) {
      if (track) lastTrack = track;
      if (lightScale !== undefined) setLightScale(lightScale);
      flushDecalDirtyRanges();
      const g = 14.5;

      // 1. Step & pack 3D glass shards
      let activeShards = 0;
      for (let i = 0; i < MAX_SHARDS; i++) {
        const sh = shards[i];
        if (!sh.active) continue;
        sh.life += dt;
        if (sh.life >= sh.maxLife) { sh.active = false; continue; }
        sh.vy -= g * dt;
        sh.x += sh.vx * dt;
        sh.y += sh.vy * dt;
        sh.z += sh.vz * dt;
        const gh = track && track.getGroundInfo ? (track.getGroundInfo(sh.x, sh.z).height || 0) : 0;
        if (sh.y < gh + 0.04) {
          sh.y = gh + 0.04;
          sh.vy = Math.abs(sh.vy) * 0.28;
          sh.vx *= 0.68; sh.vz *= 0.68;
          sh.vrx *= 0.5; sh.vry *= 0.5; sh.vrz *= 0.5;
        }
        sh.rx += sh.vrx * dt;
        sh.ry += sh.vry * dt;
        sh.rz += sh.vrz * dt;
        _quat.setFromEuler(_euler.set(sh.rx, sh.ry, sh.rz));
        _mat4.compose(_pos.set(sh.x, sh.y, sh.z), _quat, _scale.set(sh.sc, sh.sc, sh.sc));
        shardMesh.setMatrixAt(activeShards++, _mat4);
      }
      if (activeShards > 0) {
        shardMesh.count = activeShards;
        shardMesh.visible = true;
        shardMesh.instanceMatrix.needsUpdate = true;
      } else {
        shardMesh.count = 0;
        shardMesh.visible = false;
      }

      // 2. Step & pack animated flames (billboard toward camera)
      let activeFlames = 0;
      const camQ = camera && camera.quaternion ? camera.quaternion : _idQuat;
      for (let i = 0; i < MAX_FLAMES; i++) {
        const f = flames[i];
        if (!f.active) continue;
        f.life += dt;
        if (f.life >= f.maxLife) { f.active = false; continue; }
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.z += f.vz * dt;
        const t = f.life / f.maxLife;
        const sc = f.baseSize * (1.0 - t * 0.65);
        _mat4.compose(_pos.set(f.x, f.y, f.z), camQ, _scale.set(sc, sc * 1.25, sc));
        flameMesh.setMatrixAt(activeFlames, _mat4);
        flameMesh.setColorAt(activeFlames, f.color);
        activeFlames++;
      }
      if (activeFlames > 0) {
        flameMesh.count = activeFlames;
        flameMesh.visible = true;
        flameMesh.instanceMatrix.needsUpdate = true;
        if (flameMesh.instanceColor) flameMesh.instanceColor.needsUpdate = true;
      } else {
        flameMesh.count = 0;
        flameMesh.visible = false;
      }

      // 3. Step & pack water splash foam particles
      let activeSplash = 0;
      for (let i = 0; i < MAX_SPLASH; i++) {
        const sp = splashes[i];
        if (!sp.active) continue;
        sp.life += dt;
        if (sp.life >= sp.maxLife) { sp.active = false; continue; }
        sp.vy -= g * 0.85 * dt;
        sp.x += sp.vx * dt;
        sp.y += sp.vy * dt;
        sp.z += sp.vz * dt;
        const t = sp.life / sp.maxLife;
        const sc = Math.max(0.05, sp.baseSize * (1.0 - t * 0.75));
        _mat4.compose(_pos.set(sp.x, sp.y, sp.z), _idQuat, _scale.set(sc, sc, sc));
        splashMesh.setMatrixAt(activeSplash++, _mat4);
      }
      if (activeSplash > 0) {
        splashMesh.count = activeSplash;
        splashMesh.visible = true;
        splashMesh.instanceMatrix.needsUpdate = true;
      } else {
        splashMesh.count = 0;
        splashMesh.visible = false;
      }
    }

    function clear() {
      for (let i = 0; i < MAX_SHARDS; i++) shards[i].active = false;
      for (let i = 0; i < MAX_FLAMES; i++) flames[i].active = false;
      for (let i = 0; i < MAX_SPLASH; i++) splashes[i].active = false;
      shardMesh.count = 0; shardMesh.visible = false;
      decalCount = 0; decalCursor = 0; decalMesh.count = 0; decalMesh.visible = false;
      dirty0Min = Infinity; dirty0Max = -1; dirty1Min = Infinity; dirty1Max = -1;
      flameMesh.count = 0; flameMesh.visible = false;
      splashMesh.count = 0; splashMesh.visible = false;
    }

    function dispose() {
      clear();
      if (scene) scene.remove(group);
      shardGeo.dispose();
      shardMat.dispose();
      if (typeof shardMesh.dispose === 'function') shardMesh.dispose();
      decalGeo.dispose();
      decalMat.dispose();
      if (decalAtlasTex) decalAtlasTex.dispose();
      if (typeof decalMesh.dispose === 'function') decalMesh.dispose();
      flameGeo.dispose();
      flameMat.dispose();
      if (typeof flameMesh.dispose === 'function') flameMesh.dispose();
      splashGeo.dispose();
      splashMat.dispose();
      if (typeof splashMesh.dispose === 'function') splashMesh.dispose();
    }

    return {
      setLightScale: setLightScale,
      spawnGlassShatter: spawnGlassShatter,
      spawnSkidmark: spawnSkidmark,
      spawnFluidPuddle: spawnFluidPuddle,
      spawnScorchDecal: spawnScorchDecal,
      emitExplosionFireball: emitExplosionFireball,
      spawnWaterSplash: spawnWaterSplash,
      updateVehiclesFX: updateVehiclesFX,
      step: step,
      clear: clear,
      dispose: dispose
    };
  }

  registry.PSXRealismFX = {
    createRealismFX: createRealismFX
  };
})();

export default registry.PSXRealismFX;
