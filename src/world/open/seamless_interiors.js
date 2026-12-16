// A20 / P33, P36-P43, P45, P46 / B01, B02, B08 / E01-E04:
// World-Space 3-Tier Seamless Walk-In Interior Streamer.
// Anchors enterable building interiors directly at their real world coordinates
// (cx, floorY, cz, yaw) with zero subterranean pocket rooms and zero fade-to-black cuts:
//   Tier 1 (> 38 m, up to 96 m): Backlit interior-mapping window backdrop plane
//   Tier 2 (16 m - 38 m): 3D room shell (inset >= 0.14 m inside exterior shell) + pooled warm PointLight
//   Tier 3 (< 18 m or occupied): Full interactive furnishings (reusing interiors.js) + hinged animated door,
//     opening-hours plaque, living 3D speech bubbles, external-event reactions, world-space stations, and ceiling fans.

import * as THREE from 'three';
import { getStrings } from '../../ui/i18n.js';
import { Bucket } from './bucket.js';
import { isEnterableBuilding, getDoorOpeningSpec } from './lots.js';
import { doorAtlasUV } from './materials.js';
import {
  buildInterior,
  updateKeeperHeadTracking,
  updateInteriorPatrons,
  isDoorOpen,
  getDoorScheduleInfo,
  getKeeperLine,
  JUKEBOX_TRACKS,
  SHOP_CATALOG,
  generateNoticeContracts,
} from './interiors.js';
import { hypot2 } from '../../shared/math.js';

const TIER1_MAX_DIST = 96;
const TIER2_ENTER_DIST = 38;
const TIER2_EXIT_DIST = 42;
const TIER3_ENTER_DIST = 18;
const TIER3_EXIT_DIST = 21;
const MAX_ACTIVE_LIGHTS = 4;
const MAX_TIER3_ROOMS = 4;
const MAX_TIER2_ROOMS = 14;
const DOOR_AUTO_OPEN_DIST = 2.4;
const DOOR_CLOSE_DELAY_S = 3.5;
const DOOR_OPEN_ANGLE = (85 * Math.PI) / 180;
const BLEND_TRANSITION_M = 1.6;
const INNER_WALL_INSET = 0.14;
const LIGHT_BASE_INTENSITY = 2.6;
const LIGHT_CLOSED_MULT = 0.2;
const KEEPER_GREET_DIST = 6.0;
const KEEPER_GREET_COOLDOWN_S = 18.0;
const EXTERNAL_EVENT_RADIUS = 18.0;

const ROOM_LIGHT_COLORS = {
  diner: 0xffd296,
  cafe: 0xffd7a0,
  bar: 0xff9b54,
  pharmacy: 0xe6f8ff,
  grocery: 0xfff5e0,
  laundry: 0xdff2ff,
  hardware: 0xffebc2,
  barber: 0xfff2dc,
  video: 0xd0d8ff,
  books: 0xffe0b2,
  home: 0xffd49e,
  garage: 0xe8eef8,
  station: 0xfff0d4,
  warehouse: 0xe4e8f0,
  barn: 0xffd89b,
  lobby: 0xffe6c2,
};

const NEON_PULSE_ROOMS = {
  bar: 1,
  diner: 1,
  video: 1,
  cafe: 1,
  pharmacy: 1,
};

const CEILING_FAN_ROOMS = {
  diner: 1,
  bar: 1,
  cafe: 1,
  barber: 1,
  grocery: 1,
  home: 1,
  lobby: 1,
  hardware: 1,
};

// E02: Bilingual (EN / PT-BR) short 3D speech bubble lines (all <= 28 chars)
const KEEPER_GREETINGS = {
  en: [
    'Welcome in!',
    'Hey, come on in!',
    'Good to see you!',
    'Need anything?',
    'Fresh coffee ready!',
    'Take a look around!',
  ],
  pt: [
    'Bem-vindo!',
    'Pode entrar!',
    'Opa, tudo bem?',
    'Precisa de algo?',
    'Cafe quentinho!',
    'Fique a vontade!',
  ],
};

const PATRON_CHATS = {
  en: [
    'Nice spot here.',
    'Traffic is wild today.',
    'Good music in here.',
    'Love this place.',
    'Long day on the road.',
    'Cool breeze outside.',
  ],
  pt: [
    'Lugar maneiro aqui.',
    'Transito louco hoje.',
    'Musica boa aqui.',
    'Adoro esse lugar.',
    'Dia longo na estrada.',
    'Tempo bom la fora.',
  ],
};

const EXTERNAL_REACTION_LINES = {
  crash: {
    en: ['Whoa! What a crash!', 'Did you hear that?!', 'Watch the curb!'],
    pt: ['Eita! Que batida!', 'Ouviu isso?!', 'Olha o acidente!'],
  },
  explosion: {
    en: ['WHOA! Explosion!', 'Get down! Boom!', 'What was that blast?!'],
    pt: ['NOSSA! Explosao!', 'Que estrondo foi esse?!', 'Cuidado la fora!'],
  },
  siren: {
    en: ['Police sirens outside!', 'Hear those sirens?', 'Trouble on the street!'],
    pt: ['Sirene na rua!', 'Policia passando!', 'Confusao la fora!'],
  },
  horn: {
    en: ['Lay off the horn!', 'So loud out there!', 'Crazy drivers!'],
    pt: ['Para de buzinar!', 'Que barulheira!', 'Motorista maluco!'],
  },
};

function isPtLang(lang) {
  return typeof lang === 'string' && lang.toLowerCase().startsWith('pt');
}

// E01: Shared cached PSX hanging door plaque geometry + CanvasTexture materials (tagged sharedGeo / sharedMat)
let _plaqueGeo = null;
const _plaqueMats = Object.create(null);

function getSharedPlaqueGeo() {
  if (!_plaqueGeo) {
    _plaqueGeo = new THREE.PlaneGeometry(0.42, 0.22);
  }
  return _plaqueGeo;
}

function getSharedPlaqueMat(isOpen, lang) {
  const pt = isPtLang(lang);
  const key = (isOpen ? 'open_' : 'closed_') + (pt ? 'pt' : 'en');
  if (_plaqueMats[key]) return _plaqueMats[key];

  const text = isOpen ? (pt ? 'ABERTO' : 'OPEN') : (pt ? 'FECHADO' : 'CLOSED');
  let map = null;
  if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    const canvas = document.createElement('canvas');
    canvas.width = 128;
    canvas.height = 64;
    const ctx = canvas.getContext('2d');
    if (ctx) {
      ctx.fillStyle = isOpen ? '#174f28' : '#6c1818';
      ctx.fillRect(0, 0, 128, 64);
      ctx.strokeStyle = isOpen ? '#6ef59a' : '#ff8a80';
      ctx.lineWidth = 4;
      ctx.strokeRect(4, 4, 120, 56);
      ctx.fillStyle = '#f8f6ec';
      ctx.font = 'bold 24px "Courier New", Consolas, monospace';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(text, 64, 34);
      map = new THREE.CanvasTexture(canvas);
      map.magFilter = THREE.NearestFilter;
      map.minFilter = THREE.NearestFilter;
      map.generateMipmaps = false;
      map.needsUpdate = true;
    }
  }
  const mat = new THREE.MeshBasicMaterial({
    map,
    color: map ? 0xffffff : (isOpen ? 0x26a84c : 0xc82828),
    side: THREE.DoubleSide,
  });
  _plaqueMats[key] = mat;
  return mat;
}

// E04: Shared cached PSX ceiling fan geometries & material (zero per-entry leaks)
let _fanHubGeo = null;
let _fanBladeGeo = null;
let _fanMat = null;

function buildCeilingFanGroup() {
  if (!_fanHubGeo) _fanHubGeo = new THREE.CylinderGeometry(0.11, 0.11, 0.14, 6);
  if (!_fanBladeGeo) _fanBladeGeo = new THREE.BoxGeometry(0.56, 0.025, 0.12);
  if (!_fanMat) _fanMat = new THREE.MeshLambertMaterial({ color: 0x3b2c22 });

  const fan = new THREE.Group();
  fan.name = 'ceiling-fan';
  fan.userData.isCeilingFan = true;

  const hub = new THREE.Mesh(_fanHubGeo, _fanMat);
  hub.userData.sharedGeo = true;
  hub.userData.sharedMat = true;
  fan.add(hub);

  for (let i = 0; i < 4; i++) {
    const ang = (i * Math.PI) * 0.5;
    const blade = new THREE.Mesh(_fanBladeGeo, _fanMat);
    blade.userData.sharedGeo = true;
    blade.userData.sharedMat = true;
    blade.position.set(Math.cos(ang) * 0.34, -0.02, Math.sin(ang) * 0.34);
    blade.rotation.y = -ang;
    fan.add(blade);
  }
  return fan;
}

// F07: Curated PSX retro car paint palette & Garage/Tuning Bay service catalog
export const GARAGE_PAINT_PALETTE = [
  0xc42b2b, // Crimson Red
  0x1e4a8c, // Midnight Cobalt
  0xe6b822, // Canary Rally Yellow
  0x22683b, // Racing Emerald
  0x9aa4b0, // Gunmetal Silver
  0x1e2228, // Jet Obsidian
  0xd95f1e, // Sunset Orange
  0xe6e4dc, // Pearl White
];

export const GARAGE_SERVICES = [
  { id: 'repair', key: '1', cost: 50, maxStage: 0, labelKey: 'repair', descKey: 'repairDesc', effect: 'full_repair_refuel' },
  { id: 'respray', key: '2', cost: 100, maxStage: 0, labelKey: 'respray', descKey: 'resprayDesc', effect: 'respray_clear_heat' },
  { id: 'engine', key: '3', cost: 150, maxStage: 3, labelKey: 'engine', descKey: 'engineDesc', effect: 'engine_stage' },
  { id: 'grip', key: '4', cost: 120, maxStage: 3, labelKey: 'grip', descKey: 'gripDesc', effect: 'grip_stage' },
  { id: 'armor', key: '5', cost: 140, maxStage: 3, labelKey: 'armor', descKey: 'armorDesc', effect: 'armor_stage' },
];

/**
 * F07: Apply a Garage / Tuning Bay service to playerSim, deducting cost from economy,
 * clearing police heat on respray, and playing audio feedback.
 */
export function applyGarageService(serviceId, playerSim, economy = null, heatCtrl = null, audio = null) {
  const G = getStrings('garage');
  const keyStr = String(serviceId == null ? '' : serviceId).toLowerCase();
  const svc = GARAGE_SERVICES.find((s) => s.id === keyStr || s.key === keyStr);
  if (!svc) {
    return { ok: false, message: 'UNKNOWN SERVICE', serviceId: keyStr, paintHex: null, clearedHeat: false };
  }

  const upgrades = playerSim
    ? (playerSim.garageUpgrades || (playerSim.garageUpgrades = { engine: 0, grip: 0, armor: 0, paintIdx: 0 }))
    : { engine: 0, grip: 0, armor: 0, paintIdx: 0 };

  if (svc.maxStage > 0 && (upgrades[svc.id] || 0) >= svc.maxStage) {
    const lbl = G[svc.labelKey] || svc.id.toUpperCase();
    return {
      ok: false,
      reason: 'MAX_STAGE',
      message: `${lbl} — ${G.maxStage || 'MAX STAGE'}`,
      serviceId: svc.id,
      paintHex: null,
      clearedHeat: false,
      stage: upgrades[svc.id],
    };
  }

  if (economy && typeof economy.cash === 'number') {
    if (economy.cash < svc.cost) {
      return {
        ok: false,
        reason: 'INSUFFICIENT_FUNDS',
        message: `${G.insufficientFunds || 'INSUFFICIENT FUNDS'} ($${svc.cost})`,
        serviceId: svc.id,
        paintHex: null,
        clearedHeat: false,
        cost: svc.cost,
        cash: economy.cash,
      };
    }
    if (typeof economy.addCash === 'function') {
      economy.addCash(-svc.cost);
    } else {
      economy.cash = Math.max(0, Math.round((economy.cash - svc.cost) * 100) / 100);
    }
  }

  let paintHex = null;
  let clearedHeat = false;
  let stage = null;
  let message = G[svc.labelKey] || svc.id.toUpperCase();

  if (svc.id === 'repair') {
    if (playerSim) {
      if (typeof playerSim.repairFull === 'function') playerSim.repairFull();
      if (playerSim.zones && typeof playerSim.zones === 'object') {
        const zKeys = Object.keys(playerSim.zones);
        for (let i = 0; i < zKeys.length; i++) playerSim.zones[zKeys[i]] = 0;
      }
      playerSim.radiatorHealth = 1.0;
      playerSim.engineHealth = 1.0;
      playerSim.exhaustHealth = 1.0;
      playerSim.engineSeized = false;
      playerSim.fireIntensity = 0.0;
      playerSim.fireTimer = 0.0;
      playerSim.exploded = false;
      playerSim.fuelLeak = 0.0;
      if ('fuelLeakRate' in playerSim) playerSim.fuelLeakRate = 0.0;
      playerSim.oilLeak = 0.0;
      playerSim.driveshaftBroken = false;
      playerSim.steeringBroken = false;
      playerSim.exhaustDragging = false;
      playerSim.chassisBend = 0.0;
      playerSim.splitInHalf = false;
      playerSim.rearAxleDetached = false;
      playerSim.glassStage = 0;
      playerSim.engineEjected = false;
      playerSim.hydrolocked = false;
      playerSim.waterIntake = 0.0;
      playerSim.brakeFade = 1.0;
      playerSim.nitroAmount = 1.0;
      if (typeof playerSim.fuel === 'number') {
        playerSim.fuel = typeof playerSim.maxFuel === 'number' ? playerSim.maxFuel : 1.0;
      }
      playerSim.engineTemp = 86.0;
      playerSim.coolantTemp = 84.0;
      playerSim.oilTemp = 90.0;
      playerSim.brakeTemp = 35.0;
      playerSim.hoodUnlatched = false;
      playerSim.hoodAngle = 0;
      playerSim.hoodVel = 0;
      playerSim.doorLUnlatched = false;
      playerSim.doorLAngle = 0;
      playerSim.doorLVel = 0;
      playerSim.doorRUnlatched = false;
      playerSim.doorRAngle = 0;
      playerSim.doorRVel = 0;
      playerSim.trunkUnlatched = false;
      playerSim.trunkAngle = 0;
      playerSim.trunkVel = 0;
      if (playerSim.lightHealth) {
        playerSim.lightHealth.hlL = 1.0;
        playerSim.lightHealth.hlR = 1.0;
        playerSim.lightHealth.tlL = 1.0;
        playerSim.lightHealth.tlR = 1.0;
      }
      if (Array.isArray(playerSim.wheelDamage)) playerSim.wheelDamage.fill(0);
      if (Array.isArray(playerSim.tireBlown)) playerSim.tireBlown.fill(false);
      if (Array.isArray(playerSim.wheelDetached)) playerSim.wheelDetached.fill(false);
      if (Array.isArray(playerSim.springBroken)) playerSim.springBroken.fill(false);
      if (Array.isArray(playerSim.tirePunctured)) playerSim.tirePunctured.fill(false);
      if (Array.isArray(playerSim.tirePressure)) playerSim.tirePressure.fill(1.0);
      if (typeof playerSim.puncturedCount === 'number') playerSim.puncturedCount = 0;
    }
    message = G.repairDone || 'VEHICLE FULLY REPAIRED & REFUELED';
  } else if (svc.id === 'respray') {
    const nextIdx = ((upgrades.paintIdx || 0) + 1) % GARAGE_PAINT_PALETTE.length;
    upgrades.paintIdx = nextIdx;
    paintHex = GARAGE_PAINT_PALETTE[nextIdx];
    if (playerSim) {
      playerSim.paintHex = paintHex;
      if (typeof playerSim.applyTuning === 'function') playerSim.applyTuning({ paintHex });
      if (playerSim.vis && typeof playerSim.vis.setBodyColor === 'function') {
        playerSim.vis.setBodyColor(paintHex);
      } else if (playerSim.vis && typeof playerSim.vis.setPaintColor === 'function') {
        playerSim.vis.setPaintColor(paintHex);
      }
    }
    if (heatCtrl) {
      if (typeof heatCtrl.clearHeat === 'function') {
        heatCtrl.clearHeat();
        clearedHeat = true;
      } else if (typeof heatCtrl.reset === 'function') {
        heatCtrl.reset();
        clearedHeat = true;
      } else if (typeof heatCtrl.setHeat === 'function') {
        heatCtrl.setHeat(0);
        clearedHeat = true;
      } else if ('heatLevel' in heatCtrl) {
        heatCtrl.heatLevel = 0;
        if ('heatEvading' in heatCtrl) heatCtrl.heatEvading = false;
        if ('bustedProgress' in heatCtrl) heatCtrl.bustedProgress = 0;
        clearedHeat = true;
      }
    }
    message = clearedHeat
      ? (G.heatCleared || 'FRESH PAINT — POLICE HEAT CLEARED!')
      : (G.resprayDone || 'FRESH RETRO PAINT APPLIED');
  } else if (svc.id === 'engine') {
    stage = Math.min(svc.maxStage, (upgrades.engine || 0) + 1);
    upgrades.engine = stage;
    const powerScale = Number((1.0 + stage * 0.22).toFixed(2));
    if (playerSim) {
      if (typeof playerSim.setTuning === 'function') {
        playerSim.setTuning({ engineStage: stage, powerScale });
      } else if (playerSim.tuning) {
        playerSim.tuning.powerScale = powerScale;
      }
    }
    message = `${G.engineDone || 'ENGINE / TURBO UPGRADED'} (${G.stageLabel || 'STG'} ${stage}/${svc.maxStage})`;
  } else if (svc.id === 'grip') {
    stage = Math.min(svc.maxStage, (upgrades.grip || 0) + 1);
    upgrades.grip = stage;
    const gripScale = Number((1.0 + stage * 0.16).toFixed(2));
    if (playerSim) {
      if (typeof playerSim.setTuning === 'function') {
        playerSim.setTuning({ gripStage: stage, suspensionStage: Math.min(2, stage), gripScale });
      } else if (playerSim.tuning) {
        playerSim.tuning.gripScale = gripScale;
      }
    }
    message = `${G.gripDone || 'SPORT TIRES & SUSPENSION UPGRADED'} (${G.stageLabel || 'STG'} ${stage}/${svc.maxStage})`;
  } else if (svc.id === 'armor') {
    stage = Math.min(svc.maxStage, (upgrades.armor || 0) + 1);
    upgrades.armor = stage;
    const damageScale = Number(Math.max(0.35, 1.0 - stage * 0.20).toFixed(2));
    if (playerSim) {
      if (typeof playerSim.setTuning === 'function') {
        playerSim.setTuning({ armorStage: stage, damageScale });
      } else if (playerSim.tuning) {
        playerSim.tuning.damageScale = damageScale;
      }
      playerSim.armorStage = stage;
    }
    message = `${G.armorDone || 'CHASSIS ARMOR REINFORCED'} (${G.stageLabel || 'STG'} ${stage}/${svc.maxStage})`;
  }

  if (audio) {
    if (typeof audio.playGarageService === 'function') {
      audio.playGarageService(svc.id);
    } else if (typeof audio.playDoorFoley === 'function') {
      audio.playDoorFoley('shop_door');
    }
  }

  return {
    ok: true,
    message,
    serviceId: svc.id,
    paintHex,
    clearedHeat,
    stage,
    cost: svc.cost,
    cash: economy && typeof economy.cash === 'number' ? economy.cash : null,
  };
}

// F07: Shared cached PSX hydraulic 2-post lift & overhead amber work-lamp fixture (zero leaks)
let _liftPostGeo = null;
let _liftArmGeo = null;
let _lampHoodGeo = null;
let _lampBulbGeo = null;
let _liftSteelMat = null;
let _liftArmMat = null;
let _lampHoodMat = null;
let _lampBulbMat = null;

function buildGarageBayFixture(entry) {
  if (!_liftPostGeo) _liftPostGeo = new THREE.BoxGeometry(0.18, 2.35, 0.18);
  if (!_liftArmGeo) _liftArmGeo = new THREE.BoxGeometry(0.62, 0.08, 0.14);
  if (!_lampHoodGeo) _lampHoodGeo = new THREE.CylinderGeometry(0.14, 0.28, 0.16, 6);
  if (!_lampBulbGeo) _lampBulbGeo = new THREE.SphereGeometry(0.10, 6, 5);
  if (!_liftSteelMat) _liftSteelMat = new THREE.MeshLambertMaterial({ color: 0xb83824 });
  if (!_liftArmMat) _liftArmMat = new THREE.MeshLambertMaterial({ color: 0x3b434d });
  if (!_lampHoodMat) _lampHoodMat = new THREE.MeshLambertMaterial({ color: 0x2a3038 });
  if (!_lampBulbMat) _lampBulbMat = new THREE.MeshBasicMaterial({ color: 0xffb838 });

  const fixture = new THREE.Group();
  fixture.name = 'garage-bay-fixture';

  const postSpan = Math.min(1.48, Math.max(0.85, (entry.hx || 3.2) * 0.56));
  const liftZ = -Math.min(0.65, (entry.hz || 3.2) * 0.22);

  for (let side = -1; side <= 1; side += 2) {
    const post = new THREE.Mesh(_liftPostGeo, _liftSteelMat);
    post.userData.sharedGeo = true;
    post.userData.sharedMat = true;
    post.position.set(side * postSpan, 1.18, liftZ);
    fixture.add(post);
  }

  const carriage = new THREE.Group();
  carriage.name = 'garage-lift-carriage';
  carriage.position.set(0, 0.35, liftZ);
  for (let side = -1; side <= 1; side += 2) {
    const arm = new THREE.Mesh(_liftArmGeo, _liftArmMat);
    arm.userData.sharedGeo = true;
    arm.userData.sharedMat = true;
    arm.position.set(side * (postSpan - 0.32), 0, 0);
    carriage.add(arm);
  }
  fixture.add(carriage);

  const lampY = Math.max(2.25, (entry.h || 3.0) - 0.22);
  const hood = new THREE.Mesh(_lampHoodGeo, _lampHoodMat);
  hood.userData.sharedGeo = true;
  hood.userData.sharedMat = true;
  hood.position.set(0, lampY, liftZ);
  fixture.add(hood);

  const bulb = new THREE.Mesh(_lampBulbGeo, _lampBulbMat);
  bulb.userData.sharedGeo = true;
  bulb.userData.sharedMat = true;
  bulb.position.set(0, lampY - 0.09, liftZ);
  fixture.add(bulb);

  fixture.userData.liftCarriage = carriage;
  fixture.userData.workLampBulb = bulb;
  return fixture;
}

function resolveRoomType(door) {
  if (!door) return 'shop';
  if (door.use === 'shop' && door.shop && door.shop.type) return door.shop.type;
  if (door.use === 'home' || (door.building && door.building.kind === 'house')) return 'home';
  if (door.use === 'garage' || (door.building && door.building.kind === 'garage')) return 'garage';
  if (door.use === 'station' || (door.building && door.building.kind === 'station')) return 'station';
  if (door.use === 'warehouse' || (door.building && door.building.kind === 'warehouse')) return 'warehouse';
  if (door.use === 'barn' || (door.building && door.building.kind === 'barn')) return 'barn';
  return 'shop';
}

function resolveFloorMat(mats, roomType) {
  if (roomType === 'home' || roomType === 'barn' || roomType === 'cafe' || roomType === 'books') {
    return mats.floorWood || mats.concrete;
  }
  if (roomType === 'lobby' || roomType === 'bar' || roomType === 'video') {
    return mats.floorCarpet || mats.concrete;
  }
  if (roomType === 'warehouse' || roomType === 'garage' || roomType === 'station') {
    return mats.concrete || mats.floorTile;
  }
  return mats.floorTile || mats.concrete;
}

function disposeGroup(group) {
  if (!group) return;
  group.traverse((obj) => {
    if (obj.isMesh && obj.geometry && !(obj.userData && obj.userData.sharedGeo)) {
      obj.geometry.dispose();
    }
  });
}

/**
 * Build a hinged physical door leaf + pivot anchored at the doorway jamb in building-local space
 * (local +Z faces outward along door normal, matching buildInterior's frame).
 */
function buildHingedDoor(door, b, spec, mats, isOpen = true, lang = 'en') {
  const leafW = Math.max(0.85, Math.min(1.5, spec.halfW * 2 - 0.06));
  const leafH = Math.max(1.95, spec.height - 0.06);
  const leafT = 0.06;
  const D = Math.max(1.8, (b.hz || 4.5) - INNER_WALL_INSET);
  // Compute door U in buildInterior local frame (where +Z = (door.nx, door.nz))
  const yaw = Math.atan2(door.nx, door.nz);
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const dx = door.x - (b.x ?? door.x);
  const dz = door.z - (b.z ?? door.z);
  const localU = dx * cs - dz * sn;
  const maxU = Math.max(0, (b.hx || 4.5) - spec.halfW - 0.32);
  const uClamped = Math.max(-maxU, Math.min(maxU, localU));

  const uv = doorAtlasUV(
    spec.isGarage ? 'garage' : spec.isHouse ? 'house' : 'shop',
    (door.id || 1) * 31
  );

  // Build unit door geometry with hinge along local X = 0, extending to +leafW
  const geo = new THREE.BoxGeometry(leafW, leafH, leafT);
  geo.translate(leafW * 0.5, leafH * 0.5, 0);

  // Remap front & back faces of the BoxGeometry to the single atlas quadrant (A21 / P44)
  const uvAttr = geo.attributes.uv;
  if (uvAttr) {
    for (let i = 0; i < uvAttr.count; i++) {
      const u = uvAttr.getX(i);
      const v = uvAttr.getY(i);
      uvAttr.setXY(i, uv.u0 + u * (uv.u1 - uv.u0), uv.v0 + v * (uv.v1 - uv.v0));
    }
    uvAttr.needsUpdate = true;
  }
  // Ensure white vertex colors for vertexColors:true mats.doors so the 1-quadrant door texture renders crisply!
  const posAttr = geo.attributes.position;
  if (posAttr && !geo.attributes.color) {
    const cols = new Float32Array(posAttr.count * 3);
    cols.fill(1.0);
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }

  const mesh = new THREE.Mesh(geo, mats.doors || mats.wall);
  mesh.name = 'seamless-door-leaf';
  mesh.castShadow = false;
  mesh.receiveShadow = true;

  const pivot = new THREE.Group();
  pivot.name = 'seamless-door-pivot';
  // Hinge at left jamb (uClamped - leafW * 0.5) on the outer threshold plane
  pivot.position.set(uClamped - leafW * 0.5, 0.02, D + 0.03);
  pivot.add(mesh);

  // E01: Hanging OPEN/CLOSED PSX door plaque on shop doors (shared cached geo & material)
  let plaque = null;
  if (door && door.use === 'shop') {
    plaque = new THREE.Mesh(getSharedPlaqueGeo(), getSharedPlaqueMat(isOpen, lang));
    plaque.name = 'seamless-door-plaque';
    plaque.userData.sharedGeo = true;
    plaque.userData.sharedMat = true;
    plaque.position.set(leafW * 0.5, Math.min(leafH - 0.35, 1.48), leafT * 0.5 + 0.016);
    pivot.add(plaque);
  }

  return { pivot, leafW, leafH, uClamped, D, plaque, plaqueStateKey: (isOpen ? '1' : '0') + (isPtLang(lang) ? 'pt' : 'en') };
}

/**
 * Build Tier 1 lightweight backlit interior-mapping window backdrop plane
 * seated 0.14 m inside the storefront glass.
 */
function buildTier1Backdrop(b, mats) {
  const W = Math.max(1.4, (b.hx || 4.5) - INNER_WALL_INSET);
  const D = Math.max(1.8, (b.hz || 4.5) - INNER_WALL_INSET);
  const H = Math.max(2.3, Math.min(3.3, (b.h || 3.2) - 0.16));
  const geo = new THREE.PlaneGeometry(W * 1.92, H * 0.92);
  const t1Pos = geo.attributes.position;
  if (t1Pos && !geo.attributes.color) {
    const cols = new Float32Array(t1Pos.count * 3);
    for (let i = 0; i < t1Pos.count; i++) { cols[i * 3] = 1.0; cols[i * 3 + 1] = 0.94; cols[i * 3 + 2] = 0.82; }
    geo.setAttribute('color', new THREE.BufferAttribute(cols, 3));
  }
  const mesh = new THREE.Mesh(geo, mats.interiorBackdrop || mats.glow || mats.wall);
  mesh.position.set(0, H * 0.5, D - 0.18);
  mesh.name = 'seamless-tier1-backdrop';
  const group = new THREE.Group();
  group.add(mesh);
  return group;
}

/**
 * Build Tier 2 3D room shell (floor, ceiling, inner walls inset >= 0.14 m inside exterior
 * shell so zero Z-fighting, with carved doorway gap in the +Z front inner wall).
 */
function buildTier2Shell(door, b, spec, roomType, mats) {
  const W = Math.max(1.55, (b.hx || 4.5) - INNER_WALL_INSET);
  const D = Math.max(2.0, (b.hz || 4.5) - INNER_WALL_INSET);
  const H = Math.max(2.55, Math.min(roomType === 'warehouse' || roomType === 'barn' ? 3.9 : 3.2, (b.h || 3.2) - INNER_WALL_INSET));

  const yaw = Math.atan2(door.nx, door.nz);
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const dx = door.x - (b.x ?? door.x);
  const dz = door.z - (b.z ?? door.z);
  const localU = dx * cs - dz * sn;
  const maxU = Math.max(0, W - spec.halfW - 0.18);
  const doorU = Math.max(-maxU, Math.min(maxU, localU));

  const floorB = new Bucket();
  const wallB = new Bucket();

  // Floor with baked corner AO
  const fCenter = [0.80, 0.78, 0.74];
  const fEdge = [0.58, 0.56, 0.52];
  const vc = floorB.v(0, 0.015, 0, W / 3, D / 3, fCenter);
  const v00 = floorB.v(-W, 0.015, -D, 0, 0, fEdge);
  const v10 = floorB.v(W, 0.015, -D, W / 1.5, 0, fEdge);
  const v11 = floorB.v(W, 0.015, D, W / 1.5, D / 1.5, fEdge);
  const v01 = floorB.v(-W, 0.015, D, 0, D / 1.5, fEdge);
  floorB.tri(vc, v00, v10, 0, 1, 0);
  floorB.tri(vc, v10, v11, 0, 1, 0);
  floorB.tri(vc, v11, v01, 0, 1, 0);
  floorB.tri(vc, v01, v00, 0, 1, 0);

  // Ceiling (facing downward)
  const ceilCol = roomType === 'bar' ? [0.36, 0.30, 0.26] : [0.82, 0.80, 0.76];
  const c0 = wallB.v(-W, H, -D, 0, 0, ceilCol);
  const c1 = wallB.v(W, H, -D, W / 2, 0, ceilCol);
  const c2 = wallB.v(W, H, D, W / 2, D / 2, ceilCol);
  const c3 = wallB.v(-W, H, D, 0, D / 2, ceilCol);
  wallB.tri(c0, c2, c1, 0, -1, 0);
  wallB.tri(c0, c3, c2, 0, -1, 0);

  // Inner walls with warm ambient tint
  const wCol = roomType === 'bar' ? [0.46, 0.34, 0.28]
    : roomType === 'diner' ? [0.92, 0.84, 0.72]
      : roomType === 'pharmacy' ? [0.88, 0.94, 0.92]
        : roomType === 'home' ? [0.88, 0.83, 0.74]
          : [0.84, 0.82, 0.78];

  const addWallQuad = (x0, y0, z0, x1, y1, z1, x2, y2, z2, x3, y3, z3, nx, ny, nz, u1, v1, col) => {
    const i0 = wallB.v(x0, y0, z0, 0, 0, col, nx, ny, nz);
    const i1 = wallB.v(x1, y1, z1, u1, 0, col, nx, ny, nz);
    const i2 = wallB.v(x2, y2, z2, u1, v1, col, nx, ny, nz);
    const i3 = wallB.v(x3, y3, z3, 0, v1, col, nx, ny, nz);
    wallB.quad(i0, i1, i2, i3, nx, ny, nz);
  };

  // Back wall (-Z, normal +Z)
  addWallQuad(-W, 0, -D, W, 0, -D, W, H, -D, -W, H, -D, 0, 0, 1, W / 2, H / 2, wCol);
  // Left wall (-X, normal +X)
  addWallQuad(-W, 0, D, -W, 0, -D, -W, H, -D, -W, H, D, 1, 0, 0, D / 2, H / 2, wCol);
  // Right wall (+X, normal -X)
  addWallQuad(W, 0, -D, W, 0, D, W, H, D, W, H, -D, -1, 0, 0, D / 2, H / 2, wCol);

  // Front inner wall (+Z, normal -Z) split around carved doorway & low sill
  const gapL = Math.max(-W, doorU - spec.halfW);
  const gapR = Math.min(W, doorU + spec.halfW);
  const sillH = spec.isHouse ? 0.95 : 0.72;
  const winTop = Math.min(H - 0.25, spec.height);

  // Left of doorway: low sill + header above window (leaving window open to street!)
  if (gapL > -W + 0.08) {
    addWallQuad(gapL, 0, D, -W, 0, D, -W, sillH, D, gapL, sillH, D, 0, 0, -1, (gapL + W) / 2, sillH / 2, wCol);
    if (H > winTop + 0.06) {
      addWallQuad(gapL, winTop, D, -W, winTop, D, -W, H, D, gapL, H, D, 0, 0, -1, (gapL + W) / 2, (H - winTop) / 2, wCol);
    }
  }
  // Right of doorway: low sill + header above window
  if (W > gapR + 0.08) {
    addWallQuad(W, 0, D, gapR, 0, D, gapR, sillH, D, W, sillH, D, 0, 0, -1, (W - gapR) / 2, sillH / 2, wCol);
    if (H > winTop + 0.06) {
      addWallQuad(W, winTop, D, gapR, winTop, D, gapR, H, D, W, H, D, 0, 0, -1, (W - gapR) / 2, (H - winTop) / 2, wCol);
    }
  }
  // Lintel above doorway
  if (H > spec.height + 0.05) {
    addWallQuad(gapR, spec.height, D, gapL, spec.height, D, gapL, H, D, gapR, H, D, 0, 0, -1, (gapR - gapL) / 2, (H - spec.height) / 2, wCol);
  }

  const group = new THREE.Group();
  group.name = 'seamless-tier2-shell';

  const fGeo = floorB.geometry();
  if (fGeo) {
    const fMesh = new THREE.Mesh(fGeo, resolveFloorMat(mats, roomType));
    fMesh.receiveShadow = true;
    group.add(fMesh);
  }
  const wGeo = wallB.geometry();
  if (wGeo) {
    const wMesh = new THREE.Mesh(wGeo, mats.wall || mats.concrete);
    wMesh.receiveShadow = true;
    group.add(wMesh);
  }

  return { group, W, D, H };
}

const cmpCandDist = (a, b) => a.dist - b.dist;

/**
 * Create the 3-tier world-space seamless walk-in interior manager.
 * @param {{ scene?: any, worldGroup?: any, ground: any, streamer?: any, mats: any, region?: any }} cfg
 */
export function createSeamlessInteriorManager({ scene, worldGroup, ground, streamer, mats, region } = {}) {
  const root = new THREE.Group();
  root.name = 'seamless-interiors-root';
  const host = worldGroup || scene;
  if (host) host.add(root);

  // Pooled warm interior point lights (never kill the outdoor sun!)
  // The pool lights stay visible all the time and are switched off with intensity 0: three.js
  // recompiles every lit material whenever the number of visible lights changes, which was the
  // biggest stutter while driving past shops.
  const lightPool = [];
  for (let i = 0; i < MAX_ACTIVE_LIGHTS; i++) {
    const pt = new THREE.PointLight(0xffd7a0, 0, 14, 1.8);
    pt.castShadow = false;
    pt.visible = true;
    pt.position.set(0, -500, 0);
    root.add(pt);
    lightPool.push({ light: pt, ownerId: null });
  }

  /** @type {Map<string, any>} */
  const entries = new Map();
  let lastPadSig = '';
  let padsDirty = false;
  let activeInterior = null;
  let indoorBlend = 0;
  let roomType = null;
  let lastGameMinute = 720;
  let lastLang = 'en';
  let lastNpcBubbles = null;
  let animTime = 0;
  let shopBuyCursor = 0;
  let noticeBoardCursor = 0;
  let jukeboxPlaying = false;
  let jukeboxTrackIdx = -1;
  let jukeboxTrackName = '';
  const jukeboxPos = { x: 0, y: 0, z: 0 };
  const _jukeboxStateOut = { playing: false, trackIdx: -1, trackName: '', x: 0, y: 0, z: 0 };

  function resolveShopKind(rt) {
    const k = String(rt || 'shop').toLowerCase();
    if (k === 'cafe' || k === 'diner' || k === 'bar') return 'cafe';
    if (k === 'pharmacy' || k === 'clinic') return 'clinic';
    if (k === 'garage' || k === 'station' || k === 'hardware' || k === 'warehouse') return 'garage';
    return 'shop';
  }

  function getActiveJukeboxState() {
    _jukeboxStateOut.playing = jukeboxPlaying;
    _jukeboxStateOut.trackIdx = jukeboxTrackIdx;
    _jukeboxStateOut.trackName = jukeboxTrackName;
    _jukeboxStateOut.x = jukeboxPos.x;
    _jukeboxStateOut.y = jukeboxPos.y;
    _jukeboxStateOut.z = jukeboxPos.z;
    return _jukeboxStateOut;
  }

  // B08: Hoisted reusable scratch buffers (zero per-frame heap allocation churn)
  const _candidates = [];
  const _candPool = [];
  const _boxes = [];
  const _activePads = [];
  const _evictList = [];
  const _localOut = { lx: 0, lz: 0 };
  const _stateOut = {
    activeInterior: null,
    indoorBlend: 0,
    roomType: null,
    shelterBoxes: _boxes,
  };
  let shelterBoxes = _boxes;

  function entryKey(door) {
    if (door.id != null) return String(door.id);
    const b = door.building;
    return b ? `${Math.round(b.x)}_${Math.round(b.z)}` : `${Math.round(door.x)}_${Math.round(door.z)}`;
  }

  function makeEntry(door) {
    const b = door.building;
    const spec = getDoorOpeningSpec(b, door.u || 0);
    const rType = resolveRoomType(door);
    const baseY = ground ? ground.groundAt(b.x, b.z) : 0;
    const floorY = baseY + spec.baseOffset;
    const yaw = Math.atan2(door.nx, door.nz);

    const anchor = new THREE.Group();
    anchor.name = 'seamless-lot-' + entryKey(door);
    anchor.position.set(b.x, floorY, b.z);
    anchor.rotation.y = yaw;
    root.add(anchor);

    const cs = Math.cos(yaw), sn = Math.sin(yaw);
    const hx = Math.max(1.55, (b.hx || 4.5) - INNER_WALL_INSET);
    const hz = Math.max(2.0, (b.hz || 4.5) - INNER_WALL_INSET);
    const h = Math.max(2.55, Math.min(3.9, (b.h || 3.2) - INNER_WALL_INSET));
    const seedId = Math.abs(door.id || Math.round(b.x * 7 + b.z * 13));

    // B08: Static shelter box cached once per entry
    const box = {
      cx: b.x,
      cz: b.z,
      hx,
      hz,
      minY: floorY,
      maxY: floorY + h,
      yaw,
    };

    return {
      key: entryKey(door),
      seedId,
      door,
      building: b,
      spec,
      roomType: rType,
      cx: b.x,
      cz: b.z,
      floorY,
      yaw,
      cs,
      sn,
      hx,
      hz,
      h,
      box,
      anchor,
      tier: 0,
      tier1Group: null,
      tier2Group: null,
      tier3Interior: null,
      hingedDoor: null,
      ceilingFan: null,
      garageFixture: null,
      doorAngle: 0,
      doorTargetAngle: 0,
      doorCloseTimer: 0,
      pedDoorTimer: 0,
      forcedOpen: false,
      isOpen: true,
      lightSlot: null,
      lastSeenFrame: 0,
      phase: (seedId % 64) * 0.21,
      keeperGreetCooldown: 0,
      patronChatTimer: 10 + (seedId % 9),
      patronChatCursor: seedId % 6,
      startleTimer: 0,
      startleBubbleCooldown: 0,
      startleTarget: { x: door.x + door.nx * 2.5, y: floorY + 1.5, z: door.z + door.nz * 2.5 },
    };
  }

  function releaseLight(entry) {
    if (!entry.lightSlot) return;
    entry.lightSlot.light.intensity = 0;
    entry.lightSlot.light.position.set(0, -500, 0);
    entry.lightSlot.ownerId = null;
    entry.lightSlot = null;
  }

  function acquireLight(entry) {
    if (entry.lightSlot) return;
    for (let i = 0; i < lightPool.length; i++) {
      if (!lightPool[i].ownerId) {
        const slot = lightPool[i];
        slot.ownerId = entry.key;
        slot.light.color.setHex(ROOM_LIGHT_COLORS[entry.roomType] || 0xffd7a0);
        slot.light.position.set(entry.cx, entry.floorY + Math.min(2.6, entry.h - 0.35), entry.cz);
        slot.light.intensity = entry.isOpen ? LIGHT_BASE_INTENSITY : LIGHT_BASE_INTENSITY * LIGHT_CLOSED_MULT;
        slot.light.distance = Math.max(10, hypot2(entry.hx, entry.hz) * 2.2);
        entry.lightSlot = slot;
        return;
      }
    }
  }

  function disposeTier3(entry) {
    // B01 (P0): Remove group from root and invoke tier3Interior.dispose() so cloned window CanvasTextures & materials never leak
    if (entry.tier3Interior) {
      if (entry.tier3Interior.group) {
        root.remove(entry.tier3Interior.group);
      }
      if (typeof entry.tier3Interior.dispose === 'function') {
        entry.tier3Interior.dispose();
      } else if (entry.tier3Interior.group) {
        disposeGroup(entry.tier3Interior.group);
      }
      entry.tier3Interior = null;
    }
    if (entry.hingedDoor) {
      entry.anchor.remove(entry.hingedDoor.pivot);
      disposeGroup(entry.hingedDoor.pivot);
      entry.hingedDoor = null;
    }
    if (entry.ceilingFan) {
      entry.anchor.remove(entry.ceilingFan);
      disposeGroup(entry.ceilingFan);
      entry.ceilingFan = null;
    }
    if (entry.garageFixture) {
      entry.anchor.remove(entry.garageFixture);
      disposeGroup(entry.garageFixture);
      entry.garageFixture = null;
    }
  }

  function setEntryTier(entry, targetTier) {
    const prevTier = entry.tier;
    if (prevTier === targetTier) return;

    // Tear down Tier 3 if dropping below 3
    if (targetTier < 3 && (prevTier === 3 || entry.tier3Interior || entry.hingedDoor || entry.ceilingFan || entry.garageFixture)) {
      disposeTier3(entry);
    }

    // Tear down Tier 2 if dropping below 2
    if (prevTier >= 2 && targetTier < 2) {
      if (entry.tier2Group) {
        entry.anchor.remove(entry.tier2Group);
        disposeGroup(entry.tier2Group);
        entry.tier2Group = null;
      }
      releaseLight(entry);
      padsDirty = true;
    }

    // Tear down Tier 1 if moving to 0 or >= 2
    if (entry.tier1Group && targetTier !== 1) {
      entry.anchor.remove(entry.tier1Group);
      disposeGroup(entry.tier1Group);
      entry.tier1Group = null;
    }

    // Build Tier 1
    if (targetTier === 1 && !entry.tier1Group) {
      entry.tier1Group = buildTier1Backdrop(entry.building, mats);
      entry.anchor.add(entry.tier1Group);
    }

    // Build Tier 2 (shared base for Tier 2 & Tier 3)
    if (targetTier >= 2 && !entry.tier2Group) {
      const shell = buildTier2Shell(entry.door, entry.building, entry.spec, entry.roomType, mats);
      entry.tier2Group = shell.group;
      entry.anchor.add(entry.tier2Group);
      acquireLight(entry);
      padsDirty = true;
    }

    // Build Tier 3 (full furnishings + hinged animated physical door + optional ceiling fan)
    if (targetTier === 3 && !entry.tier3Interior) {
      try {
        const built = buildInterior(entry.door, mats, entry.floorY, {
          worldSpace: true,
          skipShell: true,
          noLights: true,
        });
        if (built && built.group) {
          root.add(built.group);
          entry.tier3Interior = built;
        }
      } catch (_e) {
        entry.tier3Interior = null;
      }
      if (!entry.hingedDoor) {
        entry.hingedDoor = buildHingedDoor(entry.door, entry.building, entry.spec, mats, entry.isOpen, lastLang);
        entry.anchor.add(entry.hingedDoor.pivot);
        entry.doorAngle = 0;
      }
      if (!entry.ceilingFan && CEILING_FAN_ROOMS[entry.roomType] && entry.h >= 2.75) {
        entry.ceilingFan = buildCeilingFanGroup();
        entry.ceilingFan.position.set(0, entry.h - 0.14, 0);
        entry.anchor.add(entry.ceilingFan);
      }
      if (!entry.garageFixture && entry.roomType === 'garage') {
        entry.garageFixture = buildGarageBayFixture(entry);
        entry.anchor.add(entry.garageFixture);
      }
    }

    entry.tier = targetTier;
  }

  function destroyEntry(entry) {
    if (entry.tier >= 2) padsDirty = true;
    setEntryTier(entry, 0);
    root.remove(entry.anchor);
    entries.delete(entry.key);
  }

  function syncFloorPads() {
    padsDirty = false;
    if (!ground || typeof ground.registerInteriorFloorPad !== 'function') return;
    _activePads.length = 0;
    for (const e of entries.values()) {
      if (e.tier >= 2) _activePads.push(e);
    }
    let sig = '';
    if (_activePads.length > 0) {
      _activePads.sort((a, b) => (a.key < b.key ? -1 : (a.key > b.key ? 1 : 0)));
      for (let i = 0; i < _activePads.length; i++) {
        sig += (i > 0 ? '|' : '') + _activePads[i].key;
      }
    }
    if (sig === lastPadSig) return;
    lastPadSig = sig;
    if (typeof ground.clearInteriorFloorPads === 'function') {
      ground.clearInteriorFloorPads();
    }
    for (let i = 0; i < _activePads.length; i++) {
      const e = _activePads[i];
      ground.registerInteriorFloorPad({
        cx: e.cx,
        cz: e.cz,
        hx: e.hx + 0.16,
        hz: e.hz + 0.16,
        yFloor: e.floorY,
        yaw: e.yaw,
        rampWidth: 0.35,
      });
    }
  }

  /** Transform world (x, z) into entry-local (lx, lz) where +Z faces outward along door normal. */
  function worldToLocal(entry, x, z) {
    const dx = x - entry.cx;
    const dz = z - entry.cz;
    _localOut.lx = dx * entry.cs - dz * entry.sn;
    _localOut.lz = dx * entry.sn + dz * entry.cs;
    return _localOut;
  }

  /** Signed interior depth: > 0 inside building, < 0 outside, ramping across doorway threshold. */
  function interiorBlendForPoint(entry, x, z) {
    const loc = worldToLocal(entry, x, z);
    const lx = loc.lx;
    const lz = loc.lz;
    const padX = entry.hx + 0.25;
    if (Math.abs(lx) > padX) return 0;
    if (lz < -entry.hz - 0.25) return 0;
    // Threshold is at lz = +entry.hz; positive depth goes toward -Z (inside)
    const depthIn = entry.hz - lz;
    if (depthIn <= -BLEND_TRANSITION_M * 0.5) return 0;
    if (depthIn >= BLEND_TRANSITION_M * 0.5) {
      // Fade softly if player is outside X bounds near corners
      const xEdge = padX - Math.abs(lx);
      return xEdge < 0.25 ? Math.max(0, xEdge / 0.25) : 1;
    }
    const t = (depthIn + BLEND_TRANSITION_M * 0.5) / BLEND_TRANSITION_M;
    return t * t * (3 - 2 * t);
  }

  function getActiveInteriorAt(x, z) {
    let best = null;
    let bestBlend = 0;
    for (const e of entries.values()) {
      if (e.tier < 2) continue;
      const b = interiorBlendForPoint(e, x, z);
      if (b > bestBlend) {
        bestBlend = b;
        best = e;
      }
    }
    return best ? { entry: best, blend: bestBlend } : null;
  }

  function triggerNearestDoor(playerPos, maxDist = 3.0) {
    if (!playerPos) return false;
    let best = null;
    let bestD = maxDist;
    for (const e of entries.values()) {
      if (!e.hingedDoor) continue;
      const d = hypot2(playerPos.x - e.door.x, playerPos.z - e.door.z);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    if (!best) return false;
    // E01: Keep closed doors shut
    if (!best.isOpen) return false;
    best.forcedOpen = !best.forcedOpen;
    best.doorCloseTimer = DOOR_CLOSE_DELAY_S;
    return true;
  }

  // E01: Report nearest door schedule / open-closed status for HUD & interact prompts
  function getDoorStatusNear(playerPos, maxDist = 3.2) {
    if (!playerPos) return null;
    let best = null;
    let bestD = maxDist;
    for (const e of entries.values()) {
      if (!e.door) continue;
      const d = hypot2(playerPos.x - e.door.x, playerPos.z - e.door.z);
      if (d < bestD) {
        bestD = d;
        best = e;
      }
    }
    if (!best) return null;
    const info = getDoorScheduleInfo(best.door, lastGameMinute);
    return {
      entry: best,
      door: best.door,
      open: info.open,
      opensAt: info.opensAt,
      closesAt: info.closesAt,
      closedPrompt: info.closedPrompt,
      label: best.door.label || best.roomType.toUpperCase(),
      dist: bestD,
    };
  }

  // F07: Detect nearby walk-in OR drive-up Garage / Tuning Bay (default maxDist = 7.5 m)
  function getGarageBayNear(pos, maxDist = 7.5) {
    if (!pos) return null;
    let best = null;
    let bestD = maxDist;
    let bestStation = null;
    let bestX = 0;
    let bestZ = 0;
    for (const e of entries.values()) {
      const isGarageRoom = e.roomType === 'garage' || (e.door && e.door.use === 'garage');
      let station = null;
      if (e.tier3Interior && Array.isArray(e.tier3Interior.interactables)) {
        for (let i = 0; i < e.tier3Interior.interactables.length; i++) {
          const it = e.tier3Interior.interactables[i];
          if (it && it.type === 'garage_station') {
            station = it;
            break;
          }
        }
      }
      if (!isGarageRoom && !station) continue;
      let d = hypot2(pos.x - e.cx, pos.z - e.cz);
      let tx = e.cx;
      let tz = e.cz;
      if (e.door) {
        const dDoor = hypot2(pos.x - e.door.x, pos.z - e.door.z);
        if (dDoor < d) {
          d = dDoor;
          tx = e.door.x;
          tz = e.door.z;
        }
      }
      if (station && typeof station.x === 'number' && typeof station.z === 'number') {
        const dSt = hypot2(pos.x - station.x, pos.z - station.z);
        if (dSt < d) {
          d = dSt;
          tx = station.x;
          tz = station.z;
        }
      }
      if (d < bestD) {
        bestD = d;
        best = e;
        bestStation = station;
        bestX = tx;
        bestZ = tz;
      }
    }
    if (!best) return null;
    const G = getStrings('garage');
    return {
      entry: best,
      door: best.door,
      station: bestStation,
      stationType: 'garage_station',
      label: G.promptDriveUp || '[E] GARAGE / TUNING',
      dist: bestD,
      x: bestX,
      y: best.floorY + 1.35,
      z: bestZ,
      floorY: best.floorY,
      open: best.isOpen,
      roomType: best.roomType,
    };
  }

  // E02: Notify active Tier 3 interiors of external street events (crash, explosion, siren, horn)
  function notifyExternalEvent(ev) {
    if (!ev || typeof ev.x !== 'number' || typeof ev.z !== 'number') return 0;
    const typeKey = EXTERNAL_REACTION_LINES[ev.type] ? ev.type : 'crash';
    const langKey = isPtLang(lastLang) ? 'pt' : 'en';
    const pool = EXTERNAL_REACTION_LINES[typeKey][langKey];
    let reacted = 0;

    for (const entry of entries.values()) {
      if (entry.tier !== 3 || !entry.tier3Interior) continue;
      const d = hypot2(entry.cx - ev.x, entry.cz - ev.z);
      if (d > EXTERNAL_EVENT_RADIUS) continue;

      // Keepers & patrons briefly look toward the storefront window
      entry.startleTimer = 3.5;
      entry.startleTarget.x = entry.door.x + entry.door.nx * 2.5;
      entry.startleTarget.y = entry.floorY + 1.5;
      entry.startleTarget.z = entry.door.z + entry.door.nz * 2.5;
      reacted++;

      if (lastNpcBubbles && typeof lastNpcBubbles.spawn === 'function' && entry.startleBubbleCooldown <= 0) {
        entry.startleBubbleCooldown = 4.5;
        const t3 = entry.tier3Interior;
        if (t3.keeper) {
          const line = pool[(entry.seedId + frameCounter) % pool.length];
          lastNpcBubbles.spawn({
            ownerId: 900000 + entry.seedId * 16,
            text: line,
            mood: 'panic',
            x: t3.keeper.x,
            y: entry.floorY + 2.05,
            z: t3.keeper.z,
            duration: 2.8,
          });
        }
        if (t3.patrons && t3.patrons.length > 0) {
          const pt = t3.patrons[0];
          const line = pool[(entry.seedId + frameCounter + 1) % pool.length];
          lastNpcBubbles.spawn({
            ownerId: 900000 + entry.seedId * 16 + 1,
            text: line,
            mood: 'panic',
            x: pt.x,
            y: entry.floorY + (pt.seated ? 1.65 : 2.0),
            z: pt.z,
            duration: 2.6,
          });
        }
      }
    }
    return reacted;
  }

  // E03: Find nearest world-space interactive station in active Tier 3 interior (or locked door)
  function getNearestStation(playerPos, maxDist = 2.6) {
    if (!playerPos) return null;

    // Check locked/closed shop door rattle first
    const doorStatus = getDoorStatusNear(playerPos, 2.8);
    if (doorStatus && !doorStatus.open) {
      return {
        stationType: 'locked_door',
        label: doorStatus.closedPrompt || (doorStatus.label + ' — CLOSED'),
        dist: doorStatus.dist,
        entry: doorStatus.entry,
        target: doorStatus.door,
        x: doorStatus.door.x,
        z: doorStatus.door.z,
        yaw: doorStatus.entry.yaw,
        floorY: doorStatus.entry.floorY,
      };
    }

    // Resolve active or nearest Tier 3 entry
    let entry = (activeInterior && activeInterior.tier === 3 && activeInterior.tier3Interior) ? activeInterior : null;
    if (!entry) {
      let bestEntryDist = Infinity;
      for (const e of entries.values()) {
        if (e.tier !== 3 || !e.tier3Interior) continue;
        const d = hypot2(playerPos.x - e.cx, playerPos.z - e.cz);
        const limit = Math.max(e.hx, e.hz) + 2.5;
        if (d < limit && d < bestEntryDist) {
          bestEntryDist = d;
          entry = e;
        }
      }
    }
    if (!entry || !entry.tier3Interior) return null;

    const t3 = entry.tier3Interior;
    let best = null;
    let bestD = maxDist;

    if (Array.isArray(t3.interactables)) {
      for (let i = 0; i < t3.interactables.length; i++) {
        const it = t3.interactables[i];
        if (!it || typeof it.x !== 'number' || typeof it.z !== 'number') continue;
        const d = hypot2(playerPos.x - it.x, playerPos.z - it.z);
        const reach = Math.min(bestD, it.interactRadius || maxDist);
        if (d < reach) {
          bestD = d;
          best = {
            stationType: it.type || 'station',
            label: it.label || String(it.type || 'INTERACT').toUpperCase(),
            dist: d,
            entry,
            target: it,
            x: it.x,
            z: it.z,
            yaw: typeof it.yaw === 'number' ? it.yaw : entry.yaw,
            floorY: entry.floorY,
          };
        }
      }
    }

    if (t3.keeper && typeof t3.keeper.x === 'number' && typeof t3.keeper.z === 'number') {
      const k = t3.keeper;
      const d = hypot2(playerPos.x - k.x, playerPos.z - k.z);
      const reach = Math.min(bestD, k.interactRadius || 2.35);
      if (d < reach) {
        bestD = d;
        best = {
          stationType: 'keeper',
          label: k.interactPrompt || ('[E] TALK TO ' + (k.role || 'CLERK')),
          dist: d,
          entry,
          target: k,
          x: k.x,
          z: k.z,
          yaw: typeof k.yaw === 'number' ? k.yaw : entry.yaw,
          floorY: entry.floorY,
        };
      }
    }

    return best;
  }

  // E03: Trigger interaction with nearest world-space station
  function interactNearestStation(playerPos, economy = null, audio = null) {
    const st = getNearestStation(playerPos);
    if (!st) {
      return { handled: false, label: '', message: '', stationType: null, action: null };
    }

    const type = st.stationType;
    const it = st.target;

    if (type === 'locked_door') {
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('house_door');
      return {
        handled: true,
        label: st.label,
        message: st.label,
        stationType: 'locked_door',
        action: 'rattle',
      };
    }

    if (type === 'jukebox') {
      const trackCount = Array.isArray(JUKEBOX_TRACKS) ? JUKEBOX_TRACKS.length : 0;
      const prevIdx = (it && typeof it.trackIdx === 'number') ? it.trackIdx : -1;
      const wasPlaying = Boolean(it && it.playing && jukeboxPlaying);
      let nextIdx = -1;
      let playing = false;
      let trackName = '';

      if (trackCount > 0) {
        if (!wasPlaying) {
          nextIdx = 0;
          playing = true;
        } else if (prevIdx + 1 < trackCount) {
          nextIdx = prevIdx + 1;
          playing = true;
        } else {
          // Completed full cycle -> stop jukebox
          nextIdx = -1;
          playing = false;
        }
      }

      if (it) {
        it.trackIdx = nextIdx;
        it.playing = playing;
      }

      if (playing) {
        const rawTrack = JUKEBOX_TRACKS[nextIdx];
        trackName = typeof rawTrack === 'string'
          ? rawTrack
          : ((rawTrack && rawTrack.title) ? rawTrack.title : ('TRACK ' + (nextIdx + 1)));
        jukeboxPlaying = true;
        jukeboxTrackIdx = nextIdx;
        jukeboxTrackName = trackName;
        jukeboxPos.x = st.x;
        jukeboxPos.y = typeof it.y === 'number' ? it.y : (st.floorY + 1.15);
        jukeboxPos.z = st.z;
        if (audio && typeof audio.playJukeboxTrack === 'function') {
          audio.playJukeboxTrack(nextIdx, jukeboxPos);
        } else if (audio && typeof audio.playDoorFoley === 'function') {
          audio.playDoorFoley('shop_door');
        }
      } else {
        jukeboxPlaying = false;
        jukeboxTrackIdx = -1;
        jukeboxTrackName = '';
        if (audio && typeof audio.playJukeboxTrack === 'function') {
          audio.playJukeboxTrack(0, false);
        } else if (audio && typeof audio.playDoorFoley === 'function') {
          audio.playDoorFoley('shop_door');
        }
      }

      return {
        handled: true,
        stationType: 'jukebox',
        action: 'jukebox',
        trackName,
        playing,
        trackIdx: nextIdx,
        label: st.label || 'JUKEBOX',
        message: playing
          ? ((st.label || 'JUKEBOX') + ' — PLAYING: ' + trackName)
          : ((st.label || 'JUKEBOX') + ' — STOPPED'),
      };
    }

    if (type === 'atm') {
      const res = (economy && typeof economy.withdrawAtm === 'function') ? economy.withdrawAtm(50) : null;
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      const msg = (res && res.message)
        ? res.message
        : ('ATM: +$50' + (economy && typeof economy.cash === 'number' ? ' (BALANCE $' + economy.cash + ')' : ''));
      return {
        handled: true,
        label: st.label,
        message: msg,
        stationType: 'atm',
        action: 'withdraw',
      };
    }

    if (type === 'notice_board') {
      const seed = (st.entry.seedId || 1) * 31 + Math.floor(lastGameMinute / 60) + (noticeBoardCursor++);
      const contracts = generateNoticeContracts(seed, 3);
      const contract = contracts[0] || null;
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      const msg = contract
        ? ('NOTICE BOARD: ' + contract.title + ' (+$' + contract.reward + ')')
        : 'NOTICE BOARD: CHECK BACK LATER';
      return {
        handled: true,
        stationType: 'notice_board',
        action: 'accept_contract',
        contract,
        label: st.label || 'NOTICE BOARD',
        message: msg,
      };
    }

    if (type === 'bench') {
      return {
        handled: true,
        label: st.label,
        message: 'SITTING ON ' + (st.label || 'SEAT'),
        stationType: 'bench',
        action: 'sit',
        seat: { x: st.x, y: st.floorY, z: st.z, yaw: st.yaw },
      };
    }

    if (type === 'shop_counter' || type === 'counter') {
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      const shopKind = resolveShopKind(st.entry.roomType);
      return {
        handled: true,
        stationType: type,
        action: 'open_shop',
        shopKind,
        label: st.label || 'SHOP COUNTER',
        message: st.label || 'SHOP COUNTER',
      };
    }

    if (type === 'coffee_station') {
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      return {
        handled: true,
        stationType: 'coffee_station',
        action: 'open_shop',
        shopKind: 'cafe',
        label: st.label || 'ESPRESSO BAR',
        message: (st.label || 'ESPRESSO BAR') + ' — CAFE MENU',
      };
    }

    if (type === 'clinic_station') {
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      return {
        handled: true,
        stationType: 'clinic_station',
        action: 'open_shop',
        shopKind: 'clinic',
        label: st.label || 'CLINIC',
        message: (st.label || 'CLINIC') + ' — CLINIC SUPPLIES',
      };
    }

    if (type === 'garage_station') {
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      const G = getStrings('garage');
      return {
        handled: true,
        stationType: 'garage_station',
        action: 'open_garage',
        label: st.label || G.title || 'PSX GARAGE & TUNING',
        message: G.title || 'PSX GARAGE & TUNING',
      };
    }

    if (type === 'vending' || type === 'vending_station') {
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      return {
        handled: true,
        stationType: type,
        action: 'open_shop',
        shopKind: 'shop',
        label: st.label || 'VENDING MACHINE',
        message: (st.label || 'VENDING MACHINE') + ' — SNACKS & DRINKS',
      };
    }

    if (type === 'keeper') {
      const k = it;
      k.visitCount = (k.visitCount || 0) + 1;
      const line = getKeeperLine(k.kind || st.entry.roomType, {
        hour: (((lastGameMinute % 1440) + 1440) % 1440) / 60,
        visitCount: k.visitCount,
      });
      if (audio && typeof audio.playDoorFoley === 'function') audio.playDoorFoley('shop_door');
      if (lastNpcBubbles && typeof lastNpcBubbles.spawn === 'function') {
        const langKey = isPtLang(lastLang) ? 'pt' : 'en';
        const greetPool = KEEPER_GREETINGS[langKey];
        lastNpcBubbles.spawn({
          ownerId: 900000 + st.entry.seedId * 16,
          text: greetPool[k.visitCount % greetPool.length],
          mood: 'chat',
          x: k.x,
          y: st.entry.floorY + 2.05,
          z: k.z,
          duration: 3.0,
        });
      }
      const shopKind = resolveShopKind(k.kind || st.entry.roomType);
      return {
        handled: true,
        stationType: 'keeper',
        action: 'open_shop',
        shopKind,
        label: st.label,
        message: line,
      };
    }

    return {
      handled: true,
      label: st.label,
      message: st.label,
      stationType: type,
      action: 'interact',
    };
  }

  // E04: Passing pedestrians swing nearby open Tier 3 hinged doors naturally
  function notifyPedestrianDoorPass(doorX, doorZ) {
    if (typeof doorX !== 'number' || typeof doorZ !== 'number') return false;
    let swung = false;
    for (const entry of entries.values()) {
      if (entry.tier !== 3 || !entry.hingedDoor || !entry.isOpen) continue;
      const d = hypot2(entry.door.x - doorX, entry.door.z - doorZ);
      if (d <= 2.6) {
        entry.pedDoorTimer = Math.max(entry.pedDoorTimer, 2.2);
        entry.doorCloseTimer = Math.max(entry.doorCloseTimer, DOOR_CLOSE_DELAY_S * 0.65);
        swung = true;
      }
    }
    return swung;
  }

  // E04: Expose open doors near (x, z) for pedestrians.js
  function getOpenDoorsNear(x, z, maxDist = 28) {
    const out = [];
    if (typeof x !== 'number' || typeof z !== 'number') return out;
    for (const entry of entries.values()) {
      if (!entry.door || !entry.isOpen) continue;
      if (hypot2(entry.door.x - x, entry.door.z - z) <= maxDist) {
        out.push(entry.door);
      }
    }
    return out;
  }

  let frameCounter = 0;

  /**
   * Per-frame update: stream Tier 1/2/3 interiors around playerPos, animate hinged doors,
   * enforce opening schedules & plaques, drive 3D speech bubbles & ceiling fans,
   * sync ground interior floor pads, and compute continuous indoorBlend + shelterBoxes.
   *
   * @param {number} dt
   * @param {{ x: number, y?: number, z: number }} playerPos
   * @param {number} [playerYaw=0]
   * @param {{ x: number, y?: number, z: number }} [cameraPos]
   * @param {Array<any>} [nearbyLots] Array of door objects (from streetscape) or building lots
   * @param {{ gameMinute?: number, npcBubbles?: any, audio?: any, lang?: string }} [opts]
   */
  function update(dt, playerPos, playerYaw = 0, cameraPos = null, nearbyLots = null, opts = null) {
    if (!playerPos) return getState();
    const safeDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
    frameCounter++;
    animTime += safeDt;

    if (opts) {
      if (typeof opts.gameMinute === 'number' && Number.isFinite(opts.gameMinute)) {
        lastGameMinute = opts.gameMinute;
      }
      if (typeof opts.lang === 'string' && opts.lang) {
        lastLang = opts.lang;
      }
      if (opts.npcBubbles) {
        lastNpcBubbles = opts.npcBubbles;
      }
    }
    const npcBubbles = (opts && opts.npcBubbles) || null;
    const gameMinute = lastGameMinute;
    const langKey = isPtLang(lastLang) ? 'pt' : 'en';

    const px = playerPos.x;
    const pz = playerPos.z;

    // 1. Collect candidate enterable doors within TIER1_MAX_DIST (B08: zero per-frame allocations)
    _candidates.length = 0;
    let candIdx = 0;
    if (Array.isArray(nearbyLots) && nearbyLots.length > 0) {
      for (let i = 0; i < nearbyLots.length; i++) {
        const item = nearbyLots[i];
        if (!item) continue;
        const b = item.building || item;
        if (!isEnterableBuilding(b)) continue;
        const dx = b.x - px;
        const dz = b.z - pz;
        const dist = hypot2(dx, dz);
        if (dist > TIER1_MAX_DIST) continue;
        // Normalize plain building lot into a cached door-like descriptor if needed
        let door = item.building ? item : b._seamlessFallbackDoor;
        if (!door) {
          const snY = Math.sin(b.yaw || 0);
          const csY = Math.cos(b.yaw || 0);
          const f = b.f || 1;
          door = {
            id: Math.round(b.x * 13 + b.z * 31),
            x: b.x + (-snY * f) * b.hz,
            z: b.z + (csY * f) * b.hz,
            nx: -snY * f,
            nz: csY * f,
            u: 0,
            use: b.kind === 'house' ? 'home' : b.kind,
            building: b,
          };
          b._seamlessFallbackDoor = door;
        }
        let slot = _candPool[candIdx];
        if (!slot) {
          slot = { door: null, dist: 0 };
          _candPool[candIdx] = slot;
        }
        candIdx++;
        const dDoorCand = hypot2((door.x != null ? door.x : b.x) - px, (door.z != null ? door.z : b.z) - pz);
        slot.door = door;
        slot.dist = Math.min(dist, dDoorCand);
        _candidates.push(slot);
      }
    }

    if (_candidates.length > 1) _candidates.sort(cmpCandDist);

    let tier3Count = 0;
    let tier2Count = 0;
    for (let i = 0; i < _candidates.length; i++) {
      const cand = _candidates[i];
      const door = cand.door;
      const dist = cand.dist;
      const key = entryKey(door);
      let entry = entries.get(key);
      if (!entry) {
        entry = makeEntry(door);
        entries.set(key, entry);
      }
      entry.lastSeenFrame = frameCounter;

      const occupied = interiorBlendForPoint(entry, px, pz) > 0.05;
      let wantTier = 1;
      if ((occupied || dist < TIER3_ENTER_DIST || (entry.tier === 3 && dist < TIER3_EXIT_DIST)) && tier3Count < MAX_TIER3_ROOMS) {
        wantTier = 3;
        tier3Count++;
      } else if ((dist < TIER2_ENTER_DIST || (entry.tier >= 2 && dist < TIER2_EXIT_DIST)) && tier2Count < MAX_TIER2_ROOMS) {
        wantTier = 2;
        tier2Count++;
      }
      setEntryTier(entry, wantTier);
    }

    // Evict entries that fell out of range (B08: reuse _evictList, no Array.from alloc)
    _evictList.length = 0;
    for (const entry of entries.values()) {
      if (entry.lastSeenFrame !== frameCounter) {
        const dist = hypot2(entry.cx - px, entry.cz - pz);
        if (dist > TIER1_MAX_DIST + 8) {
          _evictList.push(entry);
        }
      }
    }
    for (let i = 0; i < _evictList.length; i++) {
      destroyEntry(_evictList[i]);
    }
    _evictList.length = 0;

    // 2. Sync ground interior floor pads only when Tier >= 2 membership changed (B08 / P42)
    if (padsDirty) {
      syncFloorPads();
    }

    // 3. Animate hinged doors, schedules, lights, fans, bubbles, and update indoorBlend / shelterBoxes
    let bestEntry = null;
    let bestBlend = 0;
    _boxes.length = 0;

    for (const entry of entries.values()) {
      // E01: Evaluate opening schedule
      const openNow = isDoorOpen(entry.door, gameMinute);
      entry.isOpen = openNow;

      // Update warm light intensity (closed -> ~0.2x dim; open -> base + subtle neon pulse in neon venues)
      if (entry.lightSlot) {
        if (!openNow) {
          entry.lightSlot.light.intensity = LIGHT_BASE_INTENSITY * LIGHT_CLOSED_MULT;
        } else if (entry.tier === 3 && NEON_PULSE_ROOMS[entry.roomType]) {
          entry.lightSlot.light.intensity = LIGHT_BASE_INTENSITY + Math.sin(animTime * 2.4 + entry.phase) * 0.22;
        } else if (entry.tier === 3 && entry.roomType === 'garage') {
          entry.lightSlot.light.intensity = LIGHT_BASE_INTENSITY + Math.sin(animTime * 3.1 + entry.phase) * 0.26;
        } else {
          entry.lightSlot.light.intensity = LIGHT_BASE_INTENSITY;
        }
      }

      let blend = 0;
      if (entry.tier >= 2) {
        _boxes.push(entry.box);
        blend = interiorBlendForPoint(entry, px, pz);
        if (blend > bestBlend) {
          bestBlend = blend;
          bestEntry = entry;
        }
      }

      if (entry.tier === 3 && entry.hingedDoor) {
        // E01: Update hanging OPEN/CLOSED plaque material only on state/lang change
        if (entry.hingedDoor.plaque) {
          const pKey = (openNow ? '1' : '0') + langKey;
          if (entry.hingedDoor.plaqueStateKey !== pKey) {
            entry.hingedDoor.plaque.material = getSharedPlaqueMat(openNow, lastLang);
            entry.hingedDoor.plaqueStateKey = pKey;
          }
        }

        if (entry.pedDoorTimer > 0) {
          entry.pedDoorTimer = Math.max(0, entry.pedDoorTimer - safeDt);
        }

        if (!openNow) {
          // E01: Closed doors stay shut
          entry.forcedOpen = false;
          entry.doorCloseTimer = 0;
          entry.pedDoorTimer = 0;
          entry.doorTargetAngle = 0;
        } else {
          const dDoor = hypot2(px - entry.door.x, pz - entry.door.z);
          if (dDoor < DOOR_AUTO_OPEN_DIST || entry.forcedOpen || entry.pedDoorTimer > 0) {
            // B02 (P1): Swing INWARD into -Z interior space (+DOOR_OPEN_ANGLE)
            entry.doorTargetAngle = +DOOR_OPEN_ANGLE;
            entry.doorCloseTimer = DOOR_CLOSE_DELAY_S;
          } else {
            entry.doorCloseTimer = Math.max(0, entry.doorCloseTimer - safeDt);
            if (entry.doorCloseTimer <= 0) {
              entry.doorTargetAngle = 0;
            }
          }
        }
        const rate = 1 - Math.exp(-7.5 * safeDt);
        entry.doorAngle += (entry.doorTargetAngle - entry.doorAngle) * rate;
        entry.hingedDoor.pivot.rotation.y = entry.doorAngle;
      }

      // E04: Gently rotate Tier 3 ceiling fan if present
      if (entry.tier === 3 && entry.ceilingFan) {
        entry.ceilingFan.rotation.y += safeDt * (openNow ? 1.45 : 0.35);
      }

      // F07: Subtle animated PSX hydraulic lift & overhead amber work-lamp pulse inside Tier 3 garage bays
      if (entry.tier === 3 && entry.garageFixture) {
        const carriage = entry.garageFixture.userData.liftCarriage;
        if (carriage) {
          carriage.position.y = 0.24 + (Math.sin(animTime * 0.75 + entry.phase) * 0.5 + 0.5) * 0.34;
        }
        const bulb = entry.garageFixture.userData.workLampBulb;
        if (bulb) {
          const pulse = openNow ? (0.92 + Math.sin(animTime * 3.1 + entry.phase) * 0.14) : 0.45;
          bulb.scale.setScalar(pulse);
        }
      }

      if (entry.tier === 3 && entry.tier3Interior) {
        if (entry.keeperGreetCooldown > 0) entry.keeperGreetCooldown = Math.max(0, entry.keeperGreetCooldown - safeDt);
        if (entry.startleBubbleCooldown > 0) entry.startleBubbleCooldown = Math.max(0, entry.startleBubbleCooldown - safeDt);
        if (entry.startleTimer > 0) entry.startleTimer = Math.max(0, entry.startleTimer - safeDt);

        const lookTarget = entry.startleTimer > 0 ? entry.startleTarget : playerPos;
        const t3 = entry.tier3Interior;
        if (t3.keeper) {
          updateKeeperHeadTracking(t3.keeper, lookTarget, safeDt);
          // E02: Shopkeeper greets player with 3D bubble upon entering (dist < 6.0 m, ~18 s cooldown)
          if (npcBubbles && openNow && entry.keeperGreetCooldown <= 0 && typeof npcBubbles.spawn === 'function') {
            const dKeeper = hypot2(px - t3.keeper.x, pz - t3.keeper.z);
            if (dKeeper < KEEPER_GREET_DIST && (blend > 0.12 || dKeeper < 4.5)) {
              const pool = KEEPER_GREETINGS[langKey];
              const line = pool[(entry.seedId + (t3.keeper.visitCount || 0) + frameCounter) % pool.length];
              npcBubbles.spawn({
                ownerId: 900000 + entry.seedId * 16,
                text: line,
                mood: 'chat',
                x: t3.keeper.x,
                y: entry.floorY + 2.05,
                z: t3.keeper.z,
                duration: 3.2,
              });
              entry.keeperGreetCooldown = KEEPER_GREET_COOLDOWN_S;
            }
          }
        }
        if (t3.patrons && t3.patrons.length) {
          updateInteriorPatrons(t3, safeDt, lookTarget);
          // E02: Periodic Tier 3 patron 3D speech bubbles (10-18 s intervals)
          if (npcBubbles && openNow && typeof npcBubbles.spawn === 'function') {
            entry.patronChatTimer -= safeDt;
            if (entry.patronChatTimer <= 0) {
              entry.patronChatTimer = 10 + (((frameCounter * 1.73 + entry.seedId * 2.31) % 8) + 8) % 8;
              const pIdx = entry.patronChatCursor % t3.patrons.length;
              entry.patronChatCursor++;
              const pt = t3.patrons[pIdx];
              if (pt) {
                const pool = PATRON_CHATS[langKey];
                const line = pool[(entry.seedId + entry.patronChatCursor) % pool.length];
                npcBubbles.spawn({
                  ownerId: 900000 + entry.seedId * 16 + 1 + pIdx,
                  text: line,
                  mood: 'chat',
                  x: pt.x,
                  y: entry.floorY + (pt.seated ? 1.65 : 2.0),
                  z: pt.z,
                  duration: 3.0,
                });
              }
            }
          }
        }
      }
    }

    // Smooth indoorBlend to avoid any abrupt lighting/audio snap
    const blendLerp = 1 - Math.exp(-10 * safeDt);
    indoorBlend += (bestBlend - indoorBlend) * blendLerp;
    if (indoorBlend < 0.002 && bestBlend === 0) indoorBlend = 0;
    if (indoorBlend > 0.998 && bestBlend === 1) indoorBlend = 1;

    activeInterior = bestEntry && indoorBlend > 0.05 ? bestEntry : null;
    roomType = activeInterior ? activeInterior.roomType : null;
    shelterBoxes = _boxes;

    return getState();
  }

  function getState() {
    _stateOut.activeInterior = activeInterior;
    _stateOut.indoorBlend = indoorBlend;
    _stateOut.roomType = roomType;
    _stateOut.shelterBoxes = shelterBoxes;
    return _stateOut;
  }

  function dispose() {
    jukeboxPlaying = false;
    jukeboxTrackIdx = -1;
    jukeboxTrackName = '';
    _evictList.length = 0;
    for (const entry of entries.values()) {
      _evictList.push(entry);
    }
    for (let i = 0; i < _evictList.length; i++) {
      destroyEntry(_evictList[i]);
    }
    _evictList.length = 0;
    for (let i = 0; i < lightPool.length; i++) {
      root.remove(lightPool[i].light);
    }
    if (host) host.remove(root);
    if (ground && typeof ground.clearInteriorFloorPads === 'function') {
      ground.clearInteriorFloorPads();
    }
  }

  return {
    root,
    update,
    getState,
    getActiveInteriorAt,
    triggerNearestDoor,
    getDoorStatusNear,
    getGarageBayNear,
    GARAGE_SERVICES,
    applyGarageService,
    notifyExternalEvent,
    getNearestStation,
    interactNearestStation,
    getActiveJukeboxState,
    notifyPedestrianDoorPass,
    getOpenDoorsNear,
    dispose,
  };
}
