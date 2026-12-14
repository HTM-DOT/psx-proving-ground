import { clamp } from '../shared/math.js';

// PROP-099 / PROP-107 / PROP-108: Procedural PSX Pixel HUD
// - 2-pass strokeText/fillText (zero shadowBlur, zero 9x fillText)
// - Integer 1:1 pixel canvases with >= 9px typography floor
// - Per-panel dirty checking & pre-allocated scratch buffers (zero per-tick allocations)
// - Compact open-world chassis integrity micro-widget + on-foot HP/stamina strip
// - F3 / Shift+H toggled <= 2 Hz perf telemetry overlay (hidden by default)

const HUD_I18N = {
  en: {
    menuBtn: '[TAB] MENU',
    hudBtn: '[`] HUD',
    zone: 'ZONE:',
    ai: 'AI:',
    noAi: 'NO AI',
    telemetry: 'TELEMETRY',
    engine: 'ENG',
    water: 'WTR',
    oil: 'OIL',
    brake: 'BRK',
    ctrlActive: 'CTRL ACTIVE',
    ctrlHint: 'R-STICK CAM / R3',
    kbActive: 'WASD / MOUSE',
    kbHint: 'Q/E/V CAM / SPACE',
    hp: 'HP',
    stm: 'STM',
    car: '1-8 CAR',
    target: 'T AI MODE',
    xray: 'X X-RAY',
    cam: 'C CAM',
    slowmo: 'L SLOW-MO',
    repair: 'R REPAIR',
    sound: 'M SOUND',
    sandbox: 'TAB MENU',
  },
  pt: {
    menuBtn: '[TAB] MENU',
    hudBtn: '[`] HUD',
    zone: 'ZONA:',
    ai: 'IA:',
    noAi: 'SEM IA',
    telemetry: 'TELEMETRIA',
    engine: 'MOT',
    water: 'AGUA',
    oil: 'OLEO',
    brake: 'FREIO',
    ctrlActive: 'CONTROLE ON',
    ctrlHint: 'R-STICK CAM / R3',
    kbActive: 'WASD / MOUSE',
    kbHint: 'Q/E/V CAM / ESPACO',
    hp: 'HP',
    stm: 'EST',
    car: '1-8 CARRO',
    target: 'T MODO IA',
    xray: 'X RAIO-X',
    cam: 'C CAM',
    slowmo: 'L LENTO',
    repair: 'R REPARO',
    sound: 'M SOM',
    sandbox: 'TAB MENU',
  },
};

function getHudStrings() {
  const raw = (typeof window !== 'undefined' && window.__PSX_LANG__) || 'en';
  return String(raw).toLowerCase().startsWith('pt') ? HUD_I18N.pt : HUD_I18N.en;
}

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
const SHELL_PTS = [
  [6, 18], [76, 18], [80, 2], [210, 2], [214, 6],
  [214, 110], [210, 114], [6, 114], [2, 110], [2, 22]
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
  hudRoot.innerHTML = '';
  const S = getHudStrings();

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
    tileEls[td.id] = { btn: btn, ctx: ic.ctx };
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

  // --- BOTTOM-RIGHT TELEMETRY (CAR WIREFRAME + PIXEL MINIMAP, 1:1 integer pixels) ---
  const botRight = document.createElement('div');
  botRight.className = 'hud-br';
  const teleCanvas = makePixelCanvas(216, 116, 216, 116);
  botRight.appendChild(teleCanvas.canvas);
  hudRoot.appendChild(botRight);

  // --- PROP-108: PERF TELEMETRY PANEL (hidden by default, F3 / Shift+H, <= 2 Hz) ---
  const perfPanel = document.createElement('div');
  perfPanel.id = 'psx-perf-panel';
  perfPanel.className = 'perf-hidden';
  perfPanel.textContent = 'PERF [F3]\nFPS -- | -- ms\nCALLS -- | TRIS --\nGEOS -- | CHUNKS --';
  hudRoot.appendChild(perfPanel);

  let perfVisible = false;
  let perfRafId = 0;
  let perfLastRafMs = 0;
  let perfLastPaintMs = 0;
  let perfEmaMs = 16.7;
  let perfActiveTrack = track;
  let perfUiState = null;

  function samplePerfFrame(now) {
    if (!perfVisible) {
      perfRafId = 0;
      return;
    }
    if (perfLastRafMs > 0) {
      const dtMs = clamp(now - perfLastRafMs, 1, 250);
      perfEmaMs = perfEmaMs * 0.88 + dtMs * 0.12;
    }
    perfLastRafMs = now;
    if (now - perfLastPaintMs >= 500) {
      perfLastPaintMs = now;
      const fps = Math.round(1000 / Math.max(1, perfEmaMs));
      const msStr = perfEmaMs.toFixed(1);
      const dbg = (typeof window !== 'undefined' && window.__PSX__) ? window.__PSX__ : null;
      const info = (perfUiState && perfUiState.rendererInfo) ||
        (dbg && dbg.pipe && dbg.pipe.renderer && dbg.pipe.renderer.info) || null;
      const calls = info && info.render ? info.render.calls : '--';
      const tris = info && info.render ? info.render.triangles : '--';
      const geos = info && info.memory ? info.memory.geometries : '--';
      const trk = (perfUiState && perfUiState.activeTrack) || perfActiveTrack;
      let chunks = '--';
      if (trk) {
        if (typeof trk.chunkCount === 'number') chunks = trk.chunkCount;
        else if (trk.streamer && typeof trk.streamer.chunkCount === 'number') chunks = trk.streamer.chunkCount;
        else if (trk.chunks && typeof trk.chunks.size === 'number') chunks = trk.chunks.size;
      }
      perfPanel.textContent =
        'PERF [F3]\n' +
        'FPS ' + fps + ' | ' + msStr + ' ms\n' +
        'CALLS ' + calls + ' | TRIS ' + tris + '\n' +
        'GEOS ' + geos + ' | CHUNKS ' + chunks;
    }
    perfRafId = requestAnimationFrame(samplePerfFrame);
  }

  function togglePerfOverlay(force) {
    const next = typeof force === 'boolean' ? force : !perfVisible;
    if (next === perfVisible) return perfVisible;
    perfVisible = next;
    perfPanel.classList.toggle('perf-hidden', !perfVisible);
    if (perfVisible) {
      perfLastRafMs = 0;
      perfLastPaintMs = 0;
      if (!perfRafId) perfRafId = requestAnimationFrame(samplePerfFrame);
    } else if (perfRafId) {
      cancelAnimationFrame(perfRafId);
      perfRafId = 0;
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

  // Short zone names for the HUD plaque
  const ZONE_SHORT = {
    'CENTRAL YARD': 'YARD',
    'IMPACT ZONE': 'IMPACT',
    'SUSPENSION TRACK': 'SUSPENSION',
    'JUMP RAMP': 'RAMP',
    'DIRT/TARMAC CIRCUIT': 'CIRCUIT'
  };
  const TARGET_SHORT = {
    parked: 'IDLE', patrol: 'TRAFFIC', headon: 'HEAD-ON',
    IDLE: 'IDLE', TRAFFIC: 'TRAFFIC', CHASE: 'CHASE', POLICE: 'POLICE', DERBY: 'DERBY'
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
    { label: 'RADIATOR', active: false, bgOff: '#5c3c12', bgOn: '#d88218', borderOn: '#ffd068', textOn: '#fff8e0' },
    { label: 'OVERHEAT', active: false, bgOff: '#1c5c28', bgOn: '#d83622', borderOn: '#ff9668', textOn: '#fff2e8' },
    { label: 'SEIZED', active: false, bgOff: '#681c18', bgOn: '#e62418', borderOn: '#ff8a80', textOn: '#ffffff' },
    { label: 'FADE', active: false, bgOff: '#3b4a5a', bgOn: '#d8681c', borderOn: '#ffc068', textOn: '#fff8e8' }
  ];
  const _lamps2 = [
    { label: 'FIRE', active: false, bgOff: '#3d1c16', bgOn: '#e84214', borderOn: '#ffd658', textOn: '#fff8d8' },
    { label: 'TIRE/RIM', active: false, bgOff: '#2e343c', bgOn: '#d87a1c', borderOn: '#ffd068', textOn: '#fff8e0' },
    { label: 'SHAFT', active: false, bgOff: '#2c303a', bgOn: '#d62828', borderOn: '#ff9080', textOn: '#ffffff' },
    { label: 'STEERING', active: false, bgOff: '#2c303a', bgOn: '#d6681c', borderOn: '#ffc868', textOn: '#ffffff' }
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
    const zShort = ZONE_SHORT[zFull] || (zFull.length > 13 ? zFull.split(' ')[0].slice(0, 13) : zFull);
    const tBase = TARGET_SHORT[uiState.targetMode] || 'IDLE';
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

    // Orange-framed trapezoidal gear badge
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

    // Dark-steel RPM pill right of gear badge
    drawBeveledPoly(ctx, RPM_PTS, getCarbonPattern(ctx), '#090b0d', '#8c96a4', '#343b42');
    drawOutlinedText(ctx, rpmStr, 120, 53, '#f5c638', 'center', 'italic bold 10px "Courier New", monospace', 1);

    // Transmission mode tag (A/M) left of gear badge
    const tMode = tel.transmissionMode === 'manual' ? 'M' : 'A';
    drawOutlinedText(ctx, tMode, 36, 53, tel.transmissionMode === 'manual' ? '#ff9e38' : '#8fd0f0', 'center', 'bold 10px "Courier New", monospace', 1);

    // Compact NOS bar below with >= 9px integer label
    const nosAmt = tel.nitroAmount !== undefined ? clamp(tel.nitroAmount, 0, 1) : 1.0;
    const nx = 46, ny = 68, nw = 114, nh = 6;
    ctx.fillStyle = '#090b0d';
    ctx.fillRect(nx, ny, nw, nh);
    ctx.fillStyle = tel.nitroActive ? '#7ef4ff' : '#2898e8';
    ctx.fillRect(nx + 1, ny + 1, Math.round((nw - 2) * nosAmt), nh - 2);
    drawOutlinedText(ctx, 'NOS', nx - 4, ny + 3, tel.nitroActive ? '#9cf8ff' : '#70b4e0', 'right', 'bold 9px "Courier New", monospace', 1);

    // PROP-107: Compact open-world vehicle damage/integrity micro-widget (46x26 px)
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

    // Micro 12x20 chassis icon on left of widget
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

    // Compact HP percentage + bar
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

    // HP row
    drawOutlinedText(ctx, S.hp, 6, 8, '#6ce87a', 'left', 'bold 9px "Courier New", monospace', 1);
    ctx.fillStyle = '#090b0d';
    ctx.fillRect(30, 5, 110, 6);
    ctx.fillStyle = damageColor(1 - hpNorm);
    ctx.fillRect(31, 6, Math.round(108 * hpNorm), 4);

    // Stamina row
    drawOutlinedText(ctx, S.stm, 6, 19, '#70d4f4', 'left', 'bold 9px "Courier New", monospace', 1);
    ctx.fillStyle = '#090b0d';
    ctx.fillRect(30, 16, 110, 6);
    ctx.fillStyle = stmNorm < 0.25 ? '#f2b42c' : '#4cc2f0';
    ctx.fillRect(31, 17, Math.round(108 * stmNorm), 4);
  }

  // 3. Render Top-Right Thermal Wing + Circular Analog RPM Dial
  function renderTopRight(tel) {
    const ctx = tachCanvas.ctx;
    const w = tachCanvas.canvas.width;
    const h = tachCanvas.canvas.height;
    ctx.clearRect(0, 0, w, h);

    drawBeveledPoly(ctx, WING_PTS, getCarbonPattern(ctx), '#0a0c0e', '#8e99a6', '#343b42');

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
      drawOutlinedText(ctx, _trRows[i].lbl, 10, ry, _trRows[i].lCol, 'left', 'bold 9px "Courier New", monospace', 1);
      drawOutlinedText(ctx, _trRows[i].val, 114, ry, _trRows[i].vCol, 'right', 'bold 9px "Courier New", monospace', 1);
    }

    const cx = 170, cy = 48, rOuter = 44;
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
    ctx.fillStyle = '#0a0c0e';
    ctx.fill();

    if (!ctx._psxRimGrad) {
      const rg = ctx.createLinearGradient(cx - rOuter, cy - rOuter, cx + rOuter, cy + rOuter);
      rg.addColorStop(0, '#c8d2dc');
      rg.addColorStop(0.45, '#5c6670');
      rg.addColorStop(1, '#262c32');
      ctx._psxRimGrad = rg;
    }
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter - 1.5, 0, Math.PI * 2);
    ctx.fillStyle = ctx._psxRimGrad;
    ctx.fill();

    ctx.beginPath();
    ctx.arc(cx, cy, rOuter - 5, 0, Math.PI * 2);
    ctx.fillStyle = '#1b1f24';
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#090b0d';
    ctx.stroke();

    const startAng = Math.PI * 0.75;
    const sweep = Math.PI * 1.50;

    const redStart = startAng + (6.5 / 8.0) * sweep;
    const redEnd = startAng + sweep;
    ctx.beginPath();
    ctx.arc(cx, cy, rOuter - 8.5, redStart, redEnd);
    ctx.strokeStyle = '#df3226';
    ctx.lineWidth = 4;
    ctx.stroke();

    for (let i = 0; i <= 16; i++) {
      const val = i * 0.5;
      const ang = startAng + (val / 8.0) * sweep;
      const isMajor = (i % 2 === 0);
      const rIn = isMajor ? (rOuter - 12) : (rOuter - 9.5);
      const rOut = rOuter - 6;
      ctx.strokeStyle = val >= 6.5 ? '#ff5244' : '#d8e0e8';
      ctx.lineWidth = isMajor ? 1.5 : 1;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(ang) * rIn, cy + Math.sin(ang) * rIn);
      ctx.lineTo(cx + Math.cos(ang) * rOut, cy + Math.sin(ang) * rOut);
      ctx.stroke();

      if (isMajor) {
        const rNum = rOuter - 19.5;
        const nx = cx + Math.cos(ang) * rNum;
        const ny = cy + Math.sin(ang) * rNum;
        drawOutlinedText(ctx, String(i / 2), nx, ny, val >= 7 ? '#ff6454' : '#f0f4f8', 'center', 'bold 9px "Courier New", monospace', 1);
      }
    }

    drawOutlinedText(ctx, 'RPM', cx, cy + 21, '#b8c2cc', 'center', 'bold 9px "Courier New", monospace', 1);

    const rpmK = clamp((tel.rpm || 0) / 1000.0, 0, 8.0);
    const nAng = startAng + (rpmK / 8.0) * sweep;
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

    _lamps2[0].label = tel.exploded ? 'EXPLODED' : 'FIRE';
    _lamps2[0].active = (tel.fireIntensity || 0) > 0.05 || Boolean(tel.exploded);
    _lamps2[1].label = anyWheelOut ? 'NO WHEEL' : 'TIRE/RIM';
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

  // 5. Render Bottom-Right TELEMETRY (Car Wireframe + Live Pixel Minimap)
  function renderBottomRight(tel, pSim, tSim, uiState) {
    const ctx = teleCanvas.ctx;
    const w = teleCanvas.canvas.width;
    const h = teleCanvas.canvas.height;
    ctx.clearRect(0, 0, w, h);

    drawBeveledPoly(ctx, SHELL_PTS, getCarbonPattern(ctx), '#0a0c0e', '#9aa6b4', '#30363e');
    drawOutlinedText(ctx, S.telemetry, 145, 11, '#f4f6f8', 'center', 'bold 9px "Courier New", monospace', 1);

    // Left Bay: Pixel-art Top-Down Wireframe Car Silhouette (8 zones)
    ctx.fillStyle = '#14181c';
    ctx.fillRect(7, 23, 62, 86);
    ctx.strokeStyle = '#3c444d';
    ctx.lineWidth = 1;
    ctx.strokeRect(7.5, 23.5, 61, 85);

    const z = tel.zones;
    const cFL = damageColor(z.FL);
    const cFC = damageColor(z.FC);
    const cFR = damageColor(z.FR);
    const cML = damageColor(z.ML);
    const cMR = damageColor(z.MR);
    const cRL = damageColor(z.RL);
    const cRR = damageColor(z.RR);
    const cRF = damageColor(z.ROOF);

    // Centered at x=38, y=66
    ctx.fillStyle = cFC;
    ctx.fillRect(28, 28, 20, 2);
    ctx.fillRect(26, 30, 24, 1);
    ctx.fillRect(29, 31, 18, 1);
    ctx.fillStyle = cFL;
    ctx.fillRect(23, 30, 3, 20);
    ctx.fillRect(21, 36, 2, 10);
    ctx.fillStyle = cFR;
    ctx.fillRect(50, 30, 3, 20);
    ctx.fillRect(53, 36, 2, 10);
    ctx.fillStyle = cML;
    ctx.fillRect(23, 52, 2, 28);
    ctx.fillRect(19, 52, 4, 3);
    ctx.fillStyle = cMR;
    ctx.fillRect(51, 52, 2, 28);
    ctx.fillRect(53, 52, 4, 3);

    ctx.strokeStyle = cRF;
    ctx.lineWidth = 1;
    ctx.strokeRect(27.5, 49.5, 21, 32);
    ctx.beginPath();
    ctx.moveTo(25, 50); ctx.lineTo(28, 53);
    ctx.moveTo(51, 50); ctx.lineTo(48, 53);
    ctx.moveTo(25, 81); ctx.lineTo(28, 78);
    ctx.moveTo(51, 81); ctx.lineTo(48, 78);
    ctx.stroke();

    ctx.fillStyle = cRL;
    ctx.fillRect(23, 82, 3, 20);
    ctx.fillRect(21, 84, 2, 10);
    ctx.fillRect(26, 101, 12, 2);
    ctx.fillStyle = cRR;
    ctx.fillRect(50, 82, 3, 20);
    ctx.fillRect(53, 84, 2, 10);
    ctx.fillRect(38, 101, 12, 2);

    drawOutlinedText(ctx, 'FRT', 38, 41, cFC, 'center', 'bold 9px "Courier New", monospace', 1);
    drawOutlinedText(ctx, 'ROOF', 38, 66, cRF, 'center', 'bold 9px "Courier New", monospace', 1);
    drawOutlinedText(ctx, 'REAR', 38, 92, damageColor(Math.max(z.RL, z.RR)), 'center', 'bold 9px "Courier New", monospace', 1);

    // Right Bay: Live Pixelized Dynamic Multi-Map Minimap
    const mx = 74, my = 21, mw = 134, mh = 88;
    const activeTrack = uiState.activeTrack || track;
    const mb = (activeTrack && activeTrack.mapBounds) || { minX: -130, maxX: 130, minZ: -130, maxZ: 130 };
    const spanX = Math.max(40, mb.maxX - mb.minX);
    const spanZ = Math.max(40, mb.maxZ - mb.minZ);
    ctx.save();
    ctx.beginPath();
    ctx.rect(mx, my, mw, mh);
    ctx.clip();

    function wxToM(wx) { return mx + ((wx - mb.minX) / spanX) * mw; }
    function wzToM(wz) { return my + ((wz - mb.minZ) / spanZ) * mh; }

    const mapId = uiState.mapId || 'proving';
    if (mapId === 'touge') {
      ctx.fillStyle = '#253226';
      ctx.fillRect(mx, my, mw, mh);
      const path = (activeTrack && activeTrack.targetPath) || (activeTrack && activeTrack.spawns && activeTrack.spawns.targetPath) || [];
      if (path.length > 2) {
        ctx.strokeStyle = '#5c636b';
        ctx.lineWidth = 5;
        ctx.beginPath();
        for (let i = 0; i < path.length; i++) {
          const px0 = wxToM(path[i].x);
          const pz0 = wzToM(path[i].z);
          if (i === 0) ctx.moveTo(px0, pz0);
          else ctx.lineTo(px0, pz0);
        }
        ctx.closePath();
        ctx.stroke();
        ctx.strokeStyle = '#d4aa3c';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    } else if (mapId === 'derby') {
      ctx.fillStyle = '#3a3026';
      ctx.fillRect(mx, my, mw, mh);
      ctx.strokeStyle = '#6c727a';
      ctx.lineWidth = 4;
      ctx.strokeRect(mx + 6, my + 6, mw - 12, mh - 12);
      ctx.strokeStyle = '#8b96a0';
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.moveTo(wxToM(-32), wzToM(0)); ctx.lineTo(wxToM(32), wzToM(0));
      ctx.moveTo(wxToM(0), wzToM(-32)); ctx.lineTo(wxToM(0), wzToM(32));
      ctx.stroke();
    } else {
      ctx.fillStyle = '#33383e';
      ctx.fillRect(mx, my, mw, mh);
      ctx.strokeStyle = '#5a5f66';
      ctx.lineWidth = 6;
      ctx.strokeRect(wxToM(-106), wzToM(-106), (212 / spanX) * mw, (212 / spanZ) * mh);
      ctx.strokeStyle = '#806444';
      ctx.lineWidth = 5;
      ctx.beginPath();
      ctx.moveTo(wxToM(106), wzToM(-72));
      ctx.lineTo(wxToM(106), wzToM(106));
      ctx.lineTo(wxToM(-58), wzToM(106));
      ctx.stroke();
      ctx.fillStyle = '#22262b';
      ctx.fillRect(wxToM(-11), wzToM(-95), (22 / spanX) * mw, (190 / spanZ) * mh);
      ctx.fillStyle = '#c8a848';
      ctx.fillRect(Math.round(wxToM(0)), wzToM(-93), 1, (186 / spanZ) * mh);
      ctx.fillStyle = '#9a7e48';
      ctx.fillRect(wxToM(25), wzToM(-56), (14 / spanX) * mw, (112 / spanZ) * mh);
      ctx.fillStyle = '#6c7c8c';
      ctx.fillRect(wxToM(-42), wzToM(-48), (12 / spanX) * mw, (86 / spanZ) * mh);
      ctx.fillStyle = '#e04838';
      ctx.fillRect(wxToM(-12), wzToM(-97), (24 / spanX) * mw, 3);
    }

    const aiList = Array.isArray(tSim) ? tSim : (tSim ? [tSim] : []);
    for (let i = 0; i < aiList.length; i++) {
      const asim = aiList[i];
      if (!asim) continue;
      const tx = Math.round(wxToM(asim.pos.x));
      const tz = Math.round(wzToM(asim.pos.z));
      ctx.fillStyle = '#090b0d';
      ctx.fillRect(tx - 3, tz - 3, 6, 6);
      ctx.fillStyle = '#f2b824';
      ctx.fillRect(tx - 2, tz - 2, 4, 4);
    }

    if (pSim) {
      const px = Math.round(wxToM(pSim.pos.x));
      const pz = Math.round(wzToM(pSim.pos.z));
      const hx = Math.round(-Math.sin(pSim.yaw) * 6);
      const hz = Math.round(-Math.cos(pSim.yaw) * 6);
      ctx.strokeStyle = '#ffffff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(px, pz);
      ctx.lineTo(px + hx, pz + hz);
      ctx.stroke();

      ctx.fillStyle = '#090b0d';
      ctx.fillRect(px - 3, pz - 3, 6, 6);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(px - 2, pz - 2, 4, 4);
    }

    const zShort = ZONE_SHORT[uiState.zoneName] || String(uiState.zoneName || 'YARD').slice(0, 14);
    drawOutlinedText(ctx, zShort, mx + mw - 4, my + 10, '#f4f6f8', 'right', 'bold 9px "Courier New", monospace', 1);

    ctx.restore();
    ctx.strokeStyle = '#0a0c0e';
    ctx.lineWidth = 1;
    ctx.strokeRect(mx + 0.5, my + 0.5, mw - 1, mh - 1);
  }

  // Dirty-checking state per panel (PROP-099)
  let lastMuted = null;
  let lastXray = null;
  let lastSlow = null;
  let lastSandbox = null;
  let lastWarnClass = null;
  let lastSandboxClass = null;
  let lastHudFullBtn = null;
  let lastPlaqueKey = '';
  let lastTcKey = '';
  let lastTrKey = '';
  let lastBlKey = -1;
  let lastBrKey = '';
  let lastFootKey = '';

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
    perfUiState = uiState;
    if (uiState && uiState.activeTrack) perfActiveTrack = uiState.activeTrack;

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

    // Top-center speedometer + compact chassis HP (dirty-checked)
    if (!uiState.onFoot) {
      const tcSpeed = Math.min(999, Math.round(tel.speedKmh || 0));
      const tcRpm = Math.round((tel.rpm || 0) / 25);
      const tcNos = Math.round((tel.nitroAmount !== undefined ? tel.nitroAmount : 1) * 50);
      const tcHp = Math.round(computeIntegrity(tel) * 100);
      const dmgH = zoneDamageHash(tel);
      const tcKey = tcSpeed + '|' + tel.gear + '|' + tcRpm + '|' + (tel.transmissionMode || 'a') + '|' + tcNos + '|' + (tel.nitroActive ? 1 : 0) + '|' + tcHp + '|' + dmgH;
      if (tcKey !== lastTcKey) {
        lastTcKey = tcKey;
        renderTopCenter(tel);
      }
    } else {
      // On-foot compact HP / Stamina strip (dirty-checked)
      const dbg = (typeof window !== 'undefined' && window.__PSX__) ? window.__PSX__ : null;
      const footSt = (dbg && dbg.getOnFoot && dbg.getOnFoot() && dbg.getOnFoot().state) || null;
      const hpNorm = clamp(
        uiState.playerHp !== undefined ? uiState.playerHp :
          (footSt && footSt.hp !== undefined ? footSt.hp : 1.0),
        0, 1
      );
      const stmNorm = clamp(
        uiState.playerStamina !== undefined ? uiState.playerStamina :
          (footSt && footSt.stamina !== undefined ? footSt.stamina : 1.0),
        0, 1
      );
      const footKey = Math.round(hpNorm * 50) + '|' + Math.round(stmNorm * 50);
      if (footKey !== lastFootKey) {
        lastFootKey = footKey;
        renderOnFootBar(hpNorm, stmNorm);
      }
    }

    // Full HUD panels (each independently dirty-checked)
    if (uiState.hudFull) {
      const plKey = (uiState.zoneName || '') + '|' + (uiState.targetMode || '') + '|' + (uiState.aiCount || 0) + '|' + (uiState.carKey || '');
      if (plKey !== lastPlaqueKey) {
        lastPlaqueKey = plKey;
        renderTopLeftPlaque(uiState);
      }

      const trKey =
        Math.round(tel.engineTemp || 0) + '|' +
        Math.round(tel.coolantTemp || 0) + '|' +
        Math.round(tel.oilTemp || 0) + '|' +
        Math.round(tel.brakeTemp || 0) + '|' +
        Math.round((tel.rpm || 0) / 40);
      if (trKey !== lastTrKey) {
        lastTrKey = trKey;
        renderTopRight(tel);
      }

      const blKey = warnMask | (uiState.gamepadConnected ? 256 : 0) | (tel.exploded ? 512 : 0) | (anyWheelOut ? 1024 : 0);
      if (blKey !== lastBlKey) {
        lastBlKey = blKey;
        renderBottomLeft(tel, uiState, anyWheelOut, anyTireBlown);
      }

      if (uiState.mapId !== 'cityCross') {
        const px = pSim && pSim.pos ? Math.round(pSim.pos.x) : 0;
        const pz = pSim && pSim.pos ? Math.round(pSim.pos.z) : 0;
        const py = pSim ? Math.round((pSim.yaw || 0) * 20) : 0;
        const brKey = (uiState.mapId || '') + '|' + (uiState.zoneName || '') + '|' + px + '|' + pz + '|' + py + '|' + zoneDamageHash(tel) + '|' + (Array.isArray(tSim) ? tSim.length : 0);
        if (brKey !== lastBrKey) {
          lastBrKey = brKey;
          renderBottomRight(tel, pSim, tSim, uiState);
        }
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
  }

  return {
    updateHUD: updateHUD,
    togglePerfOverlay: togglePerfOverlay,
    isPerfOverlayOpen: function () { return perfVisible; },
    dispose: function () {
      window.removeEventListener('keydown', onPerfKey);
      if (perfRafId) { cancelAnimationFrame(perfRafId); perfRafId = 0; }
      perfPanel.remove();
    }
  };
}

export { buildPixelHUD, makePixelCanvas, getCarbonPattern, drawOutlinedText, drawBeveledPoly, drawRivet, drawPixelIcon32 };
