import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, lerp, hypot2 } from '../shared/math.js';

/**
 * Detailed Sculpted PSX Vehicle Models, Internal Mechanicals & X-Ray Mode
 * Coordinate convention: -Z forward, +Z rear, +Y up, -X left, +X right.
 * VEHICLE_SPECS is pure data and safe to import in Node without Three.js.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.VehicleModels = api;
    root.PSXVehicleModels = api;
    root.VEHICLE_SPECS = api.VEHICLE_SPECS;
    root.VEHICLE_ORDER = api.VEHICLE_ORDER;
  }
})(registry, function () {
  'use strict';

  const VEHICLE_ORDER = ['sedan90', 'coupeGT', 'rally96', 'pickup4x4', 'truckT65', 'bus88', 'monster99', 'buggy04'];

  const VEHICLE_SPECS = {
    sedan90: {
      name: 'KESTREL 92 SEDAN',
      displayName: 'KESTREL 92 SEDAN',
      drive: 'RWD',
      mass: 1320,
      halfWidth: 0.90,
      halfHeight: 0.68,
      halfLength: 2.28,
      wheelbase: 2.66,
      trackWidth: 1.56,
      wheelRadius: 0.34,
      wheelWidth: 0.22,
      restLength: 0.42,
      suspensionRest: 0.42,
      suspensionTravel: 0.24,
      springK: 28000,
      damperC: 3600,
      antiRollK: 6500,
      maxTorque: 340,
      maxRpm: 6800,
      redlineRpm: 6800,
      redline: 6800,
      idleRpm: 850,
      gearRatios: [-3.2, 0, 3.45, 2.05, 1.38, 1.0, 0.78],
      finalDrive: 3.73,
      brakeForce: 11500,
      dirtGripMult: 1.0,
      maxSteer: 0.64,
      steerSpeedFade: 0.011,
      frontCornerStiff: 9.8,
      rearCornerStiff: 8.6,
      yawDamp: 0.48,
      aeroK: 0.38,
      brakeBiasFront: 0.64,
      absStrength: 0.85,
      bodyColor: 0x3b607a,
      accentColor: 0x24282e,
      trimColor: 0x24282e,
      bodyStations: {
        ySill: -0.43, yBelt: 0.19, yHoodFront: 0.06, yRoof: 0.66,
        zCowl: -0.62, zRoofFront: -0.16, zBPillar: 0.24, zRoofRear: 0.88, zTrunkFront: 1.36
      }
    },
    coupeGT: {
      name: 'VANTA 94 GT-T',
      displayName: 'VANTA 94 GT-T',
      drive: 'RWD',
      mass: 1180,
      halfWidth: 0.93,
      halfHeight: 0.60,
      halfLength: 2.18,
      wheelbase: 2.52,
      trackWidth: 1.62,
      wheelRadius: 0.33,
      wheelWidth: 0.25,
      restLength: 0.34,
      suspensionRest: 0.34,
      suspensionTravel: 0.22,
      springK: 36000,
      damperC: 4400,
      antiRollK: 9200,
      maxTorque: 445,
      maxRpm: 7800,
      redlineRpm: 7800,
      redline: 7800,
      idleRpm: 950,
      gearRatios: [-3.1, 0, 3.25, 2.02, 1.42, 1.05, 0.82],
      finalDrive: 3.91,
      brakeForce: 13500,
      dirtGripMult: 1.0,
      maxSteer: 0.68,
      steerSpeedFade: 0.009,
      frontCornerStiff: 11.8,
      rearCornerStiff: 9.2,
      yawDamp: 0.34,
      aeroK: 0.32,
      brakeBiasFront: 0.66,
      absStrength: 0.80,
      bodyColor: 0xb23228,
      accentColor: 0x1d1f22,
      trimColor: 0x1d1f22,
      bodyStations: {
        ySill: -0.37, yBelt: 0.17, yHoodFront: 0.10, yRoof: 0.58,
        zCowl: -0.46, zRoofFront: 0.04, zBPillar: 0.52, zRoofRear: 1.06, zTrunkFront: 1.48
      }
    },
    rally96: {
      name: 'TAKAMI 96 RALLY',
      displayName: 'TAKAMI 96 RALLY',
      drive: 'AWD',
      mass: 1260,
      halfWidth: 0.92,
      halfHeight: 0.64,
      halfLength: 2.18,
      wheelbase: 2.54,
      trackWidth: 1.66,
      wheelRadius: 0.34,
      wheelWidth: 0.26,
      restLength: 0.42,
      suspensionRest: 0.42,
      suspensionTravel: 0.28,
      springK: 31000,
      damperC: 3600,
      antiRollK: 8800,
      maxTorque: 520,
      maxRpm: 8200,
      redlineRpm: 8200,
      redline: 7600,
      idleRpm: 1050,
      gearRatios: [-3.1, 0, 3.35, 2.12, 1.48, 1.08, 0.84],
      finalDrive: 4.11,
      brakeForce: 14500,
      dirtGripMult: 1.32,
      maxSteer: 0.68,
      steerSpeedFade: 0.010,
      frontCornerStiff: 10.8,
      rearCornerStiff: 9.6,
      yawDamp: 0.38,
      aeroK: 0.40,
      brakeBiasFront: 0.60,
      absStrength: 0.86,
      hasTurbo: true,
      bodyColor: 0x1e4a9e,
      accentColor: 0x1c2128,
      trimColor: 0x1c2128,
      wheelColor: 0xd4a438,
      bodyStations: {
        ySill: -0.40, yBelt: 0.20, yHoodFront: 0.09, yRoof: 0.64,
        zCowl: -0.58, zRoofFront: -0.16, zBPillar: 0.24, zRoofRear: 0.88, zTrunkFront: 1.36
      }
    },
    pickup4x4: {
      name: 'TRAILBOSS 88 4X4',
      displayName: 'TRAILBOSS 88 4X4',
      drive: 'AWD',
      mass: 2150,
      halfWidth: 1.02,
      halfHeight: 0.86,
      halfLength: 2.48,
      wheelbase: 3.06,
      trackWidth: 1.78,
      wheelRadius: 0.44,
      wheelWidth: 0.30,
      restLength: 0.62,
      suspensionRest: 0.62,
      suspensionTravel: 0.38,
      springK: 34000,
      damperC: 3900,
      antiRollK: 8400,
      maxTorque: 640,
      maxRpm: 5600,
      redlineRpm: 5600,
      redline: 5100,
      idleRpm: 720,
      gearRatios: [-3.6, 0, 3.85, 2.28, 1.50, 1.05, 0.80],
      finalDrive: 3.91,
      brakeForce: 15500,
      dirtGripMult: 1.28,
      maxSteer: 0.60,
      steerSpeedFade: 0.013,
      frontCornerStiff: 8.4,
      rearCornerStiff: 7.6,
      yawDamp: 0.56,
      aeroK: 0.52,
      brakeBiasFront: 0.62,
      absStrength: 0.85,
      bodyColor: 0x3f6b47,
      accentColor: 0x2a2f35,
      trimColor: 0x2a2f35,
      bodyStations: {
        ySill: -0.34, yBelt: 0.26, yHoodFront: 0.18, yRoof: 0.84,
        zCowl: -0.78, zRoofFront: -0.34, zBPillar: 0.20, zRoofRear: 0.58, zTrunkFront: 0.66
      }
    },
    truckT65: {
      name: 'BRUTUS T65 HAULER',
      displayName: 'BRUTUS T65 HAULER',
      drive: 'RWD',
      mass: 5200,
      halfWidth: 1.18,
      halfHeight: 1.06,
      halfLength: 2.95,
      wheelbase: 3.72,
      trackWidth: 2.02,
      wheelRadius: 0.48,
      wheelWidth: 0.34,
      restLength: 0.56,
      suspensionRest: 0.56,
      suspensionTravel: 0.28,
      springK: 76000,
      damperC: 8200,
      antiRollK: 18500,
      maxTorque: 1280,
      maxRpm: 3800,
      redlineRpm: 3800,
      redline: 3400,
      idleRpm: 550,
      gearRatios: [-4.1, 0, 4.4, 2.75, 1.82, 1.24, 0.88],
      finalDrive: 4.10,
      brakeForce: 28000,
      dirtGripMult: 1.05,
      maxSteer: 0.52,
      steerSpeedFade: 0.018,
      frontCornerStiff: 6.4,
      rearCornerStiff: 7.2,
      yawDamp: 0.84,
      aeroK: 0.68,
      brakeBiasFront: 0.58,
      absStrength: 0.90,
      bodyColor: 0xc28a2e,
      accentColor: 0x3b4046,
      trimColor: 0x3b4046,
      bodyStations: {
        ySill: -0.48, yBelt: 0.24, yHoodFront: 0.20, yRoof: 1.04,
        zCowl: -2.59, zRoofFront: -2.41, zBPillar: -1.71, zRoofRear: -1.01, zTrunkFront: -0.93
      }
    },
    bus88: {
      name: 'CITY BUS 88',
      displayName: 'CITY BUS 88',
      drive: 'RWD',
      mass: 5600,
      halfWidth: 1.18,
      halfHeight: 1.32,
      halfLength: 4.35,
      wheelbase: 5.10,
      trackWidth: 2.04,
      wheelRadius: 0.48,
      wheelWidth: 0.34,
      restLength: 0.56,
      suspensionRest: 0.56,
      suspensionTravel: 0.28,
      springK: 82000,
      damperC: 8800,
      antiRollK: 21000,
      maxTorque: 1380,
      maxRpm: 3600,
      redlineRpm: 3600,
      redline: 3300,
      idleRpm: 540,
      gearRatios: [-4.2, 0, 4.5, 2.8, 1.85, 1.25, 0.88],
      finalDrive: 4.15,
      brakeForce: 32000,
      dirtGripMult: 0.96,
      maxSteer: 0.54,
      steerSpeedFade: 0.017,
      frontCornerStiff: 6.8,
      rearCornerStiff: 7.4,
      yawDamp: 0.88,
      aeroK: 0.82,
      brakeBiasFront: 0.56,
      absStrength: 0.88,
      bodyColor: 0xd49c1e,
      accentColor: 0x22262b,
      trimColor: 0x22262b,
      bodyStations: {
        ySill: -0.62, yBelt: 0.24, yHoodFront: 0.14, yRoof: 1.24,
        zCowl: -3.55, zRoofFront: -3.15, zBPillar: -0.40, zRoofRear: 3.45, zTrunkFront: 3.75
      }
    },
    monster99: {
      name: 'MONSTER TRUCK 99',
      displayName: 'MONSTER TRUCK 99',
      drive: 'AWD',
      mass: 3400,
      halfWidth: 1.24,
      halfHeight: 1.16,
      halfLength: 2.55,
      wheelbase: 3.12,
      trackWidth: 2.22,
      wheelRadius: 0.78,
      wheelWidth: 0.44,
      restLength: 1.12,
      suspensionRest: 1.12,
      suspensionTravel: 0.62,
      springK: 52000,
      damperC: 5800,
      antiRollK: 11500,
      maxTorque: 1680,
      maxRpm: 5800,
      redlineRpm: 5800,
      redline: 5400,
      idleRpm: 780,
      gearRatios: [-3.8, 0, 4.1, 2.5, 1.62, 1.12, 0.84],
      finalDrive: 4.44,
      brakeForce: 24000,
      dirtGripMult: 1.58,
      maxSteer: 0.62,
      steerSpeedFade: 0.013,
      frontCornerStiff: 8.6,
      rearCornerStiff: 8.2,
      yawDamp: 0.52,
      aeroK: 0.72,
      brakeBiasFront: 0.60,
      absStrength: 0.84,
      bodyColor: 0xc42622,
      accentColor: 0x1b1e23,
      trimColor: 0x1b1e23,
      wheelColor: 0xd8d8d0,
      bodyStations: {
        ySill: 0.24, yBelt: 0.68, yHoodFront: 0.62, yRoof: 1.24,
        zCowl: -0.82, zRoofFront: -0.36, zBPillar: 0.24, zRoofRear: 0.66, zTrunkFront: 0.78
      }
    },
    buggy04: {
      name: 'TUBE BUGGY 04',
      displayName: 'TUBE BUGGY 04',
      drive: 'AWD',
      mass: 780,
      halfWidth: 0.94,
      halfHeight: 0.68,
      halfLength: 1.98,
      wheelbase: 2.42,
      trackWidth: 1.72,
      wheelRadius: 0.42,
      wheelWidth: 0.28,
      restLength: 0.62,
      suspensionRest: 0.62,
      suspensionTravel: 0.42,
      springK: 19500,
      damperC: 2450,
      antiRollK: 5200,
      maxTorque: 420,
      maxRpm: 8400,
      redlineRpm: 8400,
      redline: 7900,
      idleRpm: 1100,
      gearRatios: [-3.1, 0, 3.2, 2.05, 1.44, 1.06, 0.82],
      finalDrive: 4.22,
      brakeForce: 11800,
      dirtGripMult: 1.62,
      maxSteer: 0.72,
      steerSpeedFade: 0.008,
      frontCornerStiff: 11.4,
      rearCornerStiff: 10.2,
      yawDamp: 0.34,
      aeroK: 0.36,
      brakeBiasFront: 0.58,
      absStrength: 0.82,
      hasTurbo: true,
      bodyColor: 0x82a826,
      accentColor: 0x202428,
      trimColor: 0x202428,
      wheelColor: 0x30343a,
      bodyStations: {
        ySill: -0.16, yBelt: 0.30, yHoodFront: 0.24, yRoof: 0.72,
        zCowl: -0.58, zRoofFront: -0.22, zBPillar: 0.22, zRoofRear: 0.68, zTrunkFront: 0.96
      }
    }
  };

  function getPSXMaterialMaker() {
    const g = registry;
    if (g.PSXPipeline && typeof g.PSXPipeline.makePSXMaterial === 'function') {
      return g.PSXPipeline.makePSXMaterial;
    }
    return function fallbackMaterial(opts) {
      const o = opts || {};
      const params = {};
      if (o.map !== undefined) params.map = o.map;
      if (o.color !== undefined) params.color = o.color;
      if (o.transparent !== undefined) params.transparent = o.transparent;
      if (o.opacity !== undefined) params.opacity = o.opacity;
      if (o.side !== undefined) params.side = o.side;
      if (o.emissive !== undefined) params.emissive = o.emissive;
      if (o.emissiveIntensity !== undefined) params.emissiveIntensity = o.emissiveIntensity;
      if (o.flatShading !== undefined) params.flatShading = o.flatShading;
      if (o.depthWrite !== undefined) params.depthWrite = o.depthWrite;
      const usePhong = Boolean(o.usePhong || o.shininess !== undefined || o.specular !== undefined);
      if (usePhong) {
        if (o.shininess !== undefined) params.shininess = o.shininess;
        if (o.specular !== undefined) params.specular = o.specular;
        return new THREE.MeshPhongMaterial(params);
      }
      return new THREE.MeshLambertMaterial(params);
    };
  }

  /**
   * Optional Canvas2D crash-test livery texture (ochre/white with fiducial quadrant targets).
   */
  let _cachedCrashTestTex = null;
  function makeCrashTestTexture() {
    if (_cachedCrashTestTex) return _cachedCrashTestTex;
    if (typeof document === 'undefined' || !document.createElement) return null;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;

    // High-visibility crash-test ochre base
    ctx.fillStyle = '#d89b24';
    ctx.fillRect(0, 0, 64, 64);

    // White upper stripe & side calibration band
    ctx.fillStyle = '#e5e2d5';
    ctx.fillRect(0, 22, 64, 14);
    ctx.fillStyle = '#202226';
    ctx.fillRect(0, 21, 64, 1);
    ctx.fillRect(0, 36, 64, 1);

    // Black/yellow quadrant crash fiducial target
    const cx = 32;
    const cy = 29;
    const r = 6;
    ctx.fillStyle = '#141618';
    ctx.fillRect(cx - r, cy - r, r, r);
    ctx.fillRect(cx, cy, r, r);
    ctx.fillStyle = '#f2c82c';
    ctx.fillRect(cx, cy - r, r, r);
    ctx.fillRect(cx - r, cy, r, r);

    // Subtle panel seam & lower grime
    ctx.fillStyle = 'rgba(30,32,36,0.45)';
    ctx.fillRect(0, 52, 64, 12);
    ctx.fillRect(31, 0, 1, 64);

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.needsUpdate = true;
    _cachedCrashTestTex = tex;
    return tex;
  }

  let _cachedCrackedGlassTex = null;
  let _headlightBeamAlphaMap = null;
  function getHeadlightBeamAlphaMap() {
    if (_headlightBeamAlphaMap) return _headlightBeamAlphaMap;
    if (typeof document === 'undefined' || typeof document.createElement !== 'function') return null;
    const w = 64, h = 64;
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const g = c.getContext ? c.getContext('2d') : null;
    if (!g) return null;
    const img = g.createImageData(w, h);
    const data = img.data;
    for (let y = 0; y < h; y++) {
      // y = 0 -> v = 1 (cone apex at headlight), y = h-1 -> v = 0 (far tip)
      const v = y / (h - 1);
      // Smooth ramp-in right at the lens, peak near headlight, quadratic fade to 0 at tip
      const apexFade = v < 0.08 ? (v / 0.08) : 1.0;
      const longFade = Math.pow(Math.max(0, 1.0 - v), 2.15);
      for (let x = 0; x < w; x++) {
        // Seamless circumferential softening (no UV seam at u = 0/1)
        const u = x / w;
        const radSoft = 0.78 + 0.22 * (0.5 + 0.5 * Math.cos(u * Math.PI * 2));
        const a = Math.max(0, Math.min(255, Math.round(apexFade * longFade * radSoft * 255)));
        const idx = (y * w + x) * 4;
        data[idx] = a;
        data[idx + 1] = a;
        data[idx + 2] = a;
        data[idx + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.generateMipmaps = false;
    tex.userData = { shared: true };
    tex.needsUpdate = true;
    _headlightBeamAlphaMap = tex;
    return tex;
  }

  function makeCrackedGlassTexture() {
    if (_cachedCrackedGlassTex) return _cachedCrackedGlassTex;
    if (typeof document === 'undefined' || !document.createElement) return null;
    const canvas = document.createElement('canvas');
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.imageSmoothingEnabled = false;

    // Dark tinted automotive glass base
    ctx.fillStyle = '#1e303e';
    ctx.fillRect(0, 0, 64, 64);

    // Subtle dusty tint bands
    ctx.fillStyle = 'rgba(130, 175, 198, 0.16)';
    ctx.fillRect(0, 0, 64, 18);

    // Spiderweb fracture impact center
    const cx = 30;
    const cy = 32;
    ctx.strokeStyle = '#d8f6ff';
    ctx.lineWidth = 1;

    // Radial crack spokes
    const angles = [0.1, 0.62, 1.18, 1.75, 2.28, 2.86, 3.44, 4.02, 4.65, 5.22, 5.80];
    for (let i = 0; i < angles.length; i++) {
      const a = angles[i];
      const len = 18 + (i % 3) * 10;
      const mx = Math.round(cx + Math.cos(a + 0.08) * (len * 0.52));
      const my = Math.round(cy + Math.sin(a + 0.08) * (len * 0.52));
      const ex = Math.round(cx + Math.cos(a) * len);
      const ey = Math.round(cy + Math.sin(a) * len);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(mx, my);
      ctx.lineTo(ex, ey);
      ctx.stroke();
    }

    // Concentric spiderweb rings
    ctx.strokeStyle = '#ffffff';
    const radii = [6, 13, 21];
    for (let r = 0; r < radii.length; r++) {
      const rad = radii[r];
      ctx.beginPath();
      for (let i = 0; i <= angles.length; i++) {
        const a = angles[i % angles.length];
        const jitter = ((i + r) % 2 === 0 ? 1 : -1) * 1.2;
        const px = Math.round(cx + Math.cos(a) * (rad + jitter));
        const py = Math.round(cy + Math.sin(a) * (rad + jitter));
        if (i === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.stroke();
    }

    // Bright impact nucleus
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(cx - 2, cy - 2, 4, 4);

    const tex = new THREE.CanvasTexture(canvas);
    tex.magFilter = THREE.NearestFilter;
    tex.minFilter = THREE.NearestFilter;
    tex.generateMipmaps = false;
    tex.needsUpdate = true;
    _cachedCrackedGlassTex = tex;
    return tex;
  }

  /**
   * Centers a BufferGeometry around its bounding-box center so detached debris
   * rotates around its true centroid. Returns { geometry, center, halfExtents }.
   */
  function centerGeometry(geo) {
    const pos = geo.attributes.position;
    const arr = pos.array;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    for (let i = 0; i < arr.length; i += 3) {
      const x = arr[i];
      const y = arr[i + 1];
      const z = arr[i + 2];
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    for (let i = 0; i < arr.length; i += 3) {
      arr[i] -= cx;
      arr[i + 1] -= cy;
      arr[i + 2] -= cz;
    }
    pos.needsUpdate = true;
    geo.computeVertexNormals();
    if (typeof geo.computeBoundingBox === 'function') geo.computeBoundingBox();
    if (typeof geo.computeBoundingSphere === 'function') geo.computeBoundingSphere();

    return {
      geometry: geo,
      center: new THREE.Vector3(cx, cy, cz),
      halfExtents: [
        Math.max(0.05, (maxX - minX) * 0.5),
        Math.max(0.05, (maxY - minY) * 0.5),
        Math.max(0.05, (maxZ - minZ) * 0.5)
      ]
    };
  }

  /**
   * Builds a subdivided 3D sculpted shell surface with real thickness (front skin,
   * back skin, and stitched perimeter walls) from a parametric evaluator:
   * evalFn(u, v) -> [x, y, z, nx, ny, nz]
   */
  function createSculptedPanel(nu, nv, thickness, evalFn, flipWinding) {
    const cols = nu + 1;
    const rows = nv + 1;
    const vertCountPerSide = cols * rows;
    const totalVerts = vertCountPerSide * 2;
    const positions = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);

    for (let j = 0; j <= nv; j++) {
      const v = j / nv;
      for (let i = 0; i <= nu; i++) {
        const u = i / nu;
        const p = evalFn(u, v);
        const idx = j * cols + i;
        const o3 = idx * 3;
        const o2 = idx * 2;
        positions[o3] = p[0];
        positions[o3 + 1] = p[1];
        positions[o3 + 2] = p[2];
        uvs[o2] = u;
        uvs[o2 + 1] = v;

        const nx = p[3] !== undefined ? p[3] : 0;
        const ny = p[4] !== undefined ? p[4] : 1;
        const nz = p[5] !== undefined ? p[5] : 0;
        const bIdx = vertCountPerSide + idx;
        const b3 = bIdx * 3;
        const b2 = bIdx * 2;
        positions[b3] = p[0] - nx * thickness;
        positions[b3 + 1] = p[1] - ny * thickness;
        positions[b3 + 2] = p[2] - nz * thickness;
        uvs[b2] = u;
        uvs[b2 + 1] = v;
      }
    }

    const indices = [];
    function pushTri(a, b, c) {
      if (flipWinding) {
        indices.push(a, c, b);
      } else {
        indices.push(a, b, c);
      }
    }

    // Outer face
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = j * cols + i;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        pushTri(a, c, b);
        pushTri(b, c, d);
      }
    }

    // Inner face (reversed winding)
    for (let j = 0; j < nv; j++) {
      for (let i = 0; i < nu; i++) {
        const a = vertCountPerSide + j * cols + i;
        const b = a + 1;
        const c = a + cols;
        const d = c + 1;
        pushTri(a, b, c);
        pushTri(b, d, c);
      }
    }

    // Stitch 4 perimeter edges for solid sheet-metal thickness
    for (let i = 0; i < nu; i++) {
      const f0 = i;
      const f1 = i + 1;
      const b0 = vertCountPerSide + f0;
      const b1 = vertCountPerSide + f1;
      pushTri(f0, f1, b0);
      pushTri(f1, b1, b0);

      const tf0 = nv * cols + i;
      const tf1 = tf0 + 1;
      const tb0 = vertCountPerSide + tf0;
      const tb1 = vertCountPerSide + tf1;
      pushTri(tf0, tb0, tf1);
      pushTri(tf1, tb0, tb1);
    }
    for (let j = 0; j < nv; j++) {
      const lf0 = j * cols;
      const lf1 = (j + 1) * cols;
      const lb0 = vertCountPerSide + lf0;
      const lb1 = vertCountPerSide + lf1;
      pushTri(lf0, lb0, lf1);
      pushTri(lf1, lb0, lb1);

      const rf0 = j * cols + nu;
      const rf1 = (j + 1) * cols + nu;
      const rb0 = vertCountPerSide + rf0;
      const rb1 = vertCountPerSide + rf1;
      pushTri(rf0, rf1, rb0);
      pushTri(rf1, rb1, rb0);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    const outerIdxCount = nu * nv * 6;
    const innerIdxCount = nu * nv * 6;
    geo.userData.vertCountPerSide = vertCountPerSide;
    geo.userData.outerIdxCount = outerIdxCount;
    geo.userData.innerIdxCount = innerIdxCount;
    geo.userData.totalIdxCount = indices.length;
    return centerGeometry(geo);
  }

  /**
   * Builds a sculpted wheel-arch fender or rear quarter panel with genuine
   * semicircular wheel cutout and flared lip.
   * side: -1 (left) or +1 (right)
   */
  function createWheelArchPanel(cfg) {
    const side = cfg.side;
    const zStart = cfg.zStart;
    const zEnd = cfg.zEnd;
    const yBot = cfg.yBot;
    const yTopFront = cfg.yTopFront;
    const yTopRear = cfg.yTopRear;
    const archZ = cfg.archZ;
    const archY = cfg.archY;
    const archR = cfg.archR;
    const halfW = cfg.halfW;
    const flare = cfg.flare || 0.045;
    const topTuck = cfg.topTuck || 0.09;
    const nu = cfg.nu || 12;
    const nv = cfg.nv || 5;

    // Outer face uses pushTri(a, c, b) => normal = dv x du = (+Y) x (+Z) = +X when flipWinding = false.
    // For side = +1 (right, outward +X), flipWinding = false; for side = -1 (left, outward -X), flipWinding = true.
    return createSculptedPanel(nu, nv, 0.035, function (u, v) {
      const z = lerp(zStart, zEnd, u);
      const dz = z - archZ;
      const absDz = Math.abs(dz);
      let yLow = yBot;
      let archLip = 0;
      if (absDz < archR) {
        const arcH = Math.sqrt(Math.max(0, archR * archR - dz * dz));
        yLow = Math.max(yBot, archY + arcH);
        archLip = 1.0 - (absDz / archR) * 0.25;
      } else if (absDz < archR + 0.14) {
        const t = 1.0 - (absDz - archR) / 0.14;
        archLip = t * t * 0.65;
      }

      const yHigh = lerp(yTopFront, yTopRear, u);
      const y = lerp(yLow, Math.max(yLow + 0.06, yHigh), v);

      // Sculpted body swell + flared wheel-arch bulge + inward top shoulder tuck
      const swell = Math.sin(v * Math.PI) * 0.032;
      const archFlare = archLip * Math.pow(1.0 - v, 1.35) * flare;
      const upperTuck = Math.pow(v, 2.2) * topTuck;
      // Subtle end taper at very front/rear nose
      const endTaper = cfg.taperFront ? Math.pow(1.0 - u, 2.5) * cfg.taperFront :
        (cfg.taperRear ? Math.pow(u, 2.5) * cfg.taperRear : 0);

      const xMag = halfW + swell + archFlare - upperTuck - endTaper;
      return [side * xMag, y, z, side, 0.15, 0];
    }, side < 0);
  }

  /**
   * Builds a 3D helical coil spring using CatmullRomCurve3 + TubeGeometry.
   */
  function createHelixSpringGeometry(radius, height, turns, tubeRadius) {
    const pts = [];
    const samples = turns * 10;
    for (let i = 0; i <= samples; i++) {
      const t = i / samples;
      const ang = t * turns * Math.PI * 2;
      pts.push(new THREE.Vector3(
        Math.cos(ang) * radius,
        (t - 0.5) * height,
        Math.sin(ang) * radius
      ));
    }
    const curve = new THREE.CatmullRomCurve3(pts);
    return new THREE.TubeGeometry(curve, samples, tubeRadius, 6, false);
  }

  /**
   * Builds a sculpted tire using LatheGeometry (axle aligned with X axis).
   */
  function createSculptedTireGeometry(radius, width) {
    const hw = width * 0.5;
    const rimR = radius * 0.58;
    const midR = radius * 0.86;
    const pts = [
      new THREE.Vector2(rimR, -hw * 0.82),
      new THREE.Vector2(midR, -hw * 1.02),
      new THREE.Vector2(radius * 0.97, -hw * 0.92),
      new THREE.Vector2(radius, -hw * 0.68),
      new THREE.Vector2(radius, hw * 0.68),
      new THREE.Vector2(radius * 0.97, hw * 0.92),
      new THREE.Vector2(midR, hw * 1.02),
      new THREE.Vector2(rimR, hw * 0.82)
    ];
    const geo = new THREE.LatheGeometry(pts, 16);
    geo.rotateZ(Math.PI * 0.5);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds a sculpted deep-dish rim barrel using LatheGeometry (axle along X).
   */
  function createDeepDishRimGeometry(radius, width) {
    const hw = width * 0.44;
    const rimR = radius * 0.60;
    const dishR = radius * 0.51;
    const hubR = radius * 0.22;
    const pts = [
      new THREE.Vector2(rimR, -hw),
      new THREE.Vector2(rimR * 0.96, -hw * 0.72),
      new THREE.Vector2(dishR, -hw * 0.22),
      new THREE.Vector2(hubR, -hw * 0.12),
      new THREE.Vector2(hubR, hw * 0.18),
      new THREE.Vector2(dishR, hw * 0.48),
      new THREE.Vector2(rimR * 0.96, hw * 0.82),
      new THREE.Vector2(rimR, hw)
    ];
    const geo = new THREE.LatheGeometry(pts, 16);
    geo.rotateZ(Math.PI * 0.5);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Builds a sculpted vented brake rotor using LatheGeometry (axle along X).
   */
  function createBrakeDiscGeometry(radius) {
    const outerR = radius * 0.48;
    const hatR = radius * 0.24;
    const pts = [
      new THREE.Vector2(hatR, -0.022),
      new THREE.Vector2(outerR, -0.016),
      new THREE.Vector2(outerR, 0.016),
      new THREE.Vector2(hatR, 0.022),
      new THREE.Vector2(hatR * 0.6, 0.028),
      new THREE.Vector2(hatR * 0.6, -0.028)
    ];
    const geo = new THREE.LatheGeometry(pts, 14);
    geo.rotateZ(Math.PI * 0.5);
    geo.computeVertexNormals();
    return geo;
  }

  /**
   * Deterministic spatial crinkle hash for authentic metallic sheet-metal folding.
   */
  function crinkleNoise(x, y, z) {
    // Sharp triangular/faceted sheet-metal buckling creases (steel folds, not soft paper waves)
    const tri = (v) => {
      const f = v - Math.floor(v);
      return 1.0 - 4.0 * Math.abs(f - 0.5);
    };
    const foldA = tri(x * 2.15 + z * 1.45);
    const foldB = tri(y * 2.60 - z * 1.90);
    const ridge = Math.abs(tri((x - z) * 3.10)) * 2.0 - 1.0;
    return foldA * 0.50 + foldB * 0.32 + ridge * 0.18;
  }

  /**
   * Builds the full sculpted vehicle visual assembly, internal mechanicals,
   * deformable panels, wheels, suspension articulation, thermal glow, and X-Ray mode.
   */
  let contactShadowTex = null;
  function getContactShadowTex() {
    if (contactShadowTex) return contactShadowTex;
    const c = document.createElement('canvas');
    c.width = 32; c.height = 64;
    const ctx = c.getContext('2d');
    const img = ctx.createImageData(32, 64);
    for (let y = 0; y < 64; y++) {
      for (let x = 0; x < 32; x++) {
        // rounded-rectangle falloff, quantized to 4 steps for the PS1 look
        const dx = Math.max(0, Math.abs(x - 15.5) - 9) / 6.5;
        const dy = Math.max(0, Math.abs(y - 31.5) - 22) / 9.5;
        const d = Math.min(1, hypot2(dx, dy));
        const a = Math.round((1 - d) * 4) / 4;
        img.data[(y * 32 + x) * 4 + 3] = Math.round(a * 255);
      }
    }
    ctx.putImageData(img, 0, 0);
    contactShadowTex = new THREE.CanvasTexture(c);
    contactShadowTex.magFilter = THREE.NearestFilter;
    contactShadowTex.minFilter = THREE.NearestFilter;
    contactShadowTex.generateMipmaps = false;
    return contactShadowTex;
  }

  // D11: Merge multiple static BufferGeometries (position, normal, uv, index) into one combined geometry
  function mergeBufferGeometries(geos) {
    let totalVerts = 0;
    let totalIdx = 0;
    for (let i = 0; i < geos.length; i++) {
      const g = geos[i];
      if (!g) continue;
      const pos = g.getAttribute('position');
      if (!pos) continue;
      totalVerts += pos.count;
      const idx = g.getIndex();
      totalIdx += idx ? idx.count : pos.count;
    }
    const positions = new Float32Array(totalVerts * 3);
    const normals = new Float32Array(totalVerts * 3);
    const uvs = new Float32Array(totalVerts * 2);
    const indices = totalVerts > 65535 ? new Uint32Array(totalIdx) : new Uint16Array(totalIdx);
    let vOff = 0;
    let iOff = 0;
    for (let i = 0; i < geos.length; i++) {
      const g = geos[i];
      if (!g) continue;
      const pos = g.getAttribute('position');
      if (!pos) continue;
      if (!g.getAttribute('normal') && typeof g.computeVertexNormals === 'function') {
        g.computeVertexNormals();
      }
      const norm = g.getAttribute('normal');
      const uv = g.getAttribute('uv');
      const count = pos.count;
      for (let k = 0; k < count; k++) {
        const v3 = (vOff + k) * 3;
        positions[v3] = pos.getX(k);
        positions[v3 + 1] = pos.getY(k);
        positions[v3 + 2] = pos.getZ(k);
        if (norm) {
          normals[v3] = norm.getX(k);
          normals[v3 + 1] = norm.getY(k);
          normals[v3 + 2] = norm.getZ(k);
        } else {
          normals[v3 + 1] = 1;
        }
        if (uv) {
          const v2 = (vOff + k) * 2;
          uvs[v2] = uv.getX(k);
          uvs[v2 + 1] = uv.getY(k);
        }
      }
      const idx = g.getIndex();
      if (idx) {
        for (let k = 0; k < idx.count; k++) {
          indices[iOff++] = idx.getX(k) + vOff;
        }
      } else {
        for (let k = 0; k < count; k++) {
          indices[iOff++] = k + vOff;
        }
      }
      vOff += count;
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    merged.setIndex(new THREE.BufferAttribute(indices, 1));
    return merged;
  }

  // C11: Shared static BufferGeometry cache per vehicle spec (reused across player/traffic/AI spawns)
  const STATIC_GEO_CACHE = new Map();
  function getCachedStaticGeometry(specId, partKey, factoryFn) {
    const cacheKey = (specId || 'sedan90') + '|' + partKey;
    let geo = STATIC_GEO_CACHE.get(cacheKey);
    if (!geo) {
      geo = factoryFn();
      if (geo) {
        geo.userData = geo.userData || {};
        geo.userData._sharedCached = true;
        geo.userData.shared = true;
      }
      STATIC_GEO_CACHE.set(cacheKey, geo);
    }
    return geo;
  }

  // R7: far-distance vehicle LOD. Beyond ~45 m a car is drawn as two baked meshes
  // (body + wheels) sharing one vertex-coloured PSX material instead of ~40 draws.
  let _farProxyMat = null;
  function getFarProxyMaterial(makeMat) {
    if (!_farProxyMat) {
      _farProxyMat = makeMat({ color: 0xffffff, vertexColors: true });
      _farProxyMat.userData = Object.assign({}, _farProxyMat.userData, { shared: true, skipThermal: true });
    }
    return _farProxyMat;
  }
  // At most one bake per ~frame across every vehicle, so a wave of cars crossing
  // the threshold never spikes a single frame.
  let _farBakeStamp = -1e9;
  function takeFarBakeSlot() {
    const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
    if (now - _farBakeStamp < 12) return false;
    _farBakeStamp = now;
    return true;
  }
  const _farTmpM = new THREE.Matrix4();
  const _farTmpInv = new THREE.Matrix4();
  const _farTmpV = new THREE.Vector3();
  const _farTmpN = new THREE.Vector3();
  const _farTmpNM = new THREE.Matrix3();
  const _farTmpC = new THREE.Color();
  // Average colour of a material's texture (cached on the texture), so the
  // vertex-coloured far proxy keeps the livery's overall tone.
  const _farAvgCanvas = { c: null };
  function farTextureAverage(tex) {
    if (!tex || !tex.image) return null;
    const ud = tex.userData || (tex.userData = {});
    if (ud._farAvg !== undefined) return ud._farAvg;
    ud._farAvg = null;
    try {
      const img = tex.image;
      let c = _farAvgCanvas.c;
      if (!c && typeof document !== 'undefined' && document.createElement) {
        c = _farAvgCanvas.c = document.createElement('canvas');
        c.width = 8; c.height = 8;
      }
      const ctx = c && c.getContext ? c.getContext('2d') : null;
      if (ctx && (img.width || 0) > 0) {
        ctx.clearRect(0, 0, 8, 8);
        ctx.drawImage(img, 0, 0, 8, 8);
        const px = ctx.getImageData(0, 0, 8, 8).data;
        let r = 0, g = 0, b = 0;
        for (let i = 0; i < 256; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
        ud._farAvg = new THREE.Color(r / (64 * 255), g / (64 * 255), b / (64 * 255));
      }
    } catch {
      ud._farAvg = null;
    }
    return ud._farAvg;
  }

  // C14: Shared invisible shadow-caster material (writes depth in CSM shadow pass, 0 writes in main color/depth pass)
  let _shadowProxyMat = null;
  function getShadowProxyMaterial() {
    if (!_shadowProxyMat) {
      _shadowProxyMat = new THREE.MeshBasicMaterial({
        colorWrite: false,
        depthWrite: false
      });
      _shadowProxyMat.userData = {
        shared: true,
        isShadowProxy: true,
        skipThermal: true
      };
    }
    return _shadowProxyMat;
  }

  // E16: Shared 1x1 white DataTexture so unmapped Phong/Lambert makePSX materials share WebGL programs with mapped variants (-2 programs)
  let _white1x1Tex = null;
  function getWhite1x1Tex() {
    if (_white1x1Tex) return _white1x1Tex;
    if (typeof THREE.DataTexture !== 'function') return null;
    const data = new Uint8Array([255, 255, 255, 255]);
    const tex = new THREE.DataTexture(data, 1, 1, THREE.RGBAFormat);
    tex.needsUpdate = true;
    tex.userData = { shared: true };
    _white1x1Tex = tex;
    return tex;
  }

  function makeContactShadow(spec, root, specId) {
    const geo = getCachedStaticGeometry(specId || 'sedan90', 'contactShadow', function () {
      const g = new THREE.PlaneGeometry(spec.halfWidth * 2.9, spec.halfLength * 2.5);
      g.rotateX(-Math.PI / 2);
      return g;
    });
    const mat = new THREE.MeshBasicMaterial({
      map: getContactShadowTex(), color: 0x000000, transparent: true, opacity: 0.7,
      depthWrite: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -8,
    });
    const shadow = new THREE.Mesh(geo, mat);
    shadow.name = 'contactShadow';
    shadow.renderOrder = 1;
    // follows the vehicle in and out of the scene; VehicleSim places it on the ground each frame
    root.addEventListener('added', function () { if (root.parent) root.parent.add(shadow); });
    root.addEventListener('removed', function () {
      if (shadow.parent) shadow.parent.remove(shadow);
      if (!(geo.userData && (geo.userData._sharedCached || geo.userData.shared))) {
        geo.dispose();
      }
      mat.dispose();
    });
    return shadow;
  }

  function buildVehicleVisuals(specKey, texFactory, opts) {
    const spec = VEHICLE_SPECS[specKey] || VEHICLE_SPECS.sedan90;
    const cacheSpecId = specKey || 'sedan90';
    function cachedGeo(partKey, factoryFn) {
      return getCachedStaticGeometry(cacheSpecId, partKey, factoryFn);
    }
    // E11: Merge static, non-deforming, same-material sub-part BufferGeometries with exact local transforms and deterministic caching
    function addMergedStatic(parent, cacheKey, material, buildPartsFn, meshOpts) {
      const geo = cachedGeo(cacheKey, function () {
        const rawParts = buildPartsFn();
        const transformed = [];
        const tmpMat = new THREE.Matrix4();
        const tmpPos = new THREE.Vector3();
        const tmpQuat = new THREE.Quaternion();
        const tmpEuler = new THREE.Euler();
        const tmpScale = new THREE.Vector3();
        for (let i = 0; i < rawParts.length; i++) {
          const item = rawParts[i];
          if (!item) continue;
          const srcGeo = item.isBufferGeometry ? item : item.geo;
          if (!srcGeo) continue;
          const hasTransform = !item.isBufferGeometry && Boolean(item.pos || item.rot || item.scale);
          let g = srcGeo;
          let owned = !(srcGeo.userData && (srcGeo.userData._sharedCached || srcGeo.userData.shared));
          if (hasTransform) {
            g = srcGeo.clone();
            if (owned && typeof srcGeo.dispose === 'function') srcGeo.dispose();
            owned = true;
            if (!g.getAttribute('normal') && typeof g.computeVertexNormals === 'function') {
              g.computeVertexNormals();
            }
            if (item.pos) tmpPos.set(item.pos[0], item.pos[1], item.pos[2]);
            else tmpPos.set(0, 0, 0);
            if (item.rot) {
              tmpEuler.set(item.rot[0] || 0, item.rot[1] || 0, item.rot[2] || 0, item.rotOrder || 'XYZ');
              tmpQuat.setFromEuler(tmpEuler);
            } else {
              tmpQuat.identity();
            }
            if (item.scale) tmpScale.set(item.scale[0], item.scale[1], item.scale[2]);
            else tmpScale.set(1, 1, 1);
            tmpMat.compose(tmpPos, tmpQuat, tmpScale);
            g.applyMatrix4(tmpMat);
            if (tmpMat.determinant() < 0) {
              const idx = g.getIndex();
              if (idx) {
                const arr = idx.array;
                for (let k = 0; k + 2 < arr.length; k += 3) {
                  const t = arr[k + 1];
                  arr[k + 1] = arr[k + 2];
                  arr[k + 2] = t;
                }
                idx.needsUpdate = true;
              } else {
                const posAttr = g.getAttribute('position');
                const normAttr = g.getAttribute('normal');
                const uvAttr = g.getAttribute('uv');
                for (let k = 0; k + 2 < posAttr.count; k += 3) {
                  const ax = posAttr.getX(k + 1), ay = posAttr.getY(k + 1), az = posAttr.getZ(k + 1);
                  posAttr.setXYZ(k + 1, posAttr.getX(k + 2), posAttr.getY(k + 2), posAttr.getZ(k + 2));
                  posAttr.setXYZ(k + 2, ax, ay, az);
                  if (normAttr) {
                    const nx = normAttr.getX(k + 1), ny = normAttr.getY(k + 1), nz = normAttr.getZ(k + 1);
                    normAttr.setXYZ(k + 1, normAttr.getX(k + 2), normAttr.getY(k + 2), normAttr.getZ(k + 2));
                    normAttr.setXYZ(k + 2, nx, ny, nz);
                  }
                  if (uvAttr) {
                    const ux = uvAttr.getX(k + 1), uy = uvAttr.getY(k + 1);
                    uvAttr.setXY(k + 1, uvAttr.getX(k + 2), uvAttr.getY(k + 2));
                    uvAttr.setXY(k + 2, ux, uy);
                  }
                }
                posAttr.needsUpdate = true;
                if (normAttr) normAttr.needsUpdate = true;
                if (uvAttr) uvAttr.needsUpdate = true;
              }
            }
          }
          transformed.push({ g: g, owned: owned });
        }
        const merged = mergeBufferGeometries(transformed.map(function (t) { return t.g; }));
        for (let i = 0; i < transformed.length; i++) {
          if (transformed[i].owned && transformed[i].g && typeof transformed[i].g.dispose === 'function') {
            transformed[i].g.dispose();
          }
        }
        return merged;
      });
      const mesh = new THREE.Mesh(geo, material);
      if (meshOpts) {
        if (meshOpts.name) mesh.name = meshOpts.name;
        if (meshOpts.pos) mesh.position.set(meshOpts.pos[0], meshOpts.pos[1], meshOpts.pos[2]);
        if (meshOpts.rot) mesh.rotation.set(meshOpts.rot[0] || 0, meshOpts.rot[1] || 0, meshOpts.rot[2] || 0, meshOpts.rotOrder || 'XYZ');
        if (meshOpts.scale) mesh.scale.set(meshOpts.scale[0], meshOpts.scale[1], meshOpts.scale[2]);
        if (meshOpts.castShadow !== undefined) mesh.castShadow = meshOpts.castShadow;
        if (meshOpts.receiveShadow !== undefined) mesh.receiveShadow = meshOpts.receiveShadow;
        if (meshOpts.userData) Object.assign(mesh.userData, meshOpts.userData);
      }
      if (parent) parent.add(mesh);
      return mesh;
    }
    const isCoupe = specKey === 'coupeGT';
    const tf = texFactory || {};
    const options = opts || {};
    const isTraffic = Boolean(options && options.isTraffic);
    const rawMakePSX = getPSXMaterialMaker();
    const whiteMap = getWhite1x1Tex();
    function makePSX(matOpts) {
      const o = matOpts || {};
      if (whiteMap && !o.map) {
        return rawMakePSX(Object.assign({}, o, { map: whiteMap }));
      }
      return rawMakePSX(o);
    }

    // Paint & livery override resolution
    let bodyColor = spec.bodyColor;
    let trimColor = spec.trimColor;
    let bodyTex = tf.metalBody || null;
    if (options.paintOverride !== undefined && options.paintOverride !== null) {
      if (typeof options.paintOverride === 'number') {
        bodyColor = options.paintOverride;
      } else if (options.paintOverride === 'crashTest') {
        bodyColor = 0xffffff;
        bodyTex = makeCrashTestTexture() || tf.hazard || tf.metalBody || null;
      } else if (typeof options.paintOverride === 'object') {
        if (options.paintOverride.crashTestLivery) {
          bodyColor = options.paintOverride.bodyColor !== undefined ? options.paintOverride.bodyColor : 0xffffff;
          bodyTex = makeCrashTestTexture() || tf.hazard || tf.metalBody || null;
        } else if (options.paintOverride.bodyColor !== undefined) {
          bodyColor = options.paintOverride.bodyColor;
        }
        if (options.paintOverride.trimColor !== undefined) {
          trimColor = options.paintOverride.trimColor;
        }
      }
    }

    // Dimensions & layout stations (-Z forward, +Z rear)
    const hw = spec.halfWidth;
    const hh = spec.halfHeight;
    const hl = spec.halfLength;
    const zFront = -spec.wheelbase * 0.5;
    const zRear = spec.wheelbase * 0.5;
    const xTrack = spec.trackWidth * 0.5;
    const yHub = -hh + spec.wheelRadius;
    const archR = spec.wheelRadius + 0.085;

    const isTruck = specKey === 'truckT65';
    const isPickup = specKey === 'pickup4x4';
    const isRally = specKey === 'rally96';

    const st = spec.bodyStations || {};
    const ySill = st.ySill !== undefined ? st.ySill : (isTruck ? -0.48 : (isPickup ? -0.34 : (isCoupe ? -0.37 : -0.43)));
    const yBelt = st.yBelt !== undefined ? st.yBelt : (isTruck ? 0.24 : (isPickup ? 0.26 : (isCoupe ? 0.14 : 0.19)));
    const yHoodFront = st.yHoodFront !== undefined ? st.yHoodFront : (isTruck ? 0.20 : (isPickup ? 0.18 : (isCoupe ? 0.10 : (isRally ? 0.09 : 0.06))));
    const yRoof = st.yRoof !== undefined ? st.yRoof : (isTruck ? 1.04 : (isPickup ? 0.84 : (isCoupe ? 0.58 : (isRally ? 0.64 : 0.66))));
    const zNose = -hl + 0.12;
    const zCowl = st.zCowl !== undefined ? st.zCowl : (isTruck ? (-hl + 0.36) : (isPickup ? -0.78 : (isCoupe ? -0.46 : (isRally ? -0.58 : -0.62))));
    const zRoofFront = st.zRoofFront !== undefined ? st.zRoofFront : (isTruck ? (-hl + 0.54) : (isPickup ? -0.34 : (isCoupe ? 0.04 : -0.16)));
    const zBPillar = st.zBPillar !== undefined ? st.zBPillar : (isTruck ? (-hl + 1.24) : (isPickup ? 0.20 : (isCoupe ? 0.52 : 0.24)));
    const zRoofRear = st.zRoofRear !== undefined ? st.zRoofRear : (isTruck ? (-hl + 1.94) : (isPickup ? 0.58 : (isCoupe ? 1.06 : 0.88)));
    const zTrunkFront = st.zTrunkFront !== undefined ? st.zTrunkFront : (isTruck ? (-hl + 2.02) : (isPickup ? 0.66 : (isCoupe ? 1.48 : 1.36)));
    const zTail = hl - 0.12;

    const root = new THREE.Group();
    root.name = 'vehicle_' + (specKey || 'sedan90');
    const chassisGroup = new THREE.Group();
    chassisGroup.name = 'chassisGroup';
    root.add(chassisGroup);

    // Track exterior materials & wireframe overlays for X-Ray mode
    const exteriorMaterialRecords = [];
    const xrayWireframes = [];
    function trackExteriorMat(mat, isGlass) {
      exteriorMaterialRecords.push({
        mat: mat,
        isGlass: Boolean(isGlass),
        origTransparent: Boolean(mat.transparent),
        origOpacity: mat.opacity !== undefined ? mat.opacity : 1.0,
        origDepthWrite: mat.depthWrite !== undefined ? mat.depthWrite : true
      });
      return mat;
    }

    function addXRayWireframe(parentMesh) {
      const wireMat = new THREE.MeshBasicMaterial({
        color: 0xd8ecff, // faint outline only: the system-colored internals carry the X-ray view
        wireframe: true,
        transparent: true,
        opacity: 0.16,
        depthWrite: false
      });
      const wireMesh = new THREE.Mesh(parentMesh.geometry, wireMat);
      wireMesh.visible = false;
      wireMesh.raycast = function () {};
      parentMesh.add(wireMesh);
      xrayWireframes.push(wireMesh);
    }

    // Core Materials
    const bodyMat = trackExteriorMat(makePSX({
      map: bodyTex,
      color: bodyColor,
      usePhong: true,
      shininess: isCoupe ? 72 : 54,
      specular: 0xa2b6ca
    }), false);

    const trimMat = trackExteriorMat(makePSX({
      map: tf.metalBody || null,
      color: trimColor,
      usePhong: true,
      shininess: 22,
      specular: 0x4a525c
    }), false);

    const glassMat = trackExteriorMat(makePSX({
      map: tf.glass || null,
      color: 0x8eb4cc,
      transparent: true,
      opacity: 0.44,
      usePhong: true,
      shininess: 118,
      specular: 0xeef8ff,
      side: THREE.DoubleSide
    }), true);
    const glassExtRec = exteriorMaterialRecords[exteriorMaterialRecords.length - 1];

    const frameMat = makePSX({
      map: tf.rustChassis || null,
      color: 0x5c626a,
      emissive: 0x000000,
      emissiveIntensity: 1.0
    });

    const engineMat = makePSX({
      map: tf.engineMetal || null,
      color: 0x9aa2ab,
      emissive: 0x000000,
      emissiveIntensity: 1.0,
      usePhong: true,
      shininess: 26
    });

    const valveCoverMat = makePSX({
      map: tf.engineMetal || null,
      color: isCoupe ? 0x9c2c24 : (isRally ? 0xc23028 : (isTruck ? 0x4e6678 : 0x7e8792)),
      emissive: 0x000000,
      emissiveIntensity: 1.0,
      usePhong: true,
      shininess: 32
    });

    const radiatorMat = makePSX({
      map: tf.radiatorFin || null,
      color: 0x6e747c,
      emissive: 0x000000,
      emissiveIntensity: 1.0
    });

    const exhaustMat = makePSX({
      map: tf.rustChassis || null,
      color: 0x867e76,
      emissive: 0x000000,
      emissiveIntensity: 1.0,
      usePhong: true,
      shininess: 24
    });

    const rubberMat = makePSX({
      color: 0x1e2024
    });

    const chromeMat = makePSX({
      color: 0xc8d0d8,
      usePhong: true,
      shininess: 64,
      specular: 0xffffff
    });

    const interiorMat = makePSX({
      color: isCoupe ? 0x262428 : 0x363a40
    });

    const seatAccentMat = makePSX({
      color: isCoupe ? 0x7d2622 : 0x48505a
    });

    const springMat = makePSX({
      color: isCoupe ? 0xc83828 : 0x2d6aa4,
      usePhong: true,
      shininess: 30
    });

    const caliperMat = makePSX({
      color: isCoupe ? 0xc62a22 : 0x5c626a,
      usePhong: true,
      shininess: 28
    });

    const tireMat = makePSX({
      map: tf.tireTread || null,
      color: 0x34363a
    });

    const rimMat = makePSX({
      color: spec.wheelColor || (isCoupe ? 0xc2b278 : (isTruck ? 0x9aa2ab : (isPickup ? 0x424850 : 0xb8bec6))),
      usePhong: true,
      shininess: 55,
      specular: 0xe6ecf2
    });

    // =========================================================================
    // 1. INTERNAL MECHANICAL ASSEMBLIES (visible under hood, underbody & X-Ray)
    // =========================================================================
    const internals = {};

    // 1a. H-Profile Ladder Frame, Subframes, Crossmembers & Strut Towers
    const railX = hw * 0.46;
    let frameGroup = null;
    if (!isTraffic) {
    frameGroup = new THREE.Group();
    frameGroup.name = 'internal_frame';
    // E11: Merge all 13 static frameMat sub-parts (2 rails, 4 strut towers, 6 crossmembers, 1 firewall) into 1 mesh
    addMergedStatic(frameGroup, 'frame_merged', frameMat, function () {
      const parts = [];
      const towerPts = [
        new THREE.Vector2(0.14, 0),
        new THREE.Vector2(0.11, 0.24),
        new THREE.Vector2(0.08, 0.34),
        new THREE.Vector2(0.02, 0.35)
      ];
      const towerGeo = cachedGeo('frame_strutTower', function () {
        return new THREE.LatheGeometry(towerPts, 10);
      });
      for (let s = -1; s <= 1; s += 2) {
        const railCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(s * railX, ySill + 0.14, zNose + 0.10),
          new THREE.Vector3(s * railX, ySill + 0.18, zFront),
          new THREE.Vector3(s * railX, ySill + 0.05, zCowl + 0.15),
          new THREE.Vector3(s * railX, ySill + 0.05, zRear - 0.35),
          new THREE.Vector3(s * railX, ySill + 0.16, zRear),
          new THREE.Vector3(s * railX, ySill + 0.14, zTail - 0.10)
        ]);
        parts.push(new THREE.TubeGeometry(railCurve, 18, 0.048, 6, false));
        parts.push({ geo: towerGeo, pos: [s * (railX + 0.12), ySill + 0.16, zFront] });
        parts.push({ geo: towerGeo, pos: [s * (railX + 0.10), ySill + 0.15, zRear] });
      }
      const crossZs = [zNose + 0.10, zFront, zCowl, 0.35, zRear, zTail - 0.10];
      for (let i = 0; i < crossZs.length; i++) {
        const cz = crossZs[i];
        const cy = (i === 2 || i === 3) ? ySill + 0.05 : ySill + 0.15;
        const span = (i === 0 || i === crossZs.length - 1) ? hw * 0.72 : railX;
        const beamCurve = new THREE.LineCurve3(
          new THREE.Vector3(-span, cy, cz),
          new THREE.Vector3(span, cy, cz)
        );
        parts.push(new THREE.TubeGeometry(beamCurve, 4, i === 0 ? 0.042 : 0.032, 6, false));
      }
      const fwShape = new THREE.Shape();
      fwShape.moveTo(-hw * 0.78, ySill + 0.06);
      fwShape.lineTo(hw * 0.78, ySill + 0.06);
      fwShape.lineTo(hw * 0.72, yBelt - 0.02);
      fwShape.lineTo(-hw * 0.72, yBelt - 0.02);
      fwShape.closePath();
      parts.push({ geo: new THREE.ExtrudeGeometry(fwShape, { depth: 0.04, bevelEnabled: false }), pos: [0, 0, zCowl - 0.02] });
      return parts;
    });

    chassisGroup.add(frameGroup);
    internals.frame = frameGroup;
    }

    // 1b. Engine Block (cast ribbed block + oil pan + intake manifold + headers)
    const engineZ = zFront + 0.12;
    const engineY = ySill + 0.24;
    const blkW = isCoupe ? 0.24 : 0.18;
    let engineGroup = null;
    if (!isTraffic) {
    engineGroup = new THREE.Group();
    engineGroup.name = 'internal_engineBlock';
    engineGroup.position.set(0, engineY, engineZ);

    // E11: Merge engineMat sub-parts (block, transmission, 4-6 intake runners, plenum: 7-9 -> 1)
    addMergedStatic(engineGroup, 'eng_engineMat_merged', engineMat, function () {
      const parts = [];
      const blkShape = new THREE.Shape();
      blkShape.moveTo(-blkW * 0.8, -0.14);
      blkShape.lineTo(blkW * 0.8, -0.14);
      blkShape.lineTo(blkW, 0.0);
      blkShape.lineTo(blkW * 0.92, 0.18);
      blkShape.lineTo(-blkW * 0.92, 0.18);
      blkShape.lineTo(-blkW, 0.0);
      blkShape.closePath();
      const blkG = new THREE.ExtrudeGeometry(blkShape, {
        depth: 0.56,
        bevelEnabled: true,
        bevelThickness: 0.02,
        bevelSize: 0.015,
        bevelSegments: 2
      });
      blkG.translate(0, 0, -0.28);
      parts.push(blkG);

      const transPts = [
        new THREE.Vector2(0.18, 0),
        new THREE.Vector2(0.15, 0.16),
        new THREE.Vector2(0.10, 0.44),
        new THREE.Vector2(0.06, 0.62)
      ];
      const transG = new THREE.LatheGeometry(transPts, 10);
      transG.rotateX(Math.PI * 0.5);
      parts.push({ geo: transG, pos: [0, -0.04, 0.26] });

      const runnerCount = (isCoupe || isTruck || isPickup) ? 6 : 4;
      for (let r = 0; r < runnerCount; r++) {
        const rz = lerp(-0.20, 0.20, r / (runnerCount - 1));
        const runnerCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-blkW * 0.75, 0.16, rz),
          new THREE.Vector3(-blkW - 0.10, 0.22, rz),
          new THREE.Vector3(-blkW - 0.12, 0.10, rz)
        ]);
        parts.push(new THREE.TubeGeometry(runnerCurve, 8, 0.022, 6, false));
      }

      const plenumCurve = new THREE.LineCurve3(
        new THREE.Vector3(-blkW - 0.12, 0.09, -0.23),
        new THREE.Vector3(-blkW - 0.12, 0.09, 0.23)
      );
      parts.push(new THREE.TubeGeometry(plenumCurve, 6, 0.048, 8, false));
      return parts;
    });

    // Ribbed oil pan underneath
    const panGeo = cachedGeo('eng_pan', function () {
      const panShape = new THREE.Shape();
      panShape.moveTo(-blkW * 0.65, -0.22);
      panShape.lineTo(blkW * 0.65, -0.22);
      panShape.lineTo(blkW * 0.78, -0.13);
      panShape.lineTo(-blkW * 0.78, -0.13);
      panShape.closePath();
      const g = new THREE.ExtrudeGeometry(panShape, { depth: 0.48, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.01, bevelSegments: 1 });
      g.translate(0, 0, -0.24);
      return g;
    });
    engineGroup.add(new THREE.Mesh(panGeo, frameMat));

    // E11: Merge 4 exhaust header runners on +X side (4 -> 1)
    addMergedStatic(engineGroup, 'eng_headers_merged', exhaustMat, function () {
      const parts = [];
      for (let r = 0; r < 4; r++) {
        const rz = lerp(-0.18, 0.18, r / 3);
        const hdrCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(blkW * 0.85, 0.12, rz),
          new THREE.Vector3(blkW + 0.12, 0.06, rz + 0.04),
          new THREE.Vector3(blkW + 0.08, -0.14, 0.24)
        ]);
        parts.push(new THREE.TubeGeometry(hdrCurve, 8, 0.022, 6, false));
      }
      return parts;
    });

    if (isRally) {
      // E11: Merge turbocharger compressor snail + intercooler charge pipe + FMIC (3 -> 1)
      addMergedStatic(engineGroup, 'eng_rallyChrome_merged', chromeMat, function () {
        const chargePipe = new THREE.CatmullRomCurve3([
          new THREE.Vector3(blkW + 0.14, 0.11, -0.18),
          new THREE.Vector3(blkW + 0.18, 0.04, -0.44),
          new THREE.Vector3(0.0, -0.06, -0.56)
        ]);
        return [
          { geo: new THREE.TorusGeometry(0.068, 0.032, 7, 12), pos: [blkW + 0.14, 0.08, -0.14], rot: [0, Math.PI * 0.5, 0] },
          new THREE.TubeGeometry(chargePipe, 8, 0.026, 6, false),
          { geo: new THREE.BoxGeometry(hw * 0.82, 0.17, 0.06), pos: [0, -0.08, (zNose + 0.14) - engineZ] }
        ];
      });
    }

    if (isTruck) {
      // E11: Merge twin vertical chrome exhaust stacks (2 -> 1) and heat shield sleeves (2 -> 1)
      addMergedStatic(chassisGroup, 'truck_stacks_merged', chromeMat, function () {
        const parts = [];
        for (let s = -1; s <= 1; s += 2) {
          const stackCurve = new THREE.CatmullRomCurve3([
            new THREE.Vector3(s * (hw * 0.86), ySill + 0.18, zRoofRear + 0.06),
            new THREE.Vector3(s * (hw * 0.90), yBelt + 0.25, zRoofRear + 0.10),
            new THREE.Vector3(s * (hw * 0.90), yRoof + 0.22, zRoofRear + 0.10),
            new THREE.Vector3(s * (hw * 0.94), yRoof + 0.34, zRoofRear + 0.16)
          ]);
          parts.push(new THREE.TubeGeometry(stackCurve, 12, 0.046, 8, false));
        }
        return parts;
      });
      addMergedStatic(chassisGroup, 'truck_shields_merged', trimMat, function () {
        const parts = [];
        for (let s = -1; s <= 1; s += 2) {
          const shieldCurve = new THREE.LineCurve3(
            new THREE.Vector3(s * (hw * 0.90), yBelt + 0.10, zRoofRear + 0.10),
            new THREE.Vector3(s * (hw * 0.90), yRoof - 0.08, zRoofRear + 0.10)
          );
          parts.push(new THREE.TubeGeometry(shieldCurve, 4, 0.062, 8, false));
        }
        return parts;
      });
    }

    chassisGroup.add(engineGroup);
    internals.engineBlock = engineGroup;
    }

    // 1c. Cylinder Head / Ribbed Valve Cover + Oil Cap (E12: guarded with !isTraffic)
    let headGroup = null;
    let pulleyGroup = null;
    let oilCapGeo = null;
    if (!isTraffic) {
    headGroup = new THREE.Group();
    headGroup.name = 'internal_cylinderHead';
    headGroup.position.set(0, engineY + 0.20, engineZ);

    const vcGeo = cachedGeo('eng_valveCover', function () {
      const vcShape = new THREE.Shape();
      const vcW = isCoupe ? 0.23 : 0.16;
      vcShape.moveTo(-vcW, 0);
      vcShape.lineTo(vcW, 0);
      vcShape.lineTo(vcW * 0.86, 0.09);
      vcShape.lineTo(-vcW * 0.86, 0.09);
      vcShape.closePath();
      const g = new THREE.ExtrudeGeometry(vcShape, {
        depth: 0.52,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.012,
        bevelSegments: 2
      });
      g.translate(0, 0, -0.26);
      return g;
    });
    headGroup.add(new THREE.Mesh(vcGeo, valveCoverMat));

    // Oil filler cap (LatheGeometry)
    oilCapGeo = cachedGeo('eng_oilCap', function () {
      const capPts = [
        new THREE.Vector2(0.036, 0),
        new THREE.Vector2(0.042, 0.012),
        new THREE.Vector2(0.040, 0.032),
        new THREE.Vector2(0.0, 0.034)
      ];
      return new THREE.LatheGeometry(capPts, 10);
    });
    const oilCap = new THREE.Mesh(oilCapGeo, rubberMat);
    oilCap.position.set(0, 0.09, -0.14);
    headGroup.add(oilCap);

    chassisGroup.add(headGroup);
    internals.cylinderHead = headGroup;

    // 1d. Spinning Crankshaft Pulley & Serpentine Belt Assembly (E12: guarded with !isTraffic)
    pulleyGroup = new THREE.Group();
    pulleyGroup.name = 'internal_pulley';
    pulleyGroup.position.set(0, engineY + 0.02, engineZ - 0.32);

    const pulleyGeo = cachedGeo('eng_pulley', function () {
      const pulleyPts = [
        new THREE.Vector2(0.085, -0.025),
        new THREE.Vector2(0.072, -0.010),
        new THREE.Vector2(0.072, 0.010),
        new THREE.Vector2(0.085, 0.025),
        new THREE.Vector2(0.024, 0.025),
        new THREE.Vector2(0.024, -0.025)
      ];
      const g = new THREE.LatheGeometry(pulleyPts, 14);
      g.rotateX(Math.PI * 0.5);
      return g;
    });
    pulleyGroup.add(new THREE.Mesh(pulleyGeo, chromeMat));

    // Crossbar spokes on pulley merged into 1 mesh (2 -> 1)
    addMergedStatic(pulleyGroup, 'eng_pulleySpokes_merged', rubberMat, function () {
      return [
        new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(-0.07, 0, -0.02), new THREE.Vector3(0.07, 0, -0.02)), 2, 0.012, 5, false),
        new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, -0.07, -0.02), new THREE.Vector3(0, 0.07, -0.02)), 2, 0.012, 5, false)
      ];
    });

    // Static alternator pulley + serpentine belt loop mounted on engineGroup
    const beltGeo = cachedGeo('eng_belt', function () {
      const beltCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, -0.055, -0.32),
        new THREE.Vector3(0.14, 0.06, -0.32),
        new THREE.Vector3(0.0, 0.16, -0.32),
        new THREE.Vector3(-0.13, 0.05, -0.32)
      ], true);
      return new THREE.TubeGeometry(beltCurve, 18, 0.012, 5, true);
    });
    if (engineGroup) engineGroup.add(new THREE.Mesh(beltGeo, rubberMat));

    chassisGroup.add(pulleyGroup);
    internals.pulley = pulleyGroup;
    }

    // 1e. Radiator Core, End-Tanks, Coolant Hoses & Shroud
    const radRestPos = new THREE.Vector3(0, ySill + 0.30, zNose + 0.24);
    let radiatorGroup = null;
    let fanGroup = null;
    if (!isTraffic) {
    radiatorGroup = new THREE.Group();
    radiatorGroup.name = 'internal_radiator';
    radiatorGroup.position.copy(radRestPos);

    const radW = hw * 0.56;
    const radH = isCoupe ? 0.32 : 0.36;
    const radGeo = cachedGeo('rad_core', function () {
      const radShape = new THREE.Shape();
      radShape.moveTo(-radW, -radH * 0.5);
      radShape.lineTo(radW, -radH * 0.5);
      radShape.lineTo(radW, radH * 0.5);
      radShape.lineTo(-radW, radH * 0.5);
      radShape.closePath();
      const g = new THREE.ExtrudeGeometry(radShape, {
        depth: 0.06,
        bevelEnabled: true,
        bevelThickness: 0.012,
        bevelSize: 0.01,
        bevelSegments: 1
      });
      g.translate(0, 0, -0.03);
      return g;
    });
    radiatorGroup.add(new THREE.Mesh(radGeo, radiatorMat));

    // Upper & lower coolant hoses merged (2 -> 1)
    const hoseZSpan = (engineZ - 0.26) - radRestPos.z;
    addMergedStatic(radiatorGroup, 'rad_hoses_merged', rubberMat, function () {
      const upperHose = new THREE.CatmullRomCurve3([
        new THREE.Vector3(-radW * 0.55, radH * 0.38, 0.03),
        new THREE.Vector3(-radW * 0.38, radH * 0.44, hoseZSpan * 0.5),
        new THREE.Vector3(-0.08, 0.12, hoseZSpan)
      ]);
      const lowerHose = new THREE.CatmullRomCurve3([
        new THREE.Vector3(radW * 0.55, -radH * 0.35, 0.03),
        new THREE.Vector3(radW * 0.36, -radH * 0.30, hoseZSpan * 0.5),
        new THREE.Vector3(0.10, -0.10, hoseZSpan)
      ]);
      return [
        new THREE.TubeGeometry(upperHose, 10, 0.024, 6, false),
        new THREE.TubeGeometry(lowerHose, 10, 0.024, 6, false)
      ];
    });

    // Radiator pressure cap
    const radCap = new THREE.Mesh(oilCapGeo, chromeMat);
    radCap.position.set(radW * 0.65, radH * 0.5 + 0.005, 0);
    radiatorGroup.add(radCap);

    chassisGroup.add(radiatorGroup);
    internals.radiator = radiatorGroup;

    // 1f. Multi-Blade Radiator Cooling Fan (E11: merge hub + 6 blades: 7 -> 1)
    fanGroup = new THREE.Group();
    fanGroup.name = 'internal_fan';
    fanGroup.position.set(0, 0, 0.065);
    addMergedStatic(fanGroup, 'rad_fan_merged', rubberMat, function () {
      const fanHubPts = [
        new THREE.Vector2(0.042, -0.02),
        new THREE.Vector2(0.042, 0.02),
        new THREE.Vector2(0.0, 0.022)
      ];
      const bladeShape = new THREE.Shape();
      bladeShape.moveTo(0.035, -0.018);
      bladeShape.lineTo(0.145, -0.030);
      bladeShape.lineTo(0.150, 0.024);
      bladeShape.lineTo(0.035, 0.016);
      bladeShape.closePath();
      const bladeGeo = cachedGeo('rad_fanBlade', function () {
        return new THREE.ExtrudeGeometry(bladeShape, { depth: 0.008, bevelEnabled: false });
      });
      const parts = [new THREE.LatheGeometry(fanHubPts, 8)];
      for (let b = 0; b < 6; b++) {
        parts.push({ geo: bladeGeo, rot: [0.32, 0, (b / 6) * Math.PI * 2] });
      }
      return parts;
    });
    radiatorGroup.add(fanGroup);
    internals.fan = fanGroup;
    }

    // 1g. Full Exhaust System (header collector -> midpipe -> muffler -> tailpipe)
    const exhaustGroup = new THREE.Group();
    exhaustGroup.name = 'internal_exhaust';
    // E11: Merge exhaust pipe + oval rear muffler (2 -> 1)
    addMergedStatic(exhaustGroup, 'ex_pipeMuffler_merged', exhaustMat, function () {
      const exPipeCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(blkW + 0.08, engineY - 0.14, engineZ + 0.24),
        new THREE.Vector3(0.18, ySill + 0.02, zCowl + 0.15),
        new THREE.Vector3(0.16, ySill + 0.01, 0.45),
        new THREE.Vector3(0.24, ySill + 0.12, zRear),
        new THREE.Vector3(0.38, ySill + 0.05, zTail - 0.38)
      ]);
      const mufShape = new THREE.Shape();
      mufShape.absellipse(0, 0, 0.11, 0.065, 0, Math.PI * 2, false, 0);
      const mufG = new THREE.ExtrudeGeometry(mufShape, { depth: 0.42, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.01, bevelSegments: 1 });
      return [
        new THREE.TubeGeometry(exPipeCurve, 22, 0.028, 6, false),
        { geo: mufG, pos: [0.38, ySill + 0.05, zTail - 0.42] }
      ];
    });

    // Chrome tailpipe tip (dual tips on coupeGT/rally96 merged: 2 -> 1)
    const tipGeo = cachedGeo('ex_tip', function () {
      const tipPts = [
        new THREE.Vector2(0.032, 0),
        new THREE.Vector2(0.038, 0.16),
        new THREE.Vector2(0.032, 0.17)
      ];
      const g = new THREE.LatheGeometry(tipPts, 10);
      g.rotateX(Math.PI * 0.5);
      return g;
    });
    const exhaustTipMat = chromeMat.clone();
    if (isCoupe || isRally) {
      addMergedStatic(exhaustGroup, 'ex_tips_merged', exhaustTipMat, function () {
        return [
          { geo: tipGeo, pos: [0.38, ySill + 0.05, zTail - 0.04] },
          { geo: tipGeo, pos: [0.49, ySill + 0.05, zTail - 0.04] }
        ];
      });
    } else {
      const tip1 = new THREE.Mesh(tipGeo, exhaustTipMat);
      tip1.position.set(0.38, ySill + 0.05, zTail - 0.04);
      exhaustGroup.add(tip1);
    }

    chassisGroup.add(exhaustGroup);
    internals.exhaust = exhaustGroup;
    const exhaustRestPos = exhaustGroup.position.clone();
    const exhaustRestRot = exhaustGroup.rotation.clone();

    // 1h. Ribbed Rear Fuel Tank beneath trunk
    const fuelTankGroup = new THREE.Group();
    fuelTankGroup.name = 'internal_fuelTank';
    const tankGeo = cachedGeo('fuel_tank', function () {
      const tankShape = new THREE.Shape();
      tankShape.moveTo(-0.34, -0.09);
      tankShape.lineTo(0.34, -0.09);
      tankShape.lineTo(0.38, 0.0);
      tankShape.lineTo(0.32, 0.09);
      tankShape.lineTo(-0.32, 0.09);
      tankShape.lineTo(-0.38, 0.0);
      tankShape.closePath();
      const g = new THREE.ExtrudeGeometry(tankShape, {
        depth: 0.44,
        bevelEnabled: true,
        bevelThickness: 0.02,
        bevelSize: 0.02,
        bevelSegments: 2
      });
      g.translate(0, 0, -0.22);
      return g;
    });
    const tankMat = makePSX({ map: tf.rustChassis || null, color: 0x525862 });
    fuelTankGroup.add(new THREE.Mesh(tankGeo, tankMat));
    fuelTankGroup.position.set(-0.08, ySill + 0.14, zRear + 0.36);
    chassisGroup.add(fuelTankGroup);
    internals.fuelTank = fuelTankGroup;

    // 1i. Spinning Driveshaft + Rear Differential Housing
    let driveshaftGroup = null;
    let diffGroup = null;
    if (!isTraffic) {
    driveshaftGroup = new THREE.Group();
    driveshaftGroup.name = 'internal_driveshaft';
    const dsStartZ = engineZ + 0.84;
    const dsEndZ = zRear - 0.12;
    const dsLen = Math.max(0.4, dsEndZ - dsStartZ);
    const dsMidZ = (dsStartZ + dsEndZ) * 0.5;
    driveshaftGroup.position.set(0, ySill + 0.14, dsMidZ);

    const dsGeo = cachedGeo('driveshaft_tube', function () {
      const dsCurve = new THREE.LineCurve3(
        new THREE.Vector3(0, 0, -dsLen * 0.5),
        new THREE.Vector3(0, 0, dsLen * 0.5)
      );
      return new THREE.TubeGeometry(dsCurve, 6, 0.028, 8, false);
    });
    driveshaftGroup.add(new THREE.Mesh(dsGeo, chromeMat));
    // U-joint flange crossbar so driveshaft spin is clearly readable in X-Ray
    const ujGeo = cachedGeo('driveshaft_uj', function () {
      const ujCurve = new THREE.LineCurve3(new THREE.Vector3(-0.055, 0, 0), new THREE.Vector3(0.055, 0, 0));
      return new THREE.TubeGeometry(ujCurve, 2, 0.015, 5, false);
    });
    driveshaftGroup.add(new THREE.Mesh(ujGeo, frameMat));
    chassisGroup.add(driveshaftGroup);
    internals.driveshaft = driveshaftGroup;

    diffGroup = new THREE.Group();
    diffGroup.name = 'internal_diff';
    diffGroup.position.set(0, ySill + 0.14, zRear);
    // E11: Merge differential housing + axle half-shafts (2 -> 1)
    addMergedStatic(diffGroup, 'diff_merged', frameMat, function () {
      const diffPts = [
        new THREE.Vector2(0.02, -0.14),
        new THREE.Vector2(0.12, -0.09),
        new THREE.Vector2(0.135, 0.0),
        new THREE.Vector2(0.11, 0.10),
        new THREE.Vector2(0.02, 0.13)
      ];
      const axleCurve = new THREE.LineCurve3(
        new THREE.Vector3(-xTrack + 0.18, yHub - (ySill + 0.14), 0),
        new THREE.Vector3(xTrack - 0.18, yHub - (ySill + 0.14), 0)
      );
      return [
        new THREE.LatheGeometry(diffPts, 10),
        new THREE.TubeGeometry(axleCurve, 4, 0.026, 6, false)
      ];
    });
    chassisGroup.add(diffGroup);
    internals.diff = diffGroup;
    }

    // 1j. Interior (Dashboard, Steering Wheel, Bucket Seats, Roll Bar on coupeGT)
    const interiorGroup = new THREE.Group();
    interiorGroup.name = 'internal_interior';

    const driverX = -hw * 0.38;
    const steerWheelY = yBelt - 0.02;
    const steerWheelZ = zCowl + 0.50;

    function makeSeatShape() {
      const s = new THREE.Shape();
      s.moveTo(-0.22, 0);
      s.lineTo(0.18, 0);
      s.lineTo(0.24, 0.12);
      s.lineTo(0.26, 0.54);
      s.lineTo(0.20, 0.66);
      s.lineTo(0.12, 0.66);
      s.lineTo(0.10, 0.14);
      s.lineTo(-0.22, 0.10);
      s.closePath();
      return s;
    }

    // E11: Merge static interiorMat parts (dashboard, cowl seal, gauge binnacle, and rear bench on non-coupe: 3-4 -> 1)
    addMergedStatic(interiorGroup, 'int_interiorMat_merged', interiorMat, function () {
      const dashShape = new THREE.Shape();
      dashShape.moveTo(0, 0);
      dashShape.lineTo(0.32, 0);
      dashShape.lineTo(0.30, 0.24);
      dashShape.lineTo(0.14, 0.28);
      dashShape.lineTo(0, 0.20);
      dashShape.closePath();
      const dashG = new THREE.ExtrudeGeometry(dashShape, { depth: hw * 1.48, bevelEnabled: true, bevelThickness: 0.015, bevelSize: 0.012, bevelSegments: 1 });
      dashG.rotateY(Math.PI * 0.5);
      dashG.translate(-hw * 0.74, yBelt - 0.26, zCowl + 0.34);

      const parts = [
        dashG,
        { geo: new THREE.BoxGeometry(hw * 1.62, 0.08, 0.42), pos: [0, yBelt - 0.02, zCowl + 0.14] },
        { geo: new THREE.BoxGeometry(0.36, 0.19, 0.05), pos: [driverX, yBelt + 0.02, zCowl + 0.32], rot: [-0.18, 0, 0] }
      ];
      if (!isCoupe) {
        const benchG = new THREE.ExtrudeGeometry(makeSeatShape(), { depth: hw * 1.38, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.015, bevelSegments: 1 });
        benchG.rotateY(-Math.PI * 0.5);
        benchG.translate(hw * 0.69, ySill + 0.12, zRoofRear - 0.14);
        parts.push(benchG);
      }
      return parts;
    });

    // Steering column + animated 3D wheel assembly (left-hand drive at -X, PROP-048)
    const steerColGeo = cachedGeo('int_steerCol', function () {
      const steerColCurve = new THREE.LineCurve3(
        new THREE.Vector3(driverX, yBelt - 0.12, zCowl + 0.18),
        new THREE.Vector3(driverX, steerWheelY, steerWheelZ)
      );
      return new THREE.TubeGeometry(steerColCurve, 4, 0.022, 6, false);
    });
    interiorGroup.add(new THREE.Mesh(steerColGeo, rubberMat));
    const steerRimGeo = cachedGeo('int_steerRim', function () {
      const steerRimCurve = new THREE.CatmullRomCurve3(
        Array.from({ length: 12 }, function (_, k) {
          const a = (k / 12) * Math.PI * 2;
          return new THREE.Vector3(Math.cos(a) * 0.16, Math.sin(a) * 0.16, 0);
        }),
        true
      );
      return new THREE.TubeGeometry(steerRimCurve, 16, 0.018, 6, true);
    });
    const steerWheel = new THREE.Group();
    steerWheel.name = 'interior_steerWheel';
    steerWheel.position.set(driverX, steerWheelY, steerWheelZ);
    steerWheel.rotation.order = 'XYZ';
    steerWheel.rotation.x = -0.35;
    steerWheel.add(new THREE.Mesh(steerRimGeo, rubberMat));
    // E11: Merge metallic 3-spoke core (spokeH + spokeV: 2 -> 1)
    addMergedStatic(steerWheel, 'int_steerSpokes_merged', chromeMat, function () {
      return [
        { geo: new THREE.BoxGeometry(0.29, 0.022, 0.016), pos: [0, -0.01, -0.005] },
        { geo: new THREE.BoxGeometry(0.024, 0.145, 0.016), pos: [0, -0.08, -0.005] }
      ];
    });
    const hornHub = new THREE.Mesh(cachedGeo('int_hornHub', function () { return new THREE.CylinderGeometry(0.048, 0.052, 0.026, 8); }), interiorMat);
    hornHub.rotation.x = Math.PI * 0.5;
    steerWheel.add(hornHub);
    if (isCoupe || isRally || specKey === 'monster99' || specKey === 'buggy04') {
      const topMarkerMat = makePSX({
        color: isRally ? 0xf2c830 : (isCoupe ? 0xe83828 : 0xffca2c),
        emissive: isRally ? 0x604c08 : 0x481008,
        emissiveIntensity: 0.45
      });
      const topMarker = new THREE.Mesh(cachedGeo('int_topMarker', function () { return new THREE.BoxGeometry(0.022, 0.042, 0.042); }), topMarkerMat);
      topMarker.position.set(0, 0.16, 0);
      steerWheel.add(topMarker);
    }
    interiorGroup.add(steerWheel);
    internals.steerWheel = steerWheel;

    // 3D Instrument Cluster Screen (256x128 dynamic CanvasTexture bound by cockpit_view.js, PROP-048)
    const gaugeClusterMat = new THREE.MeshBasicMaterial({ color: 0x182028 });
    const gaugeClusterMesh = new THREE.Mesh(cachedGeo('int_gaugeCluster', function () { return new THREE.PlaneGeometry(0.32, 0.16); }), gaugeClusterMat);
    gaugeClusterMesh.name = 'interior_gaugeCluster';
    gaugeClusterMesh.position.set(driverX, yBelt + 0.02, zCowl + 0.348);
    gaugeClusterMesh.rotation.x = -0.18;
    interiorGroup.add(gaugeClusterMesh);
    internals.gaugeCluster = gaugeClusterMesh;

    // 3D Interior Rearview Mirror with horizontally mirrored UVs (192x64 RT bound by cockpit_view.js, PROP-049)
    const rearviewGroup = new THREE.Group();
    rearviewGroup.name = 'interior_rearviewMirrorGroup';
    const mirrorY = Math.max(yBelt + 0.24, yRoof - 0.105);
    const mirrorZ = zRoofFront + 0.04;
    rearviewGroup.position.set(0, mirrorY, mirrorZ);
    // E11: Merge mirrorStalk + mirrorHousing (2 -> 1)
    addMergedStatic(rearviewGroup, 'int_rearviewTrim_merged', trimMat, function () {
      return [
        { geo: new THREE.CylinderGeometry(0.008, 0.010, 0.085, 5), pos: [0, 0.05, -0.01] },
        new THREE.BoxGeometry(0.24, 0.078, 0.024)
      ];
    });
    const mirrorPlateGeo = cachedGeo('int_mirrorPlate', function () {
      const g = new THREE.PlaneGeometry(0.216, 0.064);
      const mUv = g.attributes.uv;
      if (mUv) {
        for (let ui = 0; ui < mUv.count; ui++) {
          mUv.setX(ui, 1.0 - mUv.getX(ui));
        }
        mUv.needsUpdate = true;
      }
      return g;
    });
    const mirrorPlateMat = new THREE.MeshBasicMaterial({ color: 0x26323e });
    const mirrorPlateMesh = new THREE.Mesh(mirrorPlateGeo, mirrorPlateMat);
    mirrorPlateMesh.name = 'interior_rearviewMirror';
    mirrorPlateMesh.position.set(0, 0, 0.013);
    rearviewGroup.add(mirrorPlateMesh);
    interiorGroup.add(rearviewGroup);
    internals.rearviewMirror = mirrorPlateMesh;
    internals.rearviewMirrorGroup = rearviewGroup;

    // Calibrated 3D Cockpit Eye Anchor inside cabin (clear of windshield, hood & roof, PROP-048)
    const cockpitEyeLocal = new THREE.Vector3(
      driverX,
      Math.min(yRoof - 0.14, yBelt + 0.24),
      Math.max(steerWheelZ + 0.44, zCowl + 0.94)
    );
    internals.cockpitEyeLocal = cockpitEyeLocal;

    // E11: Merge two sculpted bucket seats (2 -> 1)
    const driverSeatZ = Math.max(zCowl + 1.06, steerWheelZ + 0.56);
    addMergedStatic(interiorGroup, 'int_seats_merged', seatAccentMat, function () {
      const seatGeo = cachedGeo('int_seat', function () {
        const g = new THREE.ExtrudeGeometry(makeSeatShape(), { depth: 0.42, bevelEnabled: true, bevelThickness: 0.02, bevelSize: 0.02, bevelSegments: 2 });
        g.rotateY(-Math.PI * 0.5);
        g.translate(0.21, 0, 0);
        return g;
      });
      return [
        { geo: seatGeo, pos: [-(hw * 0.38), ySill + 0.12, driverSeatZ] },
        { geo: seatGeo, pos: [(hw * 0.38), ySill + 0.12, driverSeatZ] }
      ];
    });

    // PROP-039: Low-poly Driver Silhouette (~36 tris) seated in occupied cabins (hidden in cockpit view)
    const driverSilhouette = new THREE.Group();
    driverSilhouette.name = 'driverSilhouette';
    const driverSuitMat = makePSX({ color: 0x262c34 });
    const driverSkinMat = makePSX({ color: 0xc29876 });
    const driverSeatBaseY = ySill + 0.22;

    const driverHead = new THREE.Group();
    driverHead.name = 'driverHead';
    driverHead.position.set(driverX, Math.min(yRoof - 0.15, driverSeatBaseY + 0.48), driverSeatZ + 0.04);
    const headMesh = new THREE.Mesh(cachedGeo('drv_head', function () { return new THREE.CylinderGeometry(0.080, 0.088, 0.16, 6); }), driverSkinMat);
    driverHead.add(headMesh);
    const capMesh = new THREE.Mesh(cachedGeo('drv_cap', function () { return new THREE.BoxGeometry(0.165, 0.055, 0.185); }), trimMat);
    capMesh.position.set(0, 0.06, -0.01);
    driverHead.add(capMesh);
    driverSilhouette.add(driverHead);

    // E11: Merge driver torso + both arms (3 -> 1)
    const armLen = Math.max(0.22, hypot2(steerWheelZ - driverSeatZ, (steerWheelY - (driverSeatBaseY + 0.32))));
    const armMidZ = (driverSeatZ + steerWheelZ) * 0.5;
    const armMidY = (driverSeatBaseY + 0.32 + steerWheelY) * 0.5;
    const armPitch = Math.atan2(steerWheelY - (driverSeatBaseY + 0.32), driverSeatZ - steerWheelZ);
    addMergedStatic(driverSilhouette, 'drv_body_merged', driverSuitMat, function () {
      const driverArmGeo = cachedGeo('drv_arm', function () { return new THREE.BoxGeometry(0.055, 0.055, armLen); });
      return [
        { geo: new THREE.CylinderGeometry(0.125, 0.155, 0.38, 6), pos: [driverX, driverSeatBaseY + 0.20, driverSeatZ + 0.02], rot: [0.12, 0, 0] },
        { geo: driverArmGeo, pos: [driverX - 0.145, armMidY, armMidZ], rot: [armPitch, 0, 0] },
        { geo: driverArmGeo, pos: [driverX + 0.145, armMidY, armMidZ], rot: [armPitch, 0, 0] }
      ];
    });
    interiorGroup.add(driverSilhouette);
    internals.driverSilhouette = driverSilhouette;
    internals.driverHead = driverHead;

    // Roll bar in coupeGT (E11: merge hoop + diag: 2 -> 1)
    if (isCoupe) {
      addMergedStatic(interiorGroup, 'int_rollbar_merged', chromeMat, function () {
        const hoopCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-hw * 0.64, ySill + 0.12, zBPillar + 0.12),
          new THREE.Vector3(-hw * 0.56, yRoof - 0.10, zBPillar + 0.16),
          new THREE.Vector3(hw * 0.56, yRoof - 0.10, zBPillar + 0.16),
          new THREE.Vector3(hw * 0.64, ySill + 0.12, zBPillar + 0.12)
        ]);
        const diagCurve = new THREE.LineCurve3(
          new THREE.Vector3(-hw * 0.52, yRoof - 0.12, zBPillar + 0.16),
          new THREE.Vector3(hw * 0.54, ySill + 0.14, zRear - 0.08)
        );
        return [
          new THREE.TubeGeometry(hoopCurve, 14, 0.024, 6, false),
          new THREE.TubeGeometry(diagCurve, 4, 0.020, 6, false)
        ];
      });
    }

    chassisGroup.add(interiorGroup);
    internals.interior = interiorGroup;

    // =========================================================================
    // 2. SUSPENSION VISUALS & WHEELS [FL, FR, RL, RR]
    // =========================================================================
    const wheelConfigs = [
      { id: 'FL', side: -1, z: zFront, isFront: true },
      { id: 'FR', side: 1, z: zFront, isFront: true },
      { id: 'RL', side: -1, z: zRear, isFront: false },
      { id: 'RR', side: 1, z: zRear, isFront: false }
    ];

    const tireGeo = cachedGeo('wheel_tire', function () { return createSculptedTireGeometry(spec.wheelRadius, spec.wheelWidth); });
    const discGeo = cachedGeo('wheel_disc', function () { return createBrakeDiscGeometry(spec.wheelRadius); });
    const springGeo = cachedGeo('wheel_spring', function () { return createHelixSpringGeometry(0.056, spec.restLength * 0.72, 6, 0.013); });
    const calGeo = cachedGeo('wheel_caliper', function () {
      const calShape = new THREE.Shape();
      calShape.moveTo(0.08, -0.05);
      calShape.lineTo(0.18, -0.04);
      calShape.lineTo(0.19, 0.05);
      calShape.lineTo(0.08, 0.06);
      calShape.closePath();
      const g = new THREE.ExtrudeGeometry(calShape, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 1 });
      g.rotateY(Math.PI * 0.5);
      g.translate(-0.035, 0, 0);
      return g;
    });
    const spokeCount = isRally ? 8 : (isCoupe || isTruck ? 6 : 5);

    const suspensionVisuals = [];
    const wheels = [];
    const brakeDiscMats = [];

    for (let i = 0; i < 4; i++) {
      const wc = wheelConfigs[i];
      const restLocalPos = new THREE.Vector3(wc.side * xTrack, yHub, wc.z);

      // Suspension assembly mounted on chassisGroup at inboard pivot
      const svGroup = new THREE.Group();
      svGroup.name = 'suspension_' + wc.id;
      const inboardX = wc.side * (railX + 0.02);
      const inboardY = yHub + 0.04;
      svGroup.position.set(inboardX, inboardY, wc.z);
      chassisGroup.add(svGroup);

      // Articulating wishbone / A-arm group (E11: merge 3 wishbone tubes into 1 mesh per wheel: 12 -> 4)
      const armGroup = new THREE.Group();
      const armSpan = (wc.side * (xTrack - 0.12)) - inboardX;
      const sideKey = wc.side < 0 ? 'L' : 'R';
      addMergedStatic(armGroup, 'susp_arms_' + sideKey, frameMat, function () {
        return [
          new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, -0.04, -0.14), new THREE.Vector3(armSpan, -0.05, 0)), 3, 0.018, 5, false),
          new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, -0.04, 0.14), new THREE.Vector3(armSpan, -0.05, 0)), 3, 0.018, 5, false),
          new THREE.TubeGeometry(new THREE.LineCurve3(new THREE.Vector3(0, 0.12, 0), new THREE.Vector3(armSpan * 0.92, 0.10, 0)), 3, 0.015, 5, false)
        ];
      });
      svGroup.add(armGroup);

      // Helical coil spring + shock absorber strut anchored at strut tower top
      const strutTopLocal = new THREE.Vector3(armSpan * 0.55, spec.restLength * 0.82, 0);
      const springMesh = new THREE.Mesh(springGeo, springMat);
      springMesh.position.set(strutTopLocal.x, strutTopLocal.y - spec.restLength * 0.38, 0);
      svGroup.add(springMesh);

      const shockGeo = cachedGeo('susp_shock_' + sideKey, function () {
        const shockCurve = new THREE.LineCurve3(
          new THREE.Vector3(strutTopLocal.x, strutTopLocal.y, 0),
          new THREE.Vector3(strutTopLocal.x, strutTopLocal.y - spec.restLength * 0.78, 0)
        );
        return new THREE.TubeGeometry(shockCurve, 4, 0.020, 6, false);
      });
      const shockMesh = new THREE.Mesh(shockGeo, chromeMat);
      svGroup.add(shockMesh);

      // Wheel hierarchy (hub group -> steerGroup -> spinGroup)
      const wheelGroup = new THREE.Group();
      wheelGroup.name = 'wheel_' + wc.id;
      wheelGroup.position.copy(restLocalPos);
      root.add(wheelGroup);

      const steerGroup = new THREE.Group();
      wheelGroup.add(steerGroup);

      // Per-wheel thermal brake disc material
      const discMat = makePSX({
        color: 0x8e959c,
        emissive: 0x000000,
        emissiveIntensity: 1.0,
        usePhong: true,
        shininess: 46
      });
      brakeDiscMats.push(discMat);

      const brakeDisc = new THREE.Mesh(discGeo, discMat);
      brakeDisc.position.set(-wc.side * 0.04, 0, 0);
      steerGroup.add(brakeDisc);

      // Sculpted brake caliper hugging the rotor
      const caliper = new THREE.Mesh(calGeo, caliperMat);
      caliper.position.set(-wc.side * 0.04, 0.02, wc.isFront ? 0.02 : -0.02);
      steerGroup.add(caliper);

      const spinGroup = new THREE.Group();
      steerGroup.add(spinGroup);

      const tireMesh = new THREE.Mesh(tireGeo, tireMat);
      spinGroup.add(tireMesh);

      // D11: Merge deep-dish rim + all multi-spoke tubes into a single cached BufferGeometry per side
      const rimWithSpokesGeo = cachedGeo('wheel_rim_spokes_' + sideKey, function () {
        const parts = [createDeepDishRimGeometry(spec.wheelRadius, spec.wheelWidth)];
        const spokeOutX = wc.side * (spec.wheelWidth * 0.34);
        const rIn = spec.wheelRadius * 0.16;
        const rOut = spec.wheelRadius * 0.54;
        for (let sp = 0; sp < spokeCount; sp++) {
          const ang = (sp / spokeCount) * Math.PI * 2;
          const spCurve = new THREE.LineCurve3(
            new THREE.Vector3(spokeOutX, Math.cos(ang) * rIn, Math.sin(ang) * rIn),
            new THREE.Vector3(spokeOutX * 0.82, Math.cos(ang) * rOut, Math.sin(ang) * rOut)
          );
          parts.push(new THREE.TubeGeometry(spCurve, 2, 0.016, 5, false));
        }
        const merged = mergeBufferGeometries(parts);
        for (let p = 0; p < parts.length; p++) {
          if (parts[p] && typeof parts[p].dispose === 'function') parts[p].dispose();
        }
        return merged;
      });
      const rimMesh = new THREE.Mesh(rimWithSpokesGeo, rimMat);
      spinGroup.add(rimMesh);

      const sv = {
        group: svGroup,
        armGroup: armGroup,
        springMesh: springMesh,
        shockMesh: shockMesh,
        caliper: caliper,
        brakeDisc: brakeDisc,
        side: wc.side,
        baseSpringY: springMesh.position.y
      };
      suspensionVisuals.push(sv);

      wheels.push({
        group: wheelGroup,
        steerGroup: steerGroup,
        spinGroup: spinGroup,
        tireMesh: tireMesh,
        rimMesh: rimMesh,
        brakeDisc: brakeDisc,
        caliper: caliper,
        springMesh: springMesh,
        armGroup: armGroup,
        restLocalPos: restLocalPos,
        spinAngle: 0,
        blown: false,
        detached: false
      });
    }
    internals.suspensionVisuals = suspensionVisuals;

    // =========================================================================
    // 3. SCULPTED SUBDIVIDED DEFORMABLE PANELS
    // =========================================================================
    const panels = new Map();
    const lightRecords = [];
    const windowRecords = [];
    const pendingVisualEvents = [];
    const crackedGlassTex = makeCrackedGlassTexture();

    // C11: Share base glassMat across all intact window panes; clone lazily only when a pane cracks/chips
    function ensureUniquePaneMat(wr) {
      if (wr.isCloned) return wr.mat;
      const cloned = glassMat.clone();
      wr.mat = cloned;
      wr.mesh.material = cloned;
      wr.isCloned = true;
      const extRec = {
        mat: cloned,
        isGlass: true,
        origTransparent: Boolean(cloned.transparent),
        origOpacity: wr.origOpacity,
        origDepthWrite: cloned.depthWrite !== undefined ? cloned.depthWrite : true
      };
      wr.extRec = extRec;
      exteriorMaterialRecords.push(extRec);
      return cloned;
    }

    function registerWindowPane(id, zones, mesh) {
      mesh.material = glassMat;
      mesh.name = 'window_' + id;
      windowRecords.push({
        id: id,
        zones: zones,
        mesh: mesh,
        mat: glassMat,
        isCloned: false,
        extRec: glassExtRec,
        origMap: glassMat.map || null,
        origOpacity: glassMat.opacity !== undefined ? glassMat.opacity : 0.44,
        state: 'intact'
      });
    }

    // C11: Single geometry group / single material per panel (1 draw call instead of 3-group multi-material)
    function registerPanel(id, zone, built, mat, detachThreshold, mass, addWireframe) {
      const g = built.geometry;
      if (g && typeof g.clearGroups === 'function') g.clearGroups();
      const mesh = new THREE.Mesh(g, mat);
      mesh.name = 'panel_' + id;
      mesh.position.copy(built.center);
      chassisGroup.add(mesh);
      if (addWireframe !== false) {
        addXRayWireframe(mesh);
      }
      const posArr = built.geometry.attributes.position.array;
      const basePositions = new Float32Array(posArr.length);
      basePositions.set(posArr);

      const data = {
        id: id,
        zone: zone,
        mesh: mesh,
        basePositions: basePositions,
        detachThreshold: detachThreshold,
        detached: false,
        originalParent: chassisGroup,
        originalPosition: built.center.clone(),
        originalRotation: mesh.rotation.clone(),
        mass: mass,
        halfExtents: built.halfExtents
      };
      panels.set(id, data);
      return data;
    }

    // 3a. Hood (zone 'FL_FC_FR', tapered with power bulge/crease)
    const hoodBuilt = createSculptedPanel(8, 8, 0.032, function (u, v) {
      // u: -X -> +X, v: front (-Z) -> cowl (+Z)
      const z = lerp(zNose + 0.02, zCowl, v);
      const halfSpan = lerp(hw * 0.78, hw * 0.84, v);
      const x = (u - 0.5) * 2 * halfSpan;
      const uCenter = Math.abs(u - 0.5) * 2;
      const crown = (1.0 - uCenter * uCenter) * 0.045;
      const powerBulge = Math.exp(-uCenter * uCenter * 10.0) * (isCoupe ? 0.048 : 0.022) * Math.sin(v * Math.PI);
      const noseDrop = Math.pow(1.0 - v, 2.2) * (isCoupe ? 0.065 : 0.040);
      const y = lerp(yHoodFront, yBelt + 0.01, v) + crown + powerBulge - noseDrop;
      return [x, y, z, 0, 1, 0];
    }, false);
    const hoodMat = trackExteriorMat(bodyMat.clone());
    registerPanel('hood', 'FL_FC_FR', hoodBuilt, hoodMat, 0.72, 22, true);

    // 3b. Front Bumper (zone 'FC', wrap-around with air dam & license plate recess)
    const fBumperBuilt = createSculptedPanel(10, 4, 0.045, function (u, v) {
      // Wrap around front from left corner -> nose -> right corner
      const ang = (u - 0.5) * Math.PI;
      const wrap = Math.sin(ang);
      const depth = Math.cos(ang);
      const x = wrap * (hw * 0.99);
      const zTip = -hl;
      const zCorner = zFront - archR - 0.02;
      let z = lerp(zCorner, zTip, Math.pow(Math.max(0, depth), 0.55));
      const y = lerp(ySill - 0.02, yHoodFront - 0.07, v);
      // Lower air dam chin jutting forward at bottom
      if (v < 0.3) z -= (0.3 - v) * 0.14 * depth;
      // Central air intake / license plate pocket recess
      if (Math.abs(u - 0.5) < 0.22 && v > 0.22 && v < 0.78) {
        z += 0.055;
      }
      return [x, y, z, wrap * 0.5, 0.1, -depth];
    }, false);
    const fBumperPanel = registerPanel('bumperFront', 'FC', fBumperBuilt, (isCoupe || isRally) ? bodyMat : trimMat, 0.65, isTruck ? 34 : 16, true);
    if (isPickup) {
      // E11: Merge tubular steel bullbar loop + crossbar (2 -> 1)
      const bc = fBumperBuilt.center;
      const barYBot = ySill + 0.04 - bc.y;
      const barYTop = yHoodFront + 0.05 - bc.y;
      const barZ = -hl - 0.10 - bc.z;
      addMergedStatic(fBumperPanel.mesh, 'pickup_bullbar_merged', trimMat, function () {
        const bullLoop = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-hw * 0.56, barYBot, barZ + 0.08),
          new THREE.Vector3(-hw * 0.50, barYTop, barZ),
          new THREE.Vector3(hw * 0.50, barYTop, barZ),
          new THREE.Vector3(hw * 0.56, barYBot, barZ + 0.08)
        ]);
        const crossBar = new THREE.LineCurve3(
          new THREE.Vector3(-hw * 0.52, (barYBot + barYTop) * 0.5, barZ + 0.02),
          new THREE.Vector3(hw * 0.52, (barYBot + barYTop) * 0.5, barZ + 0.02)
        );
        return [
          new THREE.TubeGeometry(bullLoop, 12, 0.032, 6, false),
          new THREE.TubeGeometry(crossBar, 4, 0.024, 6, false)
        ];
      });
    }
    if (isRally) {
      // E11: Merge quad yellow rally fog light pod housings (4 -> 1) and lenses (4 -> 1)
      const bc = fBumperBuilt.center;
      const fogMat = makePSX({ color: 0xf5d442, emissive: 0xe6b818, emissiveIntensity: 0.85, usePhong: true, shininess: 64 });
      const podXs = [-0.38, -0.14, 0.14, 0.38];
      addMergedStatic(fBumperPanel.mesh, 'rally_podHousings_merged', trimMat, function () {
        const podHousingGeo = cachedGeo('rally_podHousing', function () { return new THREE.CylinderGeometry(0.068, 0.056, 0.08, 10); });
        return podXs.map(function (px) {
          return { geo: podHousingGeo, pos: [px, (yHoodFront - 0.02) - bc.y, (-hl - 0.03) - bc.z], rot: [Math.PI * 0.5, 0, 0] };
        });
      });
      addMergedStatic(fBumperPanel.mesh, 'rally_podLenses_merged', fogMat, function () {
        const podLensGeo = cachedGeo('rally_podLens', function () { return new THREE.CylinderGeometry(0.058, 0.058, 0.02, 10); });
        return podXs.map(function (px) {
          return { geo: podLensGeo, pos: [px, (yHoodFront - 0.02) - bc.y, (-hl - 0.068) - bc.z], rot: [Math.PI * 0.5, 0, 0] };
        });
      });
    }

    // 3c. Rear Bumper (zone 'RC', wrap-around with lower valance & exhaust cutout)
    const rBumperBuilt = createSculptedPanel(10, 4, 0.045, function (u, v) {
      const ang = (u - 0.5) * Math.PI;
      const wrap = Math.sin(ang);
      const depth = Math.cos(ang);
      const x = wrap * (hw * 0.99);
      const zTip = hl;
      const zCorner = zRear + archR + 0.02;
      let z = lerp(zCorner, zTip, Math.pow(Math.max(0, depth), 0.55));
      let y = lerp(ySill, yBelt - 0.22, v);
      // Exhaust cutout notch on right-lower edge
      if (x > 0.26 && x < 0.56 && v < 0.35) {
        y += 0.055;
      }
      return [x, y, z, wrap * 0.5, 0.1, depth];
    }, true);
    registerPanel('bumperRear', 'RC', rBumperBuilt, isCoupe ? bodyMat : trimMat, 0.65, 16, true);

    // 3d. Front Fenders (fenderFL, fenderFR with sculpted wheel arches)
    const fenderFLBuilt = createWheelArchPanel({
      side: -1, zStart: zNose, zEnd: zCowl,
      yBot: ySill, yTopFront: yHoodFront, yTopRear: yBelt,
      archZ: zFront, archY: yHub, archR: archR,
      halfW: hw, flare: isRally ? 0.088 : (isCoupe ? 0.068 : (isPickup ? 0.072 : 0.042)), topTuck: isTruck ? 0.04 : 0.11, taperFront: isTruck ? 0.02 : 0.08
    });
    registerPanel('fenderFL', 'FL', fenderFLBuilt, bodyMat, 0.88, 14, true);

    const fenderFRBuilt = createWheelArchPanel({
      side: 1, zStart: zNose, zEnd: zCowl,
      yBot: ySill, yTopFront: yHoodFront, yTopRear: yBelt,
      archZ: zFront, archY: yHub, archR: archR,
      halfW: hw, flare: isRally ? 0.088 : (isCoupe ? 0.068 : (isPickup ? 0.072 : 0.042)), topTuck: isTruck ? 0.04 : 0.11, taperFront: isTruck ? 0.02 : 0.08
    });
    registerPanel('fenderFR', 'FR', fenderFRBuilt, bodyMat, 0.88, 14, true);

    // 3e. Side Doors (doorL, doorR with tumblehome curvature, trim strip & side mirrors)
    function buildDoorPanel(side) {
      const built = createSculptedPanel(7, 5, 0.04, function (u, v) {
        const z = lerp(zCowl, zRear - archR, u);
        const y = lerp(ySill, yBelt, v);
        // Realistic side door curvature (tumblehome) + beltline crease
        const swell = Math.sin(v * Math.PI) * 0.042;
        const trimCrease = (v > 0.38 && v < 0.50) ? 0.016 : 0;
        const upperTuck = Math.pow(v, 2.0) * 0.10;
        const xMag = hw + swell + trimCrease - upperTuck;
        return [side * xMag, y, z, side, 0.1, 0];
      }, side < 0);
      const pData = registerPanel(side < 0 ? 'doorL' : 'doorR', side < 0 ? 'ML' : 'MR', built, bodyMat, 0.78, 24, true);

      // E11: Merge sculpted side mirror + door handle into 1 mesh per door (2 -> 1 per door, -2 total)
      const doorSideKey = side < 0 ? 'L' : 'R';
      addMergedStatic(pData.mesh, 'door_trim_' + doorSideKey, trimMat, function () {
        const mirrorGeo = cachedGeo('door_mirror', function () {
          const mirrorShape = new THREE.Shape();
          mirrorShape.moveTo(0, -0.045);
          mirrorShape.lineTo(0.13, -0.035);
          mirrorShape.lineTo(0.14, 0.045);
          mirrorShape.lineTo(0, 0.05);
          mirrorShape.closePath();
          return new THREE.ExtrudeGeometry(mirrorShape, { depth: 0.07, bevelEnabled: true, bevelThickness: 0.012, bevelSize: 0.01, bevelSegments: 1 });
        });
        const handleCurve = new THREE.LineCurve3(
          new THREE.Vector3(side * 0.03, yBelt - built.center.y - 0.08, 0.14),
          new THREE.Vector3(side * 0.03, yBelt - built.center.y - 0.08, 0.27)
        );
        const mirrorEntry = {
          geo: mirrorGeo,
          pos: [side * 0.02, yBelt - built.center.y + 0.03, (zCowl + 0.18) - built.center.z]
        };
        if (side < 0) mirrorEntry.scale = [-1, 1, 1];
        return [
          mirrorEntry,
          new THREE.TubeGeometry(handleCurve, 2, 0.014, 5, false)
        ];
      });
      return pData;
    }
    buildDoorPanel(-1);
    buildDoorPanel(1);

    // 3f. Rear Quarter Panels (quarterL, quarterR with flared rear wheel arches)
    const quarterLBuilt = createWheelArchPanel({
      side: -1, zStart: zRear - archR, zEnd: zTail,
      yBot: ySill, yTopFront: yBelt, yTopRear: yBelt - (isCoupe ? 0.01 : 0.04),
      archZ: zRear, archY: yHub, archR: archR,
      halfW: hw + (isCoupe || isRally ? 0.03 : 0), flare: isRally ? 0.092 : (isCoupe ? 0.075 : (isPickup ? 0.072 : 0.042)), topTuck: isTruck ? 0.03 : 0.11, taperRear: isTruck ? 0.02 : 0.07
    });
    registerPanel('quarterL', 'RL', quarterLBuilt, bodyMat, 0.92, 18, true);

    const quarterRBuilt = createWheelArchPanel({
      side: 1, zStart: zRear - archR, zEnd: zTail,
      yBot: ySill, yTopFront: yBelt, yTopRear: yBelt - (isCoupe ? 0.01 : 0.04),
      archZ: zRear, archY: yHub, archR: archR,
      halfW: hw + (isCoupe || isRally ? 0.03 : 0), flare: isRally ? 0.092 : (isCoupe ? 0.075 : (isPickup ? 0.072 : 0.042)), topTuck: isTruck ? 0.03 : 0.11, taperRear: isTruck ? 0.02 : 0.07
    });
    registerPanel('quarterR', 'RR', quarterRBuilt, bodyMat, 0.92, 18, true);

    // 3g. Roof + Greenhouse A/B/C Pillars + Tinted Windshields & Side Glass
    const roofW = hw * (isCoupe ? 0.68 : 0.72);
    const roofBuilt = createSculptedPanel(6, 6, 0.035, function (u, v) {
      const z = lerp(zRoofFront, zRoofRear, v);
      const taper = 1.0 - Math.abs(v - 0.45) * 0.08;
      const x = (u - 0.5) * 2 * roofW * taper;
      const uMid = Math.abs(u - 0.5) * 2;
      const archCrown = (1.0 - uMid * uMid) * 0.038 + Math.sin(v * Math.PI) * 0.022;
      const y = yRoof + archCrown;
      return [x, y, z, 0, 1, 0];
    }, false);
    const roofPanel = registerPanel('roof', 'ROOF', roofBuilt, bodyMat, 99.0, isTruck ? 58 : 32, true);
    const rc = roofBuilt.center;
    const beltX = hw - 0.10;

    // E11: Merge static bodyMat roof children (A-pillars, C-pillars, rally scoop: 4-5 -> 1)
    addMergedStatic(roofPanel.mesh, 'roof_bodyParts_merged', bodyMat, function () {
      const parts = [];
      if (isRally) {
        const scShape = new THREE.Shape();
        scShape.moveTo(-0.14, 0);
        scShape.lineTo(0.14, 0);
        scShape.lineTo(0.10, 0.085);
        scShape.lineTo(-0.10, 0.085);
        scShape.closePath();
        const scG = new THREE.ExtrudeGeometry(scShape, { depth: 0.34, bevelEnabled: true, bevelThickness: 0.01, bevelSize: 0.008, bevelSegments: 1 });
        scG.translate(0, 0.02, -0.26);
        parts.push(scG);
      }
      for (let s = -1; s <= 1; s += 2) {
        const aCurve = new THREE.LineCurve3(
          new THREE.Vector3(s * beltX - rc.x, yBelt - rc.y, zCowl + 0.02 - rc.z),
          new THREE.Vector3(s * (roofW * 0.96) - rc.x, yRoof - rc.y, zRoofFront - rc.z)
        );
        parts.push(new THREE.TubeGeometry(aCurve, 3, 0.028, 6, false));
        const cCurve = new THREE.LineCurve3(
          new THREE.Vector3(s * beltX - rc.x, yBelt - rc.y, zTrunkFront - rc.z),
          new THREE.Vector3(s * (roofW * 0.95) - rc.x, yRoof - rc.y, zRoofRear - rc.z)
        );
        parts.push(new THREE.TubeGeometry(cCurve, 3, isCoupe ? 0.048 : 0.038, 6, false));
      }
      return parts;
    });

    // E11: Merge static trimMat roof children (B-pillars, truck visor, pickup rollbar/braces/flood pods: 2-9 -> 1)
    const rbZ = (zRoofRear + 0.14) - rc.z;
    const rbYBot = (yBelt - 0.02) - rc.y;
    const rbYTop = (yRoof + 0.06) - rc.y;
    const fxList = [-0.42, -0.14, 0.14, 0.42];
    addMergedStatic(roofPanel.mesh, 'roof_trimParts_merged', trimMat, function () {
      const parts = [];
      for (let s = -1; s <= 1; s += 2) {
        const bCurve = new THREE.LineCurve3(
          new THREE.Vector3(s * beltX - rc.x, yBelt - rc.y, zBPillar - rc.z),
          new THREE.Vector3(s * roofW - rc.x, yRoof - rc.y, zBPillar - rc.z)
        );
        parts.push(new THREE.TubeGeometry(bCurve, 2, 0.032, 6, false));
      }
      if (isTruck) {
        parts.push({ geo: new THREE.BoxGeometry(hw * 1.56, 0.04, 0.24), pos: [0, 0.02, (zRoofFront - 0.10) - rc.z], rot: [0.24, 0, 0] });
      }
      if (isPickup) {
        const rbCurve = new THREE.CatmullRomCurve3([
          new THREE.Vector3(-hw * 0.80, rbYBot, rbZ),
          new THREE.Vector3(-hw * 0.72, rbYTop, rbZ),
          new THREE.Vector3(hw * 0.72, rbYTop, rbZ),
          new THREE.Vector3(hw * 0.80, rbYBot, rbZ)
        ]);
        parts.push(new THREE.TubeGeometry(rbCurve, 14, 0.036, 7, false));
        for (let s = -1; s <= 1; s += 2) {
          const braceCurve = new THREE.LineCurve3(
            new THREE.Vector3(s * hw * 0.72, rbYTop - 0.02, rbZ),
            new THREE.Vector3(s * hw * 0.78, rbYBot, rbZ + 0.56)
          );
          parts.push(new THREE.TubeGeometry(braceCurve, 4, 0.028, 6, false));
        }
        const floodPodGeo = cachedGeo('pickup_floodPod', function () { return new THREE.CylinderGeometry(0.065, 0.055, 0.09, 10); });
        for (let fi = 0; fi < fxList.length; fi++) {
          parts.push({ geo: floodPodGeo, pos: [fxList[fi], rbYTop + 0.07, rbZ - 0.02], rot: [Math.PI * 0.5, 0, 0] });
        }
      }
      return parts;
    });

    if (isPickup) {
      // E11: Merge 4 pickup roof floodlight lenses (4 -> 1)
      const floodMat = makePSX({ color: 0xf4f0cc, emissive: 0xffe898, emissiveIntensity: 0.78, usePhong: true, shininess: 60 });
      addMergedStatic(roofPanel.mesh, 'roof_pickupFloodLens_merged', floodMat, function () {
        const floodLensGeo = cachedGeo('pickup_floodLens', function () { return new THREE.CylinderGeometry(0.056, 0.056, 0.02, 10); });
        return fxList.map(function (fx) {
          return { geo: floodLensGeo, pos: [fx, rbYTop + 0.07, rbZ - 0.068], rot: [Math.PI * 0.5, 0, 0] };
        });
      });
    }

    // Attach tinted greenhouse glass to roof mesh (each pane stays separate for independent cracking/shattering)
    for (let s = -1; s <= 1; s += 2) {
      // Side window tinted glass (non-deforming, cached per spec)
      const sgGeo = cachedGeo('glass_side_' + s, function () {
        const built = createSculptedPanel(4, 2, 0.012, function (u, v) {
          const zBot = lerp(zCowl + 0.05, zTrunkFront - 0.06, u);
          const zTop = lerp(zRoofFront + 0.04, zRoofRear - 0.04, u);
          const z = lerp(zBot, zTop, v) - rc.z;
          const y = lerp(yBelt + 0.01, yRoof - 0.02, v) - rc.y;
          const x = s * lerp(beltX - 0.02, roofW - 0.02, v) - rc.x;
          return [x, y, z, s, 0.2, 0];
        }, s < 0);
        built.geometry.userData._cachedCenter = built.center.clone();
        return built.geometry;
      });
      const sgMesh = new THREE.Mesh(sgGeo, glassMat);
      if (sgGeo.userData._cachedCenter) sgMesh.position.copy(sgGeo.userData._cachedCenter);
      registerWindowPane(s < 0 ? 'sideGlassL' : 'sideGlassR', [s < 0 ? 'ML' : 'MR', 'ROOF'], sgMesh);
      roofPanel.mesh.add(sgMesh);
    }

    // Front Windshield (sloped tinted glass, non-deforming, cached per spec)
    const fgGeo = cachedGeo('glass_front', function () {
      const built = createSculptedPanel(4, 3, 0.014, function (u, v) {
        const halfSpan = lerp(beltX - 0.03, roofW * 0.94, v);
        const x = (u - 0.5) * 2 * halfSpan - rc.x;
        const uMid = Math.abs(u - 0.5) * 2;
        const curveZ = (1.0 - uMid * uMid) * -0.04;
        const z = lerp(zCowl + 0.02, zRoofFront, v) + curveZ - rc.z;
        const y = lerp(yBelt + 0.01, yRoof, v) - rc.y;
        return [x, y, z, 0, 0.65, -0.76];
      }, false);
      built.geometry.userData._cachedCenter = built.center.clone();
      return built.geometry;
    });
    const fgMesh = new THREE.Mesh(fgGeo, glassMat);
    if (fgGeo.userData._cachedCenter) fgMesh.position.copy(fgGeo.userData._cachedCenter);
    registerWindowPane('windshield', ['FC', 'ROOF'], fgMesh);
    roofPanel.mesh.add(fgMesh);

    // Rear Window (sloped fastback on coupeGT, classic rake on sedan90, cached per spec)
    const rgGeo = cachedGeo('glass_rear', function () {
      const built = createSculptedPanel(4, 3, 0.014, function (u, v) {
        const halfSpan = lerp(beltX - 0.04, roofW * 0.92, v);
        const x = (u - 0.5) * 2 * halfSpan - rc.x;
        const uMid = Math.abs(u - 0.5) * 2;
        const curveZ = (1.0 - uMid * uMid) * 0.035;
        const z = lerp(zTrunkFront, zRoofRear, v) + curveZ - rc.z;
        const y = lerp(yBelt + 0.01, yRoof, v) - rc.y;
        return [x, y, z, 0, 0.65, 0.76];
      }, true);
      built.geometry.userData._cachedCenter = built.center.clone();
      return built.geometry;
    });
    const rgMesh = new THREE.Mesh(rgGeo, glassMat);
    if (rgGeo.userData._cachedCenter) rgMesh.position.copy(rgGeo.userData._cachedCenter);
    registerWindowPane('rearGlass', ['RC', 'ROOF'], rgMesh);
    roofPanel.mesh.add(rgMesh);

    // 3h. Trunk Lid (zone 'RC') + Coupe GT Rear Wing Spoiler
    const trunkBuilt = createSculptedPanel(6, 5, 0.032, function (u, v) {
      const z = lerp(zTrunkFront, zTail, v);
      const halfSpan = lerp(hw * 0.80, hw * 0.75, v);
      const x = (u - 0.5) * 2 * halfSpan;
      const uMid = Math.abs(u - 0.5) * 2;
      const crown = (1.0 - uMid * uMid) * 0.026;
      const tailLip = v > 0.85 ? (v - 0.85) * 0.12 : 0;
      const y = lerp(yBelt, yBelt - (isCoupe ? 0.01 : 0.05), v) + crown + tailLip;
      return [x, y, z, 0, 1, 0];
    }, false);
    const trunkPanel = registerPanel('trunk', 'RC', trunkBuilt, bodyMat, 0.74, 18, true);

    if (isTruck) {
      // Flat ribbed cargo bed planks & perimeter stake rails on the T65 hauler
      const tc = trunkBuilt.center;
      const bedLen = (zTail - zTrunkFront) - 0.10;
      const bedW = hw * 1.88;
      const bedMat = makePSX({ map: tf.metalBody || null, color: 0x4b4338 });
      const bedDeck = new THREE.Mesh(cachedGeo('truck_bedDeck', function () { return new THREE.BoxGeometry(bedW, 0.08, bedLen); }), bedMat);
      bedDeck.position.set(0, (yBelt - 0.04) - tc.y, 0);
      trunkPanel.mesh.add(bedDeck);
      // E11: Merge 7 bed ribs + 4 side rails + 8 stakes into 1 mesh (19 -> 1)
      addMergedStatic(trunkPanel.mesh, 'truck_bedTrim_merged', trimMat, function () {
        const parts = [];
        const ribGeo = cachedGeo('truck_bedRib', function () { return new THREE.BoxGeometry(0.06, 0.03, bedLen - 0.08); });
        for (let rb = -3; rb <= 3; rb++) {
          parts.push({ geo: ribGeo, pos: [rb * (bedW * 0.13), (yBelt + 0.01) - tc.y, 0] });
        }
        const railGeo = cachedGeo('truck_bedRail', function () { return new THREE.BoxGeometry(0.04, 0.06, bedLen); });
        const stakeGeo = cachedGeo('truck_bedStake', function () { return new THREE.BoxGeometry(0.05, 0.56, 0.05); });
        for (let s = -1; s <= 1; s += 2) {
          for (let tier = 0; tier < 2; tier++) {
            parts.push({ geo: railGeo, pos: [s * (bedW * 0.48), (yBelt + 0.24 + tier * 0.24) - tc.y, 0] });
          }
          for (let post = 0; post < 4; post++) {
            const pz = lerp(-bedLen * 0.46, bedLen * 0.46, post / 3);
            parts.push({ geo: stakeGeo, pos: [s * (bedW * 0.48), (yBelt + 0.26) - tc.y, pz] });
          }
        }
        return parts;
      });
    } else if (isPickup) {
      // Open pickup cargo bed floor + side bed walls & tailgate lip
      const tc = trunkBuilt.center;
      const bedLen = (zTail - zTrunkFront) - 0.06;
      const bedFloor = new THREE.Mesh(cachedGeo('pickup_bedFloor', function () { return new THREE.BoxGeometry(hw * 1.54, 0.05, bedLen); }), trimMat);
      bedFloor.position.set(0, (yBelt - 0.22) - tc.y, 0);
      trunkPanel.mesh.add(bedFloor);
      // E11: Merge left & right pickup bed rails (2 -> 1)
      addMergedStatic(trunkPanel.mesh, 'pickup_bedRails_merged', bodyMat, function () {
        const bedRailGeo = cachedGeo('pickup_bedRail', function () { return new THREE.BoxGeometry(0.06, 0.24, bedLen); });
        return [
          { geo: bedRailGeo, pos: [-(hw * 0.78), (yBelt - 0.08) - tc.y, 0] },
          { geo: bedRailGeo, pos: [(hw * 0.78), (yBelt - 0.08) - tc.y, 0] }
        ];
      });
    }

    if (isCoupe || isRally) {
      // Sculpted GT / Rally rear wing spoiler anchored cleanly to the trunk deck (PROP-047)
      const wingSpan = hw * (isRally ? 1.56 : 1.66);
      const wingY = isRally ? 0.22 : 0.21;
      const wingZ = isRally ? 0.16 : 0.14;
      const foilGeo = cachedGeo('spoiler_foil', function () {
        const foilShape = new THREE.Shape();
        foilShape.moveTo(-0.11, 0.015);
        foilShape.lineTo(0.11, 0.042);
        foilShape.lineTo(0.11, 0.018);
        foilShape.lineTo(-0.10, -0.008);
        foilShape.closePath();
        const g = new THREE.ExtrudeGeometry(foilShape, { depth: wingSpan, bevelEnabled: true, bevelThickness: 0.008, bevelSize: 0.006, bevelSegments: 1 });
        g.rotateY(Math.PI * 0.5);
        g.translate(-wingSpan * 0.5, wingY, wingZ);
        return g;
      });
      if (isRally) {
        // E11: Merge lower + upper rally wing elements (2 -> 1)
        addMergedStatic(trunkPanel.mesh, 'rally_spoilerFoils_merged', bodyMat, function () {
          return [
            foilGeo,
            { geo: foilGeo, pos: [0, 0.10, 0.02] }
          ];
        }, { name: 'rally_spoiler_wing' });
      } else {
        const lowerFoil = new THREE.Mesh(foilGeo, bodyMat);
        lowerFoil.name = 'coupe_spoiler_wing';
        trunkPanel.mesh.add(lowerFoil);
      }

      // E11: Merge twin wing uprights + endplates (4 -> 1)
      const pylonX = hw * (isRally ? 0.56 : 0.52);
      const pylonTopY = isRally ? (wingY + 0.105) : wingY;
      addMergedStatic(trunkPanel.mesh, 'spoiler_mounts_merged', trimMat, function () {
        const endGeo = cachedGeo('spoiler_endplate', function () {
          const endShape = new THREE.Shape();
          endShape.moveTo(-0.13, -0.03);
          endShape.lineTo(0.13, -0.02);
          endShape.lineTo(0.14, isRally ? 0.15 : 0.08);
          endShape.lineTo(-0.11, isRally ? 0.12 : 0.05);
          endShape.closePath();
          const g = new THREE.ExtrudeGeometry(endShape, { depth: 0.014, bevelEnabled: false });
          g.rotateY(Math.PI * 0.5);
          return g;
        });
        const parts = [];
        for (let s = -1; s <= 1; s += 2) {
          const pylonCurve = new THREE.LineCurve3(
            new THREE.Vector3(s * pylonX, -0.015, wingZ - 0.03),
            new THREE.Vector3(s * pylonX, pylonTopY, wingZ + (isRally ? 0.02 : 0.0))
          );
          parts.push(new THREE.TubeGeometry(pylonCurve, 2, 0.018, 5, false));
          parts.push({ geo: endGeo, pos: [s * (wingSpan * 0.5), wingY, wingZ] });
        }
        return parts;
      }, { name: 'spoiler_mounts' });
    }

    // 3i. Fragile Lights & Front Grille (headlightL/R, taillightL/R, grille)
    function createLampPanel(id, zone, xCenter, yCenter, zPos, width, height, isFront, origColor, origEmissive) {
      const mat = trackExteriorMat(makePSX({
        color: origColor,
        emissive: origEmissive,
        emissiveIntensity: 0.72,
        usePhong: true,
        shininess: 60
      }), false);
      const built = createSculptedPanel(3, 2, 0.04, function (u, v) {
        const x = xCenter + (u - 0.5) * width;
        const y = yCenter + (v - 0.5) * height;
        const curve = Math.abs(u - 0.5) * (isFront ? 0.03 : -0.03);
        return [x, y, zPos + curve, 0, 0, isFront ? -1 : 1];
      }, !isFront);
      const pData = registerPanel(id, zone, built, mat, 0.62, 3, false);
      lightRecords.push({
        id: id,
        zone: zone,
        isFront: isFront,
        panel: pData,
        mat: mat,
        origColor: origColor,
        origEmissive: origEmissive,
        shattered: false
      });
      return pData;
    }

    const lampYFront = yHoodFront - 0.06;
    const lampYRear = yBelt - 0.11;
    createLampPanel('headlightL', 'FL', -hw * 0.60, lampYFront, zNose - 0.024, 0.34, isCoupe ? 0.11 : 0.14, true, 0xe8e4c8, 0xffeeb0);
    createLampPanel('headlightR', 'FR', hw * 0.60, lampYFront, zNose - 0.024, 0.34, isCoupe ? 0.11 : 0.14, true, 0xe8e4c8, 0xffeeb0);
    createLampPanel('taillightL', 'RL', -hw * 0.58, lampYRear, zTail + 0.024, 0.38, 0.13, false, 0xb8241e, 0x8a1410);
    createLampPanel('taillightR', 'RR', hw * 0.58, lampYRear, zTail + 0.024, 0.38, 0.13, false, 0xb8241e, 0x8a1410);

    // White reverse light lenses inboard of the taillights (E11: merge L+R into 1 mesh: 2 -> 1)
    const reverseLightMats = [];
    const reverseLightMeshes = [];
    const revMat = trackExteriorMat(makePSX({
      color: 0xd8dde4,
      emissive: 0xffffff,
      emissiveIntensity: 0.0,
      usePhong: true,
      shininess: 60
    }), false);
    const revLensMerged = addMergedStatic(chassisGroup, 'lamp_reverseLights_merged', revMat, function () {
      const revLensGeo = cachedGeo('lamp_revLens', function () { return new THREE.BoxGeometry(0.14, 0.09, 0.03); });
      return [
        { geo: revLensGeo, pos: [-hw * 0.33, lampYRear, zTail + 0.032] },
        { geo: revLensGeo, pos: [hw * 0.33, lampYRear, zTail + 0.032] }
      ];
    }, { name: 'reverseLights' });
    reverseLightMats.push(revMat);
    reverseLightMeshes.push(revLensMerged);

    // A19: Diegetic blinking amber turn signal lenses (E11: merge front+rear per side: 4 -> 2)
    const turnSignalMats = [];
    const turnSignalMeshes = [];
    for (let side = -1; side <= 1; side += 2) {
      const tsMat = trackExteriorMat(makePSX({
        color: 0xb86812,
        emissive: 0xff9d1a,
        emissiveIntensity: 0.0,
        usePhong: true,
        shininess: 50
      }), false);
      const tsSideKey = side < 0 ? 'L' : 'R';
      const tsMerged = addMergedStatic(chassisGroup, 'lamp_turnSignal_' + tsSideKey, tsMat, function () {
        const tsGeo = cachedGeo('lamp_turnSignal', function () { return new THREE.BoxGeometry(0.11, 0.08, 0.035); });
        return [
          { geo: tsGeo, pos: [side * hw * 0.84, lampYFront - 0.02, zNose - 0.026] },
          { geo: tsGeo, pos: [side * hw * 0.84, lampYRear - 0.02, zTail + 0.034] }
        ];
      }, { name: 'turnSignal' + tsSideKey });
      turnSignalMats.push(tsMat);
      turnSignalMeshes.push(tsMerged);
    }

    // Front Grille (zone 'FC')
    const grilleMat = trackExteriorMat(makePSX({
      map: tf.radiatorFin || null,
      color: 0x262a30
    }), false);
    const grilleBuilt = createSculptedPanel(5, 3, 0.035, function (u, v) {
      const x = (u - 0.5) * (hw * 0.78);
      const y = lampYFront + (v - 0.5) * (isCoupe ? 0.11 : 0.15);
      const z = zNose - 0.015 + Math.abs(u - 0.5) * 0.025;
      return [x, y, z, 0, 0, -1];
    }, false);
    registerPanel('grille', 'FC', grilleBuilt, grilleMat, 0.58, 4, false);

    // Headlight volumetric glow cones + real 3D SpotLights (player car) with per-side short-circuit flicker
    const headlights = [];
    const headlightMats = [];
    const headlightSpots = [];
    const beamConeGeo = cachedGeo('lamp_beamCone', function () {
      const g = new THREE.ConeGeometry(1.15, 9.5, 10, 1, true);
      g.rotateX(Math.PI * 0.5);
      g.translate(0, -0.22, -4.75);
      return g;
    });
    const useRealSpot = Boolean(opts && opts.enableSpotlights);

    const beamAlphaMap = getHeadlightBeamAlphaMap();
    for (let s = -1; s <= 1; s += 2) {
      const bMat = new THREE.MeshBasicMaterial({
        color: 0xfff0c2,
        transparent: true,
        opacity: 0.22,
        alphaMap: beamAlphaMap || null,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.FrontSide
      });
      const cone = new THREE.Mesh(beamConeGeo, bMat);
      cone.name = s < 0 ? 'headlightBeamL' : 'headlightBeamR';
      cone.userData.noShadow = true;
      cone.castShadow = false;
      cone.receiveShadow = false;
      cone.position.set(s * hw * 0.60, lampYFront, zNose - 0.04);
      cone.visible = false;
      cone.raycast = function () {};
      chassisGroup.add(cone);
      headlights.push(cone);
      headlightMats.push(bMat);

      if (useRealSpot && typeof THREE.SpotLight === 'function') {
        const spot = new THREE.SpotLight(0xfff0cc, 0.0, 42, Math.PI * 0.24, 0.55, 1.3);
        spot.position.set(s * hw * 0.60, lampYFront + 0.05, zNose - 0.06);
        const tgt = new THREE.Object3D();
        tgt.position.set(s * hw * 0.55, lampYFront - 1.3, zNose - 16.0);
        chassisGroup.add(tgt);
        spot.target = tgt;
        chassisGroup.add(spot);
        headlightSpots.push(spot);
      }
    }
    let headlightsOn = false;
    // --- Police Lightbar (3D PSX roof beacon bar) ---
    const policeBarGroup = new THREE.Group();
    policeBarGroup.name = 'policeLightbar';
    // C13: Unified police lightbar materials onto makePSX
    const pBarBaseMat = makePSX({ color: 0x1a1e26 });
    const pBarRedMat = makePSX({ color: 0xff2222, emissive: 0xff1111, emissiveIntensity: 0.2 });
    const pBarBlueMat = makePSX({ color: 0x2266ff, emissive: 0x1155ff, emissiveIntensity: 0.2 });
    const pBarWhiteMat = makePSX({ color: 0xf4f8ff, emissive: 0xffffff, emissiveIntensity: 0.15 });
    const pBarBase = new THREE.Mesh(cachedGeo('pbar_base', function () { return new THREE.BoxGeometry(Math.min(1.06, hw * 1.15), 0.055, 0.17); }), pBarBaseMat);
    policeBarGroup.add(pBarBase);
    const pBarSideGeo = cachedGeo('pbar_side', function () { return new THREE.BoxGeometry(0.36, 0.09, 0.15); });
    const pBarRed = new THREE.Mesh(pBarSideGeo, pBarRedMat);
    pBarRed.position.set(-0.28, 0.05, 0);
    policeBarGroup.add(pBarRed);
    const pBarBlue = new THREE.Mesh(pBarSideGeo, pBarBlueMat);
    pBarBlue.position.set(0.28, 0.05, 0);
    policeBarGroup.add(pBarBlue);
    const pBarCenter = new THREE.Mesh(cachedGeo('pbar_center', function () { return new THREE.BoxGeometry(0.16, 0.085, 0.15); }), pBarWhiteMat);
    pBarCenter.position.set(0, 0.048, 0);
    policeBarGroup.add(pBarCenter);
    policeBarGroup.position.set(0, yRoof + 0.06, (zRoofFront + zRoofRear) * 0.5);
    policeBarGroup.visible = false;
    chassisGroup.add(policeBarGroup);

    let _farReady = false; // set once the LOD system below exists
    let _farDirty = true;
    let policeMode = false;
    let policeFlashT = 0;
    let thermalVision = false;
    let cockpitActive = false;
    let customBodyColor = bodyColor;
    let customTrimColor = trimColor;
    let customFinish = 'gloss';
    let chassisBendVisual = 0;
    const tuningVisualState = {
      engineStage: 0,
      gripStage: 0,
      armorStage: 0,
      suspensionStage: 0
    };
    let tuningStanceY = 0;

    // No per-car fire light: switching a light on or off changes the scene's light count, which makes
    // three.js recompile every lit material (a long freeze right at the crash). The shared fire light
    // of the smoke system already lights burning cars.
    // kept as an API for vehicle_physics; the visible fire comes from the smoke system
    /** @param {number} [_intensity] @param {number} [_time] */
    function setFireGlow(_intensity, _time) {}
    let isSplitHalf = false;
    let splitRearDebris = null;

    function applyCurrentPaint() {
      if (_farReady) _farInvalidate();
      if (thermalVision) {
        if (bodyMat.color && bodyMat.color.setHex) bodyMat.color.setHex(0x16246a);
        if (bodyMat.emissive && bodyMat.emissive.setHex) bodyMat.emissive.setHex(0x0b1648);
        if (hoodMat.color && hoodMat.color.setHex) hoodMat.color.setHex(0x16246a);
        if (trimMat.color && trimMat.color.setHex) trimMat.color.setHex(0x0f1848);
        if (trimMat.emissive && trimMat.emissive.setHex) trimMat.emissive.setHex(0x060b28);
        if (!xrayEnabled && frameMat.color && frameMat.color.setHex) frameMat.color.setHex(0x142258);
        if (rubberMat.color && rubberMat.color.setHex) rubberMat.color.setHex(0x1c2c66);
        if (glassMat.color && glassMat.color.setHex) glassMat.color.setHex(0x1c387a);
        for (let i = 0; i < windowRecords.length; i++) {
          const wr = windowRecords[i];
          if (wr && wr.isCloned && wr.mat && wr.mat.color && wr.mat.color.setHex) {
            wr.mat.color.setHex(0x1c387a);
          }
        }
        return;
      }
      if (bodyMat.emissive && bodyMat.emissive.setHex) bodyMat.emissive.setHex(0x000000);
      if (hoodMat.emissive && hoodMat.emissive.setHex) hoodMat.emissive.setHex(0x000000);
      if (trimMat.emissive && trimMat.emissive.setHex) trimMat.emissive.setHex(0x000000);
      if (grilleMat.emissive && grilleMat.emissive.setHex) grilleMat.emissive.setHex(0x000000);
      if (tireMat.emissive && tireMat.emissive.setHex) tireMat.emissive.setHex(0x000000);
      if (exhaustTipMat.emissive && exhaustTipMat.emissive.setHex) exhaustTipMat.emissive.setHex(0x000000);
      if (!xrayEnabled && caliperMat.emissive && caliperMat.emissive.setHex) caliperMat.emissive.setHex(0x000000);
      if (!xrayEnabled && frameMat.color && frameMat.color.setHex) frameMat.color.setHex(0x5c626a); // X-ray keeps its tint
      if (rubberMat.color && rubberMat.color.setHex) rubberMat.color.setHex(0x1e2024);
      if (glassMat.color && glassMat.color.setHex) glassMat.color.setHex(0x89a8be);
      for (let i = 0; i < windowRecords.length; i++) {
        const wr = windowRecords[i];
        if (wr && wr.isCloned && wr.mat && wr.mat.color && wr.mat.color.setHex) {
          wr.mat.color.setHex(0x89a8be);
        }
      }
      if (policeMode) {
        if (bodyMat.color && bodyMat.color.setHex) bodyMat.color.setHex(0xe8edf2);
        if (hoodMat.color && hoodMat.color.setHex) hoodMat.color.setHex(0xe8edf2);
        if (trimMat.color && trimMat.color.setHex) trimMat.color.setHex(0x141822);
      } else {
        if (bodyMat.color && bodyMat.color.setHex) bodyMat.color.setHex(customBodyColor);
        if (hoodMat.color && hoodMat.color.setHex) hoodMat.color.setHex(customBodyColor);
        if (trimMat.color && trimMat.color.setHex) trimMat.color.setHex(customTrimColor);
      }
      const nextShininess = customFinish === 'matte' ? 8 : (customFinish === 'metallic' ? 84 : (isCoupe ? 48 : 32));
      if (bodyMat.shininess !== undefined) bodyMat.shininess = nextShininess;
      if (hoodMat.shininess !== undefined) hoodMat.shininess = nextShininess;
      const nextSpec = customFinish === 'matte' ? 0x1a1e22 : (customFinish === 'metallic' ? 0xb4c6da : 0x6c7580);
      if (bodyMat.specular && bodyMat.specular.setHex) bodyMat.specular.setHex(nextSpec);
      if (hoodMat.specular && hoodMat.specular.setHex) hoodMat.specular.setHex(nextSpec);
    }

    function setPaintColor(hex, finish) {
      if (typeof hex === 'number' && Number.isFinite(hex)) {
        customBodyColor = hex;
      } else if (typeof hex === 'string') {
        const parsed = parseInt(hex.replace(/^#|^0x/i, ''), 16);
        if (Number.isFinite(parsed)) customBodyColor = parsed >>> 0;
      }
      if (finish) customFinish = finish;
      applyCurrentPaint();
    }

    function setBodyColor(hex) {
      if (hex === null || hex === undefined) return customBodyColor;
      setPaintColor(hex);
      return customBodyColor;
    }

    // quiet: a patrol car on its rounds, in police colours with the lightbar dark
    let policeQuiet = false;
    function setPoliceMode(enabled, quiet) {
      const nextQuiet = Boolean(enabled) && Boolean(quiet);
      if (policeMode === Boolean(enabled) && policeQuiet === nextQuiet) return;
      policeMode = Boolean(enabled);
      policeQuiet = nextQuiet;
      policeBarGroup.visible = policeMode;
      if (policeQuiet) {
        pBarRedMat.emissiveIntensity = 0.12;
        pBarBlueMat.emissiveIntensity = 0.12;
        pBarWhiteMat.emissiveIntensity = 0.12;
      }
      applyCurrentPaint();
    }

    function setThermalVision(enabled) {
      thermalVision = Boolean(enabled);
      applyCurrentPaint();
      updateThermalTint(lastThermal);
    }

    function setChassisBend(amount) {
      chassisBendVisual = clamp(amount || 0, -1, 1);
      chassisGroup.rotation.z = chassisBendVisual * 0.11;
      chassisGroup.rotation.y = chassisBendVisual * 0.085;
    }

    function cloneSubtreeOwned(srcObj, skipList, namePrefix) {
      if (!srcObj) return null;
      if (skipList && skipList.indexOf(srcObj) !== -1) return null;
      let cloned;
      if (srcObj.isMesh && srcObj.geometry) {
        const clonedGeo = typeof srcObj.geometry.clone === 'function' ? srcObj.geometry.clone() : srcObj.geometry;
        cloned = new THREE.Mesh(clonedGeo, srcObj.material);
      } else {
        cloned = new THREE.Group();
      }
      cloned.name = namePrefix ? (namePrefix + (srcObj.name || 'part')) : (srcObj.name || '');
      cloned.position.copy(srcObj.position);
      cloned.rotation.copy(srcObj.rotation);
      cloned.scale.copy(srcObj.scale);
      cloned.visible = true;
      for (let i = 0; i < srcObj.children.length; i++) {
        const child = srcObj.children[i];
        if (skipList && skipList.indexOf(child) !== -1) continue;
        const cClone = cloneSubtreeOwned(child, skipList, namePrefix);
        if (cClone) cloned.add(cClone);
      }
      return cloned;
    }

    function clearSplitRearDebris() {
      if (splitRearDebris && splitRearDebris.group) {
        if (splitRearDebris.group.parent) splitRearDebris.group.parent.remove(splitRearDebris.group);
        splitRearDebris.group.traverse(function (o) {
          if (o.geometry && typeof o.geometry.dispose === 'function' && !(o.geometry.userData && (o.geometry.userData.shared || o.geometry.userData._sharedCached))) {
            o.geometry.dispose();
          }
        });
      }
      splitRearDebris = null;
    }

    const SPLIT_REAR_PANEL_IDS = ['trunk', 'bumperRear', 'taillightL', 'taillightR', 'quarterL', 'quarterR'];

    function splitVehicleHalf() {
      if (isSplitHalf) return null;
      _cullRestore();
      isSplitHalf = true;

      if (typeof root.updateMatrixWorld === 'function') {
        root.updateMatrixWorld(true);
      }

      const rearLocalCenter = new THREE.Vector3(0, ySill + hh * 0.35, zRear);
      const rearHalfGroup = new THREE.Group();
      rearHalfGroup.name = 'debris_split_rear_' + specKey;
      const clonedPanelIds = [];

      // Clone deformed real rear panels with distinct IDs and hide originals on chassis
      for (let i = 0; i < SPLIT_REAR_PANEL_IDS.length; i++) {
        const pid = SPLIT_REAR_PANEL_IDS[i];
        const p = panels.get(pid);
        if (!p || !p.mesh || p.detached) continue;
        p.detached = true;
        p.mesh.visible = false;
        const clonedPanel = cloneSubtreeOwned(p.mesh, xrayWireframes, 'split_rear_');
        if (clonedPanel) {
          clonedPanel.name = 'split_rear_' + pid;
          clonedPanel.position.sub(rearLocalCenter);
          clonedPanel.userData = { panelId: pid, sourcePanelId: pid };
          rearHalfGroup.add(clonedPanel);
          clonedPanelIds.push(pid);
        }
      }

      // Hide & clone reverseLightL / reverseLightR into the detached rear half
      for (let i = 0; i < reverseLightMeshes.length; i++) {
        const revMesh = reverseLightMeshes[i];
        if (!revMesh || !revMesh.visible) continue;
        revMesh.visible = false;
        const revClone = cloneSubtreeOwned(revMesh, xrayWireframes, 'split_rear_');
        if (revClone) {
          revClone.name = 'split_rear_' + revMesh.name;
          revClone.position.sub(rearLocalCenter);
          revClone.userData = { panelId: revMesh.name, sourcePanelId: revMesh.name };
          rearHalfGroup.add(revClone);
          clonedPanelIds.push(revMesh.name);
        }
      }

      // Hide & clone rear differential/axle + rear fuel tank
      if (diffGroup && diffGroup.visible) {
        diffGroup.visible = false;
        const diffClone = cloneSubtreeOwned(diffGroup, xrayWireframes, 'split_rear_');
        if (diffClone) {
          diffClone.name = 'split_rear_rearAxle';
          diffClone.position.sub(rearLocalCenter);
          diffClone.userData = { panelId: 'rearAxle' };
          rearHalfGroup.add(diffClone);
        }
      }
      if (fuelTankGroup && fuelTankGroup.visible) {
        fuelTankGroup.visible = false;
        const tankClone = cloneSubtreeOwned(fuelTankGroup, xrayWireframes, 'split_rear_');
        if (tankClone) {
          tankClone.name = 'split_rear_fuelTank';
          tankClone.position.sub(rearLocalCenter);
          tankClone.userData = { panelId: 'fuelTank' };
          rearHalfGroup.add(tankClone);
        }
      }

      // Detach rear wheels [2, 3] and attach cloned wheel assemblies to the rear-half axle
      for (let wi = 2; wi <= 3; wi++) {
        const w = wheels[wi];
        if (!w || w.detached) continue;
        w.detached = true;
        w.group.visible = false;
        const wheelClone = cloneSubtreeOwned(w.spinGroup, xrayWireframes, 'split_rear_w' + wi + '_');
        if (wheelClone) {
          wheelClone.name = 'split_rear_wheel_' + wi;
          wheelClone.position.copy(w.group.position).sub(rearLocalCenter);
          wheelClone.rotation.set(w.spinAngle || 0, 0, 0);
          wheelClone.userData = { panelId: 'wheel_' + wi };
          rearHalfGroup.add(wheelClone);
        }
      }

      // Transform rearHalfGroup to world space for DetachedDebrisManager
      const worldCenter = rearLocalCenter.clone();
      if (typeof chassisGroup.localToWorld === 'function') {
        chassisGroup.localToWorld(worldCenter);
      } else if (typeof root.localToWorld === 'function') {
        root.localToWorld(worldCenter);
      } else {
        worldCenter.applyQuaternion(root.quaternion).add(root.position);
      }
      rearHalfGroup.position.copy(worldCenter);
      if (typeof chassisGroup.getWorldQuaternion === 'function') {
        chassisGroup.getWorldQuaternion(rearHalfGroup.quaternion);
      } else {
        rearHalfGroup.quaternion.copy(root.quaternion);
      }
      rearHalfGroup.userData = {
        panelId: 'split_rear_half',
        clonedPanelIds: clonedPanelIds,
        mass: Math.round(spec.mass * 0.34),
        halfExtents: [hw, hh * 0.85, hl * 0.5]
      };
      return rearHalfGroup;
    }

    function setHeadlights(on) {
      headlightsOn = Boolean(on);
      for (let i = 0; i < headlights.length; i++) {
        const lr = lightRecords[i];
        const intact = !lr || !lr.shattered;
        headlights[i].visible = headlightsOn && intact;
        if (headlightSpots[i]) {
          headlightSpots[i].intensity = (headlightsOn && intact) ? 2.4 : 0.0;
        }
      }
      for (let i = 0; i < lightRecords.length; i++) {
        const lr = lightRecords[i];
        if (lr.shattered) continue;
        if (lr.isFront) {
          lr.mat.emissiveIntensity = headlightsOn ? 1.35 : 0.72;
        }
      }
    }

    // =========================================================================
    // 4. VISUAL METHODS (Deformation, Detach, X-Ray, Thermal, Dynamic, Reset)
    // =========================================================================
    let xrayEnabled = false;
    let lastThermal = { engineTemp: 75, coolantTemp: 75, oilTemp: 75, brakeTemp: 30, speedMs: 0, tireSlip: 0 };

    function getZoneDamage(zoneMap, zoneKey) {
      if (!zoneMap) return 0;
      const read = function (k) {
        if (typeof zoneMap.get === 'function') return zoneMap.get(k) || 0;
        return zoneMap[k] || 0;
      };
      if (zoneKey === 'FL_FC_FR') {
        return Math.max(read('FL_FC_FR'), read('FL'), read('FC'), read('FR'));
      }
      if (zoneKey === 'RC') {
        return Math.max(read('RC'), read('RL'), read('RR'));
      }
      return read(zoneKey);
    }

    function applyZoneDeformation(zoneDamageMap, impactLocalPoint, impactStrength) {
      const strength = clamp(impactStrength !== undefined ? impactStrength : 0.4, 0, 1.5);
      const hasImpact = impactLocalPoint !== undefined && impactLocalPoint !== null;
      const ix = hasImpact ? impactLocalPoint.x : 0;
      const iy = hasImpact ? impactLocalPoint.y : 0;
      const iz = hasImpact ? impactLocalPoint.z : 0;
      // Localized steel crush zone (prevents whole-car paper-shrinking)
      const radius = 0.72 + strength * 0.46;
      const invRadius = 1.0 / radius;
      // Primary inward crush direction from impact contact point toward structural core
      const impLen = Math.sqrt(ix * ix + iy * iy + iz * iz) || 1.0;
      const dirX = hasImpact ? (-ix / impLen) : 0;
      const dirY = hasImpact ? (-iy / impLen) : -0.3;
      const dirZ = hasImpact ? (-iz / impLen) : 0;

      panels.forEach(function (panel) {
        if (panel.detached) return;
        const zoneDmg = getZoneDamage(zoneDamageMap, panel.zone);
        if (!hasImpact && zoneDmg <= 0.005) return;

        // Per-panel structural steel gauge stiffness (roof/pillars & braced doors resist more than bumpers/fenders)
        const pId = panel.id || '';
        const panelYield = pId === 'roof' ? 0.56
          : ((pId === 'doorL' || pId === 'doorR') ? 0.72
          : ((pId === 'quarterL' || pId === 'quarterR') ? 0.80
          : ((pId === 'hood' || pId === 'trunk') ? 0.88 : 1.0)));

        const geo = panel.mesh.geometry;
        const posAttr = geo.attributes.position;
        const arr = posAttr.array;
        const base = panel.basePositions;
        const ox = panel.originalPosition.x;
        const oy = panel.originalPosition.y;
        const oz = panel.originalPosition.z;
        const maxDisp = pId === 'roof' ? 0.36 : ((pId === 'doorL' || pId === 'doorR') ? 0.40 : 0.48);
        let touched = false;
        const vertPerSide = (geo.userData && geo.userData.vertCountPerSide) ? geo.userData.vertCountPerSide : 0;
        const hasPairedInner = vertPerSide > 0 && vertPerSide * 6 === arr.length;
        const outerLimit = hasPairedInner ? (vertPerSide * 3) : arr.length;

        for (let i = 0; i < outerLimit; i += 3) {
          const bx = base[i];
          const by = base[i + 1];
          const bz = base[i + 2];
          // Chassis-local coordinates of vertex
          const vx = bx + ox;
          const vy = by + oy;
          const vz = bz + oz;

          let weight = 0;
          if (hasImpact) {
            const dx = vx - ix;
            const dy = vy - iy;
            const dz = vz - iz;
            const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
            if (dist < radius) {
              const t = 1.0 - dist * invRadius;
              // Sharper falloff for crisp stamped-metal dent boundary
              weight = Math.pow(t, 1.65) * strength * 0.46 * panelYield;
            }
          } else if (zoneDmg > 0.01) {
            weight = zoneDmg * 0.20 * panelYield;
          }

          if (weight > 0.0005) {
            // Progressive work-hardening: steel stiffens sharply as it packs against inner rails
            const curDx = arr[i] - bx;
            const curDy = arr[i + 1] - by;
            const curDz = arr[i + 2] - bz;
            const curDisp = Math.sqrt(curDx * curDx + curDy * curDy + curDz * curDz);
            const hardRatio = Math.min(1.0, curDisp / maxDisp);
            const harden = Math.max(0.16, 1.0 - hardRatio * hardRatio * 0.84);
            const wEff = weight * harden;

            touched = true;
            const len = Math.sqrt(vx * vx + vy * vy + vz * vz) || 1.0;
            const crease = crinkleNoise(vx, vy, vz);
            const isTopCrush = hasImpact && iy > 0.28;
            // Blend directional impact vector (70%) + structural core collapse (30%) + sharp angular crease buckle
            const inX = hasImpact ? (dirX * 0.72 + (-vx / len) * 0.28) : (-vx / len);
            const inZ = hasImpact ? (dirZ * 0.72 + (-vz / len) * 0.28) : (-vz / len);
            const pushX = inX * wEff * (isTopCrush ? 0.35 : 0.96) + crease * wEff * 0.24;
            const pushY = isTopCrush
              ? (-Math.abs(wEff) * 0.88 + crease * wEff * 0.14)
              : ((hasImpact ? dirY * 0.45 : (-vy / len) * 0.42) * wEff + Math.abs(crease) * wEff * 0.22);
            const pushZ = inZ * wEff * (isTopCrush ? 0.35 : 0.96) + crease * wEff * 0.24;

            const nx = arr[i] + pushX;
            const ny = arr[i + 1] + pushY;
            const nz = arr[i + 2] + pushZ;

            // Hard structural stop against inner frame rails
            const ddx = nx - bx;
            const ddy = ny - by;
            const ddz = nz - bz;
            const dLen = Math.sqrt(ddx * ddx + ddy * ddy + ddz * ddz);
            if (dLen > maxDisp) {
              const scale = maxDisp / dLen;
              arr[i] = bx + ddx * scale;
              arr[i + 1] = by + ddy * scale;
              arr[i + 2] = bz + ddz * scale;
            } else {
              arr[i] = nx;
              arr[i + 1] = ny;
              arr[i + 2] = nz;
            }
            // PROP-86: Mirror exact outer vertex displacement to paired inner sheet vertex
            if (hasPairedInner) {
              const bi = outerLimit + i;
              arr[bi] = base[bi] + (arr[i] - bx);
              arr[bi + 1] = base[bi + 1] + (arr[i + 1] - by);
              arr[bi + 2] = base[bi + 2] + (arr[i + 2] - bz);
            }
          }
        }

        if (touched) {
          posAttr.needsUpdate = true;
          geo.computeVertexNormals();
        }
      });

      // Tilt/push radiator backward & pop hood latch slightly under frontal crush
      const fcDmg = getZoneDamage(zoneDamageMap, 'FC');
      const flDmg = getZoneDamage(zoneDamageMap, 'FL');
      const frDmg = getZoneDamage(zoneDamageMap, 'FR');
      const frontDmg = Math.max(fcDmg, (flDmg + frDmg) * 0.5);
      if (frontDmg > 0.12) {
        const crush = clamp(frontDmg, 0, 1);
        if (radiatorGroup) {
          radiatorGroup.position.set(radRestPos.x, radRestPos.y - crush * 0.04, radRestPos.z + crush * 0.16);
          radiatorGroup.rotation.x = crush * 0.26;
        }
        const hoodPanel = panels.get('hood');
        if (hoodPanel && !hoodPanel.detached) {
          hoodPanel.mesh.rotation.x = -crush * 0.10;
        }
      }

      // Shatter fragile lights when front/rear impact damage crosses threshold
      const rcDmg = getZoneDamage(zoneDamageMap, 'RC');
      for (let i = 0; i < lightRecords.length; i++) {
        const lr = lightRecords[i];
        if (lr.shattered) continue;
        const localZone = getZoneDamage(zoneDamageMap, lr.zone);
        const centerZone = lr.isFront ? fcDmg : rcDmg;
        if (localZone > 0.42 || centerZone > 0.62) {
          lr.shattered = true;
          if (lr.mat.color && lr.mat.color.setHex) lr.mat.color.setHex(0x1a1e22);
          if (lr.mat.emissive && lr.mat.emissive.setHex) lr.mat.emissive.setHex(0x000000);
          lr.mat.emissiveIntensity = 0;
        }
      }

      // Independent window pane cracking (>= 0.30) and shattering (>= 0.62)
      for (let i = 0; i < windowRecords.length; i++) {
        const wr = windowRecords[i];
        if (wr.state === 'shattered') continue;
        let paneDmg = 0;
        for (let z = 0; z < wr.zones.length; z++) {
          const d = getZoneDamage(zoneDamageMap, wr.zones[z]);
          if (d > paneDmg) paneDmg = d;
        }
        if (paneDmg >= 0.62) {
          wr.state = 'shattered';
          wr.mesh.visible = false;
          if (typeof root.updateMatrixWorld === 'function') {
            root.updateMatrixWorld(true);
          }
          const wp = new THREE.Vector3();
          if (typeof wr.mesh.getWorldPosition === 'function') {
            wr.mesh.getWorldPosition(wp);
          } else {
            wp.copy(wr.mesh.position);
          }
          pendingVisualEvents.push({
            type: 'glass_shatter',
            id: wr.id,
            worldPos: { x: wp.x, y: wp.y, z: wp.z }
          });
        } else if (paneDmg >= 0.30 && wr.state === 'intact') {
          wr.state = 'cracked';
          const paneMat = ensureUniquePaneMat(wr);
          if (crackedGlassTex) {
            paneMat.map = crackedGlassTex;
          }
          wr.extRec.origOpacity = 0.82;
          paneMat.opacity = xrayEnabled ? 0.14 : 0.82;
          paneMat.needsUpdate = true;
        }
      }
    }

    function consumeVisualEvents() {
      if (pendingVisualEvents.length === 0) return [];
      const out = pendingVisualEvents.slice();
      pendingVisualEvents.length = 0;
      return out;
    }

    function setTireBlown(wheelIdx, blown) {
      if (wheelIdx < 0 || wheelIdx >= wheels.length) return;
      const w = wheels[wheelIdx];
      w.blown = Boolean(blown);
      if (w.tireMesh) {
        w.tireMesh.visible = !w.blown;
      }
    }

    function detachWheel(wheelIdx) {
      if (wheelIdx < 0 || wheelIdx >= wheels.length) return null;
      const w = wheels[wheelIdx];
      if (w.detached) return null;
      w.detached = true;
      w.group.visible = false;

      if (typeof root.updateMatrixWorld === 'function') {
        root.updateMatrixWorld(true);
      }

      const detachedGroup = new THREE.Group();
      detachedGroup.name = 'debris_wheel_' + wheelIdx;
      const clonedSpin = w.spinGroup.clone(true);
      clonedSpin.position.set(0, 0, 0);
      clonedSpin.rotation.set(0, 0, 0);
      detachedGroup.add(clonedSpin);

      if (typeof w.spinGroup.getWorldPosition === 'function') {
        w.spinGroup.getWorldPosition(detachedGroup.position);
      } else {
        detachedGroup.position.copy(w.group.position);
      }
      if (typeof w.spinGroup.getWorldQuaternion === 'function') {
        w.spinGroup.getWorldQuaternion(detachedGroup.quaternion);
      }
      detachedGroup.userData = {
        panelId: 'wheel_' + wheelIdx,
        mass: 22,
        halfExtents: [spec.wheelWidth * 0.5, spec.wheelRadius, spec.wheelRadius]
      };
      return detachedGroup;
    }

    function setExhaustDragging(dragging) {
      if (dragging) {
        exhaustGroup.position.set(exhaustRestPos.x, exhaustRestPos.y - 0.14, exhaustRestPos.z + 0.06);
        exhaustGroup.rotation.set(0.16, 0, -0.06);
      } else {
        exhaustGroup.position.copy(exhaustRestPos);
        exhaustGroup.rotation.copy(exhaustRestRot);
      }
    }

    function detachPanel(panelId) {
      const panel = panels.get(panelId);
      if (!panel || panel.detached) return null;
      panel.detached = true;
      panel.mesh.visible = false;

      // Return a world-space cloned mesh for DetachedDebrisManager (original stays tracked for reset)
      if (typeof root.updateMatrixWorld === 'function') {
        root.updateMatrixWorld(true);
      }
      const clonedGeo = panel.mesh.geometry.clone();
      const debrisMesh = new THREE.Mesh(clonedGeo, panel.mesh.material);
      debrisMesh.name = 'debris_' + panelId;
      for (let c = 0; c < panel.mesh.children.length; c++) {
        const child = panel.mesh.children[c];
        if (xrayWireframes.indexOf(child) !== -1) continue;
        debrisMesh.add(child.clone());
      }
      if (typeof panel.mesh.getWorldPosition === 'function') {
        panel.mesh.getWorldPosition(debrisMesh.position);
      } else {
        debrisMesh.position.copy(panel.mesh.position);
      }
      if (typeof panel.mesh.getWorldQuaternion === 'function') {
        panel.mesh.getWorldQuaternion(debrisMesh.quaternion);
      }
      debrisMesh.userData = {
        panelId: panelId,
        mass: panel.mass,
        halfExtents: panel.halfExtents.slice()
      };
      return debrisMesh;
    }

    // X-ray tints internals by system so the drivetrain reads at a glance through the clear shell
    let xraySystemMats = null;
    function applyXRaySystemColors(on) {
      if (!xraySystemMats) {
        xraySystemMats = [
          [engineMat, 0xff8a1e], [valveCoverMat, 0xffa94a], [radiatorMat, 0xffc857], [exhaustMat, 0xd2662a], // engine
          [springMat, 0xf4e23c], [caliperMat, 0xd6f04a],                                                     // suspension
          [frameMat, 0x3cd8ec], [steelTubeMat, 0x3cd8ec],                                                    // chassis
          [tankMat, 0xff3cc8],                                                                               // fuel
        ].filter((r) => r[0] && r[0].color).map((r) => ({ mat: r[0], tint: new THREE.Color(r[1]), orig: r[0].color.clone() }));
      }
      for (const r of xraySystemMats) r.mat.color.copy(on ? r.tint : r.orig);
      if (!on) applyCurrentPaint(); // thermal / police colors win back the frame
    }

    function setXRay(enabled) {
      xrayEnabled = Boolean(enabled);
      applyXRaySystemColors(xrayEnabled);
      for (let i = 0; i < exteriorMaterialRecords.length; i++) {
        const rec = exteriorMaterialRecords[i];
        if (xrayEnabled) {
          rec.mat.transparent = true;
          rec.mat.opacity = rec.isGlass ? 0.14 : 0.18;
          rec.mat.depthWrite = false;
        } else {
          rec.mat.transparent = rec.origTransparent;
          rec.mat.opacity = rec.origOpacity;
          rec.mat.depthWrite = rec.origDepthWrite;
        }
        rec.mat.needsUpdate = true;
      }
      for (let i = 0; i < xrayWireframes.length; i++) {
        xrayWireframes[i].visible = xrayEnabled;
      }
      // Subtle technical highlight on steel frame in X-Ray mode
      if (frameMat.emissive && frameMat.emissive.setRGB) {
        if (xrayEnabled) {
          frameMat.emissive.setRGB(0.08, 0.18, 0.22);
        } else {
          frameMat.emissive.setRGB(0, 0, 0);
        }
      }
      updateThermalTint(lastThermal);
    }

    function applyHeatRGB(mat, heat01, boost) {
      if (!mat || !mat.emissive || typeof mat.emissive.setRGB !== 'function') return;
      const h = clamp(heat01, 0, 1);
      if (h <= 0.001) {
        mat.emissive.setRGB(0, 0, 0);
        mat.emissiveIntensity = 1.0;
        return;
      }
      // Dull cherry red -> bright orange-red -> hot amber
      const r = clamp(h * 1.15 * boost, 0, 1.4);
      const g = clamp(Math.max(0, h - 0.35) * 0.85 * boost, 0, 0.95);
      const b = clamp(Math.max(0, h - 0.78) * 0.45 * boost, 0, 0.35);
      mat.emissive.setRGB(r, g, b);
      mat.emissiveIntensity = 1.0;
    }

    function updateThermalTint(temps) {
      const t = temps || {};
      const engineTemp = t.engineTemp !== undefined ? t.engineTemp : 75;
      const coolantTemp = t.coolantTemp !== undefined ? t.coolantTemp : 75;
      const oilTemp = t.oilTemp !== undefined ? t.oilTemp : 75;
      const brakeTemp = t.brakeTemp !== undefined ? t.brakeTemp : 30;
      const speedMs = t.speedMs !== undefined ? t.speedMs : (lastThermal.speedMs || 0);
      const tireSlip = t.tireSlip !== undefined ? t.tireSlip : (lastThermal.tireSlip || 0);

      lastThermal.engineTemp = engineTemp;
      lastThermal.coolantTemp = coolantTemp;
      lastThermal.oilTemp = oilTemp;
      lastThermal.brakeTemp = brakeTemp;
      lastThermal.speedMs = speedMs;
      lastThermal.tireSlip = tireSlip;

      const boost = thermalVision ? 1.85 : (xrayEnabled ? 1.45 : 1.0);

      // Engine block & cylinder head (FLIR highlights even normal 85°C operating heat)
      const oilAdd = clamp((oilTemp - 115) / 45, 0, 0.35);
      const engHeat = thermalVision
        ? clamp((engineTemp - 42) / 68, 0.22, 1.0) + oilAdd
        : clamp((engineTemp - 100) / 40, 0, 1) + oilAdd;
      applyHeatRGB(engineMat, engHeat, boost);
      applyHeatRGB(valveCoverMat, engHeat * (thermalVision ? 0.96 : 0.85), boost);

      // Radiator core
      const radHeat = thermalVision
        ? clamp((coolantTemp - 45) / 60, 0.18, 1.0)
        : clamp((coolantTemp - 98) / 35, 0, 1);
      applyHeatRGB(radiatorMat, radHeat, boost);

      // Exhaust headers, pipe & visible tailpipe tip
      const exHeat = thermalVision
        ? clamp((engineTemp - 40) / 62, 0.28, 1.0)
        : clamp((engineTemp - 92) / 45, 0, 1) * 0.75;
      const tunedExFloor = (!thermalVision && tuningVisualState.engineStage > 0)
        ? (0.12 + tuningVisualState.engineStage * 0.14)
        : 0;
      applyHeatRGB(exhaustMat, exHeat, boost);
      applyHeatRGB(exhaustTipMat, thermalVision ? clamp(exHeat * 1.08, 0.32, 1.0) : Math.max(exHeat * 0.65, tunedExFloor), boost * 1.15);

      // 4 Brake discs & calipers
      let maxBrakeHeat = 0;
      for (let i = 0; i < 4; i++) {
        const bt = Array.isArray(brakeTemp) ? (brakeTemp[i] || 30) : brakeTemp;
        const bHeat = thermalVision
          ? clamp((bt - 35) / 220, 0.12, 1.0)
          : clamp((bt - 180) / 270, 0, 1);
        if (bHeat > maxBrakeHeat) maxBrakeHeat = bHeat;
        applyHeatRGB(brakeDiscMats[i], bHeat, boost * 1.45);
      }

      // B11: External visible surfaces in FLIR (tires, front grille, hood, brake calipers)
      if (thermalVision) {
        const tireHeat = clamp(0.28 + Math.abs(speedMs) * 0.024 + clamp(tireSlip, 0, 1) * 0.55, 0.28, 0.96);
        applyHeatRGB(tireMat, tireHeat, boost * 0.88);
        const grilleHeat = clamp(engHeat * 0.72 + radHeat * 0.42, 0.24, 1.0);
        applyHeatRGB(grilleMat, grilleHeat, boost * 1.05);
        const hoodHeat = clamp(engHeat * 0.62, 0.14, 0.88);
        applyHeatRGB(hoodMat, hoodHeat, boost * 0.85);
        applyHeatRGB(caliperMat, clamp(maxBrakeHeat * 0.85 + 0.10, 0.14, 1.0), boost * 1.2);
      } else {
        applyHeatRGB(tireMat, 0, 1.0);
        applyHeatRGB(grilleMat, 0, 1.0);
        applyHeatRGB(hoodMat, 0, 1.0);
        if (!xrayEnabled) applyHeatRGB(caliperMat, maxBrakeHeat * 0.45, 1.0);
      }
    }

    function updateDynamicParts(dt, state) {
      const s = state || {};
      const step = Math.max(0, dt || 0);
      const rpm = s.rpm !== undefined ? s.rpm : spec.idleRpm;
      const speedMs = s.speedMs !== undefined ? s.speedMs : 0;
      lastThermal.speedMs = speedMs;
      if (thermalVision) {
        const absSpd = Math.abs(speedMs);
        if (absSpd > 0.2 || rpm > spec.idleRpm * 1.15) {
          lastThermal.engineTemp = Math.max(lastThermal.engineTemp || 75, 86 + clamp(absSpd * 0.9, 0, 18));
          lastThermal.coolantTemp = Math.max(lastThermal.coolantTemp || 75, 84 + clamp(absSpd * 0.6, 0, 14));
        }
        updateThermalTint(lastThermal);
      }
      const steerAngle = s.steerAngle !== undefined ? s.steerAngle : 0;
      const coolantTemp = s.coolantTemp !== undefined ? s.coolantTemp : 82;
      const wheelStates = s.wheelStates || null;
      if (s.fireIntensity !== undefined) {
        setFireGlow(s.fireIntensity, s.simTime);
      }

      // Spin crankshaft pulley with engine RPM
      if (pulleyGroup) {
        const pulleyOmega = (rpm / 60) * Math.PI * 2 * 0.25;
        pulleyGroup.rotation.z += pulleyOmega * step;
      }

      // Spin radiator fan (ramps up smoothly when coolantTemp > 85°C)
      if (fanGroup) {
        const fanSpeed = 5.5 + clamp((coolantTemp - 80) / 35, 0, 1) * 24.0 + (rpm / spec.redlineRpm) * 4.0;
        fanGroup.rotation.z += fanSpeed * step;
      }

      // Spin driveshaft proportional to road speed & final drive
      if (driveshaftGroup) {
        const dsOmega = (speedMs / spec.wheelRadius) * spec.finalDrive * 0.45;
        driveshaftGroup.rotation.z += dsOmega * step;
      }

      // PROP-048 / A41: Animate 3D steering wheel (skip when cockpit view is active — cockpit_view.js owns smoothed rotation)
      if (!cockpitActive) {
        steerWheel.rotation.z = -steerAngle * 3.1;
      }
      if (driverHead) {
        driverHead.rotation.y = clamp(steerAngle * 0.48, -0.38, 0.38);
      }

      // Update 4 wheels and articulating suspension arms/springs
      for (let i = 0; i < 4; i++) {
        const w = wheels[i];
        const sv = suspensionVisuals[i];
        const ws = wheelStates && wheelStates[i] ? wheelStates[i] : null;

        // Suspension vertical displacement
        let compression = 0;
        if (ws) {
          if (ws.compression !== undefined) {
            compression = ws.compression;
          } else if (ws.suspensionOffset !== undefined) {
            compression = ws.suspensionOffset;
          }
        }
        const effRest = (ws && ws.effRest > 0) ? ws.effRest : spec.restLength;
        const maxDrop = effRest * 0.85 + Math.max(0, effRest - spec.restLength);
        const maxBump = spec.restLength * 0.65 + Math.max(0, spec.restLength - effRest);
        const compClamped = clamp(compression, -maxDrop, maxBump);
        w.group.position.set(
          w.restLocalPos.x,
          w.restLocalPos.y + compClamped,
          w.restLocalPos.z
        );

        // Steering + damage camber & toe
        const isFront = i < 2;
        const wSteer = isFront ? (ws && ws.steerAngle !== undefined ? ws.steerAngle : steerAngle) : 0;
        const toe = ws && ws.toe !== undefined ? ws.toe : 0;
        const camber = ws && ws.camber !== undefined ? ws.camber : 0;
        w.steerGroup.rotation.y = wSteer + toe;
        w.steerGroup.rotation.z = camber;

        // Wheel rolling spin (-X rotation moves forward along -Z)
        if (ws && ws.spinAngle !== undefined) {
          w.spinAngle = ws.spinAngle;
        } else {
          const angVel = (ws && ws.angularVelocity !== undefined) ? ws.angularVelocity : (speedMs / spec.wheelRadius);
          w.spinAngle -= angVel * step;
        }
        w.spinGroup.rotation.x = w.spinAngle;

        // Articulate control arm & compress helical coil spring scaled by effRest
        const armDenom = Math.max(0.35, effRest);
        const armAngle = clamp(compClamped / armDenom, -0.58, 0.58) * sv.side;
        sv.armGroup.rotation.z = armAngle;
        const springScaleY = clamp((effRest - compClamped * 0.72) / spec.restLength, 0.35, 1.85);
        sv.springMesh.scale.y = springScaleY;
        sv.springMesh.position.y = sv.baseSpringY + compClamped * 0.5;
      }

      // Physical Hinge Articulation (hood lifts with wind, doors & trunk swing around real hinge edges)
      if (s.hinges) {
        const hHood = s.hinges.hood || 0;
        const pHood = panels.get('hood');
        if (pHood && !pHood.detached) {
          const pivY = yBelt + 0.08;
          const pivZ = zCowl;
          const op = pHood.originalPosition;
          const dy = op.y - pivY;
          const dz = op.z - pivZ;
          const ca = Math.cos(hHood);
          const sa = Math.sin(hHood);
          pHood.mesh.rotation.x = pHood.originalRotation.x + hHood;
          pHood.mesh.position.set(op.x, pivY + dy * ca - dz * sa, pivZ + dy * sa + dz * ca);
        }

        const swingDoor = function (panelId, angle, sideSign) {
          const pDoor = panels.get(panelId);
          if (!pDoor || pDoor.detached) return;
          const pivX = sideSign * hw;
          const pivZ = zCowl + 0.05;
          const op = pDoor.originalPosition;
          const dx = op.x - pivX;
          const dz = op.z - pivZ;
          const rotY = -sideSign * angle;
          const ca = Math.cos(rotY);
          const sa = Math.sin(rotY);
          pDoor.mesh.rotation.y = pDoor.originalRotation.y + rotY;
          pDoor.mesh.position.set(pivX + dx * ca + dz * sa, op.y, pivZ - dx * sa + dz * ca);
        };
        swingDoor('doorL', s.hinges.doorL || 0, -1);
        swingDoor('doorR', s.hinges.doorR || 0, 1);

        const hTrunk = s.hinges.trunk || 0;
        const pTrunk = panels.get('trunk');
        if (pTrunk && !pTrunk.detached) {
          const pivY = yBelt + 0.05;
          const pivZ = zTrunkFront;
          const op = pTrunk.originalPosition;
          const dy = op.y - pivY;
          const dz = op.z - pivZ;
          const rotX = -hTrunk;
          const ca = Math.cos(rotX);
          const sa = Math.sin(rotX);
          pTrunk.mesh.rotation.x = pTrunk.originalRotation.x + rotX;
          pTrunk.mesh.position.set(op.x, pivY + dy * ca - dz * sa, pivZ + dy * sa + dz * ca);
        }
      }

      // Police roof lightbar strobe animation
      if (policeMode && !policeQuiet && policeBarGroup.visible) {
        policeFlashT += Math.min(0.05, dt || 0.016);
        const phase = (policeFlashT * 3.8) % 1.0;
        const redOn = (phase < 0.22) || (phase >= 0.30 && phase < 0.46);
        const blueOn = (phase >= 0.50 && phase < 0.72) || (phase >= 0.80 && phase < 0.96);
        pBarRedMat.emissiveIntensity = redOn ? 2.4 : 0.12;
        pBarBlueMat.emissiveIntensity = blueOn ? 2.4 : 0.12;
        pBarWhiteMat.emissiveIntensity = (Math.sin(policeFlashT * 34) > 0.6) ? 1.8 : 0.12;
      }

      // Per-lamp destructible short-circuit flicker, brake-light & reverse-light modulation
      if (s.lightStates) {
        const ls = s.lightStates;
        const brakeBoost = (ls.brake || 0) > 0.15 ? 1.55 : 0.72;
        const reverseOn = (ls.reverse || 0) > 0.5;
        for (let i = 0; i < 2; i++) {
          const fv = i === 0 ? (ls.hlL !== undefined ? ls.hlL : 1) : (ls.hlR !== undefined ? ls.hlR : 1);
          const rv = i === 0 ? (ls.tlL !== undefined ? ls.tlL : 1) : (ls.tlR !== undefined ? ls.tlR : 1);
          const beamOn = headlightsOn && fv > 0.05;
          if (headlights[i]) {
            headlights[i].visible = beamOn;
            if (headlightMats[i]) headlightMats[i].opacity = 0.18 * fv;
          }
          if (headlightSpots[i]) {
            headlightSpots[i].intensity = beamOn ? (2.5 * fv) : 0.0;
          }
          const lrFront = lightRecords[i];
          if (lrFront && lrFront.mat) {
            lrFront.mat.emissiveIntensity = fv > 0.05 ? ((headlightsOn ? 1.45 : 0.72) * fv) : 0.0;
          }
          const lrRear = lightRecords[i + 2];
          if (lrRear && lrRear.mat) {
            lrRear.mat.emissiveIntensity = rv > 0.05 ? (brakeBoost * rv) : 0.0;
          }
          if (turnSignalMats[i]) {
            const haz = (ls.hazard || 0) > 0.5;
            const sideOn = i === 0 ? ((ls.turnL || 0) > 0.5 || haz) : ((ls.turnR || 0) > 0.5 || haz);
            turnSignalMats[i].emissiveIntensity = sideOn ? 2.1 : 0.0;
          }
        }
        if (reverseLightMats[0]) {
          let revMax = 0;
          for (let i = 0; i < 2; i++) {
            const lrRear = lightRecords[i + 2];
            const rv = i === 0 ? (ls.tlL !== undefined ? ls.tlL : 1) : (ls.tlR !== undefined ? ls.tlR : 1);
            if ((!lrRear || !lrRear.shattered) && rv > revMax) revMax = rv;
          }
          reverseLightMats[0].emissiveIntensity = (reverseOn && revMax > 0.05) ? (1.85 * revMax) : 0.0;
        }
      }
    }

    // --- Sculpted Specialty Details for Bus, Monster Truck & Tubular Buggy ---
    const steelTubeMat = makePSX({ color: 0x2c3036, map: tf.gantrySteel || tf.rustChassis });
    let busWindowMat = null;

    if (specKey === 'bus88') {
      busWindowMat = makePSX({ color: 0x3b586e, map: tf.glass, transparent: true, opacity: 0.78 });
      // PROP-84: Deformable sculpted bus upper shell panels + 12 shatterable side windows
      const busZMin = -hl * 0.91;
      const busZMax = hl * 0.95;
      const busYBot = yBelt - 0.04;
      const busYTop = yRoof;
      const busDeckRoof = createSculptedPanel(6, 10, 0.06, function (u, v) {
        const x = lerp(-hw * 0.96, hw * 0.96, u);
        const z = lerp(busZMin, busZMax, v);
        const crown = Math.sin(u * Math.PI) * 0.08;
        return [x, busYTop + crown, z, 0, 1, 0];
      }, false);
      registerPanel('busRoof', 'ROOF', busDeckRoof, bodyMat, 0.95, 140, true);

      for (let side = -1; side <= 1; side += 2) {
        const sideTag = side < 0 ? 'L' : 'R';
        const sideZone = side < 0 ? 'ML' : 'MR';
        // PROP-047: flipWinding = side < 0 & explicit outward normal [side, 0, 0] so bus panels face outward
        const busSideLower = createSculptedPanel(8, 3, 0.05, function (u, v) {
          const z = lerp(busZMin, busZMax, u);
          const y = lerp(busYBot, busYBot + 0.26, v);
          const x = side * (hw * 0.97 - v * 0.01);
          return [x, y, z, side, 0, 0];
        }, side < 0);
        registerPanel('busSideLower' + sideTag, sideZone, busSideLower, bodyMat, 0.92, 90, true);

        const busSideHeader = createSculptedPanel(8, 2, 0.05, function (u, v) {
          const z = lerp(busZMin, busZMax, u);
          const y = lerp(busYTop - 0.16, busYTop, v);
          const x = side * (hw * 0.96 - v * 0.02);
          return [x, y, z, side, 0, 0];
        }, side < 0);
        registerPanel('busSideHeader' + sideTag, 'ROOF', busSideHeader, bodyMat, 0.92, 65, true);

        const busPaneGeo = cachedGeo('bus_sidePane', function () { return new THREE.BoxGeometry(0.06, hh * 0.42, hl * 0.21); });
        for (let wi = 0; wi < 6; wi++) {
          const wz = -hl * 0.72 + wi * (hl * 0.28);
          const pane = new THREE.Mesh(busPaneGeo, busWindowMat);
          pane.position.set(side * (hw * 0.97), hh * 0.56, wz);
          chassisGroup.add(pane);
          const winZone = wi < 2 ? (side < 0 ? 'FL' : 'FR') : (wi < 4 ? sideZone : (side < 0 ? 'RL' : 'RR'));
          registerWindowPane('busSide_' + sideTag + '_' + wi, [winZone, 'ROOF'], pane);
        }
      }
      const busHatchGeo = cachedGeo('bus_hatch', function () { return new THREE.BoxGeometry(0.76, 0.10, 0.76); });
      for (let hi = -1; hi <= 1; hi += 2) {
        const hatch = new THREE.Mesh(busHatchGeo, trimMat);
        hatch.position.set(0, busYTop + 0.09, hi * hl * 0.35);
        chassisGroup.add(hatch);
      }
    } else if (specKey === 'monster99') {
      // Tall lifted monster-truck tubular shock towers & roof light-pod rollbar
      const monsterStrutGeo = cachedGeo('monster_strut', function () { return new THREE.CylinderGeometry(0.055, 0.055, 0.88, 6); });
      for (let side = -1; side <= 1; side += 2) {
        for (let end = -1; end <= 1; end += 2) {
          const strut = new THREE.Mesh(monsterStrutGeo, chromeMat);
          strut.position.set(side * (hw * 0.62), -hh * 0.55, end * (hl * 0.58));
          chassisGroup.add(strut);
        }
      }
      const lightBar = new THREE.Mesh(cachedGeo('monster_lightBar', function () { return new THREE.BoxGeometry(hw * 1.35, 0.14, 0.16); }), steelTubeMat);
      lightBar.position.set(0, hh * 0.96, -0.15);
      chassisGroup.add(lightBar);
    } else if (specKey === 'buggy04') {
      // Exposed tubular off-road space-frame rollcage & twin rear exhaust pipes
      const cageCoords = [
        [-hw * 0.78, hh * 0.72, -hl * 0.38, -hw * 0.72, hh * 0.78, hl * 0.52],
        [ hw * 0.78, hh * 0.72, -hl * 0.38,  hw * 0.72, hh * 0.78, hl * 0.52],
        [-hw * 0.78, hh * 0.72, -hl * 0.38,  hw * 0.78, hh * 0.72, -hl * 0.38],
        [-hw * 0.72, hh * 0.78,  hl * 0.52,  hw * 0.72, hh * 0.78,  hl * 0.52]
      ];
      for (let ci = 0; ci < cageCoords.length; ci++) {
        const c = cageCoords[ci];
        const pA = new THREE.Vector3(c[0], c[1], c[2]);
        const pB = new THREE.Vector3(c[3], c[4], c[5]);
        const len = pA.distanceTo(pB);
        const barGeo = cachedGeo('buggy_cage_' + ci, function () { return new THREE.CylinderGeometry(0.042, 0.042, len, 6); });
        const bar = new THREE.Mesh(barGeo, steelTubeMat);
        bar.position.copy(pA).add(pB).multiplyScalar(0.5);
        bar.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), pB.clone().sub(pA).normalize());
        chassisGroup.add(bar);
      }
      const buggyPipeGeo = cachedGeo('buggy_pipe', function () { return new THREE.CylinderGeometry(0.055, 0.045, 0.72, 6); });
      for (let side = -1; side <= 1; side += 2) {
        const pipe = new THREE.Mesh(buggyPipeGeo, chromeMat);
        pipe.rotation.x = Math.PI * 0.42;
        pipe.position.set(side * 0.32, hh * 0.25, hl * 0.92);
        chassisGroup.add(pipe);
      }
    }

    // --- Item 10: Attachable 3D Garage Parts (Bullbar, Rollcage, Spoiler) ---
    const bullbarGroup = new THREE.Group();
    bullbarGroup.name = 'garage_bullbar';
    bullbarGroup.visible = false;
    {
      const mainBeam = new THREE.Mesh(cachedGeo('gar_bullMain', function () { return new THREE.BoxGeometry(hw * 1.92, 0.16, 0.14); }), steelTubeMat);
      mainBeam.position.set(0, -hh * 0.18, -hl - 0.12);
      bullbarGroup.add(mainBeam);
      const topBar = new THREE.Mesh(cachedGeo('gar_bullTop', function () { return new THREE.BoxGeometry(hw * 1.66, 0.09, 0.09); }), steelTubeMat);
      topBar.position.set(0, hh * 0.18, -hl - 0.16);
      bullbarGroup.add(topBar);
      const bullUpGeo = cachedGeo('gar_bullUp', function () { return new THREE.BoxGeometry(0.09, 0.44, 0.12); });
      for (let s = -1; s <= 1; s += 2) {
        const up = new THREE.Mesh(bullUpGeo, steelTubeMat);
        up.position.set(s * hw * 0.52, 0.0, -hl - 0.14);
        bullbarGroup.add(up);
      }
    }
    chassisGroup.add(bullbarGroup);

    const rollcageGroup = new THREE.Group();
    rollcageGroup.name = 'garage_rollcage';
    rollcageGroup.visible = false;
    {
      const cageColorMat = makePSX({ color: 0xe0b222, map: tf.gantrySteel || tf.metalBody });
      const topRailL = new THREE.Mesh(cachedGeo('gar_cageRail', function () { return new THREE.BoxGeometry(0.07, 0.07, hl * 0.95); }), cageColorMat);
      topRailL.position.set(-hw * 0.82, hh * 0.92, 0.05);
      rollcageGroup.add(topRailL);
      const topRailR = topRailL.clone();
      topRailR.position.x = hw * 0.82;
      rollcageGroup.add(topRailR);
      const crossF = new THREE.Mesh(cachedGeo('gar_cageCross', function () { return new THREE.BoxGeometry(hw * 1.68, 0.07, 0.07); }), cageColorMat);
      crossF.position.set(0, hh * 0.92, -hl * 0.40);
      rollcageGroup.add(crossF);
      const crossR = crossF.clone();
      crossR.position.z = hl * 0.50;
      rollcageGroup.add(crossR);
      const cagePostGeo = cachedGeo('gar_cagePost', function () { return new THREE.BoxGeometry(0.07, hh * 0.85, 0.07); });
      for (let s = -1; s <= 1; s += 2) {
        const postF = new THREE.Mesh(cagePostGeo, cageColorMat);
        postF.position.set(s * hw * 0.82, hh * 0.50, -hl * 0.40);
        rollcageGroup.add(postF);
        const postR = postF.clone();
        postR.position.z = hl * 0.50;
        rollcageGroup.add(postR);
      }
    }
    chassisGroup.add(rollcageGroup);

    const spoilerWingMat = trimMat && typeof trimMat.clone === 'function' ? trimMat.clone() : trimMat;
    const spoilerGroup = new THREE.Group();
    spoilerGroup.name = 'garage_spoiler';
    spoilerGroup.visible = false;
    {
      const wing = new THREE.Mesh(cachedGeo('gar_wing', function () { return new THREE.BoxGeometry(hw * 1.88, 0.07, 0.32); }), spoilerWingMat);
      wing.position.set(0, hh * 0.48, hl - 0.14);
      wing.rotation.x = 0.14;
      spoilerGroup.add(wing);
      const gStrutGeo = cachedGeo('gar_wingStrut', function () { return new THREE.BoxGeometry(0.06, 0.34, 0.18); });
      const gEndGeo = cachedGeo('gar_wingEnd', function () { return new THREE.BoxGeometry(0.04, 0.22, 0.36); });
      for (let s = -1; s <= 1; s += 2) {
        const strut = new THREE.Mesh(gStrutGeo, steelTubeMat);
        strut.position.set(s * hw * 0.58, hh * 0.30, hl - 0.16);
        spoilerGroup.add(strut);
        const endplate = new THREE.Mesh(gEndGeo, bodyMat);
        endplate.position.set(s * hw * 0.94, hh * 0.48, hl - 0.14);
        spoilerGroup.add(endplate);
      }
    }
    chassisGroup.add(spoilerGroup);

    function setGarageParts(opts) {
      const o = opts || {};
      if (o.bullbar !== undefined) bullbarGroup.visible = Boolean(o.bullbar);
      if (o.rollcage !== undefined) rollcageGroup.visible = Boolean(o.rollcage);
      if (o.spoiler !== undefined) spoilerGroup.visible = Boolean(o.spoiler);
    }

    function setTuningVisuals(tuning) {
      const t = tuning || {};
      tuningVisualState.engineStage = Number.isFinite(t.engineStage) ? clamp(Math.round(t.engineStage), 0, 3) : 0;
      tuningVisualState.gripStage = Number.isFinite(t.gripStage) ? clamp(Math.round(t.gripStage), 0, 3) : 0;
      tuningVisualState.armorStage = Number.isFinite(t.armorStage) ? clamp(Math.round(t.armorStage), 0, 3) : 0;
      tuningVisualState.suspensionStage = Number.isFinite(t.suspensionStage) ? clamp(Math.round(t.suspensionStage), 0, 2) : 0;

      // Subtle lowered sport stance for upgraded suspension
      tuningStanceY = -tuningVisualState.suspensionStage * 0.032;
      chassisGroup.position.y = tuningStanceY;

      // Subtle PSX sport spoiler tint (carbon -> gunmetal -> crimson-trimmed sport wing)
      if (spoilerWingMat && spoilerWingMat !== trimMat && spoilerWingMat.color && spoilerWingMat.color.setHex) {
        if (tuningVisualState.gripStage >= 3 || tuningVisualState.engineStage >= 3) {
          spoilerWingMat.color.setHex(0x3a1818);
          if (spoilerWingMat.emissive && spoilerWingMat.emissive.setHex) spoilerWingMat.emissive.setHex(0x160505);
        } else if (tuningVisualState.gripStage >= 1 || tuningVisualState.engineStage >= 2) {
          spoilerWingMat.color.setHex(0x1e2630);
          if (spoilerWingMat.emissive && spoilerWingMat.emissive.setHex) spoilerWingMat.emissive.setHex(0x050a12);
        } else {
          spoilerWingMat.color.setHex(customTrimColor);
          if (spoilerWingMat.emissive && spoilerWingMat.emissive.setHex) spoilerWingMat.emissive.setHex(0x000000);
        }
      }

      // Subtle PSX warm exhaust tip inner glow for tuned engine stages
      if (exhaustTipMat && !thermalVision) {
        const exFloor = tuningVisualState.engineStage > 0 ? (0.12 + tuningVisualState.engineStage * 0.14) : 0;
        applyHeatRGB(exhaustTipMat, exFloor, 0.85);
      }
    }

    // --- Item 1, 2, 3 Visual Helpers: detachRearAxle, setGlassStage, ejectEngine ---
    function setGlassStage(stage) {
      for (let i = 0; i < windowRecords.length; i++) {
        const wr = windowRecords[i];
        if (stage >= 3) {
          wr.state = 'shattered';
          wr.mesh.visible = false;
        } else if (stage >= 2) {
          wr.state = 'cracked';
          wr.mesh.visible = true;
          const pm = ensureUniquePaneMat(wr);
          if (typeof crackedGlassTex !== 'undefined' && crackedGlassTex) pm.map = crackedGlassTex;
          wr.extRec.origOpacity = Math.min(0.95, wr.origOpacity + 0.16);
          pm.opacity = xrayEnabled ? 0.14 : wr.extRec.origOpacity;
          pm.needsUpdate = true;
        } else if (stage === 1) {
          wr.state = 'chipped';
          wr.mesh.visible = true;
          const pm = ensureUniquePaneMat(wr);
          if (typeof crackedGlassTex !== 'undefined' && crackedGlassTex) pm.map = crackedGlassTex;
          wr.extRec.origOpacity = wr.origOpacity;
          pm.opacity = xrayEnabled ? 0.14 : wr.origOpacity;
          pm.needsUpdate = true;
        }
      }
    }

    let engineEjectedVisual = false;
    let rearAxleDetachedVisual = false;
    function ejectEngine() {
      if (engineEjectedVisual || !engineGroup) return null;
      _cullRestore();
      engineEjectedVisual = true;
      if (typeof root.updateMatrixWorld === 'function') root.updateMatrixWorld(true);
      engineGroup.visible = false;
      const g = cloneSubtreeOwned(engineGroup, xrayWireframes, 'debris_engine_');
      if (!g) return null;
      g.name = 'debris_engine_' + specKey;
      const wp = new THREE.Vector3();
      if (typeof engineGroup.getWorldPosition === 'function') {
        engineGroup.getWorldPosition(wp);
      } else {
        wp.copy(engineGroup.position);
      }
      g.position.copy(wp);
      if (typeof engineGroup.getWorldQuaternion === 'function') {
        engineGroup.getWorldQuaternion(g.quaternion);
      } else {
        g.quaternion.copy(root.quaternion);
      }
      g.userData = { panelId: 'engine', mass: 185, halfExtents: [0.36, 0.32, 0.42] };
      return g;
    }

    function detachRearAxle() {
      if (rearAxleDetachedVisual || !diffGroup) return null;
      _cullRestore();
      rearAxleDetachedVisual = true;
      if (typeof root.updateMatrixWorld === 'function') root.updateMatrixWorld(true);
      diffGroup.visible = false;
      const g = cloneSubtreeOwned(diffGroup, xrayWireframes, 'debris_axle_');
      if (!g) return null;
      g.name = 'debris_rear_axle_' + specKey;
      const wp = new THREE.Vector3();
      if (typeof diffGroup.getWorldPosition === 'function') {
        diffGroup.getWorldPosition(wp);
      } else {
        wp.copy(diffGroup.position);
      }
      g.position.copy(wp);
      if (typeof diffGroup.getWorldQuaternion === 'function') {
        diffGroup.getWorldQuaternion(g.quaternion);
      } else {
        g.quaternion.copy(root.quaternion);
      }
      g.userData = { panelId: 'rear_axle', mass: 68, halfExtents: [hw * 0.9, 0.22, 0.25] };
      return g;
    }

    function resetVisuals() {
      // Restore all deformable panels & reattach detached ones
      panels.forEach(function (panel) {
        const geo = panel.mesh.geometry;
        const posAttr = geo.attributes.position;
        posAttr.array.set(panel.basePositions);
        posAttr.needsUpdate = true;
        geo.computeVertexNormals();
        if (typeof geo.computeBoundingSphere === 'function') geo.computeBoundingSphere();

        if (panel.mesh.parent !== panel.originalParent && panel.originalParent) {
          panel.originalParent.add(panel.mesh);
        }
        panel.mesh.visible = true;
        panel.mesh.position.copy(panel.originalPosition);
        panel.mesh.rotation.copy(panel.originalRotation);
        panel.detached = false;
      });

      // Restore shattered lights
      for (let i = 0; i < lightRecords.length; i++) {
        const lr = lightRecords[i];
        lr.shattered = false;
        if (lr.mat.color && lr.mat.color.setHex) lr.mat.color.setHex(lr.origColor);
        if (lr.mat.emissive && lr.mat.emissive.setHex) lr.mat.emissive.setHex(lr.origEmissive);
        lr.mat.emissiveIntensity = (lr.isFront && headlightsOn) ? 1.35 : 0.72;
      }
      setHeadlights(headlightsOn);

      // Restore radiator transform
      if (radiatorGroup) {
        radiatorGroup.position.copy(radRestPos);
        radiatorGroup.rotation.set(0, 0, 0);
      }

      // Clear thermal glow & engine fire light
      setFireGlow(0, 0);
      updateThermalTint({ engineTemp: 75, coolantTemp: 75, oilTemp: 75, brakeTemp: 30 });

      // Restore independent glass window panes (D07: preserve cockpit opacity via glassExtRec.origOpacity)
      for (let i = 0; i < windowRecords.length; i++) {
        const wr = windowRecords[i];
        wr.state = 'intact';
        wr.mesh.visible = true;
        if (wr.isCloned) {
          const baseOp = glassExtRec ? glassExtRec.origOpacity : wr.origOpacity;
          wr.mat.map = wr.origMap;
          wr.extRec.origOpacity = baseOp;
          wr.mat.opacity = xrayEnabled ? 0.14 : baseOp;
          wr.mat.needsUpdate = true;
        }
      }
      pendingVisualEvents.length = 0;

      // Restore exhaust rest transform
      setExhaustDragging(false);

      // Reset wheels & suspension visuals (including blown/detached states)
      for (let i = 0; i < 4; i++) {
        const w = wheels[i];
        const sv = suspensionVisuals[i];
        w.blown = false;
        w.detached = false;
        w.group.visible = true;
        if (w.tireMesh) w.tireMesh.visible = true;
        w.group.position.copy(w.restLocalPos);
        w.steerGroup.rotation.set(0, 0, 0);
        w.spinGroup.rotation.set(0, 0, 0);
        w.spinAngle = 0;
        sv.armGroup.rotation.set(0, 0, 0);
        sv.springMesh.scale.set(1, 1, 1);
        sv.springMesh.position.y = sv.baseSpringY;
      }

      // Restore chassis bend & split-in-half state
      chassisBendVisual = 0;
      chassisGroup.rotation.set(0, 0, 0);
      chassisGroup.position.y = tuningStanceY;
      isSplitHalf = false;
      clearSplitRearDebris();
      applyCurrentPaint();

      engineEjectedVisual = false;
      rearAxleDetachedVisual = false;
      if (engineGroup) engineGroup.visible = true;
      if (diffGroup) diffGroup.visible = true;
      if (fuelTankGroup) fuelTankGroup.visible = true;
      for (let i = 0; i < reverseLightMeshes.length; i++) {
        reverseLightMeshes[i].visible = true;
      }

      // Reset spinning & steering internals angles
      if (pulleyGroup) pulleyGroup.rotation.set(0, 0, 0);
      if (fanGroup) fanGroup.rotation.set(0, 0, 0);
      if (driveshaftGroup) driveshaftGroup.rotation.set(0, 0, 0);
      steerWheel.rotation.z = 0;
      if (driverHead) driverHead.rotation.y = 0;
    }

    const shadow = makeContactShadow(spec, root, cacheSpecId);

    // C14: Single simplified shadow-caster proxy hull (1 shadow draw call per cascade instead of ~160-190 sub-meshes)
    const proxyH = Math.max(0.55, (yRoof - ySill) * 0.94);
    const shadowProxyGeo = cachedGeo('shadow_proxy', function () {
      return new THREE.BoxGeometry(hw * 1.92, proxyH, hl * 1.94);
    });
    const shadowProxy = new THREE.Mesh(shadowProxyGeo, getShadowProxyMaterial());
    shadowProxy.name = 'shadowProxy';
    shadowProxy.position.set(0, (ySill + yRoof) * 0.5, 0);
    shadowProxy.castShadow = false;
    shadowProxy.receiveShadow = false;
    shadowProxy.visible = false;
    shadowProxy.raycast = function () {};
    shadowProxy.userData = {
      isShadowProxy: true,
      skipThermal: true
    };
    chassisGroup.add(shadowProxy);

    let _lodLevel = 'high';
    function _applyDetail(showDetail) {
      if (interiorGroup) interiorGroup.visible = showDetail;
      if (engineGroup) engineGroup.visible = showDetail && !engineEjectedVisual;
      if (headGroup) headGroup.visible = showDetail;
      if (pulleyGroup) pulleyGroup.visible = showDetail;
      if (frameGroup) frameGroup.visible = showDetail;
      if (radiatorGroup) radiatorGroup.visible = showDetail;
      if (exhaustGroup) exhaustGroup.visible = showDetail;
      if (fuelTankGroup) fuelTankGroup.visible = showDetail && !rearAxleDetachedVisual;
      if (driveshaftGroup) driveshaftGroup.visible = showDetail;
      if (diffGroup) diffGroup.visible = showDetail && !rearAxleDetachedVisual;
      for (let i = 0; i < suspensionVisuals.length; i++) {
        const sv = suspensionVisuals[i];
        if (!sv) continue;
        if (sv.armGroup) sv.armGroup.visible = showDetail;
        if (sv.springMesh) sv.springMesh.visible = showDetail;
        if (sv.shockMesh) sv.shockMesh.visible = showDetail;
        if (sv.brakeDisc) sv.brakeDisc.visible = showDetail;
        if (sv.caliper) sv.caliper.visible = showDetail;
      }
    }

    // --- R10: skip drawing parts that nothing can show (engine bay under an intact hood, underbody from above) ---
    // Uses layer 0 on each mesh instead of .visible, because damage code reads .visible to decide what to clone.
    let _cullLists = null;
    const _cullState = { bay: true, under: true };
    const _cullCam = new THREE.Vector3();
    const _cullInv = new THREE.Matrix4();
    function _cullCollect(groups) {
      const out = [];
      for (let i = 0; i < groups.length; i++) {
        const g = groups[i];
        if (!g) continue;
        g.traverse(function (o) { if ((o.isMesh || o.isLine) && (o.layers.mask & 1) !== 0) out.push(o); });
      }
      return out;
    }
    function _cullShow(list, show) {
      for (let i = 0; i < list.length; i++) { if (show) list[i].layers.enable(0); else list[i].layers.disable(0); }
    }
    function _cullApply(bay, under) {
      if (!_cullLists) {
        if (bay && under) return;
        _cullLists = {
          bay: _cullCollect([engineGroup, headGroup, pulleyGroup, radiatorGroup]),
          under: _cullCollect([frameGroup, driveshaftGroup, diffGroup, fuelTankGroup].concat(
            suspensionVisuals.reduce(function (acc, sv) { return sv ? acc.concat([sv.armGroup, sv.springMesh, sv.shockMesh]) : acc; }, []))),
        };
      }
      if (bay !== _cullState.bay) { _cullState.bay = bay; _cullShow(_cullLists.bay, bay); }
      if (under !== _cullState.under) { _cullState.under = under; _cullShow(_cullLists.under, under); }
    }
    // Before anything clones these parts (crash debris, split car), put them back on the main layer.
    function _cullRestore() { _cullApply(true, true); }
    function _panelOpen(id) {
      const p = panels.get(id);
      if (!p) return false;
      if (p.detached || !p.mesh.visible) return true;
      return Math.abs(p.mesh.rotation.x - p.originalRotation.x) > 0.01 ||
        Math.abs(p.mesh.rotation.y - p.originalRotation.y) > 0.01 ||
        Math.abs(p.mesh.rotation.z - p.originalRotation.z) > 0.01;
    }
    /**
     * Hide the engine bay while the hood and front fenders are shut, and the underbody while the camera is above
     * the sills. Anything unusual (x-ray, thermal, split or bent chassis, lower LOD) shows everything as before.
     * @param {{x:number,y:number,z:number}|null} camWorld
     */
    function cullHiddenInternals(camWorld) {
      if (!camWorld || _lodLevel !== 'high' || xrayEnabled || thermalVision || isSplitHalf ||
        Math.abs(chassisBendVisual) > 0.01) { _cullApply(true, true); return; }
      const bay = _panelOpen('hood') || _panelOpen('fenderFL') || _panelOpen('fenderFR') || _panelOpen('grille');
      _cullInv.copy(chassisGroup.matrixWorld).invert();
      _cullCam.set(camWorld.x, camWorld.y, camWorld.z).applyMatrix4(_cullInv);
      const under = bay || _cullCam.y < ySill + 0.3 || rearAxleDetachedVisual;
      _cullApply(bay, under);
    }

    // --- R7: far LOD (baked body + wheels, 2 draws) ---
    let _farBody = null;
    let _farWheels = null;
    let _farActive = false;
    const _farSaved = [];
    function _farKeepChassisChild(o) {
      return o === _farBody || o === policeBarGroup || o === shadowProxy || o.isLight || headlights.indexOf(o) >= 0 ||
        Boolean(o.userData && o.userData.farLodKeep);
    }
    function _farSkipMesh(o) {
      if (o === _farBody || o === _farWheels || o === shadowProxy) return true;
      if (o.isInstancedMesh || o.isSkinnedMesh || !o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) return true;
      if (o.userData && (o.userData.isShadowProxy || o.userData.isXRayWire)) return true;
      if (headlights.indexOf(o) >= 0) return true;
      let p = o.parent;
      if (o.userData && o.userData.farLodKeep) return true;
      while (p && p !== root) {
        if (p === policeBarGroup || (p.userData && p.userData.farLodKeep)) return true;
        p = p.parent;
      }
      const m = Array.isArray(o.material) ? o.material[0] : o.material;
      if (!m || m.visible === false || m.wireframe) return true;
      if (m.blending === THREE.AdditiveBlending) return true;
      if (m.transparent && (m.opacity !== undefined ? m.opacity : 1) < 0.25) return true;
      // bolts, badges, wipers: invisible at 45 m+, so they cost triangles for nothing
      const g = o.geometry;
      if (!g.boundingSphere) g.computeBoundingSphere();
      if (g.boundingSphere && g.boundingSphere.radius * o.matrixWorld.getMaxScaleOnAxis() < 0.07) return true;
      return false;
    }
    function _farBuildGeo(list, inv) {
      let count = 0;
      for (let i = 0; i < list.length; i++) {
        const g = list[i].geometry;
        count += g.index ? g.index.count : g.attributes.position.count;
      }
      if (count === 0) return null;
      const pos = new Float32Array(count * 3);
      const nor = new Float32Array(count * 3);
      const col = new Float32Array(count * 3);
      let w = 0;
      for (let i = 0; i < list.length; i++) {
        const o = list[i];
        const g = o.geometry;
        const pa = g.attributes.position;
        const na = g.attributes.normal || null;
        const idx = g.index ? g.index.array : null;
        const n = idx ? idx.length : pa.count;
        _farTmpM.multiplyMatrices(inv, o.matrixWorld);
        _farTmpNM.getNormalMatrix(_farTmpM);
        const m = Array.isArray(o.material) ? o.material[0] : o.material;
        _farTmpC.setRGB(1, 1, 1);
        if (m.color) _farTmpC.copy(m.color);
        const texAvg = m.map ? farTextureAverage(m.map) : null;
        if (texAvg) _farTmpC.multiply(texAvg);
        if (m.emissive) {
          const ei = Math.min(1, m.emissiveIntensity !== undefined ? m.emissiveIntensity : 1) * 0.5;
          _farTmpC.r = Math.min(1, _farTmpC.r + m.emissive.r * ei);
          _farTmpC.g = Math.min(1, _farTmpC.g + m.emissive.g * ei);
          _farTmpC.b = Math.min(1, _farTmpC.b + m.emissive.b * ei);
        }
        for (let k = 0; k < n; k++) {
          const vi = idx ? idx[k] : k;
          _farTmpV.fromBufferAttribute(pa, vi).applyMatrix4(_farTmpM);
          pos[w] = _farTmpV.x; pos[w + 1] = _farTmpV.y; pos[w + 2] = _farTmpV.z;
          if (na) {
            _farTmpN.fromBufferAttribute(na, vi).applyMatrix3(_farTmpNM).normalize();
          } else {
            _farTmpN.set(0, 1, 0);
          }
          nor[w] = _farTmpN.x; nor[w + 1] = _farTmpN.y; nor[w + 2] = _farTmpN.z;
          col[w] = _farTmpC.r; col[w + 1] = _farTmpC.g; col[w + 2] = _farTmpC.b;
          w += 3;
        }
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
      geo.computeBoundingSphere();
      return geo;
    }
    function _farMakeMesh(geo, name) {
      const mesh = new THREE.Mesh(geo, getFarProxyMaterial(rawMakePSX));
      mesh.name = name;
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.raycast = function () {};
      mesh.userData.isFarLod = true;
      mesh.userData.noShadow = true;
      mesh.visible = false;
      return mesh;
    }
    function _farDisposeMeshes() {
      if (_farBody) { if (_farBody.parent) _farBody.parent.remove(_farBody); _farBody.geometry.dispose(); _farBody = null; }
      if (_farWheels) { if (_farWheels.parent) _farWheels.parent.remove(_farWheels); _farWheels.geometry.dispose(); _farWheels = null; }
    }
    function _farBake() {
      _farDisposeMeshes();
      root.updateMatrixWorld(true);
      const bodyList = [];
      const wheelList = [];
      root.traverseVisible(function (o) {
        if (!(/** @type {any} */ (o)).isMesh || _farSkipMesh(o)) return;
        let p = o.parent;
        let inChassis = false;
        while (p && p !== root) { if (p === chassisGroup) { inChassis = true; break; } p = p.parent; }
        (inChassis ? bodyList : wheelList).push(o);
      });
      const bodyGeo = _farBuildGeo(bodyList, _farTmpInv.copy(chassisGroup.matrixWorld).invert());
      if (bodyGeo) { _farBody = _farMakeMesh(bodyGeo, 'farLodBody'); chassisGroup.add(_farBody); }
      const wheelGeo = _farBuildGeo(wheelList, _farTmpInv.copy(root.matrixWorld).invert());
      if (wheelGeo) { _farWheels = _farMakeMesh(wheelGeo, 'farLodWheels'); root.add(_farWheels); }
      _farDirty = false;
      return Boolean(_farBody);
    }
    function _farHide() {
      _farSaved.length = 0;
      const rc = root.children;
      for (let i = 0; i < rc.length; i++) {
        const o = rc[i];
        if (o === chassisGroup || o === _farWheels || (o.userData && o.userData.farLodKeep)) continue;
        _farSaved.push(o, o.visible);
        o.visible = false;
      }
      const cc = chassisGroup.children;
      for (let i = 0; i < cc.length; i++) {
        const o = cc[i];
        if (_farKeepChassisChild(o)) continue;
        _farSaved.push(o, o.visible);
        o.visible = false;
      }
      if (_farBody) _farBody.visible = true;
      if (_farWheels) _farWheels.visible = true;
      _farActive = true;
    }
    function _farShow() {
      for (let i = 0; i < _farSaved.length; i += 2) _farSaved[i].visible = _farSaved[i + 1];
      _farSaved.length = 0;
      if (_farBody) _farBody.visible = false;
      if (_farWheels) _farWheels.visible = false;
      _farActive = false;
    }
    // Returns true when the far proxy is ready to show (baked now or already fresh).
    let _farInvalidAt = -1e9;
    function _farPrepare() {
      if (xrayEnabled || thermalVision || cockpitActive) return false;
      if (!_farDirty && _farBody) return true;
      // a car that is still taking hits stays at mid for a moment instead of rebaking every crunch
      const now = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (now - _farInvalidAt < 800) return false;
      if (!takeFarBakeSlot()) return false;
      if (_lodLevel === 'high') _applyDetail(false);
      return _farBake();
    }
    function setLodLevel(level) {
      let next = (level === 'far' || level === 2) ? 'far' : ((level === 'mid' || level === 1) ? 'mid' : 'high');
      if (next === 'far' && _lodLevel !== 'far' && !_farPrepare()) next = 'mid';
      if (next === _lodLevel) return;
      if (_farActive) _farShow();
      _lodLevel = next;
      _applyDetail(_lodLevel === 'high');
      if (_lodLevel === 'far') _farHide();
    }
    function _farInvalidate() {
      _farDirty = true;
      _farInvalidAt = (typeof performance !== 'undefined' && performance.now) ? performance.now() : Date.now();
      if (_lodLevel === 'far') setLodLevel('mid');
    }
    function _farWrap(fn) {
      return function () {
        _farInvalidate();
        return fn.apply(this, arguments);
      };
    }
    root.addEventListener('removed', function () {
      if (_lodLevel === 'far') setLodLevel('mid');
      _farDisposeMeshes();
      _farDirty = true;
    });
    _farReady = true;
    if (options.lod === 'mid') setLodLevel('mid');

    let _castShadowState = false;
    function setCastShadow(enabled) {
      const flag = Boolean(enabled);
      if (flag === _castShadowState) return;
      _castShadowState = flag;
      shadowProxy.castShadow = flag;
      shadowProxy.visible = flag;
    }

    return {
      root: root,
      shadow: shadow,
      chassisGroup: chassisGroup,
      setCastShadow: setCastShadow,
      setLodLevel: setLodLevel,
      cullHiddenInternals: cullHiddenInternals,
      getLodLevel: function () { return _lodLevel; },
      spec: spec,
      panels: panels,
      internals: internals,
      wheels: wheels,
      headlights: headlights,
      setHeadlights: setHeadlights,
      consumeVisualEvents: consumeVisualEvents,
      setTireBlown: _farWrap(setTireBlown),
      detachWheel: _farWrap(detachWheel),
      setExhaustDragging: setExhaustDragging,
      applyZoneDeformation: _farWrap(applyZoneDeformation),
      detachPanel: _farWrap(detachPanel),
      setXRay: _farWrap(setXRay),
      updateThermalTint: updateThermalTint,
      setPaintColor: setPaintColor,
      setBodyColor: setBodyColor,
      setTuningVisuals: _farWrap(setTuningVisuals),
      setFireGlow: setFireGlow,
      fireGlowLight: null,
      setPoliceMode: setPoliceMode,
      setThermalVision: setThermalVision,
      setChassisBend: setChassisBend,
      splitVehicleHalf: splitVehicleHalf,
      setGarageParts: setGarageParts,
      setGlassStage: setGlassStage,
      ejectEngine: ejectEngine,
      detachRearAxle: detachRearAxle,
      setDriverVisible: function setDriverVisible(v) {
        cockpitActive = !Boolean(v);
        if (driverSilhouette) driverSilhouette.visible = Boolean(v);
        const targetOp = v ? 0.44 : 0.20;
        if (glassMat) {
          glassExtRec.origOpacity = targetOp;
          glassMat.opacity = xrayEnabled ? 0.14 : targetOp;
          glassMat.needsUpdate = true;
        }
        for (let i = 0; i < windowRecords.length; i++) {
          const wr = windowRecords[i];
          if (!wr || !wr.isCloned || !wr.mat) continue;
          if (wr.state === 'shattered' || wr.state === 'cracked' || wr.state === 'chipped' || !wr.mesh.visible) continue;
          wr.extRec.origOpacity = targetOp;
          wr.mat.opacity = xrayEnabled ? 0.14 : targetOp;
          wr.mat.needsUpdate = true;
        }
      },
      setClusterTexture: function setClusterTexture(tex) {
        if (gaugeClusterMat) {
          gaugeClusterMat.map = tex || null;
          gaugeClusterMat.color.setHex(tex ? 0xffffff : 0x182028);
          gaugeClusterMat.needsUpdate = true;
        }
      },
      setRearviewTexture: function setRearviewTexture(tex) {
        if (mirrorPlateMat) {
          mirrorPlateMat.map = tex || null;
          mirrorPlateMat.color.setHex(tex ? 0xffffff : 0x26323e);
          mirrorPlateMat.needsUpdate = true;
        }
      },
      getCockpitCameraOffset: function getCockpitCameraOffset() {
        return cockpitEyeLocal.clone();
      },
      updateDynamicParts: updateDynamicParts,
      resetVisuals: resetVisuals,
      resetDeformation: resetVisuals,
      dispose: function dispose() {
        clearSplitRearDebris();
        const disposedGeos = new Set();
        const disposedMats = new Set();
        const disposedTex = new Set();
        root.traverse(function (obj) {
          if (obj.geometry && typeof obj.geometry.dispose === 'function' && !disposedGeos.has(obj.geometry) && !(obj.geometry.userData && (obj.geometry.userData.shared || obj.geometry.userData._sharedCached))) {
            disposedGeos.add(obj.geometry);
            obj.geometry.dispose();
          }
          if (obj.material) {
            const list = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (let i = 0; i < list.length; i++) {
              const m = list[i];
              if (!m || disposedMats.has(m) || (m.userData && m.userData.shared)) continue;
              disposedMats.add(m);
              for (const tk of ['map', 'emissiveMap', 'alphaMap']) {
                const tex = m[tk];
                if (tex && tex.userData && tex.userData.disposable && typeof tex.dispose === 'function' && !disposedTex.has(tex)) {
                  disposedTex.add(tex);
                  tex.dispose();
                }
              }
              if (typeof m.dispose === 'function') m.dispose();
            }
          }
        });
        if (busWindowMat && !disposedMats.has(busWindowMat) && typeof busWindowMat.dispose === 'function') {
          disposedMats.add(busWindowMat);
          busWindowMat.dispose();
        }
      }
    };
  }

  return {
    VEHICLE_ORDER: VEHICLE_ORDER,
    VEHICLE_SPECS: VEHICLE_SPECS,
    buildVehicleVisuals: buildVehicleVisuals
  };
});

export default registry.VehicleModels;
export const VEHICLE_SPECS = registry.VEHICLE_SPECS;
export const VEHICLE_ORDER = registry.VEHICLE_ORDER;
