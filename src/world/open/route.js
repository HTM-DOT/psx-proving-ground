// Road-graph pursuit for AI cars on the open map: A* between the road nodes nearest to the
// car and to its target, then follow the edge polylines; straight at the target once close.

const NEAR = 70, REACH = 12, REPLAN_SEC = 1.0, OFF_ROUTE = 160;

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

  const routes = new WeakMap(); // key (the AI car entry) -> { pts, at, tx, tz }
  /** Next point to steer at for `key` driving from (x, z) to (tx, tz). */
  function routeToward(key, x, z, tx, tz) {
    if (Math.hypot(tx - x, tz - z) <= NEAR) return { x: tx, z: tz };
    const now = typeof performance !== 'undefined' ? performance.now() / 1000 : 0;
    let r = routes.get(key);
    const stale = !r || r.pts.length === 0 || now - r.at > REPLAN_SEC && Math.hypot(r.tx - tx, r.tz - tz) > 30
      || Math.hypot(r.pts[0].x - x, r.pts[0].z - z) > OFF_ROUTE + REACH * 4;
    if (stale) { r = { pts: plan(x, z, tx, tz), at: now, tx, tz }; routes.set(key, r); }
    while (r.pts.length > 1 && Math.hypot(r.pts[0].x - x, r.pts[0].z - z) < REACH) r.pts.shift();
    if (r.pts.length === 1 && Math.hypot(r.pts[0].x - x, r.pts[0].z - z) < REACH) r.pts.shift();
    return r.pts.length ? { x: r.pts[0].x, z: r.pts[0].z } : { x: tx, z: tz };
  }

  return { routeToward };
}
