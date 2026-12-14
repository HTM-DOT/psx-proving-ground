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
  const view = 700; // metres across the minimap

  const mini = document.createElement('canvas');
  mini.id = 'psx-minimap';
  // Exact 256x256 buffer (2.0x integer scale over 128x128 CSS px on desktop; 128x128 on touch)
  mini.width = mini.height = opts.touch ? 128 : 256;
  hudRoot.appendChild(mini);
  const mctx = mini.getContext('2d');

  const full = document.createElement('div');
  full.id = 'psx-fullmap';
  full.className = 'fm-hidden';
  const fcanvas = document.createElement('canvas');
  fcanvas.width = fcanvas.height = MAP_PX;
  const hint = document.createElement('div');
  hint.className = 'fm-hint';
  hint.textContent = opts.touch ? 'TAP TO CLOSE' : 'MAP — ESC TO CLOSE';
  full.appendChild(fcanvas);
  full.appendChild(hint);
  hudRoot.appendChild(full);
  const fctx = fcanvas.getContext('2d');
  const last = { x: 0, z: 0, yaw: 0 };
  let lastDrawMs = -1;
  let lastDrawnX = 1e9, lastDrawnZ = 1e9, lastDrawnYaw = 1e9;

  function arrow(ctx, x, y, s) {
    ctx.beginPath(); ctx.moveTo(x, y - s); ctx.lineTo(x + s * 0.7, y + s * 0.8); ctx.lineTo(x, y + s * 0.35); ctx.lineTo(x - s * 0.7, y + s * 0.8); ctx.closePath();
    ctx.fillStyle = '#ffd23f'; ctx.fill(); ctx.lineWidth = 2; ctx.strokeStyle = '#111'; ctx.stroke();
  }

  function drawFull() {
    fctx.drawImage(art, 0, 0);
    drawSettlementNames(fctx, region, MAP_PX);
    const p = worldToMap(last.x, last.z, MAP_PX);
    fctx.save(); fctx.translate(p.u, p.v); fctx.rotate(-last.yaw); arrow(fctx, 0, 0, 14); fctx.restore();
  }

  function update(x, z, yaw) {
    last.x = x; last.z = z; last.yaw = yaw;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const moved = Math.abs(x - lastDrawnX) > 0.05 || Math.abs(z - lastDrawnZ) > 0.05 || Math.abs(yaw - lastDrawnYaw) > 0.002;
    if (lastDrawMs >= 0 && !moved) return;
    if (lastDrawMs >= 0 && (now - lastDrawMs < 15.5)) return; // smooth 60 Hz cap
    lastDrawMs = now; lastDrawnX = x; lastDrawnZ = z; lastDrawnYaw = yaw;
    const W = mini.width, R = Math.round(W / 2);
    const k = W / view; // canvas px per metre
    const p = worldToMap(x, z, MAP_PX), artPerM = MAP_PX / (2 * HALF);
    const pu = Math.round(p.u * 2) * 0.5, pv = Math.round(p.v * 2) * 0.5;
    mctx.save();
    mctx.clearRect(0, 0, W, W);
    mctx.beginPath(); mctx.arc(R, R, R - 2, 0, Math.PI * 2); mctx.clip();
    mctx.fillStyle = '#20384a'; mctx.fillRect(0, 0, W, W);
    // heading up: rotate the world by the car's yaw around the integer centre
    mctx.translate(R, R); mctx.rotate(yaw); mctx.scale(k / artPerM, k / artPerM); mctx.translate(-pu, -pv);
    mctx.imageSmoothingEnabled = false;
    mctx.drawImage(art, 0, 0);
    mctx.restore();
    arrow(mctx, R, R, Math.round(W * 0.065));
    mctx.lineWidth = 4; mctx.strokeStyle = 'rgba(10,12,16,0.9)';
    mctx.beginPath(); mctx.arc(R, R, R - 2, 0, Math.PI * 2); mctx.stroke();
    if (!full.classList.contains('fm-hidden')) drawFull();
  }

  function openFullMap() { full.classList.remove('fm-hidden'); drawFull(); }
  function closeFullMap() { full.classList.add('fm-hidden'); }
  const onKey = (e) => { if (e.code === 'Escape' && !full.classList.contains('fm-hidden')) { closeFullMap(); e.stopPropagation(); } };
  full.addEventListener('click', closeFullMap);
  window.addEventListener('keydown', onKey, true);

  return {
    update,
    openFullMap,
    closeFullMap,
    isFullMapOpen: () => !full.classList.contains('fm-hidden'),
    dispose() { window.removeEventListener('keydown', onKey, true); mini.remove(); full.remove(); },
  };
}
