import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, safeFinite, sampleTrackGround } from '../shared/math.js';

/**
 * PSX Destructible World Props & Mechanical Sandbox Contraptions
 * - Dynamic Props (max 48 active): barrel_explosive (chained blasts), barrel_oil,
 *   crate (shatters on hard hit), barrier (topples/slides), pole (breakaway light pole).
 * - Animated Contraptions: pendulum (wrecking hammer), crusher (hydraulic press),
 *   launcher (hydraulic catapult ramp).
 * Works in pure Node (scene: null) and Three.js browser runtime.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.PSXWorldProps = api;
  }
})(registry, function () {
  'use strict';

  const MAX_PROPS = 48;
  const GRAVITY = 9.81;
  const MAX_DT = 0.05;

  function makeMat(opts) {
    const g = registry;
    if (g.PSXPipeline && typeof g.PSXPipeline.makePSXMaterial === 'function') {
      return g.PSXPipeline.makePSXMaterial(opts);
    }
    return new THREE.MeshLambertMaterial(opts || {});
  }

  /**
   * Safely applies an external world-space impulse (N*s) to a VehicleSim instance.
   * Uses vehicle.applyExternalImpulse(...) when available, with a safe fallback to
   * direct velocity + applyImpact mutation for older VehicleSim builds.
   */
  function applyVehicleImpulse(vehicle, ix, iy, iz, wx, wy, wz, impactSpeed) {
    if (!vehicle || !vehicle.pos || !vehicle.vel) return;
    const fx = safeFinite(ix, 0);
    const fy = safeFinite(iy, 0);
    const fz = safeFinite(iz, 0);
    const wp = { x: safeFinite(wx, vehicle.pos.x), y: safeFinite(wy, vehicle.pos.y), z: safeFinite(wz, vehicle.pos.z) };
    const spd = safeFinite(impactSpeed, Math.hypot(fx, fy, fz) / (vehicle.spec ? vehicle.spec.mass : 1300));

    if (typeof vehicle.applyExternalImpulse === 'function') {
      if (vehicle.applyExternalImpulse.length >= 3) {
        vehicle.applyExternalImpulse(fx, fy, fz, wp, spd);
      } else {
        vehicle.applyExternalImpulse({ x: fx, y: fy, z: fz }, wp);
      }
      return;
    }

    const mass = vehicle.spec && vehicle.spec.mass ? vehicle.spec.mass : 1300;
    const invM = 1.0 / mass;
    vehicle.vel.x = clamp(vehicle.vel.x + fx * invM, -85, 85);
    vehicle.vel.y = clamp(vehicle.vel.y + fy * invM, -35, 35);
    vehicle.vel.z = clamp(vehicle.vel.z + fz * invM, -85, 85);

    if (spd > 2.2 && typeof vehicle.applyImpact === 'function') {
      const cy = Math.cos(vehicle.yaw || 0);
      const sy = Math.sin(vehicle.yaw || 0);
      const dx = wp.x - vehicle.pos.x;
      const dy = wp.y - vehicle.pos.y;
      const dz = wp.z - vehicle.pos.z;
      const lx = dx * cy - dz * sy;
      const lz = dx * sy + dz * cy;
      vehicle.applyImpact({ x: lx, y: dy, z: lz }, Math.hypot(fx, fy, fz), spd, wp, false);
    }
  }

  /**
   * Builds shared sculpted geometries & PSX materials for all props and contraptions.
   */
  function _makeCanvasTex(w, h, drawFn) {
    if (typeof document === 'undefined') return null;
    const cv = document.createElement('canvas');
    cv.width = w; cv.height = h;
    const g = cv.getContext('2d');
    if (!g) return null;
    drawFn(g, w, h);
    const tex = new THREE.CanvasTexture(cv);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.LinearMipmapLinearFilter;
    tex.generateMipmaps = true;
    return tex;
  }

  // A31: Dedicated procedural woodCrateTex (slatted planks + diagonal brace + nail heads)
  function createWoodCrateTexture() {
    return _makeCanvasTex(128, 128, (g, w, h) => {
      g.fillStyle = '#a87d44';
      g.fillRect(0, 0, w, h);
      for (let i = 0; i < 6; i++) {
        const y = Math.floor(i * (h / 6));
        g.fillStyle = i % 2 === 0 ? '#b4874b' : '#9c733d';
        g.fillRect(0, y, w, Math.ceil(h / 6) - 2);
        g.fillStyle = '#5c3f1e';
        g.fillRect(0, y + Math.ceil(h / 6) - 2, w, 2);
      }
      // Diagonal brace
      g.strokeStyle = '#c29456';
      g.lineWidth = 14;
      g.beginPath();
      g.moveTo(14, 14);
      g.lineTo(w - 14, h - 14);
      g.stroke();
      g.strokeStyle = '#5c3f1e';
      g.lineWidth = 2;
      g.strokeRect(10, 10, w - 20, h - 20);
      // Outer wooden frame battens
      g.fillStyle = '#c89b5e';
      g.fillRect(0, 0, w, 12);
      g.fillRect(0, h - 12, w, 12);
      g.fillRect(0, 0, 12, h);
      g.fillRect(w - 12, 0, 12, h);
      // Corner iron nail heads
      g.fillStyle = '#33302c';
      for (const nx of [6, w - 6]) {
        for (const ny of [6, h - 6]) {
          g.fillRect(nx - 2, ny - 2, 4, 4);
        }
      }
    });
  }

  // A31: Dedicated procedural drumRibTex (ribbed 55-gallon steel drum bands & subtle oil grime)
  function createDrumRibTexture() {
    return _makeCanvasTex(128, 128, (g, w, h) => {
      const grad = g.createLinearGradient(0, 0, 0, h);
      grad.addColorStop(0, '#5a788e');
      grad.addColorStop(0.5, '#3f5f76');
      grad.addColorStop(1, '#2d4658');
      g.fillStyle = grad;
      g.fillRect(0, 0, w, h);
      // Horizontal rolling-hoop ribs with highlight & shadow
      for (const ry of [12, 46, 82, 114]) {
        g.fillStyle = '#8aa8bd';
        g.fillRect(0, ry - 3, w, 3);
        g.fillStyle = '#1b2b38';
        g.fillRect(0, ry, w, 4);
      }
      // Center white stencil band
      g.fillStyle = 'rgba(235, 232, 220, 0.32)';
      g.fillRect(0, 56, w, 18);
      // Subtle vertical drip streaks
      g.fillStyle = 'rgba(18, 24, 30, 0.28)';
      for (let x = 8; x < w; x += 19) {
        g.fillRect(x, 10, 2, 34 + (x % 23));
      }
    });
  }

  // A31: Dedicated procedural poleHeadTex (streetlamp lens diffuser + dark cast bezel)
  function createPoleHeadTexture() {
    return _makeCanvasTex(64, 64, (g, w, h) => {
      g.fillStyle = '#353a40';
      g.fillRect(0, 0, w, h);
      g.fillStyle = '#ffe9a8';
      g.fillRect(8, 8, w - 16, h - 16);
      g.strokeStyle = '#c8a858';
      g.lineWidth = 2;
      for (let x = 14; x < w - 12; x += 8) {
        g.beginPath(); g.moveTo(x, 8); g.lineTo(x, h - 8); g.stroke();
      }
    });
  }

  function enableShadows(obj) {
    if (!obj) return obj;
    if (obj.isMesh) {
      obj.castShadow = true;
      obj.receiveShadow = true;
    }
    if (typeof obj.traverse === 'function') {
      obj.traverse((child) => {
        if (child && child.isMesh) {
          child.castShadow = true;
          child.receiveShadow = true;
        }
      });
    }
    return obj;
  }

  // A31: Sample 4 rotated footprint corners so mechanical gadgets never float on slopes
  function sampleGadgetCorners(track, def, hx, hz) {
    const yaw = def.yaw || 0;
    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const cx = def.x || 0, cz = def.z || 0;
    const hC = sampleTrackGround(track, cx, cz);
    const h0 = sampleTrackGround(track, cx + cs * hx + sn * hz, cz - sn * hx + cs * hz);
    const h1 = sampleTrackGround(track, cx - cs * hx + sn * hz, cz + sn * hx + cs * hz);
    const h2 = sampleTrackGround(track, cx + cs * hx - sn * hz, cz - sn * hx - cs * hz);
    const h3 = sampleTrackGround(track, cx - cs * hx - sn * hz, cz + sn * hx - cs * hz);
    return {
      centerY: hC,
      minY: Math.min(hC, h0, h1, h2, h3),
      maxY: Math.max(hC, h0, h1, h2, h3)
    };
  }

  // A31: Add a -1.8 m deep concrete foundation plinth skirt under a gadget
  function addPlinthSkirt(group, hx, hz, plinthMat) {
    if (!group || !plinthMat || typeof THREE === 'undefined') return;
    const skirtDepth = 1.8;
    const plinthGeo = new THREE.BoxGeometry(hx * 2, skirtDepth, hz * 2);
    const plinth = new THREE.Mesh(plinthGeo, plinthMat);
    plinth.position.set(0, -skirtDepth * 0.5 + 0.04, 0);
    plinth.castShadow = true;
    plinth.receiveShadow = true;
    group.add(plinth);
  }

  function createSharedAssets(texFactory) {
    if (typeof THREE === 'undefined') return null;
    const tf = texFactory || {};

    // 1. Ribbed 55-gallon steel drum (LatheGeometry)
    const barrelPts = [
      new THREE.Vector2(0.02, -0.48),
      new THREE.Vector2(0.33, -0.48),
      new THREE.Vector2(0.35, -0.43),
      new THREE.Vector2(0.33, -0.18),
      new THREE.Vector2(0.365, -0.15),
      new THREE.Vector2(0.33, -0.12),
      new THREE.Vector2(0.33, 0.12),
      new THREE.Vector2(0.365, 0.15),
      new THREE.Vector2(0.33, 0.18),
      new THREE.Vector2(0.35, 0.43),
      new THREE.Vector2(0.33, 0.48),
      new THREE.Vector2(0.02, 0.48)
    ];
    const barrelGeo = new THREE.LatheGeometry(barrelPts, 10);

    // 2. Beveled wooden crate (ExtrudeGeometry)
    const crateShape = new THREE.Shape();
    crateShape.moveTo(-0.46, -0.46);
    crateShape.lineTo(0.46, -0.46);
    crateShape.lineTo(0.46, 0.46);
    crateShape.lineTo(-0.46, 0.46);
    crateShape.closePath();
    const crateGeo = new THREE.ExtrudeGeometry(crateShape, {
      depth: 0.90,
      bevelEnabled: true,
      bevelThickness: 0.03,
      bevelSize: 0.03,
      bevelSegments: 1
    });
    crateGeo.translate(0, 0, -0.45);

    // 3. A-frame striped road barrier (ExtrudeGeometry)
    const barShape = new THREE.Shape();
    barShape.moveTo(-0.34, -0.46);
    barShape.lineTo(0.34, -0.46);
    barShape.lineTo(0.24, -0.10);
    barShape.lineTo(0.14, 0.46);
    barShape.lineTo(-0.14, 0.46);
    barShape.lineTo(-0.24, -0.10);
    barShape.closePath();
    const barrierGeo = new THREE.ExtrudeGeometry(barShape, { depth: 2.1, bevelEnabled: false });
    barrierGeo.rotateY(Math.PI * 0.5);
    barrierGeo.translate(-1.05, 0, 0);

    // 4. Tapered breakaway street/track light pole (LatheGeometry + TubeGeometry arm)
    const polePts = [
      new THREE.Vector2(0.15, 0),
      new THREE.Vector2(0.11, 0.25),
      new THREE.Vector2(0.075, 4.4),
      new THREE.Vector2(0.02, 4.5)
    ];
    const poleGeo = new THREE.LatheGeometry(polePts, 8);
    const armCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 4.35, 0),
      new THREE.Vector3(0.45, 4.55, 0),
      new THREE.Vector3(1.15, 4.52, 0)
    ]);
    const poleArmGeo = new THREE.TubeGeometry(armCurve, 6, 0.042, 5, false);

    // A31: Dedicated sculpted streetlamp head geometry (replaces squashed crateGeo)
    const poleHeadGeo = new THREE.BoxGeometry(0.42, 0.14, 0.24);

    // A31: Dedicated procedural textures for crates, ribbed oil drums, and lamp heads
    const woodCrateTex = createWoodCrateTexture();
    const drumRibTex = createDrumRibTexture();
    const poleHeadTex = createPoleHeadTexture();

    // Materials
    const explosiveMat = makeMat({ map: tf.hazard || drumRibTex || null, color: 0xe63b24, usePhong: true, shininess: 24 });
    const oilMat = makeMat({ map: drumRibTex || null, color: 0xffffff, usePhong: true, shininess: 26 });
    const crateMat = makeMat({ map: woodCrateTex || null, color: 0xffffff });
    const barrierMat = makeMat({ map: tf.curbRedWhite || null, color: 0xf4ece0 });
    const poleMat = makeMat({ map: tf.gantrySteel || null, color: 0x7c848c });
    const lampGlowMat = makeMat({ map: poleHeadTex || null, color: 0xfff0c0, emissive: 0xffdf88, emissiveIntensity: 0.9 });
    const steelMat = makeMat({ map: tf.gantrySteel || null, color: 0x5d656e, usePhong: true, shininess: 26 });
    const hazardMat = makeMat({ map: tf.hazard || null, color: 0xffffff });
    const crimsonMat = makeMat({ map: tf.metalBody || null, color: 0xc83226, usePhong: true, shininess: 30 });
    const concretePlinthMat = makeMat({ map: tf.concreteBarrier || tf.gridConcrete || null, color: 0x6f7378 });

    return {
      geos: { barrelGeo, crateGeo, barrierGeo, poleGeo, poleArmGeo, poleHeadGeo },
      mats: { explosiveMat, oilMat, crateMat, barrierMat, poleMat, lampGlowMat, steelMat, hazardMat, crimsonMat, concretePlinthMat },
      texs: [woodCrateTex, drumRibTex, poleHeadTex].filter(Boolean)
    };
  }

  function createPropMesh(kind, assets) {
    if (!assets || typeof THREE === 'undefined') return null;
    if (kind === 'barrel_explosive') {
      return enableShadows(new THREE.Mesh(assets.geos.barrelGeo, assets.mats.explosiveMat));
    }
    if (kind === 'barrel_oil') {
      return enableShadows(new THREE.Mesh(assets.geos.barrelGeo, assets.mats.oilMat));
    }
    if (kind === 'crate') {
      return enableShadows(new THREE.Mesh(assets.geos.crateGeo, assets.mats.crateMat));
    }
    if (kind === 'barrier') {
      return enableShadows(new THREE.Mesh(assets.geos.barrierGeo, assets.mats.barrierMat));
    }
    if (kind === 'pole') {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(assets.geos.poleGeo, assets.mats.poleMat));
      g.add(new THREE.Mesh(assets.geos.poleArmGeo, assets.mats.poleMat));
      const head = new THREE.Mesh(assets.geos.poleHeadGeo, assets.mats.lampGlowMat);
      head.position.set(1.22, 4.46, 0);
      g.add(head);
      return enableShadows(g);
    }
    return enableShadows(new THREE.Mesh(assets.geos.barrelGeo, assets.mats.oilMat));
  }

  function createPendulumGadget(def, groundY, assets) {
    const yaw = def.yaw || 0;
    const pivotHeight = 7.4;
    const armLen = 5.9;
    let group = null;
    let pivotGroup = null;

    if (assets && typeof THREE !== 'undefined') {
      group = new THREE.Group();
      group.name = 'gadget_pendulum';
      group.position.set(def.x, groundY, def.z);
      group.rotation.y = yaw;

      // Twin steel A-frame legs + top beam
      for (let s = -1; s <= 1; s += 2) {
        const legA = new THREE.LineCurve3(new THREE.Vector3(s * 6.4, 0, -2.0), new THREE.Vector3(s * 5.2, pivotHeight, 0));
        const legB = new THREE.LineCurve3(new THREE.Vector3(s * 6.4, 0, 2.0), new THREE.Vector3(s * 5.2, pivotHeight, 0));
        group.add(new THREE.Mesh(new THREE.TubeGeometry(legA, 2, 0.22, 6, false), assets.mats.steelMat));
        group.add(new THREE.Mesh(new THREE.TubeGeometry(legB, 2, 0.22, 6, false), assets.mats.steelMat));
      }
      const beam = new THREE.LineCurve3(new THREE.Vector3(-5.5, pivotHeight, 0), new THREE.Vector3(5.5, pivotHeight, 0));
      group.add(new THREE.Mesh(new THREE.TubeGeometry(beam, 3, 0.28, 6, false), assets.mats.hazardMat));

      pivotGroup = new THREE.Group();
      pivotGroup.position.set(0, pivotHeight, 0);
      const shaft = new THREE.LineCurve3(new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, -armLen, 0));
      pivotGroup.add(new THREE.Mesh(new THREE.TubeGeometry(shaft, 3, 0.16, 6, false), assets.mats.steelMat));

      // Sculpted spiked/beveled wrecking hammer head
      const headShape = new THREE.Shape();
      headShape.moveTo(-1.35, -0.75);
      headShape.lineTo(1.35, -0.75);
      headShape.lineTo(1.65, 0.0);
      headShape.lineTo(1.35, 0.75);
      headShape.lineTo(-1.35, 0.75);
      headShape.lineTo(-1.65, 0.0);
      headShape.closePath();
      const headGeo = new THREE.ExtrudeGeometry(headShape, {
        depth: 1.5,
        bevelEnabled: true,
        bevelThickness: 0.08,
        bevelSize: 0.08,
        bevelSegments: 1
      });
      headGeo.translate(0, 0, -0.75);
      const headMesh = new THREE.Mesh(headGeo, assets.mats.hazardMat);
      headMesh.position.set(0, -armLen, 0);
      pivotGroup.add(headMesh);

      group.add(pivotGroup);
      // A31: Twin -1.8 m concrete footing plinths under A-frame legs
      for (let s = -1; s <= 1; s += 2) {
        const foot = new THREE.Mesh(new THREE.BoxGeometry(1.4, 1.8, 4.6), assets.mats.concretePlinthMat);
        foot.position.set(s * 6.4, -0.86, 0);
        group.add(foot);
      }
      enableShadows(group);
    }

    return {
      kind: 'pendulum',
      x: def.x,
      y: groundY,
      z: def.z,
      yaw: yaw,
      pivotHeight: pivotHeight,
      armLen: armLen,
      phase: def.phase || 0,
      group: group,
      pivotGroup: pivotGroup,
      cooldowns: new Map()
    };
  }

  function createCrusherGadget(def, groundY, assets) {
    const yaw = def.yaw || 0;
    let group = null;
    let ramGroup = null;

    if (assets && typeof THREE !== 'undefined') {
      group = new THREE.Group();
      group.name = 'gadget_crusher';
      group.position.set(def.x, groundY, def.z);
      group.rotation.y = yaw;

      // Steel anvil pad flush on terrain
      const anvilShape = new THREE.Shape();
      anvilShape.moveTo(-2.6, -2.8);
      anvilShape.lineTo(2.6, -2.8);
      anvilShape.lineTo(2.6, 2.8);
      anvilShape.lineTo(-2.6, 2.8);
      anvilShape.closePath();
      const anvilGeo = new THREE.ExtrudeGeometry(anvilShape, { depth: 0.14, bevelEnabled: false });
      anvilGeo.rotateX(-Math.PI * 0.5);
      group.add(new THREE.Mesh(anvilGeo, assets.mats.steelMat));

      // 4 heavy press columns + top bridge
      const cols = [[-2.4, -2.2], [2.4, -2.2], [-2.4, 2.2], [2.4, 2.2]];
      for (let i = 0; i < cols.length; i++) {
        const c = new THREE.LineCurve3(new THREE.Vector3(cols[i][0], 0, cols[i][1]), new THREE.Vector3(cols[i][0], 5.6, cols[i][1]));
        group.add(new THREE.Mesh(new THREE.TubeGeometry(c, 2, 0.22, 6, false), assets.mats.steelMat));
      }
      const topBar = new THREE.LineCurve3(new THREE.Vector3(-2.6, 5.5, 0), new THREE.Vector3(2.6, 5.5, 0));
      group.add(new THREE.Mesh(new THREE.TubeGeometry(topBar, 2, 0.34, 6, false), assets.mats.hazardMat));

      // Moving hydraulic rammer head
      ramGroup = new THREE.Group();
      const ramShape = new THREE.Shape();
      ramShape.moveTo(-2.1, -2.0);
      ramShape.lineTo(2.1, -2.0);
      ramShape.lineTo(2.1, 2.0);
      ramShape.lineTo(-2.1, 2.0);
      ramShape.closePath();
      const ramGeo = new THREE.ExtrudeGeometry(ramShape, { depth: 0.72, bevelEnabled: true, bevelThickness: 0.06, bevelSize: 0.06, bevelSegments: 1 });
      ramGeo.rotateX(-Math.PI * 0.5);
      ramGroup.add(new THREE.Mesh(ramGeo, assets.mats.hazardMat));
      const piston = new THREE.LineCurve3(new THREE.Vector3(0, 0.7, 0), new THREE.Vector3(0, 3.2, 0));
      ramGroup.add(new THREE.Mesh(new THREE.TubeGeometry(piston, 2, 0.28, 8, false), assets.mats.crimsonMat));
      ramGroup.position.y = 3.4;
      group.add(ramGroup);
      addPlinthSkirt(group, 2.7, 2.9, assets.mats.concretePlinthMat);
      enableShadows(group);
    }

    return {
      kind: 'crusher',
      x: def.x,
      y: groundY,
      z: def.z,
      yaw: yaw,
      cycleOffset: def.phase || 0,
      ramY: 3.4,
      prevRamY: 3.4,
      group: group,
      ramGroup: ramGroup,
      cooldowns: new Map()
    };
  }

  function createLauncherGadget(def, groundY, assets) {
    const yaw = def.yaw || 0;
    let group = null;
    let padGroup = null;

    if (assets && typeof THREE !== 'undefined') {
      group = new THREE.Group();
      group.name = 'gadget_launcher';
      group.position.set(def.x, groundY, def.z);
      group.rotation.y = yaw;

      // Base frame
      const baseShape = new THREE.Shape();
      baseShape.moveTo(-2.2, -2.4);
      baseShape.lineTo(2.2, -2.4);
      baseShape.lineTo(2.2, 2.4);
      baseShape.lineTo(-2.2, 2.4);
      baseShape.closePath();
      const baseGeo = new THREE.ExtrudeGeometry(baseShape, { depth: 0.12, bevelEnabled: false });
      baseGeo.rotateX(-Math.PI * 0.5);
      group.add(new THREE.Mesh(baseGeo, assets.mats.steelMat));

      // Articulating catapult ramp plate hinged at front (-Z)
      padGroup = new THREE.Group();
      padGroup.position.set(0, 0.14, -2.0);
      const padShape = new THREE.Shape();
      padShape.moveTo(-1.95, 0);
      padShape.lineTo(1.95, 0);
      padShape.lineTo(1.95, 4.0);
      padShape.lineTo(-1.95, 4.0);
      padShape.closePath();
      const padGeo = new THREE.ExtrudeGeometry(padShape, { depth: 0.14, bevelEnabled: true, bevelThickness: 0.03, bevelSize: 0.03, bevelSegments: 1 });
      padGeo.rotateX(Math.PI * 0.5);
      padGroup.add(new THREE.Mesh(padGeo, assets.mats.crimsonMat));
      group.add(padGroup);
      addPlinthSkirt(group, 2.3, 2.5, assets.mats.concretePlinthMat);
      enableShadows(group);
    }

    return {
      kind: 'launcher',
      x: def.x,
      y: groundY,
      z: def.z,
      yaw: yaw,
      kickTimer: 0,
      group: group,
      padGroup: padGroup,
      cooldowns: new Map()
    };
  }

  /**
   * createWorldPropsManager(scene, texFactory, track)
   */
  function createWorldPropsManager(scene, texFactory, track) {
    const assets = createSharedAssets(texFactory);
    const rootGroup = (scene && typeof THREE !== 'undefined') ? new THREE.Group() : null;
    if (rootGroup) {
      rootGroup.name = 'world_props_and_gadgets';
      scene.add(rootGroup);
    }

    const props = [];
    const gadgets = [];
    const _events = [];
    const _blastQueue = [];
    let simTime = 0;

    function propSpecForKind(kind) {
      if (kind === 'barrel_explosive') return { radius: 0.42, halfH: 0.48, mass: 45 };
      if (kind === 'barrel_oil') return { radius: 0.42, halfH: 0.48, mass: 55 };
      if (kind === 'crate') return { radius: 0.54, halfH: 0.48, mass: 38 };
      if (kind === 'barrier') return { radius: 1.05, halfH: 0.46, mass: 75 };
      if (kind === 'pole') return { radius: 0.28, halfH: 0.0, mass: 95 };
      return { radius: 0.45, halfH: 0.48, mass: 50 };
    }

    function addProp(def, isInitial) {
      if (props.length >= MAX_PROPS) {
        // Recycle oldest non-initial prop if full
        let recycleIdx = -1;
        for (let i = 0; i < props.length; i++) {
          if (!props[i].isInitial) {
            recycleIdx = i;
            break;
          }
        }
        if (recycleIdx === -1) return null;
        const old = props[recycleIdx];
        if (old.mesh && rootGroup) rootGroup.remove(old.mesh);
        props.splice(recycleIdx, 1);
      }

      const kind = def.kind || 'barrel_oil';
      const ps = propSpecForKind(kind);
      const gx = safeFinite(def.x, 0);
      const gz = safeFinite(def.z, 0);
      const gy = sampleTrackGround(track, gx, gz) + ps.halfH;
      const yaw = safeFinite(def.yaw, 0);
      const mesh = createPropMesh(kind, assets);
      if (mesh && rootGroup) {
        mesh.position.set(gx, gy, gz);
        mesh.rotation.set(0, yaw, 0);
        rootGroup.add(mesh);
      }

      const entry = {
        kind: kind,
        isInitial: Boolean(isInitial),
        initX: gx,
        initY: gy,
        initZ: gz,
        initYaw: yaw,
        active: true,
        broken: false,
        awake: false,
        mesh: mesh,
        pos: { x: gx, y: gy, z: gz },
        vel: { x: 0, y: 0, z: 0 },
        rot: { x: 0, y: yaw, z: 0 },
        angVel: { x: 0, y: 0, z: 0 },
        radius: ps.radius,
        halfH: ps.halfH,
        mass: ps.mass,
        cooldown: 0,
        fuseTimer: 0
      };
      props.push(entry);
      return entry;
    }

    function initFromTrack() {
      const pSpawns = (track && Array.isArray(track.propSpawns)) ? track.propSpawns : [];
      for (let i = 0; i < pSpawns.length; i++) {
        addProp(pSpawns[i], true);
      }
      const gSpawns = (track && Array.isArray(track.gadgetSpawns)) ? track.gadgetSpawns : [];
      for (let i = 0; i < gSpawns.length; i++) {
        const gd = gSpawns[i];
        const hx = gd.kind === 'pendulum' ? 6.5 : gd.kind === 'crusher' ? 2.7 : 2.3;
        const hz = gd.kind === 'pendulum' ? 2.2 : gd.kind === 'crusher' ? 2.9 : 2.5;
        const corners = sampleGadgetCorners(track, gd, hx, hz);
        // C28: Anchor sloped gadgets at corners.centerY so they sit flush without floating on entry edge
        const gy = corners.centerY;
        let gObj = null;
        if (gd.kind === 'pendulum') gObj = createPendulumGadget(gd, gy, assets);
        else if (gd.kind === 'crusher') gObj = createCrusherGadget(gd, gy, assets);
        else if (gd.kind === 'launcher') gObj = createLauncherGadget(gd, gy, assets);
        if (gObj) {
          if (gObj.group && rootGroup) rootGroup.add(gObj.group);
          gadgets.push(gObj);
        }
      }
    }

    initFromTrack();

    function emitExplosionParticles(x, y, z, particlePool) {
      if (!particlePool) return;
      if (typeof particlePool.emitExplosionVolumetric === 'function') {
        particlePool.emitExplosionVolumetric(x, y + 0.5, z, 1.0);
      }
      if (typeof particlePool.emitSparkBurst === 'function') {
        particlePool.emitSparkBurst(x, y + 0.4, z, 22, 1.0);
      }
      if (typeof particlePool.emit === 'function') {
        for (let i = 0; i < 8; i++) {
          const a = (i / 8) * Math.PI * 2;
          const r = 1.6 + Math.random() * 2.4;
          particlePool.emit('darkSmoke', x, y + 0.5, z, Math.cos(a) * r, 3.2 + Math.random() * 2.5, Math.sin(a) * r, 0.85, 1.1);
        }
        for (let i = 0; i < 5; i++) {
          const a = Math.random() * Math.PI * 2;
          particlePool.emit('steam', x, y + 0.3, z, Math.cos(a) * 1.4, 2.5 + Math.random() * 1.8, Math.sin(a) * 1.4, 0.72, 0.85);
        }
      }
    }

    function detonateBarrel(barrel, vehicles, particlePool) {
      _blastQueue.length = 0;
      _blastQueue.push(barrel);

      while (_blastQueue.length > 0) {
        const b = _blastQueue.pop();
        if (!b || !b.active) continue;
        b.fuseTimer = 0;
        b.active = false;
        b.broken = true;
        if (b.mesh) b.mesh.visible = false;

        const bx = b.pos.x;
        const by = b.pos.y;
        const bz = b.pos.z;

        _events.push({ type: 'explosion', x: bx, y: by, z: bz, intensity: 1.0 });
        emitExplosionParticles(bx, by, bz, particlePool);

        // Radial blast impulse on all nearby vehicles
        if (vehicles) {
          for (let v = 0; v < vehicles.length; v++) {
            const veh = vehicles[v];
            if (!veh || !veh.pos) continue;
            const dx = veh.pos.x - bx;
            const dy = (veh.pos.y - by) + 0.8;
            const dz = veh.pos.z - bz;
            const dist = Math.hypot(dx, dy, dz);
            if (dist < 11.5) {
              const falloff = 1.0 - dist / 11.5;
              const invD = 1.0 / (dist || 1.0);
              const mag = (14500 + falloff * 24000) * falloff;
              applyVehicleImpulse(
                veh,
                dx * invD * mag,
                (0.45 + 0.55 * falloff) * mag * 0.72,
                dz * invD * mag,
                bx, by, bz,
                14.0 * falloff + 4.0
              );
            }
          }
        }

        // Chain nearby explosive barrels & scatter other props
        for (let i = 0; i < props.length; i++) {
          const other = props[i];
          if (!other.active || other === b) continue;
          const dx = other.pos.x - bx;
          const dy = other.pos.y - by;
          const dz = other.pos.z - bz;
          const dist = Math.hypot(dx, dy, dz);
          if (other.kind === 'barrel_explosive' && dist < 7.5) {
            // C28: Stagger chain-detonated barrels with fuseTimer instead of synchronous same-frame blast
            if (!(other.fuseTimer > 0)) {
              other.fuseTimer = 0.11 + Math.random() * 0.05;
              other.awake = true;
            }
          } else if (dist < 10.0) {
            const f = (1.0 - dist / 10.0) * 14.0;
            const invD = 1.0 / (dist || 1.0);
            if (other.kind === 'pole') other.broken = true;
            other.vel.x += dx * invD * f;
            other.vel.y += 4.5 + f * 0.6;
            other.vel.z += dz * invD * f;
            other.angVel.x += (Math.random() - 0.5) * 9.0;
            other.angVel.z += (Math.random() - 0.5) * 9.0;
          }
        }
      }
    }

    const PROP_CULL_DIST_SQ = 420 * 420;
    function isNearAnyVehicle(x, z, vehicles) {
      if (!vehicles || vehicles.length === 0) return true;
      for (let v = 0; v < vehicles.length; v++) {
        const veh = vehicles[v];
        if (!veh || !veh.pos) continue;
        const dx = x - veh.pos.x, dz = z - veh.pos.z;
        if (dx * dx + dz * dz <= PROP_CULL_DIST_SQ) return true;
      }
      return false;
    }

    function stepProps(dt, vehicles, particlePool) {
      for (let i = 0; i < props.length; i++) {
        const p = props[i];
        if (!p.active) continue;
        if (vehicles && vehicles.length > 0 && !p.awake) {
          const near = isNearAnyVehicle(p.pos.x, p.pos.z, vehicles);
          if (p.mesh) p.mesh.visible = near;
          if (!near) continue;
        }
        if (p.cooldown > 0) p.cooldown = Math.max(0, p.cooldown - dt);
        if (p.fuseTimer > 0) {
          p.fuseTimer -= dt;
          if (p.fuseTimer <= 0) {
            p.fuseTimer = 0;
            detonateBarrel(p, vehicles, particlePool);
            continue;
          }
        }

        // Vehicle-vs-prop collision check
        if (vehicles && p.cooldown <= 0) {
          for (let v = 0; v < vehicles.length; v++) {
            const veh = vehicles[v];
            if (!veh || !veh.pos || !veh.vel) continue;
            const vehR = (veh.spec && Number.isFinite(veh.spec.halfWidth) && Number.isFinite(veh.spec.halfLength)) ? Math.max(veh.spec.halfWidth, veh.spec.halfLength * 0.62) : 1.35;
            const dx = p.pos.x - veh.pos.x;
            const dz = p.pos.z - veh.pos.z;
            const dy = Math.abs(p.pos.y - veh.pos.y);
            const hitDist = vehR + p.radius;
            const distSq = dx * dx + dz * dz;
            if (distSq < hitDist * hitDist && dy < 2.4) {
              const vehSpd = Math.hypot(veh.vel.x, veh.vel.z);
              const invD = 1.0 / (Math.sqrt(distSq) || 1.0);
              const nx = dx * invD;
              const nz = dz * invD;

              if (p.kind === 'barrel_explosive' && vehSpd > 6.0) {
                detonateBarrel(p, vehicles, particlePool);
                break;
              }

              if (p.kind === 'crate' && vehSpd > 10.0) {
                p.active = false;
                p.broken = true;
                if (p.mesh) p.mesh.visible = false;
                _events.push({ type: 'prop_hit', x: p.pos.x, y: p.pos.y, z: p.pos.z, intensity: 0.75 });
                if (particlePool && typeof particlePool.emit === 'function') {
                  for (let k = 0; k < 6; k++) {
                    particlePool.emit('dust', p.pos.x, p.pos.y + 0.2, p.pos.z, (Math.random() - 0.5) * 6, 2.5 + Math.random() * 2.5, (Math.random() - 0.5) * 6, 0.42, 0.65);
                  }
                }
                applyVehicleImpulse(veh, -nx * 1400, 0, -nz * 1400, p.pos.x, p.pos.y, p.pos.z, 2.5);
                break;
              }

              if (p.kind === 'pole') {
                if (!p.broken && vehSpd > 5.0) {
                  p.broken = true;
                  p.vel.x = veh.vel.x * 1.1 + nx * 4.5;
                  p.vel.y = 3.2 + vehSpd * 0.14;
                  p.vel.z = veh.vel.z * 1.1 + nz * 4.5;
                  p.angVel.x = -nz * 4.5;
                  p.angVel.z = nx * 4.5;
                  p.cooldown = 0.25;
                  _events.push({ type: 'prop_hit', x: p.pos.x, y: p.pos.y + 1.0, z: p.pos.z, intensity: 0.8 });
                  if (particlePool && typeof particlePool.emitSparkBurst === 'function') {
                    particlePool.emitSparkBurst(p.pos.x, p.pos.y + 0.8, p.pos.z, 8, 0.6);
                  }
                  applyVehicleImpulse(veh, -nx * 3200, 0, -nz * 3200, p.pos.x, p.pos.y + 0.5, p.pos.z, Math.min(8.0, vehSpd * 0.4));
                } else if (!p.broken) {
                  // Low-speed bump against upright pole
                  applyVehicleImpulse(veh, -nx * 1800, 0, -nz * 1800, p.pos.x, p.pos.y + 0.5, p.pos.z, 1.5);
                  p.cooldown = 0.20;
                }
                break;
              }

              // Launch/tumble barrel_oil, barrier, low-speed barrel_explosive, low-speed crate
              const pushSpd = Math.max(3.5, vehSpd * 1.25);
              p.vel.x = veh.vel.x * 0.85 + nx * pushSpd;
              p.vel.y = Math.max(1.8, Math.min(7.5, vehSpd * 0.28 + 1.5));
              p.vel.z = veh.vel.z * 0.85 + nz * pushSpd;
              p.angVel.x = -nz * (3.0 + vehSpd * 0.35);
              p.angVel.y = (Math.random() - 0.5) * 4.0;
              p.angVel.z = nx * (3.0 + vehSpd * 0.35);
              p.cooldown = 0.18;
              _events.push({ type: 'prop_hit', x: p.pos.x, y: p.pos.y, z: p.pos.z, intensity: clamp(vehSpd / 18, 0.2, 0.7) });
              applyVehicleImpulse(veh, -nx * (p.mass * 22), 0, -nz * (p.mass * 22), p.pos.x, p.pos.y, p.pos.z, Math.min(4.0, vehSpd * 0.2));
              break;
            }
          }
        }

        if (!p.active) continue;

        // Static upright pole stays planted until broken
        if (p.kind === 'pole' && !p.broken) continue;

        // Rigid-body motion integration
        const moving = Math.abs(p.vel.x) > 0.02 || Math.abs(p.vel.y) > 0.02 || Math.abs(p.vel.z) > 0.02 ||
                       Math.abs(p.angVel.x) > 0.02 || Math.abs(p.angVel.z) > 0.02;
        if (moving) {
          p.vel.y -= GRAVITY * dt;
          p.pos.x += p.vel.x * dt;
          p.pos.y += p.vel.y * dt;
          p.pos.z += p.vel.z * dt;

          p.rot.x += p.angVel.x * dt;
          p.rot.y += p.angVel.y * dt;
          p.rot.z += p.angVel.z * dt;

          const gy = sampleTrackGround(track, p.pos.x, p.pos.z);
          const minY = gy + Math.max(0.24, p.halfH * 0.85);
          if (p.pos.y < minY) {
            p.pos.y = minY;
            if (p.vel.y < -1.1) {
              p.vel.y = -p.vel.y * 0.32;
            } else {
              p.vel.y = 0;
            }
            const damp = Math.max(0, 1.0 - 4.2 * dt);
            p.vel.x *= damp;
            p.vel.z *= damp;
            p.angVel.x *= damp;
            p.angVel.y *= damp;
            p.angVel.z *= damp;
          }

          if (p.mesh) {
            p.mesh.position.set(p.pos.x, p.pos.y, p.pos.z);
            p.mesh.rotation.set(p.rot.x, p.rot.y, p.rot.z);
          }
        }
      }
    }

    function stepGadgets(dt, vehicles, particlePool) {
      for (let i = 0; i < gadgets.length; i++) {
        const g = gadgets[i];
        if (vehicles && vehicles.length > 0) {
          const near = isNearAnyVehicle(g.x, g.z, vehicles);
          if (g.group) g.group.visible = near;
          if (!near) continue;
        }
        // Decrement per-vehicle cooldowns
        g.cooldowns.forEach(function (val, key) {
          if (val - dt <= 0) g.cooldowns.delete(key);
          else g.cooldowns.set(key, val - dt);
        });

        if (g.kind === 'pendulum') {
          const angle = Math.sin(simTime * 2.1 + g.phase) * 1.05;
          const angVel = Math.cos(simTime * 2.1 + g.phase) * 1.05 * 2.1;
          if (g.pivotGroup) g.pivotGroup.rotation.z = angle;

          // Hammer head world coordinates
          const localX = Math.sin(angle) * g.armLen;
          const localY = g.pivotHeight - Math.cos(angle) * g.armLen;
          const cy = Math.cos(g.yaw);
          const sy = Math.sin(g.yaw);
          const hx = g.x + localX * cy;
          const hy = g.y + localY;
          const hz = g.z - localX * sy;

          // Hammer velocity direction along swing tangent
          const swingDir = angVel >= 0 ? 1 : -1;
          const hitVx = cy * swingDir;
          const hitVz = -sy * swingDir;

          if (vehicles) {
            for (let v = 0; v < vehicles.length; v++) {
              const veh = vehicles[v];
              if (!veh || !veh.pos || g.cooldowns.has(veh)) continue;
              const dist = Math.hypot(veh.pos.x - hx, (veh.pos.y - hy) * 0.85, veh.pos.z - hz);
              if (dist < 2.65) {
                g.cooldowns.set(veh, 0.55);
                const imp = 24000;
                applyVehicleImpulse(veh, hitVx * imp, 6800, hitVz * imp, hx, hy, hz, 18.0);
                _events.push({ type: 'gadget_hit', x: hx, y: hy, z: hz, intensity: 0.95 });
                if (particlePool && typeof particlePool.emitSparkBurst === 'function') {
                  particlePool.emitSparkBurst(hx, hy, hz, 16, 0.95);
                }
              }
            }
          }
        } else if (g.kind === 'crusher') {
          // 4.0s cycle: 0..2.2 raise slowly, 2.2..2.55 hold high, 2.55..2.85 violent slam down, 2.85..4.0 hold bottom
          const t = (simTime + g.cycleOffset) % 4.0;
          g.prevRamY = g.ramY;
          if (t < 2.2) {
            g.ramY = 0.35 + (t / 2.2) * 3.55;
          } else if (t < 2.55) {
            g.ramY = 3.90;
          } else if (t < 2.85) {
            const slamT = (t - 2.55) / 0.30;
            g.ramY = 3.90 - slamT * slamT * 3.55;
          } else {
            g.ramY = 0.35;
          }
          if (g.ramGroup) g.ramGroup.position.y = g.ramY;

          const slammingDown = (g.prevRamY - g.ramY) > 0.08 && g.ramY < 1.9;
          if (slammingDown && vehicles) {
            for (let v = 0; v < vehicles.length; v++) {
              const veh = vehicles[v];
              if (!veh || !veh.pos || g.cooldowns.has(veh)) continue;
              const dx = Math.abs(veh.pos.x - g.x);
              const dz = Math.abs(veh.pos.z - g.z);
              if (dx < 2.6 && dz < 2.6 && Math.abs(veh.pos.y - g.y) < 2.4) {
                g.cooldowns.set(veh, 1.1);
                applyVehicleImpulse(veh, (Math.random() - 0.5) * 4500, -18000, (Math.random() - 0.5) * 4500, g.x, g.y + 1.0, g.z, 22.0);
                _events.push({ type: 'gadget_hit', x: g.x, y: g.y + 0.9, z: g.z, intensity: 1.0 });
                if (particlePool && typeof particlePool.emitSparkBurst === 'function') {
                  particlePool.emitSparkBurst(g.x, g.y + 1.1, g.z, 20, 1.0);
                }
              }
            }
          }
        } else if (g.kind === 'launcher') {
          if (g.kickTimer > 0) {
            g.kickTimer = Math.max(0, g.kickTimer - dt);
          }
          if (g.padGroup) {
            // Kick plate pitches upward cleanly when fired
            const kFrac = g.kickTimer > 0 ? Math.sin(clamp(g.kickTimer / 0.55, 0, 1) * Math.PI) : 0;
            g.padGroup.rotation.x = -kFrac * 0.65;
          }

          if (vehicles) {
            for (let v = 0; v < vehicles.length; v++) {
              const veh = vehicles[v];
              if (!veh || !veh.pos || g.cooldowns.has(veh)) continue;
              const distXZ = Math.hypot(veh.pos.x - g.x, veh.pos.z - g.z);
              if (distXZ < 2.5 && Math.abs(veh.pos.y - g.y) < 1.8) {
                g.cooldowns.set(veh, 1.2);
                g.kickTimer = 0.55;
                const fwdX = -Math.sin(g.yaw);
                const fwdZ = -Math.cos(g.yaw);
                const mass = veh.spec && veh.spec.mass ? veh.spec.mass : 1300;
                applyVehicleImpulse(veh, fwdX * mass * 5.0, mass * 15.0, fwdZ * mass * 5.0, g.x, g.y + 0.3, g.z, 4.5);
                _events.push({ type: 'gadget_hit', x: g.x, y: g.y + 0.4, z: g.z, intensity: 0.85 });
                if (particlePool && typeof particlePool.emitSparkBurst === 'function') {
                  particlePool.emitSparkBurst(g.x, g.y + 0.3, g.z, 12, 0.75);
                }
              }
            }
          }
        }
      }
    }

    function step(dt, vehicles, particlePool) {
      const stepDt = clamp(safeFinite(dt, 0), 0, MAX_DT);
      _events.length = 0;
      if (stepDt <= 0) return _events;
      simTime += stepDt;
      stepProps(stepDt, vehicles, particlePool);
      stepGadgets(stepDt, vehicles, particlePool);
      return _events;
    }

    function spawnPropInFront(kind, refVehicle) {
      const k = kind || 'barrel_explosive';
      let baseX = 0, baseZ = -12, yaw = 0;
      if (refVehicle && refVehicle.pos) {
        yaw = safeFinite(refVehicle.yaw, 0);
        const fwdX = -Math.sin(yaw);
        const fwdZ = -Math.cos(yaw);
        baseX = refVehicle.pos.x + fwdX * 12.0;
        baseZ = refVehicle.pos.z + fwdZ * 12.0;
      }
      const rightX = Math.cos(yaw);
      const rightZ = -Math.sin(yaw);

      const spawned = [];
      if (k === 'barrier') {
        for (let i = -1; i <= 1; i++) {
          const p = addProp({ kind: 'barrier', x: baseX + rightX * (i * 2.2), z: baseZ + rightZ * (i * 2.2), yaw: yaw }, false);
          if (p) spawned.push(p);
        }
      } else if (k === 'pole') {
        for (let i = -1; i <= 1; i += 2) {
          const p = addProp({ kind: 'pole', x: baseX + rightX * (i * 1.6), z: baseZ + rightZ * (i * 1.6), yaw: yaw }, false);
          if (p) spawned.push(p);
        }
      } else {
        // 3-item triangular cluster (barrel_explosive, barrel_oil, or crate)
        const offsets = [
          [0, 0],
          [-0.95, -0.85],
          [0.95, -0.85]
        ];
        const fwdX = -Math.sin(yaw);
        const fwdZ = -Math.cos(yaw);
        for (let i = 0; i < offsets.length; i++) {
          const ox = rightX * offsets[i][0] + fwdX * offsets[i][1];
          const oz = rightZ * offsets[i][0] + fwdZ * offsets[i][1];
          const p = addProp({ kind: k, x: baseX + ox, z: baseZ + oz, yaw: yaw }, false);
          if (p) spawned.push(p);
        }
      }
      return spawned;
    }

    function reset() {
      simTime = 0;
      _events.length = 0;
      for (let i = props.length - 1; i >= 0; i--) {
        const p = props[i];
        if (!p.isInitial) {
          if (p.mesh && rootGroup) rootGroup.remove(p.mesh);
          props.splice(i, 1);
        } else {
          p.active = true;
          p.broken = false;
          p.awake = false;
          p.cooldown = 0;
          p.fuseTimer = 0;
          p.pos.x = p.initX;
          p.pos.y = p.initY;
          p.pos.z = p.initZ;
          p.vel.x = 0; p.vel.y = 0; p.vel.z = 0;
          p.rot.x = 0; p.rot.y = p.initYaw; p.rot.z = 0;
          p.angVel.x = 0; p.angVel.y = 0; p.angVel.z = 0;
          if (p.mesh) {
            p.mesh.visible = true;
            p.mesh.position.set(p.initX, p.initY, p.initZ);
            p.mesh.rotation.set(0, p.initYaw, 0);
          }
        }
      }
      for (let i = 0; i < gadgets.length; i++) {
        const g = gadgets[i];
        g.cooldowns.clear();
        if (g.kind === 'launcher') {
          g.kickTimer = 0;
          if (g.padGroup) g.padGroup.rotation.x = 0;
        }
      }
    }

    function dispose() {
      if (rootGroup && scene && typeof scene.remove === 'function') {
        scene.remove(rootGroup);
      }
      if (assets) {
        const geoKeys = Object.keys(assets.geos);
        for (let i = 0; i < geoKeys.length; i++) {
          if (assets.geos[geoKeys[i]] && typeof assets.geos[geoKeys[i]].dispose === 'function') {
            assets.geos[geoKeys[i]].dispose();
          }
        }
        const matKeys = Object.keys(assets.mats);
        for (let i = 0; i < matKeys.length; i++) {
          if (assets.mats[matKeys[i]] && typeof assets.mats[matKeys[i]].dispose === 'function') {
            assets.mats[matKeys[i]].dispose();
          }
        }
        if (Array.isArray(assets.texs)) {
          for (let i = 0; i < assets.texs.length; i++) {
            if (assets.texs[i] && typeof assets.texs[i].dispose === 'function') assets.texs[i].dispose();
          }
        }
      }
      // Dispose per-gadget unique geometries
      if (rootGroup && typeof rootGroup.traverse === 'function') {
        rootGroup.traverse(function (/** @type {any} */ obj) {
          if (obj.geometry && typeof obj.geometry.dispose === 'function') {
            obj.geometry.dispose();
          }
        });
      }
      props.length = 0;
      gadgets.length = 0;
      _events.length = 0;
    }

    return {
      props: props,
      gadgets: gadgets,
      step: step,
      spawnPropInFront: spawnPropInFront,
      reset: reset,
      dispose: dispose
    };
  }

  return {
    MAX_PROPS: MAX_PROPS,
    createWorldPropsManager: createWorldPropsManager
  };
});

export default registry.PSXWorldProps;
