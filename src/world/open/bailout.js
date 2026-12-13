import { sidewalkGraph, walkRoute } from './people.js';
import { edgePoint } from './streetscape.js';

// Where a driver goes when the player takes their car: out of the driver's door, round the back
// of the car to the curb, and off along the sidewalk the way the car came, away from where the
// player is about to drive. A plain run straight back when the road has no sidewalk.

const RUN_OFF = 40; // metres along the sidewalk

/** Nearest point on an edge's centre line: arclength along it, signed lateral offset, distance. */
function project(I, x, z) {
  const p = I.e.pts;
  let best = { a: 0, lat: 0, d: Infinity, tx: 1, tz: 0 };
  for (let i = 1; i < p.length; i++) {
    const ax = p[i - 1].x, az = p[i - 1].z, dx = p[i].x - ax, dz = p[i].z - az;
    const L = Math.hypot(dx, dz) || 1, tx = dx / L, tz = dz / L;
    const t = Math.max(0, Math.min(L, (x - ax) * tx + (z - az) * tz));
    const qx = ax + tx * t, qz = az + tz * t, d = Math.hypot(x - qx, z - qz);
    if (d < best.d) best = { a: I.cum[i - 1] + t, lat: (x - qx) * -tz + (z - qz) * tx, d, tx, tz };
  }
  return best;
}

/**
 * @param {any} region
 * @param {{x:number, z:number, yaw:number, hx:number, hz:number, edge?:number}} car where it stood
 *   when the player took it; `edge` is the road it was driving on, if known
 * @returns {{pts:{x:number,z:number,cross:boolean}[], cum:number[], len:number}}
 */
export function bailRoute(region, car) {
  const yaw = car.yaw, fx = -Math.sin(yaw), fz = -Math.cos(yaw), rx = Math.cos(yaw), rz = -Math.sin(yaw);
  const at = (lat, lon) => ({ x: car.x + rx * lat + fx * lon, z: car.z + rz * lat + fz * lon });
  const pts = [];
  let onSidewalk = false;
  const add = (p, cross) => { pts.push({ x: p.x, z: p.z, cross: !!cross }); };
  add(at(-(car.hx + 0.5), 0.3), true); // the driver's door
  const g = sidewalkGraph(region);
  const I = car.edge != null ? g.info.get(car.edge) : null;
  const pr = I ? project(I, car.x, car.z) : null;
  const run = pr && pr.d < I.hw + I.sw + 3 ? g.runs.get(I.e.id + ':' + (pr.lat >= 0 ? 1 : -1)) : null;
  if (I && run && I.sw > 0.5) {
    const side = pr.lat >= 0 ? 1 : -1, nodes = g.nodes;
    // the curb is on the car's right in its lane; if it is on the left, they just step up to it
    const curbOnRight = (rx * -pr.tz + rz * pr.tx) * side > 0;
    if (curbOnRight) { add(at(-(car.hx + 0.55), -(car.hz + 1.0)), true); add(at(car.hx + 0.6, -(car.hz + 1.0)), true); }
    const lo = Math.min(nodes[run[0]].a, nodes[run[1]].a) + 2, hi = Math.max(nodes[run[0]].a, nodes[run[1]].a) - 2;
    const a0 = Math.max(lo, Math.min(hi, pr.a));
    // "behind the car" along the edge: against its travel, unless the block ends there
    const back = fx * pr.tx + fz * pr.tz > 0 ? -1 : 1;
    let a1 = Math.max(lo, Math.min(hi, a0 + back * RUN_OFF));
    if (Math.abs(a1 - a0) < 15) a1 = Math.max(lo, Math.min(hi, a0 - back * RUN_OFF));
    const lat = side * (I.hw + I.sw * 0.5);
    const q0 = edgePoint(I, a0, lat), q1 = edgePoint(I, a1, lat);
    const walk = walkRoute(region, { edge: I.e.id, side, a: a0, x: q0.x, z: q0.z }, { edge: I.e.id, side, a: a1, x: q1.x, z: q1.z }, 0);
    if (walk) {
      onSidewalk = true;
      add(walk.pts[0], true); // stepping up onto the curb
      for (let i = 1; i < walk.pts.length; i++) add(walk.pts[i], walk.pts[i].cross);
    }
  }
  if (!onSidewalk) {
    pts.length = 1; // no sidewalk here: away from the car, off the road's edge and back
    add(at(-(car.hx + 4), -(car.hz + 3)), true);
    add(at(-(car.hx + 6), -(car.hz + RUN_OFF * 0.6)), false);
  }
  const cum = [0];
  for (let i = 1; i < pts.length; i++) cum.push(cum[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z));
  return { pts, cum, len: cum[cum.length - 1] };
}
