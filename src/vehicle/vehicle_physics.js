import * as THREE from 'three';
import { registry } from '../registry.js';
import { clamp, safeFinite, wrapAngle } from '../shared/math.js';

/**
 * Hybrid Vehicle Physics, 4-Wheel Suspension, 8-Zone Plastic Crush Cage,
 * Car-to-Car OBB Collision, Detached Debris Manager & Coupled Thermal Simulation.
 *
 * Coordinate convention: -Z forward, +Z rear, +Y up, -X left, +X right. yaw = 0 faces -Z.
 * Runs in pure Node (visuals: null) and drives registry.VehicleModels in the browser.
 */
(function (root, factory) {
  const api = factory();
  if (root) {
    root.VehiclePhysics = api;
    root.PSXVehiclePhysics = api;
  }
})(registry, function () {
  'use strict';

  const FIXED_DT = 1 / 120;
  const MAX_FRAME_DT = 0.05;
  const MAX_SUBSTEPS = 8;
  const GRAVITY = 9.81;
  const AMBIENT_TEMP = 22.0;

  const ZONE_KEYS = ['FL', 'FC', 'FR', 'ML', 'MR', 'RL', 'RR', 'ROOF'];

  const DETACHABLE_PANELS = [
    { id: 'grille', zone: 'FC', threshold: 0.56, mass: 4, halfExtents: [0.40, 0.08, 0.06] },
    { id: 'bumperFront', zone: 'FC', threshold: 0.58, mass: 16, halfExtents: [0.85, 0.22, 0.25] },
    { id: 'hood', zone: 'FL_FC_FR', threshold: 0.78, mass: 22, halfExtents: [0.75, 0.12, 0.72] },
    { id: 'bumperRear', zone: 'RC', threshold: 0.60, mass: 16, halfExtents: [0.85, 0.22, 0.25] },
    { id: 'trunk', zone: 'RC', threshold: 0.78, mass: 18, halfExtents: [0.72, 0.14, 0.42] },
    { id: 'doorL', zone: 'ML', threshold: 0.80, mass: 24, halfExtents: [0.12, 0.34, 0.65] },
    { id: 'doorR', zone: 'MR', threshold: 0.80, mass: 24, halfExtents: [0.12, 0.34, 0.65] }
  ];

  // Fallback spec if neither options.spec nor global registry.VEHICLE_SPECS is supplied
  const FALLBACK_SPEC = {
    name: 'KESTREL 92 SEDAN',
    mass: 1320,
    halfWidth: 0.90,
    halfHeight: 0.68,
    halfLength: 2.28,
    wheelbase: 2.66,
    trackWidth: 1.56,
    wheelRadius: 0.34,
    wheelWidth: 0.22,
    restLength: 0.42,
    springK: 28000,
    damperC: 3600,
    antiRollK: 6500,
    maxTorque: 340,
    redlineRpm: 6800,
    idleRpm: 850,
    gearRatios: [-3.2, 0, 3.45, 2.05, 1.38, 1.0, 0.78],
    finalDrive: 3.73,
    brakeForce: 11500
  };

  // Module-scoped zero-allocation scratch structures & CCD constants
  const _CCD_SPEED_THRESHOLD = 35.0; // m/s (~126 km/h) triggers adaptive substepping
  const _MAX_ADAPTIVE_SUBSTEPS = 4;
  let _nextSimId = 1;

  const _basis = {
    r00: 1, r01: 0, r02: 0,
    r10: 0, r11: 1, r12: 0,
    r20: 0, r21: 0, r22: 1
  };
  const _satRes = { hit: false, pen: 0, nx: 0, nz: 0, cx: 0, cz: 0 };
  const _axesX = new Float64Array(4);
  const _axesZ = new Float64Array(4);
  const _localPt = { x: 0, y: 0, z: 0 };
  const _localPtB = { x: 0, y: 0, z: 0 };
  const _worldPt = { x: 0, y: 0, z: 0 };
  const _impactLp = { x: 0, y: 0, z: 0 };
  const _impactWp = { x: 0, y: 0, z: 0 };
  const _defaultControls = { throttle: 0, brake: 0, steer: 0, handbrake: 0, nitro: 0 };
  const _contactPtB = { x: 0, z: 0 };

  function evalLamp(simTime, dmg, phase) {
    if (dmg >= 0.58) return 0.0;
    if (dmg >= 0.28) {
      const wave = Math.sin(simTime * 31.0 + phase) * Math.cos(simTime * 19.0 + phase * 1.7);
      return wave > -0.15 ? clamp(1.0 - (dmg - 0.28) * 1.6, 0.25, 0.9) : 0.0;
    }
    return 1.0;
  }

  /**
   * Computes clipped contact midpoint on OBB B's outer face along +normal (zero allocation).
   */
  function computeFaceContactB(ax, az, ahx, ahz, aYaw, bx, bz, bhx, bhz, bYaw, nx, nz, out) {
    const ac = Math.cos(aYaw), as = Math.sin(aYaw);
    const bc = Math.cos(bYaw), bs = Math.sin(bYaw);
    const aXx = ac, aXz = -as, aZx = as, aZz = ac;
    const bXx = bc, bXz = -bs, bZx = bs, bZz = bc;

    const nBx = nx * bXx + nz * bXz;
    const nBz = nx * bZx + nz * bZz;
    let hitX;
    let hitZ;
    if (Math.abs(nBz) >= Math.abs(nBx)) {
      hitZ = nBz >= 0 ? bhz : -bhz;
      const aInBx = (ax - bx) * bXx + (az - bz) * bXz;
      const aProjX = ahx * Math.abs(bXx * aXx + bXz * aXz) + ahz * Math.abs(bXx * aZx + bXz * aZz);
      const ovMin = Math.max(-bhx, aInBx - aProjX);
      const ovMax = Math.min(bhx, aInBx + aProjX);
      hitX = ovMin <= ovMax ? (ovMin + ovMax) * 0.5 : clamp(aInBx, -bhx, bhx);
    } else {
      hitX = nBx >= 0 ? bhx : -bhx;
      const aInBz = (ax - bx) * bZx + (az - bz) * bZz;
      const aProjZ = ahx * Math.abs(bZx * aXx + bZz * aXz) + ahz * Math.abs(bZx * aZx + bZz * aZz);
      const ovMin = Math.max(-bhz, aInBz - aProjZ);
      const ovMax = Math.min(bhz, aInBz + aProjZ);
      hitZ = ovMin <= ovMax ? (ovMin + ovMax) * 0.5 : clamp(aInBz, -bhz, bhz);
    }
    out.x = bx + bXx * hitX + bZx * hitZ;
    out.z = bz + bXz * hitX + bZz * hitZ;
  }

  function resolveSpec(specKey, optSpec) {
    if (optSpec) return optSpec;
    const g = registry;
    if (g.VEHICLE_SPECS && g.VEHICLE_SPECS[specKey]) {
      return g.VEHICLE_SPECS[specKey];
    }
    if (g.VehicleModels && g.VehicleModels.VEHICLE_SPECS && g.VehicleModels.VEHICLE_SPECS[specKey]) {
      return g.VehicleModels.VEHICLE_SPECS[specKey];
    }
    return FALLBACK_SPEC;
  }

  /**
   * Computes YXZ Euler rotation matrix matching THREE.Euler(pitch, yaw, roll, 'YXZ').
   * Columns are local X (right), local Y (up), local Z (rear, so forward is -col2).
   */
  function updateBasis(yaw, pitch, roll) {
    const cy = Math.cos(yaw), sy = Math.sin(yaw);
    const cp = Math.cos(pitch), sp = Math.sin(pitch);
    const cr = Math.cos(roll), sr = Math.sin(roll);

    _basis.r00 = cy * cr + sy * sp * sr;
    _basis.r01 = -cy * sr + sy * sp * cr;
    _basis.r02 = sy * cp;

    _basis.r10 = cp * sr;
    _basis.r11 = cp * cr;
    _basis.r12 = -sp;

    _basis.r20 = -sy * cr + cy * sp * sr;
    _basis.r21 = sy * sr + cy * sp * cr;
    _basis.r22 = cy * cp;
  }

  /**
   * 2D SAT oriented bounding box overlap test in XZ plane (zero heap allocation).
   * Writes result into _satRes with normal (nx, nz) pointing from B toward A.
   */
  function testOBB2D(ax, az, ahx, ahz, aYaw, bx, bz, bhx, bhz, bYaw) {
    const ac = Math.cos(aYaw), as = Math.sin(aYaw);
    const bc = Math.cos(bYaw), bs = Math.sin(bYaw);

    // Local X and Z unit axes in world XZ
    // For yaw = 0: local X = (1, 0), local Z = (0, 1)
    const aXx = ac, aXz = -as;
    const aZx = as, aZz = ac;
    const bXx = bc, bXz = -bs;
    const bZx = bs, bZz = bc;

    _axesX[0] = aXx; _axesZ[0] = aXz;
    _axesX[1] = aZx; _axesZ[1] = aZz;
    _axesX[2] = bXx; _axesZ[2] = bXz;
    _axesX[3] = bZx; _axesZ[3] = bZz;

    const dx = ax - bx;
    const dz = az - bz;

    let minPen = Infinity;
    let bestNx = 0;
    let bestNz = 1;

    for (let i = 0; i < 4; i++) {
      const lx = _axesX[i];
      const lz = _axesZ[i];
      const rA = ahx * Math.abs(lx * aXx + lz * aXz) + ahz * Math.abs(lx * aZx + lz * aZz);
      const rB = bhx * Math.abs(lx * bXx + lz * bXz) + bhz * Math.abs(lx * bZx + lz * bZz);
      const dist = dx * lx + dz * lz;
      const pen = (rA + rB) - Math.abs(dist);
      if (pen <= 0) {
        _satRes.hit = false;
        return false;
      }
      if (pen < minPen) {
        minPen = pen;
        const sign = dist >= 0 ? 1 : -1;
        bestNx = lx * sign;
        bestNz = lz * sign;
      }
    }

    _satRes.hit = true;
    _satRes.pen = minPen;
    _satRes.nx = bestNx;
    _satRes.nz = bestNz;

    // Clipped OBB-to-OBB contact manifold midpoint on A's outer face along -normal:
    // handles both tiny pillars (exact corner bite & yaw torque) and 260m walls (zero center-pull).
    const nAx = -(bestNx * aXx + bestNz * aXz);
    const nAz = -(bestNx * aZx + bestNz * aZz);
    let hitX;
    let hitZ;
    if (Math.abs(nAz) >= Math.abs(nAx)) {
      hitZ = nAz >= 0 ? ahz : -ahz;
      const bInAx = (bx - ax) * aXx + (bz - az) * aXz;
      const bProjX = bhx * Math.abs(aXx * bXx + aXz * bXz) + bhz * Math.abs(aXx * bZx + aXz * bZz);
      const ovMin = Math.max(-ahx, bInAx - bProjX);
      const ovMax = Math.min(ahx, bInAx + bProjX);
      hitX = ovMin <= ovMax ? (ovMin + ovMax) * 0.5 : clamp(bInAx, -ahx, ahx);
    } else {
      hitX = nAx >= 0 ? ahx : -ahx;
      const bInAz = (bx - ax) * aZx + (bz - az) * aZz;
      const bProjZ = bhx * Math.abs(aZx * bXx + aZz * bXz) + bhz * Math.abs(aZx * bZx + aZz * bZz);
      const ovMin = Math.max(-ahz, bInAz - bProjZ);
      const ovMax = Math.min(ahz, bInAz + bProjZ);
      hitZ = ovMin <= ovMax ? (ovMin + ovMax) * 0.5 : clamp(bInAz, -ahz, ahz);
    }
    _satRes.cx = ax + aXx * hitX + aZx * hitZ;
    _satRes.cz = az + aXz * hitX + aZz * hitZ;
    return true;
  }

  /**
   * DetachedDebrisManager(scene)
   * Manages detached rigid body panels (bumper, hood, doors, trunk, grille) with
   * gravity, ground bounce, friction, and clean per-vehicle or global disposal.
   */
  const MAX_DEBRIS_SLOTS = 48;

  class DetachedDebrisManager {
    constructor(scene, maxSlots) {
      this.scene = scene || null;
      this.maxEntries = Number.isFinite(maxSlots) && maxSlots > 0 ? Math.floor(maxSlots) : MAX_DEBRIS_SLOTS;
      this.entries = [];
      this.gravityScale = 1.0;
    }

    setGravityScale(scale) {
      if (Number.isFinite(scale)) {
        this.gravityScale = clamp(scale, 0.05, 3.0);
      }
    }

    spawnFromPanel(ownerVehicle, mesh, worldPos, worldQuat, initialVel, angVel, halfExtents) {
      const wp = worldPos || { x: 0, y: 1, z: 0 };
      const iv = initialVel || { x: 0, y: 2, z: 0 };
      const av = angVel || { x: 1.5, y: 2.2, z: -1.1 };
      const he = halfExtents ? [halfExtents[0], halfExtents[1], halfExtents[2]] : [0.4, 0.15, 0.4];

      if (mesh && this.scene && typeof this.scene.add === 'function') {
        this.scene.add(mesh);
      }

      const entry = {
        ownerVehicle: ownerVehicle || null,
        mesh: mesh || null,
        pos: { x: safeFinite(wp.x, 0), y: safeFinite(wp.y, 1), z: safeFinite(wp.z, 0) },
        vel: { x: safeFinite(iv.x, 0), y: safeFinite(iv.y, 2), z: safeFinite(iv.z, 0) },
        rot: { x: 0, y: 0, z: 0 },
        angVel: { x: safeFinite(av.x, 0), y: safeFinite(av.y, 0), z: safeFinite(av.z, 0) },
        halfExtents: he,
        age: 0,
        asleep: false,
        sleepTimer: 0
      };

      if (mesh) {
        if (mesh.position && mesh.position.set) {
          mesh.position.set(entry.pos.x, entry.pos.y, entry.pos.z);
        }
        if (worldQuat && mesh.quaternion && mesh.quaternion.copy) {
          mesh.quaternion.copy(worldQuat);
        }
        if (mesh.rotation) {
          entry.rot.x = safeFinite(mesh.rotation.x, 0);
          entry.rot.y = safeFinite(mesh.rotation.y, 0);
          entry.rot.z = safeFinite(mesh.rotation.z, 0);
        }
      }

      while (this.entries.length >= this.maxEntries) {
        const evicted = this.entries.shift();
        if (evicted) this._disposeEntry(evicted);
      }
      this.entries.push(entry);
      return entry;
    }

    step(dt, track, gravityScale) {
      const stepDt = clamp(safeFinite(dt, 0), 0, MAX_FRAME_DT);
      if (stepDt <= 0 || this.entries.length === 0) return;
      const gScale = Number.isFinite(gravityScale) ? clamp(gravityScale, 0.05, 3.0) : this.gravityScale;
      const effGrav = GRAVITY * gScale;

      for (let i = 0; i < this.entries.length; i++) {
        const e = this.entries[i];
        e.age += stepDt;
        if (e.asleep) continue;
        e.vel.y -= effGrav * stepDt;

        e.pos.x += e.vel.x * stepDt;
        e.pos.y += e.vel.y * stepDt;
        e.pos.z += e.vel.z * stepDt;

        e.rot.x += e.angVel.x * stepDt;
        e.rot.y += e.angVel.y * stepDt;
        e.rot.z += e.angVel.z * stepDt;

        let groundY = 0;
        if (track && typeof track.getGroundInfo === 'function') {
          const gi = track.getGroundInfo(e.pos.x, e.pos.z);
          if (gi && Number.isFinite(gi.height)) groundY = gi.height;
        }
        const minH = groundY + Math.max(0.08, e.halfExtents[1] * 0.7);
        let onGround = false;
        if (e.pos.y < minH) {
          onGround = true;
          e.pos.y = minH;
          if (e.vel.y < -1.1) {
            e.vel.y = -e.vel.y * 0.09;
          } else {
            e.vel.y = 0;
          }
          // Heavy steel-on-asphalt scraping friction & angular damping
          const damp = Math.max(0, 1.0 - 7.2 * stepDt);
          e.vel.x *= damp;
          e.vel.z *= damp;
          e.angVel.x *= damp;
          e.angVel.y *= damp;
          e.angVel.z *= damp;
        } else {
          const airDamp = Math.max(0, 1.0 - 0.35 * stepDt);
          e.vel.x *= airDamp;
          e.vel.z *= airDamp;
        }

        if (onGround) {
          const energySq = e.vel.x * e.vel.x + e.vel.y * e.vel.y + e.vel.z * e.vel.z
            + e.angVel.x * e.angVel.x + e.angVel.y * e.angVel.y + e.angVel.z * e.angVel.z;
          if (energySq < 1e-3) {
            e.sleepTimer = (e.sleepTimer || 0) + stepDt;
            if (e.sleepTimer >= 0.5) {
              e.vel.x = 0; e.vel.y = 0; e.vel.z = 0;
              e.angVel.x = 0; e.angVel.y = 0; e.angVel.z = 0;
              e.asleep = true;
            }
          } else {
            e.sleepTimer = 0;
          }
        } else {
          e.sleepTimer = 0;
        }

        if (e.mesh) {
          if (e.mesh.position && e.mesh.position.set) {
            e.mesh.position.set(e.pos.x, e.pos.y, e.pos.z);
          }
          if (e.mesh.rotation && e.mesh.rotation.set) {
            e.mesh.rotation.set(e.rot.x, e.rot.y, e.rot.z);
          }
        }
      }
    }

    _disposeEntry(e) {
      if (e.mesh) {
        if (this.scene && typeof this.scene.remove === 'function') {
          this.scene.remove(e.mesh);
        }
        const disposedGeos = new Set();
        if (typeof e.mesh.traverse === 'function') {
          e.mesh.traverse(function (o) {
            const g = o && o.geometry;
            if (g && typeof g.dispose === 'function' && !disposedGeos.has(g) && !(g.userData && (g.userData.shared || g.userData._sharedCached))) {
              disposedGeos.add(g);
              g.dispose();
            }
          });
        } else if (e.mesh.geometry && typeof e.mesh.geometry.dispose === 'function' && !(e.mesh.geometry.userData && (e.mesh.geometry.userData.shared || e.mesh.geometry.userData._sharedCached))) {
          e.mesh.geometry.dispose();
        }
      }
    }

    clearForVehicle(ownerVehicle) {
      for (let i = this.entries.length - 1; i >= 0; i--) {
        if (this.entries[i].ownerVehicle === ownerVehicle) {
          this._disposeEntry(this.entries[i]);
          this.entries.splice(i, 1);
        }
      }
    }

    clearAll() {
      for (let i = 0; i < this.entries.length; i++) {
        this._disposeEntry(this.entries[i]);
      }
      this.entries.length = 0;
    }
  }

  /**
   * VehicleSim(specKey, options)
   * Full hybrid rigid-body + 4-wheel suspension + 8-zone plastic deformation + coupled thermal sim.
   */
  class VehicleSim {
    constructor(specKey, options) {
      const opts = options || {};
      this._simId = _nextSimId++;
      this.specKey = specKey || 'sedan90';
      this.spec = resolveSpec(this.specKey, opts.spec);
      this.visuals = opts.visuals || null;
      this.debrisManager = opts.debrisManager || null;
      this.isTarget = Boolean(opts.isTarget);
      this.defaultSpawn = opts.spawn
        ? { x: opts.spawn.x || 0, y: opts.spawn.y || this.spec.halfHeight, z: opts.spawn.z || 0, yaw: opts.spawn.yaw || 0 }
        : { x: 0, y: this.spec.halfHeight, z: 0, yaw: 0 };

      // Pre-compute wheel hardpoint layout & equilibrium compression
      const s = this.spec;
      this.eqComp = (s.mass * GRAVITY * 0.25) / s.springK;
      this.mountY = -s.halfHeight + s.wheelRadius + s.restLength - this.eqComp;
      this.wheelHardpoints = [
        { lx: -s.trackWidth * 0.5, ly: this.mountY, lz: -s.wheelbase * 0.5, isFront: true, side: -1 },
        { lx: s.trackWidth * 0.5, ly: this.mountY, lz: -s.wheelbase * 0.5, isFront: true, side: 1 },
        { lx: -s.trackWidth * 0.5, ly: this.mountY, lz: s.wheelbase * 0.5, isFront: false, side: -1 },
        { lx: s.trackWidth * 0.5, ly: this.mountY, lz: s.wheelbase * 0.5, isFront: false, side: 1 }
      ];

      // Pre-compute 8 structural zone anchor coordinates in local space
      const hw = s.halfWidth, hh = s.halfHeight, hl = s.halfLength;
      this.zoneAnchors = {
        FL: { x: -hw, y: 0, z: -hl * 0.85 },
        FC: { x: 0, y: 0, z: -hl },
        FR: { x: hw, y: 0, z: -hl * 0.85 },
        ML: { x: -hw, y: 0, z: 0 },
        MR: { x: hw, y: 0, z: 0 },
        RL: { x: -hw, y: 0, z: hl * 0.85 },
        RR: { x: hw, y: 0, z: hl * 0.85 },
        ROOF: { x: 0, y: hh, z: 0 }
      };

      // Pre-allocated state objects (zero per-substep allocations)
      this.pos = { x: 0, y: s.halfHeight, z: 0 };
      this.vel = { x: 0, y: 0, z: 0 };
      this.yaw = 0;
      this.pitch = 0;
      this.roll = 0;
      this.groundNormal = { x: 0, y: 1, z: 0 };
      this._shadowPitch = 0;
      this._shadowRoll = 0;
      this.angVel = { x: 0, y: 0, z: 0 };

      this.accumulator = 0;
      this._nearbyColliders = [];
      this._nearbyCollidersReady = false;
      this.zones = { FL: 0, FC: 0, FR: 0, ML: 0, MR: 0, RL: 0, RR: 0, ROOF: 0 };
      this._zoneDamageView = { FL: 0, FC: 0, FR: 0, ML: 0, MR: 0, RL: 0, RR: 0, RC: 0, ROOF: 0 };
      this.wheelDamage = [0, 0, 0, 0];
      this.tireBlown = [false, false, false, false];
      this.wheels = [
        { index: 0, punctured: false, rimSpark: false, burnoutHeat: 0 },
        { index: 1, punctured: false, rimSpark: false, burnoutHeat: 0 },
        { index: 2, punctured: false, rimSpark: false, burnoutHeat: 0 },
        { index: 3, punctured: false, rimSpark: false, burnoutHeat: 0 }
      ];
      this.wheelSurface = ['concrete', 'concrete', 'concrete', 'concrete'];
      this._anyRimSpark = false;
      this.wheelDetached = [false, false, false, false];
      this.springBroken = [false, false, false, false];
      this.rearAxleDetached = false;
      this.glassStage = 0;
      this.engineEjected = false;
      this.brakeFade = 1.0;
      this.turboBoost = 0.0;
      this.bullbarDetached = false;
      this.spoilerDetached = false;
      this.wheelSkid = [0, 0, 0, 0];
      this.wheelWorldPos = [
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 },
        { x: 0, y: 0, z: 0 }
      ];
      this.wheelCompression = [0, 0, 0, 0];
      this.prevWheelCompression = [0, 0, 0, 0];
      this.wheelEffRest = [s.restLength, s.restLength, s.restLength, s.restLength];
      this.wheelGrounded = [false, false, false, false];
      this.wheelNormalLoad = [0, 0, 0, 0];
      this.wheelVisualStates = [
        { compression: 0, effRest: s.restLength, steerAngle: 0, camber: 0, toe: 0, angularVelocity: 0 },
        { compression: 0, effRest: s.restLength, steerAngle: 0, camber: 0, toe: 0, angularVelocity: 0 },
        { compression: 0, effRest: s.restLength, steerAngle: 0, camber: 0, toe: 0, angularVelocity: 0 },
        { compression: 0, effRest: s.restLength, steerAngle: 0, camber: 0, toe: 0, angularVelocity: 0 }
      ];
      this._thermalPayload = { engineTemp: 86, coolantTemp: 84, oilTemp: 90, brakeTemp: 35 };
      this._hingePayload = { hood: 0, doorL: 0, doorR: 0, trunk: 0 };
      this._lightPayload = { hlL: 1, hlR: 1, tlL: 1, tlR: 1, brake: 0, reverse: 0 };
      this._dynamicPayload = {
        rpm: s.idleRpm,
        speedMs: 0,
        wheelStates: this.wheelVisualStates,
        steerAngle: 0,
        coolantTemp: 84,
        fireIntensity: 0,
        simTime: 0,
        hinges: this._hingePayload,
        lightStates: this._lightPayload
      };
      this._telScratch = {
        speedKmh: 0,
        speedMs: 0,
        rpm: s.idleRpm,
        redlineRpm: s.redlineRpm,
        gear: 1,
        throttle: 0,
        brake: 0,
        steer: 0,
        tireSlip: 0,
        suspensionImpulse: 0,
        engineTemp: 86,
        engineTempC: 86,
        coolantTemp: 84,
        oilTemp: 90,
        brakeTemp: 35,
        radiatorHealth: 1,
        engineHealth: 1,
        exhaustHealth: 1,
        engineSeized: false,
        steamRate: 0,
        smokeRate: 0,
        zones: { FL: 0, FC: 0, FR: 0, ML: 0, MR: 0, RL: 0, RR: 0, ROOF: 0 },
        wheelDamage: [0, 0, 0, 0],
        tireBlown: [false, false, false, false],
        puncturedCount: 0,
        rimSpark: [false, false, false, false],
        wheels: [
          { punctured: false, rimSpark: false },
          { punctured: false, rimSpark: false },
          { punctured: false, rimSpark: false },
          { punctured: false, rimSpark: false }
        ],
        wheelDetached: [false, false, false, false],
        springBroken: [false, false, false, false],
        rearAxleDetached: false,
        glassStage: 0,
        engineEjected: false,
        brakeFade: 1,
        turboBoost: 0,
        engineSwap: 'stock',
        bullbarActive: false,
        rollcageActive: false,
        spoilerActive: false,
        wheelSkid: [0, 0, 0, 0],
        wheelWorldPos: [
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 0 },
          { x: 0, y: 0, z: 0 }
        ],
        wheelCompression: [0, 0, 0, 0],
        fuelLeak: 0,
        fuelLeakRate: 0,
        coolantLeakRate: 0,
        fuelLevel: 1,
        coolantLevel: 1,
        oilLeak: 0,
        fireIntensity: 0,
        exploded: false,
        driveshaftBroken: false,
        exhaustDragging: false,
        steeringBroken: false,
        chassisBend: 0,
        splitInHalf: false,
        hydrolocked: false,
        hazardType: null,
        hazardDepth: 0,
        hydroplaneFactor: 0,
        scrapeIntensity: 0,
        rimGrindIntensity: 0,
        scrapePoint: { x: 0, y: 0, z: 0 },
        detachedParts: [],
        overallIntegrity: 1,
        surface: 'concrete',
        transmissionMode: 'auto',
        nitroAmount: 1,
        nitroActive: false,
        backfireActive: false,
        hoodUnlatched: false,
        hinges: { hood: 0, doorL: 0, doorR: 0, trunk: 0 },
        lightStates: { hlL: 1, hlR: 1, tlL: 1, tlR: 1 },
        tuning: {
          engineStage: 0,
          gripStage: 0,
          armorStage: 0,
          suspensionStage: 0,
          paintHex: null
        },
        lastEvents: [],
        realismEvents: []
      };

      this.tuning = {
        gravityScale: 1.0,
        powerScale: 1.0,
        damageScale: 1.0,
        gripScale: 1.0,
        steerAssist: true,
        absEnabled: true,
        transmissionMode: 'auto',
        rideHeightScale: 1.0,
        tireCompound: 'street',
        engineSwap: 'stock',
        bullbar: false,
        rollcage: false,
        spoiler: false,
        weatherGripScale: 1.0,
        engineStage: 0,
        gripStage: 0,
        armorStage: 0,
        suspensionStage: 0,
        paintHex: null
      };
      this.detachedSet = new Set();
      this.lastEvents = [];
      this.realismEvents = [];
      this.impactCooldown = 0;
      this._contactCooldown = { FL: 0, FC: 0, FR: 0, ML: 0, MR: 0, RL: 0, RR: 0, ROOF: 0 };
      this._contactPeak = { FL: 0, FC: 0, FR: 0, ML: 0, MR: 0, RL: 0, RR: 0, ROOF: 0 };
      this._scrapeDmgCooldown = 0;
      this._reverseHoldTimer = 0;
      this._brakeReleasedSinceStop = false;
      this._lastInput = null;
      this._prevVRight = 0;
      this._prevThrottleForBackfire = 0;
      this._zoneDamageView.FL = 0;
      this._zoneDamageView.FC = 0;
      this._zoneDamageView.FR = 0;
      this._zoneDamageView.ML = 0;
      this._zoneDamageView.MR = 0;
      this._zoneDamageView.RL = 0;
      this._zoneDamageView.RR = 0;
      this._zoneDamageView.RC = 0;
      this._zoneDamageView.ROOF = 0;
      this.scrapePoint = { x: 0, y: 0, z: 0 };
      this._simTime = 0;
      this._prevThrottleForBackfire = 0;
      this._prevVRight = 0;

      // Inertias (box approximation)
      const m = s.mass;
      const w = hw * 2, h = hh * 2, l = hl * 2;
      this.inertiaX = (m * (h * h + l * l)) / 9.2; // pitch (heavy front engine + steel rails)
      this.inertiaY = (m * (w * w + l * l)) / 9.6; // yaw
      this.inertiaZ = (m * (w * w + h * h)) / 9.0; // roll (low-CG steel unibody)

      this.reset(this.defaultSpawn);
    }

    reset(spawnPos) {
      const sp = spawnPos || this.defaultSpawn;
      this.pos.x = safeFinite(sp.x, 0);
      this.pos.y = safeFinite(sp.y, this.spec.halfHeight);
      this.pos.z = safeFinite(sp.z, 0);
      this.yaw = safeFinite(sp.yaw, 0);
      this.pitch = 0;
      this.roll = 0;

      this.vel.x = 0;
      this.vel.y = 0;
      this.vel.z = 0;
      this.angVel.x = 0;
      this.angVel.y = 0;
      this.angVel.z = 0;
      this.accumulator = 0;

      // Drivetrain, NOS & control telemetry
      this.rpm = this.spec.idleRpm;
      this.gear = 1;
      this.shiftTimer = 0;
      this.steerAngle = 0;
      this.throttleInput = 0;
      this.brakeInput = 0;
      this.steerInput = 0;
      this.tireSlip = 0;
      this.suspensionImpulse = 0;
      this.surface = 'concrete';
      this.nitroAmount = 1.0;
      this.nitroActive = false;
      this.backfireTimer = 0;
      this._revLimiterCut = false;

      // Physical hinges (hood, left/right doors, trunk)
      this.hoodUnlatched = false;
      this.hoodAngle = 0;
      this.hoodVel = 0;
      this.doorLUnlatched = false;
      this.doorLAngle = 0;
      this.doorLVel = 0;
      this.doorRUnlatched = false;
      this.doorRAngle = 0;
      this.doorRVel = 0;
      this.trunkUnlatched = false;
      this.trunkAngle = 0;
      this.trunkVel = 0;

      // Destructible individual headlights & taillights (0 = broken, 0..1 = flicker/on)
      this.lightHealth = { hlL: 1.0, hlR: 1.0, tlL: 1.0, tlR: 1.0 };

      // Structural & mechanical health
      for (let i = 0; i < ZONE_KEYS.length; i++) {
        this.zones[ZONE_KEYS[i]] = 0;
      }
      this.radiatorHealth = 1.0;
      this.engineHealth = 1.0;
      this.exhaustHealth = 1.0;
      this.engineSeized = false;

      // Systemic mechanical failure state
      this.fuelLeak = 0.0;
      this.fuelLeakRate = 0.0;
      this.coolantLeakRate = 0.0;
      this.fuelLevel = 1.0;
      this.coolantLevel = 1.0;
      this.oilLeak = 0.0;
      this.fireIntensity = 0.0;
      this.fireTimer = 0.0;
      this.exploded = false;
      this.driveshaftBroken = false;
      this.exhaustDragging = false;
      this.steeringBroken = false;
      this.chassisBend = 0.0;
      this.splitInHalf = false;
      this.rearAxleDetached = false;
      this.glassStage = 0;
      this.engineEjected = false;
      this.brakeFade = 1.0;
      this.turboBoost = 0.0;
      this.bullbarDetached = false;
      this.spoilerDetached = false;
      this.waterIntake = 0.0;
      this.hydrolocked = false;
      this.hazardType = null;
      this.hazardDepth = 0.0;
      this.hydroplaneFactor = 0.0;
      this.scrapeIntensity = 0.0;
      this.rimGrindIntensity = 0.0;
      this.scrapePoint.x = 0;
      this.scrapePoint.y = 0;
      this.scrapePoint.z = 0;

      // Warm operating temperatures
      this.engineTemp = 86.0;
      this.coolantTemp = 84.0;
      this.oilTemp = 90.0;
      this.brakeTemp = 35.0;
      this.steamRate = 0.0;
      this.smokeRate = 0.0;

      this._anyRimSpark = false;
      for (let i = 0; i < 4; i++) {
        this.wheelDamage[i] = 0;
        this.tireBlown[i] = false;
        this.wheels[i].punctured = false;
        this.wheels[i].rimSpark = false;
        this.wheels[i].burnoutHeat = 0;
        this.wheelSurface[i] = 'concrete';
        this.wheelDetached[i] = false;
        this.springBroken[i] = false;
        this.wheelSkid[i] = 0;
        this.wheelWorldPos[i].x = this.pos.x;
        this.wheelWorldPos[i].y = this.pos.y - this.spec.halfHeight;
        this.wheelWorldPos[i].z = this.pos.z;
        this.wheelCompression[i] = this.eqComp;
        this.prevWheelCompression[i] = this.eqComp;
        this.wheelGrounded[i] = true;
        this.wheelNormalLoad[i] = this.spec.mass * GRAVITY * 0.25;
        const wvs = this.wheelVisualStates[i];
        wvs.compression = 0;
        wvs.steerAngle = 0;
        wvs.camber = 0;
        wvs.toe = 0;
        wvs.angularVelocity = 0;
      }

      this.detachedSet.clear();
      this.lastEvents.length = 0;
      this.realismEvents.length = 0;
      this.impactCooldown = 0;
      for (let i = 0; i < ZONE_KEYS.length; i++) {
        this._contactCooldown[ZONE_KEYS[i]] = 0;
        this._contactPeak[ZONE_KEYS[i]] = 0;
      }
      this._scrapeDmgCooldown = 0;
      this._reverseHoldTimer = 0;
      this._brakeReleasedSinceStop = false;
      this._lastInput = null;

      if (this.debrisManager && typeof this.debrisManager.clearForVehicle === 'function') {
        this.debrisManager.clearForVehicle(this);
      }
      if (this.visuals) {
        if (typeof this.visuals.setExhaustDragging === 'function') {
          this.visuals.setExhaustDragging(false);
        }
        if (typeof this.visuals.resetVisuals === 'function') {
          this.visuals.resetVisuals();
        }
        if (typeof this.visuals.setFireGlow === 'function') {
          this.visuals.setFireGlow(0, 0);
        }
        if (this.tuning && this.tuning.paintHex !== null && this.tuning.paintHex !== undefined && typeof this.visuals.setBodyColor === 'function') {
          this.visuals.setBodyColor(this.tuning.paintHex);
        }
        if (this.tuning && typeof this.visuals.setTuningVisuals === 'function') {
          this.visuals.setTuningVisuals(this.tuning);
        }
        this._syncVisualTransform();
      }
    }

    setTuning(opts) {
      if (!opts) return this.tuning;
      if (Number.isFinite(opts.gravityScale)) {
        this.tuning.gravityScale = clamp(opts.gravityScale, 0.05, 3.0);
        if (this.debrisManager && typeof this.debrisManager.setGravityScale === 'function') {
          this.debrisManager.setGravityScale(this.tuning.gravityScale);
        }
      }
      if (Number.isFinite(opts.powerScale)) {
        this.tuning.powerScale = clamp(opts.powerScale, 0.1, 4.0);
      }
      if (Number.isFinite(opts.damageScale)) {
        this.tuning.damageScale = clamp(opts.damageScale, 0.0, 4.0);
      }
      if (Number.isFinite(opts.gripScale)) {
        this.tuning.gripScale = clamp(opts.gripScale, 0.1, 2.5);
      }
      if (typeof opts.steerAssist === 'boolean') {
        this.tuning.steerAssist = opts.steerAssist;
      }
      if (typeof opts.absEnabled === 'boolean') {
        this.tuning.absEnabled = opts.absEnabled;
      }
      if (opts.transmissionMode === 'auto' || opts.transmissionMode === 'manual') {
        this.tuning.transmissionMode = opts.transmissionMode;
        this.manualGearbox = (opts.transmissionMode === 'manual');
      }
      if (Number.isFinite(opts.rideHeightScale)) {
        this.tuning.rideHeightScale = clamp(opts.rideHeightScale, 0.62, 1.50);
      }
      if (opts.tireCompound === 'street' || opts.tireCompound === 'slick' || opts.tireCompound === 'rally') {
        this.tuning.tireCompound = opts.tireCompound;
      }
      if (opts.engineSwap === 'stock' || opts.engineSwap === 'turbo' || opts.engineSwap === 'v8swap') {
        this.tuning.engineSwap = opts.engineSwap;
      }
      if (typeof opts.bullbar === 'boolean') {
        this.tuning.bullbar = opts.bullbar;
        if (opts.bullbar) this.bullbarDetached = false;
      }
      if (typeof opts.rollcage === 'boolean') this.tuning.rollcage = opts.rollcage;
      if (typeof opts.spoiler === 'boolean') {
        this.tuning.spoiler = opts.spoiler;
        if (opts.spoiler) this.spoilerDetached = false;
      }
      if (Number.isFinite(opts.weatherGripScale)) {
        this.tuning.weatherGripScale = clamp(opts.weatherGripScale, 0.35, 1.2);
      }
      if (Number.isFinite(opts.engineStage)) {
        this.tuning.engineStage = clamp(Math.round(opts.engineStage), 0, 3);
      }
      if (Number.isFinite(opts.gripStage)) {
        this.tuning.gripStage = clamp(Math.round(opts.gripStage), 0, 3);
      }
      if (Number.isFinite(opts.armorStage)) {
        this.tuning.armorStage = clamp(Math.round(opts.armorStage), 0, 3);
      }
      if (Number.isFinite(opts.suspensionStage)) {
        this.tuning.suspensionStage = clamp(Math.round(opts.suspensionStage), 0, 2);
      }
      if (opts.paintHex !== undefined) {
        if (opts.paintHex === null) {
          this.tuning.paintHex = null;
        } else if (typeof opts.paintHex === 'number' && Number.isFinite(opts.paintHex)) {
          this.tuning.paintHex = opts.paintHex >>> 0;
        } else if (typeof opts.paintHex === 'string') {
          const parsed = parseInt(opts.paintHex.replace(/^#|^0x/i, ''), 16);
          if (Number.isFinite(parsed)) this.tuning.paintHex = parsed >>> 0;
        }
      }
      if (this.visuals) {
        if (typeof this.visuals.setGarageParts === 'function') {
          this.visuals.setGarageParts({
            bullbar: this.tuning.bullbar && !this.bullbarDetached,
            rollcage: this.tuning.rollcage,
            spoiler: this.tuning.spoiler && !this.spoilerDetached
          });
        }
        if (opts.paintHex !== undefined && this.tuning.paintHex !== null && typeof this.visuals.setBodyColor === 'function') {
          this.visuals.setBodyColor(this.tuning.paintHex);
        }
        if (typeof this.visuals.setTuningVisuals === 'function') {
          this.visuals.setTuningVisuals(this.tuning);
        }
      }
      return this.tuning;
    }

    applyTuning(patch) {
      return this.setTuning(patch);
    }

    repairFull() {
      const s = this.spec;
      for (let i = 0; i < ZONE_KEYS.length; i++) {
        this.zones[ZONE_KEYS[i]] = 0;
        this._contactCooldown[ZONE_KEYS[i]] = 0;
        this._contactPeak[ZONE_KEYS[i]] = 0;
      }
      this._zoneDamageView.FL = 0;
      this._zoneDamageView.FC = 0;
      this._zoneDamageView.FR = 0;
      this._zoneDamageView.ML = 0;
      this._zoneDamageView.MR = 0;
      this._zoneDamageView.RL = 0;
      this._zoneDamageView.RR = 0;
      this._zoneDamageView.RC = 0;
      this._zoneDamageView.ROOF = 0;

      this.radiatorHealth = 1.0;
      this.engineHealth = 1.0;
      this.exhaustHealth = 1.0;
      this.engineSeized = false;

      this.fuelLeak = 0.0;
      this.fuelLeakRate = 0.0;
      this.coolantLeakRate = 0.0;
      this.fuelLevel = 1.0;
      this.coolantLevel = 1.0;
      this.oilLeak = 0.0;
      this.fireIntensity = 0.0;
      this.fireTimer = 0.0;
      this.exploded = false;

      this.driveshaftBroken = false;
      this.exhaustDragging = false;
      this.steeringBroken = false;
      this.chassisBend = 0.0;
      this.splitInHalf = false;
      this.rearAxleDetached = false;
      this.glassStage = 0;
      this.engineEjected = false;
      this.brakeFade = 1.0;
      this.turboBoost = 0.0;
      this.bullbarDetached = false;
      this.spoilerDetached = false;
      this.waterIntake = 0.0;
      this.hydrolocked = false;
      this.scrapeIntensity = 0.0;
      this.rimGrindIntensity = 0.0;
      this._anyRimSpark = false;
      this._scrapeDmgCooldown = 0;

      this.engineTemp = 86.0;
      this.coolantTemp = 84.0;
      this.oilTemp = 90.0;
      this.brakeTemp = 35.0;
      this.steamRate = 0.0;
      this.smokeRate = 0.0;
      this.nitroAmount = 1.0;
      this.nitroActive = false;
      this.rpm = Math.max(this.rpm, s.idleRpm);

      this.hoodUnlatched = false;
      this.hoodAngle = 0;
      this.hoodVel = 0;
      this.doorLUnlatched = false;
      this.doorLAngle = 0;
      this.doorLVel = 0;
      this.doorRUnlatched = false;
      this.doorRAngle = 0;
      this.doorRVel = 0;
      this.trunkUnlatched = false;
      this.trunkAngle = 0;
      this.trunkVel = 0;

      this.lightHealth.hlL = 1.0;
      this.lightHealth.hlR = 1.0;
      this.lightHealth.tlL = 1.0;
      this.lightHealth.tlR = 1.0;

      for (let i = 0; i < 4; i++) {
        this.wheelDamage[i] = 0;
        this.tireBlown[i] = false;
        this.wheels[i].punctured = false;
        this.wheels[i].rimSpark = false;
        this.wheels[i].burnoutHeat = 0;
        this.wheelDetached[i] = false;
        this.springBroken[i] = false;
        this.wheelSkid[i] = 0;
        this.wheelCompression[i] = this.eqComp;
        this.prevWheelCompression[i] = this.eqComp;
        this.wheelEffRest[i] = s.restLength;
        this.wheelGrounded[i] = true;
        this.wheelNormalLoad[i] = s.mass * GRAVITY * 0.25;
        const wvs = this.wheelVisualStates[i];
        wvs.compression = 0;
        wvs.effRest = s.restLength;
        wvs.camber = 0;
        wvs.toe = 0;
      }

      this.pitch = 0;
      this.roll = 0;
      this.angVel.x = 0;
      this.angVel.z = 0;
      const minY = (Number.isFinite(this.groundHeight) ? this.groundHeight : 0) + s.halfHeight;
      if (this.pos.y < minY) this.pos.y = minY;

      this.detachedSet.clear();
      this.lastEvents.length = 0;
      this.realismEvents.length = 0;
      if (this.debrisManager && typeof this.debrisManager.clearForVehicle === 'function') {
        this.debrisManager.clearForVehicle(this);
      }

      if (this.visuals) {
        if (typeof this.visuals.resetDeformation === 'function') {
          this.visuals.resetDeformation();
        } else if (typeof this.visuals.resetVisuals === 'function') {
          this.visuals.resetVisuals();
        }
        if (typeof this.visuals.setExhaustDragging === 'function') {
          this.visuals.setExhaustDragging(false);
        }
        if (typeof this.visuals.setFireGlow === 'function') {
          this.visuals.setFireGlow(0, 0);
        }
        if (this.tuning && this.tuning.paintHex !== null && this.tuning.paintHex !== undefined && typeof this.visuals.setBodyColor === 'function') {
          this.visuals.setBodyColor(this.tuning.paintHex);
        }
        if (this.tuning && typeof this.visuals.setTuningVisuals === 'function') {
          this.visuals.setTuningVisuals(this.tuning);
        }
        if (this.tuning && typeof this.visuals.setGarageParts === 'function') {
          this.visuals.setGarageParts({
            bullbar: this.tuning.bullbar,
            rollcage: this.tuning.rollcage,
            spoiler: this.tuning.spoiler
          });
        }
        this._syncVisualTransform();
      }
      return true;
    }

    shiftUp() {
      if (this.gear === -1) this.gear = 1;
      else if (this.gear < 5) this.gear++;
      this.shiftTimer = 0.16;
      if ((this.rpm > this.spec.redlineRpm * 0.50 || this.nitroActive) && !this.engineSeized) {
        this._triggerBackfire();
      }
      return this.gear;
    }

    shiftDown() {
      if (this.gear > 1) {
        this.gear--;
        this.shiftTimer = 0.16;
        if (this.rpm > this.spec.redlineRpm * 0.50 && !this.engineSeized) {
          this._triggerBackfire();
        }
      } else if (this.gear === 1) {
        const vFwdNow = -(this.vel.x * Math.sin(this.yaw) + this.vel.z * Math.cos(this.yaw));
        if (Math.abs(vFwdNow) < 1.5) {
          this.gear = -1;
          this.shiftTimer = 0.16;
        }
      }
      return this.gear;
    }

    _triggerBackfire() {
      if (this.backfireTimer > 0.08) return;
      this.backfireTimer = 0.22;
      updateBasis(this.yaw, this.pitch, this.roll);
      const exX = this.pos.x + _basis.r02 * (this.spec.halfLength * 0.96);
      const exY = this.pos.y - this.spec.halfHeight * 0.45;
      const exZ = this.pos.z + _basis.r22 * (this.spec.halfLength * 0.96);
      this.realismEvents.push({
        type: 'backfire',
        worldPoint: { x: exX, y: exY, z: exZ }
      });
    }

    /**
     * Rights a flipped or stuck vehicle in place while preserving 100% of its
     * current structural/mechanical damage, detached parts, and thermal state.
     */
    flipUpright(track) {
      let gH = 0;
      if (track && typeof track.getGroundInfo === 'function') {
        const gi = track.getGroundInfo(this.pos.x, this.pos.z);
        if (gi && Number.isFinite(gi.height)) gH = gi.height;
      }
      this.pos.y = Math.max(this.pos.y + 0.55, gH + this.spec.halfHeight + this.spec.restLength * 0.75 + 0.35);
      this.pitch = 0;
      this.roll = 0;
      this.angVel.x = 0;
      this.angVel.y = 0;
      this.angVel.z = 0;
      this.vel.x *= 0.25;
      this.vel.y = 0;
      this.vel.z *= 0.25;
      this._syncVisualTransform();
    }

    applyExternalImpulse(ix, iy, iz, hitLocalX, hitLocalY, hitLocalZ, impactSpeed) {
      const fx = safeFinite(ix, 0);
      const fy = safeFinite(iy, 0);
      const fz = safeFinite(iz, 0);
      const invM = 1.0 / this.spec.mass;

      this.vel.x = clamp(this.vel.x + fx * invM, -85, 85);
      this.vel.y = clamp(this.vel.y + fy * invM, -35, 35);
      this.vel.z = clamp(this.vel.z + fz * invM, -85, 85);

      updateBasis(this.yaw, this.pitch, this.roll);

      let lx, ly, lz;
      let explicitSpd = impactSpeed;
      // Support 5-arg world-point signature: (fx, fy, fz, {x, y, z}, impactSpeed)
      if (hitLocalX && typeof hitLocalX === 'object') {
        const wx = safeFinite(hitLocalX.x, this.pos.x);
        const wy = safeFinite(hitLocalX.y, this.pos.y);
        const wz = safeFinite(hitLocalX.z, this.pos.z);
        this._worldToLocal(wx, wy, wz, _localPt);
        lx = clamp(_localPt.x, -this.spec.halfWidth, this.spec.halfWidth);
        ly = clamp(_localPt.y, -this.spec.halfHeight, this.spec.halfHeight);
        lz = clamp(_localPt.z, -this.spec.halfLength, this.spec.halfLength);
        explicitSpd = Number.isFinite(hitLocalY) ? hitLocalY : impactSpeed;
      } else {
        lx = clamp(safeFinite(hitLocalX, 0), -this.spec.halfWidth * 1.1, this.spec.halfWidth * 1.1);
        ly = clamp(safeFinite(hitLocalY, 0), -this.spec.halfHeight * 1.1, this.spec.halfHeight * 1.1);
        lz = clamp(safeFinite(hitLocalZ, 0), -this.spec.halfLength * 1.1, this.spec.halfLength * 1.1);
      }

      // Convert world impulse to local space for torque calculation
      const ilx = fx * _basis.r00 + fy * _basis.r10 + fz * _basis.r20;
      const ily = fx * _basis.r01 + fy * _basis.r11 + fz * _basis.r21;
      const ilz = fx * _basis.r02 + fy * _basis.r12 + fz * _basis.r22;

      const tx = (ly * ilz - lz * ily) * 0.42;
      const ty = (lz * ilx - lx * ilz) * 0.45;
      const tz = (lx * ily - ly * ilx) * 0.42;
      this.angVel.x = clamp(this.angVel.x + tx / this.inertiaX, -7, 7);
      this.angVel.y = clamp(this.angVel.y + ty / this.inertiaY, -9, 9);
      this.angVel.z = clamp(this.angVel.z + tz / this.inertiaZ, -7, 7);

      const impMag = Math.hypot(fx, fy, fz);
      const effSpd = Number.isFinite(explicitSpd) ? explicitSpd : (impMag * invM);
      _localPt.x = lx;
      _localPt.y = ly;
      _localPt.z = lz;
      _worldPt.x = this.pos.x + lx * _basis.r00 + ly * _basis.r01 + lz * _basis.r02;
      _worldPt.y = this.pos.y + lx * _basis.r10 + ly * _basis.r11 + lz * _basis.r12;
      _worldPt.z = this.pos.z + lx * _basis.r20 + ly * _basis.r21 + lz * _basis.r22;

      if (impMag > 10 || effSpd > 1.2) {
        this.applyImpact(_localPt, impMag, effSpd, _worldPt, false);
      }
    }

    _syncVisualTransform() {
      if (!this.visuals || !this.visuals.root) return;
      const root = this.visuals.root;
      if (root.position && root.position.set) {
        root.position.set(this.pos.x, this.pos.y, this.pos.z);
      }
      if (root.rotation) {
        root.rotation.order = 'YXZ';
        if (root.rotation.set) {
          root.rotation.set(this.pitch, this.yaw, this.roll);
        }
      }
      const sh = this.visuals.shadow;
      if (sh && sh.position) {
        const s = this.spec;
        const gy = Number.isFinite(this.groundHeight) ? this.groundHeight : this.pos.y - s.halfHeight - s.restLength;
        // fades and spreads as the car leaves the ground
        const lift = Math.max(0, this.pos.y - gy - s.halfHeight - s.restLength);
        const k = Math.max(0, 1 - lift / 5);
        sh.visible = k > 0.03;
        // PROP-86: Align contact shadow to terrain slope normal so ramps/hills never clip the shadow quad
        const sp = this._shadowPitch || 0;
        const sr = this._shadowRoll || 0;
        const slopeLift = (Math.abs(sp) + Math.abs(sr)) * 0.14;
        sh.position.set(this.pos.x, gy + 0.1 + slopeLift, this.pos.z);
        sh.rotation.order = 'YXZ';
        sh.rotation.set(sp, this.yaw, sr);
        sh.scale.setScalar(1 + lift * 0.12);
        sh.material.opacity = 0.7 * k;
      }
    }

    _worldToLocal(wx, wy, wz, out) {
      const dx = wx - this.pos.x;
      const dy = wy - this.pos.y;
      const dz = wz - this.pos.z;
      out.x = dx * _basis.r00 + dy * _basis.r10 + dz * _basis.r20;
      out.y = dx * _basis.r01 + dy * _basis.r11 + dz * _basis.r21;
      out.z = dx * _basis.r02 + dy * _basis.r12 + dz * _basis.r22;
    }

    _getPanelZoneDamage(zoneKey) {
      if (zoneKey === 'FL_FC_FR') {
        return Math.max(this.zones.FC, (this.zones.FL + this.zones.FR) * 0.55);
      }
      if (zoneKey === 'RC') {
        return Math.max(this.zones.RL, this.zones.RR);
      }
      return this.zones[zoneKey] || 0;
    }

    punctureWheel(wheelIdx) {
      if (wheelIdx < 0 || wheelIdx > 3) return false;
      if ((this.wheels[wheelIdx].punctured && this.tireBlown[wheelIdx]) || this.wheelDetached[wheelIdx]) return false;
      this.wheels[wheelIdx].punctured = true;
      this.tireBlown[wheelIdx] = true;
      this.wheelDamage[wheelIdx] = Math.max(this.wheelDamage[wheelIdx], 0.76);
      if (this.visuals && typeof this.visuals.setTireBlown === 'function') {
        this.visuals.setTireBlown(wheelIdx, true);
      }
      const wp = this.wheelWorldPos[wheelIdx] || this.pos;
      this.realismEvents.push({
        type: 'tire_pop',
        wheelIdx: wheelIdx,
        worldPoint: { x: wp.x, y: wp.y + 0.15, z: wp.z }
      });
      return true;
    }

    punctureTire(wheelIdx) {
      return this.punctureWheel(wheelIdx);
    }

    punctureFrontTires() {
      let count = 0;
      if (this.punctureWheel(0)) count++;
      if (this.punctureWheel(1)) count++;
      return count;
    }

    punctureAllTires() {
      let count = 0;
      for (let i = 0; i < 4; i++) {
        if (this.punctureWheel(i)) count++;
      }
      return count;
    }

    applyImpact(localPoint, worldImpulse, impactSpeedMs, worldPoint, isCarToCar) {
      const lp = _impactLp;
      if (localPoint) {
        lp.x = clamp(safeFinite(localPoint.x, 0), -this.spec.halfWidth * 1.1, this.spec.halfWidth * 1.1);
        lp.y = clamp(safeFinite(localPoint.y, 0), -this.spec.halfHeight * 1.1, this.spec.halfHeight * 1.1);
        lp.z = clamp(safeFinite(localPoint.z, -this.spec.halfLength), -this.spec.halfLength * 1.1, this.spec.halfLength * 1.1);
      } else {
        lp.x = 0;
        lp.y = 0;
        lp.z = -this.spec.halfLength;
      }
      const imp = safeFinite(worldImpulse, 0);
      const spd = safeFinite(impactSpeedMs, imp / this.spec.mass);
      const dv = Math.max(spd, imp / this.spec.mass);

      const wp = _impactWp;
      if (worldPoint) {
        wp.x = safeFinite(worldPoint.x, this.pos.x);
        wp.y = safeFinite(worldPoint.y, this.pos.y);
        wp.z = safeFinite(worldPoint.z, this.pos.z);
      } else {
        wp.x = this.pos.x + lp.x * _basis.r00 + lp.y * _basis.r01 + lp.z * _basis.r02;
        wp.y = this.pos.y + lp.x * _basis.r10 + lp.y * _basis.r11 + lp.z * _basis.r12;
        wp.z = this.pos.z + lp.x * _basis.r20 + lp.y * _basis.r21 + lp.z * _basis.r22;
      }

      if (dv > 1.2) {
        this.lastEvents.push({
          impulse: imp,
          worldPoint: { x: wp.x, y: wp.y, z: wp.z },
          speedMs: dv,
          isCarToCar: Boolean(isCarToCar)
        });
      }

      if (dv < 3.2) return;
      const dmgScale = this.tuning ? this.tuning.damageScale : 1.0;
      if (dmgScale <= 0.0001) return;

      // Reinforced 3-stage progressive damage curve:
      // Mild (<42 km/h) -> light cosmetic denting, preserves tires/radiator/engine;
      // Medium (42-62 km/h) -> progressive fender/bumper crush, drivable;
      // Severe (>65 km/h or repeated heavy wrecks) -> full structural/wheel/drivetrain collapse.
      const normDv = Math.max(0, (dv - 3.2) / 14.8);
      const curved = normDv < 0.72
        ? (Math.pow(normDv / 0.72, 2.12) * 0.50)
        : (0.50 + Math.pow((normDv - 0.72) / 0.28, 1.15) * 0.50);
      const armorStage = this.tuning ? clamp(Math.round(this.tuning.armorStage || 0), 0, 3) : 0;
      const armorStageMult = Math.max(0.25, 1.0 - armorStage * 0.20);
      const severity = clamp(curved * dmgScale * armorStageMult, 0.018 * Math.min(dmgScale, 1.0) * armorStageMult, 1.95);

      // Compute raw unclamped energy per structural zone so repeated hits NEVER stop causing damage!
      const prevFC = this.zones.FC;
      let rawFL = 0, rawFC = 0, rawFR = 0, rawML = 0, rawMR = 0, rawRL = 0, rawRR = 0, rawROOF = 0;
      const zoneRadius = Math.max(2.35, this.spec.halfLength * 1.05);

      for (let i = 0; i < ZONE_KEYS.length; i++) {
        const zk = ZONE_KEYS[i];
        const a = this.zoneAnchors[zk];
        const dx = lp.x - a.x;
        const dy = lp.y - a.y;
        const dz = lp.z - a.z;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < zoneRadius) {
          const w = Math.pow(1.0 - dist / zoneRadius, 1.35);
          let armorMult = 1.0;
          if (this.tuning && this.tuning.bullbar && !this.bullbarDetached && (zk === 'FC' || zk === 'FL' || zk === 'FR')) {
            armorMult = 0.65;
          } else if (this.tuning && this.tuning.rollcage && zk === 'ROOF') {
            armorMult = 0.55;
          }
          const rawDelta = severity * w * 1.04 * armorMult;
          this.zones[zk] = clamp(this.zones[zk] + rawDelta, 0, 1.0);
          if (zk === 'FL') rawFL = rawDelta;
          else if (zk === 'FC') rawFC = rawDelta;
          else if (zk === 'FR') rawFR = rawDelta;
          else if (zk === 'ML') rawML = rawDelta;
          else if (zk === 'MR') rawMR = rawDelta;
          else if (zk === 'RL') rawRL = rawDelta;
          else if (zk === 'RR') rawRR = rawDelta;
          else if (zk === 'ROOF') rawROOF = rawDelta;
        }
      }

      // Couple structural crush into radiator, engine, exhaust, chassis, and wheels using RAW unclamped energy
      const frontRaw = rawFC * 0.90 + (rawFL + rawFR) * 0.40;
      const cabinRaw = rawROOF * 0.85 + (rawML + rawMR) * 0.45;
      const rearRaw = (rawRL + rawRR) * 0.55;

      if (frontRaw > 0) {
        // Reinforced front bulkhead: shrugs off mild/medium bumps, punctures radiator & kills engine on severe/repeated wrecks
        const radMult = (severity > 0.62 || this.zones.FC > 0.54) ? 0.86 : 0.26;
        this.radiatorHealth = clamp(this.radiatorHealth - frontRaw * radMult, 0.0, 1.0);
        const engMult = (this.zones.FC > 0.50 || severity > 0.62) ? 0.40 : 0.09;
        const maxSingleHitDrop = prevFC < 0.54 ? 0.30 : 0.78;
        const engDrop = Math.min(frontRaw * engMult, maxSingleHitDrop);
        this.engineHealth = clamp(this.engineHealth - engDrop, 0.0, 1.0);
      }
      if (cabinRaw > 0) {
        const cabScale = severity > 0.58 ? 1.0 : 0.45;
        this.radiatorHealth = clamp(this.radiatorHealth - cabinRaw * 0.24 * cabScale, 0.0, 1.0);
        this.engineHealth = clamp(this.engineHealth - cabinRaw * 0.44 * cabScale, 0.0, 1.0);
      }
      if (rearRaw > 0) {
        const rearScale = severity > 0.55 ? 1.0 : 0.45;
        this.exhaustHealth = clamp(this.exhaustHealth - rearRaw * 0.74 * rearScale, 0.0, 1.0);
        this.engineHealth = clamp(this.engineHealth - rearRaw * 0.08 * rearScale, 0.0, 1.0);
      }

      // Accumulate permanent chassis twist/bend from heavy side & roof hits
      if (rawML > 0.08 || rawMR > 0.08 || rawROOF > 0.12) {
        const bendDir = (rawMR - rawML) !== 0 ? Math.sign(rawMR - rawML) : (lp.x >= 0 ? 1 : -1);
        this.chassisBend = clamp(this.chassisBend + bendDir * (rawML + rawMR + rawROOF * 0.65) * 0.36, -1.0, 1.0);
        if (this.visuals && typeof this.visuals.setChassisBend === 'function') {
          this.visuals.setChassisBend(this.chassisBend);
        }
      }

      // Bend & collapse wheels from heavy corner hits OR vertical roof/cabin crushing (gentle on light bumps)
      const wheelMult = severity > 0.60 ? 0.76 : 0.36;
      const roofWheelCrush = rawROOF * (severity > 0.55 ? 0.42 : 0.18);
      if (rawFL + roofWheelCrush > 0) this.wheelDamage[0] = clamp(this.wheelDamage[0] + rawFL * wheelMult + roofWheelCrush, 0, 1);
      if (rawFR + roofWheelCrush > 0) this.wheelDamage[1] = clamp(this.wheelDamage[1] + rawFR * wheelMult + roofWheelCrush, 0, 1);
      if (rawRL + roofWheelCrush > 0) this.wheelDamage[2] = clamp(this.wheelDamage[2] + rawRL * wheelMult + roofWheelCrush, 0, 1);
      if (rawRR + roofWheelCrush > 0) this.wheelDamage[3] = clamp(this.wheelDamage[3] + rawRR * wheelMult + roofWheelCrush, 0, 1);

      // Ensure basis matches this vehicle before computing wheel world positions
      updateBasis(this.yaw, this.pitch, this.roll);

      // Systemic failure 1: Blown tires & detached wheels
      for (let i = 0; i < 4; i++) {
        const hp = this.wheelHardpoints[i];
        const wwx = this.pos.x + hp.lx * _basis.r00 + hp.ly * _basis.r01 + hp.lz * _basis.r02;
        const wwy = this.pos.y + hp.lx * _basis.r10 + hp.ly * _basis.r11 + hp.lz * _basis.r12;
        const wwz = this.pos.z + hp.lx * _basis.r20 + hp.ly * _basis.r21 + hp.lz * _basis.r22;

        if (this.wheelDamage[i] >= 0.58 && !this.springBroken[i]) {
          this.springBroken[i] = true;
          this.realismEvents.push({
            type: 'spring_snap',
            wheelIdx: i,
            worldPoint: { x: wwx, y: wwy, z: wwz }
          });
        }

        if (this.wheelDamage[i] >= 0.74 && !this.tireBlown[i]) {
          this.tireBlown[i] = true;
          this.wheels[i].punctured = true;
          if (this.visuals && typeof this.visuals.setTireBlown === 'function') {
            this.visuals.setTireBlown(i, true);
          }
          this.realismEvents.push({
            type: 'tire_pop',
            wheelIdx: i,
            worldPoint: { x: wwx, y: wwy, z: wwz }
          });
        }

        if (this.wheelDamage[i] >= 0.92 && severity > 0.64 && !this.wheelDetached[i]) {
          this.wheelDetached[i] = true;
          this.tireBlown[i] = true;
          this.wheels[i].punctured = true;
          this.realismEvents.push({
            type: 'wheel_detach',
            wheelIdx: i,
            worldPoint: { x: wwx, y: wwy, z: wwz }
          });
          let wheelMesh = null;
          if (this.visuals && typeof this.visuals.detachWheel === 'function') {
            wheelMesh = this.visuals.detachWheel(i);
          }
          if (this.debrisManager && typeof this.debrisManager.spawnFromPanel === 'function') {
            const outSpd = 3.5 + severity * 2.6;
            const fwdSpd = 2.4 + severity * 2.0;
            const ejectVel = {
              x: this.vel.x * 0.85 + _basis.r00 * hp.side * outSpd - _basis.r02 * fwdSpd,
              y: Math.max(1.6, Math.abs(this.vel.y) + 2.2 + severity * 1.8),
              z: this.vel.z * 0.85 + _basis.r20 * hp.side * outSpd - _basis.r22 * fwdSpd
            };
            const angVel = {
              x: -(7.0 + severity * 5.0),
              y: hp.side * (2.2 + severity * 2.0),
              z: -hp.side * (3.0 + severity * 2.4)
            };
            const wr = this.spec.wheelRadius || 0.34;
            const ww = (this.spec.wheelWidth || 0.22) * 0.5;
            this.debrisManager.spawnFromPanel(
              this,
              wheelMesh,
              (wheelMesh && wheelMesh.position) ? wheelMesh.position : { x: wwx, y: wwy, z: wwz },
              wheelMesh ? wheelMesh.quaternion : null,
              ejectVel,
              angVel,
              [ww, wr, wr]
            );
          }
        }
      }

      // Total structural collapse kills engine/drivetrain
      const avgCrush = (this.zones.FL + this.zones.FC + this.zones.FR + this.zones.ML + this.zones.MR + this.zones.ROOF) / 6.0;
      if (this.engineHealth <= 0.08 || this.zones.ROOF >= 0.88 || avgCrush >= 0.82) {
        this.engineHealth = Math.min(this.engineHealth, 0.04);
        this.engineSeized = true;
      }

      // Item 1: Detachable rear axle on extreme rear/side hits
      if (!this.rearAxleDetached && !this.splitInHalf && severity >= 0.74 && (this.zones.RL + this.zones.RR) >= 1.55) {
        this.rearAxleDetached = true;
        if (!this.driveshaftBroken) {
          this.driveshaftBroken = true;
          this.realismEvents.push({
            type: 'driveshaft_snap',
            worldPoint: { x: this.pos.x, y: this.pos.y - this.spec.halfHeight * 0.4, z: this.pos.z }
          });
        }
        this.wheelDetached[2] = true;
        this.wheelDetached[3] = true;
        this.tireBlown[2] = true;
        this.tireBlown[3] = true;
        this.wheels[2].punctured = true;
        this.wheels[3].punctured = true;
        this.realismEvents.push({
          type: 'axle_detach',
          worldPoint: { x: this.pos.x, y: this.pos.y - 0.2, z: this.pos.z }
        });
        if (this.visuals) {
          if (typeof this.visuals.detachWheel === 'function') {
            this.visuals.detachWheel(2);
            this.visuals.detachWheel(3);
          }
          if (typeof this.visuals.detachRearAxle === 'function') {
            const axleMesh = this.visuals.detachRearAxle();
            if (axleMesh && this.debrisManager && typeof this.debrisManager.spawnFromPanel === 'function') {
              this.debrisManager.spawnFromPanel(
                this, axleMesh,
                (axleMesh.position ? axleMesh.position : { x: this.pos.x, y: this.pos.y, z: this.pos.z }),
                axleMesh.quaternion || null,
                { x: this.vel.x * 0.4, y: 2.2, z: this.vel.z * 0.4 },
                { x: 2.5, y: 1.8, z: 3.0 },
                [this.spec.halfWidth * 0.9, 0.22, 0.25]
              );
            }
          }
        }
      }

      // Item 2: Staged windshield & window glass shattering (0 -> 1 crack -> 2 spiderweb -> 3 shattered shards)
      const glassStress = Math.max(
        this.zones.ROOF * 1.12,
        (this.zones.FC + this.zones.FL + this.zones.FR) * 0.44,
        Math.max(this.zones.ML, this.zones.MR) * 0.78
      );
      const nextGlass = glassStress >= 0.78 ? 3 : (glassStress >= 0.50 ? 2 : (glassStress >= 0.24 ? 1 : 0));
      if (nextGlass > this.glassStage) {
        this.glassStage = nextGlass;
        if (this.visuals && typeof this.visuals.setGlassStage === 'function') {
          this.visuals.setGlassStage(this.glassStage);
        }
        if (this.glassStage === 3) {
          this.realismEvents.push({
            type: 'glass_shatter',
            worldPoint: { x: this.pos.x, y: this.pos.y + this.spec.halfHeight * 0.7, z: this.pos.z }
          });
        }
      }

      // Item 3: Ejectable engine block on extreme frontal impacts (>92 km/h)
      if (!this.engineEjected && dv >= 25.5 && this.zones.FC >= 0.92 && this.engineHealth <= 0.16) {
        this.engineEjected = true;
        this.engineSeized = true;
        this.engineHealth = 0;
        this.hoodUnlatched = true;
        this.hoodVel += 5.5;
        this.realismEvents.push({
          type: 'engine_eject',
          worldPoint: { x: wp.x, y: wp.y + 0.35, z: wp.z }
        });
        if (this.visuals && typeof this.visuals.ejectEngine === 'function') {
          const engMesh = this.visuals.ejectEngine();
          if (engMesh && this.debrisManager && typeof this.debrisManager.spawnFromPanel === 'function') {
            const fwdX = -_basis.r02;
            const fwdZ = -_basis.r22;
            this.debrisManager.spawnFromPanel(
              this, engMesh,
              (engMesh.position ? engMesh.position : { x: wp.x, y: wp.y + 0.3, z: wp.z }),
              engMesh.quaternion || null,
              { x: this.vel.x * 0.65 + fwdX * 6.5, y: Math.max(4.2, Math.abs(this.vel.y) + 3.8), z: this.vel.z * 0.65 + fwdZ * 6.5 },
              { x: 5.2, y: 3.4, z: -4.1 },
              [0.36, 0.32, 0.42]
            );
          }
        }
      }

      // Item 10: Detachable garage add-ons under heavy impact
      if (this.tuning && this.tuning.bullbar && !this.bullbarDetached && this.zones.FC >= 0.72 && severity >= 0.72) {
        this.bullbarDetached = true;
        if (this.visuals && typeof this.visuals.setGarageParts === 'function') {
          this.visuals.setGarageParts({ bullbar: false, rollcage: this.tuning.rollcage, spoiler: this.tuning.spoiler && !this.spoilerDetached });
        }
      }
      if (this.tuning && this.tuning.spoiler && !this.spoilerDetached && (this.zones.RL + this.zones.RR) >= 0.95) {
        this.spoilerDetached = true;
        if (this.visuals && typeof this.visuals.setGarageParts === 'function') {
          this.visuals.setGarageParts({ bullbar: this.tuning.bullbar && !this.bullbarDetached, rollcage: this.tuning.rollcage, spoiler: false });
        }
      }

      // Extreme T-bone / crusher impact can shear the chassis completely in half!
      if (!this.splitInHalf && severity >= 0.78 && ((this.zones.ML + this.zones.MR) >= 1.62 || (this.zones.ROOF >= 0.90 && avgCrush >= 0.74))) {
        this.splitInHalf = true;
        this.rearAxleDetached = true;
        this.driveshaftBroken = true;
        this.fuelLeak = 1.0;
        this.fuelLeakRate = 1.0;
        this.wheelDetached[2] = true;
        this.wheelDetached[3] = true;
        this.tireBlown[2] = true;
        this.tireBlown[3] = true;
        this.wheels[2].punctured = true;
        this.wheels[3].punctured = true;
        this.detachedSet.add('bumperRear');
        this.detachedSet.add('trunk');
        this.realismEvents.push({
          type: 'split_half',
          worldPoint: { x: this.pos.x, y: this.pos.y + 0.3, z: this.pos.z }
        });
        let rearHalfMesh = null;
        if (this.visuals && typeof this.visuals.splitVehicleHalf === 'function') {
          rearHalfMesh = this.visuals.splitVehicleHalf();
        }
        if (rearHalfMesh && this.debrisManager && typeof this.debrisManager.spawnFromPanel === 'function') {
          const ejectVel = {
            x: this.vel.x * 0.45 + _basis.r02 * 4.5 + (lp.x >= 0 ? -2.2 : 2.2),
            y: Math.max(2.6, Math.abs(this.vel.y) + 3.2),
            z: this.vel.z * 0.45 + _basis.r22 * 4.5
          };
          const angVel = { x: 2.8, y: (lp.x >= 0 ? -3.4 : 3.4), z: 1.9 };
          this.debrisManager.spawnFromPanel(
            this,
            rearHalfMesh,
            (rearHalfMesh && rearHalfMesh.position) ? rearHalfMesh.position : { x: this.pos.x, y: this.pos.y, z: this.pos.z },
            rearHalfMesh ? rearHalfMesh.quaternion : null,
            ejectVel,
            angVel,
            [this.spec.halfWidth, this.spec.halfHeight * 0.85, this.spec.halfLength * 0.5]
          );
        }
      }

      // Systemic failure 2: Fuel leak, coolant leak, oil leak & engine/fuel fire ignition
      const isUnderbodyHit = lp.y < -this.spec.halfHeight * 0.42 && severity > 0.45;
      if (rearRaw > 0.35 || (this.zones.RL + this.zones.RR) > 1.15 || isUnderbodyHit) {
        this.fuelLeakRate = clamp(this.fuelLeakRate + Math.max(rearRaw * 0.80, 0.24 * severity), 0, 1);
        this.fuelLeak = this.fuelLeakRate;
      }
      if (frontRaw > 0.30 || this.radiatorHealth < 0.65 || isUnderbodyHit) {
        this.coolantLeakRate = clamp(this.coolantLeakRate + Math.max(frontRaw * 0.68, (1.0 - this.radiatorHealth) * 0.42, isUnderbodyHit ? 0.22 * severity : 0), 0, 1);
      }
      if (this.engineHealth < 0.42) {
        this.oilLeak = clamp(this.oilLeak + (0.42 - this.engineHealth) * 0.75 + frontRaw * 0.30, 0, 1);
      }
      if ((this.oilLeak > 0.44 && severity > 0.66) || (this.fuelLeakRate > 0.52 && severity > 0.66) || (this.fuelLeakRate > 0.15 && this.engineTemp > 118) || this.engineTemp > 138) {
        this.fireIntensity = Math.max(this.fireIntensity, 0.20);
      }

      // Systemic failure 4: Driveshaft snap, dragging exhaust & broken steering tie-rod
      if (!this.driveshaftBroken && ((this.zones.ML + this.zones.MR + this.zones.RL + this.zones.RR) > 2.45 || (avgCrush > 0.68 && severity > 0.62))) {
        this.driveshaftBroken = true;
        this.realismEvents.push({
          type: 'driveshaft_snap',
          worldPoint: { x: this.pos.x, y: this.pos.y - this.spec.halfHeight * 0.4, z: this.pos.z }
        });
      }
      if (!this.exhaustDragging && this.exhaustHealth < 0.32) {
        this.exhaustDragging = true;
        if (this.visuals && typeof this.visuals.setExhaustDragging === 'function') {
          this.visuals.setExhaustDragging(true);
        }
      }
      if (!this.steeringBroken && ((this.wheelDamage[0] + this.wheelDamage[1]) >= 1.64 || this.wheelDetached[0] || this.wheelDetached[1])) {
        this.steeringBroken = true;
      }

      // Pop physical latches before panels detach completely (requires medium-heavy damage, not light bumps)
      if (!this.detachedSet.has('hood') && (this.zones.FC >= 0.38 || (this.zones.FL + this.zones.FR) >= 0.66)) {
        if (!this.hoodUnlatched) {
          this.hoodUnlatched = true;
          this.hoodVel += 1.6 + severity * 2.2;
        } else if (severity > 0.35) {
          // Preserve unlatched state across subsequent damage ticks and add a rattle impulse
          this.hoodVel += severity * 0.8;
        }
      }
      if (!this.doorLUnlatched && !this.detachedSet.has('doorL') && this.zones.ML >= 0.42) {
        this.doorLUnlatched = true;
        this.doorLVel += 1.8 + severity * 2.5;
      }
      if (!this.doorRUnlatched && !this.detachedSet.has('doorR') && this.zones.MR >= 0.42) {
        this.doorRUnlatched = true;
        this.doorRVel += 1.8 + severity * 2.5;
      }
      if (!this.trunkUnlatched && !this.detachedSet.has('trunk') && Math.max(this.zones.RL, this.zones.RR) >= 0.44) {
        this.trunkUnlatched = true;
        this.trunkVel += 1.5 + severity * 2.0;
      }

      // Update visual mesh deformation
      if (this.visuals && typeof this.visuals.applyZoneDeformation === 'function') {
        this._zoneDamageView.FL = this.zones.FL;
        this._zoneDamageView.FC = this.zones.FC;
        this._zoneDamageView.FR = this.zones.FR;
        this._zoneDamageView.ML = this.zones.ML;
        this._zoneDamageView.MR = this.zones.MR;
        this._zoneDamageView.RL = this.zones.RL;
        this._zoneDamageView.RR = this.zones.RR;
        this._zoneDamageView.RC = Math.max(this.zones.RL, this.zones.RR);
        this._zoneDamageView.ROOF = this.zones.ROOF;
        this.visuals.applyZoneDeformation(this._zoneDamageView, lp, severity);
      }

      // Check panel detachment thresholds & spawn rigid debris
      for (let i = 0; i < DETACHABLE_PANELS.length; i++) {
        const dp = DETACHABLE_PANELS[i];
        if (this.detachedSet.has(dp.id)) continue;
        const zDmg = this._getPanelZoneDamage(dp.zone);
        if (zDmg >= dp.threshold) {
          this.detachedSet.add(dp.id);
          let debrisMesh = null;
          if (this.visuals && typeof this.visuals.detachPanel === 'function') {
            debrisMesh = this.visuals.detachPanel(dp.id);
          }
          if (this.debrisManager && typeof this.debrisManager.spawnFromPanel === 'function') {
            const ejectVel = {
              x: this.vel.x * 0.65 + (lp.x >= 0 ? 1 : -1) * (1.8 + severity * 2.5),
              y: Math.max(1.8, Math.abs(this.vel.y) + 2.4 + severity * 3.2),
              z: this.vel.z * 0.65 + (lp.z >= 0 ? 1 : -1) * (1.5 + severity * 2.2)
            };
            const angVel = {
              x: (i % 2 === 0 ? 1 : -1) * (3.0 + severity * 5.0),
              y: (i % 3 === 0 ? -1 : 1) * (2.5 + severity * 4.5),
              z: (lp.x >= 0 ? -1 : 1) * (2.0 + severity * 3.5)
            };
            this.debrisManager.spawnFromPanel(
              this,
              debrisMesh,
              (debrisMesh && debrisMesh.position) ? debrisMesh.position : wp,
              debrisMesh ? debrisMesh.quaternion : null,
              ejectVel,
              angVel,
              dp.halfExtents
            );
          }
        }
      }
    }

    _nearestZoneKey(lp) {
      let bestK = 'FC';
      let bestD = Infinity;
      for (let i = 0; i < ZONE_KEYS.length; i++) {
        const zk = ZONE_KEYS[i];
        const a = this.zoneAnchors[zk];
        const dx = lp.x - a.x;
        const dy = lp.y - a.y;
        const dz = lp.z - a.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < bestD) {
          bestD = d2;
          bestK = zk;
        }
      }
      return bestK;
    }

    /**
     * Substep-safe contact impact wrapper: prevents 120Hz micro-rebounds from
     * multiplying a single crash by 3-4x while always passing stronger follow-up spikes.
     */
    _applyContactImpact(localPoint, worldImpulse, impactSpeedMs, worldPoint, isCarToCar) {
      const zk = this._nearestZoneKey(localPoint);
      const dv = Math.max(safeFinite(impactSpeedMs, 0), safeFinite(worldImpulse, 0) / this.spec.mass);
      if (this._contactCooldown[zk] > 0) {
        if (dv <= this._contactPeak[zk] * 1.18) {
          return;
        }
        const excessDv = dv - this._contactPeak[zk] * 0.85;
        this._contactPeak[zk] = dv;
        this._contactCooldown[zk] = 0.12;
        this.applyImpact(localPoint, excessDv * this.spec.mass, excessDv, worldPoint, isCarToCar);
        return;
      }
      this._contactCooldown[zk] = 0.12;
      this._contactPeak[zk] = dv;
      this.applyImpact(localPoint, worldImpulse, impactSpeedMs, worldPoint, isCarToCar);
    }

    _filterNearbyColliders(track, pad) {
      const out = this._nearbyColliders;
      out.length = 0;
      this._nearbyCollidersReady = true;
      if (!track) return out;
      const src = (typeof track.collidersNear === 'function')
        ? track.collidersNear(this.pos.x, this.pos.z)
        : track.colliders;
      if (!src || src.length === 0) return out;
      const cx = this.pos.x;
      const cz = this.pos.z;
      const r = pad;
      for (let i = 0; i < src.length; i++) {
        const col = src[i];
        if (!col || !col.solid) continue;
        const lim = r + col.hx + col.hz;
        const dx = cx - col.cx;
        const dz = cz - col.cz;
        if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
        out.push(col);
      }
      return out;
    }

    _resolveStaticColliders(track, prevX, prevZ, prevY) {
      if (!track) return;
      const colliders = this._nearbyCollidersReady
        ? this._nearbyColliders
        : ((typeof track.collidersNear === 'function')
          ? track.collidersNear(this.pos.x, this.pos.z)
          : track.colliders);
      const s = this.spec;
      // A16: Dynamic Split-Half OBB shrinks to front half when splitInHalf === true
      const activeHL = this.splitInHalf ? (s.halfLength * 0.52) : s.halfLength;
      const obbShift = this.splitInHalf ? (s.halfLength * 0.48) : 0;
      const fxCar = -Math.sin(this.yaw);
      const fzCar = -Math.cos(this.yaw);
      const obbX = this.pos.x + fxCar * obbShift;
      const obbZ = this.pos.z + fzCar * obbShift;

      let minY = this.pos.y - s.halfHeight;
      let maxY = this.pos.y + s.halfHeight;
      const prevBottom = Number.isFinite(prevY) ? (prevY - s.halfHeight) : minY;

      const hasPrev = Number.isFinite(prevX) && Number.isFinite(prevZ);
      const moveDx = hasPrev ? (this.pos.x - prevX) : 0;
      const moveDz = hasPrev ? (this.pos.z - prevZ) : 0;
      const moveDist = hasPrev ? Math.hypot(moveDx, moveDz) : 0;
      const doSweep = hasPrev && moveDist > 0.2;
      const midX = doSweep ? (prevX + moveDx * 0.5) : this.pos.x;
      const midZ = doSweep ? (prevZ + moveDz * 0.5) : this.pos.z;
      const midObbX = midX + fxCar * obbShift;
      const midObbZ = midZ + fzCar * obbShift;
      const maxStaticPen = Math.max(s.halfWidth, activeHL) * 1.5;

      const reach = Math.hypot(s.halfWidth, activeHL) + (doSweep ? moveDist * 0.5 : 0);
      if (colliders) for (let i = 0; i < colliders.length; i++) {
        const c = colliders[i];
        if (!c.solid) continue;
        // cheap reject before the box test: open-world lists hold hundreds of far buildings
        const lim = reach + c.hx + c.hz;
        const ddx = obbX - c.cx, ddz = obbZ - c.cz;
        if (ddx > lim || ddx < -lim || ddz > lim || ddz < -lim) continue;
        // Vertical overlap check
        const boxTop = c.cy + c.hy;
        const boxBot = c.cy - c.hy;
        if (maxY < boxBot || minY > boxTop) continue;

        let hit = testOBB2D(
          obbX, obbZ, s.halfWidth, activeHL, this.yaw,
          c.cx, c.cz, c.hx, c.hz, c.yaw || 0
        );

        // Swept midpoint CCD test prevents high-speed tunneling through thin walls & props
        if (!hit && doSweep) {
          hit = testOBB2D(
            midObbX, midObbZ, s.halfWidth, activeHL, this.yaw,
            c.cx, c.cz, c.hx, c.hz, c.yaw || 0
          );
          if (hit) {
            this.pos.x = midX;
            this.pos.z = midZ;
          }
        }
        if (!hit) continue;

        // A17 + D17: 3D top-face static support — require prior elevation above top or horizontal overlap larger than vertical step
        const carBottom = this.pos.y - s.halfHeight;
        const vertStep = Math.max(0, boxTop - carBottom);
        if (carBottom >= boxTop - 0.45 && this.vel.y <= 1.5 && (prevBottom >= boxTop - 0.25 || _satRes.pen > vertStep)) {
          const impactVy = -this.vel.y;
          this.pos.y = boxTop + s.halfHeight;
          minY = this.pos.y - s.halfHeight;
          maxY = this.pos.y + s.halfHeight;
          if (this.vel.y < 0) this.vel.y = 0;
          if (impactVy > 3.5) {
            _worldPt.x = this.pos.x;
            _worldPt.y = boxTop;
            _worldPt.z = this.pos.z;
            this._worldToLocal(_worldPt.x, _worldPt.y, _worldPt.z, _localPt);
            this._applyContactImpact(_localPt, impactVy * s.mass * 0.5, impactVy * 0.65, _worldPt, false);
          }
          continue;
        }

        let pen = _satRes.pen;
        let nx = _satRes.nx;
        let nz = _satRes.nz;

        // Guard against thin-wall center-crossing flip: roll back to swept midpoint on entry side
        if (doSweep && (moveDx * nx + moveDz * nz) > 0 && (c.hx < 0.75 || c.hz < 0.75) && pen > Math.min(c.hx, c.hz) * 0.5) {
          if (testOBB2D(
            midObbX, midObbZ, s.halfWidth, activeHL, this.yaw,
            c.cx, c.cz, c.hx, c.hz, c.yaw || 0
          )) {
            this.pos.x = midX;
            this.pos.z = midZ;
            pen = _satRes.pen;
            nx = _satRes.nx;
            nz = _satRes.nz;
          }
        }

        // Clamped positional separation prevents explosive teleportation on deep overlaps
        const clampedPen = Math.min(pen, maxStaticPen);
        this.pos.x += nx * clampedPen;
        this.pos.z += nz * clampedPen;

        const vRelN = this.vel.x * nx + this.vel.z * nz;
        // Tangential vector along wall surface
        const tx = -nz;
        const tz = nx;
        const vTan = this.vel.x * tx + this.vel.z * tz;
        const absVTan = Math.abs(vTan);

        _worldPt.x = _satRes.cx;
        _worldPt.y = this.pos.y;
        _worldPt.z = _satRes.cz;
        this._worldToLocal(_worldPt.x, _worldPt.y, _worldPt.z, _localPt);

        if (vRelN < 0) {
          const absVN = Math.abs(vRelN);
          // Steel plastic yield: light bumps (<3.5 m/s) have slight bumper flex; hard wrecks absorb ~98% energy
          const restitution = absVN < 3.5 ? 0.065 : clamp(0.065 - (absVN - 3.5) * 0.008, 0.015, 0.065);
          const j = clamp(-(1 + restitution) * vRelN * s.mass, 0, s.mass * 55);
          const invM = 1.0 / s.mass;
          this.vel.x += nx * j * invM;
          this.vel.z += nz * j * invM;

          // Heavy steel-on-concrete crunch & scrape drag (binds metal instead of rubbery sliding)
          if (absVTan > 0.4) {
            const scrapeDecel = Math.min(absVTan * 0.42, absVN * 0.48 + 0.55);
            const signT = vTan > 0 ? 1 : -1;
            this.vel.x -= tx * signT * scrapeDecel;
            this.vel.z -= tz * signT * scrapeDecel;
          }

          // Yaw torque + metallic pitch/roll crunch transfer from off-center steel impact
          const rx = _satRes.cx - this.pos.x;
          const rz = _satRes.cz - this.pos.z;
          const torqueY = (rz * nx - rx * nz) * j * 0.28;
          this.angVel.y = clamp(this.angVel.y + torqueY / this.inertiaY, -6.5, 6.5);
          if (absVN > 4.5) {
            const fwdDot = -_basis.r02 * nx - _basis.r22 * nz;
            const rightDot = _basis.r00 * nx + _basis.r20 * nz;
            this.angVel.x = clamp(this.angVel.x + fwdDot * clamp(absVN * 0.055, 0, 1.35), -5.5, 5.5);
            this.angVel.z = clamp(this.angVel.z - rightDot * clamp(absVN * 0.065, 0, 1.45), -5.5, 5.5);
          }

          // Combine normal impact with grazing tangential energy if scraping hard
          const effImpactSpd = Math.hypot(Math.abs(vRelN), absVTan * 0.28);
          this._applyContactImpact(_localPt, Math.max(j, effImpactSpd * s.mass * 0.75), effImpactSpd, _worldPt, false);
        }

        // High-speed grazing scrape or sustained pinned crush (low vRelN) still damages & sparks
        if ((absVTan > 4.5 || pen > 0.08) && this._scrapeDmgCooldown <= 0) {
          const scrapeSpd = clamp(absVTan * 0.32 + pen * 9.0, 2.0, 10.5);
          if (absVTan > 4.5) {
            const signT = vTan > 0 ? 1 : -1;
            this.vel.x -= tx * signT * Math.min(absVTan * 0.06, 0.35);
            this.vel.z -= tz * signT * Math.min(absVTan * 0.06, 0.35);
          }
          this.scrapeIntensity = Math.max(this.scrapeIntensity, clamp(absVTan / 14.0, 0.28, 1.0));
          this.scrapePoint.x = _worldPt.x;
          this.scrapePoint.y = _worldPt.y;
          this.scrapePoint.z = _worldPt.z;
          if (scrapeSpd >= 2.2) {
            this._scrapeDmgCooldown = 0.20;
            this._applyContactImpact(_localPt, scrapeSpd * s.mass * 0.65, scrapeSpd, _worldPt, false);
          }
        }
      }

      // A17: 4 roof-corner contact probes for realistic rollover support, scraping, and roof crush
      if ((Math.abs(this.roll) > 0.65 || Math.abs(this.pitch) > 0.65) && typeof track.getGroundInfo === 'function') {
        updateBasis(this.yaw, this.pitch, this.roll);
        const roofX = s.halfWidth * 0.78;
        const roofY = s.halfHeight;
        const roofZ = activeHL * 0.58;
        let maxPen = 0;
        let hitCount = 0;
        let hitLocalX = 0, hitLocalZ = 0;
        let hitWorldX = this.pos.x, hitWorldY = this.pos.y, hitWorldZ = this.pos.z;
        for (let ci = 0; ci < 4; ci++) {
          const lx = (ci & 1) ? roofX : -roofX;
          const lz = (ci < 2) ? -roofZ : roofZ;
          const wx = this.pos.x + _basis.r00 * lx + _basis.r01 * roofY + _basis.r02 * lz;
          const wy = this.pos.y + _basis.r10 * lx + _basis.r11 * roofY + _basis.r12 * lz;
          const wz = this.pos.z + _basis.r20 * lx + _basis.r21 * roofY + _basis.r22 * lz;
          const gi = track.getGroundInfo(wx, wz);
          const gndY = (gi && Number.isFinite(gi.height)) ? gi.height : 0;
          const penR = (gndY + 0.04) - wy;
          if (penR > 0) {
            hitCount++;
            if (penR > maxPen) {
              maxPen = penR;
              hitLocalX = lx;
              hitLocalZ = lz;
              hitWorldX = wx;
              hitWorldY = gndY + 0.04;
              hitWorldZ = wz;
            }
          }
        }
        if (hitCount > 0) {
          this.pos.y += Math.min(maxPen, 0.85);
          const downV = -this.vel.y;
          if (this.vel.y < 0) this.vel.y = Math.max(0, -this.vel.y * 0.06);
          const roofDamp = 0.88;
          this.vel.x *= roofDamp;
          this.vel.z *= roofDamp;
          this.angVel.x *= 0.85;
          this.angVel.y *= 0.90;
          this.angVel.z *= 0.85;
          const roofImp = Math.min(s.mass * 12, (downV * 0.6 + maxPen * 6.0) * s.mass * 0.18);
          this.angVel.x = clamp(this.angVel.x - hitLocalZ * roofImp / this.inertiaX * 0.15, -5.0, 5.0);
          this.angVel.z = clamp(this.angVel.z + hitLocalX * roofImp / this.inertiaZ * 0.15, -5.0, 5.0);
          if (downV > 2.2 && this._scrapeDmgCooldown <= 0) {
            this._scrapeDmgCooldown = 0.22;
            _localPt.x = hitLocalX;
            _localPt.y = roofY;
            _localPt.z = hitLocalZ;
            _worldPt.x = hitWorldX;
            _worldPt.y = hitWorldY;
            _worldPt.z = hitWorldZ;
            this._applyContactImpact(_localPt, downV * s.mass * 0.55, downV, _worldPt, false);
          }
        }
      }
    }

    _resolveCarCollisions(otherVehicles) {
      if (!otherVehicles || otherVehicles.length === 0) return;
      for (let i = 0; i < otherVehicles.length; i++) {
        const other = otherVehicles[i];
        if (!other || other === this) continue;
        resolveVehicleCollision(this, other);
      }
    }

    _updateThermal(dt, throttle, brake, speedMs) {
      const s = this.spec;
      const rpmNorm = clamp(this.rpm / s.redlineRpm, 0, 1.15);

      // Engine heat generation: healthy cars stay safely cooled; punctured radiator rapidly overheats under load
      let heatIn = 0;
      if (!this.engineSeized) {
        const load = 0.14 + throttle * 0.86;
        const dmgMult = 1.0 + (1.0 - this.engineHealth) * 1.25 + (1.0 - this.radiatorHealth) * 0.65 + (this.oilTemp > 135 ? 0.35 : 0);
        const swapHeat = (this.tuning && this.tuning.engineSwap === 'v8swap') ? 1.22 : ((this.tuning && this.tuning.engineSwap === 'turbo') ? 1.14 : 1.0);
        heatIn = (1.1 + (rpmNorm * rpmNorm * 4.8 + throttle * 3.8) * load) * dmgMult * swapHeat;
      }

      // Healthy radiator + electric fan + airflow easily hold engine around 88-100C even at full throttle
      // Progressive fluid loss from ruptured fuel/coolant lines
      if (this.fuelLeakRate > 0) {
        this.fuelLevel = clamp(this.fuelLevel - this.fuelLeakRate * 0.035 * dt, 0, 1);
      }
      if (this.coolantLeakRate > 0) {
        this.coolantLevel = clamp(this.coolantLevel - this.coolantLeakRate * 0.045 * dt, 0, 1);
      }
      this.fuelLeak = this.fuelLeakRate;

      const fanFactor = clamp((this.coolantTemp - 88.0) / 10.0, 0, 1);
      const ramAir = clamp(speedMs / 20.0, 0, 1.8);
      const thermostat = clamp((this.coolantTemp - 78.0) / 10.0, 0.08, 1.0);
      const coolantEff = clamp(this.coolantLevel * (1.0 - this.coolantLeakRate * 0.35), 0.12, 1.0);
      const radCapacity = 0.014 + this.radiatorHealth * coolantEff * thermostat * (0.24 + ramAir * 0.16 + fanFactor * 0.18);
      const coolOut = Math.max(0, this.coolantTemp - AMBIENT_TEMP) * radCapacity;

      // Coupled engine <-> water-jacket coolant exchange (boils >108C, seizes at 142C)
      const engToCoolant = (this.engineTemp - this.coolantTemp) * (0.90 + this.radiatorHealth * 0.55);
      this.engineTemp = clamp(this.engineTemp + (heatIn - engToCoolant * 0.78 - (this.engineTemp - AMBIENT_TEMP) * 0.015) * dt, AMBIENT_TEMP, 168);
      this.coolantTemp = clamp(this.coolantTemp + (engToCoolant * 0.96 - coolOut) * dt, AMBIENT_TEMP, 155);

      // Oil temperature lags engine temperature
      const targetOil = this.engineTemp + 3.0 + rpmNorm * 8.0;
      this.oilTemp = clamp(this.oilTemp + (targetOil - this.oilTemp) * 0.25 * dt, AMBIENT_TEMP, 168);

      // Brake rotor thermal model
      const brakeHeatIn = brake * speedMs * 4.5;
      const brakeCool = Math.max(0, this.brakeTemp - AMBIENT_TEMP) * (0.045 + speedMs * 0.005);
      this.brakeTemp = clamp(this.brakeTemp + (brakeHeatIn - brakeCool) * dt, AMBIENT_TEMP, 680);

      // Failure & particle rates
      this.steamRate = this.hydrolocked
        ? 0.85
        : (this.coolantTemp > 108.0 ? clamp((this.coolantTemp - 108.0) / 20.0, 0, 1) : 0);
      this.smokeRate = this.engineTemp > 125.0
        ? clamp((this.engineTemp - 125.0) / 20.0, 0, 1)
        : (this.engineHealth < 0.40 ? clamp((0.40 - this.engineHealth) * 1.4, 0, 0.8) : 0);

      // Sparks or high engine temp (>118C) while leaking fuel ignite progressive fire (0 -> 1 over ~7s)
      const hasSparks = (this.scrapeIntensity > 0.18 || this.rimGrindIntensity > 0.18 || this._anyRimSpark);
      if (this.fireIntensity <= 0 && !this.exploded && this.fuelLeakRate > 0.15 && (hasSparks || this.engineTemp > 118.0)) {
        this.fireIntensity = 0.05;
      }

      // Spreading engine/fuel fire & single catastrophic fuel-tank detonation at fireIntensity >= 1.0
      if (this.fireIntensity > 0) {
        if (!this.exploded) {
          this.fireIntensity = clamp(this.fireIntensity + dt * (1.0 / 7.0), 0, 1.0);
        }
        this.engineTemp = clamp(this.engineTemp + 14.0 * this.fireIntensity * dt, AMBIENT_TEMP, 168);
        this.fireTimer += dt * this.fireIntensity;
        if (this.fireIntensity >= 1.0 && !this.exploded) {
          this.exploded = true;
          this.engineSeized = true;
          this.engineHealth = 0;
          this.realismEvents.push({
            type: 'fuel_explosion',
            worldPoint: { x: this.pos.x, y: this.pos.y + 0.4, z: this.pos.z }
          });
          const radAng = (this.yaw || 0) + Math.sin(this._simTime * 17.3) * Math.PI;
          this.vel.x = clamp(this.vel.x + Math.cos(radAng) * 3.8, -85, 85);
          this.vel.y = clamp(this.vel.y + 7.2, -35, 35);
          this.vel.z = clamp(this.vel.z + Math.sin(radAng) * 3.8, -85, 85);
          this.angVel.x = clamp(this.angVel.x + 2.4, -7, 7);
          this.angVel.z = clamp(this.angVel.z + 1.9, -7, 7);
        }
      }

      if (this.engineTemp >= 142.0 || this.engineHealth <= 0.05 || this.hydrolocked) {
        this.engineSeized = true;
      }
    }

    _substep(dt, controls, track, otherVehicles, skipInternalCarCollisions) {
      this._lastInput = controls || null;
      const s = this.spec;
      const throttle = clamp(safeFinite(controls.throttle, 0), 0, 1);
      const brake = clamp(safeFinite(controls.brake, 0), 0, 1);
      const steerIn = clamp(safeFinite(controls.steer, 0), -1, 1);
      const handbrake = clamp(safeFinite(controls.handbrake, 0), 0, 1);
      const nitroIn = clamp(safeFinite(controls.nitro, 0), 0, 1);

      this.throttleInput = throttle;
      this.brakeInput = brake;
      this.steerInput = steerIn;
      this._simTime += dt;
      if (this.backfireTimer > 0) this.backfireTimer = Math.max(0, this.backfireTimer - dt);

      // Update orientation basis (local X=right, Y=up, -Z=forward)
      updateBasis(this.yaw, this.pitch, this.roll);
      const fwdX = -_basis.r02, fwdY = -_basis.r12, fwdZ = -_basis.r22;
      const rightX = _basis.r00, rightY = _basis.r10, rightZ = _basis.r20;

      // Decrement per-zone contact debounce & scrape timers
      for (let i = 0; i < ZONE_KEYS.length; i++) {
        const zk = ZONE_KEYS[i];
        if (this._contactCooldown[zk] > 0) {
          this._contactCooldown[zk] = Math.max(0, this._contactCooldown[zk] - dt);
          if (this._contactCooldown[zk] <= 0) this._contactPeak[zk] = 0;
        }
      }
      if (this._scrapeDmgCooldown > 0) {
        this._scrapeDmgCooldown = Math.max(0, this._scrapeDmgCooldown - dt);
      }

      // Longitudinal forward speed (m/s along -Z) & lateral slip speed
      const vFwd = this.vel.x * fwdX + this.vel.y * fwdY + this.vel.z * fwdZ;
      const vRight = this.vel.x * rightX + this.vel.y * rightY + this.vel.z * rightZ;
      const absSpeed = Math.hypot(this.vel.x, this.vel.z);

      // Tuning stage multipliers (zero allocation)
      const engineStage = this.tuning ? clamp(Math.round(this.tuning.engineStage || 0), 0, 3) : 0;
      const gripStage = this.tuning ? clamp(Math.round(this.tuning.gripStage || 0), 0, 3) : 0;
      const suspStage = this.tuning ? clamp(Math.round(this.tuning.suspensionStage || 0), 0, 2) : 0;
      const engineForceMult = 1.0 + engineStage * 0.14;
      const topSpeedMult = 1.0 + engineStage * 0.10;
      const effRedlineRpm = s.redlineRpm * topSpeedMult;
      const gripStageMult = 1.0 + gripStage * 0.12;
      const brakeStageMult = 1.0 + gripStage * 0.10;
      const springStageMult = 1.0 + suspStage * 0.16;
      const damperStageMult = 1.0 + suspStage * 0.20;
      const arbStageMult = 1.0 + suspStage * 0.28;

      // Per-vehicle responsive speed-sensitive steering + non-intrusive drift counter-steer assist
      const baseMaxSteer = s.maxSteer || 0.64;
      const steerFade = s.steerSpeedFade || 0.011;
      const maxSteer = baseMaxSteer / (1.0 + absSpeed * steerFade);
      let targetSteer;
      if (this.steeringBroken) {
        const pullSign = this.wheelDamage[0] >= this.wheelDamage[1] ? 1 : -1;
        const erratic = Math.sin(this.pos.x * 1.9 + this.pos.z * 1.9 + this.rpm * 0.002) * 0.14;
        targetSteer = -steerIn * maxSteer * 0.15 + pullSign * 0.34 + erratic;
      } else {
        const puncFrontBias = ((this.wheels[0].punctured || this.tireBlown[0]) ? 1 : 0) - ((this.wheels[1].punctured || this.tireBlown[1]) ? 1 : 0);
        const puncRearBias = ((this.wheels[2].punctured || this.tireBlown[2]) ? 1 : 0) - ((this.wheels[3].punctured || this.tireBlown[3]) ? 1 : 0);
        const puncPull = absSpeed > 1.0 ? (puncFrontBias * 0.16 + puncRearBias * 0.06) : 0;
        const dmgPull = (this.wheelDamage[0] - this.wheelDamage[1]) * 0.20 + puncPull;
        let assistSteer = 0;
        // Counter-steer only when tail kicks out opposite to turn or when player releases steering
        if (this.tuning.steerAssist && vFwd > 5.0 && Math.abs(vRight) > 2.4) {
          const slipAngle = Math.atan2(vRight, Math.max(5.0, vFwd));
          const fightingTurn = (Math.abs(steerIn) > 0.2 && Math.sign(-slipAngle) === Math.sign(steerIn));
          if (!fightingTurn) {
            const slideRamp = clamp((Math.abs(vRight) - 2.4) / 4.5, 0, 1);
            assistSteer = clamp(-slipAngle * 0.30 * slideRamp, -0.20, 0.20);
          }
        }
        targetSteer = clamp(-steerIn * maxSteer + assistSteer + dmgPull, -baseMaxSteer * 1.08, baseMaxSteer * 1.08);
      }
      const steerRate = Math.abs(targetSteer) < Math.abs(this.steerAngle) ? 22.0 : 18.5;
      this.steerAngle += (targetSteer - this.steerAngle) * Math.min(1, dt * steerRate);

      // 1. Independent 4-Wheel Suspension Sampling
      const effGravity = GRAVITY * this.tuning.gravityScale;
      let sumFy = -s.mass * effGravity;
      let tauPitch = 0;
      let tauRoll = 0;
      let groundedCount = 0;
      let primarySurface = this.surface;
      const maxRay = s.restLength + s.wheelRadius;
      const staticColliders = track
        ? (this._nearbyCollidersReady ? this._nearbyColliders : this._filterNearbyColliders(track, absSpeed * dt + 8.0))
        : null;

      for (let i = 0; i < 4; i++) {
        const hp = this.wheelHardpoints[i];
        const wx = this.pos.x + hp.lx * _basis.r00 + hp.ly * _basis.r01 + hp.lz * _basis.r02;
        const wy = this.pos.y + hp.lx * _basis.r10 + hp.ly * _basis.r11 + hp.lz * _basis.r12;
        const wz = this.pos.z + hp.lx * _basis.r20 + hp.ly * _basis.r21 + hp.lz * _basis.r22;

        let gHeight = 0;
        let gGrip = 0.98;
        let gSurface = 'concrete';
        if (track && typeof track.getGroundInfo === 'function') {
          const gi = track.getGroundInfo(wx, wz);
          if (gi) {
            gHeight = safeFinite(gi.height, 0);
            gGrip = safeFinite(gi.grip, 0.98);
            gSurface = gi.surface || 'concrete';
          }
        }
        // B14: Include static collider top surfaces (boxTop) in wheel raycast so wheels stay grounded on ramps/containers/decks
        if (staticColliders) {
          for (let ci = 0; ci < staticColliders.length; ci++) {
            const col = staticColliders[ci];
            if (!col || !col.solid) continue;
            const boxTop = col.cy + col.hy;
            if (boxTop <= gHeight || boxTop > wy + 0.45) continue;
            const dcx = wx - col.cx;
            const dcz = wz - col.cz;
            const lim = col.hx + col.hz;
            if (dcx > lim || dcx < -lim || dcz > lim || dcz < -lim) continue;
            const cyaw = (col.cosYaw !== undefined) ? col.cosYaw : Math.cos(col.yaw || 0);
            const syaw = (col.sinYaw !== undefined) ? col.sinYaw : Math.sin(col.yaw || 0);
            const lx = dcx * cyaw - dcz * syaw;
            const lz = dcx * syaw + dcz * cyaw;
            if (Math.abs(lx) <= col.hx && Math.abs(lz) <= col.hz) {
              gHeight = boxTop;
              gGrip = Math.max(gGrip, 0.94);
              gSurface = col.surface || 'concrete';
            }
          }
        }

        this.wheelWorldPos[i].x = wx;
        this.wheelWorldPos[i].y = gHeight;
        this.wheelWorldPos[i].z = wz;
        this.wheelSurface[i] = gSurface;

        // Detached wheel provides zero spring load — corner drops onto asphalt
        if (this.wheelDetached[i]) {
          this.prevWheelCompression[i] = this.wheelCompression[i];
          this.wheelGrounded[i] = false;
          this.wheelCompression[i] = 0;
          this.wheelNormalLoad[i] = 0;
          this.wheelVisualStates[i].grip = 0;
          this.wheelSkid[i] = 0;
          continue;
        }

        // Damaged suspension collapses ride height & softens broken spring; punctured tire reduces effective radius by 0.075 m
        const wDmgS = this.wheelDamage[i] || 0;
        const isPuncSusp = Boolean(this.wheels[i].punctured || this.tireBlown[i]);
        const effRadius = isPuncSusp ? Math.max(0.12, s.wheelRadius - 0.075) : s.wheelRadius;
        const rideScale = this.tuning ? (this.tuning.rideHeightScale || 1.0) : 1.0;
        const springCollapse = this.springBroken[i] ? 0.52 : 1.0;
        const effRest = s.restLength * rideScale * springCollapse * (1.0 - wDmgS * 0.42 - (this.zones.ROOF || 0) * 0.20);
        this.wheelEffRest[i] = effRest;
        const effMaxRay = Math.max(effRadius + 0.05, effRest + effRadius);
        const effSpringK = s.springK * springStageMult * (this.springBroken[i] ? 0.40 : 1.0) * (1.0 - wDmgS * 0.30);

        const dist = wy - gHeight;
        const prevComp = this.wheelCompression[i];
        this.prevWheelCompression[i] = prevComp;

        if (dist < effMaxRay) {
          const comp = effMaxRay - dist;
          this.wheelGrounded[i] = true;
          this.wheelCompression[i] = comp;
          groundedCount++;
          primarySurface = gSurface;

          const compVel = (comp - prevComp) / dt;
          // Critical-damped automotive shocks: firm bump (zeta ~0.76) + heavy rebound (1.55x) kills rubbery bouncing
          const cornerMass = s.mass * 0.25;
          const critDamper = 2.0 * Math.sqrt(Math.max(1000, effSpringK * cornerMass));
          const bumpC = Math.max(s.damperC, critDamper * 0.76) * damperStageMult;
          const reboundC = Math.max(s.damperC * 1.55, critDamper * 1.15) * damperStageMult;
          const effDamperC = compVel >= 0 ? bumpC : reboundC;
          let fn = effSpringK * comp + effDamperC * compVel;

          // Hydraulic progressive bump-stop on bottom-out: absorbs heavy steel landing instead of rebounding like rubber
          if (comp > effRest) {
            const over = comp - effRest;
            const stopK = effSpringK * 1.85;
            const stopC = compVel > 0 ? (critDamper * 1.35 * compVel) : (critDamper * 0.45 * compVel);
            fn += stopK * over + stopC;
            const imp = Math.max(0, compVel) * 0.35 + over * 4.0;
            if (imp > this.suspensionImpulse) this.suspensionImpulse = imp;
            if (compVel > 5.8 && over > 0.05 && this.vel.y < -1.2) {
              const landSpd = clamp((compVel - 3.6) * 0.95 + over * 8.0, 2.2, 16.0);
              _localPt.x = hp.lx;
              _localPt.y = -s.halfHeight * 0.6;
              _localPt.z = hp.lz;
              _worldPt.x = wx;
              _worldPt.y = gHeight + 0.1;
              _worldPt.z = wz;
              this._applyContactImpact(_localPt, landSpd * s.mass * 0.65, landSpd, _worldPt, false);
              if (!isPuncSusp && compVel > 8.5 && over > 0.11) {
                this.punctureWheel(i);
              }
            }
          }
          this.wheelNormalLoad[i] = clamp(fn, 0, s.mass * GRAVITY * 2.2);
          const dirtMult = (gSurface === 'dirt' && s.dirtGripMult !== undefined) ? s.dirtGripMult : 1.0;
          const tComp = this.tuning ? this.tuning.tireCompound : 'street';
          const isOffroad = gSurface === 'dirt' || this.hazardType === 'mud';
          const compMult = tComp === 'slick'
            ? (isOffroad ? 0.62 : 1.26)
            : (tComp === 'rally' ? (isOffroad ? 1.52 : 0.92) : 1.0);
          const hazGrip = this.hazardType ? (1.0 - this.hydroplaneFactor * 0.62) : 1.0;
          const wGrip = this.tuning && Number.isFinite(this.tuning.weatherGripScale) ? this.tuning.weatherGripScale : 1.0;
          if (this.tuning && this.tuning.spoiler && !this.spoilerDetached && !hp.isFront) {
            this.wheelNormalLoad[i] = clamp(this.wheelNormalLoad[i] + (vFwd * vFwd) * 1.45, 0, s.mass * GRAVITY * 2.5);
          }
          this.wheelVisualStates[i].grip = gGrip * dirtMult * compMult * hazGrip * wGrip * this.tuning.gripScale * gripStageMult;
        } else {
          this.wheelGrounded[i] = false;
          this.wheelCompression[i] = 0;
          this.wheelNormalLoad[i] = 0;
          this.wheelVisualStates[i].grip = 0;
        }
      }
      this.surface = primarySurface;

      // Anti-roll bar transfer across front (0,1) and rear (2,3) axles
      const arbFront = s.antiRollK * arbStageMult * (this.wheelCompression[0] - this.wheelCompression[1]);
      if (this.wheelGrounded[0]) this.wheelNormalLoad[0] = Math.max(0, this.wheelNormalLoad[0] + arbFront);
      if (this.wheelGrounded[1]) this.wheelNormalLoad[1] = Math.max(0, this.wheelNormalLoad[1] - arbFront);

      const arbRear = s.antiRollK * arbStageMult * (this.wheelCompression[2] - this.wheelCompression[3]);
      if (this.wheelGrounded[2]) this.wheelNormalLoad[2] = Math.max(0, this.wheelNormalLoad[2] + arbRear);
      if (this.wheelGrounded[3]) this.wheelNormalLoad[3] = Math.max(0, this.wheelNormalLoad[3] - arbRear);

      // Accumulate vertical force, pitch torque, and roll torque from wheel normal loads
      for (let i = 0; i < 4; i++) {
        const fn = this.wheelNormalLoad[i];
        if (fn <= 0) continue;
        const hp = this.wheelHardpoints[i];
        sumFy += fn;
        // Front (-Z) pushing up pitches nose UP (+pitch around +X)
        tauPitch += -hp.lz * fn * 0.42;
        // Right (+X) pushing up rolls around +Z
        tauRoll += hp.lx * fn * 0.42;
      }

      // 2. Automatic or Manual 5-Speed + Reverse Transmission & Engine RPM
      if (this.shiftTimer > 0) this.shiftTimer -= dt;
      const isManual = Boolean(this.manualGearbox || (this.tuning && this.tuning.transmissionMode === 'manual'));
      const invertReversePedals = !isManual && this.gear === -1;
      if (!isManual) {
        if (vFwd > 0.5) {
          this._brakeReleasedSinceStop = false;
          this._reverseHoldTimer = 0;
        } else if (vFwd < 0.35 && brake < 0.08) {
          this._brakeReleasedSinceStop = true;
          this._reverseHoldTimer = 0;
        }
        if (vFwd < 0.35 && brake > 0.15 && throttle < 0.05) {
          const isFlatGround = Math.abs(this.pitch || 0) < 0.08;
          this._reverseHoldTimer += dt;
          if (this._brakeReleasedSinceStop || (isFlatGround && this._reverseHoldTimer >= 0.55) || vFwd < -0.35) {
            this.gear = -1;
          }
        } else {
          this._reverseHoldTimer = 0;
        }
        if (this.gear === -1 && throttle > 0.08 && vFwd > -0.8) {
          this.gear = 1;
        } else if (this.gear >= 1 && this.shiftTimer <= 0) {
          if (this.rpm > effRedlineRpm * 0.88 && this.gear < 5) {
            this.gear++;
            this.shiftTimer = 0.24;
            if (throttle > 0.75 && !this.engineSeized) this._triggerBackfire();
          } else if (this.rpm < effRedlineRpm * 0.40 && this.gear > 1) {
            this.gear--;
            this.shiftTimer = 0.24;
          }
        }
      }

      // Backfire pop on abrupt throttle lift at high RPM
      if (!this.engineSeized && this._prevThrottleForBackfire > 0.65 && throttle < 0.15 && this.rpm > s.redlineRpm * 0.68) {
        this._triggerBackfire();
      }
      this._prevThrottleForBackfire = throttle;

      // NOS (Nitro) injection: boosts torque +68%, drains tank, slowly recharges on drift/coasting
      const canNitro = !this.engineSeized && !this.driveshaftBroken && this.gear >= 1 && nitroIn > 0.5 && this.nitroAmount > 0.015;
      this.nitroActive = canNitro;
      if (canNitro) {
        this.nitroAmount = clamp(this.nitroAmount - dt * 0.24, 0, 1);
        this.engineTemp = clamp(this.engineTemp + dt * 4.5, AMBIENT_TEMP, 165);
      } else if (this.nitroAmount < 1.0) {
        const driftBonus = this.tireSlip > 0.28 ? 0.09 : 0.025;
        this.nitroAmount = clamp(this.nitroAmount + dt * driftBonus, 0, 1);
      }

      const ratioIdx = this.gear === -1 ? 0 : (this.gear + 1);
      const gearRatio = s.gearRatios[ratioIdx] ?? 0;
      const wheelRpm = (Math.abs(vFwd) / (2 * Math.PI * s.wheelRadius)) * 60;
      const drivenRpm = wheelRpm * Math.abs(gearRatio) * s.finalDrive;

      if (this.engineSeized) {
        this.rpm = Math.max(0, this.rpm - 4500 * dt);
      } else {
        const revDrive = invertReversePedals ? brake : throttle;
        if (this.driveshaftBroken) {
          // Snapped driveshaft disconnects load — engine revs freely to redline on throttle
          const freeRpm = clamp(s.idleRpm + revDrive * (effRedlineRpm - s.idleRpm), s.idleRpm * 0.85, effRedlineRpm);
          this.rpm += (freeRpm - this.rpm) * Math.min(1, dt * 11.0);
        } else {
          // Torque-converter stall floor during launch; allows high-RPM load when revving against handbrake/brakes
          const stallRev = (handbrake > 0.4 || brake > 0.25)
            ? s.idleRpm + revDrive * (effRedlineRpm - s.idleRpm) * 0.82
            : s.idleRpm + revDrive * 1650;
          const targetRpm = clamp(Math.max(drivenRpm, stallRev), s.idleRpm * 0.85, effRedlineRpm);
          this.rpm += (targetRpm - this.rpm) * Math.min(1, dt * 8.5);
        }
      }

      // Engine torque with thermal derating (>115°C -> down to 35%) and seizure cutoff
      let engineTorque = 0;
      if (!this.engineSeized) {
        const rpmFrac = clamp(this.rpm / effRedlineRpm, 0.1, 1.0);
        const torqueCurve = 0.72 + 0.28 * Math.sin(rpmFrac * Math.PI);
        const thermalDerate = this.engineTemp > 115.0
          ? clamp(1.0 - ((this.engineTemp - 115.0) / 17.0) * 0.65, 0.35, 1.0)
          : 1.0;
        const sputter = (this.engineHealth < 0.35) ? (0.65 + 0.35 * Math.sin(this.rpm * 0.05)) : 1.0;
        const healthFactor = (0.08 + 0.92 * this.engineHealth) * sputter;
        const driveInput = invertReversePedals ? brake : Math.max(throttle, this.nitroActive ? 1.0 : 0);
        // Rev-limiter fuel cut in manual mode near redline
        this._revLimiterCut = isManual && this.rpm >= effRedlineRpm * 0.985 && Math.sin(this._simTime * 58.0) > 0;
        const limiterMult = this._revLimiterCut ? 0.08 : 1.0;
        const swapMode = this.tuning ? this.tuning.engineSwap : 'stock';
        let swapMult = 1.0;
        if (swapMode === 'turbo') {
          const spoolTarget = (driveInput > 0.3 && this.rpm > 2400) ? clamp((this.rpm - 2200) / 3400, 0, 1) * driveInput : 0;
          const prevBoost = this.turboBoost;
          this.turboBoost += (spoolTarget - this.turboBoost) * Math.min(1, dt * (spoolTarget > this.turboBoost ? 3.2 : 6.5));
          if (prevBoost > 0.48 && driveInput < 0.18 && this.turboBoost < prevBoost) {
            this.realismEvents.push({ type: 'bov_pssh', worldPoint: { x: this.pos.x, y: this.pos.y + 0.5, z: this.pos.z } });
          }
          swapMult = 1.0 + this.turboBoost * 0.42;
        } else if (swapMode === 'v8swap') {
          this.turboBoost = 0;
          swapMult = 1.42;
        } else {
          this.turboBoost = Math.max(0, this.turboBoost - dt * 4.0);
        }
        const nitroMult = this.nitroActive ? 1.68 : 1.0;
        const clutchEngage = this.shiftTimer > 0 ? 0.08 : 1.0;
        engineTorque = s.maxTorque * this.tuning.powerScale * engineForceMult * swapMult * torqueCurve * driveInput * thermalDerate * healthFactor * nitroMult * limiterMult * clutchEngage;
      }

      const frontOnlyAwd = this.rearAxleDetached && s.drive === 'AWD' && !this.splitInHalf;
      const driveForceTotal = (this.driveshaftBroken && !frontOnlyAwd)
        ? 0
        : (engineTorque * gearRatio * s.finalDrive * 0.88) / s.wheelRadius;

      // Brake fade (>350°C progressively loses up to 55% braking power at 650°C)
      const brakeFade = this.brakeTemp > 340.0
        ? clamp(1.0 - 0.55 * ((this.brakeTemp - 340.0) / 300.0), 0.45, 1.0)
        : 1.0;
      this.brakeFade = brakeFade;
      const effBrakeForce = s.brakeForce * brakeStageMult * brakeFade * (invertReversePedals ? throttle : brake);

      // Count intact brake-capable wheels per axle so detaching a wheel/rear axle never drops remaining healthy wheels
      const intactFront = (this.wheelDetached[0] ? 0 : 1) + (this.wheelDetached[1] ? 0 : 1);
      const intactRear = (this.wheelDetached[2] ? 0 : 1) + (this.wheelDetached[3] ? 0 : 1);
      const frontBias = s.brakeBiasFront || 0.64;
      const frontAxleBrakeBudget = intactRear === 0 ? Math.min(0.92, frontBias + 0.18) : frontBias;
      const rearAxleBrakeBudget = intactFront === 0 ? Math.min(0.85, (1.0 - frontBias) + 0.25) : (1.0 - frontBias);

      // 3. Per-Wheel Tire Forces (Longitudinal + Lateral Friction Circle)
      let sumFx = 0;
      let sumFz = 0;
      let tauYaw = 0;
      let maxSlip = 0;

      for (let i = 0; i < 4; i++) {
        const fn = this.wheelNormalLoad[i];
        const hp = this.wheelHardpoints[i];
        const wvs = this.wheelVisualStates[i];
        const wDmg = this.wheelDamage[i];

        const wSteer = (hp.isFront ? this.steerAngle : 0) + (wDmg * 0.14 * hp.side);
        const effRest = this.wheelEffRest[i] > 0 ? this.wheelEffRest[i] : s.restLength;
        const maxDrop = effRest * 0.85 + Math.max(0, effRest - s.restLength);
        const maxBump = s.restLength * 0.65 + Math.max(0, s.restLength - effRest);
        wvs.compression = clamp((this.wheelCompression[i] - this.eqComp) - (effRest - s.restLength), -maxDrop, maxBump);
        wvs.effRest = effRest;
        wvs.steerAngle = hp.isFront ? this.steerAngle : 0;
        wvs.camber = wDmg * 0.42 * hp.side;
        wvs.toe = wDmg * 0.28 * hp.side;
        const wheelJammed = wDmg > 0.72;
        const isDrivenWheel = frontOnlyAwd ? hp.isFront : ((s.drive === 'AWD') || !hp.isFront);
        const drivenShare = frontOnlyAwd
          ? (hp.isFront ? 0.45 : 0)
          : (s.drive === 'AWD' ? (hp.isFront ? 0.225 : 0.275) : (hp.isFront ? 0 : 0.5));
        const wheelBrakeShare = hp.isFront
          ? (intactFront > 0 ? frontAxleBrakeBudget / intactFront : 0)
          : (intactRear > 0 ? rearAxleBrakeBudget / intactRear : 0);

        if (this.wheelDetached[i] || !this.wheelGrounded[i] || fn <= 0) {
          this.wheelSkid[i] = 0;
          if (wheelJammed || (handbrake > 0.5 && !hp.isFront)) {
            wvs.angularVelocity = 0;
          } else if (this.wheelDetached[i]) {
            wvs.angularVelocity *= Math.max(0, 1 - dt * 3.0);
          } else {
            const airDrive = isDrivenWheel ? (driveForceTotal * drivenShare * s.wheelRadius) : 0;
            const airBrake = effBrakeForce * wheelBrakeShare * s.wheelRadius;
            let om = (wvs.angularVelocity || 0) + (airDrive / 1.45) * dt;
            if (airBrake > 1) {
              const dec = (airBrake / 1.45) * dt;
              om = Math.abs(om) <= dec ? 0 : (om - Math.sign(om) * dec);
            } else {
              om *= Math.max(0, 1 - dt * 0.85);
            }
            wvs.angularVelocity = clamp(om, -180, 180);
          }
          continue;
        }

        // Wheel world-XZ forward & right unit vectors including steering angle
        const cs = Math.cos(wSteer), ss = Math.sin(wSteer);
        const wFwdX = fwdX * cs - rightX * ss;
        const wFwdZ = fwdZ * cs - rightZ * ss;
        const wRightX = rightX * cs + fwdX * ss;
        const wRightZ = rightZ * cs + fwdZ * ss;

        // World velocity at wheel contact patch (linear + yaw cross product)
        const rwx = hp.lx * _basis.r00 + hp.lz * _basis.r02;
        const rwz = hp.lx * _basis.r20 + hp.lz * _basis.r22;
        const vwx = this.vel.x + this.angVel.y * rwz;
        const vwz = this.vel.z - this.angVel.y * rwx;

        const vLong = vwx * wFwdX + vwz * wFwdZ;
        const vLat = vwx * wRightX + vwz * wRightZ;

        const isPunctured = Boolean(this.wheels[i].punctured || this.tireBlown[i]);
        const baseMu = (wvs.grip || 0.98) * (1.0 - wDmg * 0.48);
        const muLong = isPunctured ? (baseMu * 0.55) : baseMu;
        const muLat = isPunctured ? (baseMu * 0.38) : baseMu;

        // Longitudinal force (C10: uses drivenShare so AWD rear-axle detach transfers 90% torque to front axle)
        let fLong = isDrivenWheel ? (driveForceTotal * drivenShare) : 0;
        let brakeMag = effBrakeForce * wheelBrakeShare;
        const axleGripBonus = hp.isFront ? 1.48 : 1.38;
        const maxGripF = fn * muLong * axleGripBonus;
        const maxLatGripF = fn * muLat * axleGripBonus;

        // Progressive ABS: preserves front lateral steering authority under heavy braking (trail-braking)
        if (this.tuning.absEnabled && brakeMag > 0 && absSpeed > 2.5 && (!handbrake || hp.isFront)) {
          const frontTurning = hp.isFront && Math.abs(this.steerAngle) > 0.08;
          const absRatio = frontTurning ? 0.66 : (hp.isFront ? 0.82 : 0.86);
          const absCap = maxGripF * absRatio * (s.absStrength || 0.85);
          if (brakeMag > absCap) {
            brakeMag = absCap;
          }
        }
        if (!hp.isFront && handbrake > 0.1) {
          brakeMag += s.brakeForce * brakeStageMult * 0.45 * handbrake;
        }
        // Damaged/jammed hub drag + punctured-tire rim drag + rolling resistance
        const jamDrag = wDmg > 0.72 ? (2400 + (wDmg - 0.72) * 8500) : (wDmg * 1150);
        const blownDrag = isPunctured ? 780 : 0;
        const dragMag = (28 + jamDrag) * (fn / (s.mass * GRAVITY * 0.25)) + blownDrag;
        if (Math.abs(vLong) > 0.08) {
          const signL = vLong > 0 ? 1 : -1;
          fLong -= signL * (brakeMag + dragMag);
        } else if (brakeMag > 100 && Math.abs(fLong) < brakeMag) {
          fLong = 0;
        }

        // Per-vehicle lateral cornering stiffness (handbrake loosens rear axle for drift)
        const baseStiff = hp.isFront ? (s.frontCornerStiff || 9.8) : (s.rearCornerStiff || 8.6);
        const cornerStiff = (!hp.isFront && handbrake > 0.3) ? 1.65 : baseStiff;
        const latScale = Math.max(1.5, Math.abs(vLong) * 0.42 + 1.5);
        let fLat = -maxLatGripF * Math.tanh((vLat * cornerStiff) / latScale);

        // Friction ellipse clamp & per-wheel skid calculation
        const normLong = maxGripF > 1e-5 ? (fLong / maxGripF) : 0;
        const normLat = maxLatGripF > 1e-5 ? (fLat / maxLatGripF) : 0;
        const ellipseMag = Math.hypot(normLong, normLat);
        let wSlip = 0;
        if (ellipseMag > 1.0 && ellipseMag > 1e-5) {
          const sc = 1.0 / ellipseMag;
          fLong *= sc;
          fLat *= sc;
          wSlip = clamp((ellipseMag - 1.0) + Math.abs(vLat) * 0.08, 0, 1);
        } else if (Math.abs(vLat) > 2.2) {
          wSlip = clamp((Math.abs(vLat) - 2.0) / 10.0, 0, 1);
        }
        if (!hp.isFront && handbrake > 0.4 && absSpeed > 1.5) {
          wSlip = Math.max(wSlip, clamp(handbrake * (absSpeed / 12.0), 0.35, 1.0));
        }
        if (wheelJammed && absSpeed > 1.5) {
          wSlip = Math.max(wSlip, clamp(absSpeed / 12.0, 0.4, 1.0));
        }
        if (effBrakeForce > s.brakeForce * 0.75 && absSpeed > 6.0 && brakeMag > maxGripF * 0.85) {
          wSlip = Math.max(wSlip, clamp(absSpeed / 22.0, 0.3, 0.95));
        }
        this.wheelSkid[i] = clamp(wSlip, 0, 1);
        if (wSlip > maxSlip) maxSlip = wSlip;

        // Prolonged burnout overheat can puncture a spinning tire
        if (!isPunctured && wSlip > 0.72 && Math.abs(wvs.angularVelocity || 0) > 32) {
          this.wheels[i].burnoutHeat = clamp(this.wheels[i].burnoutHeat + dt * 0.10, 0, 1);
          if (this.wheels[i].burnoutHeat >= 1.0) {
            this.punctureWheel(i);
          }
        } else if (this.wheels[i].burnoutHeat > 0) {
          this.wheels[i].burnoutHeat = Math.max(0, this.wheels[i].burnoutHeat - dt * 0.14);
        }

        // B15: Integrate wheel angularVelocity with burnout torque & brake lockup
        if (wheelJammed || (handbrake > 0.5 && !hp.isFront)) {
          wvs.angularVelocity = 0;
        } else {
          const rollOmega = vLong / s.wheelRadius;
          const wheelDriveF = isDrivenWheel ? (driveForceTotal * drivenShare) : 0;
          const wheelInertia = Math.max(0.8, s.mass * 0.0012 * s.wheelRadius * s.wheelRadius * 4.0);
          const lockedByBrake = brakeMag > maxGripF * 0.88 && effBrakeForce > s.brakeForce * 0.45 && (!this.tuning.absEnabled || absSpeed <= 2.5);
          if (lockedByBrake) {
            const dec = Math.max(45, (brakeMag * s.wheelRadius) / wheelInertia) * dt;
            const curOm = wvs.angularVelocity || 0;
            wvs.angularVelocity = Math.abs(curOm) <= dec ? 0 : (curOm - Math.sign(curOm) * dec);
          } else if (isDrivenWheel && Math.abs(wheelDriveF) > maxGripF * 0.92 && Math.abs(driveForceTotal) > 120) {
            const excessF = wheelDriveF - Math.sign(wheelDriveF) * maxGripF * 0.82;
            const spinAlpha = (excessF * s.wheelRadius) / wheelInertia;
            const targetSpin = clamp((wvs.angularVelocity || rollOmega) + spinAlpha * dt, -180, 180);
            wvs.angularVelocity = targetSpin;
          } else {
            const curOm = Number.isFinite(wvs.angularVelocity) ? wvs.angularVelocity : rollOmega;
            wvs.angularVelocity = clamp(curOm + (rollOmega - curOm) * Math.min(1, dt * 18.0), -180, 180);
          }
        }

        const fxW = wFwdX * fLong + wRightX * fLat;
        const fzW = wFwdZ * fLong + wRightZ * fLat;
        sumFx += fxW;
        sumFz += fzW;

        // Yaw torque around +Y: r x F => (rwz * fxW - rwx * fzW)
        tauYaw += (rwz * fxW - rwx * fzW);
      }
      this.tireSlip = maxSlip;

      // Active turn-in & ESC stability assist when steerAssist is ON (eliminates heavy understeer plow on keyboard)
      if (this.tuning.steerAssist && groundedCount >= 2 && !this.steeringBroken && absSpeed > 1.8) {
        const dirSign = vFwd >= -0.5 ? 1 : -1;
        const agility = clamp((s.frontCornerStiff || 9.8) / 9.8, 0.62, 1.28);
        const speedNorm = clamp(absSpeed / 22.0, 0.25, 1.0);
        const targetYawRate = -steerIn * dirSign * (1.28 + speedNorm * 0.52) * agility * (1.0 - this.hydroplaneFactor * 0.55);
        const yawErr = targetYawRate - this.angVel.y;
        const assistGain = Math.abs(steerIn) > 0.08 ? 3.8 : 4.6;
        tauYaw += yawErr * this.inertiaY * assistGain * (1.0 - handbrake * 0.65);
        // Gentle lateral velocity realignment so nose tracks into corners cleanly without ice-skating
        if (Math.abs(steerIn) > 0.1 && handbrake < 0.2 && this.hydroplaneFactor < 0.35) {
          const dampLat = -vRight * s.mass * 1.45 * clamp(this.tuning.gripScale, 0.5, 1.5);
          sumFx += rightX * dampLat;
          sumFz += rightZ * dampLat;
        }
      }

      // Direct NOS forward jet thrust when grounded so nitro delivers an unmistakable surge
      if (this.nitroActive && groundedCount >= 1) {
        const nosThrust = s.mass * 5.6 * this.tuning.powerScale;
        sumFx += fwdX * nosThrust;
        sumFz += fwdZ * nosThrust;
      }

      // Deep water / mud hydrodynamic drag, hydroplaning & hydrolock risk
      if (track && typeof track.sampleHazardAt === 'function') {
        const hz = track.sampleHazardAt(this.pos.x, this.pos.z);
        if (hz && hz.type) {
          this.hazardType = hz.type;
          this.hazardDepth = hz.depth || 0.5;
          const hydroSpd = clamp((absSpeed - 10.0) / 18.0, 0, 1);
          this.hydroplaneFactor = hz.type === 'water' ? (hydroSpd * clamp(this.hazardDepth * 1.15, 0.35, 1.0)) : (0.35 + hydroSpd * 0.25);
          const dragCoeff = (hz.dragK || 1.8) * this.hazardDepth * (s.mass / 1300) * 18.0;
          sumFx -= this.vel.x * absSpeed * dragCoeff * 0.08;
          sumFz -= this.vel.z * absSpeed * dragCoeff * 0.08;
          // Deep water hydrolock risk when plunging fast or revving submerged (tall trucks resist better!)
          const intakeClearance = s.halfHeight >= 0.85 ? 0.95 : 0.62;
          if (hz.type === 'water' && this.hazardDepth >= intakeClearance && (absSpeed > 8.0 || throttle > 0.55) && !this.hydrolocked) {
            const ingestRate = (0.28 + throttle * 0.35 + clamp(absSpeed / 25.0, 0, 0.55)) * (this.hazardDepth - intakeClearance + 0.35);
            this.waterIntake = clamp(this.waterIntake + ingestRate * dt, 0, 1.0);
            if (this.waterIntake >= 1.0) {
              this.hydrolocked = true;
              this.engineSeized = true;
              this.realismEvents.push({
                type: 'hydrolock',
                worldPoint: { x: this.pos.x, y: this.pos.y + 0.3, z: this.pos.z }
              });
            }
          }
        } else {
          this.hazardType = null;
          this.hazardDepth = 0;
          this.hydroplaneFactor = 0;
          if (this.waterIntake > 0 && !this.hydrolocked) {
            this.waterIntake = Math.max(0, this.waterIntake - dt * 0.18);
          }
        }
      }

      // Aerodynamic drag (scaled cleanly with engineStage so equilibrium top speed rises +10%/stage)
      const aeroK = (s.aeroK || 0.40) * (engineForceMult / (topSpeedMult * topSpeedMult));
      sumFx -= this.vel.x * absSpeed * aeroK;
      sumFz -= this.vel.z * absSpeed * aeroK;

      // 4. Integrate Linear & Angular Velocities
      const invM = 1.0 / s.mass;
      const maxSpdClamp = 85 * topSpeedMult;
      this.vel.x = clamp(this.vel.x + sumFx * invM * dt, -maxSpdClamp, maxSpdClamp);
      this.vel.y = clamp(this.vel.y + sumFy * invM * dt, -35, 35);
      this.vel.z = clamp(this.vel.z + sumFz * invM * dt, -maxSpdClamp, maxSpdClamp);

      // Real rollover-capable angular integration aligned to terrain slope normal on ramps/hills:
      let targetPitch = 0;
      let targetRoll = 0;
      let gSlopeCached = null;
      if (groundedCount >= 2 && track && typeof track.getGroundInfo === 'function') {
        const gSlope = track.getGroundInfo(this.pos.x, this.pos.z);
        gSlopeCached = gSlope;
        if (gSlope && gSlope.normal) {
          const gnx = safeFinite(gSlope.normal.x, 0);
          const gny = Math.max(0.25, safeFinite(gSlope.normal.y, 1));
          const gnz = safeFinite(gSlope.normal.z, 0);
          // Project ground normal onto car's horizontal forward & right axes
          const sinY = Math.sin(this.yaw), cosY = Math.cos(this.yaw);
          const nFwd = -sinY * gnx - cosY * gnz;
          const nRight = cosY * gnx - sinY * gnz;
          // Ascending ramp has normal tilted back (-fwd), so positive pitch tilts nose UP;
          // YXZ Euler roll around +Z tilts local +Y toward -right, so roll = atan2(-nRight, gny)
          targetPitch = clamp(Math.atan2(-nFwd, gny), -0.52, 0.52);
          targetRoll = clamp(Math.atan2(-nRight, gny), -0.48, 0.48);
          this.groundNormal.x = gnx;
          this.groundNormal.y = gny;
          this.groundNormal.z = gnz;
          this._shadowPitch = targetPitch;
          this._shadowRoll = targetRoll;
          // Smooth vertical climb projection when driving up a ramp
          if (targetPitch > 0.03 && vFwd > 0.8) {
            const desiredVy = vFwd * Math.tan(targetPitch);
            if (this.vel.y < desiredVy) {
              this.vel.y += (desiredVy - this.vel.y) * Math.min(1, dt * 8.0);
            }
          }
        }
      }
      const isUpright = Math.abs(this.roll - targetRoll) < 0.85 && Math.abs(this.pitch - targetPitch) < 0.85;
      const rollStiffMult = 1.0 + suspStage * 0.24;
      const rollDampMult = 1.0 + suspStage * 0.18;
      const pitchRestore = (isUpright && groundedCount >= 2) ? ((this.pitch - targetPitch) * 8.6 * rollStiffMult) : 0;
      const rollRestore = (isUpright && groundedCount >= 2) ? ((this.roll - targetRoll) * 9.8 * rollStiffMult) : 0;
      const yawDamp = groundedCount > 0 ? (s.yawDamp || 0.60) : 0.42;

      this.angVel.x = clamp(this.angVel.x + (tauPitch / this.inertiaX - pitchRestore - this.angVel.x * (isUpright ? 7.4 * rollDampMult : 2.1)) * dt, -6.5, 6.5);
      this.angVel.y = clamp(this.angVel.y + (tauYaw / this.inertiaY - this.angVel.y * yawDamp) * dt, -6.2, 6.2);
      this.angVel.z = clamp(this.angVel.z + (tauRoll / this.inertiaZ - rollRestore - this.angVel.z * (isUpright ? 7.8 * rollDampMult : 2.0)) * dt, -6.5, 6.5);

      const prevX = this.pos.x;
      const prevY = this.pos.y;
      const prevZ = this.pos.z;
      this.pos.x += this.vel.x * dt;
      this.pos.y += this.vel.y * dt;
      this.pos.z += this.vel.z * dt;

      this.yaw = wrapAngle(this.yaw + this.angVel.y * dt);
      this.pitch = wrapAngle(this.pitch + this.angVel.x * dt);
      this.roll = wrapAngle(this.roll + this.angVel.z * dt);

      // Chassis belly / roof / side ground contact + hard landing structural damage
      let gCenterHeight = 0;
      if (track && typeof track.getGroundInfo === 'function') {
        const dispX = this.pos.x - prevX;
        const dispZ = this.pos.z - prevZ;
        const gCenter = (gSlopeCached && (dispX * dispX + dispZ * dispZ) < 0.0625)
          ? gSlopeCached
          : track.getGroundInfo(this.pos.x, this.pos.z);
        gCenterHeight = gCenter ? safeFinite(gCenter.height, 0) : 0;
        let onStaticTop = false;
        if (staticColliders) {
          for (let ci = 0; ci < staticColliders.length; ci++) {
            const col = staticColliders[ci];
            if (!col || !col.solid) continue;
            const boxTop = col.cy + col.hy;
            if (boxTop <= gCenterHeight || boxTop > this.pos.y + 0.45) continue;
            const dcx = this.pos.x - col.cx;
            const dcz = this.pos.z - col.cz;
            const lim = col.hx + col.hz;
            if (dcx > lim || dcx < -lim || dcz > lim || dcz < -lim) continue;
            const cyaw = (col.cosYaw !== undefined) ? col.cosYaw : Math.cos(col.yaw || 0);
            const syaw = (col.sinYaw !== undefined) ? col.sinYaw : Math.sin(col.yaw || 0);
            const lx = dcx * cyaw - dcz * syaw;
            const lz = dcx * syaw + dcz * cyaw;
            if (Math.abs(lx) <= col.hx && Math.abs(lz) <= col.hz) {
              gCenterHeight = boxTop;
              onStaticTop = true;
            }
          }
        }
        this.groundHeight = gCenterHeight;
        // A19 / P30: Always align contact shadow slope to true yawed footprint & ground surface (even airborne or on decks)
        if (onStaticTop) {
          this._shadowPitch = 0;
          this._shadowRoll = 0;
        } else if (gCenter && gCenter.normal) {
          const sgnx = safeFinite(gCenter.normal.x, 0);
          const sgny = Math.max(0.25, safeFinite(gCenter.normal.y, 1));
          const sgnz = safeFinite(gCenter.normal.z, 0);
          const sSinY = Math.sin(this.yaw), sCosY = Math.cos(this.yaw);
          const sNFwd = -sSinY * sgnx - sCosY * sgnz;
          const sNRight = sCosY * sgnx - sSinY * sgnz;
          this._shadowPitch = clamp(Math.atan2(-sNFwd, sgny), -0.52, 0.52);
          this._shadowRoll = clamp(Math.atan2(-sNRight, sgny), -0.48, 0.48);
        }
        const rolledOverNow = Math.abs(this.roll) > 1.05 || Math.abs(this.pitch) > 0.95;
        const minClearY = rolledOverNow
          ? (gCenterHeight + s.halfHeight * 0.72)
          : (gCenterHeight + s.halfHeight * 0.42);

        if (this.pos.y < minClearY) {
          const hitVy = -this.vel.y;
          this.pos.y = minClearY;
          // Steel-on-concrete dead thud (minimal 2-3% elastic rebound, absorbs energy in plastic crush)
          if (this.vel.y < 0) this.vel.y = -this.vel.y * (rolledOverNow ? 0.02 : 0.03);

          if (rolledOverNow) {
            // Heavy steel roof / pillar scraping friction + firm angular settle on asphalt
            const slideFric = Math.exp(-4.6 * dt);
            this.vel.x *= slideFric;
            this.vel.z *= slideFric;
            this.angVel.x *= Math.exp(-6.8 * dt);
            this.angVel.z *= Math.exp(-6.8 * dt);

            if (hitVy > 2.4) {
              _localPt.x = Math.sin(this.roll) * s.halfWidth * 0.6;
              _localPt.y = s.halfHeight * 0.92;
              _localPt.z = clamp(Math.sin(this.pitch) * s.halfLength * 0.6, -s.halfLength, s.halfLength);
              _worldPt.x = this.pos.x;
              _worldPt.y = gCenterHeight + 0.1;
              _worldPt.z = this.pos.z;
              this._applyContactImpact(_localPt, hitVy * s.mass * 0.95, hitVy * 1.05, _worldPt, false);
              if (hitVy > this.suspensionImpulse) this.suspensionImpulse = hitVy;
            }
          } else if (hitVy > 4.5) {
            this.exhaustHealth = clamp(this.exhaustHealth - (hitVy - 4.0) * 0.06, 0, 1);
            if (!this.exhaustDragging && this.exhaustHealth < 0.45) {
              this.exhaustDragging = true;
              if (this.visuals && typeof this.visuals.setExhaustDragging === 'function') {
                this.visuals.setExhaustDragging(true);
              }
            }
            if (hitVy > this.suspensionImpulse) this.suspensionImpulse = hitVy;
            // Hard ramp landing / nose-dive structural & suspension impact!
            if (hitVy > 5.4) {
              const pitchBiasZ = clamp(-Math.sin(this.pitch) * s.halfLength * 1.35, -s.halfLength, s.halfLength);
              _localPt.x = clamp(Math.sin(this.roll) * s.halfWidth, -s.halfWidth, s.halfWidth);
              _localPt.y = -s.halfHeight * 0.75;
              _localPt.z = pitchBiasZ;
              _worldPt.x = this.pos.x;
              _worldPt.y = gCenterHeight + 0.12;
              _worldPt.z = this.pos.z;
              const landSpd = (hitVy - 2.2) * 1.15;
              this._applyContactImpact(_localPt, landSpd * s.mass * 0.9, landSpd, _worldPt, false);
            }
          }
        }
      }

      // Systemic failure 3: Chassis / roof / rim / exhaust metal scraping + per-wheel rimSpark
      this.scrapeIntensity = 0;
      this.rimGrindIntensity = 0;
      this._anyRimSpark = false;
      for (let i = 0; i < 4; i++) {
        const isPunc = Boolean(this.wheels[i].punctured || this.tireBlown[i]);
        const wSurf = this.wheelSurface[i] || this.surface;
        const isHard = (wSurf === 'concrete' || wSurf === 'asphalt' || wSurf === 'tarmac' || wSurf === 'road' || wSurf === 'metal');
        const sparks = Boolean(isPunc && this.wheelGrounded[i] && !this.wheelDetached[i] && absSpeed > 4.5 && isHard);
        this.wheels[i].rimSpark = sparks;
        if (sparks) this._anyRimSpark = true;
      }
      if (absSpeed > 1.2) {
        let detachedIdx = -1;
        let hasBlownGrounded = false;
        for (let i = 0; i < 4; i++) {
          if (this.wheelDetached[i] && detachedIdx < 0) detachedIdx = i;
          if (this.wheelGrounded[i] && (this.wheels[i].punctured || this.tireBlown[i]) && !this.wheelDetached[i]) {
            hasBlownGrounded = true;
          }
        }
        const bottomOut = (this.pos.y - gCenterHeight) < s.halfHeight * 0.72;
        const rolledOver = Math.abs(this.roll) > 1.1 || Math.abs(this.pitch) > 1.0;
        if (detachedIdx >= 0 || bottomOut || rolledOver || this.exhaustDragging) {
          this.scrapeIntensity = clamp(absSpeed / 18.0, 0.15, 1.0);
          if (detachedIdx >= 0) {
            const wpScrape = this.wheelWorldPos[detachedIdx];
            this.scrapePoint.x = wpScrape.x;
            this.scrapePoint.y = wpScrape.y;
            this.scrapePoint.z = wpScrape.z;
          } else if (this.exhaustDragging) {
            this.scrapePoint.x = this.pos.x + _basis.r02 * s.halfLength * 0.85;
            this.scrapePoint.y = gCenterHeight;
            this.scrapePoint.z = this.pos.z + _basis.r22 * s.halfLength * 0.85;
          } else {
            this.scrapePoint.x = this.pos.x;
            this.scrapePoint.y = gCenterHeight;
            this.scrapePoint.z = this.pos.z;
          }
        }
        if (hasBlownGrounded) {
          this.rimGrindIntensity = clamp(absSpeed / 20.0, 0.15, 1.0);
        }
      }

      // 5. Static Colliders & Car-to-Car OBB Collisions
      updateBasis(this.yaw, this.pitch, this.roll);
      this._resolveStaticColliders(track, prevX, prevZ, prevY);
      if (!skipInternalCarCollisions) this._resolveCarCollisions(otherVehicles);

      // 6. Physical Hinge Spring-Damper Dynamics (hood wind lift, door lateral swing, trunk bounce)
      const latAccel = clamp((vRight - this._prevVRight) / Math.max(dt, 1e-4), -25, 25);
      this._prevVRight = vRight;

      if (this.hoodUnlatched && !this.detachedSet.has('hood')) {
        // Airflow lifts hood at speed; gravity & braking pull it down
        const windLift = Math.max(0, vFwd) * Math.max(0, vFwd) * 0.045;
        const gravClose = -7.5 * Math.cos(this.hoodAngle);
        const hoodAcc = windLift + gravClose - this.hoodVel * 5.4;
        this.hoodVel += hoodAcc * dt;
        this.hoodAngle += this.hoodVel * dt;
        if (this.hoodAngle < 0.04) { this.hoodAngle = 0.04; this.hoodVel = Math.abs(this.hoodVel) * 0.08; }
        if (this.hoodAngle > 1.32) { this.hoodAngle = 1.32; this.hoodVel = -Math.abs(this.hoodVel) * 0.08; }
      } else {
        this.hoodAngle = 0; this.hoodVel = 0;
      }

      if (this.doorLUnlatched && !this.detachedSet.has('doorL')) {
        // Turning right (latAccel < 0 / yaw) flings left door outward; airflow pushes it shut
        const swingForce = clamp(-latAccel * 0.85 + this.angVel.y * 2.2, -16, 18) - Math.max(0, vFwd) * 0.22 * this.doorLAngle;
        this.doorLVel += (swingForce - this.doorLVel * 5.2) * dt;
        this.doorLAngle += this.doorLVel * dt;
        if (this.doorLAngle < 0.03) { this.doorLAngle = 0.03; this.doorLVel = Math.abs(this.doorLVel) * 0.09; }
        if (this.doorLAngle > 1.18) { this.doorLAngle = 1.18; this.doorLVel = -Math.abs(this.doorLVel) * 0.09; }
      } else {
        this.doorLAngle = 0; this.doorLVel = 0;
      }

      if (this.doorRUnlatched && !this.detachedSet.has('doorR')) {
        const swingForce = clamp(latAccel * 0.85 - this.angVel.y * 2.2, -16, 18) - Math.max(0, vFwd) * 0.22 * this.doorRAngle;
        this.doorRVel += (swingForce - this.doorRVel * 5.2) * dt;
        this.doorRAngle += this.doorRVel * dt;
        if (this.doorRAngle < 0.03) { this.doorRAngle = 0.03; this.doorRVel = Math.abs(this.doorRVel) * 0.09; }
        if (this.doorRAngle > 1.18) { this.doorRAngle = 1.18; this.doorRVel = -Math.abs(this.doorRVel) * 0.09; }
      } else {
        this.doorRAngle = 0; this.doorRVel = 0;
      }

      if (this.trunkUnlatched && !this.detachedSet.has('trunk')) {
        const bumpKick = this.suspensionImpulse * 0.45 - 6.8 * Math.cos(this.trunkAngle);
        this.trunkVel += (bumpKick - this.trunkVel * 5.2) * dt;
        this.trunkAngle += this.trunkVel * dt;
        if (this.trunkAngle < 0.05) { this.trunkAngle = 0.05; this.trunkVel = Math.abs(this.trunkVel) * 0.08; }
        if (this.trunkAngle > 1.05) { this.trunkAngle = 1.05; this.trunkVel = -Math.abs(this.trunkVel) * 0.08; }
      } else {
        this.trunkAngle = 0; this.trunkVel = 0;
      }

      // 7. Destructible Headlights & Taillights with Short-Circuit Flicker
      this.lightHealth.hlL = evalLamp(this._simTime, Math.max(this.zones.FL, this.zones.FC * 0.65), 1.1);
      this.lightHealth.hlR = evalLamp(this._simTime, Math.max(this.zones.FR, this.zones.FC * 0.65), 2.7);
      this.lightHealth.tlL = evalLamp(this._simTime, this.zones.RL, 4.3);
      this.lightHealth.tlR = evalLamp(this._simTime, this.zones.RR, 5.9);

      // 8. Coupled Thermal Update
      this._updateThermal(dt, throttle, brake, absSpeed);
    }

    step(rawDt, controls, track, otherVehicles, opts) {
      const clampedDt = clamp(safeFinite(rawDt, 0), 0, MAX_FRAME_DT);
      const ctrl = controls || _defaultControls;
      const skipInternalCarCollisions = Boolean(opts && opts.skipInternalCarCollisions);

      this.lastEvents.length = 0;
      this.suspensionImpulse = 0;

      this.accumulator += clampedDt;
      let steps = 0;
      const safeHalf = Math.max(0.25, this.spec.halfWidth * 0.5);
      if (this.accumulator >= FIXED_DT && track) {
        const frameSpeed = Math.hypot(this.vel.x, this.vel.z);
        this._filterNearbyColliders(track, frameSpeed * clampedDt + 8.0);
      }
      while (this.accumulator >= FIXED_DT && steps < MAX_SUBSTEPS) {
        // Adaptive substepping at high speeds (>35 m/s or displacement > halfWidth * 0.5) prevents CCD tunneling
        const speedNow = Math.hypot(this.vel.x, this.vel.z);
        const travel = speedNow * FIXED_DT;
        const nSub = (speedNow > _CCD_SPEED_THRESHOLD || travel > safeHalf)
          ? clamp(Math.ceil(travel / safeHalf), 2, _MAX_ADAPTIVE_SUBSTEPS)
          : 1;
        if (nSub === 1) {
          this._substep(FIXED_DT, ctrl, track, otherVehicles, skipInternalCarCollisions);
        } else {
          const subDt = FIXED_DT / nSub;
          for (let sIdx = 0; sIdx < nSub; sIdx++) {
            this._substep(subDt, ctrl, track, otherVehicles, skipInternalCarCollisions);
          }
        }
        this.accumulator -= FIXED_DT;
        steps++;
      }
      this._nearbyCollidersReady = false;

      if (this.visuals) {
        this._syncVisualTransform();
        const speedMs = Math.hypot(this.vel.x, this.vel.z);
        if (typeof this.visuals.updateDynamicParts === 'function') {
          this._hingePayload.hood = this.hoodAngle;
          this._hingePayload.doorL = this.doorLAngle;
          this._hingePayload.doorR = this.doorRAngle;
          this._hingePayload.trunk = this.trunkAngle;
          this._lightPayload.hlL = this.lightHealth.hlL;
          this._lightPayload.hlR = this.lightHealth.hlR;
          this._lightPayload.tlL = this.lightHealth.tlL;
          this._lightPayload.tlR = this.lightHealth.tlR;
          this._lightPayload.brake = this.brakeInput;
          this._lightPayload.reverse = this.gear === -1 ? 1 : 0;
          this._dynamicPayload.rpm = this.rpm;
          this._dynamicPayload.speedMs = speedMs;
          this._dynamicPayload.steerAngle = this.steerAngle;
          this._dynamicPayload.coolantTemp = this.coolantTemp;
          this._dynamicPayload.brakeTemp = this.brakeTemp;
          this._dynamicPayload.fireIntensity = this.fireIntensity;
          this._dynamicPayload.simTime = this._simTime;
          this.visuals.updateDynamicParts(clampedDt, this._dynamicPayload);
        }
        if (typeof this.visuals.updateThermalTint === 'function') {
          this._thermalPayload.engineTemp = this.engineTemp;
          this._thermalPayload.coolantTemp = this.coolantTemp;
          this._thermalPayload.oilTemp = this.oilTemp;
          this._thermalPayload.brakeTemp = this.brakeTemp;
          this._thermalPayload.speedMs = speedMs;
          this._thermalPayload.tireSlip = this.tireSlip;
          this.visuals.updateThermalTint(this._thermalPayload);
        }
      }
    }

    getTelemetry() {
      const speedMs = Math.hypot(this.vel.x, this.vel.z);
      let zoneSum = 0;
      for (let i = 0; i < ZONE_KEYS.length; i++) {
        zoneSum += this.zones[ZONE_KEYS[i]];
      }
      const avgZoneDmg = zoneSum / ZONE_KEYS.length;
      const mechHealth = (this.radiatorHealth + this.engineHealth + this.exhaustHealth) / 3;
      const overallIntegrity = clamp(1.0 - avgZoneDmg * 0.65 - (1.0 - mechHealth) * 0.35, 0, 1);

      const t = this._telScratch;
      t.speedKmh = speedMs * 3.6;
      t.speedMs = speedMs;
      t.rpm = this.rpm;
      t.redlineRpm = this.spec.redlineRpm;
      t.gear = this.gear;
      t.throttle = this.throttleInput;
      t.brake = this.brakeInput;
      t.steer = this.steerInput;
      t.tireSlip = this.tireSlip;
      t.suspensionImpulse = this.suspensionImpulse;
      t.engineTemp = this.engineTemp;
      t.engineTempC = this.engineTemp;
      t.coolantTemp = this.coolantTemp;
      t.oilTemp = this.oilTemp;
      t.brakeTemp = this.brakeTemp;
      t.radiatorHealth = this.radiatorHealth;
      t.engineHealth = this.engineHealth;
      t.exhaustHealth = this.exhaustHealth;
      t.engineSeized = this.engineSeized;
      t.steamRate = this.steamRate;
      t.smokeRate = this.smokeRate;

      const tz = t.zones;
      tz.FL = this.zones.FL;
      tz.FC = this.zones.FC;
      tz.FR = this.zones.FR;
      tz.ML = this.zones.ML;
      tz.MR = this.zones.MR;
      tz.RL = this.zones.RL;
      tz.RR = this.zones.RR;
      tz.ROOF = this.zones.ROOF;

      let puncturedCount = 0;
      for (let i = 0; i < 4; i++) {
        const isPunc = Boolean(this.wheels[i].punctured || this.tireBlown[i]);
        if (isPunc) puncturedCount++;
        t.wheelDamage[i] = this.wheelDamage[i];
        t.tireBlown[i] = this.tireBlown[i];
        t.rimSpark[i] = this.wheels[i].rimSpark;
        t.wheels[i].punctured = isPunc;
        t.wheels[i].rimSpark = this.wheels[i].rimSpark;
        t.wheelDetached[i] = this.wheelDetached[i];
        t.springBroken[i] = this.springBroken[i];
        t.wheelSkid[i] = this.wheelSkid[i];
        t.wheelCompression[i] = this.wheelCompression[i];
        const dstWp = t.wheelWorldPos[i];
        const srcWp = this.wheelWorldPos[i];
        dstWp.x = srcWp.x;
        dstWp.y = srcWp.y;
        dstWp.z = srcWp.z;
      }

      t.rearAxleDetached = this.rearAxleDetached;
      t.glassStage = this.glassStage;
      t.engineEjected = this.engineEjected;
      t.brakeFade = this.brakeFade;
      t.turboBoost = this.turboBoost;
      t.engineSwap = this.tuning ? this.tuning.engineSwap : 'stock';
      t.bullbarActive = Boolean(this.tuning && this.tuning.bullbar && !this.bullbarDetached);
      t.rollcageActive = Boolean(this.tuning && this.tuning.rollcage);
      t.spoilerActive = Boolean(this.tuning && this.tuning.spoiler && !this.spoilerDetached);

      t.puncturedCount = puncturedCount;
      t.fuelLeak = this.fuelLeakRate;
      t.fuelLeakRate = this.fuelLeakRate;
      t.coolantLeakRate = this.coolantLeakRate;
      t.fuelLevel = this.fuelLevel;
      t.coolantLevel = this.coolantLevel;
      t.oilLeak = this.oilLeak;
      t.fireIntensity = this.fireIntensity;
      t.exploded = this.exploded;
      t.driveshaftBroken = this.driveshaftBroken;
      t.exhaustDragging = this.exhaustDragging;
      t.steeringBroken = this.steeringBroken;
      t.chassisBend = this.chassisBend;
      t.splitInHalf = this.splitInHalf;
      t.hydrolocked = this.hydrolocked;
      t.hazardType = this.hazardType;
      t.hazardDepth = this.hazardDepth;
      t.hydroplaneFactor = this.hydroplaneFactor;
      t.scrapeIntensity = this.scrapeIntensity;
      t.rimGrindIntensity = this.rimGrindIntensity;

      t.scrapePoint.x = this.scrapePoint.x;
      t.scrapePoint.y = this.scrapePoint.y;
      t.scrapePoint.z = this.scrapePoint.z;

      t.detachedParts.length = 0;
      if (this.detachedSet.size > 0) {
        this.detachedSet.forEach(function (part) { t.detachedParts.push(part); });
      }

      t.overallIntegrity = overallIntegrity;
      t.surface = this.surface;
      t.transmissionMode = this.tuning.transmissionMode;
      t.nitroAmount = this.nitroAmount;
      t.nitroActive = this.nitroActive;
      t.backfireActive = this.backfireTimer > 0;

      t.hoodUnlatched = this.hoodUnlatched;
      t.hinges.hood = this.hoodAngle;
      t.hinges.doorL = this.doorLAngle;
      t.hinges.doorR = this.doorRAngle;
      t.hinges.trunk = this.trunkAngle;

      t.lightStates.hlL = this.lightHealth.hlL;
      t.lightStates.hlR = this.lightHealth.hlR;
      t.lightStates.tlL = this.lightHealth.tlL;
      t.lightStates.tlR = this.lightHealth.tlR;

      t.tuning.engineStage = this.tuning.engineStage;
      t.tuning.gripStage = this.tuning.gripStage;
      t.tuning.armorStage = this.tuning.armorStage;
      t.tuning.suspensionStage = this.tuning.suspensionStage;
      t.tuning.paintHex = this.tuning.paintHex;

      t.lastEvents.length = 0;
      for (let i = 0; i < this.lastEvents.length; i++) {
        t.lastEvents.push(this.lastEvents[i]);
      }

      t.realismEvents.length = 0;
      for (let i = 0; i < this.realismEvents.length; i++) {
        t.realismEvents.push(this.realismEvents[i]);
      }
      this.realismEvents.length = 0;

      return t;
    }
  }

  /**
   * Standalone symmetric mass-weighted OBB collision resolver for any pair of VehicleSims
   * (player vs AI or AI vs AI). Canonicalizes pair order by _simId and averages both
   * contact faces so impulse, torque, and separation are strictly equal-and-opposite.
   */
  function resolveVehicleCollision(rawA, rawB) {
    if (!rawA || !rawB || rawA === rawB) return false;
    // Canonical ordering guarantees identical SAT normal & contact midpoint regardless of call order
    const simA = (rawA._simId || 0) <= (rawB._simId || 0) ? rawA : rawB;
    const simB = simA === rawA ? rawB : rawA;
    const sA = simA.spec;
    const sB = simB.spec;

    // A16: Dynamic Split-Half OBB shrinks to front half when splitInHalf === true
    const hlA = simA.splitInHalf ? (sA.halfLength * 0.52) : sA.halfLength;
    const shiftA = simA.splitInHalf ? (sA.halfLength * 0.48) : 0;
    const axPos = simA.pos.x - Math.sin(simA.yaw) * shiftA;
    const azPos = simA.pos.z - Math.cos(simA.yaw) * shiftA;

    const hlB = simB.splitInHalf ? (sB.halfLength * 0.52) : sB.halfLength;
    const shiftB = simB.splitInHalf ? (sB.halfLength * 0.48) : 0;
    const bxPos = simB.pos.x - Math.sin(simB.yaw) * shiftB;
    const bzPos = simB.pos.z - Math.cos(simB.yaw) * shiftB;

    // Cheap XZ broadphase reject before SAT
    const reachSum = sA.halfWidth + hlA + sB.halfWidth + hlB;
    const bdx = axPos - bxPos;
    const bdz = azPos - bzPos;
    if (bdx > reachSum || bdx < -reachSum || bdz > reachSum || bdz < -reachSum) return false;

    // Vertical overlap check
    const dy = simA.pos.y - simB.pos.y;
    const sumH = sA.halfHeight + sB.halfHeight;
    const penY = sumH - Math.abs(dy);
    if (penY <= 0) return false;

    if (!testOBB2D(
      axPos, azPos, sA.halfWidth, hlA, simA.yaw,
      bxPos, bzPos, sB.halfWidth, hlB, simB.yaw
    )) return false;

    const invMA = 1.0 / sA.mass;
    const invMB = 1.0 / sB.mass;
    const invSum = invMA + invMB;
    const ratioA = invMA / invSum;
    const ratioB = invMB / invSum;

    // A16: Vertical Y-axis contact support (enables monster99 climbing / roof-crushing sedan90)
    const minHeight = Math.min(sA.halfHeight, sB.halfHeight);
    if (Math.abs(dy) > minHeight * 0.55 && (penY < _satRes.pen * 1.2 || Math.abs(dy) > sumH * 0.62)) {
      const ny = dy >= 0 ? 1 : -1;
      const clampedPenY = Math.min(penY, sumH * 0.6);
      simA.pos.y += ny * clampedPenY * ratioA;
      simB.pos.y -= ny * clampedPenY * ratioB;

      const vRelY = (simA.vel.y - simB.vel.y) * ny;
      const topSim = ny > 0 ? simA : simB;
      const botSim = ny > 0 ? simB : simA;
      const topS = topSim.spec;
      const botS = botSim.spec;
      if (vRelY < 0) {
        const absVY = Math.abs(vRelY);
        const jY = clamp(-(1 + 0.05) * vRelY / invSum, 0, Math.max(sA.mass, sB.mass) * 45);
        simA.vel.y = clamp(simA.vel.y + ny * jY * invMA, -28, 28);
        simB.vel.y = clamp(simB.vel.y - ny * jY * invMB, -28, 28);

        // Horizontal roof-to-chassis friction drag
        const rvxH = simA.vel.x - simB.vel.x;
        const rvzH = simA.vel.z - simB.vel.z;
        const fScale = Math.min(0.35, jY * 0.00018);
        simA.vel.x -= rvxH * fScale * ratioA;
        simA.vel.z -= rvzH * fScale * ratioA;
        simB.vel.x += rvxH * fScale * ratioB;
        simB.vel.z += rvzH * fScale * ratioB;

        // 3D pitch/roll torque from horizontal offset on roof contact
        const cOffX = (topSim.pos.x - botSim.pos.x) * 0.5;
        const cOffZ = (topSim.pos.z - botSim.pos.z) * 0.5;
        const topCy = Math.cos(topSim.yaw), topSy = Math.sin(topSim.yaw);
        const locX = cOffX * topCy - cOffZ * topSy;
        const locZ = cOffX * topSy + cOffZ * topCy;
        topSim.angVel.x = clamp(topSim.angVel.x - locZ * jY * 0.16 / topSim.inertiaX, -5.5, 5.5);
        topSim.angVel.z = clamp(topSim.angVel.z + locX * jY * 0.16 / topSim.inertiaZ, -5.5, 5.5);

        // Roof crush deformation on lower vehicle when upper vehicle lands or outweighs it
        const massRatio = topS.mass / Math.max(1, botS.mass);
        if (absVY > 1.2 || massRatio > 1.35) {
          const crushSpd = Math.max(absVY, massRatio > 1.35 ? 3.5 * massRatio : 0);
          _worldPt.x = (simA.pos.x + simB.pos.x) * 0.5;
          _worldPt.y = botSim.pos.y + botS.halfHeight;
          _worldPt.z = (simA.pos.z + simB.pos.z) * 0.5;
          _localPt.x = 0;
          _localPt.y = botS.halfHeight;
          _localPt.z = 0;
          botSim._applyContactImpact(_localPt, Math.max(jY, crushSpd * topS.mass * 0.45), crushSpd, _worldPt, true);
        }
      }
      return true;
    }

    const nx = _satRes.nx;
    const nz = _satRes.nz;

    // Clamped mass-weighted equal-and-opposite positional separation
    const maxSep = Math.max(sA.halfWidth + sB.halfWidth, hlA + hlB) * 0.75;
    const pen = Math.min(_satRes.pen, maxSep);
    simA.pos.x += nx * pen * ratioA;
    simA.pos.z += nz * pen * ratioA;
    simB.pos.x -= nx * pen * ratioB;
    simB.pos.z -= nz * pen * ratioB;

    // Symmetric contact point midpoint between A's face (-n) and B's opposing face (+n)
    computeFaceContactB(
      axPos + nx * pen * ratioA, azPos + nz * pen * ratioA, sA.halfWidth, hlA, simA.yaw,
      bxPos - nx * pen * ratioB, bzPos - nz * pen * ratioB, sB.halfWidth, hlB, simB.yaw,
      nx, nz, _contactPtB
    );
    const cx = (_satRes.cx + _contactPtB.x) * 0.5;
    const cz = (_satRes.cz + _contactPtB.z) * 0.5;
    const minOverlapY = Math.max(simA.pos.y - sA.halfHeight, simB.pos.y - sB.halfHeight);
    const maxOverlapY = Math.min(simA.pos.y + sA.halfHeight, simB.pos.y + sB.halfHeight);
    const cy = clamp((simA.pos.y + simB.pos.y) * 0.5, minOverlapY, maxOverlapY);

    const rxA = cx - simA.pos.x, ryA = cy - simA.pos.y, rzA = cz - simA.pos.z;
    const rxB = cx - simB.pos.x, ryB = cy - simB.pos.y, rzB = cz - simB.pos.z;

    // Contact-point relative velocity including yaw angular velocity
    const vAx = simA.vel.x + simA.angVel.y * rzA;
    const vAz = simA.vel.z - simA.angVel.y * rxA;
    const vBx = simB.vel.x + simB.angVel.y * rzB;
    const vBz = simB.vel.z - simB.angVel.y * rxB;
    const rvx = vAx - vBx;
    const rvz = vAz - vBz;
    const vRelN = rvx * nx + rvz * nz;

    if (vRelN < 0) {
      const absVN = Math.abs(vRelN);
      // Inelastic steel-to-steel crunch: almost zero bounce at crash speeds (>5 m/s)
      const restitution = absVN < 3.5 ? 0.07 : clamp(0.07 - (absVN - 3.5) * 0.0085, 0.015, 0.07);
      const rAxN = rzA * nx - rxA * nz;
      const rBxN = rzB * nx - rxB * nz;
      const effInvMassN = invSum + (rAxN * rAxN) / simA.inertiaY + (rBxN * rBxN) / simB.inertiaY;
      const maxJ = Math.max(sA.mass, sB.mass) * 60;
      const j = clamp(-(1 + restitution) * vRelN / effInvMassN, 0, maxJ);

      // Equal and opposite linear momentum transfer (deltaV inversely proportional to mass)
      simA.vel.x = clamp(simA.vel.x + nx * j * invMA, -85, 85);
      simA.vel.z = clamp(simA.vel.z + nz * j * invMA, -85, 85);
      simB.vel.x = clamp(simB.vel.x - nx * j * invMB, -85, 85);
      simB.vel.z = clamp(simB.vel.z - nz * j * invMB, -85, 85);

      // Steel-on-steel tangential friction / crunch binding during side-swipes & T-bones
      const tx = -nz, tz = nx;
      const vRelT = rvx * tx + rvz * tz;
      const rAxT = rzA * tx - rxA * tz;
      const rBxT = rzB * tx - rxB * tz;
      const effInvMassT = invSum + (rAxT * rAxT) / simA.inertiaY + (rBxT * rBxT) / simB.inertiaY;
      const jT = clamp(-vRelT * 0.34 / effInvMassT, -j * 0.45, j * 0.45);
      simA.vel.x = clamp(simA.vel.x + tx * jT * invMA, -85, 85);
      simA.vel.z = clamp(simA.vel.z + tz * jT * invMA, -85, 85);
      simB.vel.x = clamp(simB.vel.x - tx * jT * invMB, -85, 85);
      simB.vel.z = clamp(simB.vel.z - tz * jT * invMB, -85, 85);

      // Equal-and-opposite off-center yaw impulses conserving angular momentum
      const torqueA = (rAxN * j + rAxT * jT) * 0.30;
      const torqueB = (rBxN * j + rBxT * jT) * 0.30;
      simA.angVel.y = clamp(simA.angVel.y + torqueA / simA.inertiaY, -6.5, 6.5);
      simB.angVel.y = clamp(simB.angVel.y - torqueB / simB.inertiaY, -6.5, 6.5);

      // A16: 3D (r x J) pitch and roll torque from contact height offset & bumper-vs-CG lever arm
      const jWx = nx * j + tx * jT;
      const jWz = nz * j + tz * jT;
      const effRyA = Math.abs(ryA) > 0.04 ? ryA : -sA.halfHeight * 0.22;
      const effRyB = Math.abs(ryB) > 0.04 ? ryB : -sB.halfHeight * 0.22;
      const tauWxA = effRyA * jWz;
      const tauWzA = -effRyA * jWx;
      const cYA = Math.cos(simA.yaw), sYA = Math.sin(simA.yaw);
      const pitchTauA = (tauWxA * cYA - tauWzA * sYA) * 0.32;
      const rollTauA = (tauWxA * sYA + tauWzA * cYA) * 0.32;
      simA.angVel.x = clamp(simA.angVel.x + pitchTauA / simA.inertiaX, -5.5, 5.5);
      simA.angVel.z = clamp(simA.angVel.z + rollTauA / simA.inertiaZ, -5.5, 5.5);

      const tauWxB = effRyB * (-jWz);
      const tauWzB = -effRyB * (-jWx);
      const cYB = Math.cos(simB.yaw), sYB = Math.sin(simB.yaw);
      const pitchTauB = (tauWxB * cYB - tauWzB * sYB) * 0.32;
      const rollTauB = (tauWxB * sYB + tauWzB * cYB) * 0.32;
      simB.angVel.x = clamp(simB.angVel.x + pitchTauB / simB.inertiaX, -5.5, 5.5);
      simB.angVel.z = clamp(simB.angVel.z + rollTauB / simB.inertiaZ, -5.5, 5.5);

      // Mutual plastic deformation at shared world contact point
      _worldPt.x = cx;
      _worldPt.y = cy;
      _worldPt.z = cz;

      updateBasis(simA.yaw, simA.pitch, simA.roll);
      simA._worldToLocal(_worldPt.x, _worldPt.y, _worldPt.z, _localPt);
      simA._applyContactImpact(_localPt, j, absVN, _worldPt, true);

      updateBasis(simB.yaw, simB.pitch, simB.roll);
      simB._worldToLocal(_worldPt.x, _worldPt.y, _worldPt.z, _localPtB);
      simB._applyContactImpact(_localPtB, j, absVN, _worldPt, true);

      // Restore basis for caller's primary vehicle
      updateBasis(rawA.yaw, rawA.pitch, rawA.roll);
    }
    return true;
  }

  /**
   * Symmetric single-phase pairwise collision resolver over an array of VehicleSims.
   * Iterates strictly over unique pairs (i < j) so each pair is resolved once with
   * equal-and-opposite impulse and separation.
   */
  function resolveVehiclePairs(vehicles) {
    if (!vehicles || vehicles.length < 2) return 0;
    let resolved = 0;
    const n = vehicles.length;
    for (let i = 0; i < n; i++) {
      const a = vehicles[i];
      if (!a) continue;
      for (let j = i + 1; j < n; j++) {
        const b = vehicles[j];
        if (!b || a === b) continue;
        if (resolveVehicleCollision(a, b)) resolved++;
      }
    }
    return resolved;
  }

  VehicleSim.resolveVehicleCollision = resolveVehicleCollision;
  VehicleSim.resolveVehiclePairs = resolveVehiclePairs;
  VehicleSim.resolveAllVehicleCollisions = resolveVehiclePairs;

  /**
   * createTargetAIController(targetPath)
   * Drives the second deformable vehicle in 'parked', 'patrol', or 'headon' mode.
   */
  function createTargetAIController(targetPath) {
    const waypoints = Array.isArray(targetPath) && targetPath.length > 0
      ? targetPath
      : [{ x: 0, z: -40, targetSpeed: 18 }, { x: 0, z: 40, targetSpeed: 18 }];
    let wpIndex = 0;
    const _ctrlOut = { throttle: 0, brake: 0, steer: 0, handbrake: 0 };

    function computeSteerToward(sim, tx, tz) {
      const dx = tx - sim.pos.x;
      const dz = tz - sim.pos.z;
      // Forward vector for yaw is (-sin(yaw), -cos(yaw))
      // Desired yaw so (-sin(y), -cos(y)) points along (dx, dz): atan2(-dx, -dz)
      const desiredYaw = Math.atan2(-dx, -dz);
      let err = desiredYaw - sim.yaw;
      while (err > Math.PI) err -= Math.PI * 2;
      while (err < -Math.PI) err += Math.PI * 2;
      // steerInput > 0 turns right (decreases yaw), steerInput < 0 turns left (increases yaw)
      return clamp(-err * 1.4, -1, 1);
    }

    return {
      reset: function () {
        wpIndex = 0;
      },
      update: function (targetSim, playerSim, mode) {
        const m = mode || 'parked';
        if (m === 'parked' || !targetSim) {
          _ctrlOut.throttle = 0;
          _ctrlOut.brake = 0.4;
          _ctrlOut.steer = 0;
          _ctrlOut.handbrake = 1;
          return _ctrlOut;
        }
        if (targetSim.engineSeized) {
          _ctrlOut.throttle = 0;
          _ctrlOut.brake = 0.6;
          _ctrlOut.steer = 0;
          _ctrlOut.handbrake = 0;
          return _ctrlOut;
        }

        const speedMs = Math.hypot(targetSim.vel.x, targetSim.vel.z);

        if (m === 'headon' && playerSim) {
          _ctrlOut.throttle = 1.0;
          _ctrlOut.brake = 0;
          _ctrlOut.steer = computeSteerToward(targetSim, playerSim.pos.x, playerSim.pos.z);
          _ctrlOut.handbrake = 0;
          return _ctrlOut;
        }

        // 'patrol' mode: follow waypoints cyclically
        const wp = waypoints[wpIndex % waypoints.length];
        const dist = Math.hypot(wp.x - targetSim.pos.x, wp.z - targetSim.pos.z);
        if (dist < 8.5) {
          wpIndex = (wpIndex + 1) % waypoints.length;
        }
        const activeWp = waypoints[wpIndex % waypoints.length];
        const steer = computeSteerToward(targetSim, activeWp.x, activeWp.z);
        const targetSpeed = activeWp.targetSpeed || 18.0;
        const speedErr = targetSpeed - speedMs;
        _ctrlOut.throttle = speedErr > 0.5 ? clamp(speedErr * 0.25, 0.25, 1.0) : 0;
        _ctrlOut.brake = speedErr < -2.0 ? clamp(-speedErr * 0.15, 0, 0.7) : 0;
        _ctrlOut.steer = steer;
        _ctrlOut.handbrake = 0;
        return _ctrlOut;
      }
    };
  }

  return {
    FIXED_DT: FIXED_DT,
    VehicleSim: VehicleSim,
    DetachedDebrisManager: DetachedDebrisManager,
    createTargetAIController: createTargetAIController,
    resolveVehicleCollision: resolveVehicleCollision,
    resolveVehiclePairs: resolveVehiclePairs,
    resolveAllVehicleCollisions: resolveVehiclePairs
  };
});

export default registry.VehiclePhysics;
