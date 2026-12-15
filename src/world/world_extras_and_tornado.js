import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp } from '../shared/math.js';

/**
 * Items 13, 14, 15: Physical Volumetric PSX Tornado, Police Spike Strips & Destructible Scenery Props
 * - Volumetric multi-tier spinning PSX tornado funnel (single InstancedMesh, 1 draw call) with aerodynamic lift & swirl forces
 * - Deployable & map-placed police spike strips (shared geometry/materials, capped at 6) that puncture individual wheels on contact
 * - Destructible poles, traffic lights, signs, cones, crates, fences, and erupting water hydrants
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXWorldExtras = api;
  }
})(registry, function () {
  'use strict';

  const MAX_SPIKE_STRIPS = 6;

  function makeVolumetricPuffTex(rBase, gBase, bBase) {
    if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
    const S = 64;
    const c = document.createElement('canvas');
    c.width = S; c.height = S;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(S, S);
    const data = img.data;
    const bayer4 = [
      0, 8, 2, 10,
      12, 4, 14, 6,
      3, 11, 1, 9,
      15, 7, 13, 5
    ];
    for (let y = 0; y < S; y++) {
      for (let x = 0; x < S; x++) {
        const dx = (x - S * 0.5) / (S * 0.46);
        const dy = (y - S * 0.5) / (S * 0.46);
        const r2 = dx * dx + dy * dy;
        const soft = Math.max(0, 1.0 - r2);
        const shade = 0.72 + (1.0 - dy * 0.5) * 0.28;
        const threshold = (bayer4[((y & 3) << 2) | (x & 3)] + 0.5) / 16.0;
        const alpha = soft * soft > threshold * 0.48 ? clamp(soft * 0.78, 0, 0.78) : 0;
        const idx = (y * S + x) * 4;
        data[idx] = clamp(Math.round(rBase * shade), 0, 255);
        data[idx + 1] = clamp(Math.round(gBase * shade), 0, 255);
        data[idx + 2] = clamp(Math.round(bBase * shade), 0, 255);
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

  function sampleGround(track, x, z) {
    if (track && typeof track.getGroundInfo === 'function') {
      const gi = track.getGroundInfo(x, z);
      if (gi && Number.isFinite(gi.height)) return gi.height;
    }
    return 0;
  }

  function createWorldExtrasManager(scene, track, mapId) {
    const group = (typeof THREE !== 'undefined') ? new THREE.Group() : null;
    if (group) {
      group.name = 'WorldExtrasAndTornado';
      if (scene) scene.add(group);
    }

    const dustTex = makeVolumetricPuffTex(142, 134, 122);
    const waterTex = makeVolumetricPuffTex(175, 224, 245);

    // --- 1. Physical Volumetric PSX Tornado (A45/P89: single InstancedMesh, 1 draw call) ---
    const tornado = {
      active: false,
      x: 34,
      z: -24,
      angle: 0,
      radius: 30,
      group: null,
      instancedMesh: null,
      layers: [],
      debrisPuffs: []
    };

    const _instMat = (typeof THREE !== 'undefined') ? new THREE.Matrix4() : null;
    let tornadoGeo = null;
    let tornadoMat = null;

    function makePSXOpaque(opts) {
      if (registry.PSXPipeline && typeof registry.PSXPipeline.makePSXMaterial === 'function') {
        return registry.PSXPipeline.makePSXMaterial(opts);
      }
      return new THREE.MeshLambertMaterial(opts || {});
    }
    function applyPSXDither(mat, tag) {
      if (mat && registry.PSXPipeline && typeof registry.PSXPipeline.applyPSXDitherToMaterial === 'function') {
        registry.PSXPipeline.applyPSXDitherToMaterial(mat, tag);
      }
      return mat;
    }

    if (group && typeof THREE !== 'undefined') {
      const tGroup = new THREE.Group();
      tGroup.visible = false;
      tornadoGeo = new THREE.PlaneGeometry(1, 0.72);
      tornadoMat = applyPSXDither(new THREE.MeshBasicMaterial({
        map: dustTex,
        transparent: true,
        opacity: 0.54,
        depthWrite: false,
        side: THREE.DoubleSide
      }), 'tornado_puff');

      // 18 stacked volumetric swirling cloud rings (90 puffs total) in 1 InstancedMesh
      let totalPuffs = 0;
      for (let i = 0; i < 18; i++) {
        totalPuffs += 4 + (i % 3);
      }
      const instMesh = new THREE.InstancedMesh(tornadoGeo, tornadoMat, totalPuffs);
      instMesh.frustumCulled = false;

      const lightCol = new THREE.Color(0xffffff);
      const darkCol = new THREE.Color(0x625e58);
      let instIdx = 0;
      for (let i = 0; i < 18; i++) {
        const frac = i / 17;
        const r = 1.6 + Math.pow(frac, 1.45) * 14.5;
        const h = frac * 38.0;
        const sz = 2.8 + frac * 7.5;
        const puffsPerRing = 4 + (i % 3);
        const ringColor = (i % 2 === 0) ? lightCol : darkCol;
        const baseAngles = new Float32Array(puffsPerRing);
        const startIdx = instIdx;
        for (let p = 0; p < puffsPerRing; p++) {
          const a = (p / puffsPerRing) * Math.PI * 2;
          baseAngles[p] = a;
          const e = _instMat.elements;
          e[0] = sz; e[1] = 0;  e[2] = 0;  e[3] = 0;
          e[4] = 0;  e[5] = sz; e[6] = 0;  e[7] = 0;
          e[8] = 0;  e[9] = 0;  e[10] = 1; e[11] = 0;
          e[12] = Math.cos(a) * r; e[13] = h; e[14] = Math.sin(a) * r; e[15] = 1;
          instMesh.setMatrixAt(instIdx, _instMat);
          instMesh.setColorAt(instIdx, ringColor);
          instIdx++;
        }
        tornado.layers.push({
          startIdx: startIdx,
          count: puffsPerRing,
          baseAngles: baseAngles,
          ringAngle: 0,
          r: r,
          h: h,
          sz: sz,
          frac: frac,
          speed: 3.4 - frac * 1.4,
          swayPhase: i * 0.45
        });
      }
      instMesh.instanceMatrix.needsUpdate = true;
      if (instMesh.instanceColor) instMesh.instanceColor.needsUpdate = true;
      tGroup.add(instMesh);
      group.add(tGroup);
      tornado.group = tGroup;
      tornado.instancedMesh = instMesh;
    }

    // --- 2. Police Spike Strips (shared geometry/materials, capped at MAX_SPIKE_STRIPS) ---
    const spikeStrips = [];
    const spikeMat = (typeof THREE !== 'undefined') ? makePSXOpaque({ color: 0x26292e }) : null;
    const toothMat = (typeof THREE !== 'undefined') ? makePSXOpaque({ color: 0xd8dce0 }) : null;
    const stripeMat = (typeof THREE !== 'undefined') ? makePSXOpaque({ color: 0xdba822 }) : null;
    let spikeBarGeo = null;
    let spikeTrimGeo = null;
    let spikeToothGeo = null;

    function ensureSpikeGeos() {
      if (typeof THREE === 'undefined') return;
      if (!spikeBarGeo) spikeBarGeo = new THREE.BoxGeometry(1, 0.06, 0.42);
      if (!spikeTrimGeo) spikeTrimGeo = new THREE.BoxGeometry(1, 0.07, 0.08);
      if (!spikeToothGeo) spikeToothGeo = new THREE.ConeGeometry(0.035, 0.14, 4);
    }

    function addSpikeStrip(cx, cz, yaw, length, isDeployed) {
      const len = length || 6.4;
      const baseY = sampleGround(track, cx, cz);
      // Cap active spike strips at MAX_SPIKE_STRIPS (6), recycling oldest
      while (spikeStrips.length >= MAX_SPIKE_STRIPS) {
        const oldest = spikeStrips.shift();
        if (oldest && oldest.mesh && group) {
          group.remove(oldest.mesh);
        }
      }
      let mesh = null;
      if (group && typeof THREE !== 'undefined') {
        ensureSpikeGeos();
        mesh = new THREE.Group();
        const bar = new THREE.Mesh(spikeBarGeo, spikeMat);
        bar.scale.x = len;
        bar.position.y = 0.03;
        mesh.add(bar);
        const trim = new THREE.Mesh(spikeTrimGeo, stripeMat);
        trim.scale.x = len;
        trim.position.set(0, 0.035, 0.18);
        mesh.add(trim);
        const count = Math.max(8, Math.floor(len * 2.4));
        for (let i = 0; i < count; i++) {
          const tx = -len * 0.46 + (i / (count - 1)) * len * 0.92;
          const tMesh = new THREE.Mesh(spikeToothGeo, toothMat);
          tMesh.position.set(tx, 0.11, (i % 2 === 0 ? -0.07 : 0.07));
          mesh.add(tMesh);
        }
        mesh.position.set(cx, baseY, cz);
        mesh.rotation.y = yaw || 0;
        group.add(mesh);
      }
      spikeStrips.push({
        cx: cx, cz: cz, yaw: yaw || 0, halfLen: len * 0.5, halfWidth: 0.36, mesh: mesh, deployed: Boolean(isDeployed)
      });
    }

    // --- 3. Destructible Scenery Props (Poles, Traffic Lights, Hydrants, Cones, Crates, Fences) ---
    const props = [];
    const geysers = [];
    let geyserGeo = null;
    const propMats = (typeof THREE !== 'undefined') ? {
      pole: makePSXOpaque({ color: 0x626a72 }),
      cone: makePSXOpaque({ color: 0xe65c1e }),
      crate: makePSXOpaque({ color: 0x9c7244 }),
      fence: makePSXOpaque({ color: 0x8b6a44 }),
      hydrant: makePSXOpaque({ color: 0xc82822 }),
      sign: makePSXOpaque({ color: 0xd9aa24 }),
      redLamp: makePSXOpaque({ color: 0xff2820, emissive: 0xcc1812, emissiveIntensity: 1.4 }),
      greenLamp: makePSXOpaque({ color: 0x26d858, emissive: 0x18a840, emissiveIntensity: 1.4 }),
      geyser: applyPSXDither(new THREE.MeshBasicMaterial({ map: waterTex, transparent: true, opacity: 0.72, depthWrite: false, side: THREE.DoubleSide }), 'hydrant_geyser')
    } : null;

    function addProp(type, x, z, yaw) {
      const baseY = sampleGround(track, x, z);
      let mesh = null;
      let radius = 0.55;
      if (group && typeof THREE !== 'undefined') {
        mesh = new THREE.Group();
        if (type === 'cone') {
          const m = new THREE.Mesh(new THREE.ConeGeometry(0.24, 0.68, 6), propMats.cone);
          m.position.y = 0.34;
          mesh.add(m);
          radius = 0.42;
        } else if (type === 'crate') {
          const m = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.95, 0.95), propMats.crate);
          m.position.y = 0.48;
          mesh.add(m);
          radius = 0.72;
        } else if (type === 'fence') {
          const p1 = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.15, 0.14), propMats.fence);
          p1.position.set(-1.1, 0.58, 0);
          const p2 = p1.clone();
          p2.position.x = 1.1;
          const rail1 = new THREE.Mesh(new THREE.BoxGeometry(2.5, 0.16, 0.08), propMats.fence);
          rail1.position.set(0, 0.85, 0);
          const rail2 = rail1.clone();
          rail2.position.y = 0.42;
          mesh.add(p1, p2, rail1, rail2);
          radius = 1.15;
        } else if (type === 'pole' || type === 'trafficLight') {
          const h = type === 'trafficLight' ? 5.6 : 5.2;
          const shaft = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.13, h, 6), propMats.pole);
          shaft.position.y = h * 0.5;
          mesh.add(shaft);
          const arm = new THREE.Mesh(new THREE.BoxGeometry(1.8, 0.12, 0.12), propMats.pole);
          arm.position.set(0.85, h - 0.25, 0);
          mesh.add(arm);
          if (type === 'trafficLight') {
            const box = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.92, 0.32), spikeMat);
            box.position.set(1.55, h - 0.55, 0);
            const rL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 0.36), propMats.redLamp);
            rL.position.set(1.55, h - 0.34, 0);
            const gL = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.22, 0.36), propMats.greenLamp);
            gL.position.set(1.55, h - 0.76, 0);
            mesh.add(box, rL, gL);
          } else {
            const sign = new THREE.Mesh(new THREE.BoxGeometry(0.75, 0.75, 0.06), propMats.sign);
            sign.position.set(0, 2.8, 0.14);
            mesh.add(sign);
          }
          radius = 0.55;
        } else if (type === 'hydrant') {
          const body = new THREE.Mesh(new THREE.CylinderGeometry(0.18, 0.22, 0.82, 6), propMats.hydrant);
          body.position.y = 0.41;
          const cap = new THREE.Mesh(new THREE.SphereGeometry(0.18, 6, 5), propMats.hydrant);
          cap.position.y = 0.84;
          const nozzle = new THREE.Mesh(new THREE.BoxGeometry(0.46, 0.12, 0.12), propMats.hydrant);
          nozzle.position.y = 0.58;
          mesh.add(body, cap, nozzle);
          radius = 0.48;
        }
        mesh.position.set(x, baseY, z);
        mesh.rotation.y = yaw || 0;
        group.add(mesh);
      }

      props.push({
        type: type,
        homeX: x, homeY: baseY, homeZ: z, homeYaw: yaw || 0,
        x: x, y: baseY, z: z,
        vx: 0, vy: 0, vz: 0,
        rx: 0, ry: yaw || 0, rz: 0,
        avx: 0, avy: 0, avz: 0,
        radius: radius,
        hit: false,
        mesh: mesh
      });
    }

    function spawnHydrantGeyser(x, y, z) {
      if (!group || typeof THREE === 'undefined') return;
      if (!geyserGeo) geyserGeo = new THREE.PlaneGeometry(1.1, 1.4);
      const puffs = [];
      for (let i = 0; i < 10; i++) {
        const m = new THREE.Mesh(geyserGeo, propMats.geyser);
        m.position.set(x, y + i * 0.75, z);
        group.add(m);
        puffs.push({ mesh: m, phase: i * 0.1 });
      }
      geysers.push({ x: x, y: y, z: z, puffs: puffs, t: 0 });
    }

    function populateForMap(mid) {
      if (track && Array.isArray(track.extrasLayout)) {
        // maps that generate their own sites (the open world) say where street props go
        for (const e of track.extrasLayout) {
          if (e.type === 'spike') addSpikeStrip(e.x, e.z, e.yaw || 0, e.len || 6.4, false);
          else addProp(e.type, e.x, e.z, e.yaw || 0);
        }
      } else if (mid === 'megaRamp') {
        // Distance cones & fence along landing runway
        for (let z = 30; z <= 130; z += 25) {
          addProp('cone', -12, z, 0);
          addProp('cone', 12, z, 0);
        }
        addProp('crate', 0, 145, 0);
        addProp('crate', -1.2, 145, 0.2);
        addProp('crate', 1.2, 145, -0.2);
      } else if (mid === 'touge') {
        addProp('pole', -10, -40, 0);
        addProp('pole', 10, 15, Math.PI);
        addProp('fence', -12, -10, Math.PI * 0.5);
        addProp('fence', 12, 35, Math.PI * 0.5);
        addSpikeStrip(0, 26, 0, 6.4, false);
      } else if (mid === 'derby') {
        addProp('crate', -16, -16, 0.4);
        addProp('crate', 16, 16, -0.3);
        addProp('cone', -24, 0, 0);
        addProp('cone', 24, 0, 0);
        addProp('hydrant', 0, 32, 0);
      } else {
        // Proving Ground: destructible cones, crates, fences, light poles, hydrant & spike strip test lane
        for (let i = 0; i < 6; i++) addProp('cone', -14, -12 - i * 4.5, 0);
        addProp('crate', 22, 16, 0.1);
        addProp('crate', 23.1, 16, -0.15);
        addProp('crate', 22.5, 17.1, 0.25);
        addProp('fence', -24, 24, 0.2);
        addProp('fence', -21.2, 24.5, 0.2);
        addProp('pole', 16, -34, 0);
        addProp('pole', -16, -34, Math.PI);
        addProp('hydrant', 14, 18, 0);
        addSpikeStrip(24, -4, 0, 6.4, false);
      }
    }

    populateForMap(mapId || 'proving');

    tornado.originX = 0;
    tornado.originZ = 0;

    function setTornadoActive(active, anchorPos) {
      tornado.active = Boolean(active);
      if (tornado.active && anchorPos && Number.isFinite(anchorPos.x) && Number.isFinite(anchorPos.z)) {
        // PROP-89: Spawn tornado relative to current player/camera position (offset ~36 m ahead)
        tornado.originX = anchorPos.x;
        tornado.originZ = anchorPos.z;
        tornado.angle = 0;
      }
      if (tornado.group) tornado.group.visible = tornado.active;
      return tornado.active;
    }

    function deploySpikeStripNear(sim) {
      if (!sim) return;
      const sy = Math.sin(sim.yaw || 0);
      const cy = Math.cos(sim.yaw || 0);
      const sx = sim.pos.x - sy * 12.0;
      const sz = sim.pos.z - cy * 12.0;
      addSpikeStrip(sx, sz, sim.yaw || 0, 6.8, true);
    }

    function update(dt, vehicles, camera, indoorMode) {
      const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
      let tornadoProximity = 0;

      // 1. Update Physical Volumetric Tornado (PROP-89 + A45/P89: InstancedMesh cylindrical billboarding)
      if (tornado.active) {
        tornado.angle += stepDt * 0.42;
        tornado.x = tornado.originX + Math.cos(tornado.angle) * 34 + Math.sin(tornado.angle * 2.1) * 10;
        tornado.z = tornado.originZ + Math.sin(tornado.angle * 0.85) * 34;
        if (track && typeof track.collidersNear === 'function') {
          const cols = track.collidersNear(tornado.x, tornado.z);
          for (let ci = 0; ci < cols.length; ci++) {
            const c = cols[ci];
            if (!c || c.hy < 3.5) continue;
            const padX = c.hx + 7.5;
            const padZ = c.hz + 7.5;
            const dx = tornado.x - c.cx;
            const dz = tornado.z - c.cz;
            if (Math.abs(dx) < padX && Math.abs(dz) < padZ) {
              const pushX = padX - Math.abs(dx);
              const pushZ = padZ - Math.abs(dz);
              if (pushX < pushZ) tornado.x += (dx >= 0 ? pushX : -pushX);
              else tornado.z += (dz >= 0 ? pushZ : -pushZ);
            }
          }
        }
        const gy = sampleGround(track, tornado.x, tornado.z);
        if (tornado.group && tornado.instancedMesh && _instMat) {
          tornado.group.position.set(tornado.x, gy, tornado.z);
          const instMesh = tornado.instancedMesh;
          const e = _instMat.elements;
          const hasCam = !!(camera && camera.position);
          const camX = hasCam ? camera.position.x : 0;
          const camZ = hasCam ? camera.position.z : 1;
          for (let i = 0; i < tornado.layers.length; i++) {
            const L = tornado.layers[i];
            L.ringAngle += stepDt * L.speed;
            const swayX = Math.sin(tornado.angle * 4.0 + L.swayPhase) * (0.4 + L.frac * 2.2);
            const swayZ = Math.cos(tornado.angle * 3.6 + L.swayPhase) * (0.4 + L.frac * 2.2);
            const r = L.r;
            const py = L.h;
            const sz = L.sz;
            const baseAngles = L.baseAngles;
            for (let p = 0; p < L.count; p++) {
              const a = L.ringAngle + baseAngles[p];
              const px = swayX + Math.cos(a) * r;
              const pz = swayZ + Math.sin(a) * r;
              let cs = 1, sn = 0;
              if (hasCam) {
                const dx = camX - (tornado.x + px);
                const dz = camZ - (tornado.z + pz);
                const len = Math.hypot(dx, dz) || 1;
                sn = dx / len;
                cs = dz / len;
              }
              // Cylindrical camera-facing billboard matrix with scale (sz, sz, 1)
              e[0] = cs * sz; e[1] = 0;  e[2] = -sn * sz; e[3] = 0;
              e[4] = 0;       e[5] = sz; e[6] = 0;        e[7] = 0;
              e[8] = sn;      e[9] = 0;  e[10] = cs;      e[11] = 0;
              e[12] = px;     e[13] = py; e[14] = pz;     e[15] = 1;
              instMesh.setMatrixAt(L.startIdx + p, _instMat);
            }
          }
          instMesh.instanceMatrix.needsUpdate = true;
        }
        if (Array.isArray(vehicles)) {
          for (let vi = 0; vi < vehicles.length; vi++) {
            const sim = vehicles[vi];
            if (!sim) continue;
            const dx = tornado.x - sim.pos.x;
            const dz = tornado.z - sim.pos.z;
            const dist = Math.hypot(dx, dz) || 0.01;
            if (dist < tornado.radius) {
              const str = Math.pow(1.0 - dist / tornado.radius, 1.35);
              if (vi === 0 && !indoorMode) tornadoProximity = Math.max(tornadoProximity, str);
              const invD = 1.0 / dist;
              const rx = dx * invD;
              const rz = dz * invD;
              // Tangential swirl + inward suction + upward lift
              const tx = -rz;
              const tz = rx;
              const mass = (sim.spec && sim.spec.mass) ? sim.spec.mass : 1320;
              const massScale = clamp(1500 / mass, 0.35, 1.45);
              sim.vel.x = clamp(sim.vel.x + (rx * 14.0 + tx * 24.0) * str * massScale * stepDt, -48, 48);
              sim.vel.z = clamp(sim.vel.z + (rz * 14.0 + tz * 24.0) * str * massScale * stepDt, -48, 48);
              sim.vel.y = clamp(sim.vel.y + (20.5 * str * massScale) * stepDt, -25, 22);
              sim.angVel.y = clamp(sim.angVel.y + 3.2 * str * stepDt, -6, 6);
              sim.angVel.z = clamp(sim.angVel.z + Math.sin(tornado.angle * 7 + vi) * 2.4 * str * stepDt, -5, 5);
            }
          }
        }
      }

      // 2. Check Spike Strips against every wheel of every vehicle
      if (Array.isArray(vehicles) && spikeStrips.length > 0) {
        for (let si = 0; si < spikeStrips.length; si++) {
          const st = spikeStrips[si];
          const cy = Math.cos(-(st.yaw || 0));
          const sy = Math.sin(-(st.yaw || 0));
          for (let vi = 0; vi < vehicles.length; vi++) {
            const sim = vehicles[vi];
            if (!sim || !sim.wheelWorldPos || typeof sim.punctureTire !== 'function') continue;
            if (Math.hypot(sim.pos.x - st.cx, sim.pos.z - st.cz) > st.halfLen + 5.0) continue;
            for (let wi = 0; wi < 4; wi++) {
              if (sim.tireBlown[wi] || sim.wheelDetached[wi]) continue;
              const wp = sim.wheelWorldPos[wi];
              const dx = wp.x - st.cx;
              const dz = wp.z - st.cz;
              const lx = dx * cy - dz * sy;
              const lz = dx * sy + dz * cy;
              if (Math.abs(lx) <= st.halfLen && Math.abs(lz) <= st.halfWidth + 0.25) {
                sim.punctureTire(wi);
              }
            }
          }
        }
      }

      // 3. Update & collide Destructible Scenery Props
      for (let pi = 0; pi < props.length; pi++) {
        const p = props[pi];
        if (!p.hit && Array.isArray(vehicles)) {
          for (let vi = 0; vi < vehicles.length; vi++) {
            const sim = vehicles[vi];
            if (!sim) continue;
            const hitR = p.radius + ((sim.spec && sim.spec.halfWidth) ? sim.spec.halfWidth : 0.95);
            const dx = p.x - sim.pos.x;
            const dz = p.z - sim.pos.z;
            if (dx * dx + dz * dz < hitR * hitR) {
              const spd = Math.hypot(sim.vel.x, sim.vel.z);
              if (spd > 1.8) {
                p.hit = true;
                const boost = p.type === 'cone' ? 1.55 : (p.type === 'crate' ? 1.25 : 0.85);
                p.vx = sim.vel.x * boost + (dx > 0 ? 1.5 : -1.5);
                p.vz = sim.vel.z * boost + (dz > 0 ? 1.5 : -1.5);
                p.vy = clamp(2.8 + spd * 0.28, 2.5, 11.5);
                p.avx = (Math.random() - 0.5) * 9.0;
                p.avy = (Math.random() - 0.5) * 8.0;
                p.avz = (Math.random() - 0.5) * 9.0;
                if (p.type === 'hydrant') {
                  spawnHydrantGeyser(p.homeX, p.homeY, p.homeZ);
                }
              }
            }
          }
        }
        if (p.hit) {
          p.vy -= 14.5 * stepDt;
          p.x += p.vx * stepDt;
          p.y += p.vy * stepDt;
          p.z += p.vz * stepDt;
          p.rx += p.avx * stepDt;
          p.ry += p.avy * stepDt;
          p.rz += p.avz * stepDt;
          const gy = sampleGround(track, p.x, p.z);
          if (p.y < gy) {
            p.y = gy;
            p.vy = Math.abs(p.vy) * 0.28;
            p.vx *= 0.82;
            p.vz *= 0.82;
            p.avx *= 0.72;
            p.avy *= 0.72;
            p.avz *= 0.72;
          }
          if (p.mesh) {
            p.mesh.position.set(p.x, p.y, p.z);
            p.mesh.rotation.set(p.rx, p.ry, p.rz);
          }
        }
      }

      // 4. Animate erupting hydrant water geysers
      for (let gi = 0; gi < geysers.length; gi++) {
        const g = geysers[gi];
        g.t += stepDt * 3.8;
        for (let i = 0; i < g.puffs.length; i++) {
          const pf = g.puffs[i];
          const cyc = (g.t + pf.phase) % 1.0;
          pf.mesh.position.set(
            g.x + Math.sin(g.t * 4 + i) * cyc * 0.55,
            g.y + cyc * 8.5,
            g.z + Math.cos(g.t * 3.5 + i) * cyc * 0.55
          );
          const sc = 0.55 + cyc * 1.45;
          pf.mesh.scale.set(sc, sc * 1.25, 1);
          if (camera) pf.mesh.lookAt(camera.position);
        }
      }

      return {
        tornadoActive: tornado.active,
        tornadoProximity: tornadoProximity,
        spikeCount: spikeStrips.length
      };
    }

    function reset() {
      for (let pi = 0; pi < props.length; pi++) {
        const p = props[pi];
        p.hit = false;
        p.x = p.homeX; p.y = p.homeY; p.z = p.homeZ;
        p.vx = p.vy = p.vz = 0;
        p.rx = 0; p.ry = p.homeYaw; p.rz = 0;
        p.avx = p.avy = p.avz = 0;
        if (p.mesh) {
          p.mesh.position.set(p.homeX, p.homeY, p.homeZ);
          p.mesh.rotation.set(0, p.homeYaw, 0);
        }
      }
      for (let gi = 0; gi < geysers.length; gi++) {
        const g = geysers[gi];
        for (let i = 0; i < g.puffs.length; i++) {
          if (group) group.remove(g.puffs[i].mesh);
        }
      }
      geysers.length = 0;
      // Cleanly dispose transient shared geyser geometry on reset (lazily recreated on next hydrant hit)
      if (geyserGeo && typeof geyserGeo.dispose === 'function') {
        geyserGeo.dispose();
        geyserGeo = null;
      }
      // Remove dynamically deployed spike strips on reset and dispose shared spike geos if none remain
      for (let si = spikeStrips.length - 1; si >= 0; si--) {
        if (spikeStrips[si].deployed) {
          if (spikeStrips[si].mesh && group) group.remove(spikeStrips[si].mesh);
          spikeStrips.splice(si, 1);
        }
      }
      if (spikeStrips.length === 0) {
        if (spikeBarGeo && typeof spikeBarGeo.dispose === 'function') { spikeBarGeo.dispose(); spikeBarGeo = null; }
        if (spikeTrimGeo && typeof spikeTrimGeo.dispose === 'function') { spikeTrimGeo.dispose(); spikeTrimGeo = null; }
        if (spikeToothGeo && typeof spikeToothGeo.dispose === 'function') { spikeToothGeo.dispose(); spikeToothGeo = null; }
      }
    }

    function dispose() {
      reset();
      if (geyserGeo && typeof geyserGeo.dispose === 'function') { geyserGeo.dispose(); geyserGeo = null; }
      if (spikeBarGeo && typeof spikeBarGeo.dispose === 'function') { spikeBarGeo.dispose(); spikeBarGeo = null; }
      if (spikeTrimGeo && typeof spikeTrimGeo.dispose === 'function') { spikeTrimGeo.dispose(); spikeTrimGeo = null; }
      if (spikeToothGeo && typeof spikeToothGeo.dispose === 'function') { spikeToothGeo.dispose(); spikeToothGeo = null; }
      if (tornadoGeo && typeof tornadoGeo.dispose === 'function') { tornadoGeo.dispose(); tornadoGeo = null; }
      if (tornadoMat && typeof tornadoMat.dispose === 'function') { tornadoMat.dispose(); tornadoMat = null; }
      if (group) {
        const seenGeo = new Set();
        const seenMat = new Set();
        group.traverse(function (obj) {
          if (obj.geometry && !seenGeo.has(obj.geometry)) {
            seenGeo.add(obj.geometry);
            if (typeof obj.geometry.dispose === 'function') obj.geometry.dispose();
          }
          if (obj.material) {
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (let i = 0; i < mats.length; i++) {
              const m = mats[i];
              if (m && !seenMat.has(m)) {
                seenMat.add(m);
                if (m.map && typeof m.map.dispose === 'function') m.map.dispose();
                if (typeof m.dispose === 'function') m.dispose();
              }
            }
          }
        });
        if (group.parent) group.parent.remove(group);
      }
      if (dustTex && typeof dustTex.dispose === 'function') dustTex.dispose();
      if (waterTex && typeof waterTex.dispose === 'function') waterTex.dispose();
    }

    return {
      setTornadoActive: setTornadoActive,
      isTornadoActive: function () { return tornado.active; },
      deploySpikeStripNear: deploySpikeStripNear,
      update: update,
      reset: reset,
      dispose: dispose
    };
  }

  return {
    createWorldExtrasManager: createWorldExtrasManager
  };
});

export default registry.PSXWorldExtras;
