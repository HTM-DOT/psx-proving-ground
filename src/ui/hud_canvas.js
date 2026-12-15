import { clamp } from '../shared/math.js';
import { getStrings, onLangChange } from './i18n.js';

// PROP-099 / PROP-107 / PROP-108 / A43 / A44: Procedural PSX Pixel HUD
// - 2-pass strokeText/fillText (zero shadowBlur, zero 9x fillText)
// - Integer 1:1 pixel canvases with >= 9px typography floor
// - Flat primitive dirty checking (zero per-tick string allocations)
// - Compact chassis wireframe telemetry panel (legacy duplicate minimap removed)
// - F3 / Shift+H toggled <= 2 Hz perf telemetry overlay driven by updateHUD (no duplicate rAF)

function makePixelCanvas(w, h, cssW, cssH) {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  c.style.width = (cssW || w) + 'px';
  c.style.height = (cssH || h) + 'px';
  c.style.imageRendering = 'pixelated';
  c.style.display = 'block';
  const ctx = c.getContext('2d');
  ctx.imageSmoothingEnabled = false;
  return { canvas: c, ctx: ctx };
}

let _carbonPattern = null;
function getCarbonPattern(ctx) {
  if (_carbonPattern) return _carbonPattern;
  const p = document.createElement('canvas');
  p.width = 4;
  p.height = 4;
  const pc = p.getContext('2d');
  pc.fillStyle = '#1f2328';
  pc.fillRect(0, 0, 4, 4);
  pc.fillStyle = '#2d333b';
  pc.fillRect(0, 0, 2, 2);
  pc.fillRect(2, 2, 2, 2);
  pc.fillStyle = '#16191d';
  pc.fillRect(2, 0, 2, 2);
  pc.fillRect(0, 2, 2, 2);
  _carbonPattern = ctx.createPattern(p, 'repeat');
  return _carbonPattern;
}

/**
 * PROP-099: Crisp 2-pass strokeText + fillText (no shadowBlur, no 9x fillText loop).
 * Enforces integer coordinates for sharp PSX pixel legibility.
 */
function drawOutlinedText(ctx, text, x, y, fill, align, font, outlineW) {
  ctx.font = font || 'bold 9px "Courier New", monospace';
  ctx.textAlign = align || 'left';
  ctx.textBaseline = 'middle';
  const rx = Math.round(x);
  const ry = Math.round(y);
  ctx.lineJoin = 'round';
  ctx.miterLimit = 2;
  ctx.lineWidth = Math.max(2, (outlineW || 1) * 2);
  ctx.strokeStyle = '#090b0d';
  ctx.strokeText(text, rx, ry);
  ctx.fillStyle = fill || '#f4f6f8';
  ctx.fillText(text, rx, ry);
}

function drawBeveledPoly(ctx, pts, fillStyle, borderOuter, hiColor, loColor) {
  ctx.save();
  ctx.beginPath();
  ctx.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length; i++) {
    ctx.lineTo(pts[i][0], pts[i][1]);
  }
  ctx.closePath();
  ctx.fillStyle = fillStyle;
  ctx.fill();

  ctx.lineWidth = 2;
  ctx.strokeStyle = hiColor || '#9aa4b0';
  ctx.stroke();

  ctx.lineWidth = 1;
  ctx.strokeStyle = borderOuter || '#0a0c0e';
  ctx.stroke();
  ctx.restore();
  void loColor;
}

function drawRivet(ctx, x, y) {
  ctx.fillStyle = '#0e1114';
  ctx.fillRect(x - 1, y - 1, 3, 3);
  ctx.fillStyle = '#8e98a4';
  ctx.fillRect(x, y, 1, 1);
}

/**
 * F08: Crisp 5-point retro PSX star polygon with dark 2px outline.
 */
function drawPixelStar(ctx, cx, cy, rOuter, rInner, fill, stroke) {
  ctx.save();
  ctx.beginPath();
  for (let i = 0; i < 10; i++) {
    const r = (i & 1) === 0 ? rOuter : rInner;
    const ang = -Math.PI * 0.5 + (i * Math.PI) / 5;
    const x = cx + Math.cos(ang) * r;
    const y = cy + Math.sin(ang) * r;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  }
  ctx.closePath();
  ctx.lineJoin = 'miter';
  ctx.lineWidth = 2;
  ctx.strokeStyle = stroke || '#090b0d';
  ctx.stroke();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.restore();
}

/**
 * Draws each procedural 32x32 pixel-art icon for the top-left HUD tiles.
 */
function drawPixelIcon32(ctx, kind, active) {
  ctx.clearRect(0, 0, 32, 32);
  ctx.imageSmoothingEnabled = false;

  if (kind === 'car') {
    ctx.fillStyle = '#111418';
    ctx.fillRect(4, 15, 24, 9);
    ctx.fillRect(8, 10, 16, 6);
    ctx.fillStyle = '#dce4ec';
    ctx.fillRect(5, 16, 22, 6);
    ctx.fillRect(9, 11, 14, 5);
    ctx.fillStyle = '#8b97a6';
    ctx.fillRect(5, 20, 22, 2);
    ctx.fillStyle = '#2b3e50';
    ctx.fillRect(10, 12, 8, 4);
    ctx.fillStyle = '#5a7f9e';
    ctx.fillRect(11, 12, 3, 2);
    ctx.fillStyle = '#b4c0cc';
    ctx.fillRect(23, 12, 4, 2);
    ctx.fillStyle = '#ffe878';
    ctx.fillRect(5, 17, 3, 2);
    ctx.fillStyle = '#101215';
    ctx.fillRect(7, 21, 5, 4);
    ctx.fillRect(20, 21, 5, 4);
    ctx.fillStyle = '#b0bac4';
    ctx.fillRect(9, 22, 2, 2);
    ctx.fillRect(22, 22, 2, 2);
  } else if (kind === 'target') {
    const col = active ? '#88ff9a' : '#52e068';
    ctx.fillStyle = '#0c1f10';
    ctx.fillRect(6, 6, 20, 20);
    ctx.strokeStyle = col;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(16, 16, 8, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = col;
    ctx.fillRect(15, 4, 2, 8);
    ctx.fillRect(15, 20, 2, 8);
    ctx.fillRect(4, 15, 8, 2);
    ctx.fillRect(20, 15, 8, 2);
    ctx.fillStyle = '#e8ffec';
    ctx.fillRect(15, 15, 2, 2);
  } else if (kind === 'xray') {
    const col = active ? '#9ef6ff' : '#4ce0f0';
    ctx.fillStyle = '#0c242e';
    ctx.fillRect(3, 8, 26, 17);
    ctx.fillStyle = col;
    ctx.fillRect(5, 15, 22, 1);
    ctx.fillRect(5, 21, 22, 1);
    ctx.fillRect(5, 15, 1, 7);
    ctx.fillRect(26, 15, 1, 7);
    ctx.fillRect(10, 10, 12, 1);
    ctx.fillRect(9, 11, 1, 4);
    ctx.fillRect(22, 11, 1, 4);
    ctx.fillRect(15, 11, 1, 10);
    ctx.fillStyle = '#e0fbff';
    ctx.fillRect(8, 17, 5, 3);
    ctx.fillRect(16, 18, 7, 1);
    ctx.fillRect(8, 22, 4, 2);
    ctx.fillRect(20, 22, 4, 2);
  } else if (kind === 'cam') {
    ctx.fillStyle = '#111418';
    ctx.fillRect(6, 14, 14, 11);
    ctx.fillStyle = '#8b96a4';
    ctx.fillRect(7, 15, 12, 9);
    ctx.fillStyle = '#535c66';
    ctx.fillRect(7, 21, 12, 3);
    ctx.fillStyle = '#c2ccd6';
    ctx.fillRect(20, 16, 3, 7);
    ctx.fillRect(23, 14, 4, 11);
    ctx.fillStyle = '#2d3742';
    ctx.fillRect(24, 16, 2, 7);
    ctx.fillStyle = '#b8c2ce';
    ctx.fillRect(6, 7, 6, 6);
    ctx.fillRect(14, 7, 6, 6);
    ctx.fillStyle = '#262b32';
    ctx.fillRect(8, 9, 2, 2);
    ctx.fillRect(16, 9, 2, 2);
    ctx.fillStyle = active ? '#ff5242' : '#e8a838';
    ctx.fillRect(9, 17, 2, 2);
  } else if (kind === 'slowmo') {
    ctx.fillStyle = '#8b96a4';
    ctx.fillRect(3, 13, 5, 1);
    ctx.fillRect(2, 16, 6, 1);
    ctx.fillRect(4, 19, 4, 1);
    ctx.fillStyle = '#c8d2dc';
    ctx.fillRect(14, 5, 6, 2);
    ctx.fillRect(16, 7, 2, 2);
    ctx.fillStyle = '#111418';
    ctx.fillRect(9, 9, 16, 16);
    ctx.fillStyle = '#b4c0cc';
    ctx.fillRect(10, 10, 14, 14);
    ctx.fillStyle = '#edf2f7';
    ctx.fillRect(12, 12, 10, 10);
    ctx.fillStyle = '#181c20';
    ctx.fillRect(16, 13, 2, 5);
    ctx.fillStyle = '#e03e2d';
    ctx.fillRect(17, 16, 4, 2);
  } else if (kind === 'repair') {
    ctx.fillStyle = '#c8d2dc';
    for (let i = 0; i < 14; i++) {
      ctx.fillRect(8 + i, 21 - i, 3, 3);
    }
    ctx.fillStyle = '#dce6f0';
    ctx.fillRect(20, 6, 6, 6);
    ctx.fillStyle = '#20242a';
    ctx.fillRect(23, 7, 3, 3);
    ctx.fillStyle = '#9aa6b4';
    for (let i = 0; i < 10; i++) {
      ctx.fillRect(7 + i, 8 + i, 2, 2);
    }
    ctx.fillStyle = '#e89824';
    for (let i = 0; i < 6; i++) {
      ctx.fillRect(17 + i, 18 + i, 4, 4);
    }
    ctx.fillStyle = '#ffd068';
    ctx.fillRect(18, 19, 2, 2);
  } else if (kind === 'sound') {
    ctx.fillStyle = '#9aa6b4';
    ctx.fillRect(5, 12, 5, 8);
    ctx.fillStyle = '#d4dee8';
    ctx.fillRect(10, 10, 3, 12);
    ctx.fillRect(13, 8, 3, 16);
    ctx.fillStyle = '#363e48';
    ctx.fillRect(14, 11, 2, 10);
    if (active) {
      ctx.fillStyle = '#f04234';
      for (let i = 0; i < 9; i++) {
        ctx.fillRect(19 + i, 12 + i, 2, 2);
        ctx.fillRect(27 - i, 12 + i, 2, 2);
      }
    } else {
      ctx.fillStyle = '#58d8e8';
      ctx.fillRect(19, 13, 2, 6);
      ctx.fillRect(22, 11, 2, 10);
      ctx.fillRect(25, 9, 2, 14);
    }
  } else if (kind === 'sandbox') {
    ctx.fillStyle = '#0e1114';
    ctx.fillRect(5, 7, 22, 4);
    ctx.fillRect(5, 14, 22, 4);
    ctx.fillRect(5, 21, 22, 4);
    ctx.fillStyle = '#6f7d8c';
    ctx.fillRect(6, 8, 20, 2);
    ctx.fillRect(6, 15, 20, 2);
    ctx.fillRect(6, 22, 20, 2);
    ctx.fillStyle = active ? '#ffe28a' : '#f2a830';
    ctx.fillRect(18, 6, 5, 6);
    ctx.fillRect(9, 13, 5, 6);
    ctx.fillRect(20, 20, 5, 6);
    ctx.fillStyle = '#fff3c4';
    ctx.fillRect(19, 7, 2, 2);
    ctx.fillRect(10, 14, 2, 2);
    ctx.fillRect(21, 21, 2, 2);
  }
}

// Pre-allocated static geometry polygons (zero per-frame array allocations)
const PLAQUE_PTS = [[2, 2], [218, 2], [206, 38], [2, 38]];
const GEAR_PTS = [[50, 42], [74, 42], [70, 64], [46, 64]];
const RPM_PTS = [[80, 44], [162, 44], [158, 62], [77, 62]];
const WING_PTS = [[6, 16], [132, 16], [132, 78], [6, 78], [2, 74], [2, 20]];
// A44: Compact chassis-only wireframe shell (84x116; duplicate legacy minimap bay removed)
const SHELL_PTS = [
  [6, 2], [78, 2], [82, 6], [82, 110], [78, 114], [6, 114], [2, 110], [2, 6]
];

function makeLampPoly(x0, y0, lw, lh) {
  return [
    [x0 + 2, y0], [x0 + lw - 2, y0], [x0 + lw, y0 + 2], [x0 + lw, y0 + lh - 2],
    [x0 + lw - 2, y0 + lh], [x0 + 2, y0 + lh], [x0, y0 + lh - 2], [x0, y0 + 2]
  ];
}

const LAMP_W = 60, LAMP_H = 19, LAMP_GAP = 4;
const LAMP_POLYS_ROW1 = [
  makeLampPoly(3 + 0 * (LAMP_W + LAMP_GAP), 20, LAMP_W, LAMP_H),
  makeLampPoly(3 + 1 * (LAMP_W + LAMP_GAP), 20, LAMP_W, LAMP_H),
  makeLampPoly(3 + 2 * (LAMP_W + LAMP_GAP), 20, LAMP_W, LAMP_H),
  makeLampPoly(3 + 3 * (LAMP_W + LAMP_GAP), 20, LAMP_W, LAMP_H),
];
const LAMP_POLYS_ROW2 = [
  makeLampPoly(3 + 0 * (LAMP_W + LAMP_GAP), 42, LAMP_W, LAMP_H),
  makeLampPoly(3 + 1 * (LAMP_W + LAMP_GAP), 42, LAMP_W, LAMP_H),
  makeLampPoly(3 + 2 * (LAMP_W + LAMP_GAP), 42, LAMP_W, LAMP_H),
  makeLampPoly(3 + 3 * (LAMP_W + LAMP_GAP), 42, LAMP_W, LAMP_H),
];

function buildPixelHUD(hudRoot, actions, track) {
  const preservedOverlays = Array.from(hudRoot.children).filter(
    (el) =>
      el.id === 'psx-replay-bar' ||
      el.id === 'psx-diegetic-prompt' ||
      el.id === 'psx-subtitle' ||
      el.id === 'psx-live-banner' ||
      el.id === 'psx-clock' ||
      el.id === 'psx-garage-menu' ||
      el.id === 'psx-shop-menu' ||
      el.id === 'psx-contract-hud' ||
      el.id === 'psx-jukebox-pill' ||
      el.classList.contains('rp-bar') ||
      el.classList.contains('flir-overlay') ||
      el.classList.contains('crash-letterbox')
  );
  hudRoot.innerHTML = '';
  for (let i = 0; i < preservedOverlays.length; i++) hudRoot.appendChild(preservedOverlays[i]);
  let S = getStrings('hud');
  let Z = getStrings('zones');
  let AM = getStrings('aiModes');
  let P = getStrings('police');
  let M = getStrings('mechanical');
  let C = getStrings('contract');

  // --- TOP-LEFT CONTAINER ---
  const topLeft = document.createElement('div');
  topLeft.className = 'hud-tl';

  const compactBar = document.createElement('div');
  compactBar.className = 'hud-compact-bar';
  const menuMiniBtn = document.createElement('button');
  menuMiniBtn.type = 'button';
  menuMiniBtn.className = 'hud-mini-btn';
  menuMiniBtn.textContent = S.menuBtn;
  menuMiniBtn.addEventListener('click', function () {
    if (typeof menuMiniBtn.blur === 'function') menuMiniBtn.blur();
    actions.toggleSandbox();
  });
  const hudMiniBtn = document.createElement('button');
  hudMiniBtn.type = 'button';
  hudMiniBtn.className = 'hud-mini-btn';
  hudMiniBtn.textContent = S.hudBtn;
  hudMiniBtn.addEventListener('click', function () {
    if (typeof hudMiniBtn.blur === 'function') hudMiniBtn.blur();
    actions.toggleFullHUD();
  });
  compactBar.appendChild(menuMiniBtn);
  compactBar.appendChild(hudMiniBtn);
  topLeft.appendChild(compactBar);

  // PROP-107: Compact on-foot HP & stamina strip (visible only when body.on-foot)
  const footWrap = document.createElement('div');
  footWrap.className = 'hud-foot-bar';
  const footCanvas = makePixelCanvas(148, 26, 148, 26);
  footWrap.appendChild(footCanvas.canvas);
  topLeft.appendChild(footWrap);

  // G07: Tiny PSX Quick-Use Item Indicator ([Q] ITEM (xN)) when player owns >= 1 consumable
  const quickItemPill = document.createElement('div');
  quickItemPill.id = 'psx-quick-item';
  quickItemPill.className = 'hud-quick-item';
  topLeft.appendChild(quickItemPill);

  // 1:1 integer pixel plaque
  const plaque = makePixelCanvas(220, 40, 220, 40);
  topLeft.appendChild(plaque.canvas);

  const tileGrid = document.createElement('div');
  tileGrid.className = 'hud-tile-grid';

  const tileDefs = [
    { id: 'car', label: S.car, tint: 'steel', fn: actions.toggleCar },
    { id: 'target', label: S.target, tint: 'green', fn: actions.cycleTargetMode },
    { id: 'xray', label: S.xray, tint: 'cyan', fn: actions.toggleXRay },
    { id: 'cam', label: S.cam, tint: 'steel', fn: actions.cycleCamera },
    { id: 'slowmo', label: S.slowmo, tint: 'steel', fn: actions.toggleSlowMo },
    { id: 'repair', label: S.repair, tint: 'steel', fn: actions.resetAll },
    { id: 'sound', label: S.sound, tint: 'steel', fn: actions.toggleMute },
    { id: 'sandbox', label: S.sandbox, tint: 'amber', fn: actions.toggleSandbox }
  ];

  const tileEls = {};
  for (let i = 0; i < tileDefs.length; i++) {
    const td = tileDefs[i];
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'px-tile px-tile-' + td.tint;
    const ic = makePixelCanvas(32, 32, 32, 32);
    drawPixelIcon32(ic.ctx, td.id, false);
    const lbl = document.createElement('span');
    lbl.className = 'px-tile-lbl';
    lbl.textContent = td.label;
    btn.appendChild(ic.canvas);
    btn.appendChild(lbl);
    btn.addEventListener('click', function () {
      if (typeof btn.blur === 'function') btn.blur();
      td.fn();
    });
    tileGrid.appendChild(btn);
    tileEls[td.id] = { btn: btn, ctx: ic.ctx, lbl: lbl };
  }
  topLeft.appendChild(tileGrid);
  hudRoot.appendChild(topLeft);

  // --- TOP-CENTER SPEEDOMETER + GEAR + RPM + COMPACT CHASSIS HP (1:1 integer pixels) ---
  const topCenter = document.createElement('div');
  topCenter.className = 'hud-tc';
  const speedCanvas = makePixelCanvas(246, 78, 246, 78);
  topCenter.appendChild(speedCanvas.canvas);
  hudRoot.appendChild(topCenter);

  // --- TOP-RIGHT THERMAL WING + CIRCULAR ANALOG RPM DIAL (1:1 integer pixels) ---
  const topRight = document.createElement('div');
  topRight.className = 'hud-tr';
  const tachCanvas = makePixelCanvas(220, 96, 220, 96);
  topRight.appendChild(tachCanvas.canvas);
  hudRoot.appendChild(topRight);

  // --- BOTTOM-LEFT WASD + 8 WARNING LAMPS (1:1 integer pixels) ---
  const botLeft = document.createElement('div');
  botLeft.className = 'hud-bl';
  const warnCanvas = makePixelCanvas(260, 64, 260, 64);
  botLeft.appendChild(warnCanvas.canvas);
  hudRoot.appendChild(botLeft);

  // --- BOTTOM-RIGHT CHASSIS WIREFRAME TELEMETRY (A44: compact 84x116, legacy duplicate minimap removed) ---
  const botRight = document.createElement('div');
  botRight.className = 'hud-br';
  const teleCanvas = makePixelCanvas(84, 116, 84, 116);
  botRight.appendChild(teleCanvas.canvas);
  hudRoot.appendChild(botRight);

  // --- A43: PERF TELEMETRY PANEL (hidden by default, F3 / Shift+H, <= 2 Hz driven by updateHUD — zero duplicate rAF) ---
  const perfPanel = document.createElement('div');
  perfPanel.id = 'psx-perf-panel';
  perfPanel.className = 'perf-hidden';
  perfPanel.textContent = S.perfTitle + '\nFPS -- | -- ms\nCALLS -- | TRIS --\nGEOS -- | CHUNKS --';
  hudRoot.appendChild(perfPanel);

  // --- F08: PSX WANTED STARS HUD (1-5 stars + EVADING / BUSTED meter, clear of minimap & banner) ---
  const wantedWrap = document.createElement('div');
  wantedWrap.id = 'psx-wanted-hud';
  const wantedCanvas = makePixelCanvas(136, 46, 136, 46);
  wantedWrap.appendChild(wantedCanvas.canvas);
  hudRoot.appendChild(wantedWrap);

  // --- F08: PSX MECHANICAL WARNING PILLS (near tachometer: FLAT TIRE / FUEL LEAK / ENGINE FIRE!) ---
  const mechPillsWrap = document.createElement('div');
  mechPillsWrap.id = 'psx-mech-pills';
  const mechTirePill = document.createElement('div');
  mechTirePill.className = 'mech-pill mech-pill-tire';
  mechTirePill.style.display = 'none';
  const mechFuelPill = document.createElement('div');
  mechFuelPill.className = 'mech-pill mech-pill-fuel';
  mechFuelPill.style.display = 'none';
  const mechFirePill = document.createElement('div');
  mechFirePill.className = 'mech-pill mech-pill-fire';
  mechFirePill.style.display = 'none';
  mechPillsWrap.appendChild(mechTirePill);
  mechPillsWrap.appendChild(mechFuelPill);
  mechPillsWrap.appendChild(mechFirePill);
  hudRoot.appendChild(mechPillsWrap);

  // G07: Compact PSX Contract Tracker Pill (#psx-contract-hud, hidden when no contract is active)
  let contractWrap = hudRoot.querySelector('#psx-contract-hud');
  if (!contractWrap) {
    contractWrap = document.createElement('div');
    contractWrap.id = 'psx-contract-hud';
    hudRoot.appendChild(contractWrap);
  }
  contractWrap.innerHTML = '';
  const contractHead = document.createElement('div');
  contractHead.className = 'ct-head';
  const contractHeaderEl = document.createElement('span');
  contractHeaderEl.className = 'ct-hdr';
  contractHeaderEl.textContent = (C && C.activeHeader) || 'ACTIVE CONTRACT';
  const contractRewardEl = document.createElement('span');
  contractRewardEl.className = 'ct-reward';
  contractHead.appendChild(contractHeaderEl);
  contractHead.appendChild(contractRewardEl);

  const contractTitleEl = document.createElement('div');
  contractTitleEl.className = 'ct-title';

  const contractMeta = document.createElement('div');
  contractMeta.className = 'ct-meta';
  const contractDistEl = document.createElement('span');
  contractDistEl.className = 'ct-dist';
  const contractTimeEl = document.createElement('span');
  contractTimeEl.className = 'ct-time';
  contractMeta.appendChild(contractDistEl);
  contractMeta.appendChild(contractTimeEl);

  contractWrap.appendChild(contractHead);
  contractWrap.appendChild(contractTitleEl);
  contractWrap.appendChild(contractMeta);

  let perfVisible = false;
  let perfLastTickMs = 0;
  let perfLastPaintMs = 0;
  let perfEmaMs = 16.7;
  let perfActiveTrack = track;

  function paintPerfOverlay(now, uiState) {
    perfLastPaintMs = now;
    const fps = Math.round(1000 / Math.max(1, perfEmaMs));
    const msStr = perfEmaMs.toFixed(1);
    // B31: Read rendererInfo directly from uiState with safe fallback (no window.__PSX__ coupling)
    const info = (uiState && (uiState.rendererInfo || (uiState.renderer && uiState.renderer.info))) || null;
    const calls = (info && info.render && info.render.calls !== undefined) ? info.render.calls : '--';
    const tris = (info && info.render && info.render.triangles !== undefined) ? info.render.triangles : '--';
    const geos = (info && info.memory && info.memory.geometries !== undefined) ? info.memory.geometries : '--';
    const trk = (uiState && uiState.activeTrack) || perfActiveTrack;
    let chunksStr = '--';
    if (trk) {
      const st = typeof trk.getStreamStats === 'function'
        ? trk.getStreamStats()
        : (trk.streamer && typeof trk.streamer.getStreamStats === 'function' ? trk.streamer.getStreamStats() : null);
      if (st && typeof st.total === 'number') {
        chunksStr = st.total + ' (' + st.lod0 + '/' + st.lod1 + '/' + st.lod2 + ')';
      } else if (typeof trk.chunkCount === 'number') {
        chunksStr = String(trk.chunkCount);
      } else if (trk.streamer && typeof trk.streamer.chunkCount === 'number') {
        chunksStr = String(trk.streamer.chunkCount);
      } else if (trk.chunks && typeof trk.chunks.size === 'number') {
        chunksStr = String(trk.chunks.size);
      }
    }
    perfPanel.textContent =
      S.perfTitle + '\n' +
      'FPS ' + fps + ' | ' + msStr + ' ms\n' +
      'CALLS ' + calls + ' | TRIS ' + tris + '\n' +
      'GEOS ' + geos + ' | CHUNKS ' + chunksStr;
  }

  function togglePerfOverlay(force) {
    const next = typeof force === 'boolean' ? force : !perfVisible;
    if (next === perfVisible) return perfVisible;
    perfVisible = next;
    perfPanel.classList.toggle('perf-hidden', !perfVisible);
    if (perfVisible) {
      perfLastTickMs = 0;
      perfLastPaintMs = 0;
    }
    return perfVisible;
  }

  function onPerfKey(e) {
    if (e.repeat) return;
    const t = e.target;
    if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
    if (e.code === 'F3' || (e.code === 'KeyH' && e.shiftKey)) {
      e.preventDefault();
      togglePerfOverlay();
    }
  }
  window.addEventListener('keydown', onPerfKey);

  // Short zone & AI mode keys for the HUD plaque (localized via i18n.js)
  const ZONE_SHORT = {
    'CENTRAL YARD': 'YARD',
    'IMPACT ZONE': 'IMPACT',
    'SUSPENSION TRACK': 'SUSPENSION',
    'JUMP RAMP': 'RAMP',
    'DIRT/TARMAC CIRCUIT': 'CIRCUIT',
    YARD: 'YARD',
    IMPACT: 'IMPACT',
    SUSPENSION: 'SUSPENSION',
    RAMP: 'RAMP',
    CIRCUIT: 'CIRCUIT'
  };
  const TARGET_SHORT = {
    parked: 'IDLE', patrol: 'TRAFFIC', headon: 'HEAD-ON',
    IDLE: 'IDLE', TRAFFIC: 'TRAFFIC', 'HEAD-ON': 'HEAD-ON',
    CHASE: 'CHASE', POLICE: 'POLICE', DERBY: 'DERBY'
  };
  const CAR_SHORT = {
    sedan90: '92S',
    coupeGT: 'GT-T',
    rally96: 'RLY',
    pickup4x4: '4X4',
    truckT65: 'T65',
    bus88: 'BUS',
    monster99: 'MON',
    buggy04: 'BGY'
  };

  function damageColor(d) {
    if (d < 0.22) return '#4ce868';
    if (d < 0.55) return '#f2b42c';
    return '#f03e30';
  }

  function tempColor(t, warnT, critT) {
    if (t >= critT) return '#ff5244';
    if (t >= warnT) return '#f5c038';
    return '#e8dfd0';
  }

  function computeIntegrity(tel) {
    const z = tel && tel.zones;
    if (!z) return 1.0;
    const avg = (
      (z.FL || 0) + (z.FC || 0) + (z.FR || 0) +
      (z.ML || 0) + (z.MR || 0) +
      (z.RL || 0) + (z.RR || 0) + (z.ROOF || 0)
    ) / 8;
    const radPenalty = tel.radiatorHealth !== undefined ? (1 - clamp(tel.radiatorHealth, 0, 1)) * 0.25 : 0;
    return clamp(1 - avg - radPenalty, 0, 1);
  }

  // Pre-allocated scratch rows/lamps to avoid per-tick allocations
  const _trRows = [
    { lbl: S.engine, lCol: '#5cd675', val: '', vCol: '#e8dfd0' },
    { lbl: S.water, lCol: '#5ec0e8', val: '', vCol: '#e8dfd0' },
    { lbl: S.oil, lCol: '#e8b438', val: '', vCol: '#e8dfd0' },
    { lbl: S.brake, lCol: '#7caad0', val: '', vCol: '#e8dfd0' }
  ];
  const _lamps1 = [
    { label: S.lampRadiator, active: false, bgOff: '#5c3c12', bgOn: '#d88218', borderOn: '#ffd068', textOn: '#fff8e0' },
    { label: S.lampOverheat, active: false, bgOff: '#1c5c28', bgOn: '#d83622', borderOn: '#ff9668', textOn: '#fff2e8' },
    { label: S.lampSeized, active: false, bgOff: '#681c18', bgOn: '#e62418', borderOn: '#ff8a80', textOn: '#ffffff' },
    { label: S.lampFade, active: false, bgOff: '#3b4a5a', bgOn: '#d8681c', borderOn: '#ffc068', textOn: '#fff8e8' }
  ];
  const _lamps2 = [
    { label: S.lampFire, active: false, bgOff: '#3d1c16', bgOn: '#e84214', borderOn: '#ffd658', textOn: '#fff8d8' },
    { label: S.lampTireRim, active: false, bgOff: '#2e343c', bgOn: '#d87a1c', borderOn: '#ffd068', textOn: '#fff8e0' },
    { label: S.lampShaft, active: false, bgOff: '#2c303a', bgOn: '#d62828', borderOn: '#ff9080', textOn: '#ffffff' },
    { label: S.lampSteering, active: false, bgOff: '#2c303a', bgOn: '#d6681c', borderOn: '#ffc868', textOn: '#ffffff' }
  ];

  // 1. Render Top-Left Carbon Plaque
  function renderTopLeftPlaque(uiState) {
    const ctx = plaque.ctx;
    const w = plaque.canvas.width;
    const h = plaque.canvas.height;
    ctx.clearRect(0, 0, w, h);

    drawBeveledPoly(ctx, PLAQUE_PTS, getCarbonPattern(ctx), '#0b0d10', '#8f9aa6', '#384048');
    drawRivet(ctx, 7, 7);
    drawRivet(ctx, 7, h - 7);

    const zFull = String(uiState.zoneName || 'YARD');
    const zKey = ZONE_SHORT[zFull];
    const zShort = (zKey && Z[zKey]) || zKey || (zFull.length > 13 ? zFull.split(' ')[0].slice(0, 13) : zFull);
    const tKey = TARGET_SHORT[uiState.targetMode] || 'IDLE';
    const tBase = AM[tKey] || tKey;
    const aiCount = uiState.aiCount != null ? uiState.aiCount : 1;
    const tShort = aiCount > 0 ? (tBase + ' x' + aiCount) : S.noAi;

    drawOutlinedText(ctx, S.zone, 15, 13, '#f2b830', 'left', 'italic bold 10px "Courier New", monospace', 1);
    drawOutlinedText(ctx, zShort, 56, 13, '#f4f6f8', 'left', 'italic bold 10px "Courier New", monospace', 1);

    drawOutlinedText(ctx, S.ai, 15, 28, '#f2b830', 'left', 'italic bold 10px "Courier New", monospace', 1);
    drawOutlinedText(ctx, tShort, 44, 28, '#f4f6f8', 'left', 'italic bold 10px "Courier New", monospace', 1);

    const carShort = CAR_SHORT[uiState.carKey] || '92S';
    drawOutlinedText(ctx, carShort, w - 18, 13, '#9cc4e4', 'right', 'bold 9px "Courier New", monospace', 1);
  }

  // 2. Render Top-Center Speedometer + Gear + RPM + NOS + Compact Open-World Chassis HP (PROP-107)
  function renderTopCenter(tel) {
    const ctx = speedCanvas.ctx;
    const w = speedCanvas.canvas.width;
    const h = speedCanvas.canvas.height;
    ctx.clearRect(0, 0, w, h);

    const spdStr = String(Math.min(999, Math.round(tel.speedKmh || 0))).padStart(3, '0');
    const gearStr = tel.gear === -1 ? 'R' : (tel.gear === 0 ? 'N' : String(tel.gear));
    const rpmStr = String(Math.round(tel.rpm || 0)) + ' RPM';

    if (!ctx._psxSpeedoGrad) {
      const g = ctx.createLinearGradient(0, 4, 0, 36);
      g.addColorStop(0.0, '#f2fbff');
      g.addColorStop(0.38, '#8ad2ff');
      g.addColorStop(0.54, '#2466a8');
      g.addColorStop(0.76, '#58b4f4');
      g.addColorStop(1.0, '#d8f2ff');
      ctx._psxSpeedoGrad = g;
    }
    const grad = ctx._psxSpeedoGrad;

    ctx.save();
    ctx.font = 'italic 900 34px Impact, "Arial Black", "Courier New", monospace';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 4;
    ctx.strokeStyle = '#070a0e';
    ctx.strokeText(spdStr, 134, 22);
    ctx.fillStyle = grad;
    ctx.fillText(spdStr, 134, 22);

    ctx.font = 'italic 900 13px Impact, "Arial Black", "Courier New", monospace';
    ctx.textAlign = 'left';
    ctx.lineWidth = 3;
    ctx.strokeText('KM/H', 139, 26);
    ctx.fillStyle = grad;
    ctx.fillText('KM/H', 139, 26);
    ctx.restore();

    const gx = 46, gy = 42;
    drawBeveledPoly(ctx, GEAR_PTS, '#1b1d20', '#090b0d', '#f28b26', '#7a3c0c');
    ctx.strokeStyle = '#ffaa3c';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(gx + 5, gy + 2);
    ctx.lineTo(gx + 26, gy + 2);
    ctx.lineTo(gx + 23, gy + 20);
    ctx.lineTo(gx + 2, gy + 20);
    ctx.closePath();
    ctx.stroke();
    drawOutlinedText(ctx, gearStr, gx + 14, gy + 12, '#ffe0a8', 'center', 'italic bold 14px "Courier New", monospace', 1);

    drawBeveledPoly(ctx, RPM_PTS, getCarbonPattern(ctx), '#090b0d', '#8c96a4', '#343b42');
    drawOutlinedText(ctx, rpmStr, 120, 53, '#f5c638', 'center', 'italic bold 10px "Courier New", monospace', 1);

    const tMode = tel.transmissionMode === 'manual' ? 'M' : 'A';
    drawOutlinedText(ctx, tMode, 36, 53, tel.transmissionMode === 'manual' ? '#ff9e38' : '#8fd0f0', 'center', 'bold 10px "Courier New", monospace', 1);

    const nosAmt = tel.nitroAmount !== undefined ? clamp(tel.nitroAmount, 0, 1) : 1.0;
    const nx = 46, ny = 68, nw = 114, nh = 6;
    ctx.fillStyle = '#090b0d';
    ctx.fillRect(nx, ny, nw, nh);
    ctx.fillStyle = tel.nitroActive ? '#7ef4ff' : '#2898e8';
    ctx.fillRect(nx + 1, ny + 1, Math.round((nw - 2) * nosAmt), nh - 2);
    drawOutlinedText(ctx, 'NOS', nx - 4, ny + 3, tel.nitroActive ? '#9cf8ff' : '#70b4e0', 'right', 'bold 9px "Courier New", monospace', 1);

    const hx = 170, hy = 42, hw = 70, hh = 32;
    ctx.fillStyle = '#14181e';
    ctx.fillRect(hx, hy, hw, hh);
    ctx.strokeStyle = '#6f7c8a';
    ctx.lineWidth = 1;
    ctx.strokeRect(hx + 0.5, hy + 0.5, hw - 1, hh - 1);

    const z = tel.zones || {};
    const cF = damageColor(Math.max(z.FC || 0, (z.FL || 0) * 0.85, (z.FR || 0) * 0.85));
    const cL = damageColor(z.ML || 0);
    const cR = damageColor(z.MR || 0);
    const cB = damageColor(Math.max(z.RL || 0, z.RR || 0));
    const integrity = computeIntegrity(tel);
    const hpPct = Math.round(integrity * 100);
    const hpCol = damageColor(1 - integrity);

    const cx0 = hx + 5, cy0 = hy + 6;
    ctx.fillStyle = cF;
    ctx.fillRect(cx0 + 2, cy0, 8, 3);
    ctx.fillStyle = cL;
    ctx.fillRect(cx0, cy0 + 3, 2, 14);
    ctx.fillStyle = cR;
    ctx.fillRect(cx0 + 10, cy0 + 3, 2, 14);
    ctx.fillStyle = damageColor(z.ROOF || 0);
    ctx.fillRect(cx0 + 3, cy0 + 5, 6, 10);
    ctx.fillStyle = cB;
    ctx.fillRect(cx0 + 2, cy0 + 17, 8, 3);

    drawOutlinedText(ctx, S.hp + ' ' + hpPct + '%', hx + 21, hy + 11, hpCol, 'left', 'bold 9px "Courier New", monospace', 1);
    const bx = hx + 21, by = hy + 20, bw = 44, bh = 6;
    ctx.fillStyle = '#090b0d';
    ctx.fillRect(bx, by, bw, bh);
    ctx.fillStyle = hpCol;
    ctx.fillRect(bx + 1, by + 1, Math.round((bw - 2) * integrity), bh - 2);
  }

  // 2b. Render Compact On-Foot HP & Stamina Strip (PROP-107)
  function renderOnFootBar(hpNorm, stmNorm) {
    const ctx = footCanvas.ctx;
    const w = footCanvas.canvas.width;
    const h = footCanvas.canvas.height;
    ctx.clearRect(0, 0, w, h);

    ctx.fillStyle = 'rgba(18, 22, 28, 0.92)';
    ctx.fillRect(0, 0, w, h);
    ctx.strokeStyle = '#6f7c8a';
    ctx.lineWidth = 1;
    ctx.strokeRect(0.5, 0.5, w - 1, h - 1);

    drawOutlinedText(ctx, S.hp, 6, 8, '#6ce87a', 'left', 'bold 9px "Courier New", monospace', 1);
    ctx.fillStyle = '#090b0d';
    ctx.fillRect(30, 5, 110, 6);
    ctx.fillStyle = damageColor(1 - hpNorm);
    ctx.fillRect(31, 6, Math.round(108 * hpNorm), 4);

    drawOutlinedText(ctx, S.stm, 6, 19, '#70d4f4', 'left', 'bold 9px "Courier New", monospace', 1);
    ctx.fillStyle = '#090b0d';
    ctx.fillRect(30, 16, 110, 6);
    ctx.fillStyle = stmNorm < 0.25 ? '#f2b42c' : '#4cc2f0';
    ctx.fillRect(31, 17, Math.round(108 * stmNorm), 4);
  }

  // B38 / C26: Pre-rendered static cache for the tachometer dial parameterized by vehicle maxK & redlineK
  let dialCache = null;
  let dialCacheW = 0;
  let dialCacheH = 0;
  let dialCacheMaxK = 0;
  let dialCacheRedlineK = 0;
  let trScaleKey = 0;

  function resolveDialScale(tel) {
    const rawMax = (tel && Number.isFinite(tel.maxRpm) && tel.maxRpm > 0) ? tel.maxRpm : 0;
    const rawRed = (tel && Number.isFinite(tel.redlineRpm) && tel.redlineRpm > 0) ? tel.redlineRpm : 0;
    if (!rawMax && !rawRed) return { maxK: 8, redlineK: 6.5 };
    const redK = rawRed ? (rawRed / 1000.0) : Math.max(2.0, (rawMax / 1000.0) * 0.82);
    let maxK;
    if (rawMax && rawMax > (rawRed || 0) * 1.05) {
      maxK = Math.max(4, Math.ceil(rawMax / 1000.0));
    } else {
      maxK = Math.max(4, Math.ceil((redK * 1000.0 + 700.0) / 1000.0));
    }
    const clampedRedK = clamp(redK, 1.0, maxK - 0.5);
    return { maxK: maxK, redlineK: clampedRedK };
  }

  function ensureDialCache(w, h, maxK, redlineK) {
    const effMaxK = (Number.isFinite(maxK) && maxK >= 4) ? Math.round(maxK) : 8;
    const effRedK = (Number.isFinite(redlineK) && redlineK > 0) ? clamp(redlineK, 1.0, effMaxK - 0.5) : Math.min(6.5, effMaxK - 0.5);
    if (dialCache && dialCacheW === w && dialCacheH === h && dialCacheMaxK === effMaxK && dialCacheRedlineK === effRedK) {
      return dialCache;
    }
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    const dctx = c.getContext('2d');
    dctx.imageSmoothingEnabled = false;
    dctx.clearRect(0, 0, w, h);

    drawBeveledPoly(dctx, WING_PTS, getCarbonPattern(dctx), '#0a0c0e', '#8e99a6', '#343b42');

    for (let i = 0; i < 4; i++) {
      const ry = 27 + i * 13;
      drawOutlinedText(dctx, _trRows[i].lbl, 10, ry, _trRows[i].lCol, 'left', 'bold 9px "Courier New", monospace', 1);
    }

    const cx = 170, cy = 48, rOuter = 44;
    dctx.beginPath();
    dctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
    dctx.fillStyle = '#0a0c0e';
    dctx.fill();

    const rg = dctx.createLinearGradient(cx - rOuter, cy - rOuter, cx + rOuter, cy + rOuter);
    rg.addColorStop(0, '#c8d2dc');
    rg.addColorStop(0.45, '#5c6670');
    rg.addColorStop(1, '#262c32');
    dctx.beginPath();
    dctx.arc(cx, cy, rOuter - 1.5, 0, Math.PI * 2);
    dctx.fillStyle = rg;
    dctx.fill();

    dctx.beginPath();
    dctx.arc(cx, cy, rOuter - 5, 0, Math.PI * 2);
    dctx.fillStyle = '#1b1f24';
    dctx.fill();
    dctx.lineWidth = 1;
    dctx.strokeStyle = '#090b0d';
    dctx.stroke();

    const startAng = Math.PI * 0.75;
    const sweep = Math.PI * 1.50;

    const redStart = startAng + (effRedK / effMaxK) * sweep;
    const redEnd = startAng + sweep;
    dctx.beginPath();
    dctx.arc(cx, cy, rOuter - 8.5, redStart, redEnd);
    dctx.strokeStyle = '#df3226';
    dctx.lineWidth = 4;
    dctx.stroke();

    const totalTicks = effMaxK * 2;
    for (let i = 0; i <= totalTicks; i++) {
      const val = i * 0.5;
      const ang = startAng + (val / effMaxK) * sweep;
      const isMajor = (i % 2 === 0);
      const rIn = isMajor ? (rOuter - 12) : (rOuter - 9.5);
      const rOut = rOuter - 6;
      dctx.strokeStyle = val >= effRedK ? '#ff5244' : '#d8e0e8';
      dctx.lineWidth = isMajor ? 1.5 : 1;
      dctx.beginPath();
      dctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      dctx.lineTo(cx + Math.cos(ang) * rOut, cy + Math.sin(ang) * rOut);
      dctx.stroke();

      if (isMajor) {
        const rNum = rOuter - 19.5;
        const nx = cx + Math.cos(ang) * rNum;
        const ny = cy + Math.sin(ang) * rNum;
        drawOutlinedText(dctx, String(i / 2), nx, ny, val >= effRedK ? '#ff6454' : '#f0f4f8', 'center', 'bold 9px "Courier New", monospace', 1);
      }
    }

    drawOutlinedText(dctx, 'RPM', cx, cy + 21, '#b8c2cc', 'center', 'bold 9px "Courier New", monospace', 1);

    dialCache = c;
    dialCacheW = w;
    dialCacheH = h;
    dialCacheMaxK = effMaxK;
    dialCacheRedlineK = effRedK;
    return dialCache;
  }

  // 3. Render Top-Right Thermal Wing + Circular Analog RPM Dial (B38/C26: static dial blit + needle + numeric readouts)
  function renderTopRight(tel) {
    const ctx = tachCanvas.ctx;
    const w = tachCanvas.canvas.width;
    const h = tachCanvas.canvas.height;
    const scale = resolveDialScale(tel);
    ctx.clearRect(0, 0, w, h);
    ctx.drawImage(ensureDialCache(w, h, scale.maxK, scale.redlineK), 0, 0);

    _trRows[0].val = Math.round(tel.engineTemp || 0) + 'C';
    _trRows[0].vCol = tempColor(tel.engineTemp || 0, 110, 125);
    _trRows[1].val = Math.round(tel.coolantTemp || 0) + 'C';
    _trRows[1].vCol = tempColor(tel.coolantTemp || 0, 102, 115);
    _trRows[2].val = Math.round(tel.oilTemp || 0) + 'C';
    _trRows[2].vCol = tempColor(tel.oilTemp || 0, 118, 132);
    _trRows[3].val = Math.round(tel.brakeTemp || 0) + 'C';
    _trRows[3].vCol = tempColor(tel.brakeTemp || 0, 350, 500);

    for (let i = 0; i < 4; i++) {
      const ry = 27 + i * 13;
      drawOutlinedText(ctx, _trRows[i].val, 114, ry, _trRows[i].vCol, 'right', 'bold 9px "Courier New", monospace', 1);
    }

    const cx = 170, cy = 48, rOuter = 44;
    const startAng = Math.PI * 0.75;
    const sweep = Math.PI * 1.50;
    const rpmK = clamp((tel.rpm || 0) / 1000.0, 0, scale.maxK);
    const nAng = startAng + (rpmK / scale.maxK) * sweep;
    const nLen = rOuter - 11;
    ctx.strokeStyle = '#090b0d';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(nAng) * 5, cy - Math.sin(nAng) * 5);
    ctx.lineTo(cx + Math.cos(nAng) * nLen, cy + Math.sin(nAng) * nLen);
    ctx.stroke();

    ctx.strokeStyle = '#f8c832';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(cx - Math.cos(nAng) * 4, cy - Math.sin(nAng) * 4);
    ctx.lineTo(cx + Math.cos(nAng) * nLen, cy + Math.sin(nAng) * nLen);
    ctx.stroke();

    ctx.beginPath();
    ctx.arc(cx, cy, 4, 0, Math.PI * 2);
    ctx.fillStyle = '#0a0c0e';
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
    ctx.fillStyle = '#a0aab4';
    ctx.fill();
  }

  // 4. Render Bottom-Left Control Hint + 8 Chunky Beveled Warning Lamps
  function renderBottomLeft(tel, uiState, anyWheelOut, anyTireBlown) {
    const ctx = warnCanvas.ctx;
    const w = warnCanvas.canvas.width;
    const h = warnCanvas.canvas.height;
    ctx.clearRect(0, 0, w, h);

    if (uiState && uiState.gamepadConnected) {
      drawOutlinedText(ctx, S.ctrlActive, 4, 10, '#5cd675', 'left', 'italic bold 9px "Courier New", monospace', 1);
      drawOutlinedText(ctx, S.ctrlHint, 92, 10, '#c8d0d8', 'left', 'bold 9px "Courier New", monospace', 1);
    } else {
      drawOutlinedText(ctx, S.kbActive, 4, 10, '#f5b832', 'left', 'italic bold 9px "Courier New", monospace', 1);
      drawOutlinedText(ctx, S.kbHint, 96, 10, '#c8d0d8', 'left', 'bold 9px "Courier New", monospace', 1);
    }

    _lamps1[0].active = tel.radiatorHealth < 0.65;
    _lamps1[1].active = tel.coolantTemp > 105 || tel.engineTemp > 115;
    _lamps1[2].active = Boolean(tel.engineSeized);
    _lamps1[3].active = tel.brakeTemp > 350;

    for (let i = 0; i < 4; i++) {
      const lp = _lamps1[i];
      const x0 = 3 + i * (LAMP_W + LAMP_GAP);
      drawBeveledPoly(
        ctx,
        LAMP_POLYS_ROW1[i],
        lp.active ? lp.bgOn : lp.bgOff,
        '#090b0d',
        lp.active ? lp.borderOn : '#9aa6b4',
        '#262c32'
      );
      ctx.fillStyle = lp.active ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.12)';
      ctx.fillRect(x0 + 3, 22, LAMP_W - 6, 3);
      drawOutlinedText(
        ctx,
        lp.label,
        x0 + LAMP_W * 0.5,
        20 + LAMP_H * 0.5 + 1,
        lp.active ? lp.textOn : '#e4e8ec',
        'center',
        'bold 9px "Courier New", monospace',
        1
      );
    }

    _lamps2[0].label = tel.exploded ? S.lampExploded : S.lampFire;
    _lamps2[0].active = (tel.fireIntensity || 0) > 0.05 || Boolean(tel.exploded);
    _lamps2[1].label = anyWheelOut ? S.lampNoWheel : S.lampTireRim;
    _lamps2[1].active = anyWheelOut || anyTireBlown;
    _lamps2[2].active = Boolean(tel.driveshaftBroken);
    _lamps2[3].active = Boolean(tel.steeringBroken);

    for (let i = 0; i < 4; i++) {
      const lp = _lamps2[i];
      const x0 = 3 + i * (LAMP_W + LAMP_GAP);
      drawBeveledPoly(
        ctx,
        LAMP_POLYS_ROW2[i],
        lp.active ? lp.bgOn : lp.bgOff,
        '#090b0d',
        lp.active ? lp.borderOn : '#788492',
        '#20252b'
      );
      ctx.fillStyle = lp.active ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.10)';
      ctx.fillRect(x0 + 3, 44, LAMP_W - 6, 3);
      drawOutlinedText(
        ctx,
        lp.label,
        x0 + LAMP_W * 0.5,
        42 + LAMP_H * 0.5 + 1,
        lp.active ? lp.textOn : '#b8c2cc',
        'center',
        'bold 9px "Courier New", monospace',
        1
      );
    }
  }

  // 5. Render Bottom-Right Compact Chassis Wireframe (A44: duplicate legacy minimap removed)
  function renderBottomRight(tel) {
    const ctx = teleCanvas.ctx;
    const w = teleCanvas.canvas.width;
    const h = teleCanvas.canvas.height;
    ctx.clearRect(0, 0, w, h);

    drawBeveledPoly(ctx, SHELL_PTS, getCarbonPattern(ctx), '#0a0c0e', '#9aa6b4', '#30363e');
    drawOutlinedText(ctx, S.telemetry, w * 0.5, 12, '#f4f6f8', 'center', 'bold 9px "Courier New", monospace', 1);

    // Pixel-art Top-Down Wireframe Car Silhouette (8 zones) centered in 84x116 panel
    ctx.fillStyle = '#14181c';
    ctx.fillRect(11, 22, 62, 86);
    ctx.strokeStyle = '#3c444d';
    ctx.lineWidth = 1;
    ctx.strokeRect(11.5, 22.5, 61, 85);

    const z = tel.zones || {};
    const cFL = damageColor(z.FL || 0);
    const cFC = damageColor(z.FC || 0);
    const cFR = damageColor(z.FR || 0);
    const cML = damageColor(z.ML || 0);
    const cMR = damageColor(z.MR || 0);
    const cRL = damageColor(z.RL || 0);
    const cRR = damageColor(z.RR || 0);
    const cRF = damageColor(z.ROOF || 0);

    // Centered at x=42, y=65 (offset +4 vs legacy 38)
    ctx.fillStyle = cFC;
    ctx.fillRect(32, 27, 20, 2);
    ctx.fillRect(30, 29, 24, 1);
    ctx.fillRect(33, 30, 18, 1);
    ctx.fillStyle = cFL;
    ctx.fillRect(27, 29, 3, 20);
    ctx.fillRect(25, 35, 2, 10);
    ctx.fillStyle = cFR;
    ctx.fillRect(54, 29, 3, 20);
    ctx.fillRect(57, 35, 2, 10);
    ctx.fillStyle = cML;
    ctx.fillRect(27, 51, 2, 28);
    ctx.fillRect(23, 51, 4, 3);
    ctx.fillStyle = cMR;
    ctx.fillRect(55, 51, 2, 28);
    ctx.fillRect(57, 51, 4, 3);

    ctx.strokeStyle = cRF;
    ctx.lineWidth = 1;
    ctx.strokeRect(31.5, 48.5, 21, 32);
    ctx.beginPath();
    ctx.moveTo(29, 49); ctx.lineTo(32, 52);
    ctx.moveTo(55, 49); ctx.lineTo(52, 52);
    ctx.moveTo(29, 80); ctx.lineTo(32, 77);
    ctx.moveTo(55, 80); ctx.lineTo(52, 77);
    ctx.stroke();

    ctx.fillStyle = cRL;
    ctx.fillRect(27, 81, 3, 20);
    ctx.fillRect(25, 83, 2, 10);
    ctx.fillRect(30, 100, 12, 2);
    ctx.fillStyle = cRR;
    ctx.fillRect(54, 81, 3, 20);
    ctx.fillRect(57, 83, 2, 10);
    ctx.fillRect(42, 100, 12, 2);

    drawOutlinedText(ctx, S.front, 42, 40, cFC, 'center', 'bold 9px "Courier New", monospace', 1);
    drawOutlinedText(ctx, S.roof, 42, 65, cRF, 'center', 'bold 9px "Courier New", monospace', 1);
    drawOutlinedText(ctx, S.rear, 42, 91, damageColor(Math.max(z.RL || 0, z.RR || 0)), 'center', 'bold 9px "Courier New", monospace', 1);
  }

  // 6. F08: Render PSX Wanted Heat Stars (1-5) + Evading Flash / Busted Meter
  function renderWantedHud(heatLevel, heatEvading, bustedProgress, flashPhase) {
    const ctx = wantedCanvas.ctx;
    const w = wantedCanvas.canvas.width;
    const h = wantedCanvas.canvas.height;
    ctx.clearRect(0, 0, w, h);

    // Compact beveled steel backing strip behind the 5 stars
    ctx.fillStyle = 'rgba(14, 18, 24, 0.86)';
    ctx.fillRect(1, 1, w - 2, 22);
    const borderCol = heatLevel > 0
      ? (heatEvading
        ? ((flashPhase & 1) ? '#f5b832' : '#58c0f0')
        : ((flashPhase & 1) ? '#ff3c30' : '#3a8cff'))
      : '#6f7c8a';
    ctx.strokeStyle = '#080a0d';
    ctx.lineWidth = 2;
    ctx.strokeRect(1, 1, w - 2, 22);
    ctx.strokeStyle = borderCol;
    ctx.lineWidth = 1;
    ctx.strokeRect(1.5, 1.5, w - 3, 21);

    for (let i = 0; i < 5; i++) {
      const sx = 16 + i * 26;
      const sy = 12;
      const active = i < heatLevel;
      let fill = '#262d36';
      let stroke = '#090b0d';
      if (active) {
        if (heatEvading) {
          fill = (flashPhase & 1) ? '#ffd23f' : '#80641e';
          stroke = (flashPhase & 1) ? '#090b0d' : '#1b1d22';
        } else {
          // Crisp golden star with alternating red-blue pursuit strobe accent
          const strobe = ((flashPhase + i) & 3);
          if (strobe === 0) fill = '#ff4236';
          else if (strobe === 2) fill = '#3e96ff';
          else fill = '#ffd23f';
        }
      }
      drawPixelStar(ctx, sx, sy, 9.2, 4.1, fill, stroke);
    }

    // Compact BUSTED meter bar or EVADING status badge below stars
    if (bustedProgress > 0.05) {
      const bx = 2, by = 26, bw = w - 4, bh = 18;
      ctx.fillStyle = '#1c0c0c';
      ctx.fillRect(bx, by, bw, bh);
      ctx.fillStyle = (flashPhase & 1) ? '#e82e24' : '#b81e18';
      ctx.fillRect(bx + 2, by + 2, Math.round((bw - 4) * clamp(bustedProgress, 0, 1)), bh - 4);
      ctx.strokeStyle = '#ff7266';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
      const bustedLbl = (P && P.busted) || S.busted || 'BUSTED';
      drawOutlinedText(ctx, bustedLbl, w * 0.5, by + bh * 0.5 + 0.5, '#fff6e8', 'center', 'bold 10px "Courier New", monospace', 1);
    } else if (heatEvading && heatLevel > 0) {
      const bx = 14, by = 26, bw = w - 28, bh = 17;
      ctx.fillStyle = (flashPhase & 1) ? 'rgba(22, 46, 62, 0.92)' : 'rgba(48, 34, 12, 0.92)';
      ctx.fillRect(bx, by, bw, bh);
      ctx.strokeStyle = (flashPhase & 1) ? '#58d0ff' : '#f5b832';
      ctx.lineWidth = 1;
      ctx.strokeRect(bx + 0.5, by + 0.5, bw - 1, bh - 1);
      const evadingLbl = (P && P.evading) || S.evading || 'EVADING';
      drawOutlinedText(ctx, evadingLbl, w * 0.5, by + bh * 0.5 + 0.5, (flashPhase & 1) ? '#c8f2ff' : '#ffe28a', 'center', 'bold 9px "Courier New", monospace', 1);
    }
  }

  // A43: Flat primitive dirty-checking state per panel (zero per-frame string allocations)
  let lastMuted = null;
  let lastXray = null;
  let lastSlow = null;
  let lastSandbox = null;
  let lastWarnClass = null;
  let lastSandboxClass = null;
  let lastHudFullBtn = null;

  // Plaque primitives
  let plZone = null, plTarget = null, plAiCount = -1, plCarKey = null;
  // Top-center primitives
  let tcSpd = -1, tcGear = -99, tcRpm = -1, tcTrans = null, tcNos = -1, tcNosAct = -1, tcHp = -1, tcDmg = -1;
  // Top-right primitives
  let trEng = -1, trCool = -1, trOil = -1, trBrk = -1, trRpm = -1;
  // Bottom-left primitive bitmask
  let lastBlKey = -1;
  // Bottom-right primitive damage hash
  let lastBrDmg = -1;
  // On-foot primitives
  let footHpQ = -1, footStmQ = -1;
  // F08: Wanted stars & mechanical pills primitives
  let lastWantedVisible = null;
  let lastWantedKey = -1;
  let lastMechKey = -1;
  // G07: Contract tracker & quick-use item dirty-checking primitives
  let lastContractVisible = null;
  let lastContractTitle = null;
  let lastContractDist = -1;
  let lastContractReward = -1;
  let lastContractSec = -1;
  let lastQuickVisible = null;
  let lastQuickLabel = null;
  let lastQuickCount = -2;

  function zoneDamageHash(tel) {
    const z = tel && tel.zones;
    if (!z) return 0;
    return (
      (Math.round((z.FL || 0) * 10) << 0) ^
      (Math.round((z.FC || 0) * 10) << 4) ^
      (Math.round((z.FR || 0) * 10) << 8) ^
      (Math.round((z.ML || 0) * 10) << 12) ^
      (Math.round((z.MR || 0) * 10) << 16) ^
      (Math.round((z.RL || 0) * 10) << 20) ^
      (Math.round((z.RR || 0) * 10) << 24) ^
      (Math.round((z.ROOF || 0) * 10) << 28)
    );
  }

  function updateHUD(tel, uiState, pSim, tSim) {
    void pSim;
    void tSim;
    if (uiState && uiState.activeTrack) perfActiveTrack = uiState.activeTrack;

    // A43 / D02: Perf overlay driven by main update loop (no duplicate rAF), throttled to <= 2 Hz
    if (perfVisible) {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const hasRealFrameMs = uiState && typeof uiState.frameMs === 'number' && Number.isFinite(uiState.frameMs) && uiState.frameMs > 0;
      if (hasRealFrameMs) {
        const dtMs = clamp(uiState.frameMs, 1, 250);
        perfEmaMs = perfLastTickMs > 0 ? (perfEmaMs * 0.88 + dtMs * 0.12) : dtMs;
      } else if (perfLastTickMs > 0) {
        const dtMs = clamp(now - perfLastTickMs, 1, 250);
        perfEmaMs = perfEmaMs * 0.88 + dtMs * 0.12;
      }
      perfLastTickMs = now;
      if (perfLastPaintMs === 0 || (now - perfLastPaintMs >= 500)) {
        paintPerfOverlay(now, uiState);
      }
    }

    const anyWheelOut = Array.isArray(tel.wheelDetached) && tel.wheelDetached.some(Boolean);
    const anyTireBlown = Array.isArray(tel.tireBlown) && tel.tireBlown.some(Boolean);
    const warnMask =
      ((tel.radiatorHealth < 0.65) ? 1 : 0) |
      ((tel.coolantTemp > 105 || tel.engineTemp > 115) ? 2 : 0) |
      (tel.engineSeized ? 4 : 0) |
      ((tel.brakeTemp > 350) ? 8 : 0) |
      (((tel.fireIntensity || 0) > 0.05 || tel.exploded) ? 16 : 0) |
      ((anyWheelOut || anyTireBlown) ? 32 : 0) |
      (tel.driveshaftBroken ? 64 : 0) |
      (tel.steeringBroken ? 128 : 0);

    const warnActive = warnMask !== 0;
    const wantWarn = warnActive && !uiState.onFoot;
    if (lastWarnClass !== wantWarn) {
      lastWarnClass = wantWarn;
      document.body.classList.toggle('psx-warn-active', wantWarn);
    }
    const wantSandbox = !!uiState.sandboxOpen;
    if (lastSandboxClass !== wantSandbox) {
      lastSandboxClass = wantSandbox;
      document.body.classList.toggle('psx-sandbox-open', wantSandbox);
      menuMiniBtn.classList.toggle('active', wantSandbox);
    }
    const wantHudFull = !!uiState.hudFull;
    if (lastHudFullBtn !== wantHudFull) {
      lastHudFullBtn = wantHudFull;
      hudMiniBtn.classList.toggle('active', wantHudFull);
    }

    const dmgH = zoneDamageHash(tel);

    // Top-center speedometer + compact chassis HP (flat primitive dirty-check)
    if (!uiState.onFoot) {
      const spd = Math.min(999, Math.round(tel.speedKmh || 0));
      const gear = tel.gear | 0;
      const rpmQ = Math.round((tel.rpm || 0) / 25);
      const trans = tel.transmissionMode || 'a';
      const nosQ = Math.round((tel.nitroAmount !== undefined ? tel.nitroAmount : 1) * 50);
      const nosAct = tel.nitroActive ? 1 : 0;
      const hpQ = Math.round(computeIntegrity(tel) * 100);
      if (
        spd !== tcSpd || gear !== tcGear || rpmQ !== tcRpm || trans !== tcTrans ||
        nosQ !== tcNos || nosAct !== tcNosAct || hpQ !== tcHp || dmgH !== tcDmg
      ) {
        tcSpd = spd; tcGear = gear; tcRpm = rpmQ; tcTrans = trans;
        tcNos = nosQ; tcNosAct = nosAct; tcHp = hpQ; tcDmg = dmgH;
        renderTopCenter(tel);
      }
    } else {
      // B31: Read on-foot HP & stamina directly from uiState with safe defaults (no window.__PSX__ coupling)
      const rawHp = (uiState && uiState.playerHp !== undefined) ? uiState.playerHp : 1.0;
      const rawStm = (uiState && uiState.playerStamina !== undefined) ? uiState.playerStamina : 1.0;
      const hpNorm = clamp(Number.isFinite(rawHp) ? (rawHp > 1 ? rawHp / 100 : rawHp) : 1.0, 0, 1);
      const stmNorm = clamp(Number.isFinite(rawStm) ? rawStm : 1.0, 0, 1);
      const hQ = Math.round(hpNorm * 50);
      const sQ = Math.round(stmNorm * 50);
      if (hQ !== footHpQ || sQ !== footStmQ) {
        footHpQ = hQ;
        footStmQ = sQ;
        renderOnFootBar(hpNorm, stmNorm);
      }
    }

    // Full HUD panels (each independently dirty-checked with flat primitives)
    if (uiState.hudFull) {
      const zName = uiState.zoneName || '';
      const tMode = uiState.targetMode || '';
      const aiCnt = uiState.aiCount || 0;
      const cKey = uiState.carKey || '';
      if (zName !== plZone || tMode !== plTarget || aiCnt !== plAiCount || cKey !== plCarKey) {
        plZone = zName; plTarget = tMode; plAiCount = aiCnt; plCarKey = cKey;
        renderTopLeftPlaque(uiState);
      }

      const eT = Math.round(tel.engineTemp || 0);
      const cT = Math.round(tel.coolantTemp || 0);
      const oT = Math.round(tel.oilTemp || 0);
      const bT = Math.round(tel.brakeTemp || 0);
      const rQ = Math.round((tel.rpm || 0) / 40);
      const dScale = resolveDialScale(tel);
      const sKey = dScale.maxK * 1000 + Math.round(dScale.redlineK * 100);
      if (eT !== trEng || cT !== trCool || oT !== trOil || bT !== trBrk || rQ !== trRpm || sKey !== trScaleKey) {
        trEng = eT; trCool = cT; trOil = oT; trBrk = bT; trRpm = rQ; trScaleKey = sKey;
        renderTopRight(tel);
      }

      const blKey = warnMask | (uiState.gamepadConnected ? 256 : 0) | (tel.exploded ? 512 : 0) | (anyWheelOut ? 1024 : 0);
      if (blKey !== lastBlKey) {
        lastBlKey = blKey;
        renderBottomLeft(tel, uiState, anyWheelOut, anyTireBlown);
      }

      if (dmgH !== lastBrDmg) {
        lastBrDmg = dmgH;
        renderBottomRight(tel);
      }
    } else if (wantWarn) {
      const blKey = warnMask | (uiState.gamepadConnected ? 256 : 0) | (tel.exploded ? 512 : 0) | (anyWheelOut ? 1024 : 0);
      if (blKey !== lastBlKey) {
        lastBlKey = blKey;
        renderBottomLeft(tel, uiState, anyWheelOut, anyTireBlown);
      }
    }

    if (lastXray !== uiState.xray) {
      lastXray = uiState.xray;
      tileEls.xray.btn.classList.toggle('px-tile-active', uiState.xray);
      drawPixelIcon32(tileEls.xray.ctx, 'xray', uiState.xray);
    }
    if (lastSlow !== uiState.slowMo) {
      lastSlow = uiState.slowMo;
      tileEls.slowmo.btn.classList.toggle('px-tile-active', uiState.slowMo);
      drawPixelIcon32(tileEls.slowmo.ctx, 'slowmo', uiState.slowMo);
    }
    if (lastMuted !== uiState.muted) {
      lastMuted = uiState.muted;
      tileEls.sound.btn.classList.toggle('px-tile-active', uiState.muted);
      drawPixelIcon32(tileEls.sound.ctx, 'sound', uiState.muted);
    }
    if (tileEls.sandbox && lastSandbox !== uiState.sandboxOpen) {
      lastSandbox = uiState.sandboxOpen;
      tileEls.sandbox.btn.classList.toggle('px-tile-active', !!uiState.sandboxOpen);
      drawPixelIcon32(tileEls.sandbox.ctx, 'sandbox', !!uiState.sandboxOpen);
    }

    // F08: PSX Wanted Heat Stars (1-5) + Evading Flash / Busted Meter
    const heatLevel = clamp(Math.round((uiState && uiState.heatLevel) || 0), 0, 5);
    const heatEvading = Boolean(uiState && uiState.heatEvading);
    const bustedProgress = clamp((uiState && uiState.bustedProgress) || 0, 0, 1);
    const wantWanted = heatLevel > 0 || bustedProgress > 0.05;
    if (lastWantedVisible !== wantWanted) {
      lastWantedVisible = wantWanted;
      wantedWrap.classList.toggle('wanted-active', wantWanted);
      if (!wantWanted) lastWantedKey = -1;
    }
    if (wantWanted) {
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const flashPhase = (Math.floor(nowMs / 180)) & 3;
      const bustedQ = Math.round(bustedProgress * 40);
      const wKey = heatLevel | (heatEvading ? 8 : 0) | (flashPhase << 4) | (bustedQ << 7);
      if (wKey !== lastWantedKey) {
        lastWantedKey = wKey;
        renderWantedHud(heatLevel, heatEvading, bustedProgress, flashPhase);
      }
    }

    // F08: Compact PSX Mechanical Warning Pills near tachometer
    let puncturedCount = 0;
    if (tel && typeof tel.puncturedCount === 'number') {
      puncturedCount = tel.puncturedCount;
    } else if (uiState && typeof uiState.puncturedCount === 'number') {
      puncturedCount = uiState.puncturedCount;
    } else if (tel && Array.isArray(tel.tirePunctured)) {
      for (let i = 0; i < tel.tirePunctured.length; i++) {
        if (tel.tirePunctured[i]) puncturedCount++;
      }
    }
    const fuelLeakRate = Math.max(
      (tel && typeof tel.fuelLeakRate === 'number' ? tel.fuelLeakRate : 0),
      (tel && typeof tel.fuelLeak === 'number' ? tel.fuelLeak : 0),
      (uiState && typeof uiState.fuelLeakRate === 'number' ? uiState.fuelLeakRate : 0)
    );
    const fireIntensity = Math.max(
      (tel && typeof tel.fireIntensity === 'number' ? tel.fireIntensity : 0),
      (uiState && typeof uiState.fireIntensity === 'number' ? uiState.fireIntensity : 0)
    );
    const hasFlat = puncturedCount > 0;
    const hasFuel = fuelLeakRate > 0.1;
    const hasFire = fireIntensity > 0.05;
    const mechOnFoot = Boolean(uiState && uiState.onFoot);
    const mechKey =
      (hasFlat ? 1 : 0) |
      (hasFuel ? 2 : 0) |
      (hasFire ? 4 : 0) |
      (mechOnFoot ? 8 : 0) |
      ((Math.min(4, puncturedCount) & 7) << 4);
    if (mechKey !== lastMechKey) {
      lastMechKey = mechKey;
      const anyMech = !mechOnFoot && (hasFlat || hasFuel || hasFire);
      mechPillsWrap.classList.toggle('mech-active', anyMech);
      if (anyMech) {
        const flatBase = (M && M.flatTire) || S.flatTire || 'FLAT TIRE';
        mechTirePill.textContent = puncturedCount > 1 ? (flatBase + ' x' + puncturedCount) : flatBase;
        mechTirePill.style.display = hasFlat ? 'block' : 'none';
        mechFuelPill.textContent = (M && M.fuelLeak) || S.fuelLeak || 'FUEL LEAK';
        mechFuelPill.style.display = hasFuel ? 'block' : 'none';
        mechFirePill.textContent = (M && M.engineFire) || S.engineFire || 'ENGINE FIRE!';
        mechFirePill.style.display = hasFire ? 'block' : 'none';
      }
    }

    // G07: Active Contract Tracker Pill (#psx-contract-hud)
    const ac = uiState && (uiState.activeContract || uiState.contract);
    const hasFlatContract = Boolean(uiState && uiState.contractTitle);
    const wantContract = Boolean((ac && ac.active !== false) || hasFlatContract);
    if (lastContractVisible !== wantContract) {
      lastContractVisible = wantContract;
      contractWrap.classList.toggle('ct-active', wantContract);
      if (!wantContract) {
        lastContractTitle = null;
        lastContractDist = -1;
        lastContractReward = -1;
        lastContractSec = -1;
      }
    }
    if (wantContract) {
      const cKind = ac && ac.kind ? String(ac.kind) : '';
      const ctTitle = String(
        (ac && (ac.title || ac.label)) ||
        (cKind && C && C[cKind]) ||
        (uiState && uiState.contractTitle) ||
        cKind ||
        ((C && C.activeHeader) || 'CONTRACT')
      ).toUpperCase();
      const rawDist = ac
        ? (ac.distanceM !== undefined ? ac.distanceM : (ac.distance !== undefined ? ac.distance : (ac.distM !== undefined ? ac.distM : (ac.dist !== undefined ? ac.dist : 0))))
        : ((uiState && uiState.contractDistM) || 0);
      const ctDist = Math.max(0, Math.round(Number.isFinite(rawDist) ? rawDist : 0));
      const rawReward = ac
        ? (ac.reward !== undefined ? ac.reward : (ac.payout !== undefined ? ac.payout : (ac.cashReward !== undefined ? ac.cashReward : 0)))
        : ((uiState && uiState.contractReward) || 0);
      const ctReward = Math.max(0, Math.round(Number.isFinite(rawReward) ? rawReward : 0));
      const rawTime = ac
        ? (ac.timeLeftSec !== undefined ? ac.timeLeftSec : (ac.timeLeft !== undefined ? ac.timeLeft : (ac.remainingSec !== undefined ? ac.remainingSec : (ac.remaining !== undefined ? ac.remaining : (ac.timer !== undefined ? ac.timer : 0)))))
        : ((uiState && uiState.contractTimeLeft) || 0);
      const ctSec = Math.max(0, Math.ceil(Number.isFinite(rawTime) ? rawTime : 0));

      if (ctTitle !== lastContractTitle) {
        lastContractTitle = ctTitle;
        contractTitleEl.textContent = ctTitle;
      }
      if (ctDist !== lastContractDist) {
        lastContractDist = ctDist;
        contractDistEl.textContent = ctDist + ' m';
      }
      if (ctReward !== lastContractReward) {
        lastContractReward = ctReward;
        contractRewardEl.textContent = '+$' + ctReward;
      }
      if (ctSec !== lastContractSec) {
        lastContractSec = ctSec;
        const mm = String(Math.floor(ctSec / 60)).padStart(2, '0');
        const ss = String(ctSec % 60).padStart(2, '0');
        contractTimeEl.textContent = mm + ':' + ss;
        contractTimeEl.classList.toggle('ct-urgent', ctSec > 0 && ctSec <= 20);
      }
    }

    // G07: Quick-Use Item Indicator ([Q] ITEM (xN))
    const rawQuick = (uiState && typeof uiState.quickItemLabel === 'string') ? uiState.quickItemLabel.trim() : '';
    const rawQuickCnt = (uiState && typeof uiState.quickItemCount === 'number') ? uiState.quickItemCount : -1;
    const wantQuick = rawQuick.length > 0 && rawQuickCnt !== 0;
    if (wantQuick !== lastQuickVisible || rawQuick !== lastQuickLabel || rawQuickCnt !== lastQuickCount) {
      lastQuickVisible = wantQuick;
      lastQuickLabel = rawQuick;
      lastQuickCount = rawQuickCnt;
      quickItemPill.classList.toggle('qi-active', wantQuick);
      if (wantQuick) {
        let lbl = rawQuick.startsWith('[') ? rawQuick : ('[Q] ' + rawQuick);
        if (rawQuickCnt > 0 && lbl.indexOf('(x') === -1 && lbl.indexOf('(X') === -1) {
          lbl = lbl + ' (x' + rawQuickCnt + ')';
        }
        quickItemPill.textContent = lbl.toUpperCase();
      }
    }
  }

  // B38 / B39: Invalidate dialCache on resize and refresh all HUD strings + dirty flags on language change
  function onHudResize() {
    dialCache = null;
    trEng = -1;
  }
  window.addEventListener('resize', onHudResize);

  const unsubLang = onLangChange(function () {
    S = getStrings('hud');
    Z = getStrings('zones');
    AM = getStrings('aiModes');
    P = getStrings('police');
    M = getStrings('mechanical');
    C = getStrings('contract');
    contractHeaderEl.textContent = (C && C.activeHeader) || 'ACTIVE CONTRACT';
    menuMiniBtn.textContent = S.menuBtn;
    hudMiniBtn.textContent = S.hudBtn;
    for (let i = 0; i < tileDefs.length; i++) {
      const id = tileDefs[i].id;
      if (tileEls[id] && tileEls[id].lbl && S[id] !== undefined) {
        tileEls[id].lbl.textContent = S[id];
      }
    }
    _trRows[0].lbl = S.engine;
    _trRows[1].lbl = S.water;
    _trRows[2].lbl = S.oil;
    _trRows[3].lbl = S.brake;
    _lamps1[0].label = S.lampRadiator;
    _lamps1[1].label = S.lampOverheat;
    _lamps1[2].label = S.lampSeized;
    _lamps1[3].label = S.lampFade;
    _lamps2[0].label = S.lampFire;
    _lamps2[1].label = S.lampTireRim;
    _lamps2[2].label = S.lampShaft;
    _lamps2[3].label = S.lampSteering;
    dialCache = null;
    plZone = null;
    tcSpd = -1;
    trEng = -1;
    lastBlKey = -1;
    lastBrDmg = -1;
    footHpQ = -1;
    lastWantedKey = -1;
    lastMechKey = -1;
    lastContractTitle = null;
    perfLastPaintMs = 0;
  });

  return {
    updateHUD: updateHUD,
    togglePerfOverlay: togglePerfOverlay,
    isPerfOverlayOpen: function () { return perfVisible; },
    dispose: function () {
      window.removeEventListener('keydown', onPerfKey);
      window.removeEventListener('resize', onHudResize);
      unsubLang();
      dialCache = null;
      perfPanel.remove();
      wantedWrap.remove();
      mechPillsWrap.remove();
      contractWrap.remove();
      quickItemPill.remove();
    }
  };
}

export { buildPixelHUD, makePixelCanvas, getCarbonPattern, drawOutlinedText, drawBeveledPoly, drawRivet, drawPixelIcon32 };
