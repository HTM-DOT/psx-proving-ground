import * as THREE from 'three';
import { hypot2 } from '../../shared/math.js';

/** A26 / P47: Authoritative road & streetscape layer lift hierarchy (mirrored identically from ground.js; CROSSWALK 0.088 < SIDEWALK 0.200). */
export const ROAD_LAYER_LIFT = Object.freeze({
  CURB_BASE: 0.050,
  ASPHALT: 0.055,
  ROAD_MARKING: 0.072,
  CROSSWALK: 0.088,
  STREETLIGHT_POOL: 0.095,
  DRIVEWAY: 0.115,
  SIDEWALK: 0.200,
  GARDEN_PATH: 0.218,
  // Per-road-class & legacy lowercase aliases (strictly below SIDEWALK 0.200, crossings === CROSSWALK 0.088)
  dirt: 0.045,
  rural: 0.055,
  street: 0.055,
  avenue: 0.062,
  ring: 0.068,
  highway: 0.072,
  junction: 0.080,
  crossings: 0.088,
});

/** Height of near (LOD0) road ribbons above the terrain; anything drawn on a road sits above it. */
export const ROAD_LIFT = ROAD_LAYER_LIFT.ASPHALT;

// A38: Module-level preallocated TypedArray scratch buffers (zero per-call array allocations)
const _cornersXZ = new Float32Array(8);
let _ring0 = new Uint32Array(64);
let _ring1 = new Uint32Array(64);
const _shadeCol = new Float32Array(3);

function _ensureRingScratch(need) {
  if (need <= _ring0.length) return;
  let cap = _ring0.length;
  while (cap < need) cap <<= 1;
  _ring0 = new Uint32Array(cap);
  _ring1 = new Uint32Array(cap);
}

/** Accumulates quads/triangles for one material; winding is fixed from a wanted facing.
 *  Backed by growable TypedArrays (PROP-49) with analytical face normals (PROP-095)
 *  to eliminate geo.computeVertexNormals() on merged chunk buffers and enable
 *  zero-copy Transferable ArrayBuffer handoff.
 */
export class Bucket {
  /** A38: Recommended initial (vCap, iCap) capacity by LOD tier to avoid repeated TypedArray reallocations. */
  static capacityForLod(lod) {
    if (lod === 0) return { vCap: 512, iCap: 1024 };
    if (lod === 1) return { vCap: 256, iCap: 512 };
    return { vCap: 128, iCap: 256 };
  }

  /** A38: Convenience factory pre-sized for a chunk LOD tier (optionally enabling aBldgSeed). */
  static forLod(lod, withSeed = false) {
    const cap = Bucket.capacityForLod(lod);
    const b = new Bucket(cap.vCap, cap.iCap);
    if (withSeed) b.enableSeed();
    return b;
  }

  constructor(vCap = 64, iCap = 128) {
    this.vCap = vCap;
    this.iCap = iCap;
    this.vCount = 0;
    this.iCount = 0;
    this._p = new Float32Array(vCap * 3);
    this._n = new Float32Array(vCap * 3);
    this._uv = new Float32Array(vCap * 2);
    this._c = new Float32Array(vCap * 3);
    this._i = new Uint32Array(iCap);
    this._hasNormals = false;
    this._nNeedsNorm = false;
    this._preserveExplicitNormals = false;
    this._seed = null;
    this._curSeed = 0;
  }

  /** A32: Enable per-building seed attribute (aBldgSeed) on emitted vertices. */
  enableSeed() {
    if (!this._seed) {
      this._seed = new Float32Array(this.vCap);
    }
    return this;
  }

  /** A32: Set current building seed written to subsequent vertices. */
  setSeed(s) {
    this._curSeed = s;
    if (!this._seed) this.enableSeed();
  }

  /** A32: When true, quad()/tri() fix winding without overwriting explicit per-vertex normals. */
  setPreserveExplicitNormals(flag) {
    this._preserveExplicitNormals = Boolean(flag);
  }

  get p() { return this._p.subarray(0, this.vCount * 3); }
  get n() { return this._n.subarray(0, this.vCount * 3); }
  get norms() { return this._n.subarray(0, this.vCount * 3); }
  get uv() { return this._uv.subarray(0, this.vCount * 2); }
  get c() { return this._c.subarray(0, this.vCount * 3); }
  get i() { return this._i.subarray(0, this.iCount); }
  get seed() { return this._seed ? this._seed.subarray(0, this.vCount) : null; }

  _growV(need) {
    if (need <= this.vCap) return;
    let cap = this.vCap;
    while (cap < need) cap <<= 1;
    const np = new Float32Array(cap * 3); np.set(this._p.subarray(0, this.vCount * 3)); this._p = np;
    const nn = new Float32Array(cap * 3); nn.set(this._n.subarray(0, this.vCount * 3)); this._n = nn;
    const nu = new Float32Array(cap * 2); nu.set(this._uv.subarray(0, this.vCount * 2)); this._uv = nu;
    const nc = new Float32Array(cap * 3); nc.set(this._c.subarray(0, this.vCount * 3)); this._c = nc;
    if (this._seed) {
      const ns = new Float32Array(cap); ns.set(this._seed.subarray(0, this.vCount)); this._seed = ns;
    }
    this.vCap = cap;
  }

  _growI(need) {
    if (need <= this.iCap) return;
    let cap = this.iCap;
    while (cap < need) cap <<= 1;
    const ni = new Uint32Array(cap); ni.set(this._i.subarray(0, this.iCount)); this._i = ni;
    this.iCap = cap;
  }

  _addNorm(idx, nx, ny, nz) {
    const N = this._n;
    const k = idx * 3;
    const ox = N[k], oy = N[k + 1], oz = N[k + 2];
    if (ox === 0 && oy === 0 && oz === 0) {
      N[k] = nx; N[k + 1] = ny; N[k + 2] = nz;
    } else {
      N[k] = ox + nx; N[k + 1] = oy + ny; N[k + 2] = oz + nz;
      this._nNeedsNorm = true;
    }
    this._hasNormals = true;
  }

  v(x, y, z, u, w, col, nx, ny, nz) {
    const idx = this.vCount;
    if (idx >= this.vCap) this._growV(idx + 1);
    const p3 = idx * 3, u2 = idx * 2;
    this._p[p3] = x; this._p[p3 + 1] = y; this._p[p3 + 2] = z;
    this._uv[u2] = u; this._uv[u2 + 1] = w;
    this._c[p3] = col[0]; this._c[p3 + 1] = col[1]; this._c[p3 + 2] = col[2];
    if (this._seed) this._seed[idx] = this._curSeed;
    if (nx !== undefined && ny !== undefined && nz !== undefined) {
      this._n[p3] = nx; this._n[p3 + 1] = ny; this._n[p3 + 2] = nz;
      this._hasNormals = true;
    }
    this.vCount = idx + 1;
    return idx;
  }

  /** Merge another Bucket into this Bucket with zero intermediate BufferGeometry allocations. */
  appendBucket(other) {
    if (!other || other.vCount === 0 || other.iCount === 0) return;
    const baseV = this.vCount;
    const newV = baseV + other.vCount;
    if (newV > this.vCap) this._growV(newV);
    const baseI = this.iCount;
    const newI = baseI + other.iCount;
    if (newI > this.iCap) this._growI(newI);

    this._p.set(other._p.subarray(0, other.vCount * 3), baseV * 3);
    this._n.set(other._n.subarray(0, other.vCount * 3), baseV * 3);
    this._uv.set(other._uv.subarray(0, other.vCount * 2), baseV * 2);
    this._c.set(other._c.subarray(0, other.vCount * 3), baseV * 3);
    if (other._seed) {
      if (!this._seed) this.enableSeed();
      this._seed.set(other._seed.subarray(0, other.vCount), baseV);
    } else if (this._seed) {
      this._seed.fill(0, baseV, newV);
    }

    const srcI = other._i;
    const dstI = this._i;
    for (let k = 0, len = other.iCount; k < len; k++) {
      dstI[baseI + k] = srcI[k] + baseV;
    }
    this.vCount = newV;
    this.iCount = newI;
    if (other._hasNormals) this._hasNormals = true;
    if (other._nNeedsNorm) this._nNeedsNorm = true;
  }

  /** Quad a-b-c-d (any winding) made to face along (fx, fy, fz), accumulating analytical face normal. */
  quad(a, b, c, d, fx, fy, fz) {
    const P = this._p;
    const a3 = a * 3, b3 = b * 3, c3 = c * 3;
    const ux = P[b3] - P[a3], uy = P[b3 + 1] - P[a3 + 1], uz = P[b3 + 2] - P[a3 + 2];
    const vx = P[c3] - P[a3], vy = P[c3 + 1] - P[a3 + 1], vz = P[c3 + 2] - P[a3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const n = this.iCount;
    if (n + 6 > this.iCap) this._growI(n + 6);
    const I = this._i;
    if (nx * fx + ny * fy + nz * fz >= 0) {
      I[n] = a; I[n + 1] = b; I[n + 2] = c; I[n + 3] = a; I[n + 4] = c; I[n + 5] = d;
    } else {
      I[n] = a; I[n + 1] = c; I[n + 2] = b; I[n + 3] = a; I[n + 4] = d; I[n + 5] = c;
      nx = -nx; ny = -ny; nz = -nz;
    }
    this.iCount = n + 6;
    if (this._preserveExplicitNormals) return;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      nx /= len; ny /= len; nz /= len;
    } else {
      const fl = Math.hypot(fx, fy, fz) || 1;
      nx = fx / fl; ny = fy / fl; nz = fz / fl;
    }
    this._addNorm(a, nx, ny, nz);
    this._addNorm(b, nx, ny, nz);
    this._addNorm(c, nx, ny, nz);
    this._addNorm(d, nx, ny, nz);
  }

  tri(a, b, c, fx, fy, fz) {
    const P = this._p;
    const a3 = a * 3, b3 = b * 3, c3 = c * 3;
    const ux = P[b3] - P[a3], uy = P[b3 + 1] - P[a3 + 1], uz = P[b3 + 2] - P[a3 + 2];
    const vx = P[c3] - P[a3], vy = P[c3 + 1] - P[a3 + 1], vz = P[c3 + 2] - P[a3 + 2];
    let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    const n = this.iCount;
    if (n + 3 > this.iCap) this._growI(n + 3);
    const I = this._i;
    if (nx * fx + ny * fy + nz * fz >= 0) {
      I[n] = a; I[n + 1] = b; I[n + 2] = c;
    } else {
      I[n] = a; I[n + 1] = c; I[n + 2] = b;
      nx = -nx; ny = -ny; nz = -nz;
    }
    this.iCount = n + 3;
    if (this._preserveExplicitNormals) return;
    const len = Math.hypot(nx, ny, nz);
    if (len > 1e-8) {
      nx /= len; ny /= len; nz /= len;
    } else {
      const fl = Math.hypot(fx, fy, fz) || 1;
      nx = fx / fl; ny = fy / fl; nz = fz / fl;
    }
    this._addNorm(a, nx, ny, nz);
    this._addNorm(b, nx, ny, nz);
    this._addNorm(c, nx, ny, nz);
  }

  /** Oriented box; yaw follows lots.js (local x = (cos, sin) in the XZ plane).
   *  Optional uvScale defaults to metric UVs (1 m per tile); pass 0 for unit 0..1 UVs.
   *  A38: Zero per-call allocations using module-level _cornersXZ scratch buffer.
   */
  box(x, z, y0, y1, hx, hz, yaw, col, uvScale = 1) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const chx = c * hx, shx = s * hx, chz = c * hz, shz = s * hz;
    _cornersXZ[0] = x + chx - shz; _cornersXZ[1] = z + shx + chz;
    _cornersXZ[2] = x + chx + shz; _cornersXZ[3] = z + shx - chz;
    _cornersXZ[4] = x - chx + shz; _cornersXZ[5] = z - shx - chz;
    _cornersXZ[6] = x - chx - shz; _cornersXZ[7] = z - shx + chz;
    const h = y1 - y0;
    const vr = uvScale ? h / uvScale : 1;
    for (let k = 0; k < 4; k++) {
      const k2 = k << 1;
      const n2 = ((k + 1) & 3) << 1;
      const ax = _cornersXZ[k2], az = _cornersXZ[k2 + 1];
      const bx = _cornersXZ[n2], bz = _cornersXZ[n2 + 1];
      const len = hypot2(bx - ax, bz - az);
      const ur = uvScale ? len / uvScale : 1;
      const a = this.v(ax, y0, az, 0, 0, col);
      const b = this.v(bx, y0, bz, ur, 0, col);
      const cc = this.v(bx, y1, bz, ur, vr, col);
      const d = this.v(ax, y1, az, 0, vr, col);
      this.quad(a, b, cc, d, (ax + bx) * 0.5 - x, 0, (az + bz) * 0.5 - z);
    }
    const topScale = uvScale > 0 ? uvScale : 8;
    const invTop = 1 / topScale;
    const t0 = this.v(_cornersXZ[0], y1, _cornersXZ[1], (_cornersXZ[0] - x) * invTop, (_cornersXZ[1] - z) * invTop, col);
    const t1 = this.v(_cornersXZ[2], y1, _cornersXZ[3], (_cornersXZ[2] - x) * invTop, (_cornersXZ[3] - z) * invTop, col);
    const t2 = this.v(_cornersXZ[4], y1, _cornersXZ[5], (_cornersXZ[4] - x) * invTop, (_cornersXZ[5] - z) * invTop, col);
    const t3 = this.v(_cornersXZ[6], y1, _cornersXZ[7], (_cornersXZ[6] - x) * invTop, (_cornersXZ[7] - z) * invTop, col);
    this.quad(t0, t1, t2, t3, 0, 1, 0);
    return _cornersXZ;
  }

  /** Upright n-sided prism (a cheap cylinder) with a top cap; optional bottom cap.
   *  A38: Zero per-call allocations using module-level _ring0 / _ring1 scratch buffers.
   */
  prism(x, z, y0, y1, r, n, col, opts) {
    _ensureRingScratch(n + 1);
    const r1 = (opts && opts.r1 != null) ? opts.r1 : r;
    const rot = (opts && opts.rot) || 0;
    const uScale = (opts && opts.u) || 1;
    const uvScale = (opts && opts.uv) || 1;
    const topCol = (opts && opts.top) || col;
    const invN = 1 / n;
    const twoPi = Math.PI * 2;
    const vTop = (y1 - y0) / uvScale;
    for (let k = 0; k <= n; k++) {
      const a = k * invN * twoPi + rot, c = Math.cos(a), s = Math.sin(a);
      const u = k * invN * uScale;
      _ring0[k] = this.v(x + c * r, y0, z + s * r, u, 0, col);
      _ring1[k] = this.v(x + c * r1, y1, z + s * r1, u, vTop, topCol);
    }
    for (let k = 0; k < n; k++) {
      const a = (k + 0.5) * invN * twoPi + rot;
      this.quad(_ring0[k], _ring0[k + 1], _ring1[k + 1], _ring1[k], Math.cos(a), 0, Math.sin(a));
    }
    if (!opts || opts.cap !== false) {
      const dome = (opts && opts.dome) || 0;
      const c = this.v(x, y1 + dome, z, 0.5, 0.5, topCol);
      for (let k = 0; k < n; k++) this.tri(_ring1[k], _ring1[k + 1], c, 0, 1, 0);
    }
    if (opts && opts.bottom) {
      const c = this.v(x, y0, z, 0.5, 0.5, col);
      for (let k = 0; k < n; k++) this.tri(_ring0[k], _ring0[k + 1], c, 0, -1, 0);
    }
  }

  /** Flat quad on four given points (x,y,z arrays) facing (fx,fy,fz), UV 0..ur × 0..vr. */
  face(p0, p1, p2, p3, f, col, ur = 1, vr = 1) {
    const a = this.v(p0[0], p0[1], p0[2], 0, 0, col), b = this.v(p1[0], p1[1], p1[2], ur, 0, col);
    const c = this.v(p2[0], p2[1], p2[2], ur, vr, col), d = this.v(p3[0], p3[1], p3[2], 0, vr, col);
    this.quad(a, b, c, d, f[0], f[1], f[2]);
  }

  /** Low-poly blob (an octahedron with a bevelled equator), for crowns, shrubs and bags.
   *  A38: Zero per-call allocations using module-level _ring0 / _shadeCol scratch buffers.
   */
  blob(x, y, z, rx, ry, rz, col, jitter = 0, seed = 1) {
    const n = 6;
    const invN = 1 / n;
    const twoPi = Math.PI * 2;
    const seedTerm = seed * 78.233;
    for (let k = 0; k < n; k++) {
      const s0 = Math.sin(k * 12.9898 + seedTerm) * 43758.5453;
      const h0 = s0 - Math.floor(s0);
      const s1 = Math.sin((k + 9) * 12.9898 + seedTerm) * 43758.5453;
      const h1 = s1 - Math.floor(s1);
      const a = k * invN * twoPi, j = 1 + (h0 - 0.5) * jitter;
      _ring0[k] = this.v(x + Math.cos(a) * rx * j, y + (h1 - 0.5) * ry * jitter * 0.6, z + Math.sin(a) * rz * j, k * invN, 0.5, col);
    }
    _shadeCol[0] = col[0] * 1.12; _shadeCol[1] = col[1] * 1.12; _shadeCol[2] = col[2] * 1.12;
    const top = this.v(x, y + ry, z, 0.5, 1, _shadeCol);
    _shadeCol[0] = col[0] * 0.8; _shadeCol[1] = col[1] * 0.8; _shadeCol[2] = col[2] * 0.8;
    const bot = this.v(x, y - ry * 0.7, z, 0.5, 0, _shadeCol);
    for (let k = 0; k < n; k++) {
      const a = (k + 0.5) * invN * twoPi, fx = Math.cos(a), fz = Math.sin(a);
      const nxt = k + 1 < n ? k + 1 : 0;
      this.tri(_ring0[k], _ring0[nxt], top, fx, 0.7, fz);
      this.tri(_ring0[k], _ring0[nxt], bot, fx, -0.7, fz);
    }
  }

  empty() { return this.iCount === 0; }

  _finalizeNormals() {
    if (!this._hasNormals || this.vCount === 0) return null;
    const out = this._n.slice(0, this.vCount * 3);
    if (this._nNeedsNorm) {
      for (let i = 0, len = out.length; i < len; i += 3) {
        const nx = out[i], ny = out[i + 1], nz = out[i + 2];
        const l = Math.hypot(nx, ny, nz);
        if (l > 1e-8) {
          out[i] = nx / l; out[i + 1] = ny / l; out[i + 2] = nz / l;
        } else {
          out[i] = 0; out[i + 1] = 1; out[i + 2] = 0;
        }
      }
    }
    return out;
  }

  /** Extract compact TypedArrays suitable for zero-copy Worker Transferable postMessage. */
  toTransferable() {
    const positions = this._p.slice(0, this.vCount * 3);
    const normals = this._finalizeNormals();
    const uvs = this._uv.slice(0, this.vCount * 2);
    const colors = this._c.slice(0, this.vCount * 3);
    const seeds = this._seed ? this._seed.slice(0, this.vCount) : null;
    const indices = this.vCount <= 65535
      ? new Uint16Array(this._i.subarray(0, this.iCount))
      : this._i.slice(0, this.iCount);
    const transferList = [positions.buffer, uvs.buffer, colors.buffer, indices.buffer];
    if (normals) transferList.push(normals.buffer);
    if (seeds) transferList.push(seeds.buffer);
    return {
      positions, normals, uvs, colors, seeds, indices,
      transferList,
    };
  }

  /** Reconstruct a Three.js BufferGeometry from transferred TypedArrays (< 0.2 ms). */
  static fromTransferable(data) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    g.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
    if (data.seeds) g.setAttribute('aBldgSeed', new THREE.BufferAttribute(data.seeds, 1));
    g.setIndex(new THREE.BufferAttribute(data.indices, 1));
    if (data.normals) g.setAttribute('normal', new THREE.BufferAttribute(data.normals, 3));
    else g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }

  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this._p.slice(0, this.vCount * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this._uv.slice(0, this.vCount * 2), 2));
    g.setAttribute('color', new THREE.BufferAttribute(this._c.slice(0, this.vCount * 3), 3));
    if (this._seed) g.setAttribute('aBldgSeed', new THREE.BufferAttribute(this._seed.slice(0, this.vCount), 1));
    const idxSlice = this.vCount <= 65535
      ? new Uint16Array(this._i.subarray(0, this.iCount))
      : this._i.slice(0, this.iCount);
    g.setIndex(new THREE.BufferAttribute(idxSlice, 1));
    const normals = this._finalizeNormals();
    if (normals) g.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    else g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}
