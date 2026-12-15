import * as THREE from 'three';
import { registry } from '../registry.js';
import { getStrings, onLangChange } from '../ui/i18n.js';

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
      sunPos: [-110, 28, -55], // A38 / P71: true 12.8 deg visual sun elevation (decoupled from shadow clamp)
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

  function createWeatherSystem(scene, lights, _hudRoot) {
    // A37: Duplicate 2D rain overlay canvas removed (3D volumetric rain curtains in volumetric_atmosphere.js handle precipitation).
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
      return effective;
    }

    function apply(weatherId) {
      const p = WEATHER_PRESETS[weatherId] || WEATHER_PRESETS.day;
      current = p;
      if (!p.rain) rainActive = false;
      syncEffective();
      if (indoorMode) {
        if (scene) scene.userData.weatherPreset = p.id;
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
        if (scene && scene.userData) scene.userData.baseHemiIntensity = lights.hemi.intensity;
      }
      if (lights && lights.rim) {
        if (p.nightMode) {
          lights.rim.intensity = 0.06;
          lights.rim.color.setHex(0x22324d);
        } else {
          lights.rim.intensity = 0.20;
          lights.rim.color.setHex(0x7c97b5);
        }
        if (scene && scene.userData) scene.userData.baseRimIntensity = lights.rim.intensity;
      }
      return effective;
    }

    let indoorMode = false;
    function setIndoorMode(on) {
      const wasIndoor = indoorMode;
      indoorMode = !!on;
      if (wasIndoor && !indoorMode && current) {
        const prevRain = rainActive;
        apply(current.id);
        if (prevRain) setRainActive(true);
      }
    }

    function update(_dt, _speedKmh) {
      // No-op: 3D volumetric rain handles precipitation without duplicate 2D canvas draws.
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
    let SB = getStrings('sandbox');
    let AM = getStrings('aiModes');
    const langUpdaters = [];

    const drawer = document.createElement('div');
    drawer.id = 'psx-sandbox-drawer';
    drawer.className = 'sb-drawer sb-hidden';

    const header = document.createElement('div');
    header.className = 'sb-header';
    const title = document.createElement('span');
    title.className = 'sb-title';
    title.textContent = SB.title || 'SANDBOX MENU [TAB]';
    langUpdaters.push(function () { title.textContent = SB.title || 'SANDBOX MENU [TAB]'; });
    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'sb-close';
    closeBtn.textContent = 'X';
    closeBtn.addEventListener('click', function () { setOpen(false); });
    header.appendChild(title);
    header.appendChild(closeBtn);
    drawer.appendChild(header);

    // A44 / P85: 4 compact collapsible tabs (WORLD / VEHICLES / WEATHER-AI / CHAOS)
    const TAB_DEFS = [
      { id: 'world', key: 'tabWorld', fallback: 'WORLD' },
      { id: 'vehicles', key: 'tabVehicles', fallback: 'VEHICLES' },
      { id: 'weatherAi', key: 'tabWeatherAi', fallback: 'WEATHER/AI' },
      { id: 'chaos', key: 'tabChaos', fallback: 'CHAOS' }
    ];

    const tabBar = document.createElement('div');
    tabBar.className = 'sb-tabs';
    tabBar.setAttribute('role', 'tablist');
    drawer.appendChild(tabBar);

    const body = document.createElement('div');
    body.className = 'sb-body';
    drawer.appendChild(body);

    const tabBtns = {};
    const tabPanels = {};
    let activeTab = 'world';
    let bodyCollapsed = false;

    function setActiveTab(tabId, allowToggleCollapse) {
      if (!tabPanels[tabId]) return;
      if (allowToggleCollapse && activeTab === tabId) {
        bodyCollapsed = !bodyCollapsed;
      } else {
        activeTab = tabId;
        bodyCollapsed = false;
      }
      body.classList.toggle('sb-body-collapsed', bodyCollapsed);
      for (let i = 0; i < TAB_DEFS.length; i++) {
        const id = TAB_DEFS[i].id;
        const isOn = id === activeTab && !bodyCollapsed;
        tabBtns[id].classList.toggle('sb-tab-active', isOn);
        tabBtns[id].setAttribute('aria-selected', isOn ? 'true' : 'false');
        tabPanels[id].classList.toggle('sb-tab-hidden', id !== activeTab);
      }
    }

    for (let i = 0; i < TAB_DEFS.length; i++) {
      const def = TAB_DEFS[i];
      const tb = document.createElement('button');
      tb.type = 'button';
      tb.className = 'sb-tab';
      tb.setAttribute('role', 'tab');
      tb.dataset.tab = def.id;
      tb.textContent = SB[def.key] || def.fallback;
      langUpdaters.push(function () { tb.textContent = SB[def.key] || def.fallback; });
      tb.addEventListener('click', function () { setActiveTab(def.id, true); });
      tabBar.appendChild(tb);
      tabBtns[def.id] = tb;

      const panel = document.createElement('div');
      panel.className = 'sb-tab-panel';
      panel.setAttribute('role', 'tabpanel');
      panel.dataset.tab = def.id;
      body.appendChild(panel);
      tabPanels[def.id] = panel;
    }

    const btnGroups = {};

    function resolveLabel(it) {
      if (it.labelFn) return it.labelFn(SB, AM);
      if (it.key && SB[it.key] !== undefined) return SB[it.key];
      if (it.aiModeKey && AM[it.aiModeKey] !== undefined) return AM[it.aiModeKey];
      return it.label;
    }

    function addSection(tabId, secTitleOrKey, groupKey, items, onPick, collapsedByDefault) {
      const targetPanel = tabPanels[tabId] || body;
      const sec = document.createElement('div');
      sec.className = 'sb-sec' + (collapsedByDefault ? ' sb-sec-collapsed' : '');

      const lbl = document.createElement('button');
      lbl.type = 'button';
      lbl.className = 'sb-sec-title';
      const isKey = typeof secTitleOrKey === 'object' && secTitleOrKey !== null;
      const lblText = document.createElement('span');
      const lblCaret = document.createElement('span');
      lblCaret.className = 'sb-sec-caret';
      lblCaret.textContent = collapsedByDefault ? '+' : '-';
      lblText.textContent = isKey ? (SB[secTitleOrKey.key] || secTitleOrKey.fallback) : secTitleOrKey;
      if (isKey) {
        langUpdaters.push(function () { lblText.textContent = SB[secTitleOrKey.key] || secTitleOrKey.fallback; });
      }
      lbl.appendChild(lblText);
      lbl.appendChild(lblCaret);
      lbl.addEventListener('click', function () {
        const isCol = sec.classList.toggle('sb-sec-collapsed');
        lblCaret.textContent = isCol ? '+' : '-';
      });
      sec.appendChild(lbl);

      const grid = document.createElement('div');
      grid.className = 'sb-grid';
      const list = [];

      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const b = document.createElement('button');
        b.type = 'button';
        b.className = 'sb-btn';
        b.textContent = resolveLabel(it);
        if (it.key || it.aiModeKey || it.labelFn) {
          langUpdaters.push(function () { b.textContent = resolveLabel(it); });
        }
        b.dataset.val = String(it.value);
        b.addEventListener('click', function () {
          onPick(it.value);
        });
        grid.appendChild(b);
        list.push(b);
      }

      if (groupKey) btnGroups[groupKey] = list;
      sec.appendChild(grid);
      targetPanel.appendChild(sec);
    }

    // ---- TAB 1: WORLD (Map, Seed, Driving/Camera) ----
    addSection('world', { key: 'secMap', fallback: 'MAP / BIOME' }, 'map', [
      { key: 'mapProving', label: 'PROVING', value: 'proving' },
      { key: 'mapTouge', label: 'MOUNTAIN TOUGE', value: 'touge' },
      { key: 'mapDerby', label: 'ARENA DERBY', value: 'derby' },
      { key: 'mapMegaRamp', label: 'MEGA RAMP', value: 'megaRamp' },
      { key: 'mapOpenRegion', label: 'OPEN REGION', value: 'cityCross' }
    ], function (v) { if (callbacks.onSelectMap) callbacks.onSelectMap(v); }, false);

    // Open region: map view and world seed
    const seedSec = document.createElement('div');
    seedSec.className = 'sb-sec';
    const seedLbl = document.createElement('button');
    seedLbl.type = 'button';
    seedLbl.className = 'sb-sec-title';
    const seedLblTxt = document.createElement('span');
    seedLblTxt.textContent = SB.secSeed || 'OPEN REGION SEED';
    langUpdaters.push(function () { seedLblTxt.textContent = SB.secSeed || 'OPEN REGION SEED'; });
    const seedCaret = document.createElement('span');
    seedCaret.className = 'sb-sec-caret';
    seedCaret.textContent = '-';
    seedLbl.appendChild(seedLblTxt);
    seedLbl.appendChild(seedCaret);
    seedLbl.addEventListener('click', function () {
      const isCol = seedSec.classList.toggle('sb-sec-collapsed');
      seedCaret.textContent = isCol ? '+' : '-';
    });
    const seedGrid = document.createElement('div');
    seedGrid.className = 'sb-grid';
    const seedInput = document.createElement('input');
    seedInput.type = 'text';
    seedInput.className = 'sb-seed';
    seedInput.maxLength = 24;
    seedInput.setAttribute('aria-label', SB.seedAria || 'World seed');
    langUpdaters.push(function () { seedInput.setAttribute('aria-label', SB.seedAria || 'World seed'); });
    seedInput.addEventListener('keydown', function (e) {
      e.stopPropagation(); // typing a seed must not drive the car or toggle menus
      if (e.key === 'Enter' && callbacks.onApplySeed) callbacks.onApplySeed(seedInput.value);
    });
    seedGrid.appendChild(seedInput);
    let mapViewBtn = null;
    let mapViewAvailable = true;
    function setMapViewAvailable(avail) {
      mapViewAvailable = Boolean(avail);
      if (!mapViewBtn) return;
      mapViewBtn.disabled = !mapViewAvailable;
      mapViewBtn.setAttribute('aria-disabled', mapViewAvailable ? 'false' : 'true');
      mapViewBtn.classList.toggle('sb-disabled', !mapViewAvailable);
      mapViewBtn.style.opacity = mapViewAvailable ? '' : '0.42';
      mapViewBtn.style.cursor = mapViewAvailable ? '' : 'not-allowed';
      mapViewBtn.title = mapViewAvailable ? '' : (SB.mapViewUnavailable || 'Available in Open Region');
    }

    const seedButtons = [
      { key: 'applySeed', label: 'APPLY SEED', cb: function () { if (callbacks.onApplySeed) callbacks.onApplySeed(seedInput.value); } },
      { key: 'newSeed', label: 'NEW SEED', cb: function () { if (callbacks.onNewSeed) callbacks.onNewSeed(); } },
      { key: 'mapView', label: 'MAP VIEW', cb: function () { if (!mapViewAvailable) return; if (callbacks.onOpenMap) callbacks.onOpenMap(); } }
    ];
    for (const item of seedButtons) {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'sb-btn';
      b.textContent = SB[item.key] || item.label;
      langUpdaters.push(function () { b.textContent = SB[item.key] || item.label; });
      b.addEventListener('click', item.cb);
      if (item.key === 'mapView') mapViewBtn = b;
      seedGrid.appendChild(b);
    }
    seedSec.appendChild(seedLbl);
    seedSec.appendChild(seedGrid);
    tabPanels.world.appendChild(seedSec);

    addSection('world', { key: 'secDriving', fallback: 'DRIVING / RECOVERY' }, 'steerAssist', [
      { key: 'assistOn', label: 'ASSIST ON', value: true },
      { key: 'assistOff', label: 'ASSIST OFF', value: false }
    ], function (v) { if (callbacks.onSetSteerAssist) callbacks.onSetSteerAssist(v); }, false);

    addSection('world', { key: 'secAbs', fallback: 'ABS BRAKES / FLIP' }, 'absEnabled', [
      { key: 'absOn', label: 'ABS ON', value: true },
      { key: 'absOff', label: 'ABS OFF', value: false },
      { key: 'flipNow', label: 'FLIP UPRIGHT', value: 'flip_now' }
    ], function (v) {
      if (v === 'flip_now') {
        if (callbacks.onFlipUpright) callbacks.onFlipUpright();
      } else if (callbacks.onSetABS) {
        callbacks.onSetABS(v);
      }
    }, false);

    addSection('world', { key: 'secGearbox', fallback: 'GEARBOX / REPLAY [P]' }, 'transmissionMode', [
      { key: 'gearAuto', label: 'AUTO [G]', value: 'auto' },
      { key: 'gearManual', label: 'MANUAL [G]', value: 'manual' },
      { key: 'replayNow', label: 'REPLAY [P]', value: 'replay_now' }
    ], function (v) {
      if (v === 'replay_now') {
        if (callbacks.onToggleReplay) callbacks.onToggleReplay();
      } else if (callbacks.onSetTransmission) {
        callbacks.onSetTransmission(v);
      }
    }, true);

    addSection('world', { key: 'secVision', fallback: 'CRASH CAM [K] / THERMAL [I]' }, 'visionModes', [
      { key: 'crashCam', label: 'CRASH CAM [K]', value: 'crash_cam' },
      { key: 'thermal', label: 'THERMAL [I]', value: 'thermal' }
    ], function (v) {
      if (v === 'crash_cam' && callbacks.onToggleCrashCam) callbacks.onToggleCrashCam();
      else if (v === 'thermal' && callbacks.onToggleThermal) callbacks.onToggleThermal();
    }, true);

    // ---- TAB 2: VEHICLES (Fleet & Garage) ----
    addSection('vehicles', { key: 'secVehicle', fallback: 'VEHICLE' }, 'car', [
      { label: 'SEDAN 92', value: 'sedan90' },
      { label: 'GT-T 94', value: 'coupeGT' },
      { label: 'RALLY 96', value: 'rally96' },
      { label: '4X4 88', value: 'pickup4x4' },
      { label: 'T65 HAULER', value: 'truckT65' },
      { label: 'BUS 88', value: 'bus88' },
      { label: 'MONSTER', value: 'monster99' },
      { label: 'BUGGY 04', value: 'buggy04' }
    ], function (v) { if (callbacks.onSelectCar) callbacks.onSelectCar(v); }, false);

    addSection('vehicles', { key: 'secPaint', fallback: 'GARAGE: PAINT' }, 'paintColor', [
      { key: 'paintRed', label: 'RED', value: 0xc83228 },
      { key: 'paintBlue', label: 'BLUE', value: 0x2658b8 },
      { key: 'paintYellow', label: 'YELLOW', value: 0xd8a820 },
      { key: 'paintGreen', label: 'GREEN', value: 0x2a7a3e },
      { key: 'paintBlack', label: 'BLACK', value: 0x1e222a },
      { key: 'paintSilver', label: 'SILVER', value: 0xc4ccd4 }
    ], function (v) { if (callbacks.onSetPaint) callbacks.onSetPaint(v); }, false);

    addSection('vehicles', { key: 'secSuspension', fallback: 'GARAGE: SUSPENSION' }, 'rideHeightScale', [
      { key: 'suspLowered', label: 'LOWERED', value: 0.68 },
      { key: 'suspOriginal', label: 'ORIGINAL', value: 1.0 },
      { key: 'suspLifted', label: 'LIFTED 4X4', value: 1.42 }
    ], function (v) { if (callbacks.onSetRideHeight) callbacks.onSetRideHeight(v); }, true);

    addSection('vehicles', { key: 'secTires', fallback: 'GARAGE: TIRES' }, 'tireCompound', [
      { key: 'tireStreet', label: 'STREET', value: 'street' },
      { key: 'tireSlick', label: 'SLICK', value: 'slick' },
      { key: 'tireRally', label: 'RALLY', value: 'rally' }
    ], function (v) { if (callbacks.onSetTireCompound) callbacks.onSetTireCompound(v); }, true);

    addSection('vehicles', { key: 'secEngine', fallback: 'GARAGE: ENGINE / SWAP' }, 'engineSwap', [
      { key: 'engStock', label: 'NATURAL', value: 'stock' },
      { key: 'engTurbo', label: 'TURBO BOV', value: 'turbo' },
      { key: 'engV8', label: 'V8 SWAP', value: 'v8swap' }
    ], function (v) { if (callbacks.onSetEngineSwap) callbacks.onSetEngineSwap(v); }, true);

    addSection('vehicles', { key: 'secParts', fallback: 'GARAGE: 3D PARTS' }, null, [
      { key: 'partBullbar', label: 'BULLBAR', value: 'bullbar' },
      { key: 'partRollcage', label: 'ROLL CAGE', value: 'rollcage' },
      { key: 'partSpoiler', label: 'SPOILER', value: 'spoiler' }
    ], function (v) { if (callbacks.onToggleGaragePart) callbacks.onToggleGaragePart(v); }, true);

    // ---- TAB 3: WEATHER / AI ----
    addSection('weatherAi', { key: 'secWeather', fallback: 'WEATHER / TIME OF DAY' }, 'weather', [
      { key: 'weatherDay', label: 'DAY', value: 'day' },
      { key: 'weatherSunset', label: 'SUNSET', value: 'sunset' },
      { key: 'weatherNight', label: 'NIGHT', value: 'night' },
      { key: 'weatherAuto', label: 'AUTO CYCLE', value: 'auto' },
      { key: 'weatherFog', label: 'DENSE FOG', value: 'fog' },
      { key: 'weatherRain', label: 'HEAVY RAIN', value: 'rain' }
    ], function (v) { if (callbacks.onSelectWeather) callbacks.onSelectWeather(v); }, false);

    addSection('weatherAi', { key: 'secAiFleet', fallback: 'AI FLEET (CARS)' }, 'aiCount', [
      { labelFn: function (s) { return '0 ' + (s.aiUnit || 'AI'); }, value: 0 },
      { labelFn: function (s) { return '1 ' + (s.aiUnit || 'AI'); }, value: 1 },
      { labelFn: function (s) { return '2 ' + (s.aiUnit || 'AI'); }, value: 2 },
      { labelFn: function (s) { return '3 ' + (s.aiUnit || 'AI'); }, value: 3 },
      { labelFn: function (s) { return '4 ' + (s.aiUnit || 'AI'); }, value: 4 },
      { labelFn: function (s) { return '6 ' + (s.aiUnit || 'AI'); }, value: 6 },
      { labelFn: function (s) { return '8 ' + (s.aiUnit || 'AI'); }, value: 8 }
    ], function (v) { if (callbacks.onSelectAICount) callbacks.onSelectAICount(v); }, false);

    addSection('weatherAi', { key: 'secAiMode', fallback: 'AI MODE' }, 'aiMode', [
      { aiModeKey: 'IDLE', label: 'IDLE', value: 'IDLE' },
      { aiModeKey: 'TRAFFIC', label: 'TRAFFIC', value: 'TRAFFIC' },
      { aiModeKey: 'CHASE', label: 'CHASE', value: 'CHASE' },
      { aiModeKey: 'POLICE', label: 'POLICE', value: 'POLICE' },
      { aiModeKey: 'DERBY', label: 'DERBY', value: 'DERBY' }
    ], function (v) { if (callbacks.onSelectAIMode) callbacks.onSelectAIMode(v); }, false);

    // ---- TAB 4: CHAOS (Props, Extras, Physics Tuning) ----
    addSection('chaos', { key: 'secSpawnProps', fallback: 'SPAWN OBJECTS AHEAD' }, null, [
      { key: 'propBarrels', label: '+ TNT BARRELS', value: 'barrel_explosive' },
      { key: 'propBrickWall', label: '+ BRICK WALL', value: 'brick_wall' },
      { key: 'propCrates', label: '+ CRATES', value: 'crate' },
      { key: 'propBarriers', label: '+ BARRIERS', value: 'barrier' },
      { key: 'propReset', label: 'RESET OBJECTS', value: 'reset_props' }
    ], function (v) {
      if (v === 'reset_props') {
        if (callbacks.onResetProps) callbacks.onResetProps();
      } else if (v === 'brick_wall') {
        if (callbacks.onSpawnBrickWall) callbacks.onSpawnBrickWall();
      } else if (callbacks.onSpawnProp) {
        callbacks.onSpawnProp(v);
      }
    }, false);

    addSection('chaos', { key: 'secExtras', fallback: 'SANDBOX: TORNADO / WINCH / MODES' }, null, [
      { key: 'extraTornado', label: 'TORNADO [Z]', value: 'tornado' },
      { key: 'extraWinch', label: 'WINCH [U]', value: 'winch' },
      { key: 'extraSpikes', label: 'SPIKES [J]', value: 'spikes' },
      { key: 'extraSurvival', label: 'SURVIVAL WAVES', value: 'survival' },
      { key: 'extraPhoto', label: 'PHOTO MODE [O]', value: 'photo' }
    ], function (v) {
      if (v === 'tornado' && callbacks.onToggleTornado) callbacks.onToggleTornado();
      else if (v === 'winch' && callbacks.onToggleWinch) callbacks.onToggleWinch();
      else if (v === 'spikes' && callbacks.onDeploySpikes) callbacks.onDeploySpikes();
      else if (v === 'survival' && callbacks.onToggleSurvival) callbacks.onToggleSurvival();
      else if (v === 'photo' && callbacks.onTogglePhoto) callbacks.onTogglePhoto();
    }, false);

    addSection('chaos', { key: 'secGravity', fallback: 'TUNING: GRAVITY' }, 'gravity', [
      { key: 'gravEarth', label: 'EARTH 1X', value: 1.0 },
      { key: 'gravMoon', label: 'MOON 0.25X', value: 0.25 },
      { key: 'gravMars', label: 'MARS 0.45X', value: 0.45 },
      { key: 'gravHeavy', label: 'HEAVY 1.8X', value: 1.8 }
    ], function (v) { if (callbacks.onSetGravity) callbacks.onSetGravity(v); }, false);

    addSection('chaos', { key: 'secPower', fallback: 'TUNING: POWER / TURBO' }, 'power', [
      { key: 'powStock', label: 'STOCK 1X', value: 1.0 },
      { key: 'powTurbo', label: 'TURBO 1.5X', value: 1.5 },
      { key: 'powInsane', label: 'INSANE 2.5X', value: 2.5 }
    ], function (v) { if (callbacks.onSetPower) callbacks.onSetPower(v); }, true);

    addSection('chaos', { key: 'secDamage', fallback: 'TUNING: DAMAGE SCALE' }, 'damage', [
      { key: 'dmgReal', label: 'REAL 1X', value: 1.0 },
      { key: 'dmgFragile', label: 'FRAGILE 2.2X', value: 2.2 },
      { key: 'dmgZero', label: 'ZERO 0X', value: 0.0 }
    ], function (v) { if (callbacks.onSetDamage) callbacks.onSetDamage(v); }, true);

    setActiveTab('world', false);

    const unsubLang = onLangChange(function () {
      SB = getStrings('sandbox');
      AM = getStrings('aiModes');
      for (let i = 0; i < langUpdaters.length; i++) langUpdaters[i]();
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
      if (state.mapViewAvailable !== undefined) {
        setMapViewAvailable(state.mapViewAvailable);
      } else if (state.mapId !== undefined) {
        setMapViewAvailable(state.mapId === 'cityCross');
      }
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
      setActiveTab: function (tabId) { setActiveTab(tabId, false); },
      syncState: syncState,
      setMapViewAvailable: setMapViewAvailable,
      dispose: function () {
        unsubLang();
        if (drawer && drawer.parentNode) drawer.parentNode.removeChild(drawer);
      }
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
