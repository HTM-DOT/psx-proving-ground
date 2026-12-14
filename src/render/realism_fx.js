import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';

(function () {
  'use strict';

  function createRealismFX(scene) {
    const group = new THREE.Group();
    group.name = 'RealismFXGroup';
    scene.add(group);

    // =========================================================================
    // 1. 3D SHATTERED GLASS SHARDS POOL (120 spinning translucent shards)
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

    const shards = [];
    for (let i = 0; i < MAX_SHARDS; i++) {
      const m = new THREE.Mesh(shardGeo, shardMat);
      m.visible = false;
      group.add(m);
      shards.push({
        mesh: m,
        active: false,
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: 0, rz: 0,
        vrx: 0, vry: 0, vrz: 0,
        life: 0, maxLife: 2.5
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
        const sc = 0.65 + Math.random() * 1.15;
        sh.mesh.scale.set(sc, sc, sc);
        sh.mesh.position.set(sh.x, sh.y, sh.z);
        sh.mesh.visible = true;
      }
    }

    // =========================================================================
    // 2. PERSISTENT SKIDMARKS & FLUID PUDDLES POOL (260 terrain decals)
    // =========================================================================
    const MAX_DECALS = 260;
    const decalGeo = new THREE.PlaneGeometry(0.32, 0.72);
    decalGeo.rotateX(-Math.PI * 0.5);

    function makeFeatheredSkidTex() {
      if (typeof document === 'undefined') return null;
      const W = 32, H = 64;
      const c = document.createElement('canvas');
      c.width = W; c.height = H;
      const ctx = c.getContext('2d');
      const img = ctx.createImageData(W, H);
      const d = img.data;
      for (let y = 0; y < H; y++) {
        const ty = y / (H - 1);
        const endFade = Math.sin(Math.min(1, Math.max(0, ty)) * Math.PI);
        const lenMask = Math.pow(endFade, 0.45);
        for (let x = 0; x < W; x++) {
          const tx = (x / (W - 1)) * 2 - 1;
          const edgeFade = Math.max(0, 1 - Math.pow(Math.abs(tx), 2.4));
          // Subtle longitudinal tire tread ribs
          const rib = 0.78 + 0.22 * Math.cos(tx * Math.PI * 5);
          const a = Math.max(0, Math.min(1, edgeFade * lenMask * rib));
          const i = (y * W + x) * 4;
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

    function makeFeatheredPuddleTex() {
      if (typeof document === 'undefined') return null;
      const S = 64;
      const c = document.createElement('canvas');
      c.width = S; c.height = S;
      const ctx = c.getContext('2d');
      const img = ctx.createImageData(S, S);
      const d = img.data;
      for (let y = 0; y < S; y++) {
        for (let x = 0; x < S; x++) {
          const dx = (x - S * 0.5) / (S * 0.46);
          const dy = (y - S * 0.5) / (S * 0.46);
          const ang = Math.atan2(dy, dx);
          const wobble = 1.0 + 0.14 * Math.sin(ang * 3 + 0.5) + 0.08 * Math.cos(ang * 5 - 1.1);
          const r = Math.hypot(dx, dy) / wobble;
          const a = r >= 1.0 ? 0 : Math.pow(1.0 - r * r, 1.35);
          const i = (y * S + x) * 4;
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

    const skidTex = makeFeatheredSkidTex();
    const puddleTex = makeFeatheredPuddleTex();

    const skidAsphaltMat = new THREE.MeshBasicMaterial({
      color: 0x15171a, map: skidTex, transparent: true, opacity: 0.68, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12
    });
    const skidDirtMat = new THREE.MeshBasicMaterial({
      color: 0x4a3824, map: skidTex, transparent: true, opacity: 0.62, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12
    });
    const puddleOilMat = new THREE.MeshBasicMaterial({
      color: 0x0c0e12, map: puddleTex, transparent: true, opacity: 0.80, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12
    });
    const puddleFuelMat = new THREE.MeshBasicMaterial({
      color: 0x3b2c1a, map: puddleTex, transparent: true, opacity: 0.70, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -12
    });

    const decals = [];
    for (let i = 0; i < MAX_DECALS; i++) {
      const m = new THREE.Mesh(decalGeo, skidAsphaltMat);
      m.visible = false;
      group.add(m);
      decals.push({ mesh: m, active: false });
    }
    let decalCursor = 0;

    const _decalUp = new THREE.Vector3(0, 1, 0);
    const _decalNorm = new THREE.Vector3();
    const _decalQAlign = new THREE.Quaternion();
    const _decalQYaw = new THREE.Quaternion();

    function placeDecal(mesh, wx, wy, wz, yaw, offset, normal) {
      _decalQYaw.setFromAxisAngle(_decalUp, yaw);
      if (normal && Number.isFinite(normal.x) && Number.isFinite(normal.y) && Number.isFinite(normal.z)) {
        _decalNorm.set(normal.x, normal.y, normal.z);
        const lenSq = _decalNorm.lengthSq();
        if (lenSq > 0.0001) {
          _decalNorm.multiplyScalar(1 / Math.sqrt(lenSq));
          _decalQAlign.setFromUnitVectors(_decalUp, _decalNorm);
          mesh.quaternion.copy(_decalQAlign).multiply(_decalQYaw);
          mesh.position.set(wx + _decalNorm.x * offset, wy + _decalNorm.y * offset, wz + _decalNorm.z * offset);
          return;
        }
      }
      mesh.quaternion.copy(_decalQYaw);
      mesh.position.set(wx, wy + offset, wz);
    }

    function spawnSkidmark(wx, wy, wz, yaw, surface, widthScale, normal) {
      const d = decals[decalCursor];
      decalCursor = (decalCursor + 1) % MAX_DECALS;
      d.active = true;
      d.mesh.material = surface === 'dirt' ? skidDirtMat : skidAsphaltMat;
      placeDecal(d.mesh, wx, wy, wz, yaw, 0.018, normal);
      const ws = widthScale || 1.0;
      d.mesh.scale.set(ws, 1, 1.0);
      d.mesh.visible = true;
    }

    function spawnFluidPuddle(wx, wy, wz, kind, normal) {
      const d = decals[decalCursor];
      decalCursor = (decalCursor + 1) % MAX_DECALS;
      d.active = true;
      d.mesh.material = kind === 'fuel' ? puddleFuelMat : puddleOilMat;
      placeDecal(d.mesh, wx, wy, wz, Math.random() * Math.PI * 2, 0.024, normal);
      const sc = 1.4 + Math.random() * 1.1;
      d.mesh.scale.set(sc, 1, sc * 0.75);
      d.mesh.visible = true;
    }

    // =========================================================================
    // 3. ANIMATED ENGINE/FUEL FIRE FLAMES POOL (64 rising pixel flames)
    // =========================================================================
    const MAX_FLAMES = 64;
    const flameGeo = new THREE.PlaneGeometry(0.45, 0.55);
    const flameMatHot = new THREE.MeshBasicMaterial({
      color: 0xffd042, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false
    });
    const flameMatOrange = new THREE.MeshBasicMaterial({
      color: 0xff5a18, transparent: true, opacity: 0.84, side: THREE.DoubleSide, depthWrite: false
    });
    const flameMatRed = new THREE.MeshBasicMaterial({
      color: 0xc82210, transparent: true, opacity: 0.75, side: THREE.DoubleSide, depthWrite: false
    });

    const flames = [];
    for (let i = 0; i < MAX_FLAMES; i++) {
      const m = new THREE.Mesh(flameGeo, flameMatOrange);
      m.visible = false;
      group.add(m);
      flames.push({
        mesh: m, active: false,
        x: 0, y: 0, z: 0,
        vx: 0, vy: 0, vz: 0,
        life: 0, maxLife: 0.45, baseSize: 0.8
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
      f.mesh.material = hot ? flameMatHot : (Math.random() > 0.35 ? flameMatOrange : flameMatRed);
      f.mesh.position.set(wx, wy, wz);
      f.mesh.scale.set(f.baseSize, f.baseSize, f.baseSize);
      f.mesh.visible = true;
    }

    function emitExplosionFireball(wx, wy, wz, particlePool) {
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
    }

    let skidAccum = 0;
    let puddleAccum = 0;
    let flameAccum = 0;
    let scrapeAccum = 0;

    function updateVehiclesFX(dt, sims, track, particlePool) {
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

        // 1. Skidmarks on road/dirt from slipping or locked wheels
        if (doSkid && tel.wheelSkid && tel.wheelWorldPos && tel.speedKmh > 6) {
          for (let w = 0; w < 4; w++) {
            if (tel.wheelSkid[w] > 0.25 && !(tel.wheelDetached && tel.wheelDetached[w])) {
              const wp = tel.wheelWorldPos[w];
              if (wp && Number.isFinite(wp.x)) {
                const gi = track && track.getGroundInfo ? track.getGroundInfo(wp.x, wp.z) : null;
                spawnSkidmark(wp.x, wp.y, wp.z, sim.yaw || 0, tel.surface, tel.tireBlown && tel.tireBlown[w] ? 0.55 : 1.0, gi ? gi.normal : null);
              }
            }
          }
        }

        // 2. Oil / fuel puddles dripping onto ground
        if (doPuddle && (tel.oilLeak > 0.25 || tel.fuelLeak > 0.25)) {
          const cy = Math.cos(sim.yaw || 0);
          const sy = Math.sin(sim.yaw || 0);
          const fwdX = -sy, fwdZ = -cy;
          if (tel.oilLeak > 0.25) {
            const ox = sim.pos.x + fwdX * 1.1;
            const oz = sim.pos.z + fwdZ * 1.1;
            const ogi = track && track.getGroundInfo ? track.getGroundInfo(ox, oz) : null;
            spawnFluidPuddle(ox, ogi ? (ogi.height || 0) : 0, oz, 'oil', ogi ? ogi.normal : null);
          }
          if (tel.fuelLeak > 0.25) {
            const fx = sim.pos.x - fwdX * 1.3;
            const fz = sim.pos.z - fwdZ * 1.3;
            const fgi = track && track.getGroundInfo ? track.getGroundInfo(fx, fz) : null;
            spawnFluidPuddle(fx, fgi ? (fgi.height || 0) : 0, fz, 'fuel', fgi ? fgi.normal : null);
          }
        }

        // 3. Engine / Fuel volumetric fire + thick dark smoke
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
            particlePool.emit(
              'darkSmoke',
              sim.pos.x + fwdX * 1.0 + (Math.random() - 0.5) * 0.6,
              sim.pos.y + 0.85,
              sim.pos.z + fwdZ * 1.0 + (Math.random() - 0.5) * 0.6,
              sim.vel.x * 0.2, 2.1 + tel.fireIntensity * 1.5, sim.vel.z * 0.2,
              0.55 + tel.fireIntensity * 0.5, 0.95
            );
          }
        }

        // 4. Continuous metal scraping / bare-rim spark jets
        if (doScrape && particlePool && particlePool.emitSparkBurst) {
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
      }
    }

    function step(dt, track, camera) {
      const g = 14.5;
      // Step 3D glass shards
      for (let i = 0; i < MAX_SHARDS; i++) {
        const sh = shards[i];
        if (!sh.active) continue;
        sh.life += dt;
        if (sh.life >= sh.maxLife) {
          sh.active = false;
          sh.mesh.visible = false;
          continue;
        }
        sh.vy -= g * dt;
        sh.x += sh.vx * dt;
        sh.y += sh.vy * dt;
        sh.z += sh.vz * dt;
        const gh = track && track.getGroundInfo ? (track.getGroundInfo(sh.x, sh.z).height || 0) : 0;
        if (sh.y < gh + 0.04) {
          sh.y = gh + 0.04;
          sh.vy = Math.abs(sh.vy) * 0.28;
          sh.vx *= 0.68;
          sh.vz *= 0.68;
          sh.vrx *= 0.5;
          sh.vry *= 0.5;
          sh.vrz *= 0.5;
        }
        sh.rx += sh.vrx * dt;
        sh.ry += sh.vry * dt;
        sh.rz += sh.vrz * dt;
        sh.mesh.position.set(sh.x, sh.y, sh.z);
        sh.mesh.rotation.set(sh.rx, sh.ry, sh.rz);
      }

      // Step animated flames (billboard toward camera)
      for (let i = 0; i < MAX_FLAMES; i++) {
        const f = flames[i];
        if (!f.active) continue;
        f.life += dt;
        if (f.life >= f.maxLife) {
          f.active = false;
          f.mesh.visible = false;
          continue;
        }
        f.x += f.vx * dt;
        f.y += f.vy * dt;
        f.z += f.vz * dt;
        const t = f.life / f.maxLife;
        const sc = f.baseSize * (1.0 - t * 0.65);
        f.mesh.position.set(f.x, f.y, f.z);
        f.mesh.scale.set(sc, sc * 1.25, sc);
        if (camera && camera.quaternion) {
          f.mesh.quaternion.copy(camera.quaternion);
        }
      }
    }

    function clear() {
      for (let i = 0; i < MAX_SHARDS; i++) {
        shards[i].active = false;
        shards[i].mesh.visible = false;
      }
      for (let i = 0; i < MAX_DECALS; i++) {
        decals[i].active = false;
        decals[i].mesh.visible = false;
      }
      for (let i = 0; i < MAX_FLAMES; i++) {
        flames[i].active = false;
        flames[i].mesh.visible = false;
      }
    }

    return {
      spawnGlassShatter: spawnGlassShatter,
      spawnSkidmark: spawnSkidmark,
      spawnFluidPuddle: spawnFluidPuddle,
      emitExplosionFireball: emitExplosionFireball,
      updateVehiclesFX: updateVehiclesFX,
      step: step,
      clear: clear
    };
  }

  registry.PSXRealismFX = {
    createRealismFX: createRealismFX
  };
})();

export default registry.PSXRealismFX;
