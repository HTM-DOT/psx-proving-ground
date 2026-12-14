import * as THREE from 'three';

/** Height of near (LOD0) road ribbons above the terrain; anything drawn on a road sits above it. */
export const ROAD_LIFT = 0.06;

/** PROP-71: Deterministic road layer elevation hierarchy (eliminates coplanar Z-fighting). */
export const ROAD_LAYER_LIFT = {
  dirt: 0.04,
  rural: 0.06,
  street: 0.06,
  avenue: 0.075,
  ring: 0.09,
  highway: 0.09,
  junction: 0.105,
  crossings: 0.12,
};

/** Accumulates quads/triangles for one material; winding is fixed from a wanted facing.
 *  Backed by growable TypedArrays (PROP-49) with analytical face normals (PROP-095)
 *  to eliminate geo.computeVertexNormals() on merged chunk buffers and enable
 *  zero-copy Transferable ArrayBuffer handoff.
 */
export class Bucket {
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
  }
  get p() { return this._p.subarray(0, this.vCount * 3); }
  get n() { return this._n.subarray(0, this.vCount * 3); }
  get norms() { return this._n.subarray(0, this.vCount * 3); }
  get uv() { return this._uv.subarray(0, this.vCount * 2); }
  get c() { return this._c.subarray(0, this.vCount * 3); }
  get i() { return this._i.subarray(0, this.iCount); }
  _growV(need) {
    if (need <= this.vCap) return;
    let cap = this.vCap;
    while (cap < need) cap <<= 1;
    const np = new Float32Array(cap * 3); np.set(this._p.subarray(0, this.vCount * 3)); this._p = np;
    const nn = new Float32Array(cap * 3); nn.set(this._n.subarray(0, this.vCount * 3)); this._n = nn;
    const nu = new Float32Array(cap * 2); nu.set(this._uv.subarray(0, this.vCount * 2)); this._uv = nu;
    const nc = new Float32Array(cap * 3); nc.set(this._c.subarray(0, this.vCount * 3)); this._c = nc;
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
    if (nx !== undefined && ny !== undefined && nz !== undefined) {
      this._n[p3] = nx; this._n[p3 + 1] = ny; this._n[p3 + 2] = nz;
      this._hasNormals = true;
    }
    this.vCount = idx + 1;
    return idx;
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
   */
  box(x, z, y0, y1, hx, hz, yaw, col, uvScale = 1) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const corners = [
      [x + c * hx - s * hz, z + s * hx + c * hz],
      [x + c * hx + s * hz, z + s * hx - c * hz],
      [x - c * hx + s * hz, z - s * hx - c * hz],
      [x - c * hx - s * hz, z - s * hx + c * hz],
    ];
    for (let k = 0; k < 4; k++) {
      const [ax, az] = corners[k], [bx, bz] = corners[(k + 1) & 3];
      const len = Math.hypot(bx - ax, bz - az);
      const ur = uvScale ? len / uvScale : 1, vr = uvScale ? (y1 - y0) / uvScale : 1;
      const a = this.v(ax, y0, az, 0, 0, col), b = this.v(bx, y0, bz, ur, 0, col);
      const cc = this.v(bx, y1, bz, ur, vr, col), d = this.v(ax, y1, az, 0, vr, col);
      this.quad(a, b, cc, d, (ax + bx) * 0.5 - x, 0, (az + bz) * 0.5 - z);
    }
    const topScale = uvScale > 0 ? uvScale : 8;
    const t0 = this.v(corners[0][0], y1, corners[0][1], (corners[0][0] - x) / topScale, (corners[0][1] - z) / topScale, col);
    const t1 = this.v(corners[1][0], y1, corners[1][1], (corners[1][0] - x) / topScale, (corners[1][1] - z) / topScale, col);
    const t2 = this.v(corners[2][0], y1, corners[2][1], (corners[2][0] - x) / topScale, (corners[2][1] - z) / topScale, col);
    const t3 = this.v(corners[3][0], y1, corners[3][1], (corners[3][0] - x) / topScale, (corners[3][1] - z) / topScale, col);
    this.quad(t0, t1, t2, t3, 0, 1, 0);
    return corners;
  }
  /** Upright n-sided prism (a cheap cylinder) with a top cap; optional bottom cap. */
  prism(x, z, y0, y1, r, n, col, opts = {}) {
    const ring0 = [], ring1 = [], r1 = opts.r1 != null ? opts.r1 : r;
    for (let k = 0; k <= n; k++) {
      const a = (k / n) * Math.PI * 2 + (opts.rot || 0), c = Math.cos(a), s = Math.sin(a);
      ring0.push(this.v(x + c * r, y0, z + s * r, k / n * (opts.u || 1), 0, col));
      ring1.push(this.v(x + c * r1, y1, z + s * r1, k / n * (opts.u || 1), (y1 - y0) / (opts.uv || 1), opts.top || col));
    }
    for (let k = 0; k < n; k++) {
      const a = ((k + 0.5) / n) * Math.PI * 2 + (opts.rot || 0);
      this.quad(ring0[k], ring0[k + 1], ring1[k + 1], ring1[k], Math.cos(a), 0, Math.sin(a));
    }
    if (opts.cap !== false) {
      const c = this.v(x, y1 + (opts.dome || 0), z, 0.5, 0.5, opts.top || col);
      for (let k = 0; k < n; k++) this.tri(ring1[k], ring1[k + 1], c, 0, 1, 0);
    }
    if (opts.bottom) {
      const c = this.v(x, y0, z, 0.5, 0.5, col);
      for (let k = 0; k < n; k++) this.tri(ring0[k], ring0[k + 1], c, 0, -1, 0);
    }
  }
  /** Flat quad on four given points (x,y,z arrays) facing (fx,fy,fz), UV 0..ur × 0..vr. */
  face(p0, p1, p2, p3, f, col, ur = 1, vr = 1) {
    const a = this.v(p0[0], p0[1], p0[2], 0, 0, col), b = this.v(p1[0], p1[1], p1[2], ur, 0, col);
    const c = this.v(p2[0], p2[1], p2[2], ur, vr, col), d = this.v(p3[0], p3[1], p3[2], 0, vr, col);
    this.quad(a, b, c, d, f[0], f[1], f[2]);
  }
  /** Low-poly blob (an octahedron with a bevelled equator), for crowns, shrubs and bags. */
  blob(x, y, z, rx, ry, rz, col, jitter = 0, seed = 1) {
    const n = 6, ring = [];
    const h = (k) => { const v = Math.sin(k * 12.9898 + seed * 78.233) * 43758.5453; return v - Math.floor(v); };
    for (let k = 0; k < n; k++) {
      const a = (k / n) * Math.PI * 2, j = 1 + (h(k) - 0.5) * jitter;
      ring.push(this.v(x + Math.cos(a) * rx * j, y + (h(k + 9) - 0.5) * ry * jitter * 0.6, z + Math.sin(a) * rz * j, k / n, 0.5, col));
    }
    const top = this.v(x, y + ry, z, 0.5, 1, [col[0] * 1.12, col[1] * 1.12, col[2] * 1.12]);
    const bot = this.v(x, y - ry * 0.7, z, 0.5, 0, [col[0] * 0.8, col[1] * 0.8, col[2] * 0.8]);
    for (let k = 0; k < n; k++) {
      const a = ((k + 0.5) / n) * Math.PI * 2, fx = Math.cos(a), fz = Math.sin(a);
      this.tri(ring[k], ring[(k + 1) % n], top, fx, 0.7, fz);
      this.tri(ring[k], ring[(k + 1) % n], bot, fx, -0.7, fz);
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
    const indices = this.vCount <= 65535
      ? new Uint16Array(this._i.subarray(0, this.iCount))
      : this._i.slice(0, this.iCount);
    const transferList = [positions.buffer, uvs.buffer, colors.buffer, indices.buffer];
    if (normals) transferList.push(normals.buffer);
    return {
      positions, normals, uvs, colors, indices,
      transferList,
    };
  }
  /** Reconstruct a Three.js BufferGeometry from transferred TypedArrays (< 0.2 ms). */
  static fromTransferable(data) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(data.positions, 3));
    g.setAttribute('uv', new THREE.BufferAttribute(data.uvs, 2));
    g.setAttribute('color', new THREE.BufferAttribute(data.colors, 3));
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
