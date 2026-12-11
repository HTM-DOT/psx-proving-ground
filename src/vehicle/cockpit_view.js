import { registry } from '../registry.js';

(function () {
  'use strict';

  function clamp(v, lo, hi) {
    return v < lo ? lo : (v > hi ? hi : v);
  }

  // Distinct cockpit styling for all 8 vehicles
  const COCKPIT_THEMES = {
    sedan90: {
      dashTop: '#242930',
      dashFace: '#313842',
      dashTrim: '#546070',
      pillar: '#1a1e24',
      wheelRim: '#181b20',
      wheelSpoke: '#424a56',
      wheelCenter: '#262b33',
      centerStripe: null,
      dialBack: '#0e1217',
      dialTick: '#cfd8e2',
      needle: '#ff5232',
      accent: '#4ea2ff',
      maxSpeed: 220,
      maxRpm: 7500,
      redline: 6500,
      isTruck: false,
      isOpenCage: false,
      hasBoost: false,
      wheelRadius: 56,
      wheelY: 344
    },
    coupeGT: {
      dashTop: '#1a1c22',
      dashFace: '#252932',
      dashTrim: '#b83228',
      pillar: '#13151a',
      wheelRim: '#121418',
      wheelSpoke: '#828d9c',
      wheelCenter: '#20242c',
      centerStripe: '#e83828',
      dialBack: '#0b0e12',
      dialTick: '#e8eef5',
      needle: '#ff7b24',
      accent: '#ff4838',
      maxSpeed: 280,
      maxRpm: 8500,
      redline: 7400,
      isTruck: false,
      isOpenCage: false,
      hasBoost: true,
      wheelRadius: 54,
      wheelY: 344
    },
    rally96: {
      dashTop: '#161b24',
      dashFace: '#212836',
      dashTrim: '#2356b8',
      pillar: '#11151d',
      wheelRim: '#16181e',
      wheelSpoke: '#3b4350',
      wheelCenter: '#1c222b',
      centerStripe: '#f2c830',
      dialBack: '#0a0d13',
      dialTick: '#e4ecf5',
      needle: '#f5cc2e',
      accent: '#f5cc2e',
      maxSpeed: 240,
      maxRpm: 9000,
      redline: 7600,
      isTruck: false,
      isOpenCage: false,
      hasBoost: true,
      wheelRadius: 52,
      wheelY: 344
    },
    pickup4x4: {
      dashTop: '#2a2621',
      dashFace: '#3b362e',
      dashTrim: '#78634a',
      pillar: '#211e19',
      wheelRim: '#201c17',
      wheelSpoke: '#5c5449',
      wheelCenter: '#312c25',
      centerStripe: null,
      dialBack: '#11120f',
      dialTick: '#dfd9c7',
      needle: '#ff8a2b',
      accent: '#76c456',
      maxSpeed: 180,
      maxRpm: 6000,
      redline: 5100,
      isTruck: false,
      isOpenCage: false,
      hasBoost: false,
      wheelRadius: 59,
      wheelY: 346
    },
    truckT65: {
      dashTop: '#24272b',
      dashFace: '#343940',
      dashTrim: '#c89030',
      pillar: '#191c20',
      wheelRim: '#16181b',
      wheelSpoke: '#525860',
      wheelCenter: '#292d33',
      centerStripe: null,
      dialBack: '#0e1012',
      dialTick: '#dce0e5',
      needle: '#f5a623',
      accent: '#f5a623',
      maxSpeed: 140,
      maxRpm: 4000,
      redline: 3400,
      isTruck: true,
      isOpenCage: false,
      hasBoost: true,
      wheelRadius: 64,
      wheelY: 350
    },
    bus88: {
      dashTop: '#282d32',
      dashFace: '#394048',
      dashTrim: '#d49d2a',
      pillar: '#1d2126',
      wheelRim: '#16191d',
      wheelSpoke: '#565e68',
      wheelCenter: '#2c3138',
      centerStripe: null,
      dialBack: '#0e1215',
      dialTick: '#d8e0e6',
      needle: '#f2a830',
      accent: '#56c2ff',
      maxSpeed: 120,
      maxRpm: 3800,
      redline: 3200,
      isTruck: true,
      isOpenCage: false,
      hasBoost: false,
      wheelRadius: 66,
      wheelY: 352
    },
    monster99: {
      dashTop: '#201c1c',
      dashFace: '#2e2929',
      dashTrim: '#d63a2c',
      pillar: '#9a241c',
      wheelRim: '#17181b',
      wheelSpoke: '#6e7682',
      wheelCenter: '#26282e',
      centerStripe: '#ffca2c',
      dialBack: '#0d0e10',
      dialTick: '#e8e4dc',
      needle: '#ff5c28',
      accent: '#ffca2c',
      maxSpeed: 170,
      maxRpm: 6800,
      redline: 5800,
      isTruck: false,
      isOpenCage: false,
      hasBoost: true,
      wheelRadius: 58,
      wheelY: 346
    },
    buggy04: {
      dashTop: '#1d2126',
      dashFace: '#282d34',
      dashTrim: '#e0a224',
      pillar: '#c4861e',
      wheelRim: '#14171c',
      wheelSpoke: '#747e8c',
      wheelCenter: '#20252c',
      centerStripe: '#ff4a2e',
      dialBack: '#0a0d10',
      dialTick: '#e4ecf2',
      needle: '#ff6428',
      accent: '#f0b830',
      maxSpeed: 210,
      maxRpm: 8000,
      redline: 7000,
      isTruck: false,
      isOpenCage: true,
      hasBoost: false,
      wheelRadius: 50,
      wheelY: 344
    }
  };

  function createCockpitOverlay(hudRoot) {
    // Native 480x360 PSX resolution (1:1 pixel match with WebGL PSX framebuffer)
    const W = 480;
    const H = 360;
    const canvas = document.createElement('canvas');
    canvas.id = 'psx-cockpit-canvas';
    canvas.width = W;
    canvas.height = H;
    canvas.style.position = 'fixed';
    canvas.style.inset = '0';
    canvas.style.width = '100%';
    canvas.style.height = '100%';
    canvas.style.pointerEvents = 'none';
    canvas.style.zIndex = '6';
    canvas.style.imageRendering = 'pixelated';
    canvas.style.display = 'none';
    hudRoot.parentNode.insertBefore(canvas, hudRoot);

    const ctx = canvas.getContext('2d');
    ctx.imageSmoothingEnabled = false;

    let visible = false;
    let swayX = 0;
    let swayY = 0;
    let wiperPhase = 0;

    function setVisible(v) {
      if (visible === v) return;
      visible = v;
      canvas.style.display = v ? 'block' : 'none';
    }

    function drawPixelDial(cx, cy, r, frac, redStartFrac, theme, label) {
      // Recessed bezel
      ctx.fillStyle = '#080a0d';
      ctx.beginPath();
      ctx.arc(cx, cy, r + 2, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#525c6a';
      ctx.beginPath();
      ctx.arc(cx, cy, r + 1, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = theme.dialBack;
      ctx.beginPath();
      ctx.arc(cx, cy, r - 1, 0, Math.PI * 2);
      ctx.fill();

      const startA = Math.PI * 0.80;
      const endA = Math.PI * 2.20;
      const span = endA - startA;

      // Redline arc
      const redA = startA + span * redStartFrac;
      ctx.strokeStyle = '#d93628';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cx, cy, r - 3, redA, endA);
      ctx.stroke();

      // Tick marks
      for (let i = 0; i <= 8; i++) {
        const a = startA + (i / 8) * span;
        const c = Math.cos(a);
        const s = Math.sin(a);
        ctx.strokeStyle = (i / 8 >= redStartFrac) ? '#ff4a38' : theme.dialTick;
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(Math.round(cx + c * (r - 6)), Math.round(cy + s * (r - 6)));
        ctx.lineTo(Math.round(cx + c * (r - 2)), Math.round(cy + s * (r - 2)));
        ctx.stroke();
      }

      ctx.fillStyle = '#8d9aa8';
      ctx.font = 'bold 6px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(label, cx, cy + Math.round(r * 0.56));

      // Live glowing needle
      const na = startA + clamp(frac, 0, 1.04) * span;
      ctx.strokeStyle = theme.needle;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(Math.round(cx + Math.cos(na) * (r - 4)), Math.round(cy + Math.sin(na) * (r - 4)));
      ctx.stroke();

      ctx.fillStyle = '#c0ccd8';
      ctx.fillRect(cx - 1, cy - 1, 3, 3);
    }

    function drawCracks(glassStage, glassDamage, ox, oy) {
      if (glassStage <= 0 && glassDamage < 0.22) return;
      ctx.save();
      // Stage 3 = shattered open center with jagged corner shards only (keeps road visible!)
      if (glassStage >= 3) {
        ctx.fillStyle = 'rgba(205, 228, 244, 0.36)';
        ctx.strokeStyle = 'rgba(235, 248, 255, 0.85)';
        ctx.lineWidth = 1;
        const corners = [
          [16, 12, 48, 12, 22, 54],
          [W - 16, 12, W - 52, 12, W - 24, 58],
          [14, 286, 62, 286, 20, 244],
          [W - 14, 286, W - 64, 286, W - 22, 240]
        ];
        for (let i = 0; i < corners.length; i++) {
          const c = corners[i];
          ctx.beginPath();
          ctx.moveTo(c[0] + ox * 0.4, c[1] + oy * 0.4);
          ctx.lineTo(c[2] + ox * 0.4, c[3] + oy * 0.4);
          ctx.lineTo(c[4] + ox * 0.4, c[5] + oy * 0.4);
          ctx.closePath();
          ctx.fill();
          ctx.stroke();
        }
        ctx.restore();
        return;
      }

      // Stage 1 / 2 cracks placed away from dead-center sightline so driving stays clear
      ctx.strokeStyle = 'rgba(225, 240, 250, 0.72)';
      ctx.lineWidth = 1;
      const lvl = Math.max(glassDamage, glassStage >= 2 ? 0.65 : 0.32);
      const origins = [
        { x: 92 + ox, y: 218 + oy, thr: 0.22 },
        { x: 378 + ox, y: 124 + oy, thr: 0.48 },
        { x: 146 + ox, y: 74 + oy, thr: 0.66 }
      ];
      for (let k = 0; k < origins.length; k++) {
        const o = origins[k];
        if (lvl < o.thr) continue;
        const rays = lvl > 0.58 ? 8 : 5;
        const reach = 26 + lvl * 42;
        for (let i = 0; i < rays; i++) {
          const ang = (i / rays) * Math.PI * 2 + k * 0.7;
          ctx.beginPath();
          ctx.moveTo(Math.round(o.x), Math.round(o.y));
          const midR = reach * 0.46;
          ctx.lineTo(Math.round(o.x + Math.cos(ang + 0.14) * midR), Math.round(o.y + Math.sin(ang + 0.14) * midR));
          ctx.lineTo(Math.round(o.x + Math.cos(ang - 0.10) * reach), Math.round(o.y + Math.sin(ang - 0.10) * reach));
          ctx.stroke();
        }
      }
      ctx.restore();
    }

    function drawWipers(dt, rainInt, ox, oy, dashY) {
      if (rainInt <= 0.05) return;
      wiperPhase += dt * (2.6 + rainInt * 2.2);
      const sweep = 0.5 - 0.5 * Math.cos(wiperPhase);
      ctx.save();
      ctx.strokeStyle = '#12151a';
      ctx.lineWidth = 3;
      const bases = [132 + ox, 318 + ox];
      for (let i = 0; i < 2; i++) {
        const bx = bases[i];
        const by = dashY + 4;
        const ang = -Math.PI * 0.14 - sweep * Math.PI * 0.62;
        const ex = Math.round(bx + Math.cos(ang) * 118);
        const ey = Math.round(by + Math.sin(ang) * 118);
        ctx.beginPath();
        ctx.moveTo(Math.round(bx), Math.round(by));
        ctx.lineTo(ex, ey);
        ctx.stroke();
      }
      ctx.restore();
    }

    function drawSteeringWheel(cx, cy, r, steerAngle, theme) {
      ctx.save();
      ctx.translate(Math.round(cx), Math.round(cy));
      const visualRot = -steerAngle * 3.1;
      ctx.rotate(visualRot);

      // Lower & side metallic spokes (keeps upper gauge arc wide open!)
      ctx.strokeStyle = theme.wheelSpoke;
      ctx.lineWidth = theme.isTruck ? 6 : 5;
      ctx.beginPath();
      ctx.moveTo(-r + 5, 5);
      ctx.lineTo(r - 5, 5);
      ctx.moveTo(0, 6);
      ctx.lineTo(0, r - 5);
      ctx.stroke();

      // Wheel outer shadow & rim
      ctx.strokeStyle = '#080a0d';
      ctx.lineWidth = theme.isTruck ? 11 : 9;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();

      ctx.strokeStyle = theme.wheelRim;
      ctx.lineWidth = theme.isTruck ? 7 : 6;
      ctx.beginPath();
      ctx.arc(0, 0, r, 0, Math.PI * 2);
      ctx.stroke();

      // Top leather specular highlight
      ctx.strokeStyle = '#4e5866';
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.arc(0, 0, r - 2, -Math.PI * 0.85, -Math.PI * 0.15);
      ctx.stroke();

      if (theme.centerStripe) {
        ctx.fillStyle = theme.centerStripe;
        ctx.fillRect(-3, -r - 3, 6, 8);
      }

      // Horn pad
      ctx.fillStyle = '#0c0e12';
      ctx.beginPath();
      ctx.arc(0, 4, 15, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = theme.wheelCenter;
      ctx.beginPath();
      ctx.arc(0, 4, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = theme.accent;
      ctx.fillRect(-5, 2, 10, 3);

      ctx.restore();
    }

    function update(dt, specKey, tel, playerSim, aiVehicles, nightMode) {
      if (!visible) return;
      const theme = COCKPIT_THEMES[specKey] || COCKPIT_THEMES.sedan90;

      // Smooth G-force + suspension bump head sway
      const impKick = clamp((tel.suspensionImpulse || 0) * 0.45, 0, 5);
      const targetSwayX = clamp(-(tel.steerAngle || 0) * (tel.speedKmh || 0) * 0.085, -8, 8);
      const targetSwayY = clamp(((tel.throttle || 0) - (tel.brake || 0)) * 3.5 + impKick, -5, 7);
      const k = Math.min(1, dt * 9);
      swayX += (targetSwayX - swayX) * k;
      swayY += (targetSwayY - swayY) * k;
      const ox = Math.round(swayX);
      const oy = Math.round(swayY);

      ctx.clearRect(0, 0, W, H);

      // Glass damage reads canonical uppercase zone keys (FC/FL/FR/ROOF) + glassStage
      const zDmg = tel.zones || {};
      const frontZone = Math.max(zDmg.FC || 0, (zDmg.FL || 0) * 0.85, (zDmg.FR || 0) * 0.85, zDmg.front || 0);
      const roofZone = Math.max(zDmg.ROOF || 0, zDmg.roof || 0);
      const glassDamage = Math.max(frontZone, roofZone * 1.15);
      const glassStage = tel.glassStage || 0;
      if (!theme.isOpenCage) {
        drawCracks(glassStage, glassDamage, ox, oy);
      }

      // Raindrops & animated wipers on windshield (unless open cage or shattered)
      const rainInt = tel.rainIntensity || 0;
      const dashY = 286 + oy;
      if (!theme.isOpenCage && glassStage < 3 && rainInt > 0.05) {
        const dropCount = Math.floor(42 * rainInt);
        const tNow = (performance.now ? performance.now() : Date.now()) * 0.001;
        const spdPush = Math.min(2.8, (tel.speedKmh || 0) / 50);
        for (let d = 0; d < dropCount; d++) {
          const seedX = ((d * 131 + 29) % (W - 44)) + 22;
          const phase = (tNow * (1.1 + (d % 5) * 0.25 + spdPush) + d * 0.37) % 1.0;
          const dy = Math.floor(14 + phase * (dashY - 22));
          const dx = Math.floor(seedX + Math.sin(tNow * 2.1 + d) * 2.2);
          ctx.fillStyle = 'rgba(198,226,242,0.52)';
          ctx.fillRect(dx, dy, 2, 5 + Math.floor(spdPush * 2));
          ctx.fillStyle = 'rgba(238,250,255,0.72)';
          ctx.fillRect(dx, dy + 4 + Math.floor(spdPush * 2), 2, 2);
        }
        drawWipers(dt, rainInt, ox, oy, dashY);
      }

      // Slim, wide-view A-pillars & subtle top roof trim (leaves 82%+ screen open!)
      ctx.fillStyle = theme.pillar;
      if (theme.isOpenCage) {
        // Tubular rollcage bars for buggy04
        ctx.strokeStyle = theme.pillar;
        ctx.lineWidth = 7;
        ctx.beginPath();
        ctx.moveTo(14, 0);
        ctx.lineTo(6, dashY + 10);
        ctx.moveTo(W - 14, 0);
        ctx.lineTo(W - 6, dashY + 10);
        ctx.moveTo(0, 7 + Math.max(0, oy * 0.5));
        ctx.lineTo(W, 7 + Math.max(0, oy * 0.5));
        ctx.stroke();
        ctx.strokeStyle = '#ffd98a';
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(17, 0);
        ctx.lineTo(9, dashY + 10);
        ctx.moveTo(W - 17, 0);
        ctx.lineTo(W - 9, dashY + 10);
        ctx.stroke();
      } else {
        // Thin top headliner strip (does not overlap top speedometer)
        ctx.fillRect(0, 0, W, 8 + Math.max(0, Math.round(oy * 0.4)));
        // Slim sloped A-pillars
        ctx.beginPath();
        ctx.moveTo(0, 0);
        ctx.lineTo(24 + ox * 0.3, 0);
        ctx.lineTo(12 + ox * 0.4, dashY + 14);
        ctx.lineTo(0, dashY + 14);
        ctx.closePath();
        ctx.fill();

        ctx.beginPath();
        ctx.moveTo(W, 0);
        ctx.lineTo(W - 24 + ox * 0.3, 0);
        ctx.lineTo(W - 12 + ox * 0.4, dashY + 14);
        ctx.lineTo(W, dashY + 14);
        ctx.closePath();
        ctx.fill();
      }

      // Low-profile ergonomic dashboard deck (keeps hood & road crystal clear)
      ctx.fillStyle = '#080a0c';
      ctx.beginPath();
      ctx.moveTo(0, dashY + 10);
      ctx.lineTo(74 + ox, dashY - 12);
      ctx.lineTo(242 + ox, dashY - 12);
      ctx.lineTo(266 + ox, dashY + 6);
      ctx.lineTo(W, dashY + 12);
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.closePath();
      ctx.fill();

      ctx.fillStyle = theme.dashTop;
      ctx.beginPath();
      ctx.moveTo(0, dashY + 13);
      ctx.lineTo(76 + ox, dashY - 9);
      ctx.lineTo(240 + ox, dashY - 9);
      ctx.lineTo(264 + ox, dashY + 9);
      ctx.lineTo(W, dashY + 15);
      ctx.lineTo(W, H);
      ctx.lineTo(0, H);
      ctx.closePath();
      ctx.fill();

      // Recessed gauge binnacle (aligned cleanly with driver steering wheel)
      ctx.fillStyle = theme.dashFace;
      ctx.fillRect(82 + ox, dashY - 2, 152, 66);
      ctx.fillStyle = theme.dashTrim;
      ctx.fillRect(82 + ox, dashY - 2, 152, 2);
      ctx.fillRect(268 + ox, dashY + 20, 198, 2);

      // Passenger side vent slats (compact so bottom-right HUD telemetry never clashes)
      ctx.fillStyle = '#12151a';
      ctx.fillRect(274 + ox, dashY + 28, 56, 18);
      ctx.fillStyle = '#2b323c';
      for (let vy = 0; vy < 4; vy++) {
        ctx.fillRect(278 + ox, dashY + 31 + vy * 4, 48, 2);
      }

      // Speedometer (left) and Tachometer (right) visible cleanly through upper steering wheel arc
      const spdFrac = (tel.speedKmh || 0) / theme.maxSpeed;
      drawPixelDial(120 + ox, dashY + 28, 23, spdFrac, 0.85, theme, 'KM/H');

      const rpmFrac = (tel.rpm || 0) / theme.maxRpm;
      drawPixelDial(196 + ox, dashY + 28, 23, rpmFrac, theme.redline / theme.maxRpm, theme, 'RPM');

      // Center instrument digital gear + real warning lamps
      ctx.fillStyle = '#090c10';
      ctx.fillRect(148 + ox, dashY + 8, 20, 18);
      ctx.fillStyle = theme.accent;
      ctx.font = 'bold 12px monospace';
      ctx.textAlign = 'center';
      ctx.fillText(String(tel.gearLabel || '1'), 158 + ox, dashY + 21);

      const lampY = dashY + 30;
      ctx.fillStyle = tel.radiatorLeaking ? '#ff8b1f' : '#242930';
      ctx.fillRect(148 + ox, lampY, 6, 4);
      ctx.fillStyle = (tel.coolantTemp > 105 || tel.engineSeized) ? '#ff2b2b' : '#242930';
      ctx.fillRect(156 + ox, lampY, 6, 4);
      ctx.fillStyle = (tel.brakeTemp > 320) ? '#ff5522' : '#242930';
      ctx.fillRect(164 + ox, lampY, 6, 4);

      if (theme.hasBoost || (tel.turboBoost || 0) > 0.02 || tel.nitroActive) {
        const boost01 = tel.nitroActive
          ? 1.0
          : clamp(Math.max(tel.turboBoost || 0, (tel.throttle || 0) * ((tel.rpm || 0) / theme.maxRpm) * 0.7), 0, 1);
        ctx.fillStyle = '#0f1318';
        ctx.fillRect(148 + ox, dashY + 38, 22, 4);
        ctx.fillStyle = tel.nitroActive ? '#44e0ff' : '#3ad1ff';
        ctx.fillRect(148 + ox, dashY + 38, Math.round(22 * boost01), 4);
      }

      // Animated steering wheel positioned low enough to frame dials without blocking them
      drawSteeringWheel(158 + ox, theme.wheelY + oy, theme.wheelRadius, tel.steerAngle || 0, theme);
    }

    return {
      setVisible: setVisible,
      isVisible: function () { return visible; },
      update: update
    };
  }

  registry.PSXCockpitView = {
    createCockpitOverlay: createCockpitOverlay
  };
})();

export default registry.PSXCockpitView;
