// Minimap and full-screen map of the open world, rasterized at 512x512 in time-sliced chunks,
// plus automatic interior floorplan mode when inside a building (PROP-098, PROP-107, PROP-108).

const HALF = 4500;
const DEFAULT_MAP_PX = 512;
const ROAD_STYLE = {
  highway: ['#f2c14e', 5], ring: ['#e8e2cf', 4], avenue: ['#d9d4c4', 3],
  street: ['#bdb8aa', 2], rural: ['#cfc39a', 2], dirt: ['#8f7a55', 1],
};

const I18N = {
  en: {
    closeBtn: '[X] CLOSE',
    closeAria: 'Close map',
    hintTouch: 'TAP TO CLOSE',
    hintDesktop: 'MAP — ESC OR [X] TO CLOSE',
    indoorTag: 'INDOOR',
    exitTag: 'EXIT',
  },
  pt: {
    closeBtn: '[X] FECHAR',
    closeAria: 'Fechar mapa',
    hintTouch: 'TOQUE PARA FECHAR',
    hintDesktop: 'MAPA — ESC OU [X] PARA FECHAR',
    indoorTag: 'INTERIOR',
    exitTag: 'SAIDA',
  },
};

function getLangStrings() {
  const raw = (typeof window !== 'undefined' && window.__PSX_LANG__) || 'en';
  return String(raw).toLowerCase().startsWith('pt') ? I18N.pt : I18N.en;
}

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

/** Synchronous base-map rasterizer (defaults to 512x512). */
function renderRegionBase(region, sizePx = DEFAULT_MAP_PX) {
  const c = document.createElement('canvas');
  c.width = c.height = sizePx;
  const ctx = c.getContext('2d');
  const t = region.terrain;
  const img = ctx.createImageData(sizePx, sizePx);
  const data = img.data;
  const invSize = (2 * HALF) / sizePx;
  for (let py = 0; py < sizePx; py++) {
    const z = py * invSize - HALF;
    const rowOff = py * sizePx;
    for (let px = 0; px < sizePx; px++) {
      const x = px * invSize - HALF;
      shadeTerrainPixel(t.sample(x, z), data, (rowOff + px) * 4);
    }
  }
  ctx.putImageData(img, 0, 0);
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
  targetCtx.imageSmoothingEnabled = true;
  targetCtx.drawImage(tmp, 0, 0, sizePx, sizePx);
  targetCtx.imageSmoothingEnabled = false;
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
 * Round HUD minimap that turns with the car (or switches to interior floorplan indoors),
 * plus a full-screen map. Uses 512x512 time-sliced rasterization (PROP-098, PROP-107).
 * @param {any} region @param {HTMLElement} hudRoot @param {{touch?: boolean}} [opts]
 */
export function createMinimap(region, hudRoot, opts = {}) {
  const MAP_PX = DEFAULT_MAP_PX; // PROP-098: 512x512 (4x fewer terrain samples than 1024x1024)
  const strings = getLangStrings();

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

  // PROP-098: Time-sliced progressive 512x512 refinement (<= 5 ms budget per idle slice)
  let disposed = false;
  let sliceTimer = 0;
  let sliceIdleId = 0;
  let artDirty = false;
  const hiImg = artCtx.createImageData(MAP_PX, MAP_PX);
  const hiData = hiImg.data;
  const invSize = (2 * HALF) / MAP_PX;
  const terrain = region.terrain;
  let nextRow = 0;

  function scheduleSlice() {
    if (disposed || nextRow >= MAP_PX) return;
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
      ? Math.max(2, Math.min(6, deadline.timeRemaining() - 1))
      : 4.5;

    while (nextRow < MAP_PX) {
      const z = nextRow * invSize - HALF;
      const rowOff = nextRow * MAP_PX;
      for (let px = 0; px < MAP_PX; px++) {
        const x = px * invSize - HALF;
        shadeTerrainPixel(terrain.sample(x, z), hiData, (rowOff + px) * 4);
      }
      nextRow++;
      if ((nextRow & 7) === 0) {
        const elapsed = (typeof performance !== 'undefined' ? performance.now() : Date.now()) - t0;
        if (elapsed >= budgetMs) break;
      }
    }

    if (nextRow >= MAP_PX) {
      artCtx.putImageData(hiImg, 0, 0);
      drawSettlementsAndRoads(artCtx, region, MAP_PX);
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

  const last = { x: 0, z: 0, yaw: 0, onFoot: false, carX: 0, carZ: 0, hasCar: false, doors: null, interior: null };
  const _ptScratch = { u: 0, v: 0 };
  let lastDrawMs = -1;
  let lastDrawnX = 1e9, lastDrawnZ = 1e9, lastDrawnYaw = 1e9;
  let lastDrawnOnFoot = false;
  let lastDrawnIndoor = false;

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

  /**
   * PROP-107: Interior floorplan renderer for both the circular minimap and full-screen map.
   * Transforms world coordinates into room-local space so walls, furniture, exit door,
   * keeper, patrons, and the player arrow render cleanly without city-map bleed.
   */
  function drawInteriorFloorplan(ctx, W, interior, px, pz, pyaw, circularClip) {
    const R = Math.round(W / 2);
    const cx = (interior.centre && interior.centre.x) || 0;
    const cz = (interior.centre && interior.centre.z) || 0;
    const roomW = Math.max(4, (interior.size && interior.size.W) || 10);
    const roomD = Math.max(4, (interior.size && interior.size.D) || 10);
    const roomYaw = interior.yaw || 0;
    const cosY = Math.cos(roomYaw);
    const sinY = Math.sin(roomYaw);

    // Map world (wx, wz) into room-local (lx, lz)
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

    // Blueprint slate backdrop
    ctx.fillStyle = '#11161d';
    ctx.fillRect(0, 0, W, W);

    // Subtle 2m grid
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

    // Room floor & walls
    const rw = roomW * scale;
    const rd = roomD * scale;
    const rx0 = Math.round(R - rw * 0.5);
    const ry0 = Math.round(R - rd * 0.5);
    ctx.fillStyle = '#1d2631';
    ctx.fillRect(rx0, ry0, Math.round(rw), Math.round(rd));
    ctx.strokeStyle = '#9db4c8';
    ctx.lineWidth = Math.max(2, Math.round(W / 96));
    ctx.strokeRect(rx0, ry0, Math.round(rw), Math.round(rd));

    // Interior furniture / props / partition walls
    const blocks = interior.placedAABBs || interior.colliders;
    if (blocks && blocks.length) {
      ctx.fillStyle = '#2d3a48';
      ctx.strokeStyle = '#5f768c';
      ctx.lineWidth = 1;
      for (let i = 0; i < blocks.length; i++) {
        const b = blocks[i];
        if (!b) continue;
        // Support both { minX, maxX, minZ, maxZ } and { x, z, hx, hz }
        const bx = b.x !== undefined ? b.x : (b.minX !== undefined ? (b.minX + b.maxX) * 0.5 : null);
        const bz = b.z !== undefined ? b.z : (b.minZ !== undefined ? (b.minZ + b.maxZ) * 0.5 : null);
        const bhx = b.hx !== undefined ? b.hx : (b.minX !== undefined ? (b.maxX - b.minX) * 0.5 : 0.4);
        const bhz = b.hz !== undefined ? b.hz : (b.minZ !== undefined ? (b.maxZ - b.minZ) * 0.5 : 0.4);
        if (bx === null || bz === null) continue;
        // Skip outer boundary wall colliders larger than the room itself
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

    // Exit door marker
    if (interior.exit) {
      const ex = R + toLocalX(interior.exit.x, interior.exit.z) * scale;
      const ez = R + toLocalZ(interior.exit.x, interior.exit.z) * scale;
      const ds = Math.max(6, Math.round(W * 0.045));
      ctx.fillStyle = '#5ee8b7';
      ctx.strokeStyle = '#090b0d';
      ctx.lineWidth = 2;
      ctx.fillRect(Math.round(ex - ds), Math.round(ez - ds * 0.5), ds * 2, ds);
      ctx.strokeRect(Math.round(ex - ds), Math.round(ez - ds * 0.5), ds * 2, ds);
    }

    // Elevators (cyan markers)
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

    // Patrons (light-blue dots)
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

    // Shopkeeper / host (bright green diamond)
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

    // Player arrow in room-local space
    const plx = R + toLocalX(px, pz) * scale;
    const plz = R + toLocalZ(px, pz) * scale;
    ctx.save();
    ctx.translate(plx, plz);
    ctx.rotate(-(pyaw - roomYaw));
    arrow(ctx, 0, 0, Math.max(7, Math.round(W * 0.055)));
    ctx.restore();

    // Compact crisp room tag (>= 9px integer)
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

  function drawFull() {
    if (last.interior) {
      drawInteriorFloorplan(fctx, MAP_PX, last.interior, last.x, last.z, last.yaw, false);
      return;
    }
    fctx.drawImage(fullArt, 0, 0);
    if (last.onFoot && last.hasCar) {
      worldToMapInto(last.carX, last.carZ, MAP_PX, _ptScratch);
      carMarker(fctx, _ptScratch.u, _ptScratch.v, 6);
    }
    worldToMapInto(last.x, last.z, MAP_PX, _ptScratch);
    fctx.save();
    fctx.translate(_ptScratch.u, _ptScratch.v);
    fctx.rotate(-last.yaw);
    arrow(fctx, 0, 0, 10);
    fctx.restore();
  }

  function isHudHidden() {
    if (typeof document === 'undefined' || !document.body || !document.body.classList) return false;
    const cl = document.body.classList;
    return cl.contains('psx-title') || cl.contains('psx-photo-hide-hud');
  }

  /**
   * @param {number} x @param {number} z @param {number} yaw
   * @param {{ onFoot?: boolean, carX?: number, carZ?: number, hasCar?: boolean, doors?: any[], interior?: any }} [extra]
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

    const fullOpen = !full.classList.contains('fm-hidden');
    if (isHudHidden() && !fullOpen) return;

    const isIndoor = !!activeInterior;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const moved =
      artDirty ||
      isIndoor !== lastDrawnIndoor ||
      Math.abs(x - lastDrawnX) > 0.05 ||
      Math.abs(z - lastDrawnZ) > 0.05 ||
      Math.abs(yaw - lastDrawnYaw) > 0.002 ||
      onFoot !== lastDrawnOnFoot;
    if (lastDrawMs >= 0 && !moved) return;
    if (lastDrawMs >= 0 && !artDirty && isIndoor === lastDrawnIndoor && (now - lastDrawMs < 33)) return;

    artDirty = false;
    lastDrawMs = now;
    lastDrawnX = x; lastDrawnZ = z; lastDrawnYaw = yaw;
    lastDrawnOnFoot = onFoot;
    lastDrawnIndoor = isIndoor;

    const W = mini.width;
    if (activeInterior) {
      drawInteriorFloorplan(mctx, W, activeInterior, x, z, yaw, true);
      if (fullOpen) drawFull();
      return;
    }

    const R = Math.round(W / 2);
    const k = W / view; // canvas px per metre
    worldToMapInto(x, z, MAP_PX, _ptScratch);
    const pu = Math.round(_ptScratch.u * 2) * 0.5;
    const pv = Math.round(_ptScratch.v * 2) * 0.5;
    const sx = Math.max(0, Math.floor(pu - subHalfPx));
    const sy = Math.max(0, Math.floor(pv - subHalfPx));
    const ex = Math.min(MAP_PX, Math.ceil(pu + subHalfPx));
    const ey = Math.min(MAP_PX, Math.ceil(pv + subHalfPx));
    const sw = ex - sx;
    const sh = ey - sy;

    mctx.save();
    mctx.clearRect(0, 0, W, W);
    mctx.beginPath(); mctx.arc(R, R, R - 2, 0, Math.PI * 2); mctx.clip();
    mctx.fillStyle = '#20384a'; mctx.fillRect(0, 0, W, W);
    // heading up: rotate the world by the player/car yaw around the integer centre
    mctx.translate(R, R); mctx.rotate(yaw); mctx.scale(k / artPerM, k / artPerM); mctx.translate(-pu, -pv);
    mctx.imageSmoothingEnabled = false;
    if (sw > 0 && sh > 0) {
      mctx.drawImage(art, sx, sy, sw, sh, sx, sy, sw, sh);
    }
    if (onFoot) {
      const invScale = artPerM / k;
      if (last.doors && last.doors.length) {
        const doorSz = Math.max(1.0, 4.5 * invScale);
        mctx.fillStyle = '#5ee8b7';
        mctx.strokeStyle = '#111';
        mctx.lineWidth = Math.max(0.4, 1.2 * invScale);
        for (let i = 0; i < last.doors.length; i++) {
          const d = last.doors[i];
          if (!d) continue;
          worldToMapInto(d.x, d.z, MAP_PX, _ptScratch);
          mctx.fillRect(_ptScratch.u - doorSz * 0.5, _ptScratch.v - doorSz * 0.5, doorSz, doorSz);
          mctx.strokeRect(_ptScratch.u - doorSz * 0.5, _ptScratch.v - doorSz * 0.5, doorSz, doorSz);
        }
      }
      if (last.hasCar) {
        worldToMapInto(last.carX, last.carZ, MAP_PX, _ptScratch);
        carMarker(mctx, _ptScratch.u, _ptScratch.v, Math.max(1.4, 7.0 * invScale));
      }
    }
    mctx.restore();
    arrow(mctx, R, R, Math.round(W * 0.065));
    mctx.lineWidth = 4; mctx.strokeStyle = 'rgba(10,12,16,0.9)';
    mctx.beginPath(); mctx.arc(R, R, R - 2, 0, Math.PI * 2); mctx.stroke();
    if (fullOpen) drawFull();
  }

  function openFullMap() { full.classList.remove('fm-hidden'); drawFull(); }
  function closeFullMap() { full.classList.add('fm-hidden'); }
  const onKey = (e) => { if (e.code === 'Escape' && !full.classList.contains('fm-hidden')) { closeFullMap(); e.stopPropagation(); } };
  const onCloseClick = (e) => { if (e) { e.stopPropagation(); e.preventDefault(); } closeFullMap(); };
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
