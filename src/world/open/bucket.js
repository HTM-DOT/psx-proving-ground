import * as THREE from 'three';

/** Height of near (LOD0) road ribbons above the terrain; anything drawn on a road sits above it. */
export const ROAD_LIFT = 0.06;

/** Accumulates quads/triangles for one material; winding is fixed from a wanted facing. */
export class Bucket {
  constructor() { this.p = []; this.uv = []; this.c = []; this.i = []; }
  v(x, y, z, u, w, col) {
    this.p.push(x, y, z); this.uv.push(u, w); this.c.push(col[0], col[1], col[2]);
    return this.p.length / 3 - 1;
  }
  /** Quad a-b-c-d (any winding) made to face along (fx, fy, fz). */
  quad(a, b, c, d, fx, fy, fz) {
    const P = this.p;
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * fx + ny * fy + nz * fz >= 0) this.i.push(a, b, c, a, c, d);
    else this.i.push(a, c, b, a, d, c);
  }
  tri(a, b, c, fx, fy, fz) {
    const P = this.p;
    const ux = P[b * 3] - P[a * 3], uy = P[b * 3 + 1] - P[a * 3 + 1], uz = P[b * 3 + 2] - P[a * 3 + 2];
    const vx = P[c * 3] - P[a * 3], vy = P[c * 3 + 1] - P[a * 3 + 1], vz = P[c * 3 + 2] - P[a * 3 + 2];
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    if (nx * fx + ny * fy + nz * fz >= 0) this.i.push(a, b, c); else this.i.push(a, c, b);
  }
  /** Oriented box; yaw follows lots.js (local x = (cos, sin) in the XZ plane). */
  box(x, z, y0, y1, hx, hz, yaw, col, uvScale = 0) {
    const c = Math.cos(yaw), s = Math.sin(yaw);
    const corners = [[1, 1], [1, -1], [-1, -1], [-1, 1]].map(([u, v]) => [x + c * u * hx - s * v * hz, z + s * u * hx + c * v * hz]);
    for (let k = 0; k < 4; k++) {
      const [ax, az] = corners[k], [bx, bz] = corners[(k + 1) % 4];
      const len = Math.hypot(bx - ax, bz - az);
      const ur = uvScale ? len / uvScale : 1, vr = uvScale ? (y1 - y0) / uvScale : 1;
      const a = this.v(ax, y0, az, 0, 0, col), b = this.v(bx, y0, bz, ur, 0, col);
      const cc = this.v(bx, y1, bz, ur, vr, col), d = this.v(ax, y1, az, 0, vr, col);
      this.quad(a, b, cc, d, (ax + bx) / 2 - x, 0, (az + bz) / 2 - z);
    }
    const t = corners.map(([px, pz]) => this.v(px, y1, pz, (px - x) / 8, (pz - z) / 8, col));
    this.quad(t[0], t[1], t[2], t[3], 0, 1, 0);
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
    const top = this.v(x, y + ry, z, 0.5, 1, col.map((c) => c * 1.12));
    const bot = this.v(x, y - ry * 0.7, z, 0.5, 0, col.map((c) => c * 0.8));
    for (let k = 0; k < n; k++) {
      const a = ((k + 0.5) / n) * Math.PI * 2, fx = Math.cos(a), fz = Math.sin(a);
      this.tri(ring[k], ring[(k + 1) % n], top, fx, 0.7, fz);
      this.tri(ring[k], ring[(k + 1) % n], bot, fx, -0.7, fz);
    }
  }
  empty() { return this.i.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeVertexNormals();
    return g;
  }
}
