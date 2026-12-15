// Minimap and full-screen map of the open world, rasterized at 512x512 in time-sliced chunks,
// with 2-layer compositing (static tile cache + 15 Hz dynamic entity overlay) and automatic
// interior floorplan mode when inside a building (PROP-098, PROP-107, PROP-108, A44).

import { getStrings, onLangChange } from './i18n.js';
import { hypot2 } from '../shared/math.js';

const HALF = 4500;
const DEFAULT_MAP_PX = 512;
const TERRAIN_BASE_PX = 128;     // A45 / P68: crisp PSX 128x128 terrain raster (crisp nearest upscale)
const SLICE_BUDGET_MS = 1.2;     // A45 / P68: cap time-sliced terrain raster work to <= 1.2 ms/frame
const STATIC_THROTTLE_MS = 33;   // <= 30 Hz static tile re-projection when moving
const ENTITY_INTERVAL_MS = 66;   // ~15 Hz dynamic entity overlay even when stationary
const ROAD_STYLE = {
  highway: ['#f2c14e', 5], ring: ['#e8e2cf', 4], avenue: ['#d9d4c4', 3],
  street: ['#bdb8aa', 2], rural: ['#cfc39a', 2], dirt: ['#8f7a55', 1],
};

/** World metres (±4500) to canvas pixels [0, sizePx]; +x right, +z down. */
export function worldToMap(x, z, sizePx) {
  return { u: ((x + HALF) / (2 * HALF)) * sizePx, v: ((z + HALF) / (2 * HALF)) * sizePx };
}

function worldToMapInto(x, z, sizePx, out) {
  out.u = ((x + HALF) / (2 * HALF)) * sizePx;
  out.v = ((z + HALF) / (2 * HALF)) * sizePx;
  return out;
}

function shadeTerrainPixel(h, data, idx) {
  let r, g, b;
  if (h < 0.4) {
    const d = Math.min(1, -h / 20);
    r = 40 - 20 * d; g = 78 - 30 * d; b = 110 - 30 * d;
  } else if (h < 3) {
    r = 196; g = 184; b = 140;
  } else {
    const k = Math.min(1, h / 320);
    r = 78 + 90 * k; g = 104 + 60 * k; b = 62 + 90 * k;
  }
  data[idx] = r;
  data[idx + 1] = g;
  data[idx + 2] = b;
  data[idx + 3] = 255;
}

function drawSettlementsAndRoads(ctx, region, sizePx) {
  const scratch = { u: 0, v: 0 };
  for (const s of region.roads.settlements) {
    worldToMapInto(s.x, s.z, sizePx, scratch);
    ctx.fillStyle = s.kind === 'metro' ? 'rgba(120,120,128,0.55)' : 'rgba(120,120,128,0.35)';
    ctx.beginPath();
    ctx.arc(scratch.u, scratch.v, (s.radius / (2 * HALF)) * sizePx * 0.8, 0, Math.PI * 2);
    ctx.fill();
  }
  const scale = sizePx / 512;
  for (const kind of ['dirt', 'rural', 'street', 'avenue', 'ring', 'highway']) {
    const [col, w] = ROAD_STYLE[kind];
    ctx.strokeStyle = col;
    ctx.lineWidth = Math.max(1, w * scale * 0.55);
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const e of region.roads.edges) {
      if (e.kind !== kind) continue;
      for (let i = 0; i < e.pts.length; i++) {
        const pt = e.pts[i];
        worldToMapInto(pt.x, pt.z, sizePx, scratch);
        if (i) ctx.lineTo(scratch.u, scratch.v);
        else ctx.moveTo(scratch.u, scratch.v);
      }
    }
    ctx.stroke();
  }
}

/** @param {any} region @param {number} [sizePx] */
export function renderRegionMap(region, sizePx = DEFAULT_MAP_PX) {
  const c = renderRegionBase(region, sizePx);
  drawSettlementNames(c.getContext('2d'), region, sizePx);
  return c;
}

/** Synchronous base-map rasterizer (128x128 crisp PSX terrain upscaled to sizePx). */
function renderRegionBase(region, sizePx = DEFAULT_MAP_PX) {
  const c = document.createElement('canvas');
  c.width = c.height = sizePx;
  const ctx = c.getContext('2d');
  const basePx = Math.min(sizePx, TERRAIN_BASE_PX);
  const tmp = basePx === sizePx ? c : document.createElement('canvas');
  if (tmp !== c) { tmp.width = tmp.height = basePx; }
  const tctx = tmp === c ? ctx : tmp.getContext('2d');
  const t = region.terrain;
  const img = tctx.createImageData(basePx, basePx);
  const data = img.data;
  const invSize = (2 * HALF) / basePx;
  for (let py = 0; py < basePx; py++) {
    const z = py * invSize - HALF;
    const rowOff = py * basePx;
    for (let px = 0; px < basePx; px++) {
      const x = px * invSize - HALF;
      shadeTerrainPixel(t.sample(x, z), data, (rowOff + px) * 4);
    }
  }
  tctx.putImageData(img, 0, 0);
  if (tmp !== c) {
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(tmp, 0, 0, sizePx, sizePx);
  }
  drawSettlementsAndRoads(ctx, region, sizePx);
  return c;
}

/** Fast coarse 64x64 preview blit (< 4 ms) so the minimap is ready on frame 0 without blocking. */
function renderCoarsePreview(targetCtx, region, sizePx) {
  const PREVIEW_PX = 64;
  const tmp = document.createElement('canvas');
  tmp.width = tmp.height = PREVIEW_PX;
  const tctx = tmp.getContext('2d');
  const img = tctx.createImageData(PREVIEW_PX, PREVIEW_PX);
  const data = img.data;
  const t = region.terrain;
  const invSize = (2 * HALF) / PREVIEW_PX;
  for (let py = 0; py < PREVIEW_PX; py++) {
    const z = py * invSize - HALF;
    const rowOff = py * PREVIEW_PX;
    for (let px = 0; px < PREVIEW_PX; px++) {
      const x = px * invSize - HALF;
      shadeTerrainPixel(t.sample(x, z), data, (rowOff + px) * 4);
    }
  }
  tctx.putImageData(img, 0, 0);
  targetCtx.imageSmoothingEnabled = false;
  targetCtx.drawImage(tmp, 0, 0, sizePx, sizePx);
  drawSettlementsAndRoads(targetCtx, region, sizePx);
}

function drawSettlementNames(ctx, region, sizePx) {
  const scale = sizePx / 512;
  const fontPx = Math.max(9, Math.round(11 * scale));
  ctx.font = `bold ${fontPx}px "Courier New", monospace`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  const scratch = { u: 0, v: 0 };
  for (const s of region.roads.settlements) {
    worldToMapInto(s.x, s.z, sizePx, scratch);
    const label = s.name.toUpperCase();
    ctx.lineWidth = 3;
    ctx.lineJoin = 'round';
    ctx.strokeStyle = '#111';
    ctx.strokeText(label, Math.round(scratch.u), Math.round(scratch.v));
    ctx.fillStyle = '#f4f6f8';
    ctx.fillText(label, Math.round(scratch.u), Math.round(scratch.v));
  }
}

/**
 * Round HUD minimap with 2-layer compositing (cached static terrain/road tile canvas +
 * 15 Hz dynamic entity overlay so traffic, police, and EMS update even when stationary),
 * plus automatic interior floorplan mode and full-screen map.
 * @param {any} region @param {HTMLElement} hudRoot @param {{touch?: boolean}} [opts]
 */
export function createMinimap(region, hudRoot, opts = {}) {
  const MAP_PX = DEFAULT_MAP_PX; // PROP-098: 512x512 (4x fewer terrain samples than 1024x1024)
  let strings = getStrings('minimap');

  const art = document.createElement('canvas');
  art.width = art.height = MAP_PX;
  const artCtx = art.getContext('2d');

  // Instant coarse preview (< 4 ms) so frame 0 has a valid map with zero main-thread freeze
  renderCoarsePreview(artCtx, region, MAP_PX);

  // Pre-bake settlement names onto fullArt so drawFull() does a single blit
  const fullArt = document.createElement('canvas');
  fullArt.width = fullArt.height = MAP_PX;
  const fullArtCtx = fullArt.getContext('2d');
  fullArtCtx.drawImage(art, 0, 0);
  drawSettlementNames(fullArtCtx, region, MAP_PX);

  // A45 / P68: Time-sliced crisp PSX 128x128 terrain raster (<= 1.2 ms budget per frame, crisp nearest upscale)
  let disposed = false;
  let sliceTimer = 0;
  let sliceIdleId = 0;
  let artDirty = true;
  const terrainCanvas = document.createElement('canvas');
  terrainCanvas.width = terrainCanvas.height = TERRAIN_BASE_PX;
  const terrainCtx = terrainCanvas.getContext('2d');
  const hiImg = terrainCtx.createImageData(TERRAIN_BASE_PX, TERRAIN_BASE_PX);
  const hiData = hiImg.data;
  const invSize = (2 * HALF) / TERRAIN_BASE_PX;
  const terrain = region.terrain;
  let nextRow = 0;

  function scheduleSlice() {
    if (disposed || nextRow >= TERRAIN_BASE_PX) return;
    if (typeof window !== 'undefined' && typeof window.requestIdleCallback === 'function') {
      sliceIdleId = window.requestIdleCallback(runSlice, { timeout: 120 });
    } else {
      sliceTimer = setTimeout(runSlice, 16);
    }
  }

  function runSlice(deadline) {
    sliceIdleId = 0;
    sliceTimer = 0;
    if (disposed) return;
    const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const budgetMs = (deadline && typeof deadline.timeRemaining === 'function')
      ? Math.min(SLICE_BUDGET_MS, Math.max(0.4, deadline.timeRemaining() - 1))
      : SLICE_BUDGET_MS;

    while (nextRow < TERRAIN_BASE_PX) {
      const z = nextRow * invSize - HALF;
      const rowOff = nextRow * TERRAIN_BASE_PX;
      for (let px = 0; px < TERRAIN_BASE_PX; px++) {
        const x = px * invSize - HALF;
        shadeTerrainPixel(terrain.sample(x, z), hiData, (rowOff + px) * 4);
      }
      nextRow++;
      if ((nextRow & 1) === 0) {
        const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        if (elapsed >= budgetMs) break;
      }
    }

    if (nextRow >= TERRAIN_BASE_PX) {
      terrainCtx.putImageData(hiImg, 0, 0);
      artCtx.imageSmoothingEnabled = false;
      artCtx.drawImage(terrainCanvas, 0, 0, MAP_PX, MAP_PX);
      drawSettlementsAndRoads(artCtx, region, MAP_PX);
      fullArtCtx.imageSmoothingEnabled = false;
      fullArtCtx.clearRect(0, 0, MAP_PX, MAP_PX);
      fullArtCtx.drawImage(art, 0, 0);
      drawSettlementNames(fullArtCtx, region, MAP_PX);
      artDirty = true;
    } else {
      scheduleSlice();
    }
  }
  scheduleSlice();

  const view = 700; // metres across the minimap
  const artPerM = MAP_PX / (2 * HALF);
  const subHalfPx = Math.ceil((view * 0.78) * artPerM);

  const mini = document.createElement('canvas');
  mini.id = 'psx-minimap';
  // Exact 256x256 buffer (2.0x integer scale over 128x128 CSS px on desktop; 128x128 on touch)
  mini.width = mini.height = opts.touch ? 128 : 256;
  hudRoot.appendChild(mini);
  const mctx = mini.getContext('2d');

  // A44: Layer 1 — Static rotated terrain/road tile cache canvas
  const tileCanvas = document.createElement('canvas');
  tileCanvas.width = tileCanvas.height = mini.width;
  const tileCtx = tileCanvas.getContext('2d');

  // Elevate #psx-fullmap to document.body with pointer-events: auto & explicit close button
  const full = document.createElement('div');
  full.id = 'psx-fullmap';
  full.className = 'fm-hidden';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'fm-close';
  closeBtn.textContent = strings.closeBtn;
  closeBtn.setAttribute('aria-label', strings.closeAria);
  const fcanvas = document.createElement('canvas');
  fcanvas.width = fcanvas.height = MAP_PX;
  const hint = document.createElement('div');
  hint.className = 'fm-hint';
  hint.textContent = opts.touch ? strings.hintTouch : strings.hintDesktop;
  full.appendChild(closeBtn);
  full.appendChild(fcanvas);
  full.appendChild(hint);
  const fullHost = (typeof document !== 'undefined' && document.body) ? document.body : hudRoot;
  fullHost.appendChild(full);
  const fctx = fcanvas.getContext('2d');

  const last = {
    x: 0, z: 0, yaw: 0,
    onFoot: false, carX: 0, carZ: 0, hasCar: false,
    doors: null, interior: null,
    traffic: null, police: null, ems: null, entities: null,
    contractTarget: null,
  };
  const _ptScratch = { u: 0, v: 0 };
  let lastStaticMs = -1;
  let lastEntityMs = -1;
  let lastDrawnX = 1e9, lastDrawnZ = 1e9, lastDrawnYaw = 1e9;
  let lastDrawnIndoor = false;
  let tilePu = 0, tilePv = 0;
  // A45 / P68: Zero-alloc snapshot of nearby tracked vehicles to skip < 1 px overlay redraws
  const MAX_TRACKED_ENTS = 128;
  const _prevEntCoords = new Float32Array(MAX_TRACKED_ENTS * 2);
  const _currEntCoords = new Float32Array(MAX_TRACKED_ENTS * 2);
  let _prevEntCount = -1;
  let _prevFlashBit = -1;
  let _prevContractActive = false;
  let _prevContractX = NaN;
  let _prevContractZ = NaN;
  let _prevContractPulse = -1;

  function resolveInterior(extra) {
    if (extra && extra.interior !== undefined) return extra.interior;
    if (typeof window !== 'undefined' && window.__PSX__ && typeof window.__PSX__.getInterior === 'function') {
      return window.__PSX__.getInterior();
    }
    return null;
  }

  function arrow(ctx, x, y, s) {
    ctx.beginPath();
    ctx.moveTo(x, y - s);
    ctx.lineTo(x + s * 0.7, y + s * 0.8);
    ctx.lineTo(x, y + s * 0.35);
    ctx.lineTo(x - s * 0.7, y + s * 0.8);
    ctx.closePath();
    ctx.fillStyle = '#ffd23f';
    ctx.fill();
    ctx.lineWidth = 2;
    ctx.strokeStyle = '#111';
    ctx.stroke();
  }

  function carMarker(ctx, x, y, r) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = '#3ea6ff';
    ctx.strokeStyle = '#111';
    ctx.lineWidth = Math.max(1.5, r * 0.25);
    ctx.fillRect(-r * 0.75, -r, r * 1.5, r * 2);
    ctx.strokeRect(-r * 0.75, -r, r * 1.5, r * 2);
    ctx.fillStyle = '#d9f2ff';
    ctx.fillRect(-r * 0.45, -r * 0.65, r * 0.9, r * 0.45);
    ctx.restore();
  }

  function entityPos(ent) {
    if (!ent) return null;
    if (typeof ent.x === 'number' && typeof ent.z === 'number') return ent;
    if (ent.pos && typeof ent.pos.x === 'number' && typeof ent.pos.z === 'number') return ent.pos;
    if (ent.position && typeof ent.position.x === 'number' && typeof ent.position.z === 'number') return ent.position;
    return null;
  }

  /**
   * A44: Draw dynamic world entities (traffic, police, EMS, generic AI/targets, doors, parked car)
   * in MAP_PX coordinate space (works inside both rotated minimap transform and full-screen map).
   */
  function drawDynamicEntities(ctx, invScale, nowMs, circular) {
    const flash = ((nowMs / 220) | 0) & 1;
    // B38: Distance cull out-of-range world entities in circular minimap mode
    const cull = !!circular;
    const cullR = view * 0.56;
    const px = last.x;
    const pz = last.z;

    // On-foot doors & parked car
    if (last.onFoot) {
      if (last.doors && last.doors.length) {
        const doorSz = Math.max(1.0, 4.5 * invScale);
        ctx.fillStyle = '#5ee8b7';
        ctx.strokeStyle = '#111';
        ctx.lineWidth = Math.max(0.4, 1.2 * invScale);
        for (let i = 0; i < last.doors.length; i++) {
          const d = last.doors[i];
          if (!d) continue;
          const wx = d.x, wz = d.z;
          if (cull && (Math.abs(wx - px) > cullR || Math.abs(wz - pz) > cullR)) continue;
          worldToMapInto(wx, wz, MAP_PX, _ptScratch);
          ctx.fillRect(_ptScratch.u - doorSz * 0.5, _ptScratch.v - doorSz * 0.5, doorSz, doorSz);
          ctx.strokeRect(_ptScratch.u - doorSz * 0.5, _ptScratch.v - doorSz * 0.5, doorSz, doorSz);
        }
      }
      if (last.hasCar) {
        const wx = last.carX, wz = last.carZ;
        if (!cull || (Math.abs(wx - px) <= cullR && Math.abs(wz - pz) <= cullR)) {
          worldToMapInto(wx, wz, MAP_PX, _ptScratch);
          carMarker(ctx, _ptScratch.u, _ptScratch.v, Math.max(1.4, 7.0 * invScale));
        }
      }
    }

    // Traffic / civilian cars
    if (last.traffic && last.traffic.length) {
      const r = Math.max(0.8, 3.2 * invScale);
      ctx.fillStyle = '#d4dce4';
      ctx.strokeStyle = '#101216';
      ctx.lineWidth = Math.max(0.35, 1.0 * invScale);
      for (let i = 0; i < last.traffic.length; i++) {
        if (last.traffic[i] && last.traffic[i].police) continue; // drawn below as patrol cars
        const p = entityPos(last.traffic[i]);
        if (!p) continue;
        const wx = p.x, wz = p.z;
        if (cull && (Math.abs(wx - px) > cullR || Math.abs(wz - pz) > cullR)) continue;
        worldToMapInto(wx, wz, MAP_PX, _ptScratch);
        ctx.fillRect(_ptScratch.u - r, _ptScratch.v - r, r * 2, r * 2);
        ctx.strokeRect(_ptScratch.u - r, _ptScratch.v - r, r * 2, r * 2);
      }
      // Patrol cars in ordinary traffic: a steady blue dot, so you can see them before you commit a crime
      const rp = Math.max(1.0, 3.9 * invScale);
      ctx.fillStyle = '#3a86ff';
      for (let i = 0; i < last.traffic.length; i++) {
        const t = last.traffic[i];
        if (!t || !t.police) continue;
        const p = entityPos(t);
        if (!p) continue;
        const wx = p.x, wz = p.z;
        if (cull && (Math.abs(wx - px) > cullR || Math.abs(wz - pz) > cullR)) continue;
        worldToMapInto(wx, wz, MAP_PX, _ptScratch);
        ctx.beginPath();
        ctx.arc(_ptScratch.u, _ptScratch.v, rp, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // Police units (flashing red / blue)
    if (last.police && last.police.length) {
      const r = Math.max(1.1, 4.4 * invScale);
      ctx.fillStyle = flash ? '#ff3a30' : '#3a86ff';
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = Math.max(0.45, 1.3 * invScale);
      for (let i = 0; i < last.police.length; i++) {
        const p = entityPos(last.police[i]);
        if (!p) continue;
        const wx = p.x, wz = p.z;
        if (cull && (Math.abs(wx - px) > cullR || Math.abs(wz - pz) > cullR)) continue;
        worldToMapInto(wx, wz, MAP_PX, _ptScratch);
        ctx.beginPath();
        ctx.arc(_ptScratch.u, _ptScratch.v, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    // EMS / Ambulance units (flashing white / crimson)
    if (last.ems && last.ems.length) {
      const r = Math.max(1.1, 4.4 * invScale);
      ctx.fillStyle = flash ? '#ffffff' : '#e63946';
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = Math.max(0.45, 1.3 * invScale);
      for (let i = 0; i < last.ems.length; i++) {
        const p = entityPos(last.ems[i]);
        if (!p) continue;
        const wx = p.x, wz = p.z;
        if (cull && (Math.abs(wx - px) > cullR || Math.abs(wz - pz) > cullR)) continue;
        worldToMapInto(wx, wz, MAP_PX, _ptScratch);
        ctx.fillRect(_ptScratch.u - r, _ptScratch.v - r, r * 2, r * 2);
        ctx.strokeRect(_ptScratch.u - r, _ptScratch.v - r, r * 2, r * 2);
      }
    }

    // Generic entities array ({ x, z, kind?: 'police'|'ems'|'traffic'|'ai' })
    if (last.entities && last.entities.length) {
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = Math.max(0.4, 1.1 * invScale);
      for (let i = 0; i < last.entities.length; i++) {
        const ent = last.entities[i];
        const p = entityPos(ent);
        if (!p) continue;
        const wx = p.x, wz = p.z;
        if (cull && (Math.abs(wx - px) > cullR || Math.abs(wz - pz) > cullR)) continue;
        const kind = ent.kind || ent.type || 'ai';
        const r = Math.max(0.9, (kind === 'police' || kind === 'ems' ? 4.4 : 3.4) * invScale);
        if (kind === 'police') ctx.fillStyle = flash ? '#ff3a30' : '#3a86ff';
        else if (kind === 'ems') ctx.fillStyle = flash ? '#ffffff' : '#e63946';
        else if (kind === 'traffic') ctx.fillStyle = '#d4dce4';
        else ctx.fillStyle = '#f2b824';
        worldToMapInto(wx, wz, MAP_PX, _ptScratch);
        ctx.beginPath();
        ctx.arc(_ptScratch.u, _ptScratch.v, r, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }
  }

  /**
   * PROP-107: Interior floorplan renderer for both the circular minimap and full-screen map.
   */
  function drawInteriorFloorplan(ctx, W, interior, px, pz, pyaw, circularClip) {
    const R = Math.round(W / 2);
    const cx = (interior.centre && Number.isFinite(interior.centre.x))
      ? interior.centre.x
      : (Number.isFinite(interior.cx) ? interior.cx : 0);
    const cz = (interior.centre && Number.isFinite(interior.centre.z))
      ? interior.centre.z
      : (Number.isFinite(interior.cz) ? interior.cz : 0);
    const roomW = Math.max(4, (interior.size && interior.size.W) || 10);
    const roomD = Math.max(4, (interior.size && interior.size.D) || 10);
    const roomYaw = interior.yaw || 0;
    const cosY = Math.cos(roomYaw);
    const sinY = Math.sin(roomYaw);

    function toLocalX(wx, wz) {
      const dx = wx - cx;
      const dz = wz - cz;
      return dx * cosY - dz * sinY;
    }
    function toLocalZ(wx, wz) {
      const dx = wx - cx;
      const dz = wz - cz;
      return dx * sinY + dz * cosY;
    }

    const usable = W * (circularClip ? 0.64 : 0.72);
    const scale = usable / Math.max(roomW, roomD, 6);

    ctx.save();
    ctx.clearRect(0, 0, W, W);
    if (circularClip) {
      ctx.beginPath();
      ctx.arc(R, R, R - 2, 0, Math.PI * 2);
      ctx.clip();
    }

    ctx.fillStyle = '#11161d';
    ctx.fillRect(0, 0, W, W);

    const gridStep = Math.max(8, Math.round(scale * 2));
    ctx.strokeStyle = 'rgba(84, 114, 140, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let g = R % gridStep; g < W; g += gridStep) {
      ctx.moveTo(g + 0.5, 0);
      ctx.lineTo(g + 0.5, W);
      ctx.moveTo(0, g + 0.5);
      ctx.lineTo(W, g + 0.5);
    }
    ctx.stroke();

    const rw = roomW * scale;
    const rd = roomD * scale;
    const rx0 = Math.round(R - rw * 0.5);
    const ry0 = Math.round(R - rd * 0.5);
    ctx.fillStyle = '#1d2631';
    ctx.fillRect(rx0, ry0, Math.round(rw), Math.round(rd));
    ctx.strokeStyle = '#9db4c8';
    ctx.lineWidth = Math.max(2, Math.round(W / 96));
    ctx.strokeRect(rx0, ry0, Math.round(rw), Math.round(rd));

    const blocks = interior.placedAABBs || interior.colliders;
    if (blocks && blocks.length) {
      ctx.fillStyle = '#2d3a48';
      ctx.strokeStyle = '#5f768c';
      ctx.lineWidth = 1;
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (!b) continue;
        const bx = b.x !== undefined ? b.x : (b.cx !== undefined ? b.cx : (b.minX !== undefined ? (b.minX + b.maxX) * 0.5 : null));
        const bz = b.z !== undefined ? b.z : (b.cz !== undefined ? b.cz : (b.minZ !== undefined ? (b.minZ + b.maxZ) * 0.5 : null));
        const bhx = b.hx !== undefined ? b.hx : (b.minX !== undefined ? (b.maxX - b.minX) * 0.5 : 0.4);
        const bhz = b.hz !== undefined ? b.hz : (b.minZ !== undefined ? (b.maxZ - b.minZ) * 0.5 : 0.4);
        if (bx === null || bz === null) continue;
        if (bhx * 2 >= roomW * 0.96 && bhz * 2 >= roomD * 0.96) continue;
        const lx = toLocalX(bx, bz);
        const lz = toLocalZ(bx, bz);
        const pw = Math.max(2, Math.round(bhx * 2 * scale));
        const pd = Math.max(2, Math.round(bhz * 2 * scale));
        const ux = Math.round(R + lx * scale - pw * 0.5);
        const uy = Math.round(R + lz * scale - pd * 0.5);
        ctx.fillRect(ux, uy, pw, pd);
        ctx.strokeRect(ux, uy, pw, pd);
      }
    }

    const exitDoor = interior.exit || interior.door;
    if (exitDoor && Number.isFinite(exitDoor.x) && Number.isFinite(exitDoor.z)) {
      const ex = R + toLocalX(exitDoor.x, exitDoor.z) * scale;
      const ez = R + toLocalZ(exitDoor.x, exitDoor.z) * scale;
      const ds = Math.max(6, Math.round(W * 0.045));
      ctx.fillStyle = '#5ee8b7';
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = 2;
      ctx.fillRect(Math.round(ex - ds), Math.round(ez - ds * 0.5), ds * 2, ds);
      ctx.strokeRect(Math.round(ex - ds), Math.round(ez - ds * 0.5), ds * 2, ds);
    }

    if (interior.elevators && interior.elevators.length) {
      const es = Math.max(5, Math.round(W * 0.036));
      ctx.fillStyle = '#58d8e8';
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < interior.elevators.length; i++) {
        const el = interior.elevators[i];
        if (!el) continue;
        const ex = R + toLocalX(el.x, el.z) * scale;
        const ez = R + toLocalZ(el.x, el.z) * scale;
        ctx.fillRect(Math.round(ex - es * 0.5), Math.round(ez - es * 0.5), es, es);
        ctx.strokeRect(Math.round(ex - es * 0.5), Math.round(ez - es * 0.5), es, es);
      }
    }

    if (interior.patrons && interior.patrons.length) {
      const pr = Math.max(3, Math.round(W * 0.02));
      ctx.fillStyle = '#8ad2ff';
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = 1.5;
      for (let i = 0; i < interior.patrons.length; i++) {
        const pt = interior.patrons[i];
        if (!pt) continue;
        const ux = R + toLocalX(pt.x, pt.z) * scale;
        const uy = R + toLocalZ(pt.x, pt.z) * scale;
        ctx.beginPath();
        ctx.arc(ux, uy, pr, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
    }

    if (interior.keeper) {
      const kx = R + toLocalX(interior.keeper.x, interior.keeper.z) * scale;
      const kz = R + toLocalZ(interior.keeper.x, interior.keeper.z) * scale;
      const kr = Math.max(4, Math.round(W * 0.028));
      ctx.fillStyle = '#5cd675';
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(kx, kz - kr);
      ctx.lineTo(kx + kr, kz);
      ctx.lineTo(kx, kz + kr);
      ctx.lineTo(kx - kr, kz);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }

    const plx = R + toLocalX(px, pz) * scale;
    const plz = R + toLocalZ(px, pz) * scale;
    ctx.save();
    ctx.translate(plx, plz);
    ctx.rotate(-(pyaw - roomYaw));
    arrow(ctx, 0, 0, Math.max(7, Math.round(W * 0.055)));
    ctx.restore();

    const tagFont = Math.max(10, Math.round(W * 0.075));
    const roomTag = (interior.label ? String(interior.label).split('—')[0].trim().slice(0, 14) : strings.indoorTag).toUpperCase();
    ctx.font = `bold ${tagFont}px "Courier New", monospace`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 3;
    ctx.strokeStyle = '#090b0d';
    const tagY = circularClip ? Math.round(W - tagFont * 1.15) : Math.round(tagFont * 1.4);
    ctx.strokeText(roomTag, R, tagY);
    ctx.fillStyle = '#ffd23f';
    ctx.fillText(roomTag, R, tagY);

    ctx.restore();
    if (circularClip) {
      ctx.lineWidth = 4;
      ctx.strokeStyle = 'rgba(10,12,16,0.9)';
      ctx.beginPath();
      ctx.arc(R, R, R - 2, 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  /** G06: Pulsing golden/cyan PSX contract target diamond + ring. */
  function drawContractDiamond(ctx, x, y, r, nowMs) {
    const pulse = 0.5 + 0.5 * Math.sin((nowMs || 0) * 0.0085);
    const ringR = r * (1.35 + pulse * 0.7);
    ctx.save();
    ctx.beginPath();
    ctx.arc(x, y, ringR, 0, Math.PI * 2);
    ctx.lineWidth = Math.max(2.5, r * 0.45);
    ctx.strokeStyle = 'rgba(9, 11, 13, 0.78)';
    ctx.stroke();
    ctx.lineWidth = Math.max(1.4, r * 0.24);
    ctx.strokeStyle = pulse > 0.5 ? '#58f0ff' : '#ffd23f';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(x, y - r);
    ctx.lineTo(x + r, y);
    ctx.lineTo(x, y + r);
    ctx.lineTo(x - r, y);
    ctx.closePath();
    ctx.fillStyle = '#ffd23f';
    ctx.fill();
    ctx.lineWidth = Math.max(1.8, r * 0.28);
    ctx.strokeStyle = '#090b0d';
    ctx.stroke();

    const ir = r * 0.42;
    ctx.beginPath();
    ctx.moveTo(x, y - ir);
    ctx.lineTo(x + ir, y);
    ctx.lineTo(x, y + ir);
    ctx.lineTo(x - ir, y);
    ctx.closePath();
    ctx.fillStyle = pulse > 0.45 ? '#58f0ff' : '#fff5c0';
    ctx.fill();
    ctx.restore();
  }

  /** G06: Crisp directional chevron clamped to the circular minimap rim. */
  function drawContractEdgeChevron(ctx, R, ang, W, nowMs) {
    const pulse = 0.5 + 0.5 * Math.sin((nowMs || 0) * 0.0085);
    const edgeR = R - Math.max(9, Math.round(W * 0.068));
    const ex = R + Math.cos(ang) * edgeR;
    const ey = R + Math.sin(ang) * edgeR;
    const s = Math.max(6, Math.round(W * 0.052)) * (0.94 + pulse * 0.14);

    ctx.save();
    ctx.translate(ex, ey);
    ctx.rotate(ang);
    ctx.beginPath();
    ctx.moveTo(s, 0);
    ctx.lineTo(-s * 0.75, -s * 0.78);
    ctx.lineTo(-s * 0.26, 0);
    ctx.lineTo(-s * 0.75, s * 0.78);
    ctx.closePath();
    ctx.fillStyle = pulse > 0.5 ? '#ffd23f' : '#58f0ff';
    ctx.fill();
    ctx.lineWidth = Math.max(2, W * 0.012);
    ctx.lineJoin = 'miter';
    ctx.strokeStyle = '#090b0d';
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(s * 0.55, 0);
    ctx.lineTo(-s * 0.22, -s * 0.34);
    ctx.lineTo(-s * 0.02, 0);
    ctx.lineTo(-s * 0.22, s * 0.34);
    ctx.closePath();
    ctx.fillStyle = pulse > 0.5 ? '#58f0ff' : '#fff5c0';
    ctx.fill();
    ctx.restore();
  }

  /** G06: Draw contract target inside circular minimap or directional rim chevron when out of view. */
  function drawContractOverlayOnMinimap(ctx, W, yaw, nowMs) {
    const ct = last.contractTarget;
    if (!ct) return;
    const R = Math.round(W / 2);
    const k = W / view;
    worldToMapInto(ct.x, ct.z, MAP_PX, _ptScratch);
    const dx = (_ptScratch.u - tilePu) * (k / artPerM);
    const dz = (_ptScratch.v - tilePv) * (k / artPerM);
    const cosY = Math.cos(yaw);
    const sinY = Math.sin(yaw);
    const rx = dx * cosY - dz * sinY;
    const ry = dx * sinY + dz * cosY;
    const distPx = hypot2(rx, ry);
    const rimR = R - Math.max(12, Math.round(W * 0.095));

    if (distPx <= rimR) {
      ctx.save();
      ctx.beginPath();
      ctx.arc(R, R, R - 2, 0, Math.PI * 2);
      ctx.clip();
      drawContractDiamond(ctx, R + rx, R + ry, Math.max(5, Math.round(W * 0.042)), nowMs);
      ctx.restore();
    } else {
      drawContractEdgeChevron(ctx, R, Math.atan2(ry, rx), W, nowMs);
    }
  }

  function drawFull(nowMs) {
    if (last.interior) {
      drawInteriorFloorplan(fctx, MAP_PX, last.interior, last.x, last.z, last.yaw, false);
      return;
    }
    const ts = nowMs || (typeof performance !== 'undefined' ? performance.now() : Date.now());
    fctx.drawImage(fullArt, 0, 0);
    drawDynamicEntities(fctx, 1.0, ts, false);

    worldToMapInto(last.x, last.z, MAP_PX, _ptScratch);
    const pu = _ptScratch.u;
    const pv = _ptScratch.v;

    // G06: Subtle dashed GPS guide line + pulsing waypoint on full-screen map
    if (last.contractTarget) {
      const ct = last.contractTarget;
      worldToMapInto(ct.x, ct.z, MAP_PX, _ptScratch);
      const tu = _ptScratch.u;
      const tv = _ptScratch.v;

      fctx.save();
      fctx.setLineDash([7, 5]);
      fctx.lineDashOffset = -(ts * 0.02);
      fctx.lineCap = 'round';
      fctx.lineWidth = 3.2;
      fctx.strokeStyle = 'rgba(9, 11, 13, 0.72)';
      fctx.beginPath();
      fctx.moveTo(pu, pv);
      fctx.lineTo(tu, tv);
      fctx.stroke();

      fctx.lineWidth = 1.8;
      fctx.strokeStyle = 'rgba(88, 240, 255, 0.88)';
      fctx.beginPath();
      fctx.moveTo(pu, pv);
      fctx.lineTo(tu, tv);
      fctx.stroke();
      fctx.restore();

      drawContractDiamond(fctx, tu, tv, 7.5, ts);

      if (ct.label) {
        const lbl = String(ct.label).toUpperCase().slice(0, 22);
        const lx = Math.max(36, Math.min(MAP_PX - 36, Math.round(tu)));
        const ly = tv > 26 ? Math.round(tv - 18) : Math.round(tv + 18);
        fctx.save();
        fctx.font = 'bold 10px "Courier New", monospace';
        fctx.textAlign = 'center';
        fctx.textBaseline = 'middle';
        fctx.lineWidth = 3;
        fctx.lineJoin = 'round';
        fctx.strokeStyle = '#090b0d';
        fctx.strokeText(lbl, lx, ly);
        fctx.fillStyle = '#ffd23f';
        fctx.fillText(lbl, lx, ly);
        fctx.restore();
      }
    }

    fctx.save();
    fctx.translate(pu, pv);
    fctx.rotate(-last.yaw);
    arrow(fctx, 0, 0, 10);
    fctx.restore();
  }

  function redrawStaticTileLayer(x, z, yaw, W) {
    const R = Math.round(W / 2);
    const k = W / view;
    worldToMapInto(x, z, MAP_PX, _ptScratch);
    tilePu = _ptScratch.u;
    tilePv = _ptScratch.v;
    const sx = Math.max(0, Math.floor(tilePu - subHalfPx));
    const sy = Math.max(0, Math.floor(tilePv - subHalfPx));
    const ex = Math.min(MAP_PX, Math.ceil(tilePu + subHalfPx));
    const ey = Math.min(MAP_PX, Math.ceil(tilePv + subHalfPx));
    const sw = ex - sx;
    const sh = ey - sy;

    tileCtx.save();
    tileCtx.clearRect(0, 0, W, W);
    tileCtx.beginPath();
    tileCtx.arc(R, R, R - 2, 0, Math.PI * 2);
    tileCtx.clip();
    tileCtx.fillStyle = '#20384a';
    tileCtx.fillRect(0, 0, W, W);
    tileCtx.translate(R, R);
    tileCtx.rotate(yaw);
    tileCtx.scale(k / artPerM, k / artPerM);
    tileCtx.translate(-tilePu, -tilePv);
    tileCtx.imageSmoothingEnabled = false;
    if (sw > 0 && sh > 0) {
      tileCtx.drawImage(art, sx, sy, sw, sh, sx, sy, sw, sh);
    }
    tileCtx.restore();
  }

  function compositeMinimap(yaw, W, nowMs) {
    const R = Math.round(W / 2);
    const k = W / view;
    const invScale = artPerM / k;

    mctx.clearRect(0, 0, W, W);
    mctx.drawImage(tileCanvas, 0, 0);

    // Layer 2: Dynamic entities in rotated world space clipped to circular bezel
    mctx.save();
    mctx.beginPath();
    mctx.arc(R, R, R - 2, 0, Math.PI * 2);
    mctx.clip();
    mctx.translate(R, R);
    mctx.rotate(yaw);
    mctx.scale(k / artPerM, k / artPerM);
    mctx.translate(-tilePu, -tilePv);
    drawDynamicEntities(mctx, invScale, nowMs, true);
    mctx.restore();

    arrow(mctx, R, R, Math.round(W * 0.065));
    mctx.lineWidth = 4;
    mctx.strokeStyle = 'rgba(10,12,16,0.9)';
    mctx.beginPath();
    mctx.arc(R, R, R - 2, 0, Math.PI * 2);
    mctx.stroke();
    drawContractOverlayOnMinimap(mctx, W, yaw, nowMs);
  }

  function isHudHidden() {
    if (typeof document === 'undefined' || !document.body || !document.body.classList) return false;
    const cl = document.body.classList;
    return cl.contains('psx-title') || cl.contains('psx-photo-hide-hud');
  }

  /**
   * @param {number} x @param {number} z @param {number} yaw
   * @param {{ onFoot?: boolean, carX?: number, carZ?: number, hasCar?: boolean, doors?: any[], interior?: any, traffic?: any[], cars?: any[], police?: any[], ems?: any[], entities?: any[], contractTarget?: { x: number, z: number, label?: string } | null }} [extra]
   */
  function update(x, z, yaw, extra) {
    last.x = x; last.z = z; last.yaw = yaw;
    const onFoot = !!(extra && extra.onFoot);
    const activeInterior = resolveInterior(extra);
    last.onFoot = onFoot;
    last.hasCar = !!(extra && extra.hasCar);
    last.carX = extra && extra.carX !== undefined ? extra.carX : 0;
    last.carZ = extra && extra.carZ !== undefined ? extra.carZ : 0;
    last.doors = extra && extra.doors ? extra.doors : null;
    last.interior = activeInterior;
    last.traffic = extra ? (extra.traffic || extra.cars || null) : null;
    last.police = extra ? (extra.police || null) : null;
    last.ems = extra ? (extra.ems || extra.ambulance || null) : null;
    last.entities = extra ? (extra.entities || extra.targets || extra.ai || null) : null;
    const rawCt = extra && extra.contractTarget;
    last.contractTarget = (rawCt && Number.isFinite(rawCt.x) && Number.isFinite(rawCt.z)) ? rawCt : null;

    const fullOpen = !full.classList.contains('fm-hidden');
    if (isHudHidden() && !fullOpen) return;

    const isIndoor = !!activeInterior;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const W = mini.width;
    const meterPerPx = view / W;
    const playerMovedPx =
      hypot2(x - lastDrawnX, z - lastDrawnZ) >= meterPerPx ||
      Math.abs(yaw - lastDrawnYaw) * (W * 0.5) >= 1.0;

    const moved =
      artDirty ||
      isIndoor !== lastDrawnIndoor ||
      playerMovedPx;

    const entityDue = lastEntityMs < 0 || (now - lastEntityMs >= ENTITY_INTERVAL_MS);

    if (activeInterior) {
      if (!moved && !entityDue) return;
      if (moved && lastStaticMs >= 0 && !artDirty && isIndoor === lastDrawnIndoor && (now - lastStaticMs < STATIC_THROTTLE_MS)) {
        if (!entityDue) return;
      }
      artDirty = false;
      lastStaticMs = now;
      lastEntityMs = now;
      lastDrawnX = x; lastDrawnZ = z; lastDrawnYaw = yaw;
      lastDrawnIndoor = true;
      _prevEntCount = -1;
      drawInteriorFloorplan(mctx, W, activeInterior, x, z, yaw, true);
      if (fullOpen) drawFull(now);
      return;
    }

    // Outdoor 2-layer update:
    // 1. Static tile cache redrawn only on >= 1 px move/rotate or artDirty (throttled <= 30 Hz)
    let staticUpdated = false;
    if (moved && (lastStaticMs < 0 || artDirty || isIndoor !== lastDrawnIndoor || (now - lastStaticMs >= STATIC_THROTTLE_MS))) {
      artDirty = false;
      lastStaticMs = now;
      lastDrawnX = x; lastDrawnZ = z; lastDrawnYaw = yaw;
      lastDrawnIndoor = false;
      redrawStaticTileLayer(x, z, yaw, W);
      staticUpdated = true;
    }

    // 2. A45 / P68: Skip dynamic overlay redraw if player and nearby tracked vehicles moved < 1 px on minimap
    if (staticUpdated || entityDue) {
      const cullR = view * 0.56;
      const threshSq = meterPerPx * meterPerPx;
      let currCount = 0;
      let hasFlashing = false;
      const collectList = (arr, isFlash) => {
        if (!arr || !arr.length) return;
        for (let i = 0; i < arr.length && currCount < MAX_TRACKED_ENTS; i++) {
          const p = entityPos(arr[i]);
          if (!p) continue;
          if (Math.abs(p.x - x) > cullR || Math.abs(p.z - z) > cullR) continue;
          _currEntCoords[currCount * 2] = p.x;
          _currEntCoords[currCount * 2 + 1] = p.z;
          currCount++;
          if (isFlash) hasFlashing = true;
          else if (arr[i] && (arr[i].kind === 'police' || arr[i].kind === 'ems' || arr[i].type === 'police' || arr[i].type === 'ems')) {
            hasFlashing = true;
          }
        }
      };
      if (last.onFoot && last.hasCar && currCount < MAX_TRACKED_ENTS) {
        if (Math.abs(last.carX - x) <= cullR && Math.abs(last.carZ - z) <= cullR) {
          _currEntCoords[currCount * 2] = last.carX;
          _currEntCoords[currCount * 2 + 1] = last.carZ;
          currCount++;
        }
      }
      collectList(last.traffic, false);
      collectList(last.police, true);
      collectList(last.ems, true);
      collectList(last.entities, false);

      const flashBit = hasFlashing ? (((now / 220) | 0) & 1) : 0;
      const hasContract = !!last.contractTarget;
      const contractPulse = hasContract ? (((now / 120) | 0) & 15) : -1;
      const contractChanged =
        hasContract !== _prevContractActive ||
        (hasContract && (
          last.contractTarget.x !== _prevContractX ||
          last.contractTarget.z !== _prevContractZ ||
          contractPulse !== _prevContractPulse
        ));
      let entitiesMoved = staticUpdated || currCount !== _prevEntCount || (hasFlashing && flashBit !== _prevFlashBit) || contractChanged;
      if (!entitiesMoved) {
        for (let i = 0; i < currCount; i++) {
          const dx = _currEntCoords[i * 2] - _prevEntCoords[i * 2];
          const dz = _currEntCoords[i * 2 + 1] - _prevEntCoords[i * 2 + 1];
          if (dx * dx + dz * dz >= threshSq) {
            entitiesMoved = true;
            break;
          }
        }
      }

      if (entitiesMoved || fullOpen) {
        lastEntityMs = now;
        _prevEntCount = currCount;
        _prevFlashBit = flashBit;
        _prevContractActive = hasContract;
        _prevContractX = hasContract ? last.contractTarget.x : NaN;
        _prevContractZ = hasContract ? last.contractTarget.z : NaN;
        _prevContractPulse = contractPulse;
        for (let i = 0; i < currCount * 2; i++) _prevEntCoords[i] = _currEntCoords[i];
        compositeMinimap(lastDrawnYaw, W, now);
        if (fullOpen) drawFull(now);
      }
    }
  }

  function openFullMap() { full.classList.remove('fm-hidden'); drawFull(); }
  function closeFullMap() { full.classList.add('fm-hidden'); }
  const onKey = (e) => {
    if ((e.code === 'Escape' || e.code === 'KeyX') && !full.classList.contains('fm-hidden')) {
      closeFullMap();
      e.preventDefault();
      e.stopImmediatePropagation();
    }
  };
  const onCloseClick = (e) => { if (e) { e.stopPropagation(); e.preventDefault(); } closeFullMap(); };
  // B39: Refresh minimap/fullmap strings and invalidate visual cache on runtime language change
  const unsubLang = onLangChange(() => {
    strings = getStrings('minimap');
    closeBtn.textContent = strings.closeBtn;
    closeBtn.setAttribute('aria-label', strings.closeAria);
    hint.textContent = opts.touch ? strings.hintTouch : strings.hintDesktop;
    artDirty = true;
    lastStaticMs = -1;
    lastEntityMs = -1;
    if (!full.classList.contains('fm-hidden')) drawFull();
  });

  closeBtn.addEventListener('click', onCloseClick);
  closeBtn.addEventListener('touchend', onCloseClick);
  full.addEventListener('click', closeFullMap);
  window.addEventListener('keydown', onKey, true);

  return {
    update,
    openFullMap,
    closeFullMap,
    isFullMapOpen: () => !full.classList.contains('fm-hidden'),
    dispose() {
      disposed = true;
      unsubLang();
      if (sliceTimer) { clearTimeout(sliceTimer); sliceTimer = 0; }
      if (sliceIdleId && typeof window !== 'undefined' && typeof window.cancelIdleCallback === 'function') {
        window.cancelIdleCallback(sliceIdleId);
        sliceIdleId = 0;
      }
      window.removeEventListener('keydown', onKey, true);
      closeBtn.removeEventListener('click', onCloseClick);
      closeBtn.removeEventListener('touchend', onCloseClick);
      full.removeEventListener('click', closeFullMap);
      mini.remove();
      full.remove();
    },
  };
}
