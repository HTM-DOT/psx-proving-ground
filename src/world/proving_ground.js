import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, smoothstep } from '../shared/math.js';

/**
 * PSX Proving Ground Track & Analytical Terrain Module
 * 260m x 260m test arena with pure-Node deterministic getGroundInfo(x, z),
 * static OBB/AABB colliders, HUD zones, spawns/waypoints, and sculpted PSX 3D landmarks.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.ProvingGround = api;
  }
})(registry, function () {
  'use strict';

  const ARENA_HALF = 130;

  // Outer mixed asphalt/dirt loop geometry (rounded rectangle centerline)
  const LOOP_HALF_X = 106;
  const LOOP_HALF_Z = 106;
  const LOOP_CORNER_R = 28;
  const LOOP_HALF_WIDTH = 9.0;

  // Suspension & Articulation Strip bounds (East side, x ~ +32)
  const SUSP_X_MIN = 24.0;
  const SUSP_X_MAX = 40.0;
  const SUSP_X_MID = 32.0;

  // Jump Ramp + Landing Deck bounds (West side, x ~ -36)
  const RAMP_X_MIN = -43.0;
  const RAMP_X_MAX = -29.0;
  const RAMP_X_MID = -36.0;

  /**
   * Distance from (x, z) to the rounded-rectangle centerline of the outer handling loop.
   */
  function distToOuterLoop(x, z) {
    const bx = LOOP_HALF_X - LOOP_CORNER_R;
    const bz = LOOP_HALF_Z - LOOP_CORNER_R;
    const ax = Math.abs(x);
    const az = Math.abs(z);
    if (ax > bx || az > bz) {
      const dx = Math.max(ax - bx, 0.0);
      const dz = Math.max(az - bz, 0.0);
      return Math.abs(Math.hypot(dx, dz) - LOOP_CORNER_R);
    }
    return LOOP_CORNER_R + Math.min(bx - ax, bz - az);
  }

  /**
   * Returns true if (x, z) lies on the dirt portion of the outer handling loop.
   * East straight + South hairpin are compacted dirt; West straight + North curve are asphalt.
   */
  function isDirtSection(x, z) {
    if (distToOuterLoop(x, z) > LOOP_HALF_WIDTH + 0.5) return false;
    return (x > 16.0 && z > -72.0) || (z > 84.0 && x > -58.0);
  }

  /**
   * Pure deterministic height sampler for the entire 260m x 260m proving ground.
   */
  function sampleHeight(x, z) {
    // 1. Suspension & Articulation Strip (East side: x in [24, 40], z in [-58, 58])
    if (x >= SUSP_X_MIN && x <= SUSP_X_MAX && z >= -58.0 && z <= 58.0) {
      const edgeFadeX = smoothstep(SUSP_X_MIN, SUSP_X_MIN + 1.0, x) *
                        smoothstep(SUSP_X_MAX, SUSP_X_MAX - 1.0, x);

      // Section A: Alternating Left/Right Asymmetric Speed Bumps (z in [-56, 6])
      if (z >= -56.0 && z <= 6.0) {
        const fadeZ = smoothstep(-56.0, -53.0, z) * smoothstep(6.0, 3.0, z);
        const period = 8.0;
        const leftMask = smoothstep(SUSP_X_MID + 0.7, SUSP_X_MID - 0.7, x);
        const rightMask = smoothstep(SUSP_X_MID - 0.7, SUSP_X_MID + 0.7, x);

        // Trapezoidal / smooth-crowned bump profile
        const phaseL = ((z + 56.0) % period + period) % period;
        const bumpL = smoothstep(0.6, 1.8, phaseL) * smoothstep(4.2, 3.0, phaseL);

        const phaseR = ((z + 56.0 + period * 0.5) % period + period) % period;
        const bumpR = smoothstep(0.6, 1.8, phaseR) * smoothstep(4.2, 3.0, phaseR);

        return 0.34 * (bumpL * leftMask + bumpR * rightMask) * edgeFadeX * fadeZ;
      }

      // Section B: High-Frequency Washboard Corrugations (z in [10, 56])
      if (z >= 10.0 && z <= 56.0) {
        const fadeZ = smoothstep(10.0, 13.0, z) * smoothstep(56.0, 53.0, z);
        const lrShift = x < SUSP_X_MID ? 0.0 : 1.35;
        const wave = 0.5 + 0.5 * Math.sin((z - 10.0) * (Math.PI * 2.0 / 2.4) + lrShift);
        return 0.14 * wave * edgeFadeX * fadeZ;
      }
    }

    // 2. Jump Ramp + Raised Concrete Landing Deck (West side: x in [-43, -29])
    if (x >= RAMP_X_MIN && x <= RAMP_X_MAX) {
      // Launch Wedge Ramp: z from +38 (y=0) ascending to z=+16 (y=3.6m)
      if (z >= 15.2 && z <= 38.0) {
        if (z >= 16.0) {
          const u = (38.0 - z) / 22.0; // 0 at base (+38), 1 at lip (+16)
          // Smooth quadratic entry blending into linear launch ramp
          const h = u < 0.2 ? (u * u / 0.4) * 3.6 : (u - 0.1) / 0.9 * 3.6;
          return clamp(h, 0.0, 3.6);
        }
        // Sharp drop-off at launch lip (z in [15.2, 16.0])
        return 3.6 * smoothstep(15.2, 16.0, z);
      }

      // Raised Concrete Landing Deck + Catch Lip + Exit Descent (z in [-50, -3.5])
      if (z >= -50.0 && z <= -3.5) {
        if (z > -6.0) {
          // Short front catch slope from -3.5 (y=0) to -6.0 (y=2.4)
          return 2.4 * smoothstep(-3.5, -6.0, z);
        }
        if (z >= -34.0) {
          // Flat elevated concrete landing deck
          return 2.4;
        }
        // Smooth exit descent ramp from z=-34 (y=2.4) down to z=-50 (y=0)
        const d = (z - (-50.0)) / 16.0;
        return 2.4 * smoothstep(0.0, 1.0, d);
      }
    }

    // 3. Dirt Loop subtle gravel undulations
    if (isDirtSection(x, z)) {
      const d = distToOuterLoop(x, z);
      const edgeFade = smoothstep(LOOP_HALF_WIDTH + 0.5, LOOP_HALF_WIDTH - 2.2, d);
      const undul = 0.055 * Math.sin(x * 0.16) * Math.cos(z * 0.18) +
                    0.035 * Math.sin((x + z) * 0.29);
      return Math.max(0.0, (0.04 + undul) * edgeFade);
    }

    return 0.0;
  }

  /**
   * Pure deterministic surface classification for getGroundInfo(x, z).
   */
  function sampleSurface(x, z) {
    // High-speed North-South asphalt straight (x in [-11, 11], z in [-95, 95])
    if (Math.abs(x) <= 11.0 && z >= -95.0 && z <= 95.0) {
      return { surface: 'asphalt', grip: 1.05, roughness: 0.025 };
    }

    // Outer mixed loop (dirt vs asphalt)
    const loopD = distToOuterLoop(x, z);
    if (loopD <= LOOP_HALF_WIDTH + 0.5) {
      if (isDirtSection(x, z)) {
        return { surface: 'dirt', grip: 0.68, roughness: 0.25 };
      }
      return { surface: 'asphalt', grip: 1.05, roughness: 0.03 };
    }

    // South connector apron from straight to outer loop
    if (Math.abs(x) <= 11.0 && z > 95.0 && z <= 106.0) {
      return { surface: 'dirt', grip: 0.72, roughness: 0.20 };
    }

    // Default: grid concrete patio, suspension strip, jump ramp
    return { surface: 'concrete', grip: 0.98, roughness: 0.04 };
  }

  /**
   * Visual road/ribbon elevation above analytical sampleHeight(x, z) so decals
   * (skidmarks, oil/fuel puddles) render cleanly above asphalt/dirt ribbons.
   */
  function sampleRoadDecalLift(x, z) {
    if (distToOuterLoop(x, z) <= LOOP_HALF_WIDTH + 0.5) return 0.075;
    if (x >= SUSP_X_MIN && x <= SUSP_X_MAX && z >= -58.0 && z <= 58.0) return 0.065;
    if (Math.abs(x) <= 11.0 && z >= -95.0 && z <= 95.0) return 0.06;
    return 0.0;
  }

  /**
   * Pure deterministic ground query (works in pure Node without Three.js).
   * Returns { height, roadDecalLift, normal: { x, y, z }, surface, grip, roughness }.
   */
  function getGroundInfo(x, z) {
    const px = Number.isFinite(x) ? x : 0.0;
    const pz = Number.isFinite(z) ? z : 0.0;
    const height = sampleHeight(px, pz);

    const eps = 0.25;
    const hL = sampleHeight(px - eps, pz);
    const hR = sampleHeight(px + eps, pz);
    const hD = sampleHeight(px, pz - eps);
    const hU = sampleHeight(px, pz + eps);

    const nx = hL - hR;
    const ny = 2.0 * eps;
    const nz = hD - hU;
    const invLen = 1.0 / Math.hypot(nx, ny, nz);

    const surf = sampleSurface(px, pz);
    return {
      height: height,
      roadDecalLift: sampleRoadDecalLift(px, pz),
      normal: {
        x: nx * invLen,
        y: ny * invLen,
        z: nz * invLen
      },
      surface: surf.surface,
      grip: surf.grip,
      roughness: surf.roughness
    };
  }

  /**
   * Static OBB/AABB colliders matching every rendered barrier, wall, pillar, gantry footing, and ramp rail.
   */
  function createColliders() {
    return [
      // Heavy North Crash Wall at end of High-Speed Straight
      {
        id: 'crash_wall_north',
        type: 'crash_wall',
        cx: 0.0, cy: 2.2, cz: -96.5,
        hx: 11.5, hy: 2.2, hz: 1.6,
        yaw: 0.0, solid: true,
        label: 'Frontal Impact Wall'
      },
      // Side-Impact Steel Pillars (East of central straight)
      {
        id: 'impact_pillar_1',
        type: 'pillar',
        cx: 15.0, cy: 2.4, cz: -20.0,
        hx: 0.52, hy: 2.4, hz: 0.52,
        yaw: 0.0, solid: true,
        label: 'Side Impact Pillar 1'
      },
      {
        id: 'impact_pillar_2',
        type: 'pillar',
        cx: 15.0, cy: 2.4, cz: -4.0,
        hx: 0.52, hy: 2.4, hz: 0.52,
        yaw: 0.0, solid: true,
        label: 'Side Impact Pillar 2'
      },
      {
        id: 'impact_pillar_3',
        type: 'pillar',
        cx: 15.0, cy: 2.4, cz: 12.0,
        hx: 0.52, hy: 2.4, hz: 0.52,
        yaw: 0.0, solid: true,
        label: 'Side Impact Pillar 3'
      },
      // Slalom Bollards (West of central straight)
      {
        id: 'slalom_bollard_1',
        type: 'bollard',
        cx: -17.0, cy: 0.9, cz: 8.0,
        hx: 0.48, hy: 0.9, hz: 0.48,
        yaw: 0.0, solid: true,
        label: 'Slalom Marker 1'
      },
      {
        id: 'slalom_bollard_2',
        type: 'bollard',
        cx: -17.0, cy: 0.9, cz: 22.0,
        hx: 0.48, hy: 0.9, hz: 0.48,
        yaw: 0.0, solid: true,
        label: 'Slalom Marker 2'
      },
      {
        id: 'slalom_bollard_3',
        type: 'bollard',
        cx: -17.0, cy: 0.9, cz: 36.0,
        hx: 0.48, hy: 0.9, hz: 0.48,
        yaw: 0.0, solid: true,
        label: 'Slalom Marker 3'
      },
      // Overhead Gantry Footings (clear of the 22m asphalt lane)
      {
        id: 'gantry_north_west',
        type: 'gantry_column',
        cx: -13.2, cy: 3.5, cz: -48.0,
        hx: 0.85, hy: 3.5, hz: 0.85,
        yaw: 0.0, solid: true,
        label: 'Portico Norte Oeste'
      },
      {
        id: 'gantry_north_east',
        type: 'gantry_column',
        cx: 13.2, cy: 3.5, cz: -48.0,
        hx: 0.85, hy: 3.5, hz: 0.85,
        yaw: 0.0, solid: true,
        label: 'Portico Norte Leste'
      },
      {
        id: 'gantry_south_west',
        type: 'gantry_column',
        cx: -13.2, cy: 3.5, cz: 58.0,
        hx: 0.85, hy: 3.5, hz: 0.85,
        yaw: 0.0, solid: true,
        label: 'Portico Sul Oeste'
      },
      {
        id: 'gantry_south_east',
        type: 'gantry_column',
        cx: 13.2, cy: 3.5, cz: 58.0,
        hx: 0.85, hy: 3.5, hz: 0.85,
        yaw: 0.0, solid: true,
        label: 'Portico Sul Leste'
      },
      // Jump Ramp & Landing Deck Side Safety Rails
      {
        id: 'ramp_side_west',
        type: 'ramp_side',
        cx: RAMP_X_MIN - 0.35, cy: 2.0, cz: 27.0,
        hx: 0.35, hy: 2.0, hz: 11.2,
        yaw: 0.0, solid: true,
        label: 'Ramp Guardrail West'
      },
      {
        id: 'ramp_side_east',
        type: 'ramp_side',
        cx: RAMP_X_MAX + 0.35, cy: 2.0, cz: 27.0,
        hx: 0.35, hy: 2.0, hz: 11.2,
        yaw: 0.0, solid: true,
        label: 'Ramp Guardrail East'
      },
      {
        id: 'deck_side_west',
        type: 'ramp_side',
        cx: RAMP_X_MIN - 0.35, cy: 1.8, cz: -20.0,
        hx: 0.35, hy: 1.8, hz: 14.2,
        yaw: 0.0, solid: true,
        label: 'Guarda-Corpo Plataforma Oeste'
      },
      {
        id: 'deck_side_east',
        type: 'ramp_side',
        cx: RAMP_X_MAX + 0.35, cy: 1.8, cz: -20.0,
        hx: 0.35, hy: 1.8, hz: 14.2,
        yaw: 0.0, solid: true,
        label: 'Guarda-Corpo Plataforma Leste'
      },
      // Telemetry Observation Tower Base
      {
        id: 'telemetry_tower_base',
        type: 'structure',
        cx: 58.0, cy: 4.5, cz: -58.0,
        hx: 4.2, hy: 4.5, hz: 4.2,
        yaw: 0.0, solid: true,
        label: 'Telemetry Tower'
      },
      // Perimeter Concrete Jersey Barriers (260m x 260m arena)
      {
        id: 'perimeter_north',
        type: 'barrier',
        cx: 0.0, cy: 1.2, cz: -129.0,
        hx: 130.0, hy: 1.2, hz: 1.0,
        yaw: 0.0, solid: true,
        label: 'Barreira Perimetro Norte'
      },
      {
        id: 'perimeter_south',
        type: 'barrier',
        cx: 0.0, cy: 1.2, cz: 129.0,
        hx: 130.0, hy: 1.2, hz: 1.0,
        yaw: 0.0, solid: true,
        label: 'Barreira Perimetro Sul'
      },
      {
        id: 'perimeter_east',
        type: 'barrier',
        cx: 129.0, cy: 1.2, cz: 0.0,
        hx: 1.0, hy: 1.2, hz: 130.0,
        yaw: 0.0, solid: true,
        label: 'Barreira Perimetro Leste'
      },
      {
        id: 'perimeter_west',
        type: 'barrier',
        cx: -129.0, cy: 1.2, cz: 0.0,
        hx: 1.0, hy: 1.2, hz: 130.0,
        yaw: 0.0, solid: true,
        label: 'Barreira Perimetro Oeste'
      }
    ];
  }

  /**
   * HUD zone metadata.
   */
  function createZones() {
    return [
      { id: 'impact_zone', name: 'IMPACT ZONE', x: 0, z: -48, radius: 46 },
      { id: 'suspension_strip', name: 'SUSPENSION TRACK', x: 32, z: 0, radius: 34 },
      { id: 'jump_ramp', name: 'JUMP RAMP', x: -36, z: 0, radius: 36 },
      { id: 'mixed_circuit', name: 'DIRT/TARMAC CIRCUIT', x: 106, z: 0, radius: 44 },
      { id: 'central_patio', name: 'CENTRAL YARD', x: 0, z: 22, radius: 40 }
    ];
  }

  /**
   * Player spawn, parked target car (for head-on/T-bone crash tests),
   * and moving target car loop waypoints (clear of all static colliders).
   * Convention: yaw = 0 faces -Z (North, directly down the high-speed impact lane).
   */
  function createSpawns() {
    return {
      player: { x: 0.0, y: 0.65, z: 62.0, yaw: 0.0 },
      targetParked: { x: 0.0, y: 0.65, z: -24.0, yaw: Math.PI * 0.5 },
      targetPath: [
        { x: 0.0, z: -72.0, targetSpeed: 18.0 },
        { x: -16.0, z: -82.0, targetSpeed: 16.0 },
        { x: -68.0, z: -86.0, targetSpeed: 22.0 },
        { x: -102.0, z: -64.0, targetSpeed: 20.0 },
        { x: -106.0, z: 0.0, targetSpeed: 26.0 },
        { x: -102.0, z: 72.0, targetSpeed: 20.0 },
        { x: -62.0, z: 104.0, targetSpeed: 18.0 },
        { x: 0.0, z: 106.0, targetSpeed: 18.0 },
        { x: 0.0, z: 76.0, targetSpeed: 22.0 },
        { x: 0.0, z: 12.0, targetSpeed: 26.0 },
        { x: 0.0, z: -40.0, targetSpeed: 22.0 }
      ]
    };
  }

  // ---------------------------------------------------------------------------
  // Sculpted 3D Proving Ground Builder (Browser / Three.js)
  // ---------------------------------------------------------------------------

  function makeMat(opts) {
    if (typeof registry.PSXPipeline !== 'undefined' && registry.PSXPipeline && registry.PSXPipeline.makePSXMaterial) {
      return registry.PSXPipeline.makePSXMaterial(opts);
    }
    return new THREE.MeshLambertMaterial(opts || {});
  }

  function markDisposable(tex) {
    if (tex) {
      tex.userData = Object.assign({}, tex.userData, { disposable: true });
    }
    return tex;
  }

  function cloneDisposable(texFactory, baseTex, rx, ry) {
    if (!texFactory || !baseTex) return null;
    return markDisposable(texFactory.cloneTiled(baseTex, rx, ry));
  }

  function makeDisposableSign(texFactory, label, bg, fg, accent) {
    if (!texFactory || typeof texFactory.makeSignTexture !== 'function') return null;
    return markDisposable(texFactory.makeSignTexture(label, bg, fg, accent));
  }

  function applyShadows(obj, cast, receive) {
    if (!obj) return obj;
    if (obj.isMesh) {
      obj.castShadow = !!cast;
      obj.receiveShadow = !!receive;
    } else if (typeof obj.traverse === 'function') {
      obj.traverse(function (child) {
        if (child && child.isMesh) {
          child.castShadow = !!cast;
          child.receiveShadow = !!receive;
        }
      });
    }
    return obj;
  }

  /**
   * Generates a displaced BufferGeometry grid directly sampled from getGroundInfo(x, z)
   * so the rendered suspension strip matches physics heights exactly.
   */
  function buildSuspensionStripMesh(texFactory) {
    const segX = 24;
    const segZ = 140;
    const x0 = SUSP_X_MIN;
    const x1 = SUSP_X_MAX;
    const z0 = -58.0;
    const z1 = 58.0;

    const vertsX = segX + 1;
    const vertsZ = segZ + 1;
    const count = vertsX * vertsZ;
    const positions = new Float32Array(count * 3);
    const uvs = new Float32Array(count * 2);
    const indices = [];

    let ptr = 0;
    let uvPtr = 0;
    for (let iz = 0; iz <= segZ; iz++) {
      const tz = iz / segZ;
      const wz = z0 + tz * (z1 - z0);
      for (let ix = 0; ix <= segX; ix++) {
        const tx = ix / segX;
        const wx = x0 + tx * (x1 - x0);
        const h = sampleHeight(wx, wz);
        positions[ptr++] = wx;
        positions[ptr++] = h + 0.065;
        positions[ptr++] = wz;

        uvs[uvPtr++] = tx * 3.0;
        uvs[uvPtr++] = tz * 22.0;
      }
    }

    for (let iz = 0; iz < segZ; iz++) {
      for (let ix = 0; ix < segX; ix++) {
        const a = iz * vertsX + ix;
        const b = a + 1;
        const c = (iz + 1) * vertsX + ix;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();

    const mat = makeMat({
      map: cloneDisposable(texFactory, texFactory.gridConcrete, 1, 1),
      color: 0xd6d2c6,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'suspension_strip_surface';
    mesh.receiveShadow = true;
    return mesh;
  }

  /**
   * Builds the outer mixed asphalt/dirt rounded-rectangle track ribbon + apex curbing.
   */
  function buildOuterLoopGroup(texFactory) {
    const group = new THREE.Group();
    group.name = 'outer_mixed_loop';

    // Sample centerline points around rounded rectangle perimeter
    const pts = [];
    const bx = LOOP_HALF_X - LOOP_CORNER_R;
    const bz = LOOP_HALF_Z - LOOP_CORNER_R;
    const corners = [
      { cx: bx, cz: -bz, a0: -Math.PI * 0.5, a1: 0.0 },        // NE
      { cx: bx, cz: bz, a0: 0.0, a1: Math.PI * 0.5 },          // SE
      { cx: -bx, cz: bz, a0: Math.PI * 0.5, a1: Math.PI },     // SW
      { cx: -bx, cz: -bz, a0: Math.PI, a1: Math.PI * 1.5 }     // NW
    ];

    const cornerSteps = 10;
    const straightSteps = 12;

    for (let ci = 0; ci < 4; ci++) {
      const c = corners[ci];
      const next = corners[(ci + 1) % 4];
      // Arc
      for (let s = 0; s < cornerSteps; s++) {
        const a = c.a0 + (c.a1 - c.a0) * (s / cornerSteps);
        const nx = Math.cos(a);
        const nz = Math.sin(a);
        pts.push({
          x: c.cx + nx * LOOP_CORNER_R,
          z: c.cz + nz * LOOP_CORNER_R,
          nx: nx,
          nz: nz
        });
      }
      // Straight to next corner start
      const sx0 = c.cx + Math.cos(c.a1) * LOOP_CORNER_R;
      const sz0 = c.cz + Math.sin(c.a1) * LOOP_CORNER_R;
      const sx1 = next.cx + Math.cos(next.a0) * LOOP_CORNER_R;
      const sz1 = next.cz + Math.sin(next.a0) * LOOP_CORNER_R;
      const onx = Math.cos(c.a1);
      const onz = Math.sin(c.a1);
      for (let s = 0; s < straightSteps; s++) {
        const t = s / straightSteps;
        pts.push({
          x: sx0 + (sx1 - sx0) * t,
          z: sz0 + (sz1 - sz0) * t,
          nx: onx,
          nz: onz
        });
      }
    }

    const asphaltPos = [];
    const asphaltUv = [];
    const dirtPos = [];
    const dirtUv = [];

    let accumDist = 0;
    for (let i = 0; i < pts.length; i++) {
      const p0 = pts[i];
      const p1 = pts[(i + 1) % pts.length];
      const segLen = Math.hypot(p1.x - p0.x, p1.z - p0.z);
      const v0 = accumDist / 12.0;
      const v1 = (accumDist + segLen) / 12.0;
      accumDist += segLen;

      const midX = 0.5 * (p0.x + p1.x);
      const midZ = 0.5 * (p0.z + p1.z);
      const dirt = isDirtSection(midX, midZ);

      const hw = LOOP_HALF_WIDTH;
      const x0i = p0.x - p0.nx * hw, z0i = p0.z - p0.nz * hw;
      const x0o = p0.x + p0.nx * hw, z0o = p0.z + p0.nz * hw;
      const x1i = p1.x - p1.nx * hw, z1i = p1.z - p1.nz * hw;
      const x1o = p1.x + p1.nx * hw, z1o = p1.z + p1.nz * hw;

      const y0i = sampleHeight(x0i, z0i) + 0.075;
      const y0o = sampleHeight(x0o, z0o) + 0.075;
      const y1i = sampleHeight(x1i, z1i) + 0.075;
      const y1o = sampleHeight(x1o, z1o) + 0.075;

      const targetPos = dirt ? dirtPos : asphaltPos;
      const targetUv = dirt ? dirtUv : asphaltUv;

      // Two triangles (CCW facing +Y)
      targetPos.push(
        x0i, y0i, z0i, x1o, y1o, z1o, x0o, y0o, z0o,
        x0i, y0i, z0i, x1i, y1i, z1i, x1o, y1o, z1o
      );
      targetUv.push(
        0, v0, 1, v1, 1, v0,
        0, v0, 0, v1, 1, v1
      );
    }

    function addRibbon(posArr, uvArr, tex, colorHex) {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
      g.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
      g.computeVertexNormals();
      const m = makeMat({
        map: tex,
        color: colorHex,
        polygonOffset: true,
        polygonOffsetFactor: -3,
        polygonOffsetUnits: -6
      });
      const mesh = new THREE.Mesh(g, m);
      mesh.receiveShadow = true;
      group.add(mesh);
    }

    addRibbon(asphaltPos, asphaltUv, cloneDisposable(texFactory, texFactory.asphalt, 1, 1), 0xffffff);
    addRibbon(dirtPos, dirtUv, cloneDisposable(texFactory, texFactory.dirt, 1, 1), 0xffffff);

    // Sculpted raised inner apex curbing on the 4 corners
    const curbPos = [];
    const curbUv = [];
    for (let ci = 0; ci < 4; ci++) {
      const c = corners[ci];
      const rIn = LOOP_CORNER_R - LOOP_HALF_WIDTH - 1.3;
      const rOut = LOOP_CORNER_R - LOOP_HALF_WIDTH;
      for (let s = 0; s < cornerSteps; s++) {
        const a0 = c.a0 + (c.a1 - c.a0) * (s / cornerSteps);
        const a1 = c.a0 + (c.a1 - c.a0) * ((s + 1) / cornerSteps);
        const c0 = Math.cos(a0), s0 = Math.sin(a0);
        const c1 = Math.cos(a1), s1 = Math.sin(a1);
        curbPos.push(
          c.cx + c0 * rIn, 0.14, c.cz + s0 * rIn,
          c.cx + c1 * rOut, 0.085, c.cz + s1 * rOut,
          c.cx + c0 * rOut, 0.085, c.cz + s0 * rOut,

          c.cx + c0 * rIn, 0.16, c.cz + s0 * rIn,
          c.cx + c1 * rIn, 0.16, c.cz + s1 * rIn,
          c.cx + c1 * rOut, 0.085, c.cz + s1 * rOut
        );
        curbUv.push(0, s, 1, s + 1, 1, s, 0, s, 0, s + 1, 1, s + 1);
      }
    }
    const curbGeo = new THREE.BufferGeometry();
    curbGeo.setAttribute('position', new THREE.Float32BufferAttribute(curbPos, 3));
    curbGeo.setAttribute('uv', new THREE.Float32BufferAttribute(curbUv, 2));
    curbGeo.computeVertexNormals();
    const curbMesh = new THREE.Mesh(curbGeo, makeMat({ map: cloneDisposable(texFactory, texFactory.curbRedWhite, 1, 1), polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -8 }));
    curbMesh.receiveShadow = true;
    group.add(curbMesh);

    return group;
  }

  /**
   * Builds the sculpted Jump Ramp + Landing Deck with ExtrudeGeometry side profile,
   * exact physics-matched top deck, concrete piers, and safety rails.
   */
  function buildJumpRampGroup(texFactory) {
    const group = new THREE.Group();
    group.name = 'jump_ramp_complex';

    const concreteMat = makeMat({ map: cloneDisposable(texFactory, texFactory.concreteBarrier, 1, 1) });
    const deckMat = makeMat({ map: cloneDisposable(texFactory, texFactory.gridConcrete, 2, 4) });
    const hazardMat = makeMat({ map: cloneDisposable(texFactory, texFactory.hazard, 4, 1) });
    const steelMat = makeMat({ map: cloneDisposable(texFactory, texFactory.gantrySteel, 2, 1) });

    // 1. Extruded Launch Wedge Profile (in YZ plane, extruded across X width)
    const rampShape = new THREE.Shape();
    rampShape.moveTo(15.2, 0);
    rampShape.lineTo(38.0, 0);
    // Sample smooth curve matching sampleHeight()
    for (let z = 37.0; z >= 16.0; z -= 1.0) {
      rampShape.lineTo(z, sampleHeight(RAMP_X_MID, z));
    }
    rampShape.lineTo(15.2, 0);

    const rampExtrude = new THREE.ExtrudeGeometry(rampShape, {
      depth: RAMP_X_MAX - RAMP_X_MIN,
      bevelEnabled: false,
      steps: 4
    });
    // Rotate so shape X (which holds z coords) maps to world Z, shape Y maps to world Y, extrusion depth maps to world X
    rampExtrude.rotateY(-Math.PI * 0.5);
    rampExtrude.translate(RAMP_X_MAX, 0, 0);
    // Wait: rotateY(-PI/2) maps (x, y, z) -> (-z, y, x). Let's verify:
    // Shape has (sX=zWorld, sY=yWorld) extruded along +Z from 0 to width (14).
    // After rotateY(-PI/2): newX = -oldZ (in [-14, 0]), newY = oldY, newZ = oldX (in [15.2, 38]).
    // Translating by (+RAMP_X_MAX = -29) places newX in [-43, -29]! Exact!
    group.add(new THREE.Mesh(rampExtrude, deckMat));

    // Hazard stripe fascia on launch lip face
    const lipBar = new THREE.Mesh(new THREE.BoxGeometry(RAMP_X_MAX - RAMP_X_MIN + 0.2, 0.55, 0.35), hazardMat);
    lipBar.position.set(RAMP_X_MID, 3.32, 15.85);
    group.add(lipBar);

    // 2. Extruded Landing Deck + Catch Lip + Exit Descent Profile
    const deckShape = new THREE.Shape();
    deckShape.moveTo(-50.0, 0);
    deckShape.lineTo(-3.5, 0);
    for (let z = -4.0; z >= -50.0; z -= 1.5) {
      deckShape.lineTo(z, sampleHeight(RAMP_X_MID, z));
    }
    deckShape.lineTo(-50.0, 0);

    const deckExtrude = new THREE.ExtrudeGeometry(deckShape, {
      depth: RAMP_X_MAX - RAMP_X_MIN,
      bevelEnabled: false,
      steps: 4
    });
    deckExtrude.rotateY(-Math.PI * 0.5);
    deckExtrude.translate(RAMP_X_MAX, 0, 0);
    group.add(new THREE.Mesh(deckExtrude, deckMat));

    // 3. Sculpted Side Guardrails along Launch Ramp & Landing Deck (matching colliders)
    const railProfile = new THREE.Shape();
    railProfile.moveTo(-0.32, 0);
    railProfile.lineTo(0.32, 0);
    railProfile.lineTo(0.22, 0.72);
    railProfile.lineTo(-0.22, 0.72);
    railProfile.closePath();

    function addSlopedRail(xPos, zStart, zEnd, yStart, yEnd) {
      const len = Math.hypot(zEnd - zStart, yEnd - yStart);
      const geo = new THREE.ExtrudeGeometry(railProfile, { depth: len, bevelEnabled: false });
      const mesh = new THREE.Mesh(geo, concreteMat);
      mesh.position.set(xPos, yStart, zStart);
      const pitch = Math.atan2(yEnd - yStart, zEnd - zStart);
      // Extrusion runs along +Z; rotate around X to align with (zEnd - zStart, yEnd - yStart)
      if (zEnd < zStart) {
        mesh.rotation.y = Math.PI;
        mesh.rotation.x = Math.atan2(yEnd - yStart, zStart - zEnd);
      } else {
        mesh.rotation.x = -pitch;
      }
      group.add(mesh);

      // Top steel handrail bar
      const bar = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.14, len), steelMat);
      bar.position.set(xPos, 0.5 * (yStart + yEnd) + 0.92, 0.5 * (zStart + zEnd));
      bar.rotation.x = -Math.atan2(yEnd - yStart, zEnd - zStart);
      group.add(bar);
    }

    // Launch ramp guardrails
    addSlopedRail(RAMP_X_MIN - 0.35, 38.0, 16.0, 0.0, 3.6);
    addSlopedRail(RAMP_X_MAX + 0.35, 38.0, 16.0, 0.0, 3.6);
    // Landing deck guardrails
    addSlopedRail(RAMP_X_MIN - 0.35, -6.0, -34.0, 2.4, 2.4);
    addSlopedRail(RAMP_X_MAX + 0.35, -6.0, -34.0, 2.4, 2.4);

    // Painted launch sign next to ramp entry
    const signTex = makeDisposableSign(texFactory, 'JUMP', '#1d2228', '#f0ead6', '#e0b020');
    const signPost = new THREE.Group();
    const postL = new THREE.Mesh(new THREE.CylinderGeometry(0.12, 0.14, 3.4, 6), steelMat);
    postL.position.set(-1.3, 1.7, 0);
    const postR = postL.clone();
    postR.position.set(1.3, 1.7, 0);
    const board = new THREE.Mesh(new THREE.BoxGeometry(3.2, 1.4, 0.18), makeMat({ map: signTex }));
    board.position.set(0, 2.9, 0);
    signPost.add(postL, postR, board);
    signPost.position.set(RAMP_X_MAX + 2.6, 0, 39.0);
    group.add(signPost);

    return group;
  }

  /**
   * Builds the heavy Hazard Crash Wall at z = -95 with extruded concrete buttresses,
   * hazard chevron impact face, LatheGeometry tire cushions, and rooftop beacons.
   */
  function buildCrashWall(texFactory) {
    const group = new THREE.Group();
    group.name = 'north_crash_wall';
    group.position.set(0, 0, -96.5);

    const hazardMat = makeMat({ map: cloneDisposable(texFactory, texFactory.hazard, 7, 2) });
    const concreteMat = makeMat({ map: cloneDisposable(texFactory, texFactory.concreteBarrier, 3, 2) });
    const tireMat = makeMat({ map: cloneDisposable(texFactory, texFactory.tireTread, 2, 1) });
    const beaconMat = makeMat({ color: 0xe66a1e, emissive: 0x6b2200 });

    // Sculpted trapezoidal impact block (ExtrudeGeometry cross-section)
    const wallProfile = new THREE.Shape();
    wallProfile.moveTo(-1.6, 0);
    wallProfile.lineTo(1.6, 0);
    wallProfile.lineTo(1.6, 4.4);
    wallProfile.lineTo(-1.1, 4.4);
    wallProfile.lineTo(-1.6, 3.6);
    wallProfile.closePath();

    const wallGeo = new THREE.ExtrudeGeometry(wallProfile, { depth: 23.0, bevelEnabled: false });
    wallGeo.rotateY(-Math.PI * 0.5);
    wallGeo.translate(11.5, 0, 0);
    group.add(new THREE.Mesh(wallGeo, concreteMat));

    // Front hazard-striped steel impact plate
    const frontPlate = new THREE.Mesh(new THREE.PlaneGeometry(22.4, 3.6, 12, 3), hazardMat);
    frontPlate.position.set(0, 2.2, 1.63);
    group.add(frontPlate);

    // Rear angled concrete buttresses
    const buttressShape = new THREE.Shape();
    buttressShape.moveTo(0, 0);
    buttressShape.lineTo(2.8, 0);
    buttressShape.lineTo(0, 4.2);
    buttressShape.closePath();
    const buttressGeo = new THREE.ExtrudeGeometry(buttressShape, { depth: 0.9, bevelEnabled: false });
    buttressGeo.rotateY(Math.PI * 0.5);
    for (let bx = -9.0; bx <= 9.0; bx += 4.5) {
      const b = new THREE.Mesh(buttressGeo, concreteMat);
      b.position.set(bx - 0.45, 0, -1.6);
      group.add(b);
    }

    // LatheGeometry rubber tire cushions along lower base of wall
    const tirePts = [
      new THREE.Vector2(0.24, 0.0),
      new THREE.Vector2(0.46, 0.06),
      new THREE.Vector2(0.50, 0.22),
      new THREE.Vector2(0.46, 0.38),
      new THREE.Vector2(0.24, 0.42)
    ];
    const tireGeo = new THREE.LatheGeometry(tirePts, 10);
    for (let tx = -9.5; tx <= 9.5; tx += 2.375) {
      const t1 = new THREE.Mesh(tireGeo, tireMat);
      t1.position.set(tx, 0.0, 2.02);
      const t2 = t1.clone();
      t2.position.set(tx, 0.43, 2.02);
      group.add(t1, t2);
    }

    // Warning beacon pods atop wall
    for (let lx = -9.0; lx <= 9.0; lx += 9.0) {
      const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.1, 0.14, 0.65, 6), concreteMat);
      mast.position.set(lx, 4.72, 0.8);
      const lamp = new THREE.Mesh(new THREE.OctahedronGeometry(0.26, 0), beaconMat);
      lamp.position.set(lx, 5.15, 0.8);
      group.add(mast, lamp);
    }

    return group;
  }

  /**
   * Builds a sculpted overhead steel telemetry gantry spanning the high-speed straight.
   */
  function buildOverheadGantry(texFactory, zPos, signLabel) {
    const group = new THREE.Group();
    group.position.set(0, 0, zPos);

    const concreteMat = makeMat({ map: cloneDisposable(texFactory, texFactory.concreteBarrier, 1, 1) });
    const steelMat = makeMat({ map: cloneDisposable(texFactory, texFactory.gantrySteel, 1, 3) });
    const beamMat = makeMat({ map: cloneDisposable(texFactory, texFactory.gantrySteel, 6, 1) });
    const hazardMat = makeMat({ map: cloneDisposable(texFactory, texFactory.hazard, 1, 1) });

    // Tapered concrete footings (LatheGeometry 4-sided pyramid frustum)
    const footPts = [
      new THREE.Vector2(1.05, 0.0),
      new THREE.Vector2(0.82, 1.1),
      new THREE.Vector2(0.55, 1.35)
    ];
    const footGeo = new THREE.LatheGeometry(footPts, 4);
    footGeo.rotateY(Math.PI * 0.25);

    const sideXs = [-13.2, 13.2];
    for (let i = 0; i < sideXs.length; i++) {
      const sx = sideXs[i];
      const foot = new THREE.Mesh(footGeo, concreteMat);
      foot.position.set(sx, 0, 0);
      group.add(foot);

      // Twin vertical steel truss chords
      const colA = new THREE.Mesh(new THREE.BoxGeometry(0.38, 6.4, 0.38), steelMat);
      colA.position.set(sx, 4.4, -0.45);
      const colB = colA.clone();
      colB.position.set(sx, 4.4, 0.45);
      group.add(colA, colB);

      // Diagonal truss cross-braces
      for (let by = 2.0; by <= 6.2; by += 1.4) {
        const brace = new THREE.Mesh(new THREE.BoxGeometry(0.14, 1.45, 0.14), steelMat);
        brace.position.set(sx, by, 0);
        brace.rotation.x = (Math.round(by) % 2 === 0) ? 0.58 : -0.58;
        group.add(brace);
      }

      // Hazard collar at eye level
      const collar = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.65, 1.35), hazardMat);
      collar.position.set(sx, 1.65, 0);
      group.add(collar);
    }

    // Overhead horizontal steel truss bridge (bottom + top chord)
    const lowerBeam = new THREE.Mesh(new THREE.BoxGeometry(27.6, 0.42, 1.25), beamMat);
    lowerBeam.position.set(0, 6.7, 0);
    const upperBeam = new THREE.Mesh(new THREE.BoxGeometry(27.6, 0.36, 1.25), beamMat);
    upperBeam.position.set(0, 7.65, 0);
    group.add(lowerBeam, upperBeam);

    // Truss webbing across overhead span
    for (let bx = -11.0; bx <= 11.0; bx += 2.2) {
      const strut = new THREE.Mesh(new THREE.BoxGeometry(0.16, 1.15, 0.16), steelMat);
      strut.position.set(bx, 7.18, 0.52);
      strut.rotation.z = (Math.round(bx) % 2 === 0) ? 0.62 : -0.62;
      group.add(strut);
    }

    // Painted overhead sign board
    const signTex = makeDisposableSign(texFactory, signLabel, '#1b2026', '#f2ecd8', '#dfb21e');
    const signMat = makeMat({ map: signTex });
    const signBox = new THREE.Mesh(new THREE.BoxGeometry(8.4, 1.65, 0.32), signMat);
    signBox.position.set(0, 7.15, 0.72);
    group.add(signBox);

    return group;
  }

  /**
   * Builds a sculpted Side-Impact Steel Pillar using LatheGeometry plinth + fluted steel column.
   */
  function buildImpactPillar(texFactory, x, z) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);

    const concreteMat = makeMat({ map: cloneDisposable(texFactory, texFactory.concreteBarrier, 1, 1) });
    const steelMat = makeMat({ map: cloneDisposable(texFactory, texFactory.rustChassis, 1, 3) });
    const hazardMat = makeMat({ map: cloneDisposable(texFactory, texFactory.hazard, 2, 1) });

    // Tapered octagonal concrete plinth via LatheGeometry
    const plinthPts = [
      new THREE.Vector2(0.76, 0.0),
      new THREE.Vector2(0.68, 0.25),
      new THREE.Vector2(0.56, 0.62),
      new THREE.Vector2(0.46, 0.70)
    ];
    const plinth = new THREE.Mesh(new THREE.LatheGeometry(plinthPts, 8), concreteMat);
    group.add(plinth);

    // Fluted steel impact shaft
    const shaftPts = [
      new THREE.Vector2(0.42, 0.68),
      new THREE.Vector2(0.36, 0.76),
      new THREE.Vector2(0.36, 4.55),
      new THREE.Vector2(0.44, 4.65),
      new THREE.Vector2(0.28, 4.85),
      new THREE.Vector2(0.0, 4.90)
    ];
    const shaft = new THREE.Mesh(new THREE.LatheGeometry(shaftPts, 8), steelMat);
    group.add(shaft);

    // High-visibility hazard band at car bumper/door height
    const band = new THREE.Mesh(new THREE.CylinderGeometry(0.39, 0.39, 1.15, 8), hazardMat);
    band.position.set(0, 1.35, 0);
    group.add(band);

    return group;
  }

  /**
   * Builds a sculpted Slalom Bollard using LatheGeometry.
   */
  function buildSlalomBollard(texFactory, x, z) {
    const pts = [
      new THREE.Vector2(0.50, 0.0),
      new THREE.Vector2(0.44, 0.22),
      new THREE.Vector2(0.32, 0.36),
      new THREE.Vector2(0.28, 1.55),
      new THREE.Vector2(0.20, 1.75),
      new THREE.Vector2(0.0, 1.80)
    ];
    const geo = new THREE.LatheGeometry(pts, 8);
    const mat = makeMat({ map: cloneDisposable(texFactory, texFactory.hazard, 2, 2) });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(x, 0, z);
    return mesh;
  }

  /**
   * Builds painted distance marker boards (50m / 100m / 150m) along the straight.
   */
  function buildDistanceMarker(texFactory, x, z, label) {
    const group = new THREE.Group();
    group.position.set(x, 0, z);
    const steelMat = makeMat({ map: cloneDisposable(texFactory, texFactory.gantrySteel, 1, 2) });
    const signTex = makeDisposableSign(texFactory, label, '#f0ead6', '#181b1f', '#b43a2c');

    const post = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.12, 2.7, 6), steelMat);
    post.position.set(0, 1.35, 0);
    const foot = new THREE.Mesh(new THREE.CylinderGeometry(0.24, 0.34, 0.28, 6), makeMat({ map: texFactory.concreteBarrier }));
    foot.position.set(0, 0.14, 0);
    const panel = new THREE.Mesh(new THREE.BoxGeometry(2.3, 1.15, 0.16), makeMat({ map: signTex }));
    panel.position.set(0, 2.35, 0);

    group.add(post, foot, panel);
    return group;
  }

  /**
   * Builds the brutalist PSX Telemetry Observation Tower landmark at (58, 0, -58).
   */
  function buildTelemetryTower(texFactory) {
    const group = new THREE.Group();
    group.name = 'telemetry_tower';
    group.position.set(58.0, 0, -58.0);

    const concreteMat = makeMat({ map: cloneDisposable(texFactory, texFactory.concreteBarrier, 2, 3) });
    const steelMat = makeMat({ map: cloneDisposable(texFactory, texFactory.gantrySteel, 2, 2) });
    const glassMat = makeMat({ map: texFactory.glass, color: 0xaad0e6, shininess: 40 });
    const accentMat = makeMat({ color: 0xb83c2a });

    // Brutalist concrete core shaft (ExtrudeGeometry octagonal profile)
    const coreShape = new THREE.Shape();
    const r = 3.2;
    for (let i = 0; i < 8; i++) {
      const a = (i / 8) * Math.PI * 2 + Math.PI / 8;
      const px = Math.cos(a) * r;
      const py = Math.sin(a) * r;
      if (i === 0) coreShape.moveTo(px, py);
      else coreShape.lineTo(px, py);
    }
    coreShape.closePath();
    const coreGeo = new THREE.ExtrudeGeometry(coreShape, { depth: 12.0, bevelEnabled: false });
    coreGeo.rotateX(-Math.PI * 0.5);
    group.add(new THREE.Mesh(coreGeo, concreteMat));

    // Cantilevered brutalist control cabin at top
    const cabinPts = [
      new THREE.Vector2(3.1, 11.4),
      new THREE.Vector2(5.4, 12.6),
      new THREE.Vector2(5.4, 15.8),
      new THREE.Vector2(4.9, 16.4),
      new THREE.Vector2(0.0, 16.4)
    ];
    const cabin = new THREE.Mesh(new THREE.LatheGeometry(cabinPts, 8), concreteMat);
    group.add(cabin);

    // Wrap-around observation window band
    const winBand = new THREE.Mesh(new THREE.CylinderGeometry(5.48, 5.48, 1.85, 8), glassMat);
    winBand.position.set(0, 14.2, 0);
    group.add(winBand);

    // Rooftop telemetry antenna & dish (LatheGeometry)
    const mast = new THREE.Mesh(new THREE.CylinderGeometry(0.14, 0.28, 7.5, 6), steelMat);
    mast.position.set(0, 20.0, 0);
    const dishPts = [
      new THREE.Vector2(0.0, 0.0),
      new THREE.Vector2(0.8, 0.15),
      new THREE.Vector2(1.5, 0.65),
      new THREE.Vector2(1.65, 0.80)
    ];
    const dish = new THREE.Mesh(new THREE.LatheGeometry(dishPts, 10), accentMat);
    dish.position.set(1.4, 17.8, 1.4);
    dish.rotation.x = 0.7;
    dish.rotation.z = -0.5;
    group.add(mast, dish);

    return group;
  }

  /**
   * Builds the sculpted Jersey-barrier perimeter walls around the 260m x 260m arena.
   */
  function buildPerimeterBarriers(texFactory) {
    const group = new THREE.Group();
    group.name = 'perimeter_barriers';
    const wallMat = makeMat({ map: cloneDisposable(texFactory, texFactory.concreteBarrier, 36, 1) });

    // Authentic sloped Jersey-barrier cross-section
    const profile = new THREE.Shape();
    profile.moveTo(-0.95, 0);
    profile.lineTo(0.95, 0);
    profile.lineTo(0.85, 0.45);
    profile.lineTo(0.45, 1.05);
    profile.lineTo(0.36, 2.35);
    profile.lineTo(-0.36, 2.35);
    profile.lineTo(-0.45, 1.05);
    profile.lineTo(-0.85, 0.45);
    profile.closePath();

    const len = 258.0;
    const geoNS = new THREE.ExtrudeGeometry(profile, { depth: len, bevelEnabled: false, steps: 24 });
    geoNS.rotateY(Math.PI * 0.5);
    geoNS.translate(-len * 0.5, 0, 0);

    const north = new THREE.Mesh(geoNS, wallMat);
    north.position.set(0, 0, -129.0);
    const south = new THREE.Mesh(geoNS, wallMat);
    south.position.set(0, 0, 129.0);

    const geoEW = new THREE.ExtrudeGeometry(profile, { depth: len, bevelEnabled: false, steps: 24 });
    geoEW.translate(0, 0, -len * 0.5);

    const east = new THREE.Mesh(geoEW, wallMat);
    east.position.set(129.0, 0, 0);
    const west = new THREE.Mesh(geoEW, wallMat);
    west.position.set(-129.0, 0, 0);

    group.add(north, south, east, west);
    return group;
  }

  /**
   * Builds the full Proving Ground into `scene` (if provided) and returns
   * { getGroundInfo, colliders, zones, spawns, group }.
   * Safe to call with (null, null) in headless Node tests.
   */
  function buildTrack(scene, texFactory) {
    const colliders = createColliders();
    const zones = createZones();
    const spawns = createSpawns();

    if (!scene || typeof THREE === 'undefined') {
      return {
        getGroundInfo: getGroundInfo,
        colliders: colliders,
        zones: zones,
        spawns: spawns,
        group: null
      };
    }

    const tf = texFactory || (typeof registry.PSXPipeline !== 'undefined' ? registry.PSXPipeline.createTextureFactory() : null);
    const group = new THREE.Group();
    group.name = 'proving_ground_root';

    // 1. Subdivided 260m x 260m Grid Concrete Base Floor
    const floorGeo = new THREE.PlaneGeometry(ARENA_HALF * 2, ARENA_HALF * 2, 56, 56);
    floorGeo.rotateX(-Math.PI * 0.5);
    const floorMat = makeMat({
      map: cloneDisposable(tf, tf.gridConcrete, 36, 36),
      polygonOffset: true,
      polygonOffsetFactor: 2,
      polygonOffsetUnits: 2
    });
    const floorMesh = new THREE.Mesh(floorGeo, floorMat);
    floorMesh.name = 'grid_floor';
    floorMesh.receiveShadow = true;
    group.add(floorMesh);

    // 2. High-Speed North-South Asphalt Straight (x in [-11, 11], z in [-95, 95])
    const straightGeo = new THREE.PlaneGeometry(22, 190, 6, 38);
    straightGeo.rotateX(-Math.PI * 0.5);
    const straightMat = makeMat({
      map: cloneDisposable(tf, tf.asphalt, 2, 22),
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -4
    });
    const straightMesh = new THREE.Mesh(straightGeo, straightMat);
    straightMesh.position.set(0, 0.06, 0);
    straightMesh.name = 'high_speed_straight';
    straightMesh.receiveShadow = true;
    group.add(straightMesh);

    // 3. Outer Mixed Asphalt / Dirt Loop + Apex Curbs
    group.add(buildOuterLoopGroup(tf));

    // 4. Suspension & Articulation Strip + Side Curbs + Entrance Sign
    group.add(buildSuspensionStripMesh(tf));
    const curbProfile = new THREE.Shape();
    curbProfile.moveTo(-0.35, 0);
    curbProfile.lineTo(0.35, 0);
    curbProfile.lineTo(0.22, 0.24);
    curbProfile.lineTo(-0.22, 0.24);
    curbProfile.closePath();
    const curbGeo = new THREE.ExtrudeGeometry(curbProfile, { depth: 116, bevelEnabled: false, steps: 16 });
    const curbMat = makeMat({ map: cloneDisposable(tf, tf.curbRedWhite, 1, 24) });
    const suspCurbL = applyShadows(new THREE.Mesh(curbGeo, curbMat), true, true);
    suspCurbL.position.set(SUSP_X_MIN - 0.35, 0, -58.0);
    const suspCurbR = applyShadows(new THREE.Mesh(curbGeo, curbMat), true, true);
    suspCurbR.position.set(SUSP_X_MAX + 0.35, 0, -58.0);
    group.add(suspCurbL, suspCurbR);

    // Suspension strip sign board (placed at outer lane edge, mirroring JUMP sign)
    group.add(applyShadows(buildDistanceMarker(tf, SUSP_X_MAX + 2.2, 60.5, 'SUSPENSION'), true, true));

    // 5. Jump Ramp + Landing Deck Complex
    group.add(applyShadows(buildJumpRampGroup(tf), true, true));

    // 6. Heavy North Crash Wall at z = -95
    group.add(applyShadows(buildCrashWall(tf), true, true));

    // 7. Overhead Steel Telemetry Gantries
    group.add(applyShadows(buildOverheadGantry(tf, -48.0, 'IMPACT ZONE'), true, true));
    group.add(applyShadows(buildOverheadGantry(tf, 58.0, 'TEST TRACK'), true, true));

    // 8. Painted Distance Marker Boards (50m, 100m, 150m from crash wall at z = -95)
    const markers = [
      { z: -45.0, label: '50m' },
      { z: 5.0, label: '100m' },
      { z: 55.0, label: '150m' }
    ];
    for (let i = 0; i < markers.length; i++) {
      group.add(applyShadows(buildDistanceMarker(tf, -13.0, markers[i].z, markers[i].label), true, true));
      group.add(applyShadows(buildDistanceMarker(tf, 13.0, markers[i].z, markers[i].label), true, true));
    }

    // 9. Side-Impact Steel Pillars & Slalom Bollards
    group.add(applyShadows(buildImpactPillar(tf, 15.0, -20.0), true, true));
    group.add(applyShadows(buildImpactPillar(tf, 15.0, -4.0), true, true));
    group.add(applyShadows(buildImpactPillar(tf, 15.0, 12.0), true, true));

    group.add(applyShadows(buildSlalomBollard(tf, -17.0, 8.0), true, true));
    group.add(applyShadows(buildSlalomBollard(tf, -17.0, 22.0), true, true));
    group.add(applyShadows(buildSlalomBollard(tf, -17.0, 36.0), true, true));

    // 10. Telemetry Observation Tower Landmark
    group.add(applyShadows(buildTelemetryTower(tf), true, true));

    // 11. Perimeter Jersey Barriers
    group.add(applyShadows(buildPerimeterBarriers(tf), true, true));

    scene.add(group);

    return {
      getGroundInfo: getGroundInfo,
      colliders: colliders,
      zones: zones,
      spawns: spawns,
      group: group
    };
  }

  return {
    ARENA_HALF: ARENA_HALF,
    getGroundInfo: getGroundInfo,
    createColliders: createColliders,
    createZones: createZones,
    createSpawns: createSpawns,
    colliders: createColliders(),
    zones: createZones(),
    spawns: createSpawns(),
    buildTrack: buildTrack
  };
});

export default registry.ProvingGround;
