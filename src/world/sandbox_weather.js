import * as THREE from 'three';
import { registry } from '../registry.js';

(function () {
  'use strict';

  const WEATHER_PRESETS = {
    day: {
      id: 'day',
      label: 'DAY',
      sky: 0x8ea6be,
      fogColor: 0x8ea6be,
      fogNear: 52,
      fogFar: 225,
      sunColor: 0xfff0d4,
      sunIntensity: 0.98,
      sunPos: [65, 95, 45],
      hemiSky: 0x9ab4cc,
      hemiGround: 0x4b443a,
      hemiIntensity: 0.56,
      headlights: false,
      rain: false,
      gripScale: 1.0,
      nightMode: false
    },
    sunset: {
      id: 'sunset',
      label: 'SUNSET',
      sky: 0xc26e4b,
      fogColor: 0xb8664a,
      fogNear: 44,
      fogFar: 205,
      sunColor: 0xff9a52,
      sunIntensity: 1.05,
      sunPos: [-110, 28, -55],
      hemiSky: 0xd98a64,
      hemiGround: 0x35252e,
      hemiIntensity: 0.50,
      headlights: true,
      rain: false,
      gripScale: 1.0,
      nightMode: false
    },
    night: {
      id: 'night',
      label: 'NIGHT',
      sky: 0x0b101d,
      fogColor: 0x0e1526,
      fogNear: 24,
      fogFar: 138,
      sunColor: 0x5c78ad,
      sunIntensity: 0.24,
      sunPos: [-45, 75, 60],
      hemiSky: 0x202d46,
      hemiGround: 0x181d26,
      hemiIntensity: 0.34,
      headlights: true,
      rain: false,
      gripScale: 0.98,
      nightMode: true
    },
    rain: {
      id: 'rain',
      label: 'RAIN',
      sky: 0x46525e,
      fogColor: 0x495561,
      fogNear: 30,
      fogFar: 155,
      sunColor: 0xaab8c8,
      sunIntensity: 0.78,
      sunPos: [30, 80, 20],
      hemiSky: 0x5c6b7a,
      hemiGround: 0x282d33,
      hemiIntensity: 0.68,
      headlights: true,
      rain: true,
      gripScale: 0.72,
      nightMode: false
    },
    fog: {
      id: 'fog',
      label: 'FOG',
      sky: 0x9aa4ab,
      fogColor: 0x9aa4ab,
      fogNear: 14,
      fogFar: 82,
      sunColor: 0xd8dfe6,
      sunIntensity: 0.85,
      sunPos: [40, 85, 30],
      hemiSky: 0xaab4bc,
      hemiGround: 0x52575c,
      hemiIntensity: 0.76,
      headlights: true,
      rain: false,
      gripScale: 0.92,
      nightMode: false
    }
  };

  /** Preset fog stretched to the map's view distance (scale = map clear fog / 195 m). */
  function scaledFog(p, scale) {
    return { near: p.fogNear * scale, far: p.fogFar * scale };
  }

  function createWeatherSystem(scene, lights, hudRoot) {
    // Low-res pixelated rain streak overlay canvas
    const RW = 320;
    const RH = 240;
    const rainCanvas = document.createElement('canvas');
    rainCanvas.id = 'psx-rain-canvas';
    rainCanvas.width = RW;
    rainCanvas.height = RH;
    rainCanvas.style.position = 'fixed';
    rainCanvas.style.inset = '0';
    rainCanvas.style.width = '100%';
    rainCanvas.style.height = '100%';
    rainCanvas.style.pointerEvents = 'none';
    rainCanvas.style.zIndex = '5';
    rainCanvas.style.imageRendering = 'pixelated';
    rainCanvas.style.display = 'none';
    hudRoot.parentNode.insertBefore(rainCanvas, hudRoot);

    const rctx = rainCanvas.getContext('2d');
    rctx.imageSmoothingEnabled = false;

    const drops = [];
    for (let i = 0; i < 110; i++) {
      drops.push({
        x: Math.random() * RW,
        y: Math.random() * RH,
        len: 7 + Math.random() * 9,
        spd: 170 + Math.random() * 110
      });
    }

    let current = WEATHER_PRESETS.day;
    let rainActive = false;
    const effective = Object.assign({}, WEATHER_PRESETS.day);

    function syncEffective() {
      Object.assign(effective, current);
      effective.rain = Boolean(rainActive || current.rain);
      if (effective.rain) {
        effective.headlights = true;
        effective.gripScale = Math.min(current.gripScale, 0.72);
      }
      return effective;
    }

    function setRainActive(on) {
      rainActive = Boolean(on);
      syncEffective();
      rainCanvas.style.display = (effective.rain && !indoorMode) ? 'block' : 'none';
      return effective;
    }

    function apply(weatherId) {
      const p = WEATHER_PRESETS[weatherId] || WEATHER_PRESETS.day;
      current = p;
      syncEffective();
      if (indoorMode) {
        if (scene) scene.userData.weatherPreset = p.id;
        rainCanvas.style.display = 'none';
        return effective;
      }
      if (scene) {
        if (scene.background && scene.background.setHex) scene.background.setHex(p.sky);
        else scene.background = new THREE.Color(p.sky);
        scene.userData.weatherPreset = p.id;
        if (scene.fog) {
          scene.fog.color.setHex(p.fogColor);
          let near, far;
          if (typeof scene.userData.baseFogNear === 'number' && typeof scene.userData.baseFogFar === 'number') {
            near = scene.userData.baseFogNear * (p.fogNear / WEATHER_PRESETS.day.fogNear);
            far = scene.userData.baseFogFar * (p.fogFar / WEATHER_PRESETS.day.fogFar);
          } else {
            const f = scaledFog(p, scene.userData.fogScale || 1);
            near = f.near;
            far = f.far;
          }
          scene.fog.near = near;
          scene.fog.far = far;
          scene.userData.weatherFogNear = near;
          scene.userData.weatherFogFar = far;
        }
        if (!scene.userData.sunOffset) scene.userData.sunOffset = { x: p.sunPos[0], y: p.sunPos[1], z: p.sunPos[2] };
        else { scene.userData.sunOffset.x = p.sunPos[0]; scene.userData.sunOffset.y = p.sunPos[1]; scene.userData.sunOffset.z = p.sunPos[2]; }
      }
      if (lights && lights.sun) {
        lights.sun.color.setHex(p.sunColor);
        lights.sun.intensity = p.sunIntensity;
        lights.sun.position.set(p.sunPos[0], p.sunPos[1], p.sunPos[2]);
      }
      if (lights && lights.hemi) {
        lights.hemi.color.setHex(p.hemiSky);
        lights.hemi.groundColor.setHex(p.hemiGround);
        lights.hemi.intensity = p.hemiIntensity;
      }
      rainCanvas.style.display = (effective.rain && !indoorMode) ? 'block' : 'none';
      return effective;
    }

    let indoorMode = false;
    function setIndoorMode(on) {
      const wasIndoor = indoorMode;
      indoorMode = !!on;
      rainCanvas.style.display = (effective.rain && !indoorMode) ? 'block' : 'none';
      if (wasIndoor && !indoorMode && current) apply(current.id);
    }

    function update(dt, speedKmh) {
      if (!effective.rain || indoorMode) return;
      rctx.clearRect(0, 0, RW, RH);
      rctx.strokeStyle = 'rgba(195, 218, 238, 0.52)';
      rctx.lineWidth = 1;
      const windX = -32 - Math.min(80, (speedKmh || 0) * 0.4);
      rctx.beginPath();
      for (let i = 0; i < drops.length; i++) {
        const d = drops[i];
        d.x += windX * dt;
        d.y += d.spd * dt;
        if (d.y > RH + 10) {
          d.y = -10;
          d.x = Math.random() * (RW + 60);
        }
        if (d.x < -10) d.x += RW + 20;
        const x0 = Math.round(d.x);
        const y0 = Math.round(d.y);
        rctx.moveTo(x0, y0);
        rctx.lineTo(x0 - 2, y0 + Math.round(d.len));
      }
      rctx.stroke();
    }

    return {
      PRESETS: WEATHER_PRESETS,
      apply: apply,
      setRainActive: setRainActive,
      isRainActive: function () { return effective.rain; },
      update: update,
      setIndoorMode: setIndoorMode,
      getCurrent: function () { return effective; }
    };
  }

  function createSandboxDrawer(hudRoot, callbacks) {
    const drawer = document.createElement('div');
    drawer.id = 'psx-sandbox-drawer';
    drawer.className = 'sb-drawer sb-hidden';

    const header = document.createElement('div');
    header.className = 'sb-header';
    const title = document.createElement('span');
    title.className = 'sb-title';
    title.textContent = 'SANDBOX MENU [TAB]';
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sb-close';
    closeBtn.textContent = 'X';
    closeBtn.addEventListener('click', function () { setOpen(false); });
    header.appendChild(title);
    header.appendChild(closeBtn);
    drawer.appendChild(header);

    const body = document.createElement('div');
    body.className = 'sb-body';
    drawer.appendChild(body);

    const btnGroups = {};

    function addSection(secTitle, groupKey, items, onPick) {
      const sec = document.createElement('div');
      sec.className = 'sb-sec';
      const lbl = document.createElement('div');
      lbl.className = 'sb-sec-title';
      lbl.textContent = secTitle;
      sec.appendChild(lbl);

      const grid = document.createElement('div');
      grid.className = 'sb-grid';
      const list = [];

      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sb-btn';
        b.textContent = it.label;
        b.dataset.val = String(it.value);
        b.addEventListener('click', function () {
          onPick(it.value);
        });
        grid.appendChild(b);
        list.push(b);
      }

      if (groupKey) btnGroups[groupKey] = list;
      sec.appendChild(grid);
      body.appendChild(sec);
    }

    addSection('MAP / BIOME', 'map', [
      { label: 'PROVING', value: 'proving' },
      { label: 'MOUNTAIN TOUGE', value: 'touge' },
      { label: 'ARENA DERBY', value: 'derby' },
      { label: 'MEGA RAMP', value: 'megaRamp' },
      { label: 'OPEN REGION', value: 'cityCross' }
    ], function (v) { if (callbacks.onSelectMap) callbacks.onSelectMap(v); });

    // open region: map view and world seed
    const seedSec = document.createElement('div');
    seedSec.className = 'sb-sec';
    const seedLbl = document.createElement('div');
    seedLbl.className = 'sb-sec-title';
    seedLbl.textContent = 'OPEN REGION SEED';
    const seedGrid = document.createElement('div');
    seedGrid.className = 'sb-grid';
    const seedInput = document.createElement('input');
    seedInput.type = 'text';
    seedInput.className = 'sb-seed';
    seedInput.maxLength = 24;
    seedInput.setAttribute('aria-label', 'World seed');
    seedInput.addEventListener('keydown', function (e) {
      e.stopPropagation(); // typing a seed must not drive the car or toggle menus
      if (e.key === 'Enter' && callbacks.onApplySeed) callbacks.onApplySeed(seedInput.value);
    });
    seedGrid.appendChild(seedInput);
    /** @type {Array<{label: string, cb: () => void}>} */
    const seedButtons = [
      { label: 'APPLY SEED', cb: function () { if (callbacks.onApplySeed) callbacks.onApplySeed(seedInput.value); } },
      { label: 'NEW SEED', cb: function () { if (callbacks.onNewSeed) callbacks.onNewSeed(); } },
      { label: 'MAP VIEW', cb: function () { if (callbacks.onOpenMap) callbacks.onOpenMap(); } }
    ];
    for (const { label, cb } of seedButtons) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sb-btn';
      b.textContent = label;
      b.addEventListener('click', cb);
      seedGrid.appendChild(b);
    }
    seedSec.appendChild(seedLbl);
    seedSec.appendChild(seedGrid);
    body.appendChild(seedSec);

    addSection('VEHICLE', 'car', [
      { label: 'SEDAN 92', value: 'sedan90' },
      { label: 'GT-T 94', value: 'coupeGT' },
      { label: 'RALLY 96', value: 'rally96' },
      { label: '4X4 88', value: 'pickup4x4' },
      { label: 'T65 HAULER', value: 'truckT65' },
      { label: 'BUS 88', value: 'bus88' },
      { label: 'MONSTER', value: 'monster99' },
      { label: 'BUGGY 04', value: 'buggy04' }
    ], function (v) { if (callbacks.onSelectCar) callbacks.onSelectCar(v); });

    addSection('WEATHER / TIME OF DAY', 'weather', [
      { label: 'DAY', value: 'day' },
      { label: 'SUNSET', value: 'sunset' },
      { label: 'NIGHT', value: 'night' },
      { label: 'AUTO CYCLE', value: 'auto' },
      { label: 'DENSE FOG', value: 'fog' },
      { label: 'HEAVY RAIN', value: 'rain' }
    ], function (v) { if (callbacks.onSelectWeather) callbacks.onSelectWeather(v); });

    addSection('AI FLEET (CARS)', 'aiCount', [
      { label: '0 AI', value: 0 },
      { label: '1 AI', value: 1 },
      { label: '2 AI', value: 2 },
      { label: '3 AI', value: 3 },
      { label: '4 AI', value: 4 },
      { label: '6 AI', value: 6 },
      { label: '8 AI', value: 8 }
    ], function (v) { if (callbacks.onSelectAICount) callbacks.onSelectAICount(v); });

    addSection('AI MODE', 'aiMode', [
      { label: 'IDLE', value: 'IDLE' },
      { label: 'TRAFFIC', value: 'TRAFFIC' },
      { label: 'CHASE', value: 'CHASE' },
      { label: 'POLICE', value: 'POLICE' },
      { label: 'DERBY', value: 'DERBY' }
    ], function (v) { if (callbacks.onSelectAIMode) callbacks.onSelectAIMode(v); });

    addSection('SPAWN OBJECTS AHEAD', null, [
      { label: '+ TNT BARRELS', value: 'barrel_explosive' },
      { label: '+ BRICK WALL', value: 'brick_wall' },
      { label: '+ CRATES', value: 'crate' },
      { label: '+ BARRIERS', value: 'barrier' },
      { label: 'RESET OBJECTS', value: 'reset_props' }
    ], function (v) {
      if (v === 'reset_props') {
        if (callbacks.onResetProps) callbacks.onResetProps();
      } else if (v === 'brick_wall') {
        if (callbacks.onSpawnBrickWall) callbacks.onSpawnBrickWall();
      } else if (callbacks.onSpawnProp) {
        callbacks.onSpawnProp(v);
      }
    });

    addSection('GARAGE: PAINT', 'paintColor', [
      { label: 'RED', value: 0xc83228 },
      { label: 'BLUE', value: 0x2658b8 },
      { label: 'YELLOW', value: 0xd8a820 },
      { label: 'GREEN', value: 0x2a7a3e },
      { label: 'BLACK', value: 0x1e222a },
      { label: 'SILVER', value: 0xc4ccd4 }
    ], function (v) { if (callbacks.onSetPaint) callbacks.onSetPaint(v); });

    addSection('GARAGE: SUSPENSION', 'rideHeightScale', [
      { label: 'LOWERED', value: 0.68 },
      { label: 'ORIGINAL', value: 1.0 },
      { label: 'LIFTED 4X4', value: 1.42 }
    ], function (v) { if (callbacks.onSetRideHeight) callbacks.onSetRideHeight(v); });

    addSection('GARAGE: TIRES', 'tireCompound', [
      { label: 'STREET', value: 'street' },
      { label: 'SLICK', value: 'slick' },
      { label: 'RALLY', value: 'rally' }
    ], function (v) { if (callbacks.onSetTireCompound) callbacks.onSetTireCompound(v); });

    addSection('GARAGE: ENGINE / SWAP', 'engineSwap', [
      { label: 'NATURAL', value: 'stock' },
      { label: 'TURBO BOV', value: 'turbo' },
      { label: 'V8 SWAP', value: 'v8swap' }
    ], function (v) { if (callbacks.onSetEngineSwap) callbacks.onSetEngineSwap(v); });

    addSection('GARAGE: 3D PARTS', null, [
      { label: 'BULLBAR', value: 'bullbar' },
      { label: 'ROLL CAGE', value: 'rollcage' },
      { label: 'SPOILER', value: 'spoiler' }
    ], function (v) { if (callbacks.onToggleGaragePart) callbacks.onToggleGaragePart(v); });

    addSection('SANDBOX: TORNADO / WINCH / MODES', null, [
      { label: 'TORNADO [Z]', value: 'tornado' },
      { label: 'WINCH [U]', value: 'winch' },
      { label: 'SPIKES [J]', value: 'spikes' },
      { label: 'SURVIVAL WAVES', value: 'survival' },
      { label: 'PHOTO MODE [O]', value: 'photo' }
    ], function (v) {
      if (v === 'tornado' && callbacks.onToggleTornado) callbacks.onToggleTornado();
      else if (v === 'winch' && callbacks.onToggleWinch) callbacks.onToggleWinch();
      else if (v === 'spikes' && callbacks.onDeploySpikes) callbacks.onDeploySpikes();
      else if (v === 'survival' && callbacks.onToggleSurvival) callbacks.onToggleSurvival();
      else if (v === 'photo' && callbacks.onTogglePhoto) callbacks.onTogglePhoto();
    });

    addSection('TUNING: GRAVITY', 'gravity', [
      { label: 'EARTH 1X', value: 1.0 },
      { label: 'MOON 0.25X', value: 0.25 },
      { label: 'MARS 0.45X', value: 0.45 },
      { label: 'HEAVY 1.8X', value: 1.8 }
    ], function (v) { if (callbacks.onSetGravity) callbacks.onSetGravity(v); });

    addSection('TUNING: POWER / TURBO', 'power', [
      { label: 'STOCK 1X', value: 1.0 },
      { label: 'TURBO 1.5X', value: 1.5 },
      { label: 'INSANE 2.5X', value: 2.5 }
    ], function (v) { if (callbacks.onSetPower) callbacks.onSetPower(v); });

    addSection('TUNING: DAMAGE SCALE', 'damage', [
      { label: 'REAL 1X', value: 1.0 },
      { label: 'FRAGILE 2.2X', value: 2.2 },
      { label: 'ZERO 0X', value: 0.0 }
    ], function (v) { if (callbacks.onSetDamage) callbacks.onSetDamage(v); });

    addSection('DRIVING / RECOVERY', 'steerAssist', [
      { label: 'ASSIST ON', value: true },
      { label: 'ASSIST OFF', value: false }
    ], function (v) { if (callbacks.onSetSteerAssist) callbacks.onSetSteerAssist(v); });

    addSection('ABS BRAKES / FLIP', 'absEnabled', [
      { label: 'ABS ON', value: true },
      { label: 'ABS OFF', value: false },
      { label: 'FLIP [F]', value: 'flip_now' }
    ], function (v) {
      if (v === 'flip_now') {
        if (callbacks.onFlipUpright) callbacks.onFlipUpright();
      } else if (callbacks.onSetABS) {
        callbacks.onSetABS(v);
      }
    });

    addSection('GEARBOX / REPLAY [P]', 'transmissionMode', [
      { label: 'AUTO [G]', value: 'auto' },
      { label: 'MANUAL [G]', value: 'manual' },
      { label: 'REPLAY [P]', value: 'replay_now' }
    ], function (v) {
      if (v === 'replay_now') {
        if (callbacks.onToggleReplay) callbacks.onToggleReplay();
      } else if (callbacks.onSetTransmission) {
        callbacks.onSetTransmission(v);
      }
    });

    addSection('CRASH CAM [K] / THERMAL [I]', 'visionModes', [
      { label: 'CRASH CAM [K]', value: 'crash_cam' },
      { label: 'THERMAL [I]', value: 'thermal' }
    ], function (v) {
      if (v === 'crash_cam' && callbacks.onToggleCrashCam) callbacks.onToggleCrashCam();
      else if (v === 'thermal' && callbacks.onToggleThermal) callbacks.onToggleThermal();
    });

    hudRoot.appendChild(drawer);

    let open = false;
    function setOpen(v) {
      open = !!v;
      drawer.classList.toggle('sb-hidden', !open);
      if (callbacks.onToggle) callbacks.onToggle(open);
    }

    function syncState(state) {
      const mapKeys = {
        map: state.mapId,
        car: state.specKey,
        weather: state.weatherId,
        aiCount: state.aiCount,
        aiMode: state.aiMode,
        gravity: state.gravityScale,
        power: state.powerScale,
        damage: state.damageScale,
        steerAssist: state.steerAssist,
        absEnabled: state.absEnabled,
        transmissionMode: state.transmissionMode || 'auto',
        paintColor: state.paintColor,
        rideHeightScale: state.rideHeightScale || 1.0,
        tireCompound: state.tireCompound || 'street',
        engineSwap: state.engineSwap || 'stock'
      };
      if (state.worldSeed != null && document.activeElement !== seedInput) seedInput.value = String(state.worldSeed);
      const keys = Object.keys(mapKeys);
      for (let i = 0; i < keys.length; i++) {
        const k = keys[i];
        const list = btnGroups[k];
        if (!list) continue;
        const valStr = String(mapKeys[k]);
        for (let j = 0; j < list.length; j++) {
          if (k === 'weather' && list[j].dataset.val === 'rain') {
            list[j].classList.toggle('sb-active', Boolean(state.rainActive));
          } else {
            list[j].classList.toggle('sb-active', list[j].dataset.val === valStr);
          }
        }
      }
      const vList = btnGroups.visionModes;
      if (vList) {
        for (let j = 0; j < vList.length; j++) {
          const v = vList[j].dataset.val;
          if (v === 'crash_cam') vList[j].classList.toggle('sb-active', !!state.crashCamEnabled);
          else if (v === 'thermal') vList[j].classList.toggle('sb-active', !!state.thermalVisionEnabled);
        }
      }
    }

    return {
      setOpen: setOpen,
      toggle: function () { setOpen(!open); return open; },
      isOpen: function () { return open; },
      syncState: syncState
    };
  }

  registry.PSXSandboxWeather = {
    WEATHER_PRESETS: WEATHER_PRESETS,
    scaledFog: scaledFog,
    createWeatherSystem: createWeatherSystem,
    createSandboxDrawer: createSandboxDrawer
  };
})();

export default registry.PSXSandboxWeather;
