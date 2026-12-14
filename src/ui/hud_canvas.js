import { clamp } from '../shared/math.js';

// PROP-96: Extracted procedural PSX Pixel HUD module (zero per-tick CanvasGradient allocations)
  function makePixelCanvas(w, h, cssW, cssH) {
    const c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    c.style.width = cssW + 'px';
    c.style.height = cssH + 'px';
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

  function drawOutlinedText(ctx, text, x, y, fill, align, font, outlineW) {
    ctx.font = font || 'bold 9px "Courier New", monospace';
    ctx.textAlign = align || 'left';
    ctx.textBaseline = 'middle';
    const r = outlineW || 1;
    ctx.fillStyle = '#090b0d';
    for (let ox = -r; ox <= r; ox++) {
      for (let oy = -r; oy <= r; oy++) {
        if (ox === 0 && oy === 0) continue;
        ctx.fillText(text, Math.round(x + ox), Math.round(y + oy));
      }
    }
    ctx.fillStyle = fill || '#f4f6f8';
    ctx.fillText(text, Math.round(x), Math.round(y));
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

    // Inner metallic bevel highlight & shadow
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
   * Draws each procedural 32x32 pixel-art icon for the 7 top-left HUD tiles.
   */
  function drawPixelIcon32(ctx, kind, active) {
    ctx.clearRect(0, 0, 32, 32);
    ctx.imageSmoothingEnabled = false;

    if (kind === 'car') {
      // Crisp 3/4 pixel sport coupe/sedan
      ctx.fillStyle = '#111418';
      ctx.fillRect(4, 15, 24, 9);
      ctx.fillRect(8, 10, 16, 6);
      // Silver-white sculpted bodywork
      ctx.fillStyle = '#dce4ec';
      ctx.fillRect(5, 16, 22, 6);
      ctx.fillRect(9, 11, 14, 5);
      // Shaded lower sill
      ctx.fillStyle = '#8b97a6';
      ctx.fillRect(5, 20, 22, 2);
      // Tinted windshield & side glass
      ctx.fillStyle = '#2b3e50';
      ctx.fillRect(10, 12, 8, 4);
      ctx.fillStyle = '#5a7f9e';
      ctx.fillRect(11, 12, 3, 2);
      // Rear spoiler
      ctx.fillStyle = '#b4c0cc';
      ctx.fillRect(23, 12, 4, 2);
      // Headlights
      ctx.fillStyle = '#ffe878';
      ctx.fillRect(5, 17, 3, 2);
      // Wheels
      ctx.fillStyle = '#101215';
      ctx.fillRect(7, 21, 5, 4);
      ctx.fillRect(20, 21, 5, 4);
      ctx.fillStyle = '#b0bac4';
      ctx.fillRect(9, 22, 2, 2);
      ctx.fillRect(22, 22, 2, 2);
    } else if (kind === 'target') {
      // Bright green sniper crosshair target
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
      // Glowing cyan wireframe pixel car
      const col = active ? '#9ef6ff' : '#4ce0f0';
      ctx.fillStyle = '#0c242e';
      ctx.fillRect(3, 8, 26, 17);
      ctx.fillStyle = col;
      // Outer wireframe body
      ctx.fillRect(5, 15, 22, 1);
      ctx.fillRect(5, 21, 22, 1);
      ctx.fillRect(5, 15, 1, 7);
      ctx.fillRect(26, 15, 1, 7);
      // Roof wireframe
      ctx.fillRect(10, 10, 12, 1);
      ctx.fillRect(9, 11, 1, 4);
      ctx.fillRect(22, 11, 1, 4);
      ctx.fillRect(15, 11, 1, 10);
      // Internal engine & axle ribs
      ctx.fillStyle = '#e0fbff';
      ctx.fillRect(8, 17, 5, 3);
      ctx.fillRect(16, 18, 7, 1);
      ctx.fillRect(8, 22, 4, 2);
      ctx.fillRect(20, 22, 4, 2);
    } else if (kind === 'cam') {
      // Retro pixel cinema/video camera with twin reels
      ctx.fillStyle = '#111418';
      ctx.fillRect(6, 14, 14, 11);
      ctx.fillStyle = '#8b96a4';
      ctx.fillRect(7, 15, 12, 9);
      ctx.fillStyle = '#535c66';
      ctx.fillRect(7, 21, 12, 3);
      // Lens cone
      ctx.fillStyle = '#c2ccd6';
      ctx.fillRect(20, 16, 3, 7);
      ctx.fillRect(23, 14, 4, 11);
      ctx.fillStyle = '#2d3742';
      ctx.fillRect(24, 16, 2, 7);
      // Twin film reels on top
      ctx.fillStyle = '#b8c2ce';
      ctx.fillRect(6, 7, 6, 6);
      ctx.fillRect(14, 7, 6, 6);
      ctx.fillStyle = '#262b32';
      ctx.fillRect(8, 9, 2, 2);
      ctx.fillRect(16, 9, 2, 2);
      // Rec LED
      ctx.fillStyle = active ? '#ff5242' : '#e8a838';
      ctx.fillRect(9, 17, 2, 2);
    } else if (kind === 'slowmo') {
      // Pixel stopwatch with motion lines
      ctx.fillStyle = '#8b96a4';
      ctx.fillRect(3, 13, 5, 1);
      ctx.fillRect(2, 16, 6, 1);
      ctx.fillRect(4, 19, 4, 1);
      // Top crown button
      ctx.fillStyle = '#c8d2dc';
      ctx.fillRect(14, 5, 6, 2);
      ctx.fillRect(16, 7, 2, 2);
      // Outer metallic casing
      ctx.fillStyle = '#111418';
      ctx.fillRect(9, 9, 16, 16);
      ctx.fillStyle = '#b4c0cc';
      ctx.fillRect(10, 10, 14, 14);
      ctx.fillStyle = '#edf2f7';
      ctx.fillRect(12, 12, 10, 10);
      // Clock hands
      ctx.fillStyle = '#181c20';
      ctx.fillRect(16, 13, 2, 5);
      ctx.fillStyle = '#e03e2d';
      ctx.fillRect(17, 16, 4, 2);
    } else if (kind === 'repair') {
      // Crossed metallic wrench & amber-handled screwdriver
      // Wrench diagonal
      ctx.fillStyle = '#c8d2dc';
      for (let i = 0; i < 14; i++) {
        ctx.fillRect(8 + i, 21 - i, 3, 3);
      }
      ctx.fillStyle = '#dce6f0';
      ctx.fillRect(20, 6, 6, 6);
      ctx.fillStyle = '#20242a';
      ctx.fillRect(23, 7, 3, 3);
      // Screwdriver shaft & amber handle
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
      // Pixel speaker cone + cyan sound waves (or red X when muted)
      ctx.fillStyle = '#9aa6b4';
      ctx.fillRect(5, 12, 5, 8);
      ctx.fillStyle = '#d4dee8';
      ctx.fillRect(10, 10, 3, 12);
      ctx.fillRect(13, 8, 3, 16);
      ctx.fillStyle = '#363e48';
      ctx.fillRect(14, 11, 2, 10);
      if (active) {
        // Muted red X
        ctx.fillStyle = '#f04234';
        for (let i = 0; i < 9; i++) {
          ctx.fillRect(19 + i, 12 + i, 2, 2);
          ctx.fillRect(27 - i, 12 + i, 2, 2);
        }
      } else {
        // Cyan sound waves
        ctx.fillStyle = '#58d8e8';
        ctx.fillRect(19, 13, 2, 6);
        ctx.fillRect(22, 11, 2, 10);
        ctx.fillRect(25, 9, 2, 14);
      }
    } else if (kind === 'sandbox') {
      // Pixel 3-bar tuning sliders / sandbox wrench panel
      ctx.fillStyle = '#0e1114';
      ctx.fillRect(5, 7, 22, 4);
      ctx.fillRect(5, 14, 22, 4);
      ctx.fillRect(5, 21, 22, 4);
      ctx.fillStyle = '#6f7d8c';
      ctx.fillRect(6, 8, 20, 2);
      ctx.fillRect(6, 15, 20, 2);
      ctx.fillRect(6, 22, 20, 2);
      // Bright amber/gold slider knobs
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

  // ===========================================================================
  // 3. PROCEDURAL PIXEL HUD CLUSTERS (MATCHING MOCKUP)
  // ===========================================================================
  function buildPixelHUD(hudRoot, actions, track) {
    hudRoot.innerHTML = '';

    // --- TOP-LEFT CONTAINER ---
    const topLeft = document.createElement('div');
    topLeft.className = 'hud-tl';

    // Compact PSX toggle bar visible by default (HUD-01: <= 15% viewport)
    const compactBar = document.createElement('div');
    compactBar.className = 'hud-compact-bar';
    const menuMiniBtn = document.createElement('button');
    menuMiniBtn.type = 'button';
    menuMiniBtn.className = 'hud-mini-btn';
    menuMiniBtn.textContent = '[TAB] MENU';
    menuMiniBtn.addEventListener('click', function () {
      if (typeof menuMiniBtn.blur === 'function') menuMiniBtn.blur();
      actions.toggleSandbox();
    });
    const hudMiniBtn = document.createElement('button');
    hudMiniBtn.type = 'button';
    hudMiniBtn.className = 'hud-mini-btn';
    hudMiniBtn.textContent = '[`] HUD';
    hudMiniBtn.addEventListener('click', function () {
      if (typeof hudMiniBtn.blur === 'function') hudMiniBtn.blur();
      actions.toggleFullHUD();
    });
    compactBar.appendChild(menuMiniBtn);
    compactBar.appendChild(hudMiniBtn);
    topLeft.appendChild(compactBar);

    const plaque = makePixelCanvas(174, 34, 278, 54);
    topLeft.appendChild(plaque.canvas);

    const tileGrid = document.createElement('div');
    tileGrid.className = 'hud-tile-grid';

    const tileDefs = [
      { id: 'car', label: '1-8 CAR', tint: 'steel', fn: actions.toggleCar },
      { id: 'target', label: 'T AI MODE', tint: 'green', fn: actions.cycleTargetMode },
      { id: 'xray', label: 'X X-RAY', tint: 'cyan', fn: actions.toggleXRay },
      { id: 'cam', label: 'C CAM', tint: 'steel', fn: actions.cycleCamera },
      { id: 'slowmo', label: 'L SLOW-MO', tint: 'steel', fn: actions.toggleSlowMo },
      { id: 'repair', label: 'R REPAIR', tint: 'steel', fn: actions.resetAll },
      { id: 'sound', label: 'M SOUND', tint: 'steel', fn: actions.toggleMute },
      { id: 'sandbox', label: 'TAB MENU', tint: 'amber', fn: actions.toggleSandbox }
    ];

    const tileEls = {};
    for (let i = 0; i < tileDefs.length; i++) {
      const td = tileDefs[i];
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'px-tile px-tile-' + td.tint;
      const ic = makePixelCanvas(32, 32, 42, 42);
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

    // --- TOP-CENTER SPEEDOMETER + GEAR + RPM PILL ---
    const topCenter = document.createElement('div');
    topCenter.className = 'hud-tc';
    const speedCanvas = makePixelCanvas(196, 68, 314, 108);
    topCenter.appendChild(speedCanvas.canvas);
    hudRoot.appendChild(topCenter);

    // --- TOP-RIGHT THERMAL WING + CIRCULAR ANALOG RPM DIAL ---
    const topRight = document.createElement('div');
    topRight.className = 'hud-tr';
    const tachCanvas = makePixelCanvas(188, 86, 300, 138);
    topRight.appendChild(tachCanvas.canvas);
    hudRoot.appendChild(topRight);

    // --- BOTTOM-LEFT WASD / SETAS + 4 WARNING LAMPS ---
    const botLeft = document.createElement('div');
    botLeft.className = 'hud-bl';
    const warnCanvas = makePixelCanvas(212, 58, 340, 92);
    botLeft.appendChild(warnCanvas.canvas);
    hudRoot.appendChild(botLeft);

    // --- BOTTOM-RIGHT TELEMETRIA (CAR WIREFRAME + PIXEL MINIMAP) ---
    const botRight = document.createElement('div');
    botRight.className = 'hud-br';
    const teleCanvas = makePixelCanvas(174, 104, 278, 166);
    botRight.appendChild(teleCanvas.canvas);
    hudRoot.appendChild(botRight);

    // Short zone names for the HUD tile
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

    // 1. Render Top-Left Carbon Plaque
    function renderTopLeftPlaque(uiState) {
      const ctx = plaque.ctx;
      const w = plaque.canvas.width;
      const h = plaque.canvas.height;
      ctx.clearRect(0, 0, w, h);

      const pts = [[2, 2], [w - 2, 2], [w - 14, h - 2], [2, h - 2]];
      drawBeveledPoly(ctx, pts, getCarbonPattern(ctx), '#0b0d10', '#8f9aa6', '#384048');
      drawRivet(ctx, 7, 7);
      drawRivet(ctx, 7, h - 7);

      const zFull = String(uiState.zoneName || 'YARD');
      // the plaque fits ~13 chars before the car tag: long open-region names keep their first word
      const zShort = ZONE_SHORT[zFull] || (zFull.length > 13 ? zFull.split(' ')[0].slice(0, 13) : zFull);
      const tBase = TARGET_SHORT[uiState.targetMode] || 'IDLE';
      const aiCount = uiState.aiCount != null ? uiState.aiCount : 1;
      const tShort = aiCount > 0 ? (tBase + ' x' + aiCount) : 'NO AI';

      drawOutlinedText(ctx, 'ZONE:', 15, 11, '#f2b830', 'left', 'italic bold 10px "Courier New", monospace', 1);
      drawOutlinedText(ctx, zShort, 53, 11, '#f4f6f8', 'left', 'italic bold 10px "Courier New", monospace', 1);

      drawOutlinedText(ctx, 'AI:', 15, 24, '#f2b830', 'left', 'italic bold 10px "Courier New", monospace', 1);
      drawOutlinedText(ctx, tShort, 40, 24, '#f4f6f8', 'left', 'italic bold 10px "Courier New", monospace', 1);

      // Compact car tag on right side of plaque
      const carShort = CAR_SHORT[uiState.carKey] || '92S';
      drawOutlinedText(ctx, carShort, w - 18, 11, '#9cc4e4', 'right', 'bold 8px "Courier New", monospace', 1);
    }

    // 2. Render Top-Center Chrome-Blue Speedometer + Gear Badge + RPM Pill
    function renderTopCenter(tel) {
      const ctx = speedCanvas.ctx;
      const w = speedCanvas.canvas.width;
      const h = speedCanvas.canvas.height;
      ctx.clearRect(0, 0, w, h);

      const spdStr = String(Math.min(999, Math.round(tel.speedKmh))).padStart(3, '0');
      const gearStr = tel.gear === -1 ? 'R' : (tel.gear === 0 ? 'N' : String(tel.gear));
      const rpmStr = String(Math.round(tel.rpm)) + ' RPM';

      // PROP-96: Hoisted static chrome-blue gradient (zero per-tick CanvasGradient allocation)
      if (!ctx._psxSpeedoGrad) {
        const g = ctx.createLinearGradient(0, 4, 0, 34);
        g.addColorStop(0.0, '#f2fbff');
        g.addColorStop(0.38, '#8ad2ff');
        g.addColorStop(0.54, '#2466a8');
        g.addColorStop(0.76, '#58b4f4');
        g.addColorStop(1.0, '#d8f2ff');
        ctx._psxSpeedoGrad = g;
      }
      const grad = ctx._psxSpeedoGrad;

      ctx.save();
      ctx.font = 'italic 900 32px Impact, "Arial Black", "Courier New", monospace';
      ctx.textAlign = 'right';
      ctx.textBaseline = 'middle';
      ctx.lineWidth = 4;
      ctx.strokeStyle = '#070a0e';
      ctx.strokeText(spdStr, 126, 22);
      ctx.fillStyle = grad;
      ctx.fillText(spdStr, 126, 22);

      // KM/H label
      ctx.font = 'italic 900 13px Impact, "Arial Black", "Courier New", monospace';
      ctx.textAlign = 'left';
      ctx.lineWidth = 3;
      ctx.strokeText('KM/H', 130, 26);
      ctx.fillStyle = grad;
      ctx.fillText('KM/H', 130, 26);
      ctx.restore();

      // Orange-framed trapezoidal gear badge
      const gx = 46, gy = 40;
      const gPts = [[gx + 4, gy], [gx + 28, gy], [gx + 24, gy + 22], [gx, gy + 22]];
      drawBeveledPoly(ctx, gPts, '#1b1d20', '#090b0d', '#f28b26', '#7a3c0c');
      // Inner orange highlight rim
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
      const rx = 77, ry = 42;
      const rPts = [[rx + 3, ry], [rx + 74, ry], [rx + 70, ry + 17], [rx, ry + 17]];
      drawBeveledPoly(ctx, rPts, getCarbonPattern(ctx), '#090b0d', '#8c96a4', '#343b42');
      drawOutlinedText(ctx, rpmStr, rx + 36, ry + 9, '#f5c638', 'center', 'italic bold 10px "Courier New", monospace', 1);

      // Transmission mode tag (A/M) left of gear badge + compact pixel NOS bar below
      const tMode = tel.transmissionMode === 'manual' ? 'M' : 'A';
      drawOutlinedText(ctx, tMode, 38, 51, tel.transmissionMode === 'manual' ? '#ff9e38' : '#8fd0f0', 'center', 'bold 10px "Courier New", monospace', 1);

      const nosAmt = tel.nitroAmount !== undefined ? clamp(tel.nitroAmount, 0, 1) : 1.0;
      const nx = 46, ny = 61, nw = 104, nh = 5;
      ctx.fillStyle = '#090b0d';
      ctx.fillRect(nx, ny, nw, nh);
      ctx.fillStyle = tel.nitroActive ? '#7ef4ff' : '#2898e8';
      ctx.fillRect(nx + 1, ny + 1, Math.round((nw - 2) * nosAmt), nh - 2);
      drawOutlinedText(ctx, 'NOS', nx - 4, ny + 3, tel.nitroActive ? '#9cf8ff' : '#70b4e0', 'right', 'bold 7px "Courier New", monospace', 1);
    }

    // 3. Render Top-Right Thermal Wing + Circular Analog RPM Dial
    function renderTopRight(tel) {
      const ctx = tachCanvas.ctx;
      const w = tachCanvas.canvas.width;
      const h = tachCanvas.canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Chamfered left thermal wing seamlessly joined to dial
      const wPts = [[6, 16], [122, 16], [122, 68], [6, 68], [2, 64], [2, 20]];
      drawBeveledPoly(ctx, wPts, getCarbonPattern(ctx), '#0a0c0e', '#8e99a6', '#343b42');

      const rows = [
        { lbl: 'ENGINE', lCol: '#5cd675', val: Math.round(tel.engineTemp) + 'C', vCol: tempColor(tel.engineTemp, 110, 125) },
        { lbl: 'WATER', lCol: '#5ec0e8', val: Math.round(tel.coolantTemp) + 'C', vCol: tempColor(tel.coolantTemp, 102, 115) },
        { lbl: 'OIL', lCol: '#e8b438', val: Math.round(tel.oilTemp) + 'C', vCol: tempColor(tel.oilTemp, 118, 132) },
        { lbl: 'BRAKE', lCol: '#7caad0', val: Math.round(tel.brakeTemp) + 'C', vCol: tempColor(tel.brakeTemp, 350, 500) }
      ];
      for (let i = 0; i < rows.length; i++) {
        const ry = 25 + i * 11;
        drawOutlinedText(ctx, rows[i].lbl, 9, ry, rows[i].lCol, 'left', 'bold 8px "Courier New", monospace', 1);
        drawOutlinedText(ctx, rows[i].val, 97, ry, rows[i].vCol, 'right', 'bold 8px "Courier New", monospace', 1);
      }

      // Circular metallic beveled analog RPM dial
      const cx = 144, cy = 43, rOuter = 40;

      // Outer black rim + brushed steel metallic ring
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter, 0, Math.PI * 2);
      ctx.fillStyle = '#0a0c0e';
      ctx.fill();

      // PROP-96: Cached static rim gradient (zero per-tick CanvasGradient allocation)
      if (!ctx._psxRimGrad) {
        const rg = ctx.createLinearGradient(cx - rOuter, cy - rOuter, cx + rOuter, cy + rOuter);
        rg.addColorStop(0, '#c8d2dc');
        rg.addColorStop(0.45, '#5c6670');
        rg.addColorStop(1, '#262c32');
        ctx._psxRimGrad = rg;
      }
      const rimGrad = ctx._psxRimGrad;
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter - 1.5, 0, Math.PI * 2);
      ctx.fillStyle = rimGrad;
      ctx.fill();

      // Inner dark face
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter - 5, 0, Math.PI * 2);
      ctx.fillStyle = '#1b1f24';
      ctx.fill();
      ctx.lineWidth = 1;
      ctx.strokeStyle = '#090b0d';
      ctx.stroke();

      // Dial angular mapping: 0..8 across 135° .. 405° (270° sweep)
      const startAng = Math.PI * 0.75;
      const sweep = Math.PI * 1.50;

      // Redline arc (6.5 to 8.0)
      const redStart = startAng + (6.5 / 8.0) * sweep;
      const redEnd = startAng + sweep;
      ctx.beginPath();
      ctx.arc(cx, cy, rOuter - 8.5, redStart, redEnd);
      ctx.strokeStyle = '#df3226';
      ctx.lineWidth = 4;
      ctx.stroke();

      // Major & minor ticks + numerals 0..8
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
          const rNum = rOuter - 18.5;
          const nx = cx + Math.cos(ang) * rNum;
          const ny = cy + Math.sin(ang) * rNum;
          drawOutlinedText(ctx, String(i / 2), nx, ny, val >= 7 ? '#ff6454' : '#f0f4f8', 'center', 'bold 8px "Courier New", monospace', 1);
        }
      }

      drawOutlinedText(ctx, 'RPM', cx, cy + 20, '#b8c2cc', 'center', 'bold 7px "Courier New", monospace', 1);

      // Yellow-amber pixel needle
      const rpmK = clamp(tel.rpm / 1000.0, 0, 8.0);
      const nAng = startAng + (rpmK / 8.0) * sweep;
      const nLen = rOuter - 10;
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

      // Center cap
      ctx.beginPath();
      ctx.arc(cx, cy, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#0a0c0e';
      ctx.fill();
      ctx.beginPath();
      ctx.arc(cx, cy, 2.5, 0, Math.PI * 2);
      ctx.fillStyle = '#a0aab4';
      ctx.fill();
    }

    // 4. Render Bottom-Left Control Hint + 4 Chunky Beveled Warning Lamps
    function renderBottomLeft(tel, uiState) {
      const ctx = warnCanvas.ctx;
      const w = warnCanvas.canvas.width;
      const h = warnCanvas.canvas.height;
      ctx.clearRect(0, 0, w, h);

      if (uiState && uiState.gamepadConnected) {
        drawOutlinedText(ctx, 'CTRL ACTIVE', 4, 9, '#5cd675', 'left', 'italic bold 9px "Courier New", monospace', 1);
        drawOutlinedText(ctx, 'R-STICK CAM / R3', 78, 9, '#c8d0d8', 'left', 'bold 7px "Courier New", monospace', 1);
      } else {
        drawOutlinedText(ctx, 'WASD / MOUSE', 4, 9, '#f5b832', 'left', 'italic bold 9px "Courier New", monospace', 1);
        drawOutlinedText(ctx, 'Q/E/V CAM / SPACE', 88, 9, '#c8d0d8', 'left', 'bold 7px "Courier New", monospace', 1);
      }

      const lamps = [
        {
          label: 'RADIATOR',
          active: tel.radiatorHealth < 0.65,
          bgOff: '#5c3c12', bgOn: '#d88218', borderOn: '#ffd068', textOn: '#fff8e0'
        },
        {
          label: 'OVERHEAT',
          active: tel.coolantTemp > 105 || tel.engineTemp > 115,
          bgOff: '#1c5c28', bgOn: '#d83622', borderOn: '#ff9668', textOn: '#fff2e8'
        },
        {
          label: 'SEIZED',
          active: Boolean(tel.engineSeized),
          bgOff: '#681c18', bgOn: '#e62418', borderOn: '#ff8a80', textOn: '#ffffff'
        },
        {
          label: 'FADE',
          active: tel.brakeTemp > 350,
          bgOff: '#3b4a5a', bgOn: '#d8681c', borderOn: '#ffc068', textOn: '#fff8e8'
        }
      ];

      const lw = 48, lh = 17, gap = 4, y0 = 19;
      for (let i = 0; i < lamps.length; i++) {
        const lp = lamps[i];
        const x0 = 3 + i * (lw + gap);
        const pts = [[x0 + 2, y0], [x0 + lw - 2, y0], [x0 + lw, y0 + 2], [x0 + lw, y0 + lh - 2], [x0 + lw - 2, y0 + lh], [x0 + 2, y0 + lh], [x0, y0 + lh - 2], [x0, y0 + 2]];
        drawBeveledPoly(
          ctx,
          pts,
          lp.active ? lp.bgOn : lp.bgOff,
          '#090b0d',
          lp.active ? lp.borderOn : '#9aa6b4',
          '#262c32'
        );
        // Subtle glossy top pixel strip
        ctx.fillStyle = lp.active ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.12)';
        ctx.fillRect(x0 + 3, y0 + 2, lw - 6, 3);
        drawOutlinedText(
          ctx,
          lp.label,
          x0 + lw * 0.5,
          y0 + lh * 0.5 + 1,
          lp.active ? lp.textOn : '#e4e8ec',
          'center',
          'bold 8px "Courier New", monospace',
          1
        );
      }

      const anyWheelOut = Array.isArray(tel.wheelDetached) && tel.wheelDetached.some(Boolean);
      const anyTireBlown = Array.isArray(tel.tireBlown) && tel.tireBlown.some(Boolean);
      const lampsRow2 = [
        {
          label: tel.exploded ? 'EXPLODED' : 'FIRE',
          active: (tel.fireIntensity || 0) > 0.05 || Boolean(tel.exploded),
          bgOff: '#3d1c16', bgOn: '#e84214', borderOn: '#ffd658', textOn: '#fff8d8'
        },
        {
          label: anyWheelOut ? 'NO WHEEL' : 'TIRE/RIM',
          active: anyWheelOut || anyTireBlown,
          bgOff: '#2e343c', bgOn: '#d87a1c', borderOn: '#ffd068', textOn: '#fff8e0'
        },
        {
          label: 'SHAFT',
          active: Boolean(tel.driveshaftBroken),
          bgOff: '#2c303a', bgOn: '#d62828', borderOn: '#ff9080', textOn: '#ffffff'
        },
        {
          label: 'STEERING',
          active: Boolean(tel.steeringBroken),
          bgOff: '#2c303a', bgOn: '#d6681c', borderOn: '#ffc868', textOn: '#ffffff'
        }
      ];
      const y1 = 38;
      for (let i = 0; i < lampsRow2.length; i++) {
        const lp = lampsRow2[i];
        const x0 = 3 + i * (lw + gap);
        const pts = [[x0 + 2, y1], [x0 + lw - 2, y1], [x0 + lw, y1 + 2], [x0 + lw, y1 + lh - 2], [x0 + lw - 2, y1 + lh], [x0 + 2, y1 + lh], [x0, y1 + lh - 2], [x0, y1 + 2]];
        drawBeveledPoly(
          ctx,
          pts,
          lp.active ? lp.bgOn : lp.bgOff,
          '#090b0d',
          lp.active ? lp.borderOn : '#788492',
          '#20252b'
        );
        ctx.fillStyle = lp.active ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.10)';
        ctx.fillRect(x0 + 3, y1 + 2, lw - 6, 3);
        drawOutlinedText(
          ctx,
          lp.label,
          x0 + lw * 0.5,
          y1 + lh * 0.5 + 1,
          lp.active ? lp.textOn : '#b8c2cc',
          'center',
          'bold 7px "Courier New", monospace',
          1
        );
      }
    }

    // 5. Render Bottom-Right TELEMETRIA (Car Wireframe + Live Pixel Minimap)
    function renderBottomRight(tel, pSim, tSim, uiState) {
      const ctx = teleCanvas.ctx;
      const w = teleCanvas.canvas.width;
      const h = teleCanvas.canvas.height;
      ctx.clearRect(0, 0, w, h);

      // Stepped chamfered outer shell matching mockup (raised top-right TELEMETRIA tab)
      const shellPts = [
        [6, 18], [62, 18], [66, 2], [w - 6, 2], [w - 2, 6],
        [w - 2, h - 6], [w - 6, h - 2], [6, h - 2], [2, h - 6], [2, 22]
      ];
      drawBeveledPoly(ctx, shellPts, getCarbonPattern(ctx), '#0a0c0e', '#9aa6b4', '#30363e');
      drawOutlinedText(ctx, 'TELEMETRY', 118, 11, '#f4f6f8', 'center', 'bold 9px "Courier New", monospace', 1);

      // Left Bay: Pixel-art Top-Down Wireframe Car Silhouette (8 zones)
      ctx.fillStyle = '#14181c';
      ctx.fillRect(7, 23, 52, 74);
      ctx.strokeStyle = '#3c444d';
      ctx.lineWidth = 1;
      ctx.strokeRect(7.5, 23.5, 51, 73);

      const z = tel.zones;
      const cFL = damageColor(z.FL);
      const cFC = damageColor(z.FC);
      const cFR = damageColor(z.FR);
      const cML = damageColor(z.ML);
      const cMR = damageColor(z.MR);
      const cRL = damageColor(z.RL);
      const cRR = damageColor(z.RR);
      const cRF = damageColor(z.ROOF);

      // Draw crisp pixel top-down car wireframe centered at x=33, y=60
      // Front bumper / nose (FC)
      ctx.fillStyle = cFC;
      ctx.fillRect(23, 27, 20, 2);
      ctx.fillRect(21, 29, 24, 1);
      ctx.fillRect(24, 30, 18, 1);
      // Front-left fender & wheel (FL)
      ctx.fillStyle = cFL;
      ctx.fillRect(18, 29, 3, 18);
      ctx.fillRect(16, 34, 2, 9);
      // Front-right fender & wheel (FR)
      ctx.fillStyle = cFR;
      ctx.fillRect(45, 29, 3, 18);
      ctx.fillRect(48, 34, 2, 9);
      // Mid-left door & mirror (ML)
      ctx.fillStyle = cML;
      ctx.fillRect(18, 48, 2, 25);
      ctx.fillRect(14, 48, 4, 3);
      // Mid-right door & mirror (MR)
      ctx.fillStyle = cMR;
      ctx.fillRect(46, 48, 2, 25);
      ctx.fillRect(48, 48, 4, 3);
      // Greenhouse roof + windshield + rear window (ROOF)
      ctx.strokeStyle = cRF;
      ctx.lineWidth = 1;
      ctx.strokeRect(22.5, 45.5, 21, 28);
      ctx.beginPath();
      ctx.moveTo(20, 46); ctx.lineTo(23, 49);
      ctx.moveTo(46, 46); ctx.lineTo(43, 49);
      ctx.moveTo(20, 73); ctx.lineTo(23, 70);
      ctx.moveTo(46, 73); ctx.lineTo(43, 70);
      ctx.stroke();
      // Rear-left quarter & wheel (RL)
      ctx.fillStyle = cRL;
      ctx.fillRect(18, 74, 3, 17);
      ctx.fillRect(16, 76, 2, 9);
      ctx.fillRect(21, 90, 12, 2);
      // Rear-right quarter & wheel (RR)
      ctx.fillStyle = cRR;
      ctx.fillRect(45, 74, 3, 17);
      ctx.fillRect(48, 76, 2, 9);
      ctx.fillRect(33, 90, 12, 2);

      drawOutlinedText(ctx, 'FRT', 33, 38, cFC, 'center', 'bold 7px "Courier New", monospace', 1);
      drawOutlinedText(ctx, 'ROOF', 33, 60, cRF, 'center', 'bold 7px "Courier New", monospace', 1);
      drawOutlinedText(ctx, 'REAR', 33, 82, damageColor(Math.max(z.RL, z.RR)), 'center', 'bold 7px "Courier New", monospace', 1);

      // Right Bay: Live Pixelized Dynamic Multi-Map Minimap
      const mx = 64, my = 20, mw = 104, mh = 78;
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
        // Central X-crossover ramp
        ctx.strokeStyle = '#8b96a0';
        ctx.lineWidth = 6;
        ctx.beginPath();
        ctx.moveTo(wxToM(-32), wzToM(0)); ctx.lineTo(wxToM(32), wzToM(0));
        ctx.moveTo(wxToM(0), wzToM(-32)); ctx.lineTo(wxToM(0), wzToM(32));
        ctx.stroke();
      } else {
        // Proving Ground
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

      // Plot all AI fleet vehicles (amber-yellow squares)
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

      // Player dot (white square + heading tick)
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

      // Zone name label inside minimap
      const zShort = ZONE_SHORT[uiState.zoneName] || String(uiState.zoneName || 'YARD').slice(0, 16);
      drawOutlinedText(ctx, zShort, mx + mw - 4, my + 10, '#f4f6f8', 'right', 'bold 8px "Courier New", monospace', 1);

      ctx.restore();
      ctx.strokeStyle = '#0a0c0e';
      ctx.lineWidth = 1;
      ctx.strokeRect(mx + 0.5, my + 0.5, mw - 1, mh - 1);
      void track;
    }

    let lastMuted = null;
    let lastXray = null;
    let lastSlow = null;
    let lastSandbox = null;
    let lastWarnClass = null;
    let lastSandboxClass = null;
    let lastHudFullBtn = null;
    let lastTcSpeed = -1;
    let lastTcGear = null;
    let lastTcRpmBucket = -1;

    function updateHUD(tel, uiState, pSim, tSim) {
      const anyWheelOut = Array.isArray(tel.wheelDetached) && tel.wheelDetached.some(Boolean);
      const anyTireBlown = Array.isArray(tel.tireBlown) && tel.tireBlown.some(Boolean);
      const warnActive = !!(
        tel.radiatorHealth < 0.65 ||
        tel.coolantTemp > 105 ||
        tel.engineTemp > 115 ||
        tel.engineSeized ||
        tel.brakeTemp > 350 ||
        (tel.fireIntensity || 0) > 0.05 ||
        tel.exploded ||
        anyWheelOut ||
        anyTireBlown ||
        tel.driveshaftBroken ||
        tel.steeringBroken
      );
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

      const tcSpeed = Math.min(999, Math.round(tel.speedKmh || 0));
      const tcGear = tel.gear;
      const tcRpmBucket = Math.round((tel.rpm || 0) / 25);
      if (tcSpeed !== lastTcSpeed || tcGear !== lastTcGear || tcRpmBucket !== lastTcRpmBucket) {
        lastTcSpeed = tcSpeed;
        lastTcGear = tcGear;
        lastTcRpmBucket = tcRpmBucket;
        renderTopCenter(tel);
      }
      if (uiState.hudFull) {
        renderTopLeftPlaque(uiState);
        renderTopRight(tel);
        renderBottomLeft(tel, uiState);
        renderBottomRight(tel, pSim, tSim, uiState);
      } else if (warnActive && !uiState.onFoot) {
        renderBottomLeft(tel, uiState);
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

    return { updateHUD: updateHUD };
  }

  // ===========================================================================
  // 4. MAIN GAME BOOTSTRAP & DUAL-VEHICLE LOOP

export { buildPixelHUD, makePixelCanvas, getCarbonPattern, drawOutlinedText, drawBeveledPoly, drawRivet, drawPixelIcon32 };
