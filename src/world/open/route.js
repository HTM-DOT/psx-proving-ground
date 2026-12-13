// Road-graph pursuit for AI cars on the open map: A* from the road node nearest the car to the
// point on the road nearest its target, then follow the edge polylines; straight at the target
// once close.

const NEAR = 30, REACH = 12, REPLAN_SEC = 1.0, OFF_ROUTE = 160;

export function createRouter(roads) {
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

  /** The point on the road network nearest to (x, z): which edge, how far along its polyline, where. */
  function nearestOnRoad(x, z) {
    let best = null, bd = Infinity;
    for (const e of roads.edges) {
      if (!adj.has(e.a) || !adj.has(e.b)) continue;
      let along = 0;
      for (let i = 1; i < e.pts.length; i++) {
        const p = e.pts[i - 1], q = e.pts[i], dx = q.x - p.x, dz = q.z - p.z, L2 = dx * dx + dz * dz || 1, L = Math.sqrt(L2);
        const t = Math.max(0, Math.min(1, ((x - p.x) * dx + (z - p.z) * dz) / L2));
        const px = p.x + dx * t, pz = p.z + dz * t, d = (px - x) ** 2 + (pz - z) ** 2;
        if (d < bd) { bd = d; best = { e, i, x: px, z: pz, along: along + L * t }; }
        along += L;
      }
    }
    return best;
  }
  const edgeLen = (e) => { let L = 0; for (let i = 1; i < e.pts.length; i++) L += Math.hypot(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z); return L; };

  // A* from the node nearest the car to the point on the road nearest the target: the search
  // ends at either end of that road, plus the drive along it to the point, so a target in the
  // middle of a long street is reached down that street and not straight through the buildings
  function plan(x, z, tx, tz) {
    const start = nearestNode(x, z), at = nearestOnRoad(tx, tz);
    if (!start || !at) return [];
    const L = edgeLen(at.e);
    const ends = new Map([[at.e.a, at.along], [at.e.b, L - at.along]]);
    const END = -1;
    const g = new Map([[start.id, 0]]), came = new Map(), open = new Set([start.id]);
    const h = (id) => (id === END ? 0 : Math.hypot(byId.get(id).x - at.x, byId.get(id).z - at.z));
    let found = false;
    while (open.size) {
      let cur = -2, cf = Infinity;
      for (const id of open) { const f = g.get(id) + h(id); if (f < cf) { cf = f; cur = id; } }
      if (cur === END) { found = true; break; }
      open.delete(cur);
      if (ends.has(cur)) {
        const ng = g.get(cur) + ends.get(cur);
        if (ng < (g.has(END) ? g.get(END) : Infinity)) { g.set(END, ng); came.set(END, { from: cur }); open.add(END); }
      }
      for (const nb of adj.get(cur) || []) {
        const ng = g.get(cur) + nb.L;
        if (ng < (g.has(nb.to) ? g.get(nb.to) : Infinity)) { g.set(nb.to, ng); came.set(nb.to, { from: cur, pts: nb.pts }); open.add(nb.to); }
      }
    }
    if (!found) return [];
    const last = came.get(END).from;
    const legs = [];
    for (let id = last; came.has(id); id = came.get(id).from) legs.push(came.get(id).pts);
    const pts = [{ x: start.x, z: start.z }];
    for (let i = legs.length - 1; i >= 0; i--) for (const p of legs[i].slice(1)) pts.push({ x: p.x, z: p.z });
    // then along the target's street from that end to the point
    const ep = at.e.pts;
    if (last === at.e.a) for (let i = 1; i < at.i; i++) pts.push({ x: ep[i].x, z: ep[i].z });
    else for (let i = ep.length - 2; i >= at.i; i--) pts.push({ x: ep[i].x, z: ep[i].z });
    pts.push({ x: at.x, z: at.z });
    return pts;
  }

  const routes = new WeakMap(); // key (the AI car entry) -> { pts, at, tx, tz }
  /**
   * Next point to steer at for `key` driving from (x, z) to (tx, tz); while following roads also
   * how sharply the route turns there (radians) and how far away that is.
   * @returns {{x:number, z:number, turn?:number, turnDist?:number}}
   */
  function routeToward(key, x, z, tx, tz) {
    if (Math.hypot(tx - x, tz - z) <= NEAR) return { x: tx, z: tz };
    const now = typeof performance !== 'undefined' ? performance.now() / 1000 : 0;
    let r = routes.get(key);
    const stale = !r || r.pts.length === 0 || now - r.at > REPLAN_SEC && Math.hypot(r.tx - tx, r.tz - tz) > 30
      || Math.hypot(r.pts[0].x - x, r.pts[0].z - z) > OFF_ROUTE + REACH * 4;
    if (stale) {
      r = { pts: plan(x, z, tx, tz), at: now, tx, tz };
      // already partway down the first street of the route: don't turn back to its start
      while (r.pts.length > 1) {
        const a = r.pts[0], b = r.pts[1], dx = b.x - a.x, dz = b.z - a.z, L2 = dx * dx + dz * dz || 1;
        const t = ((x - a.x) * dx + (z - a.z) * dz) / L2;
        if (t <= 0 || t >= 1 || Math.abs((x - a.x) * dz - (z - a.z) * dx) / Math.sqrt(L2) > 15) break;
        r.pts.shift();
      }
      routes.set(key, r);
    }
    while (r.pts.length > 1 && Math.hypot(r.pts[0].x - x, r.pts[0].z - z) < REACH) r.pts.shift();
    if (r.pts.length === 1 && Math.hypot(r.pts[0].x - x, r.pts[0].z - z) < REACH) r.pts.shift();
    if (!r.pts.length) return { x: tx, z: tz };
    // how sharply the route bends at the next waypoint, and how far that is: brake for corners
    const p0 = r.pts[0], p1 = r.pts[1];
    let turn = 0;
    if (p1) {
      const a1 = Math.atan2(p0.x - x, p0.z - z), a2 = Math.atan2(p1.x - p0.x, p1.z - p0.z);
      turn = Math.abs(Math.atan2(Math.sin(a2 - a1), Math.cos(a2 - a1)));
    }
    return { x: p0.x, z: p0.z, turn, turnDist: Math.hypot(p0.x - x, p0.z - z) };
  }

  return { routeToward };
}
