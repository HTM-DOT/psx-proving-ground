import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, lerp } from '../shared/math.js';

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
  function makeVolumetricRainCurtainTex() {
    if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
    const W = 128, H = 128;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    ctx.clearRect(0, 0, W, H);

    // Soft atmospheric mist bands + dense diagonal rain shafts
    for (let i = 0; i < 68; i++) {
      const rx = (i * 37) % W;
      const ry = (i * 53) % H;
      const len = 14 + (i % 18);
      const thick = (i % 5 === 0) ? 2 : 1;
      const alpha = 0.22 + (i % 4) * 0.11;
      ctx.fillStyle = 'rgba(188,214,232,' + alpha.toFixed(2) + ')';
      for (let s = 0; s < len; s++) {
        const px = (rx + Math.floor(s * 0.18)) % W;
        const py = (ry + s) % H;
        ctx.fillRect(px, py, thick, 1);
      }
    }
    // Subtle volumetric mist glow patches between rain shafts
    for (let m = 0; m < 10; m++) {
      const mx = (m * 41) % W;
      const my = (m * 29) % H;
      ctx.fillStyle = 'rgba(165,192,212,0.08)';
      ctx.fillRect(mx, my, 22, 34);
    }

    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 2);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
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

    const state = {
      timeMode: 'day', // 'day' | 'sunset' | 'night' | 'auto' | 'clock'
      cycleT: 0.0,
      clockT: 0.0,     // 'clock': dayT set from outside, from the game clock
      sunAz: null,     // 'clock': the sun's bearing, radians (0 east, PI west)     // 0=day, 0.33=sunset, 0.66=night
      rainActive: false,
      rainIntensity: 0.0,
      isDark: false,
      dayT: 0.0 // where the sky is between day (0), golden hour (0.5) and night (1)
    };

    // --- 1. Volumetric 3D PSX Clouds (24 multi-lobe cumulus clusters) ---
    const cloudClusters = [];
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

    if (group && cloudMat) {
      const cloudGroup = new THREE.Group();
      cloudGroup.name = 'VolumetricClouds';
      let seed = 1337;
      function rnd() {
        seed = (seed * 1664525 + 1013904223) >>> 0;
        return seed / 4294967296;
      }

      for (let i = 0; i < 24; i++) {
        const cluster = new THREE.Group();
        const cx = (rnd() - 0.5) * 320;
        const cy = 44 + rnd() * 26;
        const cz = (rnd() - 0.5) * 320;
        cluster.position.set(cx, cy, cz);

        // 5-7 volumetric 3D puffs per cumulus cloud for true parallax & silhouette
        const puffCount = 5 + (i % 3);
        const puffs = [];
        for (let p = 0; p < puffCount; p++) {
          const w = 18 + rnd() * 18;
          const h = 11 + rnd() * 9;
          const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), cloudMat);
          mesh.position.set(
            (rnd() - 0.5) * 24,
            (rnd() - 0.35) * 6.5,
            (rnd() - 0.5) * 16
          );
          cluster.add(mesh);
          puffs.push(mesh);
        }
        cloudGroup.add(cluster);
        cloudClusters.push({ group: cluster, puffs: puffs, speedX: 1.4 + rnd() * 2.2, speedZ: 0.3 + rnd() * 0.7 });
      }
      group.add(cloudGroup);
    }

    // --- 2. Volumetric 3D Rain Curtains + Volumetric Wheel Spray ---
    const rainGroup = (typeof THREE !== 'undefined') ? new THREE.Group() : null;
    const rainTex = makeVolumetricRainCurtainTex();
    const rainTexFar = makeVolumetricRainCurtainTex();
    if (rainTexFar) rainTexFar.repeat.set(5, 3);
    const rainMats = [];
    const sprayPool = [];

    if (group && rainGroup && typeof THREE !== 'undefined') {
      rainGroup.name = 'VolumetricRain';
      rainGroup.visible = false;

      // 3 nested open-ended volumetric rain cylinders surrounding the player for deep 3D parallax
      const radii = [10, 22, 38];
      const heights = [26, 34, 46];
      for (let i = 0; i < radii.length; i++) {
        const tex = i === 0 ? rainTex : rainTexFar;
        const mat = new THREE.MeshBasicMaterial({
          map: tex,
          color: 0xc2dced,
          transparent: true,
          opacity: 0.42 - i * 0.08,
          depthWrite: false,
          side: THREE.DoubleSide
        });
        rainMats.push({ mat: mat, tex: tex, speed: 2.8 + i * 0.8 });
        const cyl = new THREE.Mesh(new THREE.CylinderGeometry(radii[i], radii[i], heights[i], 12, 1, true), mat);
        cyl.position.y = heights[i] * 0.42;
        rainGroup.add(cyl);
      }
      group.add(rainGroup);

      // Pooled volumetric wheel-spray mist plumes
      const sprayMat = new THREE.MeshBasicMaterial({
        map: makeSprayPuffTex(),
        transparent: true,
        opacity: 0.48,
        depthWrite: false,
        side: THREE.DoubleSide
      });
      for (let i = 0; i < 24; i++) {
        const m = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.2), sprayMat);
        m.visible = false;
        group.add(m);
        sprayPool.push({ mesh: m, life: 0, maxLife: 0.45, vx: 0, vy: 0, vz: 0 });
      }
    }
    let sprayCursor = 0;

    // --- 3. Persistent Ground Skidmarks & Oil/Coolant Stain Decals (Item 20) ---
    const DECAL_CAP = 140;
    const decals = [];
    let decalCursor = 0;
    const skidMat = (typeof THREE !== 'undefined')
      ? new THREE.MeshBasicMaterial({ color: 0x16171a, transparent: true, opacity: 0.58, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12 })
      : null;
    const oilMat = (typeof THREE !== 'undefined')
      ? new THREE.MeshBasicMaterial({ color: 0x14181e, transparent: true, opacity: 0.68, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12 })
      : null;

    if (group && skidMat) {
      const skidGeo = new THREE.PlaneGeometry(0.32, 1.15);
      for (let i = 0; i < DECAL_CAP; i++) {
        const m = new THREE.Mesh(skidGeo, skidMat);
        m.rotation.x = -Math.PI * 0.5;
        m.visible = false;
        group.add(m);
        decals.push({ mesh: m, active: false });
      }
    }

    function addSkidDecal(x, y, z, yaw, isOil) {
      if (decals.length === 0) return;
      const d = decals[decalCursor];
      decalCursor = (decalCursor + 1) % DECAL_CAP;
      d.active = true;
      d.mesh.material = isOil ? oilMat : skidMat;
      d.mesh.position.set(x, y + 0.105, z);
      d.mesh.rotation.set(-Math.PI * 0.5, 0, yaw || 0);
      if (isOil) {
        d.mesh.scale.set(2.4, 1.1, 1.0);
      } else {
        d.mesh.scale.set(1.0, 1.0, 1.0);
      }
      d.mesh.visible = true;
    }

    function clearDecals() {
      for (let i = 0; i < decals.length; i++) {
        decals[i].active = false;
        decals[i].mesh.visible = false;
      }
      decalCursor = 0;
    }

    function setTimeMode(mode) {
      if (mode === 'day' || mode === 'sunset' || mode === 'night' || mode === 'auto' || mode === 'clock') {
        state.timeMode = mode;
      }
      return state.timeMode;
    }

    /** Drive the sky from the game clock: dayT 0 day .. 1 night, sunAz the sun's bearing. */
    function setClock(dayT, sunAz) {
      state.timeMode = 'clock';
      state.clockT = clamp(dayT, 0, 1);
      state.sunAz = sunAz == null ? null : sunAz;
    }

    function setRainActive(active) {
      state.rainActive = Boolean(active);
      return state.rainActive;
    }

    const _cSky = (typeof THREE !== 'undefined') ? new THREE.Color() : null;
    const _cSun = (typeof THREE !== 'undefined') ? new THREE.Color() : null;
    const _cCloud = (typeof THREE !== 'undefined') ? new THREE.Color() : null;
    let decalTimer = 0;

    function applySkyPalette(dayT, rainK) {
      if (!scene || !_cSky) return;
      // dayT: 0 = bright afternoon day, 0.5 = golden sunset, 1.0 = moonlit night
      let skyR, skyG, skyB, sunR, sunG, sunB, sunInt, sunY, cloudR, cloudG, cloudB;
      if (dayT <= 0.5) {
        const k = dayT * 2.0;
        skyR = lerp(0.62, 0.84, k); skyG = lerp(0.70, 0.46, k); skyB = lerp(0.77, 0.34, k);
        sunR = lerp(1.00, 1.00, k); sunG = lerp(0.90, 0.56, k); sunB = lerp(0.75, 0.28, k);
        sunInt = lerp(1.55, 1.22, k);
        sunY = lerp(112, 26, k);
        cloudR = lerp(1.00, 1.00, k); cloudG = lerp(0.99, 0.72, k); cloudB = lerp(0.97, 0.54, k);
      } else {
        const k = (dayT - 0.5) * 2.0;
        skyR = lerp(0.84, 0.08, k); skyG = lerp(0.46, 0.11, k); skyB = lerp(0.34, 0.19, k);
        sunR = lerp(1.00, 0.46, k); sunG = lerp(0.56, 0.58, k); sunB = lerp(0.28, 0.84, k);
        sunInt = lerp(1.22, 0.34, k);
        sunY = lerp(26, 68, k);
        cloudR = lerp(1.00, 0.24, k); cloudG = lerp(0.72, 0.28, k); cloudB = lerp(0.54, 0.42, k);
      }

      // Stormy overcast darkening during volumetric rain
      if (rainK > 0.01) {
        skyR = lerp(skyR, skyR * 0.52 + 0.14, rainK);
        skyG = lerp(skyG, skyG * 0.55 + 0.16, rainK);
        skyB = lerp(skyB, skyB * 0.60 + 0.19, rainK);
        sunInt *= (1.0 - rainK * 0.42);
        cloudR = lerp(cloudR, 0.44, rainK * 0.75);
        cloudG = lerp(cloudG, 0.48, rainK * 0.75);
        cloudB = lerp(cloudB, 0.54, rainK * 0.75);
      }

      _cSky.setRGB(skyR, skyG, skyB);
      if (scene.background && scene.background.copy) scene.background.copy(_cSky);
      if (scene.fog) {
        scene.fog.color.copy(_cSky);
        const fogK = scene.userData.fogScale || 1; // longer view on the open world
        scene.fog.near = lerp(48, 22, rainK * 0.8 + (dayT > 0.7 ? 0.25 : 0)) * fogK;
        scene.fog.far = lerp(195, 118, rainK * 0.75 + (dayT > 0.7 ? 0.2 : 0)) * fogK;
      }
      if (lights && lights.sun) {
        _cSun.setRGB(sunR, sunG, sunB);
        lights.sun.color.copy(_cSun);
        lights.sun.intensity = sunInt;
        lights.sun.position.y = sunY;
        if (state.timeMode === 'clock' && state.sunAz != null) {
          // swing the sun across the sky with the hour: east in the morning, west at dusk
          const r = 120;
          lights.sun.position.x = Math.cos(state.sunAz) * r;
          lights.sun.position.z = Math.sin(state.sunAz) * r * 0.55 + 30;
        }
      }
      if (lights && lights.hemi) {
        lights.hemi.intensity = lerp(0.88, 0.3, clamp((dayT - 0.35) / 0.65, 0, 1)) * (1 - rainK * 0.25);
      }
      if (cloudMat) {
        _cCloud.setRGB(cloudR, cloudG, cloudB);
        cloudMat.color.copy(_cCloud);
        cloudMat.opacity = 0.80 + rainK * 0.14;
      }
      state.isDark = dayT >= 0.42;
      state.dayT = dayT;
    }

    function update(dt, playerSim, camera, track) {
      const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));

      // Smooth rain intensity transition
      const rainTarget = state.rainActive ? 1.0 : 0.0;
      state.rainIntensity += (rainTarget - state.rainIntensity) * Math.min(1, stepDt * 2.2);

      // Day / Sunset / Night sky & lighting cycle
      let dayT = 0.0;
      if (state.timeMode === 'sunset') dayT = 0.5;
      else if (state.timeMode === 'night') dayT = 1.0;
      else if (state.timeMode === 'clock') dayT = state.clockT;
      else if (state.timeMode === 'auto') {
        state.cycleT = (state.cycleT + stepDt / 48.0) % 2.0;
        dayT = state.cycleT <= 1.0 ? state.cycleT : (2.0 - state.cycleT);
      }
      applySkyPalette(dayT, state.rainIntensity);

      // Drift volumetric 3D clouds & orient lobes softly toward camera
      const windBoost = 1.0 + state.rainIntensity * 2.2;
      for (let i = 0; i < cloudClusters.length; i++) {
        const cl = cloudClusters[i];
        cl.group.position.x += cl.speedX * windBoost * stepDt;
        cl.group.position.z += cl.speedZ * windBoost * stepDt;
        if (cl.group.position.x > 170) cl.group.position.x -= 340;
        if (cl.group.position.z > 170) cl.group.position.z -= 340;
        if (camera) {
          for (let p = 0; p < cl.puffs.length; p++) {
            cl.puffs[p].lookAt(camera.position);
          }
        }
      }

      // Update volumetric 3D rain curtains around player
      if (rainGroup) {
        const showRain = state.rainIntensity > 0.03;
        rainGroup.visible = showRain;
        if (showRain) {
          const cx = playerSim ? playerSim.pos.x : (camera ? camera.position.x : 0);
          const cz = playerSim ? playerSim.pos.z : (camera ? camera.position.z : 0);
          rainGroup.position.set(cx, 0, cz);
          for (let i = 0; i < rainMats.length; i++) {
            const rm = rainMats[i];
            if (rm.tex) {
              rm.tex.offset.y = (rm.tex.offset.y + stepDt * rm.speed) % 1.0;
              rm.tex.offset.x = (rm.tex.offset.x - stepDt * 0.25) % 1.0;
            }
            rm.mat.opacity = (0.44 - i * 0.08) * state.rainIntensity;
          }
        }
      }

      // Volumetric wheel-spray mist plumes in rain
      if (playerSim && state.rainIntensity > 0.15 && sprayPool.length > 0) {
        const spd = Math.hypot(playerSim.vel.x, playerSim.vel.z);
        if (spd > 5.0 && Math.random() < clamp(spd / 22.0, 0.2, 0.9)) {
          const wi = (Math.random() < 0.5) ? 2 : 3;
          if (playerSim.wheelGrounded && playerSim.wheelGrounded[wi] && playerSim.wheelWorldPos) {
            const wp = playerSim.wheelWorldPos[wi];
            const sp = sprayPool[sprayCursor];
            sprayCursor = (sprayCursor + 1) % sprayPool.length;
            sp.life = sp.maxLife;
            sp.mesh.position.set(wp.x, wp.y + 0.32, wp.z);
            sp.vx = playerSim.vel.x * 0.25 + (Math.random() - 0.5) * 1.6;
            sp.vy = 1.6 + Math.min(3.5, spd * 0.14);
            sp.vz = playerSim.vel.z * 0.25 + (Math.random() - 0.5) * 1.6;
            sp.mesh.visible = true;
          }
        }
      }
      for (let i = 0; i < sprayPool.length; i++) {
        const sp = sprayPool[i];
        if (sp.life > 0) {
          sp.life -= stepDt;
          if (sp.life <= 0) {
            sp.mesh.visible = false;
          } else {
            sp.mesh.position.x += sp.vx * stepDt;
            sp.mesh.position.y += sp.vy * stepDt;
            sp.mesh.position.z += sp.vz * stepDt;
            sp.vy -= 4.2 * stepDt;
            const f = 1.0 - sp.life / sp.maxLife;
            const sc = 0.7 + f * 1.9;
            sp.mesh.scale.set(sc, sc, 1);
            if (camera) sp.mesh.lookAt(camera.position);
          }
        }
      }

      // Persistent skidmarks & oil/fuel stains on ground
      decalTimer += stepDt;
      if (playerSim && decalTimer >= 0.055) {
        decalTimer = 0;
        const spd = Math.hypot(playerSim.vel.x, playerSim.vel.z);
        if (spd > 2.2 && playerSim.wheelSkid && playerSim.wheelWorldPos) {
          for (let wi = 0; wi < 4; wi++) {
            if (playerSim.wheelGrounded[wi] && playerSim.wheelSkid[wi] > 0.30) {
              const wp = playerSim.wheelWorldPos[wi];
              addSkidDecal(wp.x, wp.y, wp.z, playerSim.yaw, false);
            }
          }
        }
        if ((playerSim.oilLeak > 0.28 || playerSim.fuelLeak > 0.28) && Math.random() < 0.45) {
          const gy = (track && typeof track.getGroundInfo === 'function')
            ? track.getGroundInfo(playerSim.pos.x, playerSim.pos.z).height : 0;
          addSkidDecal(playerSim.pos.x, gy, playerSim.pos.z, playerSim.yaw, true);
        }
      }

      return state;
    }

    return {
      setTimeMode: setTimeMode,
      setRainActive: setRainActive,
      setClock: setClock,
      clearDecals: clearDecals,
      update: update,
      getState: function () { return state; }
    };
  }

  return {
    createVolumetricAtmosphere: createVolumetricAtmosphere
  };
});

export default registry.PSXVolumetricAtmosphere;
