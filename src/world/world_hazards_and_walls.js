import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, clamp255, hash2, tileNoise2D, sampleTrackGround } from '../shared/math.js';

/**
 * PSX Breakable Brick Walls, Shatter Barriers & Deep Water / Mud Hydroplaning Hazards
 * - Multi-block physical brick walls (24-32 rigid blocks per wall) that burst apart & cascade on impact
 * - Breakable glass/wood stunt barriers that shatter into shards on pass-through
 * - Deep water pits & mud bogs with PSX procedural rippling textures, hydrodynamic drag, hydroplaning, and hydrolock depth sampling
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXWorldHazards = api;
  }
})(registry, function () {
  'use strict';

  function fbmTile(u, v, baseFreq, octaves, seed) {
    let sum = 0;
    let amp = 0.5;
    let norm = 0;
    let freq = baseFreq;
    for (let o = 0; o < octaves; o++) {
      sum += tileNoise2D(u, v, freq, seed + o * 73) * amp;
      norm += amp;
      amp *= 0.5;
      freq *= 2;
    }
    return sum / norm;
  }

  function makeBrickTexture() {
    if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
    const W = 128, H = 128;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(W, H);
    const data = img.data;

    for (let y = 0; y < H; y++) {
      const v = y / H;
      const row = (y >> 5) & 3;          // 4 courses of 32px
      const ly = y & 31;
      const xShift = (row & 1) ? 32 : 0; // Running-bond stagger
      for (let x = 0; x < W; x++) {
        const u = x / W;
        const bx = (x + xShift) & 127;
        const col = (bx >> 6) & 1;       // 2 bricks of 64px per course
        const lx = bx & 63;

        const isMortar = ly < 3 || lx < 3;
        const grit = (fbmTile(u, v, 12, 3, 701) - 0.5) * 28 + (hash2(x, y, 719) - 0.5) * 14;
        let r, g, b;
        if (isMortar) {
          // Recessed sandy cement mortar
          r = 178 + grit * 0.65;
          g = 170 + grit * 0.65;
          b = 154 + grit * 0.60;
        } else {
          // Per-brick kiln hue variation
          const bSeed = hash2(col + row * 3, row * 7, 733);
          const kiln = (bSeed - 0.5) * 34;
          const bevel = (ly === 3 || lx === 3) ? 16 : ((ly === 31 || lx === 63) ? -22 : 0);
          r = 154 + kiln + grit + bevel;
          g = 72 + kiln * 0.48 + grit * 0.65 + bevel * 0.6;
          b = 48 + kiln * 0.32 + grit * 0.50 + bevel * 0.5;
        }
        const idx = (y * W + x) * 4;
        data[idx] = clamp255(r);
        data[idx + 1] = clamp255(g);
        data[idx + 2] = clamp255(b);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapNearestFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  }

  function makeWaterTexture() {
    if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
    const W = 128, H = 128;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(W, H);
    const data = img.data;

    for (let y = 0; y < H; y++) {
      const v = y / H;
      const vr = v * Math.PI * 2;
      for (let x = 0; x < W; x++) {
        const u = x / W;
        const ur = u * Math.PI * 2;
        // Seamless multi-wave caustic interference + fBm ripples
        const n = fbmTile(u, v, 6, 3, 809);
        const w1 = Math.sin(ur * 3 + vr * 2 + n * 4.2);
        const w2 = Math.cos(vr * 4 - ur * 2 + n * 3.6);
        const crest = (w1 + w2) * 0.5;
        const caustic = Math.pow(Math.max(0, 1.0 - Math.abs(crest)), 3.2);

        let r = 24 + caustic * 78 + (n - 0.5) * 18;
        let g = 86 + caustic * 112 + (n - 0.5) * 26;
        let b = 108 + caustic * 118 + (n - 0.5) * 24;
        if (crest > 0.68) {
          r += 34; g += 44; b += 42;
        }
        const idx = (y * W + x) * 4;
        data[idx] = clamp255(r);
        data[idx + 1] = clamp255(g);
        data[idx + 2] = clamp255(b);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(4, 4);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapNearestFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  }

  function makeMudTexture() {
    if (typeof document === 'undefined' || typeof THREE === 'undefined') return null;
    const W = 128, H = 128;
    const c = document.createElement('canvas');
    c.width = W; c.height = H;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(W, H);
    const data = img.data;

    const hField = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      const v = y / H;
      for (let x = 0; x < W; x++) {
        const u = x / W;
        hField[y * W + x] = fbmTile(u, v, 5, 4, 907) * 0.78 + hash2(x, y, 919) * 0.22;
      }
    }

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const h = hField[y * W + x];
        const hx = hField[y * W + ((x + 1) & 127)];
        const hy = hField[((y + 1) & 127) * W + x];
        const slope = (h - hx) + (h - hy);
        const wetSpec = slope > 0.045 ? (slope - 0.045) * 280 : 0;
        const puddle = h < 0.36 ? (0.36 - h) * 60 : 0;

        const r = 74 + (h - 0.5) * 44 + slope * 58 + wetSpec * 0.8 - puddle * 0.7;
        const g = 52 + (h - 0.5) * 32 + slope * 44 + wetSpec * 0.85 - puddle * 0.55;
        const b = 32 + (h - 0.5) * 22 + slope * 30 + wetSpec * 0.95 - puddle * 0.35;

        const idx = (y * W + x) * 4;
        data[idx] = clamp255(r);
        data[idx + 1] = clamp255(g);
        data[idx + 2] = clamp255(b);
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(3, 3);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestMipmapNearestFilter;
    tex.generateMipmaps = true;
    tex.needsUpdate = true;
    return tex;
  }

  function createWorldHazardsManager(scene, track, mapId) {
    const group = new THREE.Group();
    group.name = 'WorldHazardsAndWalls';
    if (scene) scene.add(group);

    const brickTex = makeBrickTexture();
    const waterTex = makeWaterTexture();
    const mudTex = makeMudTexture();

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

    const brickGeo = new THREE.BoxGeometry(0.92, 0.56, 0.44);
    const brickMat = makePSXOpaque({ map: brickTex, color: 0xe6d6c8 });
    const glassBarrierGeo = new THREE.BoxGeometry(5.6, 2.1, 0.14);
    const glassBarrierMat = applyPSXDither(new THREE.MeshLambertMaterial({
      color: 0xaadfff, transparent: true, opacity: 0.58, side: THREE.DoubleSide
    }), 'hazard_glass');
    const postGeo = new THREE.BoxGeometry(0.24, 2.3, 0.24);
    const postMat = makePSXOpaque({ color: 0xd9a02b });

    const waterMat = applyPSXDither(new THREE.MeshLambertMaterial({
      map: waterTex, color: 0x66c4dc, transparent: true, opacity: 0.76, side: THREE.DoubleSide,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    }), 'hazard_water');
    const mudMat = applyPSXDither(new THREE.MeshLambertMaterial({
      map: mudTex, color: 0x7c5a38, transparent: true, opacity: 0.90, side: THREE.DoubleSide,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    }), 'hazard_mud');
    const rimMatWater = applyPSXDither(new THREE.MeshBasicMaterial({
      color: 0x3b6878, transparent: true, opacity: 0.45, side: THREE.DoubleSide,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    }), 'hazard_rim');
    const rimMatMud = applyPSXDither(new THREE.MeshBasicMaterial({
      color: 0x3b2a19, transparent: true, opacity: 0.45, side: THREE.DoubleSide,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2
    }), 'hazard_rim');

    const MAX_DYNAMIC_WALLS = 4;
    const bricks = [];      // Dynamic individual brick blocks
    const wallSpecs = [];   // Saved wall definitions for instant reset
    const dynamicWallIds = []; // FIFO queue of spawned non-initial wall IDs (max 4)
    let nextDynamicWallId = 1;
    const glassBarriers = []; // Breakable glass stunt panes
    const hazards = [];     // { type: 'water'|'mud', cx, cz, hx, hz, depth, gripMult, dragK, mesh }
    const _events = [];
    let simTime = 0;

    function buildBrickWall(cx, cz, yaw, cols, rows, isInitial) {
      const cCnt = cols || 7;
      const rCnt = rows || 4;
      const initialFlag = Boolean(isInitial);
      const baseY = sampleTrackGround(track, cx, cz);
      const cy = Math.cos(yaw || 0);
      const sy = Math.sin(yaw || 0);
      const bw = 0.96;
      const bh = 0.58;

      let wallId = 0;
      if (initialFlag) {
        wallSpecs.push({ cx: cx, cz: cz, yaw: yaw || 0, cols: cCnt, rows: rCnt });
      } else {
        while (dynamicWallIds.length >= MAX_DYNAMIC_WALLS) {
          const evictId = dynamicWallIds.shift();
          for (let i = bricks.length - 1; i >= 0; i--) {
            if (!bricks[i].isInitial && bricks[i].wallId === evictId) {
              if (bricks[i].mesh) group.remove(bricks[i].mesh);
              bricks.splice(i, 1);
            }
          }
        }
        wallId = nextDynamicWallId++;
        dynamicWallIds.push(wallId);
      }

      for (let r = 0; r < rCnt; r++) {
        const stagger = (r % 2 === 1) ? bw * 0.35 : 0;
        for (let c = 0; c < cCnt; c++) {
          const localX = (c - (cCnt - 1) * 0.5) * bw + stagger;
          const wx = cx + localX * cy;
          const wz = cz - localX * sy;
          const wy = baseY + 0.28 + r * bh;
          const mesh = new THREE.Mesh(brickGeo, brickMat);
          mesh.position.set(wx, wy, wz);
          mesh.rotation.set(0, yaw || 0, 0);
          group.add(mesh);
          bricks.push({
            mesh: mesh,
            isInitial: initialFlag,
            wallId: wallId,
            x: wx, y: wy, z: wz,
            vx: 0, vy: 0, vz: 0,
            rx: 0, ry: yaw || 0, rz: 0,
            vrx: 0, vry: 0, vrz: 0,
            initX: wx, initY: wy, initZ: wz, initYaw: yaw || 0,
            disturbed: false,
            sleeping: true,
            hitCooldown: 0
          });
        }
      }
    }

    function buildGlassBarrier(cx, cz, yaw) {
      const baseY = sampleTrackGround(track, cx, cz);
      const cy = Math.cos(yaw || 0);
      const sy = Math.sin(yaw || 0);
      const pane = new THREE.Mesh(glassBarrierGeo, glassBarrierMat);
      pane.position.set(cx, baseY + 1.15, cz);
      pane.rotation.set(0, yaw || 0, 0);
      group.add(pane);

      const pL = new THREE.Mesh(postGeo, postMat);
      pL.position.set(cx - 2.9 * cy, baseY + 1.15, cz + 2.9 * sy);
      group.add(pL);
      const pR = new THREE.Mesh(postGeo, postMat);
      pR.position.set(cx + 2.9 * cy, baseY + 1.15, cz - 2.9 * sy);
      group.add(pR);

      glassBarriers.push({
        pane: pane,
        cx: cx, cy: baseY + 1.15, cz: cz,
        yaw: yaw || 0,
        broken: false
      });
    }

    function addHazardZone(type, cx, cz, hx, hz, depth) {
      const baseY = sampleTrackGround(track, cx, cz);
      const geo = new THREE.PlaneGeometry(hx * 2, hz * 2, 10, 10);
      geo.rotateX(-Math.PI * 0.5);
      const mesh = new THREE.Mesh(geo, type === 'water' ? waterMat : mudMat);
      mesh.position.set(cx, baseY + (type === 'water' ? 0.09 : 0.05), cz);
      mesh.renderOrder = 2;
      group.add(mesh);

      // Subtle rim border around water pit / mud bog
      const rimGeo = new THREE.RingGeometry(Math.min(hx, hz) * 0.94, Math.min(hx, hz) * 1.02, 24);
      rimGeo.rotateX(-Math.PI * 0.5);
      const rimMat = type === 'water' ? rimMatWater : rimMatMud;
      const rim = new THREE.Mesh(rimGeo, rimMat);
      rim.position.set(cx, baseY + 0.03, cz);
      rim.scale.set(hx / Math.min(hx, hz), 1, hz / Math.min(hx, hz));
      rim.renderOrder = 1;
      group.add(rim);

      hazards.push({
        type: type,
        cx: cx, cz: cz,
        hx: hx, hz: hz,
        depth: depth || (type === 'water' ? 0.78 : 0.42),
        gripMult: type === 'water' ? 0.42 : 0.52,
        dragK: type === 'water' ? 1.85 : 2.25,
        mesh: mesh,
        geo: geo,
        rimGeo: rimGeo,
        rimMat: rimMat
      });
    }

    // Curated per-map layouts (never blocking player spawns)
    const id = mapId || 'proving';
    if (track && Array.isArray(track.hazardLayout)) {
      // maps that generate their own sites (the open world) say where hazards go
      for (const h of track.hazardLayout) {
        if (h.type === 'brick') buildBrickWall(h.x, h.z, h.yaw || 0, 7, 4, true);
        else if (h.type === 'glass') buildGlassBarrier(h.x, h.z, h.yaw || 0);
        else addHazardZone(h.type, h.x, h.z, h.hx, h.hz, h.depth);
      }
    } else if (id === 'proving') {
      // Clear of Jump Ramp (x=-36, z=15..38) and Suspension Strip (x=+38):
      // Two breakable brick walls + glass stunt barrier + open-apron water pit & mud bog
      buildBrickWall(-12, -26, 0, 7, 4, true);
      buildBrickWall(22, 14, Math.PI * 0.15, 6, 4, true);
      buildGlassBarrier(0, -48, 0);
      addHazardZone('water', -68, 42, 10, 14, 0.72);
      addHazardZone('mud', 64, -36, 10, 14, 0.46);
    } else if (id === 'derby') {
      // Keep central X-ramp (0,0) completely clear for jumps
      buildBrickWall(0, -34, 0, 7, 4, true);
      buildBrickWall(-20, -16, Math.PI * 0.35, 6, 4, true);
      buildGlassBarrier(18, 14, -Math.PI * 0.25);
      addHazardZone('mud', -24, 20, 10, 10, 0.52);
      addHazardZone('water', 24, -20, 9, 9, 0.72);
    } else if (id === 'highway') {
      buildBrickWall(0, -45, 0, 7, 4, true);
      buildGlassBarrier(0, -110, 0);
      addHazardZone('water', -6, -80, 6, 18, 0.68);
      addHazardZone('mud', 12, -20, 5, 14, 0.44);
    } else if (id === 'megaRamp') {
      // Flat landing zone only (z >= 45, clear of 34m descent/kicker & washboard strip)
      buildGlassBarrier(0, 56, 0);
      buildBrickWall(-12, 82, 0, 7, 4, true);
      addHazardZone('water', -26, 98, 9, 13, 0.72);
      addHazardZone('mud', 14, 136, 9, 12, 0.46);
    } else if (id === 'touge') {
      // Flat valley base straight & flat summit lookout plateau (no floating planes on steep slopes)
      buildBrickWall(-36, 98, Math.PI * 0.42, 6, 4, true);
      buildGlassBarrier(4, -102, Math.PI * 0.5);
      addHazardZone('water', -40, 97, 5, 5, 0.58);
      addHazardZone('mud', 10, -106, 4.5, 3.5, 0.44);
    } else {
      // Fallback for other maps
      buildBrickWall(0, -28, 0, 6, 4, true);
      buildGlassBarrier(0, -56, 0);
      addHazardZone('water', 14, 10, 9, 12, 0.74);
      addHazardZone('mud', -14, -10, 8, 12, 0.48);
    }

    function spawnBrickWallInFront(refVehicle) {
      if (!refVehicle || !refVehicle.pos) return;
      const yaw = refVehicle.yaw || 0;
      const fwdX = -Math.sin(yaw);
      const fwdZ = -Math.cos(yaw);
      const cx = refVehicle.pos.x + fwdX * 14.0;
      const cz = refVehicle.pos.z + fwdZ * 14.0;
      buildBrickWall(cx, cz, yaw, 7, 4, false);
    }

    function sampleHazardAt(x, z, rainActive) {
      for (let i = 0; i < hazards.length; i++) {
        const h = hazards[i];
        const dx = Math.abs(x - h.cx);
        const dz = Math.abs(z - h.cz);
        if (dx <= h.hx && dz <= h.hz) {
          // Smooth depth profile: deeper toward center of pit/puddle
          const edgeX = clamp(1.0 - (dx / h.hx) * 0.55, 0.35, 1.0);
          const edgeZ = clamp(1.0 - (dz / h.hz) * 0.55, 0.35, 1.0);
          const effDepth = h.depth * Math.min(edgeX, edgeZ) * (rainActive ? 1.18 : 1.0);
          return {
            type: h.type,
            depth: effDepth,
            gripMult: h.gripMult * (rainActive ? 0.85 : 1.0),
            dragK: h.dragK
          };
        }
      }
      return null;
    }

    function step(dt, vehicles, particlePool, realismFX) {
      const stepDt = clamp(Number.isFinite(dt) ? dt : 0, 0, 0.05);
      _events.length = 0;
      if (stepDt <= 0) return _events;
      simTime += stepDt;

      // Animate water UV ripple
      if (waterTex) {
        waterTex.offset.x = (simTime * 0.08) % 1;
        waterTex.offset.y = (simTime * 0.05) % 1;
      }

      // 1. Check breakable glass barriers
      if (vehicles) {
        for (let b = 0; b < glassBarriers.length; b++) {
          const gb = glassBarriers[b];
          if (gb.broken) continue;
          for (let v = 0; v < vehicles.length; v++) {
            const veh = vehicles[v];
            if (!veh || !veh.pos || !veh.vel) continue;
            const dx = veh.pos.x - gb.cx;
            const dz = veh.pos.z - gb.cz;
            const cy = Math.cos(gb.yaw), sy = Math.sin(gb.yaw);
            const lx = dx * cy - dz * sy;
            const lz = dx * sy + dz * cy;
            if (Math.abs(lx) < 3.2 && Math.abs(lz) < 1.8 && Math.abs(veh.pos.y - gb.cy) < 2.2) {
              gb.broken = true;
              gb.pane.visible = false;
              if (realismFX && realismFX.spawnGlassShatter) {
                realismFX.spawnGlassShatter(gb.cx, gb.cy, gb.cz, veh.vel.x, veh.vel.z, 32);
              }
              _events.push({ type: 'glass_barrier', x: gb.cx, y: gb.cy, z: gb.cz, intensity: 0.9 });
              break;
            }
          }
        }
      }

      // 2. Check vehicle impacts against bricks + rigid-body brick physics
      let wallBurstTriggered = false;
      for (let i = 0; i < bricks.length; i++) {
        const br = bricks[i];
        if (br.hitCooldown > 0) br.hitCooldown = Math.max(0, br.hitCooldown - stepDt);

        if (vehicles && br.hitCooldown <= 0) {
          for (let v = 0; v < vehicles.length; v++) {
            const veh = vehicles[v];
            if (!veh || !veh.pos || !veh.vel) continue;
            const hw = (veh.spec && veh.spec.halfWidth) || 0.92;
            const hl = (veh.spec && veh.spec.halfLength) || 2.25;
            const dx = br.x - veh.pos.x;
            const dz = br.z - veh.pos.z;
            const hitR = Math.max(hw, hl * 0.72) + 0.55;
            if (dx * dx + dz * dz < hitR * hitR && Math.abs(br.y - veh.pos.y) < 1.85) {
              const spd = Math.hypot(veh.vel.x, veh.vel.z);
              if (spd > 1.8) {
                const invD = 1.0 / (Math.hypot(dx, dz) || 1.0);
                const nx = dx * invD;
                const nz = dz * invD;
                const blast = Math.max(4.5, spd * 1.15);
                br.disturbed = true;
                br.sleeping = false;
                br.hitCooldown = 0.22;
                br.vx = veh.vel.x * 0.72 + nx * blast * (0.65 + Math.random() * 0.55);
                br.vy = 2.6 + Math.min(8.0, spd * 0.28) + Math.random() * 2.4;
                br.vz = veh.vel.z * 0.72 + nz * blast * (0.65 + Math.random() * 0.55);
                br.vrx = (Math.random() - 0.5) * 14.0;
                br.vry = (Math.random() - 0.5) * 12.0;
                br.vrz = (Math.random() - 0.5) * 14.0;

                // Wake nearby upper bricks so the wall collapses realistically in cascade
                for (let j = 0; j < bricks.length; j++) {
                  const nb = bricks[j];
                  if (nb.disturbed) continue;
                  const ndx = nb.x - br.x;
                  const ndz = nb.z - br.z;
                  if (ndx * ndx + ndz * ndz < 3.2 && nb.y >= br.y - 0.2) {
                    nb.disturbed = true;
                    nb.sleeping = false;
                    nb.vx = (Math.random() - 0.5) * 2.2 + veh.vel.x * 0.22;
                    nb.vy = 0.8 + Math.random() * 1.6;
                    nb.vz = (Math.random() - 0.5) * 2.2 + veh.vel.z * 0.22;
                    nb.vrx = (Math.random() - 0.5) * 6.0;
                    nb.vrz = (Math.random() - 0.5) * 6.0;
                  }
                }

                // Slight momentum absorption & dust burst (once per frame burst)
                veh.vel.x *= 0.985;
                veh.vel.z *= 0.985;
                if (!wallBurstTriggered) {
                  wallBurstTriggered = true;
                  if (spd > 7.5 && typeof veh.applyImpact === 'function') {
                    veh.applyImpact({ x: 0, y: 0, z: -(hl) }, spd * 190, Math.min(9.5, spd * 0.34), { x: br.x, y: br.y, z: br.z }, false);
                  }
                  if (particlePool && particlePool.emit) {
                    for (let p = 0; p < 5; p++) {
                      particlePool.emit('dust', br.x, br.y + 0.3, br.z, veh.vel.x * 0.25 + (Math.random() - 0.5) * 4, 1.8 + Math.random() * 2.2, veh.vel.z * 0.25 + (Math.random() - 0.5) * 4, 0.55, 1.2);
                    }
                  }
                  _events.push({ type: 'brick_smash', x: br.x, y: br.y, z: br.z, intensity: clamp(spd / 22.0, 0.35, 1.0) });
                }
                break;
              }
            }
          }
        }

        if (!br.disturbed || br.sleeping) continue;

        br.vy -= 14.5 * stepDt;
        br.x += br.vx * stepDt;
        br.y += br.vy * stepDt;
        br.z += br.vz * stepDt;
        br.rx += br.vrx * stepDt;
        br.ry += br.vry * stepDt;
        br.rz += br.vrz * stepDt;

        const gh = sampleTrackGround(track, br.x, br.z) + 0.24;
        if (br.y < gh) {
          br.y = gh;
          if (br.vy < -1.1) {
            br.vy = -br.vy * 0.26;
          } else {
            br.vy = 0;
          }
          const damp = Math.max(0, 1.0 - 5.5 * stepDt);
          br.vx *= damp;
          br.vz *= damp;
          br.vrx *= damp;
          br.vry *= damp;
          br.vrz *= damp;
          if (Math.abs(br.vx) < 0.08 && Math.abs(br.vz) < 0.08 && Math.abs(br.vy) < 0.08) {
            br.sleeping = true;
          }
        }
        br.mesh.position.set(br.x, br.y, br.z);
        br.mesh.rotation.set(br.rx, br.ry, br.rz);
      }

      return _events;
    }

    function reset() {
      dynamicWallIds.length = 0;
      for (let i = bricks.length - 1; i >= 0; i--) {
        const br = bricks[i];
        if (!br.isInitial) {
          if (br.mesh) group.remove(br.mesh);
          bricks.splice(i, 1);
          continue;
        }
        br.x = br.initX; br.y = br.initY; br.z = br.initZ;
        br.vx = 0; br.vy = 0; br.vz = 0;
        br.rx = 0; br.ry = br.initYaw; br.rz = 0;
        br.vrx = 0; br.vry = 0; br.vrz = 0;
        br.disturbed = false;
        br.sleeping = true;
        br.hitCooldown = 0;
        br.mesh.position.set(br.x, br.y, br.z);
        br.mesh.rotation.set(0, br.ry, 0);
      }
      for (let i = 0; i < glassBarriers.length; i++) {
        glassBarriers[i].broken = false;
        glassBarriers[i].pane.visible = true;
      }
    }

    function dispose() {
      if (scene && group) scene.remove(group);
      for (let i = 0; i < hazards.length; i++) {
        if (hazards[i].geo) hazards[i].geo.dispose();
        if (hazards[i].rimGeo) hazards[i].rimGeo.dispose();
      }
      brickGeo.dispose();
      brickMat.dispose();
      glassBarrierGeo.dispose();
      glassBarrierMat.dispose();
      postGeo.dispose();
      postMat.dispose();
      waterMat.dispose();
      mudMat.dispose();
      rimMatWater.dispose();
      rimMatMud.dispose();
      if (brickTex) brickTex.dispose();
      if (waterTex) waterTex.dispose();
      if (mudTex) mudTex.dispose();
    }

    return {
      group: group,
      hazards: hazards,
      bricks: bricks,
      sampleHazardAt: sampleHazardAt,
      spawnBrickWallInFront: spawnBrickWallInFront,
      step: step,
      reset: reset,
      dispose: dispose
    };
  }

  return {
    createWorldHazardsManager: createWorldHazardsManager
  };
});

export default registry.PSXWorldHazards;
