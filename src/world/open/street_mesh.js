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
const SLAB = 3.0; // sidewalk 2x2 slab texture repeat (m)
const inChunk = (x, z, cx, cz) => Math.floor(x / SIZE) === cx && Math.floor(z / SIZE) === cz;
const WHITE = [1, 1, 1];
const PARK_COLORS = [0x8a2a22, 0x2a4f8a, 0xc8c4b8, 0x26282c, 0x3a6a42, 0xb8902e, 0x7a7f86, 0x5a2a4e, 0x9a6a3a, 0x40586a];
const GREENS = [new THREE.Color(1, 1, 1), new THREE.Color(0.85, 0.95, 0.8), new THREE.Color(1.1, 1.05, 0.8)];

function getSidewalksByChunk(L, nodes) {
  if (L._byChunk) return L._byChunk;
  const byChunk = new Map();
  for (const I of L.info.values()) {
    const seen = new Set();
    const p = I.e.pts;
    for (let i = 1; i < p.length; i++) {
      const ck = Math.floor((p[i - 1].x + p[i].x) * 0.5 / SIZE) + ',' + Math.floor((p[i - 1].z + p[i].z) * 0.5 / SIZE);
      if (!seen.has(ck)) {
        seen.add(ck);
        let arr = byChunk.get(ck);
        if (!arr) { arr = []; byChunk.set(ck, arr); }
        arr.push(I);
      }
    }
    for (const end of ['a', 'b']) {
      if (!I.cross[end]) continue;
      const n = nodes[end === 'a' ? I.e.a : I.e.b];
      if (!n) continue;
      const ck = Math.floor(n.x / SIZE) + ',' + Math.floor(n.z / SIZE);
      if (!seen.has(ck)) {
        seen.add(ck);
        let arr = byChunk.get(ck);
        if (!arr) { arr = []; byChunk.set(ck, arr); }
        arr.push(I);
      }
    }
  }
  L._byChunk = byChunk;
  return byChunk;
}

function buildSidewalks(region, cx, cz, mats, group) {
  const L = streetscape(region).layout, H = region.ground.sampleHeight;
  const list = getSidewalksByChunk(L, region.roads.nodes).get(cx + ',' + cz);
  if (!list) return;
  const B = new Bucket(), paint = new Bucket();
  const top = [0.64, 0.63, 0.6], curbCol = [0.6, 0.59, 0.57], lip = [0.5, 0.49, 0.47];
  for (let li = 0; li < list.length; li++) {
    const I = list[li];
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
  // Corner quadrants at every junction node in this chunk so all 4 corners have solid sidewalk concrete
  if (!L._nodesByChunk) {
    const nbc = new Map();
    for (const [id, edgeList] of L.atNode) {
      if (!edgeList || edgeList.length < 2) continue;
      const n = region.roads.nodes[id];
      if (!n) continue;
      const ck = Math.floor(n.x / SIZE) + ',' + Math.floor(n.z / SIZE);
      let arr = nbc.get(ck);
      if (!arr) { arr = []; nbc.set(ck, arr); }
      arr.push({ id, n, edgeList });
    }
    L._nodesByChunk = nbc;
  }
  const jNodes = L._nodesByChunk.get(cx + ',' + cz);
  if (jNodes) {
    const intersect2D = (ox1, oz1, dx1, dz1, ox2, oz2, dx2, dz2) => {
      const det = dx1 * dz2 - dz1 * dx2;
      if (Math.abs(det) < 1e-4) return null;
      const t = ((ox2 - ox1) * dz2 - (oz2 - oz1) * dx2) / det;
      return { x: ox1 + dx1 * t, z: oz1 + dz1 * t, t };
    };
    for (let ni = 0; ni < jNodes.length; ni++) {
      const { id, n, edgeList } = jNodes[ni];
      const dirs = [];
      for (let k = 0; k < edgeList.length; k++) {
        const e = edgeList[k];
        const [dx, dz] = L.outDir(e, id);
        dirs.push({ e, dx, dz, ang: Math.atan2(dz, dx) });
      }
      dirs.sort((a, b) => a.ang - b.ang);
      for (let k = 0; k < dirs.length; k++) {
        const d1 = dirs[k], d2 = dirs[(k + 1) % dirs.length];
        let dAng = d2.ang - d1.ang;
        if (dAng <= 0) dAng += Math.PI * 2;
        if (dAng < 0.22 || dAng > Math.PI - 0.15) continue;
        const I1 = L.info.get(d1.e.id), I2 = L.info.get(d2.e.id);
        if (!I1 || !I2) continue;
        const end1 = d1.e.a === id ? 'a' : 'b';
        const end2 = d2.e.a === id ? 'a' : 'b';
        const t1x = end1 === 'a' ? d1.dx : -d1.dx, t1z = end1 === 'a' ? d1.dz : -d1.dz;
        const t2x = end2 === 'a' ? d2.dx : -d2.dx, t2z = end2 === 'a' ? d2.dz : -d2.dz;
        const s1 = (d2.dx * (-t1z) + d2.dz * t1x) >= 0 ? 1 : -1;
        const s2 = (d1.dx * (-t2z) + d1.dz * t2x) >= 0 ? 1 : -1;
        const n1x = -t1z * s1, n1z = t1x * s1;
        const n2x = -t2z * s2, n2z = t2x * s2;

        const pIn = intersect2D(
          n.x + n1x * I1.hw, n.z + n1z * I1.hw, d1.dx, d1.dz,
          n.x + n2x * I2.hw, n.z + n2z * I2.hw, d2.dx, d2.dz
        );
        const pOut = intersect2D(
          n.x + n1x * (I1.hw + I1.sw), n.z + n1z * (I1.hw + I1.sw), d1.dx, d1.dz,
          n.x + n2x * (I2.hw + I2.sw), n.z + n2z * (I2.hw + I2.sw), d2.dx, d2.dz
        );
        if (!pIn || !pOut) continue;
        if (Math.hypot(pIn.x - n.x, pIn.z - n.z) > 36 || Math.hypot(pOut.x - n.x, pOut.z - n.z) > 44) continue;

        const a1 = end1 === 'a' ? I1.trim.a[s1] : I1.len - I1.trim.b[s1];
        const a2 = end2 === 'a' ? I2.trim.a[s2] : I2.len - I2.trim.b[s2];
        const qi1 = edgePoint(I1, a1, s1 * I1.hw), qo1 = edgePoint(I1, a1, s1 * (I1.hw + I1.sw));
        const qi2 = edgePoint(I2, a2, s2 * I2.hw), qo2 = edgePoint(I2, a2, s2 * (I2.hw + I2.sw));

        const yOff = ROAD_LIFT + CURB - 0.002; // 2 mm below straight runs prevents any seam Z-fighting
        const yIn = H(pIn.x, pIn.z) + yOff, yOut = H(pOut.x, pOut.z) + yOff;
        const yi1 = H(qi1.x, qi1.z) + yOff, yo1 = H(qo1.x, qo1.z) + yOff;
        const yi2 = H(qi2.x, qi2.z) + yOff, yo2 = H(qo2.x, qo2.z) + yOff;

        const vIn = B.v(pIn.x, yIn, pIn.z, pIn.x / SLAB, pIn.z / SLAB, top);
        const vOut = B.v(pOut.x, yOut, pOut.z, pOut.x / SLAB, pOut.z / SLAB, top);
        const vi1 = B.v(qi1.x, yi1, qi1.z, qi1.x / SLAB, qi1.z / SLAB, top);
        const vo1 = B.v(qo1.x, yo1, qo1.z, qo1.x / SLAB, qo1.z / SLAB, top);
        const vi2 = B.v(qi2.x, yi2, qi2.z, qi2.x / SLAB, qi2.z / SLAB, top);
        const vo2 = B.v(qo2.x, yo2, qo2.z, qo2.x / SLAB, qo2.z / SLAB, top);

        B.quad(vi1, vo1, vOut, vIn, 0, 1, 0);
        B.quad(vIn, vOut, vo2, vi2, 0, 1, 0);

        // Curb skirt facing intersection along qi1 -> pIn -> qi2
        const addSkirt = (ax, ay, az, bx, by, bz, drop, col, fnx, fnz) => {
          if (Math.hypot(bx - ax, bz - az) < 0.05) return;
          const k0 = B.v(ax, ay, az, 0, 0.1, col);
          const k1 = B.v(bx, by, bz, 1, 0.1, col);
          const k2 = B.v(bx, by - drop, bz, 1, 0, mulc(col, 0.8));
          const k3 = B.v(ax, ay - drop, az, 0, 0, mulc(col, 0.8));
          B.quad(k0, k1, k2, k3, fnx, 0, fnz);
        };
        addSkirt(qi1.x, yi1, qi1.z, pIn.x, yIn, pIn.z, CURB + 0.04, curbCol, -n1x, -n1z);
        addSkirt(pIn.x, yIn, pIn.z, qi2.x, yi2, qi2.z, CURB + 0.04, curbCol, -n2x, -n2z);
        addSkirt(qo1.x, yo1, qo1.z, pOut.x, yOut, pOut.z, CURB + 0.42, lip, n1x, n1z);
        addSkirt(pOut.x, yOut, pOut.z, qo2.x, yo2, qo2.z, CURB + 0.42, lip, n2x, n2z);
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
      // Sample terrain across full storefront width so deep foundation skirt never floats on 10-12% slopes
      const pL = at(-w, 0.08, 0), pR = at(w, 0.08, 0), pC = at(0, 0.08, 0);
      const minSlopeG = Math.min(H(pL[0], pL[2]), H(pR[0], pR[2]), H(pC[0], pC[2])) + (noCurb ? 0 : ROAD_LIFT + CURB);
      const skirtY = Math.min(gy - 0.35, minSlopeG - 0.65);
      { // window bays from this shop type's row of the storefront atlas (two bays per 4.8 m)
        const slot = Math.max(0, STOREFRONT_SLOTS.indexOf(d.shop.type)), v0 = 1 - (slot + 1) / 16 + 0.002, v1 = 1 - slot / 16 - 0.002;
        const ur = Math.max(1, Math.round((2 * w) / 2.4)) / 2, p0 = at(-w, 0.04, gy - 0.3), p1 = at(w, 0.04, gy - 0.3), p2 = at(w, 0.04, gy + 3.4), p3 = at(-w, 0.04, gy + 3.4);
        const u0 = hash01(b.x, b.z) < 0.5 ? 0 : 0.5; // start on either bay so neighbours differ
        store.quad(store.v(p0[0], p0[1], p0[2], u0, v0, WHITE), store.v(p1[0], p1[1], p1[2], u0 + ur, v0, WHITE), store.v(p2[0], p2[1], p2[2], u0 + ur, v1, WHITE), store.v(p3[0], p3[1], p3[2], u0, v1, WHITE), nx, 0, nz);
      }
      // Deep masonry plinth below storefront kickplate to ground wide shops on sloped streets
      trim.box(fx + nx * 0.05, fz + nz * 0.05, skirtY, gy - 0.02, b.hx, 0.14, b.yaw, [0.34, 0.32, 0.30], 0.5);
      for (const sg of [-1, 1]) trim.box(fx + c * sg * (b.hx - 0.12) + nx * 0.1, fz + s * sg * (b.hx - 0.12) + nz * 0.1, skirtY, gy + 4.3, 0.15, 0.12, b.yaw, [0.42, 0.38, 0.34], 0.5);
      trim.box(fx + nx * 0.1, fz + nz * 0.1, gy + 3.4, gy + 3.5, b.hx, 0.14, b.yaw, [0.36, 0.33, 0.3], 0.5);
      dShop.face(at(d.u - 0.9, 0.08, gy), at(d.u + 0.9, 0.08, gy), at(d.u + 0.9, 0.08, gy + 2.5), at(d.u - 0.9, 0.08, gy + 2.5), F, WHITE);
      // Proportional name board: clamp width to readable aspect ratio (~4:1..8:1, never stretched 5.7x)
      const signH = 0.65;
      const signHW = Math.min(Math.max(0.9, w - 0.3), Math.max(1.4, (d.shop.name.length * 0.32 + 0.9) * 0.5));
      signs.push({ d, signW: signHW * 2, signH, quad: [at(-signHW, 0.23, gy + 3.55), at(signHW, 0.23, gy + 3.55), at(signHW, 0.23, gy + 3.55 + signH), at(-signHW, 0.23, gy + 3.55 + signH)], F, T });
      trim.box(fx + nx * 0.13, fz + nz * 0.13, gy + 3.5, gy + 4.25, signHW + 0.1, 0.06, b.yaw, [0.2, 0.2, 0.2]);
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
        p0[1] = H(p0[0], p0[2]) + 0.05;
        p1[1] = H(p1[0], p1[2]) + 0.05;
        p2[1] = H(p2[0], p2[2]) + ROAD_LIFT + CURB;
        p3[1] = H(p3[0], p3[2]) + ROAD_LIFT + CURB;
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
      for (const sg of [-1, 1]) { const px = fx + c * sg * 1.05 + nx * 0.1, pz = fz + s * sg * 1.05 + nz * 0.1; trim.box(px, pz, Math.min(gy - 0.35, H(px, pz) - 0.45), gy + 2.85, 0.15, 0.1, b.yaw, [0.55, 0.52, 0.48], 0.5); }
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
  // Proportional 256x32 sign cells paginated across sheets (no 128-sign cap, 1:1 texel aspect, polygonOffset)
  if (signs.length && typeof document !== 'undefined') {
    const CELL_W = 256, CELL_H = 32, MAX_ROWS = 64, COLS = 2, PER_SHEET = MAX_ROWS * COLS;
    for (let offset = 0; offset < signs.length; offset += PER_SHEET) {
      const batch = signs.slice(offset, offset + PER_SHEET);
      const useCols = batch.length > MAX_ROWS ? COLS : 1;
      const rows = Math.ceil(batch.length / useCols);
      let hPow2 = CELL_H; while (hPow2 < rows * CELL_H) hPow2 <<= 1;
      const cv = document.createElement('canvas');
      cv.width = CELL_W * useCols; cv.height = hPow2;
      const g = cv.getContext('2d');
      if (!g) continue;
      const sb = new Bucket();
      batch.forEach((sg, idx) => {
        const col = idx % useCols, r = Math.floor(idx / useCols);
        const ox = col * CELL_W, oy = r * CELL_H;
        const [bg, fg] = sg.T.sign;
        const aspect = Math.max(2.0, Math.min(8.0, (sg.signW || 4.0) / (sg.signH || 0.65)));
        const drawW = Math.min(CELL_W, Math.round(aspect * CELL_H));
        const padX = Math.floor((CELL_W - drawW) * 0.5);
        g.fillStyle = bg; g.fillRect(ox, oy, CELL_W, CELL_H);
        g.fillStyle = fg; g.fillRect(ox + padX, oy + 1, drawW, 2); g.fillRect(ox + padX, oy + CELL_H - 3, drawW, 2);
        const fontSize = Math.max(12, Math.min(20, Math.floor((drawW - 14) / Math.max(6, sg.d.shop.name.length) * 1.55)));
        g.font = 'bold ' + fontSize + 'px monospace';
        g.textAlign = 'center'; g.textBaseline = 'middle';
        g.fillText(sg.d.shop.name, ox + CELL_W * 0.5, oy + CELL_H * 0.5 + 1, drawW - 12);

        const uMin = (ox + padX + 0.5) / cv.width;
        const uMax = (ox + padX + drawW - 0.5) / cv.width;
        const v0 = 1 - (oy + CELL_H - 0.5) / cv.height;
        const v1 = 1 - (oy + 0.5) / cv.height;
        const [p0, p1, p2, p3] = sg.quad;
        const by = sg.d.building.yaw, back = sg.F[0] * -Math.sin(by) + sg.F[2] * Math.cos(by) < 0;
        const uL = back ? uMax : uMin, uR = back ? uMin : uMax;
        const a = sb.v(p0[0], p0[1], p0[2], uL, v0, WHITE), b2 = sb.v(p1[0], p1[1], p1[2], uR, v0, WHITE);
        const c2 = sb.v(p2[0], p2[1], p2[2], uR, v1, WHITE), d2 = sb.v(p3[0], p3[1], p3[2], uL, v1, WHITE);
        sb.quad(a, b2, c2, d2, sg.F[0], 0, sg.F[2]);
      });
      const t = new THREE.CanvasTexture(cv);
      t.magFilter = THREE.NearestFilter; t.minFilter = THREE.NearestFilter; t.generateMipmaps = false;
      t.userData = { disposable: true };
      const signOpts = { map: t, emissive: 0x202020, polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 };
      const p = mats.makeLocal ? mats.makeLocal(signOpts) : new THREE.MeshLambertMaterial(signOpts);
      const m = new THREE.Mesh(sb.geometry(), p);
      m.name = offset === 0 ? 'shop-signs' : ('shop-signs-' + (offset / PER_SHEET));
      m.userData.ownMaterial = true;
      group.add(m);
    }
  }
}

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _qTilt = new THREE.Quaternion(), _s = new THREE.Vector3(), _p = new THREE.Vector3(), _up = new THREE.Vector3(0, 1, 0), _sn = new THREE.Vector3(), _c = new THREE.Color(), _v = new THREE.Vector3();
const SLOPE_PROPS = new Set(['picket', 'hedge', 'lowWall', 'shelter', 'bench', 'flowerbed', 'bikeRack', 'shed']);
function alignToSlope(H, x, z, yaw, d, outQ) {
  const hL = H(x - d, z), hR = H(x + d, z), hD = H(x, z - d), hU = H(x, z + d);
  _sn.set(hL - hR, 2 * d, hD - hU).normalize();
  _qTilt.setFromUnitVectors(_up, _sn);
  outQ.setFromAxisAngle(_up, yaw);
  outQ.premultiply(_qTilt);
}

/** Bakes many placed copies of small shared geometries into one mesh: one draw call a chunk. */
class Merge {
  constructor(vCap = 256, iCap = 512) {
    this.vCap = vCap;
    this.iCap = iCap;
    this.vCount = 0;
    this.iCount = 0;
    this.p = new Float32Array(vCap * 3);
    this.uv = new Float32Array(vCap * 2);
    this.c = new Float32Array(vCap * 3);
    this.i = new Uint32Array(iCap);
  }
  _growV(need) {
    if (need <= this.vCap) return;
    let cap = this.vCap;
    while (cap < need) cap <<= 1;
    const np = new Float32Array(cap * 3); np.set(this.p.subarray(0, this.vCount * 3)); this.p = np;
    const nu = new Float32Array(cap * 2); nu.set(this.uv.subarray(0, this.vCount * 2)); this.uv = nu;
    const nc = new Float32Array(cap * 3); nc.set(this.c.subarray(0, this.vCount * 3)); this.c = nc;
    this.vCap = cap;
  }
  _growI(need) {
    if (need <= this.iCap) return;
    let cap = this.iCap;
    while (cap < need) cap <<= 1;
    const ni = new Uint32Array(cap); ni.set(this.i.subarray(0, this.iCount)); this.i = ni;
    this.iCap = cap;
  }
  add(geo, m, col) {
    const P = geo.attributes.position, U = geo.attributes.uv, C = geo.attributes.color, I = geo.index;
    const pc = P.count;
    const base = this.vCount;
    this._growV(base + pc);
    const e = m.elements;
    const m0 = e[0], m1 = e[1], m2 = e[2], m4 = e[4], m5 = e[5], m6 = e[6], m8 = e[8], m9 = e[9], m10 = e[10], m12 = e[12], m13 = e[13], m14 = e[14];
    const pArr = this.p, uvArr = this.uv, cArr = this.c;
    const cr = col.r, cg = col.g, cb = col.b;
    let pOff = base * 3, uvOff = base * 2;
    for (let k = 0; k < pc; k++) {
      const vx = P.getX(k), vy = P.getY(k), vz = P.getZ(k);
      pArr[pOff] = m0 * vx + m4 * vy + m8 * vz + m12;
      pArr[pOff + 1] = m1 * vx + m5 * vy + m9 * vz + m13;
      pArr[pOff + 2] = m2 * vx + m6 * vy + m10 * vz + m14;
      uvArr[uvOff++] = U ? U.getX(k) : 0;
      uvArr[uvOff++] = U ? U.getY(k) : 0;
      cArr[pOff] = (C ? C.getX(k) : 1) * cr;
      cArr[pOff + 1] = (C ? C.getY(k) : 1) * cg;
      cArr[pOff + 2] = (C ? C.getZ(k) : 1) * cb;
      pOff += 3;
    }
    this.vCount = base + pc;
    const ic = I ? I.count : pc;
    this._growI(this.iCount + ic);
    const iArr = this.i;
    let iOff = this.iCount;
    if (I) for (let k = 0; k < ic; k++) iArr[iOff++] = base + I.getX(k);
    else for (let k = 0; k < ic; k++) iArr[iOff++] = base + k;
    this.iCount = iOff;
  }
  empty() { return this.iCount === 0; }
  geometry() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.p.slice(0, this.vCount * 3), 3));
    g.setAttribute('uv', new THREE.BufferAttribute(this.uv.slice(0, this.vCount * 2), 2));
    g.setAttribute('color', new THREE.BufferAttribute(this.c.slice(0, this.vCount * 3), 3));
    const idxSlice = this.vCount <= 65535
      ? new Uint16Array(this.i.subarray(0, this.iCount))
      : this.i.slice(0, this.iCount);
    g.setIndex(new THREE.BufferAttribute(idxSlice, 1));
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
    const c = Math.cos(yaw) * 1.85, s = Math.sin(yaw) * 1.85;
    const a = b.v(-c, 0.0, -s, 0, 0, lo), d = b.v(c, 0.0, s, 1, 0, lo);
    const e = b.v(c, 5.8, s, 1, 1, hi), f = b.v(-c, 5.8, -s, 0, 1, hi);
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
  const MT = new Merge();
  const MC = new Merge();
  const MM = new Merge();
  const lod1Geo = lod === 1 ? lod1TreeGeometry() : null;
  for (const p of ch.props) {
    const tree = p.kind === 'tree' || p.kind === 'lawnTree';
    if (lod === 1 && !tree) continue;
    const kind = p.kind === 'mailbox' && p.post ? 'mailboxPost' : p.kind;
    const base = PROP_BASE[kind] || 'sidewalk';
    const g = H(p.x, p.z);
    let y = base === 'ground' ? g - 0.05 : base === 'road' ? g + ROAD_LIFT + 0.028 : base === 'wall' ? g + ROAD_LIFT + CURB + p.y : g + ROAD_LIFT + CURB;
    if (SLOPE_PROPS.has(kind)) {
      alignToSlope(H, p.x, p.z, -(p.yaw || 0), 1.0, _q);
      if (kind === 'picket' || kind === 'hedge' || kind === 'lowWall' || kind === 'shelter') y -= 0.06;
    } else {
      _q.setFromAxisAngle(_up, -(p.yaw || 0));
    }
    const sc = tree ? p.s || 1 : 1;
    _m.compose(_p.set(p.x, y, p.z), _q, _s.set(sc, sc, sc));
    const target = tree ? MT : kind === 'streetlight' ? ML : kind === 'manhole' ? MM : M;
    const geo = lod === 1 ? lod1Geo : propGeometry(kind, p.v || 0);
    target.add(geo, _m, tree ? GREENS[p.g || 0] : GREENS[0]);
  }
  if (lod === 0) {
    for (const c of ch.parked) {
      const [gPaint, gTrim] = parkedCarGeometry(c.shape);
      alignToSlope(H, c.x, c.z, c.yaw, 1.6, _q);
      _m.compose(_p.set(c.x, H(c.x, c.z) + ROAD_LIFT, c.z), _q, _s.set(1, 1, 1));
      MC.add(gPaint, _m, _c.setHex(PARK_COLORS[c.color % PARK_COLORS.length]));
      M.add(gTrim, _m, GREENS[0]);
    }
  }
  if (!MT.empty()) {
    const m = new THREE.Mesh(MT.geometry(), mats.foliage || mats.street);
    m.name = 'street-trees';
    if (lod === 0) { m.castShadow = true; m.receiveShadow = true; }
    group.add(m);
  }
  if (!MC.empty()) {
    const m = new THREE.Mesh(MC.geometry(), mats.parkedCar || mats.street);
    m.name = 'parked-cars';
    m.castShadow = true; m.receiveShadow = true;
    group.add(m);
  }
  if (!MM.empty()) {
    const m = new THREE.Mesh(MM.geometry(), mats.manhole || mats.street);
    m.name = 'manholes';
    m.receiveShadow = true;
    group.add(m);
  }
  if (!M.empty()) {
    const m = new THREE.Mesh(M.geometry(), mats.street);
    m.name = 'street-props';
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
