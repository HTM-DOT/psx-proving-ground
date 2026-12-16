import * as THREE from 'three';
import { getLang } from '../../ui/i18n.js';

// A06 / P01-P03: Pooled 3D PSX overhead speech / thought / panic text bubble system.
// 12 reusable THREE.Sprite billboards (zero per-frame allocations), crisp NearestFilter
// pixel-art canvas textures with 1px dark border, speech tail, mood color coding,
// distance fade (< 28 m), frustum culling, priority ranking, and PT-BR / EN lines (<= 28 chars).

const POOL_SIZE = 12;
const HEAD_OFFSET_Y = 2.05;
const MAX_DIST = 28.0;
const FADE_START_DIST = 20.0;
const MAX_CHARS = 28;
const CANVAS_W = 208;
const CANVAS_H = 44;

export const BUBBLE_PRIORITY = {
  chat: 0,
  time_morning: 0,
  time_midday: 0,
  time_evening: 0,
  time_night: 0,
  rain: 0,
  rain_heavy: 1,
  greeting: 1,
  shop: 1,
  encounter_busker: 1,
  encounter_phone: 1,
  encounter_breakdown: 1,
  player_burnout_cheer: 1,
  player_burnout_cough: 1,
  player_smoking: 2,
  player_horn: 2,
  driver_blocked: 2,
  driver_rearend: 3,
  driver_violence: 3,
  robbed: 3,
  thief: 3,
  arrest: 3,
  thanks: 2,
  call: 2,
  panic: 3,
  near_miss: 3,
  crash: 3,
  flee: 3,
  hurt: 3,
};

export const BUBBLE_MOODS = {
  chat: {
    bg: '#f5eedb',
    border: '#231e18',
    accent: '#d8cbb0',
    text: '#1c1712',
    icon: null,
  },
  panic: {
    bg: '#fff0dc',
    border: '#b82218',
    accent: '#e8781a',
    text: '#6e1008',
    icon: '!',
  },
  call: {
    bg: '#e2f7ff',
    border: '#136b8c',
    accent: '#34b5dc',
    text: '#0a364a',
    icon: 'phone',
  },
  hurt: {
    bg: '#ffdcdc',
    border: '#9c1414',
    accent: '#d93232',
    text: '#5c0707',
    icon: '+',
  },
  greeting: {
    bg: '#e6f6e5',
    border: '#276832',
    accent: '#5ea86a',
    text: '#133b1a',
    icon: null,
  },
};

const LINES = {
  pt: {
    near_miss: ['EI! OLHA A RUA!', 'CUIDADO!!', 'QUASE ME ACERTOU!', 'OLHA O CARRO!'],
    panic: ['EI! OLHA A RUA!', 'CUIDADO!!', 'SAI DA FRENTE!!', 'OLHA O CARRO!'],
    crash: ['MEU DEUS!!', 'AI MEU DEUS!!', 'QUE BATIDA!!', 'ALGUÉM AJUDA!!'],
    witness: ['MEU DEUS!!', 'ALGUÉM AJUDA!!', 'VOCÊ TÁ BEM?!', 'CHAMA O SAMU!!'],
    call: ['192! ALÔ?!', 'SAMU! EMERGÊNCIA!', 'MANDA AMBULÂNCIA!', '192! RÁPIDO!!'],
    chat: ['Que calor hoje...', 'Bora no café?', 'Semana corrida...', 'Viu o trânsito?', 'Até mais!'],
    flee: ['CORRE!!', 'SAI DA FRENTE!!', 'SOCORRO!!', 'FOGE!!'],
    hurt: ['AI!! MINHA PERNA!', 'SOCORRO...', 'AI!! DÓI MUITO!', 'NÃO CONSIGO...'],
    greeting: ['Bom dia!', 'Opa, tudo bem?', 'Belo dia hoje.', 'Com licença.'],
    shop_enter: ['Vou entrar aqui.', 'Hora do café!', 'Rapidinho aqui.'],
    shop_exit: ['Compras feitas!', 'Café quentinho!', 'Bom atendimento!'],
    rain: ['Que chuva...', 'Cadê o guarda-chuva?', 'Tudo molhado!'],
    rain_heavy: ['CHUVA FORTE!', 'CORRE PRO ABRIGO!', 'TEMPORAL!!'],
    player_horn: ['EI! SEM BUZINAR!', 'CALMA AÍ, AMIGO!', 'QUE BARULHO!!'],
    player_burnout_cheer: ['MANDA VER!!', 'QUE MANOBRA!!', 'SHOW DE DRIFT!!'],
    player_burnout_cough: ['COF! QUE FUMAÇA!', 'ARGH! PNEU QUEIMADO!', 'COF COF!!'],
    player_smoking: ['TÁ FUMANDO!', 'SEU CARRO TÁ FUMANDO!', 'OLHA A FUMAÇA!!'],
    driver_blocked: ['ANDA LOGO!!', 'SAI DA FRENTE!!', 'EI! LIBERA A VIA!'],
    driver_rearend: ['BATEU ATRÁS!!', 'OLHA O PARA-CHOQUE!', 'EI! OLHA ONDE VAI!'],
    driver_violence: ['SAI DAQUI!!', 'QUE CONFUSÃO!', 'ACELERA, ACELERA!!'],
    robbed: ['PEGA LADRÃO!!', 'MINHA BOLSA!!', 'SOCORRO, LADRÃO!!'],
    thief: ['SAI DA FRENTE!!', 'NINGUÉM VIU NADA!', 'VAZA, VAZA!!'],
    arrest: ['PARADO! POLÍCIA!', 'MÃOS NA CABEÇA!', 'VOCÊ ESTÁ PRESO!'],
    thanks: ['VALEU, AMIGO!!', 'OBRIGADO!!', 'MINHA BOLSA! VALEU!'],
    encounter_busker: ['SOM AO VIVO NA PRAÇA!', 'MÚSICA DE RUA!', 'TOCA MAIS UMA!', 'CURTE ESSE RITMO!'],
    encounter_phone: ['TÔ CHEGANDO JÁ!', 'ALÔ? TÁ ME OUVINDO?', 'REUNIÃO EM 5 MIN!', 'JÁ TÔ NA ESQUINA!'],
    encounter_breakdown: ['CADÊ O GUINCHO?!', 'MEU CARRO QUEBROU!', 'ESPERANDO O SOCORRO!', 'QUE AZAR HOJE...'],
  },
  en: {
    near_miss: ['HEY! WATCH IT!', 'LOOK OUT!!', 'WHOA! CLOSE CALL!', 'WATCH THE ROAD!'],
    panic: ['HEY! WATCH IT!', 'LOOK OUT!!', 'GET OUT OF THE WAY!', 'WATCH IT!!'],
    crash: ['OH MY GOD!!', 'WHAT A CRASH!!', 'ARE YOU OKAY?!', 'SOMEBODY HELP!!'],
    witness: ['OH MY GOD!!', 'SOMEBODY HELP!!', 'ARE YOU OKAY?!', 'CALL AN AMBULANCE!'],
    call: ['911! SEND HELP!', 'NEED AN AMBULANCE!', '911! HURRY!!', 'CALLING 911!'],
    chat: ['Sure is hot today...', 'Grab a coffee?', 'Long week, huh?', 'Traffic is crazy.', 'See you around!'],
    flee: ['RUN!!', 'GET BACK!!', 'HELP!!', 'GET OUT OF HERE!'],
    hurt: ['UGH!! IT HURTS!', 'HELP ME...', 'MY LEG!!', 'I CANNOT MOVE...'],
    greeting: ['Hey there!', 'Nice day out.', 'Morning!', 'Excuse me.'],
    shop_enter: ['Heading inside.', 'Coffee time!', 'Quick errand.'],
    shop_exit: ['Got my coffee!', 'Just stepping out.', 'All done here.'],
    rain: ['Pouring again...', 'Need an umbrella!', 'Soaked already!'],
    rain_heavy: ['POURING RAIN!', 'FIND SHELTER!', 'SOAKED OUT HERE!'],
    player_horn: ['HEY! EASY ON HORN!', 'RELAX, PAL!', 'TOO LOUD!!'],
    player_burnout_cheer: ['NICE DRIFT!!', 'SICK BURNOUT!!', 'WOO! DO IT AGAIN!'],
    player_burnout_cough: ['COUGH! THAT SMOKE!', 'BURNT RUBBER! UGH!', 'COUGH COUGH!!'],
    player_smoking: ["YOUR CAR'S SMOKING!", 'ENGINE IS SMOKING!', 'PULL OVER! SMOKE!'],
    driver_blocked: ['MOVE IT ALREADY!', 'GET OUT OF THE WAY!', 'HEY! GREEN LIGHT!'],
    driver_rearend: ['HEY! MY BUMPER!!', 'YOU HIT ME!!', 'WATCH WHERE YOU GO!'],
    driver_violence: ['GET OUT OF HERE!!', 'THIS IS CRAZY!', 'FLOOR IT!!'],
    robbed: ['STOP, THIEF!!', 'MY BAG!!', 'HELP! THIEF!!'],
    thief: ['OUTTA MY WAY!!', 'NOBODY SAW NOTHING!', 'MOVE, MOVE!!'],
    arrest: ['FREEZE! POLICE!', 'HANDS ON YOUR HEAD!', "YOU'RE UNDER ARREST!"],
    thanks: ['THANKS, MAN!!', 'THANK YOU!!', 'MY BAG! THANKS!'],
    encounter_busker: ['LIVE MUSIC HERE!', 'STREET JAM SESSION!', 'PLAY ANOTHER ONE!', 'FEEL THE RHYTHM!'],
    encounter_phone: ['ALMOST THERE NOW!', 'HELLO? CAN YOU HEAR?', 'MEETING IN 5 MIN!', 'RIGHT ON THE CORNER!'],
    encounter_breakdown: ["WHERE'S THE TOW?!", 'CAR BROKE DOWN!', 'WAITING ON ROADSIDE!', 'WHAT LUCK TODAY...'],
  },
};

// E06: Curated bilingual PT-BR / EN 2-turn conversation pairs (each line <= 28 chars)
export const CONVERSATION_PAIRS = {
  pt: [
    ['Que calor hoje, né?', 'Demais! Quero sombra.'],
    ['Vai chover de novo...', 'Trouxe guarda-chuva?'],
    ['Viu o trânsito ali?', 'Tá parado faz horas!'],
    ['Ninguém dá seta aqui!', 'Clássico desse bairro.'],
    ['Bora pegar um café?', 'Já tô precisando!'],
    ['O bolo ali tá ótimo.', 'Vou pedir um também!'],
    ['Ouviu o boato na praça?', 'Conta tudo agora!'],
    ['A loja nova abriu hoje.', 'Vamos lá dar uma olhada!'],
    ['Que carro maneiro ali!', 'Ronco lindo demais!'],
    ['Viu aquele carro batido?', 'Nossa, que estrago!'],
  ],
  en: [
    ['Sure is hot today!', 'Yeah, need some shade.'],
    ['Looks like rain again.', 'Hope it holds off!'],
    ['Traffic is wild today.', 'Been jammed all hour!'],
    ['Nobody uses blinkers!', 'Classic downtown rush.'],
    ['Grab a quick coffee?', 'Yes, I really need one!'],
    ['Best diner in town.', 'Their pie is unreal!'],
    ['Hear the latest rumor?', 'No way, tell me!'],
    ['New shop opened up.', 'Gotta check it out!'],
    ['Whoa, nice ride there!', 'That engine purrs!'],
    ['See that wrecked car?', 'Yikes, rough day!'],
  ],
};

export function pickConversationPair(seed = 0, topic = null) {
  const lang = currentLangCode();
  const list = CONVERSATION_PAIRS[lang] || CONVERSATION_PAIRS.en;
  let pair;
  if (topic === 'car_wreck') pair = list[9];
  else if (topic === 'car_cool') pair = list[8];
  else pair = list[Math.abs(Math.floor(seed)) % list.length];
  return [
    pair[0].length > MAX_CHARS ? pair[0].slice(0, MAX_CHARS) : pair[0],
    pair[1].length > MAX_CHARS ? pair[1].slice(0, MAX_CHARS) : pair[1],
  ];
}

// G04: 4-period time-of-day bilingual phrase pools (each line <= 28 chars)
export const TIME_BUBBLES = {
  pt: {
    morning: ['CAFÉ PRIMEIRO!', 'ATRASADO PRO TRAMPO!', 'BOM DIA, CIDADE!', 'CEDINHO NA RUA!', 'PÃO QUENTINHO!'],
    midday: ['HORA DO ALMOÇO!', 'QUE SOL FORTE!', 'RUA MOVIMENTADA!', 'BORA PRO CAFÉ?', 'CALOR DO MEIO-DIA!'],
    evening: ['BORA PRO BAR?', 'FIM DE EXPEDIENTE!', 'PÔR DO SOL LINDO!', 'HORA DO HAPPY HOUR!', 'QUE DIA LONGO!'],
    night: ['RUA VAZIA HOJE...', 'ÚLTIMA RODADA!', 'FRIO DA MADRUGADA...', 'VOLTANDO PRA CASA.', 'SILÊNCIO NA RUA...'],
  },
  en: {
    morning: ['COFFEE FIRST!', 'LATE FOR WORK!', 'FRESH MORNING!', 'EARLY START TODAY!', 'MORNING RUSH!'],
    midday: ['LUNCH TIME!', 'BUSY SIDEWALK!', 'SUN IS BRIGHT!', 'GRAB SOME LUNCH?', 'MIDDAY CROWD!'],
    evening: ['DRINKS TONIGHT?', 'CLOCKED OUT!', 'NICE SUNSET OUT!', 'HAPPY HOUR TIME!', 'LONG DAY DONE!'],
    night: ['QUIET STREETS...', 'LAST CALL!', 'CHILLY NIGHT AIR...', 'HEADING HOME LATE.', 'CITY NEVER SLEEPS.'],
  },
};

/** G04: Classify gameMinute (0..1440) into one of 4 urban routine periods. */
export function getTimePeriod(gameMinute) {
  const m = Number.isFinite(gameMinute) ? (((gameMinute % 1440) + 1440) % 1440) : 720;
  if (m >= 360 && m < 630) return 'morning';
  if (m >= 630 && m < 1020) return 'midday';
  if (m >= 1020 && m < 1320) return 'evening';
  return 'night';
}

/** G04: Pick a bilingual (pt/en) time-of-day bubble line (<= 28 chars). */
export function pickTimeBubble(period, lang, seed = 0) {
  const l = (typeof lang === 'string' && lang.length > 0)
    ? (lang.toLowerCase().startsWith('pt') ? 'pt' : 'en')
    : currentLangCode();
  const dict = TIME_BUBBLES[l] || TIME_BUBBLES.en;
  const pool = dict[period] || dict.midday;
  const idx = Math.abs(Math.floor(seed)) % pool.length;
  const line = pool[idx];
  return line.length > MAX_CHARS ? line.slice(0, MAX_CHARS) : line;
}

function currentLangCode() {
  try {
    const l = typeof getLang === 'function' ? getLang() : 'en';
    return (typeof l === 'string' && l.toLowerCase().startsWith('pt')) ? 'pt' : 'en';
  } catch (_) {
    return 'en';
  }
}

export function pickBubbleLine(category, seed = 0) {
  const lang = currentLangCode();
  if (typeof category === 'string' && category.startsWith('time_')) {
    return pickTimeBubble(category.slice(5), lang, seed);
  }
  const dict = LINES[lang] || LINES.en;
  const pool = dict[category] || dict.chat;
  const idx = Math.abs(Math.floor(seed)) % pool.length;
  const line = pool[idx];
  return line.length > MAX_CHARS ? line.slice(0, MAX_CHARS) : line;
}

function moodForCategory(category) {
  if (category === 'call' || category === 'encounter_phone' || category === 'encounter_breakdown') return 'call';
  if (category === 'hurt') return 'hurt';
  if (
    category === 'greeting' || category === 'shop_enter' || category === 'shop_exit' ||
    category === 'player_burnout_cheer' || category === 'encounter_busker' ||
    category === 'time_morning' || category === 'time_evening' || category === 'thanks'
  ) return 'greeting';
  if (
    category === 'panic' || category === 'near_miss' || category === 'crash' || category === 'witness' ||
    category === 'flee' || category === 'player_horn' || category === 'player_smoking' ||
    category === 'driver_blocked' || category === 'driver_rearend' || category === 'driver_violence' ||
    category === 'robbed' || category === 'thief' || category === 'arrest'
  ) return 'panic';
  return 'chat';
}

function priorityForCategory(category, mood) {
  if (BUBBLE_PRIORITY[category] != null) return BUBBLE_PRIORITY[category];
  if (mood === 'panic' || mood === 'hurt') return 3;
  if (mood === 'call') return 2;
  if (mood === 'greeting') return 1;
  return 0;
}

/** Paint a crisp PSX pixel-art speech bubble with 1px dark border, speech tail, and optional icon. */
function paintBubbleCanvas(ctx, text, moodKey) {
  const style = BUBBLE_MOODS[moodKey] || BUBBLE_MOODS.chat;
  const cleanText = String(text || '').trim().slice(0, MAX_CHARS);
  ctx.clearRect(0, 0, CANVAS_W, CANVAS_H);
  ctx.imageSmoothingEnabled = false;

  ctx.font = 'bold 12px monospace';
  const hasPhone = style.icon === 'phone';
  const iconPad = hasPhone ? 18 : 0;
  const textW = Math.ceil(ctx.measureText(cleanText).width);
  const boxW = Math.min(CANVAS_W - 6, Math.max(60, textW + 18 + iconPad));
  const boxH = 26;
  const bx = Math.floor((CANVAS_W - boxW) * 0.5);
  const by = 4;

  // Outer 1px crisp dark border
  ctx.fillStyle = style.border;
  ctx.fillRect(bx, by, boxW, boxH);

  // Inner accent strip + fill
  ctx.fillStyle = style.accent;
  ctx.fillRect(bx + 1, by + 1, boxW - 2, boxH - 2);
  ctx.fillStyle = style.bg;
  ctx.fillRect(bx + 2, by + 2, boxW - 4, boxH - 4);

  // Pixelated speech tail pointing downward at center
  const cx = Math.floor(CANVAS_W * 0.5);
  const ty = by + boxH;
  ctx.fillStyle = style.border;
  ctx.fillRect(cx - 5, ty - 1, 10, 2);
  ctx.fillRect(cx - 4, ty + 1, 8, 2);
  ctx.fillRect(cx - 3, ty + 3, 6, 2);
  ctx.fillRect(cx - 2, ty + 5, 4, 2);
  ctx.fillRect(cx - 1, ty + 7, 2, 2);

  // Fill tail interior with bubble background so tail connects seamlessly
  ctx.fillStyle = style.bg;
  ctx.fillRect(cx - 3, ty - 2, 6, 3);
  ctx.fillRect(cx - 2, ty + 1, 4, 2);
  ctx.fillRect(cx - 1, ty + 3, 2, 2);

  // Crisp cyan pixel phone icon for EMS call mood
  if (hasPhone) {
    const ix = bx + 7;
    const iy = by + 6;
    ctx.fillStyle = '#0e7fa6';
    ctx.fillRect(ix, iy, 4, 4);
    ctx.fillRect(ix + 1, iy + 4, 3, 5);
    ctx.fillRect(ix + 3, iy + 8, 5, 4);
    ctx.fillRect(ix + 6, iy + 9, 4, 4);
    ctx.fillStyle = '#5ee6ff';
    ctx.fillRect(ix + 1, iy + 1, 2, 2);
    ctx.fillRect(ix + 7, iy + 10, 2, 2);
  }

  // Crisp pixel text
  ctx.fillStyle = style.text;
  ctx.textBaseline = 'middle';
  ctx.textAlign = 'left';
  const tx = bx + 9 + iconPad;
  const textY = by + Math.floor(boxH * 0.5) + 1;
  ctx.fillText(cleanText, tx, textY);

  return boxW;
}

/**
 * Create a pooled 3D PSX overhead NPC speech/panic bubble system.
 * @param {THREE.Scene | THREE.Object3D | null} scene
 */
export function createNpcBubbleSystem(scene = null) {
  const hasCanvas = typeof document !== 'undefined' && typeof document.createElement === 'function';
  const slots = [];

  for (let i = 0; i < POOL_SIZE; i++) {
    let canvas = null;
    let ctx = null;
    let tex = null;
    let mat = null;
    let sprite = null;

    if (scene && hasCanvas) {
      canvas = document.createElement('canvas');
      canvas.width = CANVAS_W;
      canvas.height = CANVAS_H;
      ctx = canvas.getContext('2d');
      tex = new THREE.CanvasTexture(canvas);
      tex.magFilter = THREE.NearestFilter;
      tex.minFilter = THREE.NearestFilter;
      tex.generateMipmaps = false;
      tex.wrapS = THREE.ClampToEdgeWrapping;
      tex.wrapT = THREE.ClampToEdgeWrapping;
      mat = new THREE.SpriteMaterial({
        map: tex,
        transparent: true,
        opacity: 0,
        depthTest: true,
        depthWrite: false,
        fog: true,
      });
      sprite = new THREE.Sprite(mat);
      sprite.name = 'npc-bubble-' + i;
      sprite.visible = false;
      sprite.frustumCulled = true;
      sprite.scale.set(2.05, 0.44, 1);
      scene.add(sprite);
    }

    slots.push({
      active: false,
      ownerId: -1,
      agent: null,
      text: '',
      mood: 'chat',
      category: 'chat',
      priority: 0,
      x: 0,
      y: 0,
      z: 0,
      ttl: 0,
      maxTtl: 2.5,
      age: 0,
      canvas,
      ctx,
      tex,
      mat,
      sprite,
    });
  }

  const activeList = [];

  /**
   * Spawn or upgrade an overhead bubble for an NPC.
   * Accepts an options object `{ ownerId, text, category, mood, x, y, z, duration, priority, agent }`
   * or positional args `(ownerId, text, mood, x, y, z, duration)`.
   */
  function spawn(arg0, arg1, arg2, arg3, arg4, arg5, arg6) {
    let ownerId, text, category, mood, x, y, z, duration, priority, agent;
    if (arg0 && typeof arg0 === 'object') {
      ownerId = arg0.ownerId != null ? arg0.ownerId : (arg0.agent && arg0.agent.res ? arg0.agent.res.id : -1);
      category = arg0.category || arg0.mood || 'chat';
      mood = arg0.mood || moodForCategory(category);
      text = arg0.text || pickBubbleLine(category, (ownerId >= 0 ? ownerId : 0) + (arg0.seed || 0));
      agent = arg0.agent || null;
      x = arg0.x != null ? arg0.x : (agent ? agent.x : 0);
      y = arg0.y != null ? arg0.y : (agent ? agent.y : 0);
      z = arg0.z != null ? arg0.z : (agent ? agent.z : 0);
      duration = arg0.duration != null ? arg0.duration : (mood === 'panic' || mood === 'hurt' ? 2.6 : 3.0);
      priority = arg0.priority != null ? arg0.priority : priorityForCategory(category, mood);
    } else {
      ownerId = arg0 != null ? arg0 : -1;
      category = arg2 || 'chat';
      mood = BUBBLE_MOODS[category] ? category : moodForCategory(category);
      text = arg1 || pickBubbleLine(category, ownerId >= 0 ? ownerId : 0);
      x = arg3 || 0;
      y = arg4 || 0;
      z = arg5 || 0;
      duration = arg6 != null ? arg6 : 2.8;
      priority = priorityForCategory(category, mood);
      agent = null;
    }

    const cleanText = String(text).trim().slice(0, MAX_CHARS);
    if (!cleanText) return null;

    // 1. Reuse existing slot for the same owner if priority >= current
    let chosen = null;
    if (ownerId >= 0) {
      for (let i = 0; i < POOL_SIZE; i++) {
        const s = slots[i];
        if (s.active && s.ownerId === ownerId) {
          if (priority < s.priority && s.ttl > 0.35) return null;
          chosen = s;
          break;
        }
      }
    }

    // 2. Find a free slot
    if (!chosen) {
      for (let i = 0; i < POOL_SIZE; i++) {
        if (!slots[i].active) {
          chosen = slots[i];
          break;
        }
      }
    }

    // 3. Pool full: evict lowest priority (tie-break by lowest remaining ttl)
    if (!chosen) {
      let worst = null;
      for (let i = 0; i < POOL_SIZE; i++) {
        const s = slots[i];
        if (!worst || s.priority < worst.priority || (s.priority === worst.priority && s.ttl < worst.ttl)) {
          worst = s;
        }
      }
      if (!worst || priority < worst.priority) return null;
      chosen = worst;
    }

    chosen.active = true;
    chosen.ownerId = ownerId;
    chosen.agent = agent;
    chosen.text = cleanText;
    chosen.mood = BUBBLE_MOODS[mood] ? mood : 'chat';
    chosen.category = category;
    chosen.priority = priority;
    chosen.x = x;
    chosen.y = y;
    chosen.z = z;
    chosen.ttl = Math.max(0.5, duration);
    chosen.maxTtl = chosen.ttl;
    chosen.age = 0;

    if (chosen.ctx && chosen.tex && chosen.sprite) {
      paintBubbleCanvas(chosen.ctx, cleanText, chosen.mood);
      chosen.tex.needsUpdate = true;
      chosen.sprite.position.set(x, y + HEAD_OFFSET_Y, z);
      chosen.sprite.visible = true;
    }
    return chosen;
  }

  /**
   * Step all active bubbles (zero per-frame allocations).
   * @param {number} dt
   * @param {number} focusX
   * @param {number} focusZ
   * @param {{ x: number, z: number } | null} [viewDir]
   */
  function update(dt, focusX = 0, focusZ = 0, viewDir = null) {
    const stepDt = Math.max(0, Math.min(0.1, dt || 0));
    const maxD2 = MAX_DIST * MAX_DIST;
    const hasView = !!(viewDir && Number.isFinite(viewDir.x) && Number.isFinite(viewDir.z) && (viewDir.x * viewDir.x + viewDir.z * viewDir.z) > 0.01);

    for (let i = 0; i < POOL_SIZE; i++) {
      const s = slots[i];
      if (!s.active) continue;
      s.age += stepDt;
      s.ttl -= stepDt;
      if (s.ttl <= 0 || (s.agent && s.agent.gone)) {
        s.active = false;
        s.agent = null;
        if (s.sprite) s.sprite.visible = false;
        continue;
      }

      if (s.agent) {
        s.x = s.agent.x;
        s.y = Number.isFinite(s.agent.y) ? s.agent.y : (s.agent.gy || 0);
        s.z = s.agent.z;
      }

      const dx = s.x - focusX;
      const dz = s.z - focusZ;
      const d2 = dx * dx + dz * dz;

      if (d2 >= maxD2) {
        if (s.sprite) s.sprite.visible = false;
        continue;
      }

      const dist = Math.sqrt(d2);
      if (hasView && dist > 5.0) {
        const dot = (dx * viewDir.x + dz * viewDir.z) / dist;
        if (dot < -0.3) {
          if (s.sprite) s.sprite.visible = false;
          continue;
        }
      }

      if (s.sprite && s.mat) {
        const floatY = Math.sin(s.age * 3.4) * 0.03;
        const headH = (s.agent && (s.agent.down > 0 || s.agent.state === 'crawling')) ? 0.95 : HEAD_OFFSET_Y;
        s.sprite.position.set(s.x, s.y + headH + floatY, s.z);
        const fadeIn = Math.min(1, s.age / 0.14);
        const fadeOut = Math.min(1, s.ttl / 0.35);
        const distFade = dist <= FADE_START_DIST ? 1 : Math.max(0, 1 - (dist - FADE_START_DIST) / (MAX_DIST - FADE_START_DIST));
        const alpha = fadeIn * fadeOut * distFade;
        s.mat.opacity = alpha;
        s.sprite.visible = alpha > 0.02;
      }
    }
  }

  function getActive() {
    activeList.length = 0;
    for (let i = 0; i < POOL_SIZE; i++) {
      if (slots[i].active) activeList.push(slots[i]);
    }
    return activeList;
  }

  function clear() {
    for (let i = 0; i < POOL_SIZE; i++) {
      const s = slots[i];
      s.active = false;
      s.ownerId = -1;
      s.agent = null;
      s.ttl = 0;
      if (s.sprite) s.sprite.visible = false;
    }
    activeList.length = 0;
  }

  function dispose() {
    clear();
    for (let i = 0; i < POOL_SIZE; i++) {
      const s = slots[i];
      if (s.sprite && scene) scene.remove(s.sprite);
      if (s.mat) s.mat.dispose();
      if (s.tex) s.tex.dispose();
      s.sprite = null;
      s.mat = null;
      s.tex = null;
      s.ctx = null;
      s.canvas = null;
    }
  }

  return {
    poolSize: POOL_SIZE,
    spawn,
    update,
    getActive,
    getBubbles: getActive,
    clear,
    reset: clear,
    dispose,
  };
}
