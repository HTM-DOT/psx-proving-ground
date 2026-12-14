import * as THREE from 'three';
import { Bucket, ROAD_LIFT } from './bucket.js';
import { streetscape, edgePoint, CURB, SHOP_TYPES } from './streetscape.js';
import { propGeometry, parkedCarGeometry, PROP_BASE } from './street_kit.js';
import { STOREFRONT_SLOTS } from './materials.js';
import { hash2i } from './rng.js';

const hash01 = (x, z) => hash2i(Math.round(x * 10), Math.round(z * 10), 0x5f0e) / 4294967296;

// Street level meshes for one chunk: sidewalks and curbs, zebra crossings, shop fronts and
// doors, street furniture and parked cars. LOD1 keeps only the trees.

const SIZE = 256;
const SLAB = 1.5; // sidewalk texture repeat (m)
const inChunk = (x, z, cx, cz) => Math.floor(x / SIZE) === cx && Math.floor(z / SIZE) === cz;
const WHITE = [1, 1, 1];
const PARK_COLORS = [0x8a2a22, 0x2a4f8a, 0xc8c4b8, 0x26282c, 0x3a6a42, 0xb8902e, 0x7a7f86, 0x5a2a4e, 0x9a6a3a, 0x40586a];
const GREENS = [new THREE.Color(1, 1, 1), new THREE.Color(0.85, 0.95, 0.8), new THREE.Color(1.1, 1.05, 0.8)];

function buildSidewalks(region, cx, cz, mats, group) {
  const L = streetscape(region).layout, H = region.ground.sampleHeight;
  const B = new Bucket(), paint = new Bucket();
  const top = [0.64, 0.63, 0.6], curbCol = [0.6, 0.59, 0.57], lip = [0.5, 0.49, 0.47];
  for (const I of L.info.values()) {
    const p = I.e.pts;
    for (let i = 1; i < p.length; i++) {
      if (!inChunk((p[i - 1].x + p[i].x) / 2, (p[i - 1].z + p[i].z) / 2, cx, cz)) continue;
      const segA = I.cum[i - 1], segB = I.cum[i];
      for (const s of [1, -1]) {
        const lo = I.trim.a[s], hi = I.len - I.trim.b[s];
        const a0 = Math.max(segA, lo), a1 = Math.min(segB, hi);
        if (a1 - a0 < 0.05) continue;
        const rows = Math.max(1, Math.ceil((a1 - a0) / 6));
        let prev = null;
        const fRoad = (q) => [s * q.tz, 0, -s * q.tx], fOut = (q) => [-s * q.tz, 0, s * q.tx];
        for (let r = 0; r <= rows; r++) {
          const a = a0 + ((a1 - a0) * r) / rows;
          const qi = edgePoint(I, a, s * I.hw), qo = edgePoint(I, a, s * (I.hw + I.sw));
          const yi = H(qi.x, qi.z) + ROAD_LIFT, yo = H(qo.x, qo.z) + ROAD_LIFT;
          const v = a / SLAB;
          const row = {
            q: qi,
            ti: B.v(qi.x, yi + CURB, qi.z, 0, v, top), to: B.v(qo.x, yo + CURB, qo.z, I.sw / SLAB, v, top),
            ci: B.v(qi.x, yi + CURB, qi.z, v, 0.1, curbCol), cb: B.v(qi.x, yi - 0.03, qi.z, v, 0, mulc(curbCol, 0.8)),
            oi: B.v(qo.x, yo + CURB, qo.z, v, 0.25, lip), ob: B.v(qo.x, yo - 0.4, qo.z, v, 0, lip),
          };
          if (prev) {
            B.quad(prev.ti, prev.to, row.to, row.ti, 0, 1, 0);
            const fr = fRoad(row.q), fo = fOut(row.q);
            B.quad(prev.cb, row.cb, row.ci, prev.ci, fr[0], 0, fr[2]);
            B.quad(prev.ob, row.ob, row.oi, prev.oi, fo[0], 0, fo[2]);
          }
          // end caps where the sidewalk stops at a crossing
          if ((r === 0 && Math.abs(a - lo) < 1e-6) || (r === rows && Math.abs(a - hi) < 1e-6)) {
            const dir = r === 0 ? -1 : 1;
            const c0 = B.v(qi.x, yi + CURB, qi.z, 0, 0.1, curbCol), c1 = B.v(qo.x, yo + CURB, qo.z, I.sw / SLAB, 0.1, curbCol);
            const c2 = B.v(qo.x, yo - 0.03, qo.z, I.sw / SLAB, 0, curbCol), c3 = B.v(qi.x, yi - 0.03, qi.z, 0, 0, curbCol);
            B.quad(c0, c1, c2, c3, row.q.tx * dir, 0, row.q.tz * dir);
          }
          prev = row;
        }
      }
    }
    // zebra crossings over this edge at its junction ends
    for (const end of ['a', 'b']) {
      if (!I.cross[end]) continue;
      const n = region.roads.nodes[end === 'a' ? I.e.a : I.e.b];
      if (!inChunk(n.x, n.z, cx, cz)) continue;
      const ca = end === 'a' ? I.crossAt.a : I.len - I.crossAt.b;
      for (let lat = -I.hw + 0.5; lat <= I.hw - 0.75; lat += 1.05) {
        const pts = [[ca - 1.5, lat], [ca + 1.5, lat], [ca + 1.5, lat + 0.55], [ca - 1.5, lat + 0.55]].map(([a, l]) => {
          const q = edgePoint(I, a, l);
          return [q.x, H(q.x, q.z) + ROAD_LIFT + 0.04, q.z];
        });
        const k = 0.9 + 0.1 * Math.sin(lat * 7 + ca);
        paint.face(pts[0], pts[1], pts[2], pts[3], [0, 1, 0], [k, k, k], 2, 0.4);
      }
    }
  }
  if (!B.empty()) { const m = new THREE.Mesh(B.geometry(), mats.sidewalk); m.name = 'sidewalks'; m.receiveShadow = true; group.add(m); }
  if (!paint.empty()) { const m = new THREE.Mesh(paint.geometry(), mats.paint); m.name = 'crossings'; m.receiveShadow = true; group.add(m); }
}
function mulc(c, k) { return [c[0] * k, c[1] * k, c[2] * k]; }

/** Ground floors: shop windows, doors, awnings and name boards; porches on houses. */
function buildFronts(region, cx, cz, mats, group) {
  const S = streetscape(region), H = region.ground.sampleHeight;
  const doors = S.chunk(cx, cz).doors;
  if (!doors.length) return;
  const store = new Bucket(), dShop = new Bucket(), dHouse = new Bucket(), dLobby = new Bucket(), dGarage = new Bucket(), awn = new Bucket(), trim = new Bucket(), walk = new Bucket(), lamps = new Bucket();
  const signs = [];
  for (const d of doors) {
    const b = d.building;
    const c = Math.cos(b.yaw), s = Math.sin(b.yaw);
    const nx = d.nx, nz = d.nz;
    const fx = b.x + nx * b.hz, fz = b.z + nz * b.hz; // centre of the front face
    const at = (u, out, y) => [fx + c * u + nx * out, y, fz + s * u + nz * out];
    const F = [nx, 0, nz];
    const house = b.kind === 'house';
    const noCurb = house || d.use === 'station' || d.use === 'barn' || d.use === 'garage' || d.edge == null;
    const gy = house ? H(b.x, b.z) : H(d.x + nx * 0.6, d.z + nz * 0.6) + (noCurb ? 0 : ROAD_LIFT + CURB);
    if (d.use === 'shop') {
      const T = SHOP_TYPES[d.shop.type];
      const w = b.hx - 0.3;
      { // window bays from this shop type's row of the storefront atlas (two bays per 4.8 m)
        const slot = Math.max(0, STOREFRONT_SLOTS.indexOf(d.shop.type)), v0 = 1 - (slot + 1) / 16 + 0.0005, v1 = 1 - slot / 16 - 0.0005;
        const ur = Math.max(1, Math.round((2 * w) / 2.4)) / 2, p0 = at(-w, 0.04, gy - 0.3), p1 = at(w, 0.04, gy - 0.3), p2 = at(w, 0.04, gy + 3.4), p3 = at(-w, 0.04, gy + 3.4);
        const u0 = hash01(b.x, b.z) < 0.5 ? 0 : 0.5; // start on either bay so neighbours differ
        store.quad(store.v(p0[0], p0[1], p0[2], u0, v0, WHITE), store.v(p1[0], p1[1], p1[2], u0 + ur, v0, WHITE), store.v(p2[0], p2[1], p2[2], u0 + ur, v1, WHITE), store.v(p3[0], p3[1], p3[2], u0, v1, WHITE), nx, 0, nz);
      }
      for (const sg of [-1, 1]) trim.box(fx + c * sg * (b.hx - 0.12) + nx * 0.1, fz + s * sg * (b.hx - 0.12) + nz * 0.1, gy - 0.3, gy + 4.3, 0.15, 0.12, b.yaw, [0.42, 0.38, 0.34], 0.5);
      trim.box(fx + nx * 0.1, fz + nz * 0.1, gy + 3.4, gy + 3.5, b.hx, 0.14, b.yaw, [0.36, 0.33, 0.3], 0.5);
      dShop.face(at(d.u - 0.9, 0.08, gy), at(d.u + 0.9, 0.08, gy), at(d.u + 0.9, 0.08, gy + 2.5), at(d.u - 0.9, 0.08, gy + 2.5), F, WHITE);
      // name board (its letters come from a per-chunk sign sheet, >= 0.04 m proud of backing box)
      signs.push({ d, quad: [at(-w + 0.3, 0.23, gy + 3.55), at(w - 0.3, 0.23, gy + 3.55), at(w - 0.3, 0.23, gy + 4.2), at(-w + 0.3, 0.23, gy + 4.2)], F, T });
      trim.box(fx + nx * 0.13, fz + nz * 0.13, gy + 3.5, gy + 4.25, w - 0.2, 0.06, b.yaw, [0.2, 0.2, 0.2]);
      const k = (Math.sin(b.x * 3.1 + b.z * 1.7) + 1) / 2;
      if (k < 0.72) { // striped awning over the windows
        const aw = Math.min(w - 0.2, 3.2 + k * 6), au = Math.max(-w + aw, Math.min(w - aw, d.u * 0.6));
        const col = T.awning[0];
        awn.face(at(au - aw, 0.05, gy + 3.15), at(au + aw, 0.05, gy + 3.15), at(au + aw, 1.5, gy + 2.6), at(au - aw, 1.5, gy + 2.6), [nx, 1.5, nz], col, (2 * aw) / 1.2, 1);
        awn.face(at(au - aw, 1.5, gy + 2.6), at(au + aw, 1.5, gy + 2.6), at(au + aw, 1.5, gy + 2.3), at(au - aw, 1.5, gy + 2.3), F, col, (2 * aw) / 1.2, 0.25);
        for (const sg of [-1, 1]) awn.face(at(au + sg * aw, 0.05, gy + 3.15), at(au + sg * aw, 1.5, gy + 2.6), at(au + sg * aw, 1.5, gy + 2.3), at(au + sg * aw, 0.05, gy + 2.6), [c * sg, 0, s * sg], col, 0.5, 0.5);
      }
    } else if (house) {
      const fy = gy + 0.35; // the house stands on a 35 cm foundation: a porch deck and two steps up to the door
      const porchGround = Math.min(gy, H(fx + nx * 0.75, fz + nz * 0.75), H(fx + nx * 1.75, fz + nz * 1.75));
      dHouse.face(at(-0.5, 0.09, fy), at(0.5, 0.09, fy), at(0.5, 0.09, fy + 2.1), at(-0.5, 0.09, fy + 2.1), F, WHITE);
      trim.box(fx + nx * 0.75, fz + nz * 0.75, porchGround - 0.3, fy, 1.3, 0.75, b.yaw, [0.66, 0.64, 0.6], 0.5); // porch deck
      trim.box(fx + nx * 1.75, fz + nz * 1.75, porchGround - 0.3, gy + 0.17, 0.7, 0.25, b.yaw, [0.62, 0.6, 0.56], 0.5); // step
      trim.box(fx + nx * 0.8, fz + nz * 0.8, fy + 2.4, fy + 2.5, 1.45, 0.85, b.yaw, [0.85, 0.83, 0.78], 0.5); // porch roof
      for (const sg of [-1, 1]) trim.box(fx + c * sg * 1.25 + nx * 1.45, fz + s * sg * 1.25 + nz * 1.45, fy, fy + 2.4, 0.06, 0.06, b.yaw, [0.94, 0.94, 0.9]);
      lamps.box(fx + c * 0.75 + nx * 0.12, fz + s * 0.75 + nz * 0.12, fy + 1.8, fy + 2.0, 0.06, 0.06, b.yaw, [1.5, 1.35, 0.9]);
      // a path across the yard to the sidewalk
      const L = S.layout.info.get(d.edge);
      const reach = L ? d.lat - (L.hw + L.sw) : 4;
      if (reach > 0.5) {
        const p0 = at(-0.55, 1.95, 0), p1 = at(0.55, 1.95, 0), p2 = at(0.55, reach + 0.1, 0), p3 = at(-0.55, reach + 0.1, 0);
        for (const q of [p0, p1, p2, p3]) q[1] = H(q[0], q[2]) + 0.05;
        walk.face(p0, p1, p2, p3, [0, 1, 0], [0.6, 0.58, 0.55], 0.7, reach / SLAB);
      }
    } else if (d.use === 'garage') {
      // garage roll-up door is already built by chunk_mesh.js
    } else if (d.use === 'station') {
      dShop.face(at(-0.9, 0.08, gy), at(0.9, 0.08, gy), at(0.9, 0.08, gy + 2.5), at(-0.9, 0.08, gy + 2.5), F, WHITE);
      trim.box(fx + nx * 0.6, fz + nz * 0.6, gy + 2.75, gy + 2.9, 1.5, 0.6, b.yaw, [0.85, 0.25, 0.2], 0.5);
      lamps.box(fx + nx * 0.6, fz + nz * 0.6, gy + 2.7, gy + 2.75, 0.5, 0.25, b.yaw, [1.4, 1.35, 1.1]);
    } else if (d.use === 'warehouse' || d.use === 'barn') {
      dGarage.face(at(-1.1, 0.08, gy), at(1.1, 0.08, gy), at(1.1, 0.08, gy + 2.6), at(-1.1, 0.08, gy + 2.6), F, WHITE);
      trim.box(fx + nx * 0.2, fz + nz * 0.2, gy + 2.65, gy + 2.8, 1.25, 0.22, b.yaw, d.use === 'barn' ? [0.42, 0.26, 0.16] : [0.32, 0.34, 0.36], 0.5);
    } else { // apartment or office lobby: double doors under a canopy
      dLobby.face(at(-0.9, 0.06, gy), at(0.9, 0.06, gy), at(0.9, 0.06, gy + 2.6), at(-0.9, 0.06, gy + 2.6), F, WHITE);
      trim.box(fx + nx * 0.8, fz + nz * 0.8, gy + 2.85, gy + 3.0, 1.6, 0.8, b.yaw, [0.3, 0.3, 0.32], 0.5);
      for (const sg of [-1, 1]) trim.box(fx + c * sg * 1.05 + nx * 0.1, fz + s * sg * 1.05 + nz * 0.1, gy - 0.3, gy + 2.85, 0.15, 0.1, b.yaw, [0.55, 0.52, 0.48], 0.5);
      lamps.box(fx + nx * 0.8, fz + nz * 0.8, gy + 2.8, gy + 2.85, 0.5, 0.3, b.yaw, [1.4, 1.3, 1.0]);
    }
  }
  const add = (B, mat, name) => {
    if (!B.empty()) {
      const m = new THREE.Mesh(B.geometry(), mat);
      m.name = name;
      m.castShadow = (name === 'awnings' || name === 'front-trim');
      m.receiveShadow = true;
      group.add(m);
    }
  };
  add(store, mats.storefront, 'storefronts'); add(dShop, mats.doorShop, 'shop-doors'); add(dHouse, mats.doorHouse, 'house-doors');
  add(dLobby, mats.doorLobby, 'lobby-doors'); add(dGarage, mats.doorGarage || mats.doorLobby, 'service-doors'); add(awn, mats.awning, 'awnings'); add(trim, mats.street, 'front-trim');
  add(walk, mats.sidewalk, 'garden-paths'); add(lamps, mats.lamp, 'porch-lights');
  // one sign sheet per chunk: each board samples its own 16 px row
  if (signs.length && typeof document !== 'undefined') {
    const cv = document.createElement('canvas');
    const rows = Math.min(signs.length, 128);
    let hPow2 = 16; while (hPow2 < rows * 16) hPow2 <<= 1;
    cv.width = 128; cv.height = hPow2;
    const g = cv.getContext('2d');
    if (g) {
      const sb = new Bucket();
      signs.slice(0, rows).forEach((sg, r) => {
        const [bg, fg] = sg.T.sign;
        g.fillStyle = bg; g.fillRect(0, r * 16, 128, 16);
        g.fillStyle = fg; g.fillRect(0, r * 16, 128, 1); g.fillRect(0, r * 16 + 15, 128, 1);
        g.font = 'bold ' + (sg.d.shop.name.length > 14 ? 9 : 11) + 'px monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(sg.d.shop.name, 64, r * 16 + 8.5);
        const v0 = 1 - (r * 16 + 15.5) / cv.height, v1 = 1 - (r * 16 + 0.5) / cv.height;
        const [p0, p1, p2, p3] = sg.quad;
        // letters run left to right for someone facing the board: flip when the front is local -z
        const by = sg.d.building.yaw, back = sg.F[0] * -Math.sin(by) + sg.F[2] * Math.cos(by) < 0;
        const uL = back ? 1 : 0, uR = 1 - uL;
        const a = sb.v(p0[0], p0[1], p0[2], uL, v0, WHITE), b2 = sb.v(p1[0], p1[1], p1[2], uR, v0, WHITE);
        const c2 = sb.v(p2[0], p2[1], p2[2], uR, v1, WHITE), d2 = sb.v(p3[0], p3[1], p3[2], uL, v1, WHITE);
        sb.quad(a, b2, c2, d2, sg.F[0], 0, sg.F[2]);
      });
      const t = new THREE.CanvasTexture(cv);
      t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
      const p = mats.makeLocal ? mats.makeLocal({ map: t, emissive: 0x202020 }) : new THREE.MeshLambertMaterial({ map: t });
      const m = new THREE.Mesh(sb.geometry(), p);
      m.name = 'shop-signs';
      m.userData.ownMaterial = true;
      group.add(m);
    }
  }
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _c = new THREE.Color(), _v = new THREE.Vector3();

/** Bakes many placed copies of small shared geometries into one mesh: one draw call a chunk. */
class Merge {
  constructor() { this.p = []; this.uv = []; this.c = []; this.i = []; }
  add(geo, m, col) {
    const P = geo.attributes.position, U = geo.attributes.uv, C = geo.attributes.color, I = geo.index;
    const base = this.p.length / 3;
    for (let k = 0; k < P.count; k++) {
      _v.set(P.getX(k), P.getY(k), P.getZ(k)).applyMatrix4(m);
      this.p.push(_v.x, _v.y, _v.z);
      this.uv.push(U ? U.getX(k) : 0, U ? U.getY(k) : 0);
      this.c.push((C ? C.getX(k) : 1) * col.r, (C ? C.getY(k) : 1) * col.g, (C ? C.getZ(k) : 1) * col.b);
    }
    if (I) for (let k = 0; k < I.count; k++) this.i.push(base + I.getX(k));
    else for (let k = 0; k < P.count; k++) this.i.push(base + k);
  }
  empty() { return this.i.length === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 3));
    g.setIndex(this.i);
    g.computeVertexNormals();
    g.computeBoundingSphere();
    return g;
  }
}

let _lod1TreeGeo = null;
function lod1TreeGeometry() {
  if (_lod1TreeGeo) return _lod1TreeGeo;
  const b = new Bucket();
  const lo = [0.28, 0.44, 0.2], hi = [0.36, 0.56, 0.26];
  // 2 crossed quads (4 tris total) matching street tree height (~5.8 m)
  for (const yaw of [0, Math.PI / 2]) {
    const c = Math.cos(yaw) * 1.65, s = Math.sin(yaw) * 1.65;
    const a = b.v(-c, 1.0, -s, 0, 0, lo), d = b.v(c, 1.0, s, 1, 0, lo);
    const e = b.v(c * 0.35, 5.8, s * 0.35, 1, 1, hi), f = b.v(-c * 0.35, 5.8, -s * 0.35, 0, 1, hi);
    b.quad(a, d, e, f, -s, 0, c);
  }
  _lod1TreeGeo = b.geometry();
  _lod1TreeGeo.userData.shared = true;
  return _lod1TreeGeo;
}

function buildProps(region, cx, cz, lod, mats, group) {
  const S = streetscape(region), H = region.ground.sampleHeight;
  const ch = S.chunk(cx, cz);
  const M = new Merge();
  const ML = new Merge();
  const lod1Geo = lod === 1 ? lod1TreeGeometry() : null;
  for (const p of ch.props) {
    const tree = p.kind === 'tree' || p.kind === 'lawnTree';
    if (lod === 1 && !tree) continue;
    const kind = p.kind === 'mailbox' && p.post ? 'mailboxPost' : p.kind;
    const base = PROP_BASE[kind] || 'sidewalk';
    const g = H(p.x, p.z);
    const y = base === 'ground' ? g - 0.05 : base === 'road' ? g + ROAD_LIFT + 0.01 : base === 'wall' ? g + ROAD_LIFT + CURB + p.y : g + ROAD_LIFT + CURB;
    _q.setFromAxisAngle(_up, -(p.yaw || 0));
    const sc = tree ? p.s || 1 : 1;
    _m.compose(_p.set(p.x, y, p.z), _q, _s.set(sc, sc, sc));
    const target = (kind === 'streetlight') ? ML : M;
    const geo = lod === 1 ? lod1Geo : propGeometry(kind, p.v || 0);
    target.add(geo, _m, tree ? GREENS[p.g || 0] : GREENS[0]);
  }
  if (lod === 0) {
    for (const c of ch.parked) {
      const [gPaint, gTrim] = parkedCarGeometry(c.shape);
      _q.setFromAxisAngle(_up, c.yaw);
      _m.compose(_p.set(c.x, H(c.x, c.z) + ROAD_LIFT, c.z), _q, _s.set(1, 1, 1));
      M.add(gPaint, _m, _c.setHex(PARK_COLORS[c.color % PARK_COLORS.length]));
      M.add(gTrim, _m, GREENS[0]);
    }
  }
  if (!M.empty()) {
    const m = new THREE.Mesh(M.geometry(), lod === 1 && mats.foliage ? mats.foliage : mats.street);
    m.name = lod === 0 ? 'street-props' : 'street-trees';
    if (lod === 0) { m.castShadow = true; m.receiveShadow = true; }
    group.add(m);
  }
  if (!ML.empty()) {
    const m = new THREE.Mesh(ML.geometry(), mats.lamp || mats.street);
    m.name = 'street-lamps';
    if (lod === 0) { m.castShadow = true; m.receiveShadow = true; }
    group.add(m);
  }
}

/** Everything at street level for one chunk. */
export function buildStreetLevel(region, cx, cz, lod, mats, group) {
  if (!mats.sidewalk) return; // materials from an older build of the map
  if (lod === 0) {
    buildSidewalks(region, cx, cz, mats, group);
    buildFronts(region, cx, cz, mats, group);
  }
  // buildProps keeps urban trees in LOD1 while skipping small street furniture
  buildProps(region, cx, cz, lod, mats, group);
}
