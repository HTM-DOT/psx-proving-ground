// Road-graph pursuit for AI cars on the open map: A* between the road nodes nearest to the
// car and to its target, then follow the edge polylines; straight at the target once close
// AND line-of-sight is clear of building colliders.

const NEAR = 70, REACH = 12, REPLAN_SEC = 1.0, OFF_ROUTE = 160;
const CHUNK_SIZE = 256;
const LOS_PAD = 0.85;

function segIntersectsBuilding(x0, z0, x1, z1, b) {
  const hx = b.hx + LOS_PAD;
  const hz = b.hz + LOS_PAD;
  const c = Math.cos(b.yaw || 0);
  const s = Math.sin(b.yaw || 0);
  const dx0 = x0 - b.x, dz0 = z0 - b.z;
  const dx1 = x1 - b.x, dz1 = z1 - b.z;
  const lx0 = dx0 * c + dz0 * s;
  const lz0 = -dx0 * s + dz0 * c;
  const lx1 = dx1 * c + dz1 * s;
  const lz1 = -dx1 * s + dz1 * c;
  let tmin = 0.02, tmax = 0.98;
  const vx = lx1 - lx0;
  if (Math.abs(vx) < 1e-6) {
    if (lx0 < -hx || lx0 > hx) return false;
  } else {
    const inv = 1 / vx;
    const t1 = (-hx - lx0) * inv;
    const t2 = (hx - lx0) * inv;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
    if (tmin > tmax) return false;
  }
  const vz = lz1 - lz0;
  if (Math.abs(vz) < 1e-6) {
    if (lz0 < -hz || lz0 > hz) return false;
  } else {
    const inv = 1 / vz;
    const t1 = (-hz - lz0) * inv;
    const t2 = (hz - lz0) * inv;
    tmin = Math.max(tmin, Math.min(t1, t2));
    tmax = Math.min(tmax, Math.max(t1, t2));
    if (tmin > tmax) return false;
  }
  return tmin <= tmax;
}

export function createRouter(roads, lots) {
  const byId = new Map(roads.nodes.map((n) => [n.id, n]));
  const adj = new Map();
  for (const e of roads.edges) {
    let L = 0;
    for (let i = 1; i < e.pts.length; i++) L += Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z);
    for (const [from, to, pts] of [[e.a, e.b, e.pts], [e.b, e.a, e.pts.slice().reverse()]]) {
      if (!adj.has(from)) adj.set(from, []);
      adj.get(from).push({ to, L, pts });
    }
  }
  const nodes = roads.nodes.filter((n) => adj.has(n.id));
  function nearestNode(x, z) {
    let best = null, bd = Infinity;
    for (const n of nodes) { const d = (n.x - x) ** 2 + (n.z - z) ** 2; if (d < bd) { bd = d; best = n; } }
    return best;
  }

  function hasBuildingBetween(x0, z0, x1, z1) {
    if (!lots || typeof lots.get !== 'function') return false;
    const minX = Math.min(x0, x1) - 24;
    const maxX = Math.max(x0, x1) + 24;
    const minZ = Math.min(z0, z1) - 24;
    const maxZ = Math.max(z0, z1) + 24;
    const cx0 = Math.floor(minX / CHUNK_SIZE);
    const cx1 = Math.floor(maxX / CHUNK_SIZE);
    const cz0 = Math.floor(minZ / CHUNK_SIZE);
    const cz1 = Math.floor(maxZ / CHUNK_SIZE);
    for (let cx = cx0; cx <= cx1; cx++) {
      for (let cz = cz0; cz <= cz1; cz++) {
        const c = lots.get(cx, cz);
        if (!c || !c.buildings) continue;
        const blds = c.buildings;
        for (let i = 0; i < blds.length; i++) {
          const b = blds[i];
          const rad = b.hx + b.hz + LOS_PAD;
          if (b.x + rad < minX || b.x - rad > maxX || b.z + rad < minZ || b.z - rad > maxZ) continue;
          if (segIntersectsBuilding(x0, z0, x1, z1, b)) return true;
        }
      }
    }
    return false;
  }

  function plan(x, z, tx, tz) {
    const start = nearestNode(x, z), goal = nearestNode(tx, tz);
    if (!start || !goal) return [];
    const g = new Map([[start.id, 0]]), came = new Map(), open = new Set([start.id]);
    const h = (id) => Math.hypot(byId.get(id).x - goal.x, byId.get(id).z - goal.z);
    while (open.size) {
      let cur = -1, cf = Infinity;
      for (const id of open) { const f = g.get(id) + h(id); if (f < cf) { cf = f; cur = id; } }
      if (cur === goal.id) break;
      open.delete(cur);
      for (const nb of adj.get(cur) || []) {
        const ng = g.get(cur) + nb.L;
        if (ng < (g.has(nb.to) ? g.get(nb.to) : Infinity)) { g.set(nb.to, ng); came.set(nb.to, { from: cur, pts: nb.pts }); open.add(nb.to); }
      }
    }
    if (!came.has(goal.id) && goal.id !== start.id) return [];
    const legs = [];
    for (let id = goal.id; came.has(id); id = came.get(id).from) legs.push(came.get(id).pts);
    const pts = [{ x: start.x, z: start.z }];
    for (let i = legs.length - 1; i >= 0; i--) for (const p of legs[i].slice(1)) pts.push({ x: p.x, z: p.z });
    return pts;
  }

  const routes = new WeakMap(); // key (the AI car entry) -> { pts, at, tx, tz, out }
  /** Next point to steer at for `key` driving from (x, z) to (tx, tz). */
  function routeToward(key, x, z, tx, tz, laneOff) {
    const dist = Math.hypot(tx - x, tz - z);
    if (dist <= NEAR && !hasBuildingBetween(x, z, tx, tz)) return { x: tx, z: tz };
    const now = typeof performance !== 'undefined' ? performance.now() / 1000 : 0;
    let r = routes.get(key);
    const stale = !r || r.pts.length === 0 || (now - r.at > REPLAN_SEC && Math.hypot(r.tx - tx, r.tz - tz) > 30)
      || Math.hypot(r.pts[0].x - x, r.pts[0].z - z) > OFF_ROUTE + REACH * 4;
    if (stale) {
      const out = r ? r.out : { x: tx, z: tz };
      r = { pts: plan(x, z, tx, tz), at: now, tx, tz, out };
      routes.set(key, r);
    }
    while (r.pts.length > 1 && Math.hypot(r.pts[0].x - x, r.pts[0].z - z) < REACH) r.pts.shift();
    if (r.pts.length === 1 && Math.hypot(r.pts[0].x - x, r.pts[0].z - z) < REACH) r.pts.shift();
    if (!r.pts.length) return { x: tx, z: tz };
    let wx = r.pts[0].x, wz = r.pts[0].z;
    if (laneOff) {
      const next = r.pts.length > 1 ? r.pts[1] : { x: tx, z: tz };
      const dx = next.x - wx, dz = next.z - wz;
      const d = Math.hypot(dx, dz);
      if (d > 0.5) {
        const fx = dx / d, fz = dz / d;
        wx -= fz * laneOff;
        wz += fx * laneOff;
      }
    }
    r.out.x = wx;
    r.out.z = wz;
    return r.out;
  }

  return { routeToward, hasBuildingBetween };
}
