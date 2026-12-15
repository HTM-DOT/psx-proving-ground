// Road-graph pursuit for AI cars on the open map: time-weighted binary-heap A*
// between the road nodes nearest to the car and to its target (via 2D spatial grid),
// then follow the edge polylines; straight at the target once close AND line-of-sight
// is clear of building colliders.

import { roadSpeedLimit } from './roads.js';
import { hypot2 } from '../../shared/math.js';

const NEAR = 70, REACH = 12, REPLAN_SEC = 1.0, OFF_ROUTE = 160;
const CHUNK_SIZE = 256;
const LOS_PAD = 0.85;
const GRID_CELL = 160;
const MAX_ROAD_SPEED = 30; // highway speed limit (m/s) for admissible time heuristic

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
  const rawNodes = roads.nodes || [];
  let maxId = 0;
  for (let i = 0; i < rawNodes.length; i++) {
    if (rawNodes[i].id > maxId) maxId = rawNodes[i].id;
  }
  const nodeCap = maxId + 1;
  const nodeX = new Float32Array(nodeCap);
  const nodeZ = new Float32Array(nodeCap);
  const byId = new Array(nodeCap);
  for (let i = 0; i < rawNodes.length; i++) {
    const n = rawNodes[i];
    byId[n.id] = n;
    nodeX[n.id] = n.x;
    nodeZ[n.id] = n.z;
  }

  const adj = new Array(nodeCap);
  for (const e of roads.edges) {
    let L = 0;
    for (let i = 1; i < e.pts.length; i++) {
      L += hypot2(e.pts[i].x - e.pts[i - 1].x, e.pts[i].z - e.pts[i - 1].z);
    }
    const speed = roadSpeedLimit(e.kind);
    const timeCost = L / (speed > 0 ? speed : 14);
    const revPts = e.pts.slice().reverse();
    if (!adj[e.a]) adj[e.a] = [];
    adj[e.a].push({ to: e.b, L, cost: timeCost, pts: e.pts });
    if (!adj[e.b]) adj[e.b] = [];
    adj[e.b].push({ to: e.a, L, cost: timeCost, pts: revPts });
  }

  // 2D spatial hash grid for O(1) nearestNode lookup
  const nodes = [];
  const spatialGrid = new Map();
  const gridKey = (gx, gz) => ((gx + 32768) * 65536) + (gz + 32768);
  for (let i = 0; i < rawNodes.length; i++) {
    const n = rawNodes[i];
    if (!adj[n.id]) continue;
    nodes.push(n);
    const gx = Math.floor(n.x / GRID_CELL);
    const gz = Math.floor(n.z / GRID_CELL);
    const k = gridKey(gx, gz);
    let bucket = spatialGrid.get(k);
    if (!bucket) {
      bucket = [];
      spatialGrid.set(k, bucket);
    }
    bucket.push(n);
  }

  function nearestNode(x, z) {
    if (!nodes.length) return null;
    const cgx = Math.floor(x / GRID_CELL);
    const cgz = Math.floor(z / GRID_CELL);
    let best = null;
    let bd = Infinity;
    // Expanding Chebyshev rings (ring 0..4 covers up to ~800 m) before linear fallback
    for (let r = 0; r <= 4; r++) {
      for (let gx = cgx - r; gx <= cgx + r; gx++) {
        for (let gz = cgz - r; gz <= cgz + r; gz++) {
          if (r > 0 && Math.abs(gx - cgx) < r && Math.abs(gz - cgz) < r) continue;
          const bucket = spatialGrid.get(gridKey(gx, gz));
          if (!bucket) continue;
          for (let i = 0; i < bucket.length; i++) {
            const n = bucket[i];
            const dx = n.x - x, dz = n.z - z;
            const d2 = dx * dx + dz * dz;
            if (d2 < bd) { bd = d2; best = n; }
          }
        }
      }
      if (best) {
        // Check one extra ring if current best could be beaten by a corner cell
        const minBorderDist = r * GRID_CELL;
        if (bd <= minBorderDist * minBorderDist || r >= 4) return best;
      }
    }
    for (let i = 0; i < nodes.length; i++) {
      const n = nodes[i];
      const dx = n.x - x, dz = n.z - z;
      const d2 = dx * dx + dz * dz;
      if (d2 < bd) { bd = d2; best = n; }
    }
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

  // Zero-GC binary min-heap and stamp-indexed A* scratch arrays
  const heapCap = Math.max(64, nodeCap * 2);
  let heapF = new Float32Array(heapCap);
  let heapId = new Int32Array(heapCap);
  let heapLen = 0;
  const gScore = new Float32Array(nodeCap);
  const gStamp = new Int32Array(nodeCap);
  const closedStamp = new Int32Array(nodeCap);
  const cameFrom = new Int32Array(nodeCap);
  const camePts = new Array(nodeCap);
  let searchStamp = 1;

  function ensureHeapCap(need) {
    if (need <= heapF.length) return;
    const nextCap = Math.max(need, heapF.length * 2);
    const nf = new Float32Array(nextCap);
    nf.set(heapF);
    heapF = nf;
    const ni = new Int32Array(nextCap);
    ni.set(heapId);
    heapId = ni;
  }

  function heapPush(id, f) {
    let c = heapLen++;
    if (heapLen > heapF.length) ensureHeapCap(heapLen);
    heapId[c] = id;
    heapF[c] = f;
    while (c > 0) {
      const p = (c - 1) >> 1;
      if (heapF[p] <= f) break;
      heapId[c] = heapId[p];
      heapF[c] = heapF[p];
      c = p;
    }
    heapId[c] = id;
    heapF[c] = f;
  }

  function heapPop() {
    const topId = heapId[0];
    const lastIdx = --heapLen;
    if (lastIdx > 0) {
      const lastId = heapId[lastIdx];
      const lastF = heapF[lastIdx];
      let c = 0;
      for (;;) {
        const l = (c << 1) + 1;
        if (l >= lastIdx) break;
        const r = l + 1;
        let m = l;
        if (r < lastIdx && heapF[r] < heapF[l]) m = r;
        if (lastF <= heapF[m]) break;
        heapId[c] = heapId[m];
        heapF[c] = heapF[m];
        c = m;
      }
      heapId[c] = lastId;
      heapF[c] = lastF;
    }
    return topId;
  }

  function plan(x, z, tx, tz) {
    const start = nearestNode(x, z), goal = nearestNode(tx, tz);
    if (!start || !goal) return [];
    if (start.id === goal.id) return [{ x: start.x, z: start.z }];

    searchStamp++;
    if (searchStamp >= 0x7fffffff) {
      gStamp.fill(0);
      closedStamp.fill(0);
      searchStamp = 1;
    }
    const st = searchStamp;
    const gx = goal.x, gz = goal.z;
    const invMaxSpd = 1 / MAX_ROAD_SPEED;

    heapLen = 0;
    gStamp[start.id] = st;
    gScore[start.id] = 0;
    cameFrom[start.id] = -1;
    camePts[start.id] = null;
    heapPush(start.id, hypot2(start.x - gx, start.z - gz) * invMaxSpd);

    let found = false;
    while (heapLen > 0) {
      const cur = heapPop();
      if (cur === goal.id) { found = true; break; }
      if (closedStamp[cur] === st) continue;
      closedStamp[cur] = st;

      const curG = gScore[cur];
      const nbs = adj[cur];
      if (!nbs) continue;
      for (let i = 0; i < nbs.length; i++) {
        const nb = nbs[i];
        const to = nb.to;
        if (closedStamp[to] === st) continue;
        const ng = curG + nb.cost;
        if (gStamp[to] !== st || ng < gScore[to]) {
          gStamp[to] = st;
          gScore[to] = ng;
          cameFrom[to] = cur;
          camePts[to] = nb.pts;
          const h = hypot2(nodeX[to] - gx, nodeZ[to] - gz) * invMaxSpd;
          heapPush(to, ng + h);
        }
      }
    }

    if (!found) return [];
    const legs = [];
    for (let id = goal.id; id !== start.id && id >= 0; id = cameFrom[id]) {
      const legPts = camePts[id];
      if (!legPts) break;
      legs.push(legPts);
    }
    const pts = [{ x: start.x, z: start.z }];
    for (let i = legs.length - 1; i >= 0; i--) {
      const leg = legs[i];
      for (let j = 1; j < leg.length; j++) {
        pts.push({ x: leg[j].x, z: leg[j].z });
      }
    }
    return pts;
  }

  const LOS_COOLDOWN_SEC = 0.15;
  const routes = new WeakMap(); // key (the AI car entry) -> { pts, idx, at, tx, tz, out, losAt, losBlocked }
  const _fallbackOut = { x: 0, z: 0 };
  /** Next point to steer at for `key` driving from (x, z) to (tx, tz). */
  function routeToward(key, x, z, tx, tz, laneOff) {
    let r = key ? routes.get(key) : null;
    const now = typeof performance !== 'undefined' ? performance.now() / 1000 : 0;
    const dist = hypot2(tx - x, tz - z);
    if (dist <= NEAR) {
      let blocked;
      if (r && (now - r.losAt) < LOS_COOLDOWN_SEC) {
        blocked = r.losBlocked;
      } else {
        blocked = hasBuildingBetween(x, z, tx, tz);
        if (r) {
          r.losAt = now;
          r.losBlocked = blocked;
        } else if (key) {
          r = { pts: [], idx: 0, at: -999, tx, tz, out: { x: tx, z: tz }, losAt: now, losBlocked: blocked };
          routes.set(key, r);
        }
      }
      if (!blocked) {
        const out = r ? r.out : _fallbackOut;
        out.x = tx;
        out.z = tz;
        return out;
      }
    }
    const stale = !r
      || (r.idx >= r.pts.length && now - r.at > REPLAN_SEC)
      || (now - r.at > REPLAN_SEC && hypot2(r.tx - tx, r.tz - tz) > 30)
      || (now - r.at > REPLAN_SEC && r.idx > 0 && r.idx < r.pts.length && hypot2(r.pts[r.idx].x - x, r.pts[r.idx].z - z) > OFF_ROUTE + REACH * 4);
    if (stale) {
      const out = r ? r.out : { x: tx, z: tz };
      const losAt = r ? r.losAt : -999;
      const losBlocked = r ? r.losBlocked : false;
      r = { pts: plan(x, z, tx, tz), idx: 0, at: now, tx, tz, out, losAt, losBlocked };
      if (key) routes.set(key, r);
    }
    while (r.idx < r.pts.length && hypot2(r.pts[r.idx].x - x, r.pts[r.idx].z - z) < REACH) {
      r.idx++;
    }
    if (r.idx >= r.pts.length) {
      r.out.x = tx;
      r.out.z = tz;
      return r.out;
    }
    const cur = r.pts[r.idx];
    let wx = cur.x, wz = cur.z;
    if (laneOff) {
      const hasNext = (r.idx + 1) < r.pts.length;
      const nx = hasNext ? r.pts[r.idx + 1].x : tx;
      const nz = hasNext ? r.pts[r.idx + 1].z : tz;
      const dx = nx - wx, dz = nz - wz;
      const d = hypot2(dx, dz);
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

  return { routeToward, hasBuildingBetween, nearestNode, plan };
}
