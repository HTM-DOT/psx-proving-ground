// A44: Unified i18n dictionary module (en / pt) shared across title, HUD, minimap, and perf overlays.

export const I18N = {
  en: {
    title: {
      drive: 'DRIVE',
      vehicle: 'VEHICLE',
      map: 'MAP',
      options: 'OPTIONS',
    },
    hud: {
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
      front: 'FRT',
      roof: 'ROOF',
      rear: 'REAR',
      lampRadiator: 'RADIATOR',
      lampOverheat: 'OVERHEAT',
      lampSeized: 'SEIZED',
      lampFade: 'FADE',
      lampFire: 'FIRE',
      lampExploded: 'EXPLODED',
      lampTireRim: 'TIRE/RIM',
      lampNoWheel: 'NO WHEEL',
      lampShaft: 'SHAFT',
      lampSteering: 'STEERING',
      perfTitle: 'PERF [F3]',
    },
    minimap: {
      closeBtn: '[X] CLOSE',
      closeAria: 'Close map',
      hintTouch: 'TAP TO CLOSE',
      hintDesktop: 'MAP — ESC OR [X] TO CLOSE',
      indoorTag: 'INDOOR',
      exitTag: 'EXIT',
    },
  },
  pt: {
    title: {
      drive: 'DIRIGIR',
      vehicle: 'VEICULO',
      map: 'MAPA',
      options: 'OPCOES',
    },
    hud: {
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
      front: 'FRT',
      roof: 'TETO',
      rear: 'TRAS',
      lampRadiator: 'RADIADOR',
      lampOverheat: 'AQUECIDO',
      lampSeized: 'TRAVADO',
      lampFade: 'FADIGA',
      lampFire: 'FOGO',
      lampExploded: 'EXPLODIU',
      lampTireRim: 'PNEU/ARO',
      lampNoWheel: 'SEM RODA',
      lampShaft: 'EIXO',
      lampSteering: 'DIRECAO',
      perfTitle: 'PERF [F3]',
    },
    minimap: {
      closeBtn: '[X] FECHAR',
      closeAria: 'Fechar mapa',
      hintTouch: 'TOQUE PARA FECHAR',
      hintDesktop: 'MAPA — ESC OU [X] PARA FECHAR',
      indoorTag: 'INTERIOR',
      exitTag: 'SAIDA',
    },
  },
};

export function getLang() {
  const raw = (typeof window !== 'undefined' && window.__PSX_LANG__) || 'en';
  return String(raw).toLowerCase().startsWith('pt') ? 'pt' : 'en';
}

export function setLang(lang) {
  const norm = String(lang || 'en').toLowerCase().startsWith('pt') ? 'pt' : 'en';
  if (typeof window !== 'undefined') window.__PSX_LANG__ = norm;
  return norm;
}

export function getStrings(section) {
  const dict = I18N[getLang()] || I18N.en;
  return section ? (dict[section] || I18N.en[section] || {}) : dict;
}

export function t(section, key, fallback = '') {
  const sec = getStrings(section);
  return (sec && sec[key] !== undefined) ? sec[key] : fallback;
}
