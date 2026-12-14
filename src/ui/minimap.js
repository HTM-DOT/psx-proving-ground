// Minimap and full-screen map of the open world, drawn once into a canvas from the region data.

const HALF = 4500;
const ROAD_STYLE = {
  highway: ['#f2c14e', 5], ring: ['#e8e2cf', 4], avenue: ['#d9d4c4', 3],
  street: ['#bdb8aa', 2], rural: ['#cfc39a', 2], dirt: ['#8f7a55', 1],
};

/** World metres (±4500) to canvas pixels [0, sizePx]; +x right, +z down. */
export function worldToMap(x, z, sizePx) {
  return { u: ((x + HALF) / (2 * HALF)) * sizePx, v: ((z + HALF) / (2 * HALF)) * sizePx };
}

/** @param {any} region @param {number} sizePx */
export function renderRegionMap(region, sizePx) {
  const c = renderRegionBase(region, sizePx);
  drawSettlementNames(c.getContext('2d'), region, sizePx);
  return c;
}

/** Sea, land and roads, without names (the minimap turns, names would turn with it). */
function renderRegionBase(region, sizePx) {
  const c = document.createElement('canvas');
  c.width = c.height = sizePx;
  const ctx = c.getContext('2d');
  const t = region.terrain;
  // terrain: one sample per pixel block, sea blue, land shaded by height
  const img = ctx.createImageData(sizePx, sizePx);
  for (let py = 0; py < sizePx; py++) {
    for (let px = 0; px < sizePx; px++) {
      const x = (px / sizePx) * 2 * HALF - HALF, z = (py / sizePx) * 2 * HALF - HALF;
      const h = t.sample(x, z);
      let r, g, b;
      if (h < 0.4) { const d = Math.min(1, -h / 20); r = 40 - 20 * d; g = 78 - 30 * d; b = 110 - 30 * d; }
      else if (h < 3) { r = 196; g = 184; b = 140; }
      else { const k = Math.min(1, h / 320); r = 78 + 90 * k; g = 104 + 60 * k; b = 62 + 90 * k; }
      const i = (py * sizePx + px) * 4;
      img.data[i] = r; img.data[i + 1] = g; img.data[i + 2] = b; img.data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  // settlements as soft grey patches under the roads
  for (const s of region.roads.settlements) {
    const p = worldToMap(s.x, s.z, sizePx);
    ctx.fillStyle = s.kind === 'metro' ? 'rgba(120,120,128,0.55)' : 'rgba(120,120,128,0.35)';
    ctx.beginPath(); ctx.arc(p.u, p.v, (s.radius / (2 * HALF)) * sizePx * 0.8, 0, Math.PI * 2); ctx.fill();
  }
  const scale = sizePx / 512;
  for (const kind of ['dirt', 'rural', 'street', 'avenue', 'ring', 'highway']) {
    const [col, w] = ROAD_STYLE[kind];
    ctx.strokeStyle = col; ctx.lineWidth = Math.max(1, w * scale * 0.5); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath();
    for (const e of region.roads.edges) {
      if (e.kind !== kind) continue;
      e.pts.forEach((pt, i) => { const p = worldToMap(pt.x, pt.z, sizePx); if (i) ctx.lineTo(p.u, p.v); else ctx.moveTo(p.u, p.v); });
    }
    ctx.stroke();
  }
  return c;
}

function drawSettlementNames(ctx, region, sizePx) {
  const scale = sizePx / 512;
  ctx.font = `bold ${Math.round(11 * scale)}px "Courier New", monospace`;
  ctx.textAlign = 'center';
  for (const s of region.roads.settlements) {
    const p = worldToMap(s.x, s.z, sizePx);
    ctx.lineWidth = 3; ctx.strokeStyle = '#111'; ctx.strokeText(s.name.toUpperCase(), p.u, p.v);
    ctx.fillStyle = '#f4f6f8'; ctx.fillText(s.name.toUpperCase(), p.u, p.v);
  }
}

/**
 * Round HUD minimap that turns with the car, plus a full-screen map.
 * @param {any} region @param {HTMLElement} hudRoot @param {{touch?: boolean}} [opts]
 */
export function createMinimap(region, hudRoot, opts = {}) {
  const MAP_PX = 1024;
  const art = renderRegionBase(region, MAP_PX);
  // PROP-93: pre-bake settlement names once onto fullArt so drawFull() does a single blit
  const fullArt = document.createElement('canvas');
  fullArt.width = fullArt.height = MAP_PX;
  const fullArtCtx = fullArt.getContext('2d');
  fullArtCtx.drawImage(art, 0, 0);
  drawSettlementNames(fullArtCtx, region, MAP_PX);

  const view = 700; // metres across the minimap
  const artPerM = MAP_PX / (2 * HALF);
  const subHalfPx = Math.ceil((view * 0.78) * artPerM);

  const mini = document.createElement('canvas');
  mini.id = 'psx-minimap';
  // Exact 256x256 buffer (2.0x integer scale over 128x128 CSS px on desktop; 128x128 on touch)
  mini.width = mini.height = opts.touch ? 128 : 256;
  hudRoot.appendChild(mini);
  const mctx = mini.getContext('2d');

  // PROP-92: elevate #psx-fullmap to document.body with pointer-events: auto & explicit [X] FECHAR button
  const full = document.createElement('div');
  full.id = 'psx-fullmap';
  full.className = 'fm-hidden';
  const closeBtn = document.createElement('button');
  closeBtn.type = 'button';
  closeBtn.className = 'fm-close';
  closeBtn.textContent = '[X] FECHAR';
  closeBtn.setAttribute('aria-label', 'Fechar mapa');
  const fcanvas = document.createElement('canvas');
  fcanvas.width = fcanvas.height = MAP_PX;
  const hint = document.createElement('div');
  hint.className = 'fm-hint';
  hint.textContent = opts.touch ? 'TOQUE PARA FECHAR' : 'MAPA — ESC OU [X] PARA FECHAR';
  full.appendChild(closeBtn);
  full.appendChild(fcanvas);
  full.appendChild(hint);
  const fullHost = (typeof document !== 'undefined' && document.body) ? document.body : hudRoot;
  fullHost.appendChild(full);
  const fctx = fcanvas.getContext('2d');

  const last = { x: 0, z: 0, yaw: 0, onFoot: false, carX: 0, carZ: 0, hasCar: false, doors: null };
  let lastDrawMs = -1;
  let lastDrawnX = 1e9, lastDrawnZ = 1e9, lastDrawnYaw = 1e9;
  let lastDrawnOnFoot = false;

  function arrow(ctx, x, y, s) {
    ctx.beginPath(); ctx.moveTo(x, y - s); ctx.lineTo(x + s * 0.7, y + s * 0.8); ctx.lineTo(x, y + s * 0.35); ctx.lineTo(x - s * 0.7, y + s * 0.8); ctx.closePath();
    ctx.fillStyle = '#ffd23f'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#111'; ctx.stroke();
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

  function drawFull() {
    fctx.drawImage(fullArt, 0, 0);
    if (last.onFoot && last.hasCar) {
      const cp = worldToMap(last.carX, last.carZ, MAP_PX);
      carMarker(fctx, cp.u, cp.v, 10);
    }
    const p = worldToMap(last.x, last.z, MAP_PX);
    fctx.save(); fctx.translate(p.u, p.v); fctx.rotate(-last.yaw); arrow(fctx, 0, 0, 14); fctx.restore();
  }

  function isHudHidden() {
    if (typeof document === 'undefined' || !document.body || !document.body.classList) return false;
    const cl = document.body.classList;
    return cl.contains('psx-title') || cl.contains('psx-photo-hide-hud');
  }

  /**
   * @param {number} x @param {number} z @param {number} yaw
   * @param {{ onFoot?: boolean, carX?: number, carZ?: number, hasCar?: boolean, doors?: any[] }} [extra]
   */
  function update(x, z, yaw, extra) {
    last.x = x; last.z = z; last.yaw = yaw;
    const onFoot = !!(extra && extra.onFoot);
    last.onFoot = onFoot;
    last.hasCar = !!(extra && extra.hasCar);
    last.carX = extra && extra.carX !== undefined ? extra.carX : 0;
    last.carZ = extra && extra.carZ !== undefined ? extra.carZ : 0;
    last.doors = extra && extra.doors ? extra.doors : null;

    // PROP-93: pause minimap canvas redraws when HUD is hidden
    const fullOpen = !full.classList.contains('fm-hidden');
    if (isHudHidden() && !fullOpen) return;

    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const moved = Math.abs(x - lastDrawnX) > 0.05 || Math.abs(z - lastDrawnZ) > 0.05 || Math.abs(yaw - lastDrawnYaw) > 0.002 || onFoot !== lastDrawnOnFoot;
    if (lastDrawMs >= 0 && !moved) return;
    // PROP-93: throttle minimap to 33 ms (~30 Hz)
    if (lastDrawMs >= 0 && (now - lastDrawMs < 33)) return;
    lastDrawMs = now; lastDrawnX = x; lastDrawnZ = z; lastDrawnYaw = yaw; lastDrawnOnFoot = onFoot;

    const W = mini.width, R = Math.round(W / 2);
    const k = W / view; // canvas px per metre
    const p = worldToMap(x, z, MAP_PX);
    const pu = Math.round(p.u * 2) * 0.5, pv = Math.round(p.v * 2) * 0.5;
    // PROP-93: sub-rect blit instead of copying the full 1024x1024 map canvas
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
    // PROP-92: when on foot, mark nearby shop doors and the player's parked car
    if (onFoot) {
      const invScale = artPerM / k;
      if (last.doors && last.doors.length) {
        const doorSz = Math.max(1.2, 4.5 * invScale);
        mctx.fillStyle = '#5ee8b7';
        mctx.strokeStyle = '#111';
        mctx.lineWidth = Math.max(0.4, 1.2 * invScale);
        for (let i = 0; i < last.doors.length; i++) {
          const d = last.doors[i];
          if (!d) continue;
          const dp = worldToMap(d.x, d.z, MAP_PX);
          mctx.fillRect(dp.u - doorSz * 0.5, dp.v - doorSz * 0.5, doorSz, doorSz);
          mctx.strokeRect(dp.u - doorSz * 0.5, dp.v - doorSz * 0.5, doorSz, doorSz);
        }
      }
      if (last.hasCar) {
        const cp = worldToMap(last.carX, last.carZ, MAP_PX);
        carMarker(mctx, cp.u, cp.v, Math.max(1.8, 7.0 * invScale));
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
      window.removeEventListener('keydown', onKey, true);
      closeBtn.removeEventListener('click', onCloseClick);
      closeBtn.removeEventListener('touchend', onCloseClick);
      full.removeEventListener('click', closeFullMap);
      mini.remove();
      full.remove();
    },
  };
}
