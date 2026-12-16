import * as THREE from 'three';
import { Bucket } from './bucket.js';
import { doorAtlasUV } from './materials.js';
import { makeRng } from './rng.js';
import { segmentBlocked } from '../../game/on_foot.js';
import { hypot2 } from '../../shared/math.js';

// Rooms behind the doors of the open city. Built on demand in a pocket far below the map;
// deterministic from the door, with baked corner AO, 512x512 point-light shadows, discrete
// ceiling fixtures, 8+ distinct modular layouts, parallax/snapshot exterior windows,
// functional tower elevators + PANORAMIC OFFICE + rooftop return penthouse, and living patrons.

export const POCKET_DEPTH = 400;

/** A21 / P44: Emit a single-quadrant door face from the 2×2 door atlas (never mapping 0..1). */
function addSingleAtlasDoor(bucket, p0, p1, p2, p3, f, col, kind, seed) {
  const uv = doorAtlasUV(kind, seed);
  const a = bucket.v(p0[0], p0[1], p0[2], uv.u0, uv.v0, col);
  const b = bucket.v(p1[0], p1[1], p1[2], uv.u1, uv.v0, col);
  const c = bucket.v(p2[0], p2[1], p2[2], uv.u1, uv.v1, col);
  const d = bucket.v(p3[0], p3[1], p3[2], uv.u0, uv.v1, col);
  bucket.quad(a, b, c, d, f[0], f[1], f[2]);
}
 // metres below the street

const C = {
  white: [0.92, 0.9, 0.86], counter: [0.55, 0.36, 0.22], darkWood: [0.36, 0.24, 0.16], metal: [0.62, 0.64, 0.66],
  darkMetal: [0.3, 0.31, 0.33], red: [0.72, 0.2, 0.16], vinyl: [0.62, 0.16, 0.14], black: [0.12, 0.12, 0.13],
  green: [0.3, 0.5, 0.3], cream: [0.9, 0.84, 0.7], blue: [0.24, 0.36, 0.56], sofa: [0.42, 0.5, 0.36],
  hay: [0.78, 0.66, 0.32], crate: [0.64, 0.48, 0.28], oil: [0.18, 0.42, 0.66], amber: [0.88, 0.62, 0.18],
  bed: [0.76, 0.82, 0.88], felt: [0.14, 0.46, 0.24], teal: [0.22, 0.56, 0.54], brass: [0.78, 0.64, 0.28],
  marble: [0.86, 0.85, 0.82], glass: [0.62, 0.78, 0.88],
};
const WALL_TINT = {
  diner: [1.0, 0.90, 0.82], grocery: [0.92, 1.0, 0.94], pharmacy: [0.92, 0.98, 1.0], laundry: [0.88, 0.95, 1.0],
  hardware: [1.0, 0.95, 0.84], barber: [0.88, 0.94, 0.98], bar: [0.54, 0.42, 0.38], video: [0.72, 0.68, 0.90],
  books: [0.94, 0.88, 0.78], cafe: [0.98, 0.92, 0.80], home: [0.96, 0.92, 0.84], lobby: [0.90, 0.89, 0.86],
  panoramic_office: [0.86, 0.90, 0.94],
  station: [0.94, 0.96, 0.92], warehouse: [0.78, 0.80, 0.82], barn: [0.68, 0.50, 0.36], garage: [0.80, 0.82, 0.80],
};
const GOODS = {
  grocery: [[0.85, 0.2, 0.15], [0.95, 0.8, 0.2], [0.3, 0.6, 0.25], [0.9, 0.9, 0.85], [0.9, 0.5, 0.15]],
  pharmacy: [[0.95, 0.95, 0.95], [0.4, 0.6, 0.9], [0.9, 0.4, 0.5], [0.4, 0.82, 0.55]],
  hardware: [[0.85, 0.5, 0.1], [0.35, 0.35, 0.38], [0.7, 0.15, 0.1], [0.2, 0.35, 0.6], [0.8, 0.75, 0.3]],
  video: [[0.12, 0.12, 0.14], [0.8, 0.2, 0.2], [0.2, 0.3, 0.7], [0.9, 0.8, 0.2]],
  books: [[0.55, 0.15, 0.12], [0.18, 0.3, 0.5], [0.25, 0.45, 0.25], [0.8, 0.7, 0.5], [0.3, 0.2, 0.15]],
  station: [[0.9, 0.2, 0.16], [0.2, 0.5, 0.85], [0.95, 0.8, 0.18], [0.25, 0.65, 0.3], [0.92, 0.92, 0.9]],
};

// PROP-69 / PROP-090: Rich contextual keeper roles, real gameplay services, and multi-line dialogue pools
const KEEPER_META = {
  station: {
    role: 'ATTENDANT', service: 'repair',
    lines: [
      'ATTENDANT: TANK TOPPED, TIRES PATCHED & ENGINE SERVICED.',
      'ATTENDANT: RADIATOR FLUSHED AND COOLANT FRESH — GOOD TO ROLL.',
      'ATTENDANT: RAIN MAKES THE RING ROAD SLICK — BRAKES CHECKED.',
      'ATTENDANT: LATE-NIGHT SHIFT? FULL SERVICE COMPLETE.',
      'ATTENDANT: THAT CHASSIS TOOK A BEATING — ALL STRAIGHTENED OUT.',
    ],
  },
  garage: {
    role: 'MECHANIC', service: 'repair',
    lines: [
      'MECHANIC: CHASSIS TUNED, RADIATOR PATCHED & SUSPENSION SET.',
      'MECHANIC: NEW RUBBER ON ALL FOUR CORNERS — DRIVE SAFE.',
      'MECHANIC: ENGINE REBUILT AND COOLING LINES SEALED.',
      'MECHANIC: WET ROADS OUT THERE — ALIGNED YOUR STEERING RACK.',
      'MECHANIC: FRESH OIL AND BRAKE PADS — SHE PURRS AGAIN.',
    ],
  },
  warehouse: {
    role: 'FOREMAN', service: 'repair',
    lines: [
      'FOREMAN: SPARE PARTS FITTED FROM CRATE 4. GOOD TO ROLL.',
      'FOREMAN: PORT CARGO IS BACKED UP — WATCH THE CRANE LEGS.',
      'FOREMAN: HEAVY-DUTY RADIATOR HOSE INSTALLED.',
      'FOREMAN: RAINY SHIFT AT THE DOCKS — TAKE IT EASY OUT THERE.',
      'FOREMAN: ALL CLEAR IN BAY 2. VEHICLE SERVICED.',
    ],
  },
  diner: {
    role: 'COOK', service: 'heal',
    lines: [
      'COOK: HOT COFFEE AND PIE — HEALTH & STAMINA RESTORED.',
      'COOK: FRESH OFF THE GRILL. YOU LOOK READY TO RUN AGAIN.',
      'COOK: COME IN OUT OF THE RAIN — WARM MEAL ON THE HOUSE.',
      'COOK: LATE-NIGHT SPECIAL SERVED. FULL ENERGY RESTORED.',
      'COOK: QUIET MORNING ON THE AVENUE — COFFEE TOPPED UP.',
    ],
  },
  cafe: {
    role: 'BARISTA', service: 'heal',
    lines: [
      'BARISTA: DOUBLE ESPRESSO — HEALTH & STAMINA RESTORED.',
      'BARISTA: QUIET DAY OUT ON THE AVENUE. ENJOY THE BREW.',
      'BARISTA: RAINY WEATHER CALLS FOR A HOT LATTE — FEELING FRESH.',
      'BARISTA: FRESH PASTRIES JUST CAME OUT — STAMINA FULL.',
      'BARISTA: TAKE A BREATHER — YOU ARE BACK TO 100%.',
    ],
  },
  bar: {
    role: 'BARTENDER', service: 'heal',
    lines: [
      'BARTENDER: LONG DRIVE? STAY DRY — HEALTH & STAMINA RESTORED.',
      'BARTENDER: NIGHT CROWD IS SLOW TONIGHT. HAVE A TONIC.',
      'BARTENDER: ROUGH BUMP OUT ON THE STREET? PATCHED YOU UP.',
      'BARTENDER: RAIN DRUMMING ON THE AWNING — WARM UP IN HERE.',
      'BARTENDER: BACK ON YOUR FEET AND READY TO ROLL.',
    ],
  },
  grocery: {
    role: 'GROCER', service: 'heal',
    lines: [
      'GROCER: FRESH FRUIT & WATER — HEALTH & STAMINA RESTORED.',
      'GROCER: JUST RESTOCKED THE AISLES THIS MORNING.',
      'GROCER: GRABBED SOME SUPPLIES FOR THE ROAD — FULL ENERGY.',
      'GROCER: KEEP DRY OUT THERE IN THIS WEATHER.',
      'GROCER: ALL FRESH PRODUCE TODAY — YOU ARE GOOD TO GO.',
    ],
  },
  pharmacy: {
    role: 'PHARMACIST', service: 'heal',
    lines: [
      'PHARMACIST: FIRST-AID KIT APPLIED — FULL HEALTH RESTORED.',
      'PHARMACIST: PATCHED THOSE BRUISES RIGHT UP.',
      'PHARMACIST: STAY SAFE AROUND FAST TRAFFIC OUT THERE.',
      'PHARMACIST: ELECTROLYTES & BANDAGES — STAMINA FULL.',
      'PHARMACIST: ALL CHECKED OUT — FEELING 100%.',
    ],
  },
  barber: {
    role: 'BARBER', service: 'style',
    lines: [
      'BARBER: FRESH CUT & NEW OUTFIT — LOOKING SHARP!',
      'BARBER: NO WAIT TODAY. SWITCHED UP YOUR STYLE.',
      'BARBER: RAIN RUINED THE HAIR? FIXED YOU RIGHT UP.',
      'BARBER: NEW LOOK READY FOR THE AVENUE.',
      'BARBER: SHARP TRIM — STOP BY ANYTIME FOR ANOTHER STYLE.',
    ],
  },
  hardware: {
    role: 'CLERK', service: 'gadgets',
    lines: [
      'CLERK: GEAR RESTOCKED — UMBRELLA & ROAD KIT READY!',
      'CLERK: FRESH STEEL CABLE FOR YOUR WINCH AND EXTRA STRIPS.',
      'CLERK: HEAVY-DUTY GEAR RESTOCKED FOR THE ROAD.',
      'CLERK: RAINPROOFED YOUR TOOLS — READY TO DEPLOY.',
      'CLERK: ALL HARDWARE TOPPED UP. WATCH YOUR STEP.',
    ],
  },
  barn: {
    role: 'FARMHAND', service: 'chat',
    lines: [
      'FARMHAND: WATCH THE DIRT ROADS AFTER RAIN.',
      'FARMHAND: FRESH HAY STACKED IN THE BACK STALLS.',
      'FARMHAND: QUIET OUT IN THE FARMLAND TODAY.',
      'FARMHAND: TRACTOR IS OUT BY THE SILO — MIND THE FIELDS.',
      'FARMHAND: LONG WAY FROM DOWNTOWN OUT HERE.',
    ],
  },
  lobby: {
    role: 'RECEPTION', service: 'chat',
    lines: [
      'RECEPTION: ALL FLOORS CLEAR — ELEVATOR SERVES PANORAMIC OFFICE & ROOFTOP.',
      'RECEPTION: GREAT VIEW FROM THE PANORAMIC SUITE AND ROOFTOP TODAY.',
      'RECEPTION: BUILDING SECURITY IS ONLINE ON ALL LEVELS.',
      'RECEPTION: STEP OVER TO THE LIFT DOORS TO RIDE UP.',
      'RECEPTION: WELCOME TO THE TOWER LOBBY.',
    ],
  },
  panoramic_office: {
    role: 'DIRECTOR', service: 'heal',
    lines: [
      'DIRECTOR: ENJOY THE SKYLINE VIEW — ESPRESSO ON THE HOUSE.',
      'DIRECTOR: YOU CAN SEE THE ENTIRE RING ROAD FROM UP HERE.',
      'DIRECTOR: TAKE THE ELEVATOR ONE FLOOR UP FOR THE HELIPAD.',
      'DIRECTOR: LATE NIGHT AT THE TOWER — COFFEE KEEPS US GOING.',
      'DIRECTOR: WELCOME TO THE EXECUTIVE PANORAMIC SUITE.',
    ],
  },
  books: {
    role: 'BOOKSELLER', service: 'chat',
    lines: [
      'BOOKSELLER: WELCOME IN — NEW ROAD ATLASES ON THE BACK SHELF.',
      'BOOKSELLER: QUIET PLACE TO ESCAPE THE TRAFFIC NOISE.',
      'BOOKSELLER: RAINY DAYS ARE THE BEST FOR BROWSING.',
      'BOOKSELLER: EVERYTHING IS SORTED BY DISTRICT AND ROUTE.',
      'BOOKSELLER: TAKE YOUR TIME LOOKING AROUND.',
    ],
  },
  video: {
    role: 'CLERK', service: 'chat',
    lines: [
      'CLERK: BE KIND, REWIND — NEW ACTION TAPES IN AISLE ONE.',
      'CLERK: LATE RETURNS ARE HALF OFF ON RAINY NIGHTS.',
      'CLERK: CLASSIC 90S CAR CHASES RIGHT BEHIND THE COUNTER.',
      'CLERK: QUIET EVENING ON THE STRIP.',
      'CLERK: WELCOME IN — BROWSE ALL YOU LIKE.',
    ],
  },
  default: {
    role: 'CLERK', service: 'chat',
    lines: [
      'CLERK: WELCOME IN. TAKE A LOOK AROUND.',
      'CLERK: NICE DAY OUT ON THE STREET.',
      'CLERK: LET ME KNOW IF YOU NEED ANYTHING.',
      'CLERK: WATCH THE TRAFFIC WHEN YOU HEAD BACK OUT.',
      'CLERK: ALWAYS OPEN FOR NEIGHBORS.',
    ],
  },
};

/** PROP-69: Pick a contextual keeper dialogue line based on time, weather, car damage, and visit count. */
export function getKeeperLine(kind, ctx = {}) {
  const meta = KEEPER_META[kind] || KEEPER_META.default;
  const lines = meta.lines || [meta.line || 'CLERK: WELCOME IN.'];
  if (ctx.carDamaged && meta.service === 'repair' && lines.length >= 5) return lines[4];
  if (ctx.rain && lines.length >= 3) return lines[2];
  if (typeof ctx.hour === 'number' && (ctx.hour >= 21 || ctx.hour < 6) && lines.length >= 4) return lines[3];
  const idx = Math.abs(Math.floor(ctx.visitCount || 0)) % lines.length;
  return lines[idx];
}

/** PROP-68 / PROP-087: Shop opening hours check (shops 07:00-22:00, bars 16:00-03:00, others 24h). */
export function isDoorOpen(door, gameMinute = 720) {
  if (!door) return false;
  if (door.use !== 'shop' || !door.shop) return true;
  const h = (((gameMinute % 1440) + 1440) % 1440) / 60;
  if (door.shop.type === 'bar') return h >= 16 || h < 3;
  return h >= 7 && h < 22;
}

/** PROP-087: Detailed door schedule info for diegetic closed prompts. */
export function getDoorScheduleInfo(door, gameMinute = 720) {
  const open = isDoorOpen(door, gameMinute);
  if (!door || door.use !== 'shop' || !door.shop) {
    return { open: true, opensAt: '00:00', closesAt: '24:00', closedPrompt: '' };
  }
  const isBar = door.shop.type === 'bar';
  const opensAt = isBar ? '16:00' : '07:00';
  const closesAt = isBar ? '03:00' : '22:00';
  const label = door.label || (door.shop.type ? door.shop.type.toUpperCase() : 'SHOP');
  return {
    open,
    opensAt,
    closesAt,
    closedPrompt: open ? '' : `${label} — CLOSED (OPENS AT ${opensAt})`,
  };
}

// =========================================================================
// A25 / A26 / A27: PlayerEconomy (6-slot inventory), NoticeBoard Micro-Contracts,
// Jukebox tracks, Patron dialogues, and Interactive Clerk/Patron Helpers
// =========================================================================

export const SHOP_CATALOG = [
  { id: 'coffee', name: 'DOUBLE ESPRESSO', kind: 'cafe', price: 8, effect: 'stamina', amount: 1.0 },
  { id: 'snack', name: 'ROAD SNACK', kind: 'shop', price: 6, effect: 'heal', amount: 0.35 },
  { id: 'energy', name: 'TURBO TONIC', kind: 'shop', price: 12, effect: 'stamina_boost', amount: 1.0 },
  { id: 'medkit', name: 'FIRST-AID KIT', kind: 'clinic', price: 25, effect: 'heal', amount: 1.0 },
  { id: 'repair_kit', name: 'FIELD REPAIR KIT', kind: 'garage', price: 40, effect: 'repair', amount: 1.0 },
  { id: 'paint_can', name: 'CUSTOM SPRAY CAN', kind: 'garage', price: 35, effect: 'paint', amount: 1.0 },
];

export const JUKEBOX_TRACKS = [
  'NEON AVENUE 97',
  'MIDNIGHT OVERDRIVE',
  'RAIN ON CHROME',
  'COASTAL SYNTH',
  'LATE SHIFT JAZZ',
];

export const PATRON_LINES = [
  'PATRON: WATCH THE WET PAVEMENT DOWN BY THE HARBOR.',
  'PATRON: THE VIEW FROM THE TOWER ROOFTOP IS UNREAL AT SUNSET.',
  'PATRON: CHECK THE NOTICE BOARD IF YOU NEED QUICK CASH.',
  'PATRON: BEST COFFEE ON THE AVENUE — KEEPS YOU GOING ALL NIGHT.',
  'PATRON: HEARD THE MECHANIC HAS FRESH PAINT COLORS IN STOCK.',
  'PATRON: QUIET IN HERE COMPARED TO THE RING ROAD TRAFFIC.',
];

const CONTRACT_TEMPLATES = [
  { kind: 'delivery', title: 'EXPRESS PARCEL DROP', desc: 'Deliver a sealed parcel across the district.', reward: 45, targetDist: 320 },
  { kind: 'photo', title: 'SKYLINE VANTAGE SHOT', desc: 'Take a photo from a tower rooftop or scenic overlook.', reward: 55, targetDist: 180 },
  { kind: 'pickup', title: 'GARAGE PARTS RUN', desc: 'Pick up spare gaskets and bring them to the mechanic.', reward: 60, targetDist: 410 },
  { kind: 'cruise', title: 'RING ROAD CHECKPOINT', desc: 'Complete a clean loop without wrecking your chassis.', reward: 75, targetDist: 600 },
  { kind: 'errand', title: 'LATE SHIFT COFFEE RUN', desc: 'Grab an espresso and check in at the downtown lobby.', reward: 35, targetDist: 240 },
];

export function generateNoticeContracts(seed = 1, count = 3) {
  const rng = makeRng(((seed | 0) * 1664525 + 1013904223) >>> 0);
  const out = [];
  const used = new Set();
  const n = Math.min(count, CONTRACT_TEMPLATES.length);
  for (let i = 0; i < n; i++) {
    let idx = Math.floor(rng() * CONTRACT_TEMPLATES.length);
    while (used.has(idx)) idx = (idx + 1) % CONTRACT_TEMPLATES.length;
    used.add(idx);
    const t = CONTRACT_TEMPLATES[idx];
    const bonus = Math.floor(rng() * 4) * 5;
    out.push({
      id: `ctr_${seed}_${idx}`,
      kind: t.kind,
      title: t.title,
      desc: t.desc,
      reward: t.reward + bonus,
      targetDist: t.targetDist,
      status: 'available',
    });
  }
  return out;
}

const RETRO_PAINT_PALETTE = [
  0xc42b2b, // Crimson Red
  0x1e4a8c, // Midnight Cobalt
  0xe6b822, // Canary Rally Yellow
  0x22683b, // Racing Emerald
  0x9aa4b0, // Gunmetal Silver
  0x1e2228, // Jet Obsidian
  0xd95f1e, // Sunset Orange
  0xe6e4dc, // Pearl White
];

export class PlayerEconomy {
  constructor(initial = {}) {
    this.cash = typeof initial.cash === 'number' && Number.isFinite(initial.cash) ? initial.cash : 150;
    this.maxSlots = 6;
    this.atmLimit = typeof initial.atmLimit === 'number' && Number.isFinite(initial.atmLimit) ? Math.max(0, initial.atmLimit) : 500;
    this.atmWithdrawn = typeof initial.atmWithdrawn === 'number' && Number.isFinite(initial.atmWithdrawn) ? Math.max(0, initial.atmWithdrawn) : 0;
    this.items = Array.isArray(initial.items) ? initial.items.slice(0, this.maxSlots) : [];
    this.contracts = Array.isArray(initial.contracts) ? initial.contracts.slice() : [];
    this.completedContracts = typeof initial.completedContracts === 'number' && Number.isFinite(initial.completedContracts)
      ? Math.max(0, Math.floor(initial.completedContracts))
      : 0;
  }

  addCash(amount) {
    if (!Number.isFinite(amount) || amount === 0) return this.cash;
    this.cash = Math.max(0, Math.round((this.cash + amount) * 100) / 100);
    return this.cash;
  }

  withdrawAtm(amount = 50) {
    const remaining = Math.max(0, this.atmLimit - this.atmWithdrawn);
    if (remaining <= 0) {
      return { ok: false, reason: 'ATM_LIMIT_REACHED', amount: 0, remaining: 0, cash: this.cash, message: `ATM: SESSION LIMIT REACHED ($${this.atmLimit} MAX)` };
    }
    const req = Math.max(10, Math.min(250, Math.floor(amount || 50)));
    const val = Math.min(req, remaining);
    this.atmWithdrawn += val;
    this.addCash(val);
    const left = Math.max(0, this.atmLimit - this.atmWithdrawn);
    return { ok: true, amount: val, remaining: left, cash: this.cash, message: `ATM: WITHDREW $${val} (BALANCE $${this.cash} | ATM LEFT $${left})` };
  }

  buyItem(itemOrId, customPrice) {
    const def = typeof itemOrId === 'string'
      ? SHOP_CATALOG.find((it) => it.id === itemOrId)
      : itemOrId;
    if (!def) return { ok: false, reason: 'UNKNOWN_ITEM', cash: this.cash };
    const price = typeof customPrice === 'number' ? customPrice : (def.price || 0);
    if (this.cash < price) {
      return { ok: false, reason: 'INSUFFICIENT_FUNDS', cash: this.cash, needed: price };
    }
    const existing = this.items.find((it) => it.id === def.id);
    if (!existing && this.items.length >= this.maxSlots) {
      return { ok: false, reason: 'INVENTORY_FULL', cash: this.cash, maxSlots: this.maxSlots };
    }
    this.cash -= price;
    if (existing) {
      existing.qty = (existing.qty || 1) + 1;
      return { ok: true, item: existing, slot: this.items.indexOf(existing), cash: this.cash };
    }
    const entry = {
      id: def.id,
      name: def.name || def.id.toUpperCase(),
      kind: def.kind || 'shop',
      price,
      effect: def.effect || 'heal',
      amount: typeof def.amount === 'number' ? def.amount : 1.0,
      qty: 1,
    };
    this.items.push(entry);
    return { ok: true, item: entry, slot: this.items.length - 1, cash: this.cash };
  }

  useItem(slotOrId, ctx = {}) {
    let slotIndex = -1;
    if (typeof slotOrId === 'number') {
      slotIndex = slotOrId;
    } else if (typeof slotOrId === 'string') {
      slotIndex = this.items.findIndex((it) => it && it.id === slotOrId);
    }
    if (slotIndex < 0 || slotIndex >= this.items.length) {
      return {
        ok: false,
        reason: 'EMPTY_SLOT',
        itemId: typeof slotOrId === 'string' ? slotOrId : null,
        name: '',
        effect: null,
        message: 'EMPTY SLOT',
      };
    }
    const item = this.items[slotIndex];
    if (!item) {
      return { ok: false, reason: 'EMPTY_SLOT', itemId: null, name: '', effect: null, message: 'EMPTY SLOT' };
    }

    const onFoot = ctx && ctx.onFoot ? ctx.onFoot : null;
    const onFootState = onFoot && onFoot.state ? onFoot.state : null;
    const playerSim = ctx && ctx.playerSim ? ctx.playerSim : null;
    const heatCtrl = ctx && ctx.heatCtrl ? ctx.heatCtrl : null;
    const audio = ctx && ctx.audio ? ctx.audio : null;

    let applied = false;
    let message = `USED ${item.name}`;

    if (item.id === 'coffee') {
      if (onFootState) {
        onFootState.stamina = 1.0;
        onFootState.sprintBoostTimer = 15;
        applied = true;
        message = `${item.name} — STAMINA FULL & 15S SPRINT BOOST`;
      } else if (typeof ctx.onStamina === 'function') {
        applied = ctx.onStamina(item.amount) !== false;
      }
    } else if (item.id === 'snack') {
      if (onFootState) {
        const maxHp = typeof onFootState.maxHp === 'number' ? onFootState.maxHp : 100;
        const hp = typeof onFootState.hp === 'number' ? onFootState.hp : maxHp;
        onFootState.hp = Math.min(maxHp, hp + 35);
        applied = true;
        message = `${item.name} — +35 HP`;
      } else if (typeof ctx.onHeal === 'function') {
        applied = ctx.onHeal(item.amount) !== false;
      }
    } else if (item.id === 'energy') {
      if (onFootState) {
        onFootState.stamina = 1.0;
        onFootState.sprintBoostTimer = 20;
        applied = true;
        message = `${item.name} — STAMINA FULL & 20S SPRINT BOOST`;
      } else if (typeof ctx.onStamina === 'function') {
        applied = ctx.onStamina(item.amount) !== false;
      }
    } else if (item.id === 'medkit') {
      if (onFootState) {
        const maxHp = typeof onFootState.maxHp === 'number' ? onFootState.maxHp : 100;
        onFootState.hp = maxHp;
        applied = true;
        message = `${item.name} — FULL HEALTH RESTORED`;
      } else if (typeof ctx.onHeal === 'function') {
        applied = ctx.onHeal(item.amount) !== false;
      }
    } else if (item.id === 'repair_kit') {
      if (playerSim && typeof playerSim.repairFull === 'function') {
        playerSim.repairFull();
        applied = true;
        message = `${item.name} — VEHICLE FULLY REPAIRED`;
      } else if (typeof ctx.onRepair === 'function') {
        applied = ctx.onRepair(item.amount) !== false;
      }
    } else if (item.id === 'paint_can') {
      if (playerSim) {
        const upgrades = playerSim.garageUpgrades || (playerSim.garageUpgrades = { engine: 0, grip: 0, armor: 0, paintIdx: 0 });
        const nextIdx = ((upgrades.paintIdx || 0) + 1) % RETRO_PAINT_PALETTE.length;
        upgrades.paintIdx = nextIdx;
        const paintHex = RETRO_PAINT_PALETTE[nextIdx];
        playerSim.paintHex = paintHex;
        if (typeof playerSim.applyTuning === 'function') {
          playerSim.applyTuning({ paintHex });
        }
        if (playerSim.vis && typeof playerSim.vis.setBodyColor === 'function') {
          playerSim.vis.setBodyColor(paintHex);
        } else if (playerSim.vis && typeof playerSim.vis.setPaintColor === 'function') {
          playerSim.vis.setPaintColor(paintHex);
        }
        let heatReduced = false;
        if (heatCtrl) {
          const curLvl = typeof heatCtrl.getHeatState === 'function'
            ? ((heatCtrl.getHeatState() && heatCtrl.getHeatState().heatLevel) || 0)
            : (typeof heatCtrl.heatLevel === 'number' ? heatCtrl.heatLevel : 0);
          const nextLvl = Math.max(0, curLvl - 1);
          if (typeof heatCtrl.setHeatLevel === 'function') {
            heatCtrl.setHeatLevel(nextLvl, playerSim);
            heatReduced = curLvl > 0;
          } else if ('heatLevel' in heatCtrl) {
            heatCtrl.heatLevel = nextLvl;
            heatReduced = curLvl > 0;
          }
        }
        applied = true;
        message = heatReduced
          ? `${item.name} — FRESH PAINT & HEAT -1`
          : `${item.name} — FRESH RETRO PAINT APPLIED`;
      } else if (typeof ctx.onPaint === 'function') {
        applied = ctx.onPaint(item.amount) !== false;
      }
    } else if (item.effect === 'heal' && typeof ctx.onHeal === 'function') {
      applied = ctx.onHeal(item.amount) !== false;
    } else if ((item.effect === 'stamina' || item.effect === 'stamina_boost') && typeof ctx.onStamina === 'function') {
      applied = ctx.onStamina(item.amount) !== false;
    } else if (item.effect === 'repair' && typeof ctx.onRepair === 'function') {
      applied = ctx.onRepair(item.amount) !== false;
    } else if (item.effect === 'paint' && typeof ctx.onPaint === 'function') {
      applied = ctx.onPaint(item.amount) !== false;
    }

    if (!applied) {
      return {
        ok: false,
        reason: 'CANNOT_USE',
        itemId: item.id,
        name: item.name,
        effect: item.effect,
        item,
        message: `CANNOT USE ${item.name} RIGHT NOW`,
      };
    }

    if (audio) {
      if ((item.id === 'repair_kit' || item.id === 'paint_can') && typeof audio.playGarageService === 'function') {
        audio.playGarageService(item.id === 'repair_kit' ? 'repair' : 'respray');
      } else if (typeof audio.playAlertCue === 'function') {
        audio.playAlertCue('ui_click');
      } else if (typeof audio.playDoorFoley === 'function') {
        audio.playDoorFoley('shop_door');
      }
    }

    item.qty = (item.qty || 1) - 1;
    if (item.qty <= 0) this.items.splice(slotIndex, 1);
    return {
      ok: true,
      itemId: item.id,
      name: item.name,
      effect: item.effect,
      amount: item.amount,
      item,
      message,
    };
  }

  getActiveContract() {
    for (let i = 0; i < this.contracts.length; i++) {
      if (this.contracts[i] && this.contracts[i].status === 'active') {
        return this.contracts[i];
      }
    }
    return null;
  }

  acceptContract(contract, targetInfo = {}) {
    if (!contract || !contract.id) return { ok: false, reason: 'INVALID_CONTRACT' };
    const existing = this.getActiveContract();
    if (existing && existing.id === contract.id) {
      return { ok: false, reason: 'ALREADY_ACTIVE', contract: existing };
    }
    // Keep at most 1 active tracked contract
    for (let i = 0; i < this.contracts.length; i++) {
      if (this.contracts[i] && this.contracts[i].status === 'active') {
        this.contracts[i].status = 'abandoned';
      }
    }
    const tInfo = targetInfo && typeof targetInfo === 'object' ? targetInfo : {};
    const targetX = typeof tInfo.targetX === 'number'
      ? tInfo.targetX
      : (typeof tInfo.x === 'number' ? tInfo.x : (typeof contract.targetX === 'number' ? contract.targetX : 0));
    const targetZ = typeof tInfo.targetZ === 'number'
      ? tInfo.targetZ
      : (typeof tInfo.z === 'number' ? tInfo.z : (typeof contract.targetZ === 'number' ? contract.targetZ : 0));
    const targetLabel = tInfo.targetLabel || tInfo.label || contract.targetLabel || 'DROP ZONE';
    const startedAt = typeof tInfo.startedAt === 'number' ? tInfo.startedAt : Date.now();
    const timeLimitSec = typeof tInfo.timeLimitSec === 'number' && tInfo.timeLimitSec > 0
      ? tInfo.timeLimitSec
      : (typeof contract.timeLimitSec === 'number' && contract.timeLimitSec > 0 ? contract.timeLimitSec : 150);

    const copy = {
      ...contract,
      status: 'active',
      targetX,
      targetZ,
      targetLabel,
      startedAt,
      timeLimitSec,
      elapsedSec: 0,
    };
    this.contracts.push(copy);
    return { ok: true, contract: copy };
  }

  completeActiveContract() {
    const c = this.getActiveContract();
    if (!c) {
      return { ok: false, reason: 'NO_ACTIVE_CONTRACT', title: '', reward: 0, cash: this.cash };
    }
    c.status = 'completed';
    const reward = c.reward || 0;
    this.addCash(reward);
    this.completedContracts = (this.completedContracts || 0) + 1;
    return {
      ok: true,
      title: c.title || 'CONTRACT',
      reward,
      cash: this.cash,
      contract: c,
      completedContracts: this.completedContracts,
    };
  }

  completeContract(contractId) {
    const c = this.contracts.find((it) => it.id === contractId && it.status === 'active');
    if (!c) return { ok: false, reason: 'NOT_FOUND' };
    c.status = 'completed';
    const reward = c.reward || 0;
    this.addCash(reward);
    this.completedContracts = (this.completedContracts || 0) + 1;
    return { ok: true, title: c.title || 'CONTRACT', contract: c, reward, cash: this.cash, completedContracts: this.completedContracts };
  }

  abandonContract(contractId) {
    const idx = this.contracts.findIndex((it) => it.id === contractId);
    if (idx < 0) return false;
    this.contracts.splice(idx, 1);
    return true;
  }

  serialize() {
    return {
      cash: this.cash,
      items: this.items.map((i) => ({ ...i })),
      contracts: this.contracts.map((c) => ({ ...c })),
      completedContracts: this.completedContracts,
    };
  }
}

export function createPlayerEconomy(initial = {}) {
  return new PlayerEconomy(initial);
}

function _wrapAngleDiff(a) {
  let d = a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return d;
}

/** A26: Smooth clerk head-tracking toward player within 5.5 m. */
export function updateKeeperHeadTracking(keeper, playerPos, dt = 0.016) {
  if (!keeper) return;
  const baseYaw = typeof keeper.baseYaw === 'number' ? keeper.baseYaw : (keeper.yaw || 0);
  let targetHeadYaw = 0;
  let targetHeadPitch = 0;
  if (playerPos) {
    const dx = playerPos.x - keeper.x;
    const dz = playerPos.z - keeper.z;
    const dist = hypot2(dx, dz);
    if (dist > 0.05 && dist < 5.5) {
      const worldAim = Math.atan2(-dx, -dz);
      const rel = _wrapAngleDiff(worldAim - baseYaw);
      targetHeadYaw = Math.max(-1.05, Math.min(1.05, rel));
      if (typeof playerPos.y === 'number' && typeof keeper.eyeY === 'number') {
        targetHeadPitch = Math.max(-0.35, Math.min(0.35, Math.atan2((playerPos.y + 1.55) - keeper.eyeY, dist)));
      }
    }
  }
  const alpha = Math.min(1, Math.max(0.05, dt * 6.5));
  keeper.headYaw = (keeper.headYaw || 0) + (targetHeadYaw - (keeper.headYaw || 0)) * alpha;
  keeper.headPitch = (keeper.headPitch || 0) + (targetHeadPitch - (keeper.headPitch || 0)) * alpha;
}

/**
 * A26: Update interior patrons — waypoint browsing, r = 0.55 m collision separation
 * (patron-patron, patron-keeper, patron-player), and conversational head-tracking.
 * Returns { playerPush: { dx, dz } } so caller can gently separate player from patrons.
 */
const _patronPush = { dx: 0, dz: 0 };
const _patronUpdateOut = { playerPush: _patronPush };

function _clampPatronToRoom(pt, rb, pad) {
  if (!rb) return;
  if (typeof rb.cx === 'number' && typeof rb.cz === 'number' && typeof rb.hx === 'number' && typeof rb.hz === 'number') {
    const yw = typeof rb.yaw === 'number' ? rb.yaw : 0;
    const cs = Math.cos(yw), sn = Math.sin(yw);
    const dx = pt.x - rb.cx, dz = pt.z - rb.cz;
    const lx = dx * cs - dz * sn;
    const lz = dx * sn + dz * cs;
    const limX = Math.max(0.15, rb.hx - pad);
    const limZ = Math.max(0.15, rb.hz - pad);
    const clx = Math.max(-limX, Math.min(limX, lx));
    const clz = Math.max(-limZ, Math.min(limZ, lz));
    pt.x = rb.cx + clx * cs + clz * sn;
    pt.z = rb.cz - clx * sn + clz * cs;
  } else {
    if (typeof rb.minX === 'number' && typeof rb.maxX === 'number') {
      pt.x = Math.max(rb.minX + pad, Math.min(rb.maxX - pad, pt.x));
    }
    if (typeof rb.minZ === 'number' && typeof rb.maxZ === 'number') {
      pt.z = Math.max(rb.minZ + pad, Math.min(rb.maxZ - pad, pt.z));
    }
  }
}

export function updateInteriorPatrons(interior, dt = 0.016, playerPos = null) {
  _patronPush.dx = 0;
  _patronPush.dz = 0;
  if (!interior || !Array.isArray(interior.patrons) || !interior.patrons.length) return _patronUpdateOut;
  const stepDt = Math.min(0.05, Math.max(0.001, dt || 0.016));
  const patrons = interior.patrons;
  const R = 0.55;
  const minPair = R * 2.0;

  // 1. Waypoint movement for browsing patrons + head-tracking toward player
  for (let i = 0; i < patrons.length; i++) {
    const pt = patrons[i];
    if (!pt) continue;
    pt.radius = R;
    if (!pt.seated && Array.isArray(pt.waypoints) && pt.waypoints.length > 1) {
      if ((pt.pauseTimer || 0) > 0) {
        pt.pauseTimer -= stepDt;
      } else {
        const wpIdx = (pt.wpIdx || 0) % pt.waypoints.length;
        const target = pt.waypoints[wpIdx];
        const dx = target.x - pt.x;
        const dz = target.z - pt.z;
        const dist = hypot2(dx, dz);
        if (dist < 0.18) {
          pt.wpIdx = (wpIdx + 1) % pt.waypoints.length;
          pt.pauseTimer = 2.0 + ((i * 1.37) % 2.4);
          pt.baseYaw = typeof target.yaw === 'number' ? target.yaw : pt.yaw;
        } else {
          const spd = 0.85;
          pt.x += (dx / dist) * Math.min(dist, spd * stepDt);
          pt.z += (dz / dist) * Math.min(dist, spd * stepDt);
          pt.yaw = Math.atan2(-dx, -dz);
          pt.baseYaw = pt.yaw;
        }
      }
    }
    // Conversational head-tracking toward nearby player
    const baseYaw = typeof pt.baseYaw === 'number' ? pt.baseYaw : (pt.yaw || 0);
    let targetHead = 0;
    if (playerPos) {
      const pdx = playerPos.x - pt.x;
      const pdz = playerPos.z - pt.z;
      const pdist = hypot2(pdx, pdz);
      if (pdist > 0.05 && pdist < 3.6) {
        targetHead = Math.max(-1.05, Math.min(1.05, _wrapAngleDiff(Math.atan2(-pdx, -pdz) - baseYaw)));
      }
    }
    const alpha = Math.min(1, stepDt * 6.0);
    pt.headYaw = (pt.headYaw || 0) + (targetHead - (pt.headYaw || 0)) * alpha;
  }

  // 2. Pairwise collision separation (r = 0.55 m) between patrons
  for (let i = 0; i < patrons.length; i++) {
    for (let j = i + 1; j < patrons.length; j++) {
      const a = patrons[i], b = patrons[j];
      const dx = b.x - a.x, dz = b.z - a.z;
      const d = hypot2(dx, dz);
      if (d > 1e-4 && d < minPair) {
        const overlap = (minPair - d) * 0.5;
        const nx = dx / d, nz = dz / d;
        if (!a.seated) { a.x -= nx * overlap; a.z -= nz * overlap; }
        if (!b.seated) { b.x += nx * overlap; b.z += nz * overlap; }
      }
    }
  }

  // 3. Separation against keeper and player (r = 0.55 m) + roomBounds/colliders clamping
  const keeper = interior.keeper;
  const rb = interior.roomBounds;
  const cols = interior.colliders;
  const floorY = typeof interior.floorY === 'number' ? interior.floorY : 0;
  for (let i = 0; i < patrons.length; i++) {
    const pt = patrons[i];
    if (keeper && !pt.seated) {
      const dx = pt.x - keeper.x, dz = pt.z - keeper.z;
      const d = hypot2(dx, dz);
      if (d > 1e-4 && d < minPair) {
        const pushOut = minPair - d;
        pt.x += (dx / d) * pushOut;
        pt.z += (dz / d) * pushOut;
      }
    }
    if (playerPos) {
      const dx = playerPos.x - pt.x, dz = playerPos.z - pt.z;
      const d = hypot2(dx, dz);
      const minPlayerDist = R + 0.32;
      if (d > 1e-4 && d < minPlayerDist) {
        const overlap = minPlayerDist - d;
        const nx = dx / d, nz = dz / d;
        _patronPush.dx += nx * overlap * (pt.seated ? 1.0 : 0.65);
        _patronPush.dz += nz * overlap * (pt.seated ? 1.0 : 0.65);
        if (!pt.seated) {
          pt.x -= nx * overlap * 0.35;
          pt.z -= nz * overlap * 0.35;
        }
      }
    }
    if (!pt.seated) {
      if (Array.isArray(cols) && cols.length) {
        for (let ci = 0; ci < cols.length; ci++) {
          const col = cols[ci];
          if (!col || !col.solid || col.label === 'keeper') continue;
          const cTop = (col.cy || 0) + (col.hy || 0);
          const cBot = (col.cy || 0) - (col.hy || 0);
          if (cTop <= floorY + 0.15 || cBot >= floorY + 1.8) continue;
          const yw = col.yaw || 0;
          const cs = Math.cos(yw), sn = Math.sin(yw);
          const dx = pt.x - col.cx, dz = pt.z - col.cz;
          const lx = dx * cs - dz * sn;
          const lz = dx * sn + dz * cs;
          const qx = Math.max(-col.hx, Math.min(col.hx, lx));
          const qz = Math.max(-col.hz, Math.min(col.hz, lz));
          const ox = lx - qx, oz = lz - qz;
          const d2 = ox * ox + oz * oz;
          if (d2 >= R * R) continue;
          let nx, nz, pen;
          if (d2 > 1e-8) {
            const d = Math.sqrt(d2);
            nx = ox / d; nz = oz / d; pen = R - d;
          } else {
            const ex = col.hx - Math.abs(lx), ez = col.hz - Math.abs(lz);
            if (ex < ez) { nx = Math.sign(lx) || 1; nz = 0; pen = ex + R; }
            else { nx = 0; nz = Math.sign(lz) || 1; pen = ez + R; }
          }
          pt.x += (nx * cs + nz * sn) * pen;
          pt.z += (-nx * sn + nz * cs) * pen;
        }
      }
      _clampPatronToRoom(pt, rb, R);
    }
  }

  return _patronUpdateOut;
}

/**
 * PROP-085: Procedural parallax-capable street-view / panoramic-skyline window texture (256x256).
 * Uses RepeatWrapping so updateWindowParallax() can smoothly shift UVs with camera angle.
 */
let _sharedWinTex = null;
let _sharedPanoramicWinTex = null;
function getInteriorWindowTexture(isPanoramic = false) {
  if (isPanoramic && _sharedPanoramicWinTex) return _sharedPanoramicWinTex;
  if (!isPanoramic && _sharedWinTex) return _sharedWinTex;
  if (typeof document === 'undefined') return null;
  const cv = document.createElement('canvas');
  cv.width = 256; cv.height = 256;
  const g = cv.getContext('2d');
  if (!g) return null;

  if (isPanoramic) {
    // High-altitude 360° city skyline view for PANORAMIC OFFICE
    const sky = g.createLinearGradient(0, 0, 0, 256);
    sky.addColorStop(0, '#3a6aa8');
    sky.addColorStop(0.48, '#88b4dc');
    sky.addColorStop(0.72, '#c8d6e2');
    sky.addColorStop(1, '#4c5868');
    g.fillStyle = sky;
    g.fillRect(0, 0, 256, 256);
    // Distant mountain ridge
    g.fillStyle = '#607890';
    g.beginPath();
    g.moveTo(0, 178); g.lineTo(44, 148); g.lineTo(96, 166); g.lineTo(158, 138); g.lineTo(212, 160); g.lineTo(256, 146); g.lineTo(256, 256); g.lineTo(0, 256);
    g.fill();
    // Midground skyscrapers
    const towers = [
      [8, 118, 30, 138], [42, 92, 34, 164], [82, 132, 28, 124],
      [116, 84, 38, 172], [160, 110, 32, 146], [198, 126, 24, 130], [226, 98, 28, 158],
    ];
    for (let i = 0; i < towers.length; i++) {
      const [tx, ty, tw, th] = towers[i];
      g.fillStyle = i % 2 === 0 ? '#455264' : '#526074';
      g.fillRect(tx, ty, tw, th);
      g.fillStyle = '#9ec4e2';
      for (let wy = ty + 8; wy < 240; wy += 10) {
        for (let wx = tx + 4; wx < tx + tw - 5; wx += 7) {
          if ((wx + wy) % 3 !== 0) g.fillRect(wx, wy, 4, 5);
        }
      }
    }
    // Thin glass curtain-wall mullions
    g.fillStyle = '#252b34';
    g.fillRect(126, 0, 4, 256);
    g.fillRect(0, 198, 256, 4);
  } else {
    // Street-level view: sky, opposite buildings with lit windows, trees, sidewalk & street
    const sky = g.createLinearGradient(0, 0, 0, 256);
    sky.addColorStop(0, '#5280b6');
    sky.addColorStop(0.52, '#9ec0dc');
    sky.addColorStop(1, '#58606a');
    g.fillStyle = sky;
    g.fillRect(0, 0, 256, 256);
    // Distant skyline layer
    g.fillStyle = '#627080';
    g.fillRect(0, 74, 52, 130);
    g.fillRect(58, 52, 68, 152);
    g.fillRect(134, 82, 54, 122);
    g.fillRect(194, 60, 62, 144);
    // Closer opposite street facades
    g.fillStyle = '#4c5460';
    g.fillRect(4, 96, 62, 114);
    g.fillRect(74, 78, 84, 132);
    g.fillRect(166, 92, 82, 118);
    // Opposite facade windows (warm/cool reflections)
    for (let y = 88; y < 194; y += 18) {
      for (let x = 12; x < 244; x += 16) {
        if (x > 62 && x < 76) continue;
        if (x > 154 && x < 168) continue;
        g.fillStyle = ((x + y) % 5 === 0) ? '#e8d4a0' : '#8cb0cc';
        g.fillRect(x, y, 8, 11);
      }
    }
    // Street trees & awning band
    g.fillStyle = '#3c5a3e';
    g.beginPath(); g.arc(40, 194, 18, 0, Math.PI * 2); g.arc(204, 192, 20, 0, Math.PI * 2); g.fill();
    // Sidewalk & tarmac street horizon
    g.fillStyle = '#787b80';
    g.fillRect(0, 204, 256, 14);
    g.fillStyle = '#383c42';
    g.fillRect(0, 218, 256, 38);
    g.fillStyle = '#c8b868';
    g.fillRect(16, 234, 42, 4);
    g.fillRect(96, 234, 42, 4);
    g.fillRect(176, 234, 42, 4);
    // Crisp window mullions
    g.fillStyle = '#24282e';
    g.fillRect(126, 0, 5, 256);
    g.fillRect(0, 126, 256, 5);
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.generateMipmaps = false;
  if (isPanoramic) _sharedPanoramicWinTex = tex;
  else _sharedWinTex = tex;
  return tex;
}

/**
 * PROP-082: Build a rooftop penthouse stairwell/elevator return box + solid roof floor slab
 * on top of a tower so the player NEVER falls or gets trapped on the roof crown.
 * Spawn coordinates are strictly inset away from decorative parapet/crown geometry.
 */
export function buildRoofAccessBox(door, mats, groundY) {
  const b = (door && door.building) || { hx: 8, hz: 8, h: 24, x: door ? door.x : 0, z: door ? door.z : 0, yaw: 0 };
  const roofY = groundY + (b.h || 24);
  const bx = b.x != null ? b.x : (door ? door.x : 0);
  const bz = b.z != null ? b.z : (door ? door.z : 0);
  // A22: Align rooftop deck, penthouse, props, and all colliders with building yaw
  const yaw = (b && typeof b.yaw === 'number') ? b.yaw : 0;
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const toWorld = (lx, lz) => ({ x: bx + lx * cs + lz * sn, z: bz - lx * sn + lz * cs });

  // Keep roof deck well inside the building footprint & clear of outer decorative crown
  const deckHX = Math.max(3.4, (b.hx || 7) - 0.8);
  const deckHZ = Math.max(3.4, (b.hz || 7) - 0.8);

  const group = new THREE.Group();
  group.name = 'roof-access-penthouse';
  group.position.set(bx, roofY, bz);
  group.rotation.y = yaw;

  const slab = new Bucket(), boxB = new Bucket(), glow = new Bucket(), doorB = new Bucket();
  const colliders = [];
  const interactables = [];

  // Solid walkable roof pad (with slight raised helipad trim so it never Z-fights tower roof)
  slab.box(0, 0, -0.25, 0.04, deckHX, deckHZ, 0, [0.46, 0.48, 0.50]);

  // Helipad circle / H-marker accent + corner perimeter beacons on the clear side of the roof
  const padX = Math.min(1.6, deckHX * 0.35);
  slab.box(padX, 0, 0.04, 0.055, 1.45, 1.45, 0, [0.34, 0.36, 0.40]);
  glow.face([padX - 0.55, 0.062, -0.65], [padX - 0.35, 0.062, -0.65], [padX - 0.35, 0.062, 0.65], [padX - 0.55, 0.062, 0.65], [0, 1, 0], [0.95, 0.82, 0.25]);
  glow.face([padX + 0.35, 0.062, -0.65], [padX + 0.55, 0.062, -0.65], [padX + 0.55, 0.062, 0.65], [padX + 0.35, 0.062, 0.65], [0, 1, 0], [0.95, 0.82, 0.25]);
  glow.face([padX - 0.35, 0.062, -0.10], [padX + 0.35, 0.062, -0.10], [padX + 0.35, 0.062, 0.10], [padX - 0.35, 0.062, 0.10], [0, 1, 0], [0.95, 0.82, 0.25]);
  for (const sx of [-1.25, 1.25]) {
    for (const sz of [-1.25, 1.25]) {
      boxB.prism(padX + sx, sz, 0.055, 0.16, 0.07, 6, C.darkMetal);
      glow.face(
        [padX + sx - 0.05, 0.165, sz - 0.05], [padX + sx + 0.05, 0.165, sz - 0.05],
        [padX + sx + 0.05, 0.165, sz + 0.05], [padX + sx - 0.05, 0.165, sz + 0.05],
        [0, 1, 0], [1.0, 0.72, 0.18]
      );
    }
  }
  interactables.push({
    type: 'helipad',
    ...toWorld(padX, 0),
    y: roofY + 0.06,
    yaw,
    label: 'HELIPAD LANDING ZONE',
  });

  // Safety parapet rails around the deck perimeter (1.05 m high)
  const parH = 1.05, parT = 0.16;
  const parSideHZ = Math.max(0.1, deckHZ - parT * 2);
  boxB.box(0, -deckHZ + parT, 0.04, parH, deckHX, parT, 0, C.darkMetal);
  boxB.box(0, deckHZ - parT, 0.04, parH, deckHX, parT, 0, C.darkMetal);
  boxB.box(-deckHX + parT, 0, 0.04, parH, parT, parSideHZ, 0, C.darkMetal);
  boxB.box(deckHX - parT, 0, 0.04, parH, parT, parSideHZ, 0, C.darkMetal);

  // Machine room / stairwell penthouse box on the -X side of the roof, well inside the parapet
  const houseX = -Math.max(1.2, deckHX * 0.42);
  const houseZ = 0;
  const houseHX = 1.15, houseHZ = 1.35, houseH = 2.85;
  boxB.box(houseX, houseZ, 0.04, houseH, houseHX, houseHZ, 0, [0.74, 0.75, 0.77]);
  boxB.box(houseX, houseZ, houseH, houseH + 0.14, houseHX + 0.12, houseHZ + 0.12, 0, C.darkMetal);

  // A22 Interactive Prop 1: Skyline Binoculars Vantage Point near the +X/+Z parapet corner
  const binoX = deckHX - 0.78;
  const binoZ = Math.min(deckHZ - 0.85, 1.55);
  boxB.prism(binoX, binoZ, 0.04, 1.28, 0.07, 6, C.darkMetal);
  boxB.box(binoX, binoZ, 1.28, 1.44, 0.18, 0.12, 0, C.brass);
  glow.face(
    [binoX + 0.19, 1.31, binoZ - 0.07], [binoX + 0.19, 1.31, binoZ + 0.07],
    [binoX + 0.19, 1.41, binoZ + 0.07], [binoX + 0.19, 1.41, binoZ - 0.07],
    [1, 0, 0], [0.55, 0.85, 1.0]
  );
  interactables.push({
    type: 'binoculars',
    ...toWorld(binoX, binoZ),
    y: roofY + 1.35,
    yaw: yaw - Math.PI * 0.35,
    label: 'SKYLINE BINOCULARS — VANTAGE POINT',
  });

  // A22 Interactive Prop 2: Rooftop Radio Tower Mast + Aviation Beacon at (-deckHX+0.85, -deckHZ+0.85)
  const towerX = -deckHX + 0.85;
  const towerZ = -deckHZ + 0.85;
  boxB.box(towerX, towerZ, 0.04, 0.45, 0.34, 0.34, 0, C.darkMetal);
  boxB.prism(towerX, towerZ, 0.45, 4.65, 0.09, 6, C.metal);
  boxB.box(towerX, towerZ, 2.85, 2.95, 0.65, 0.06, 0, C.metal);
  boxB.box(towerX, towerZ, 3.85, 3.94, 0.45, 0.05, 0, C.metal);
  glow.face(
    [towerX - 0.09, 4.68, towerZ - 0.09], [towerX + 0.09, 4.68, towerZ - 0.09],
    [towerX + 0.09, 4.68, towerZ + 0.09], [towerX - 0.09, 4.68, towerZ + 0.09],
    [0, 1, 0], [1.0, 0.18, 0.14]
  );
  interactables.push({
    type: 'radio_tower',
    ...toWorld(towerX, towerZ),
    y: roofY + 1.2,
    yaw,
    label: 'ROOFTOP RADIO RELAY',
  });

  // Return elevator/stairwell door on the +X face of the penthouse box (A21 single-quadrant UV)
  const doorFaceX = houseX + houseHX + 0.028;
  addSingleAtlasDoor(
    doorB,
    [doorFaceX, 0.04, -0.58], [doorFaceX, 0.04, 0.58],
    [doorFaceX, 2.24, 0.58], [doorFaceX, 2.24, -0.58],
    [1, 0, 0], [1, 1, 1], 'lobby', door ? (door.id || 0) : 0
  );
  // Illuminated green EXIT / ELEVATOR indicator above return door (>= 0.025 m clearance)
  glow.face(
    [doorFaceX + 0.026, 2.36, -0.45], [doorFaceX + 0.026, 2.36, 0.45],
    [doorFaceX + 0.026, 2.58, 0.45], [doorFaceX + 0.026, 2.58, -0.45],
    [1, 0, 0], [0.25, 0.96, 0.45]
  );

  // A22: All 6 roof colliders rotated into world space by building yaw; parapets marked noMantle: true
  const addRoofCol = (lx, lz, cy, hy, hx, hz, label, extra = null) => {
    const wp = toWorld(lx, lz);
    const col = { cx: wp.x, cz: wp.z, cy, hy, hx, hz, yaw, solid: true, label };
    if (extra) Object.assign(col, extra);
    colliders.push(col);
  };
  addRoofCol(0, 0, roofY - 0.105, 0.145, deckHX, deckHZ, 'roof_floor');
  addRoofCol(houseX, houseZ, roofY + houseH * 0.5, houseH * 0.5, houseHX, houseHZ, 'roof_house');
  addRoofCol(0, -deckHZ + parT, roofY + parH * 0.5, parH * 0.5, deckHX, parT, 'roof_parapet', { noMantle: true });
  addRoofCol(0, deckHZ - parT, roofY + parH * 0.5, parH * 0.5, deckHX, parT, 'roof_parapet', { noMantle: true });
  addRoofCol(-deckHX + parT, 0, roofY + parH * 0.5, parH * 0.5, parT, deckHZ, 'roof_parapet', { noMantle: true });
  addRoofCol(deckHX - parT, 0, roofY + parH * 0.5, parH * 0.5, parT, deckHZ, 'roof_parapet', { noMantle: true });

  const ownedMats = [];
  const pickMat = (shared, makeFallback) => {
    if (shared) return shared;
    const m = makeFallback();
    ownedMats.push(m);
    return m;
  };
  const addMesh = (B, mat, name) => {
    if (B.empty()) return;
    const m = new THREE.Mesh(B.geometry(), mat);
    m.name = name;
    m.castShadow = true;
    m.receiveShadow = true;
    group.add(m);
  };
  addMesh(slab, pickMat(mats && (mats.concrete || mats.floorTile), () => new THREE.MeshLambertMaterial({ color: 0x777b80 })), 'roof-deck');
  addMesh(boxB, pickMat(mats && (mats.interiorProps || mats.props || mats.wall), () => new THREE.MeshLambertMaterial({ color: 0x999ea4 })), 'roof-penthouse');
  addMesh(doorB, pickMat(mats && (mats.doorLobby || mats.doorShop), () => new THREE.MeshLambertMaterial({ color: 0x444850 })), 'roof-return-door');
  addMesh(glow, pickMat(mats && mats.glow, () => new THREE.MeshBasicMaterial({ vertexColors: true })), 'roof-glow');

  // Clear spawn point directly in front of the penthouse return door, facing the skyline (+X local)
  const spawnW = toWorld(houseX + houseHX + 1.05, 0);
  const exitW = toWorld(doorFaceX + 0.35, 0);
  const exitDoor = {
    x: exitW.x,
    y: roofY + 0.04,
    z: exitW.z,
    label: 'ROOF ACCESS — RETURN TO TOWER',
  };

  // Compute world-space AABB enclosing rotated deck corners + expose exact OBB
  const innerHX = Math.max(0.5, deckHX - 0.3);
  const innerHZ = Math.max(0.5, deckHZ - 0.3);
  const c0 = toWorld(-innerHX, -innerHZ), c1 = toWorld(innerHX, -innerHZ);
  const c2 = toWorld(innerHX, innerHZ), c3 = toWorld(-innerHX, innerHZ);
  const deckBounds = {
    minX: Math.min(c0.x, c1.x, c2.x, c3.x),
    maxX: Math.max(c0.x, c1.x, c2.x, c3.x),
    minZ: Math.min(c0.z, c1.z, c2.z, c3.z),
    maxZ: Math.max(c0.z, c1.z, c2.z, c3.z),
  };

  return {
    group,
    door,
    yaw,
    roofY: roofY + 0.04,
    deckBounds,
    deckObb: { cx: bx, cz: bz, hx: innerHX, hz: innerHZ, yaw, floorY: roofY + 0.04, minY: roofY + 0.35 },
    spawn: { x: spawnW.x, y: roofY + 0.06, z: spawnW.z, yaw: -Math.PI / 2 + yaw },
    exitDoor,
    interactables,
    colliders,
    dispose() {
      group.traverse((o) => {
        const m = /** @type {any} */ (o);
        if (m.isMesh && m.geometry) m.geometry.dispose();
      });
      for (let i = 0; i < ownedMats.length; i++) ownedMats[i].dispose();
      ownedMats.length = 0;
    },
  };
}

/**
 * Build the room behind a door.
 * @param {any} door a door from streetscape() (x, z, nx, nz, use, shop, building)
 * @param {any} mats open-world materials
 * @param {number} groundY
 * @param {{ floorIdx?: number, exteriorTexture?: any }} [opts]
 */
export function buildInterior(door, mats, groundY, opts = {}) {
  const b = door.building || { hx: 5, hz: 5, h: 12, x: door.x, z: door.z, kind: 'shop' };
  const rng = makeRng(((door.id || 1) * 2654435761) >>> 0);
  const floorIdx = (opts && typeof opts.floorIdx === 'number') ? opts.floorIdx : 0;

  let kind = door.use === 'shop' ? door.shop.type
    : door.use === 'station' ? 'station'
      : door.use === 'warehouse' ? 'warehouse'
        : door.use === 'barn' ? 'barn'
          : door.use === 'garage' ? 'garage'
            : door.use === 'home' && b.kind === 'house' ? 'home'
              : 'lobby';
  if (floorIdx === 1) kind = 'panoramic_office';

  const isWorldSpace = Boolean(opts && opts.worldSpace);
  const isPanoramic = !isWorldSpace && kind === 'panoramic_office';
  const isLarge = kind === 'warehouse' || kind === 'barn' || isPanoramic;
  const inset = isWorldSpace ? 0.14 : 0.4;
  const W = isWorldSpace
    ? Math.max(1.55, (b.hx || 4.5) - inset)
    : kind === 'garage'
      ? Math.max(3.2, Math.min(4.6, (b.hx || 3.2) + 0.8))
      : isPanoramic
        ? Math.max(5.6, Math.min(7.8, (b.hx || 6.5) - 0.2))
        : Math.max(3.4, Math.min(isLarge ? 8.5 : 7.5, (b.hx || 5) - 0.4));
  const D = isWorldSpace
    ? Math.max(2.0, (b.hz || 4.5) - inset)
    : kind === 'garage'
      ? Math.max(3.8, Math.min(5.6, (b.hz || 3.8) + 0.6))
      : isPanoramic
        ? Math.max(5.2, Math.min(7.2, (b.hz || 6.2) - 0.2))
        : Math.max(3.4, Math.min(isLarge ? 7.8 : 7.0, (b.hz || 5) - 0.4));
  const H = isWorldSpace
    ? Math.max(2.55, Math.min(isLarge ? 3.9 : 3.2, (b.h || 3.2) - 0.14))
    : (isLarge ? 4.0 : kind === 'lobby' || kind === 'station' ? 3.5 : 3.0);
  const floorY = isWorldSpace ? groundY : (groundY - POCKET_DEPTH + (isPanoramic ? 24 : 0));
  const group = new THREE.Group();
  group.name = isWorldSpace ? ('seamless-interior-' + kind) : (isPanoramic ? 'interior-panoramic-office' : 'interior');

  // local frame: the door in the +Z wall facing out (+Z), x across the room
  const yaw = Math.atan2(door.nx, door.nz); // turns local +Z onto the door's outward normal
  const ox = isWorldSpace && b.x != null ? b.x : (door.x - door.nx * D);
  const oz = isWorldSpace && b.z != null ? b.z : (door.z - door.nz * D);
  group.position.set(ox, floorY, oz);
  group.rotation.y = yaw;
  const cs = Math.cos(yaw), sn = Math.sin(yaw);
  const toWorld = (x, z) => ({ x: ox + x * cs + z * sn, z: oz - x * sn + z * cs });

  const floor = new Bucket(), walls = new Bucket(), stuff = new Bucket(), glow = new Bucket(), win = new Bucket(), dr = new Bucket();
  const colliders = [];
  const placedAABBs = []; // PROP-65: Local-space furniture AABB tracker guaranteeing 0 overlaps

  const solid = (x, z, hx, hz, h, label = 'furniture') => {
    const p = toWorld(x, z);
    colliders.push({ cx: p.x, cz: p.z, cy: floorY + h / 2, hy: h / 2, hx, hz, yaw, solid: true, label });
    if (label !== 'wall') placedAABBs.push({ x, z, hx, hz, label });
  };
  const canPlace = (x, z, hx, hz, pad = 0.04) => {
    if (x - hx < -W + 0.04 || x + hx > W - 0.04 || z - hz < -D + 0.04 || z + hz > D - 0.04) return false;
    // Keep spawn & doorway corridor clear (x=0, z=D-1.1)
    if (Math.abs(x) < hx + 0.72 && Math.abs(z - (D - 1.05)) < hz + 0.85) return false;
    for (let i = 0; i < placedAABBs.length; i++) {
      const a = placedAABBs[i];
      if (Math.abs(x - a.x) < hx + a.hx + pad && Math.abs(z - a.z) < hz + a.hz + pad) return false;
    }
    return true;
  };
  const box = (x, z, y0, y1, hx, hz, col, block = true, label = 'furniture') => {
    if (block && !canPlace(x, z, hx, hz, 0.02)) return false;
    stuff.box(x, z, y0, y1, hx, hz, 0, col);
    if (block) solid(x, z, hx, hz, y1, label);
    return true;
  };

  // PROP-65: Real floor surface material (never 'tarmac')
  const fm = (kind === 'home' || kind === 'barn' || kind === 'cafe' || kind === 'books') ? 'wood'
    : (kind === 'lobby' || kind === 'bar' || kind === 'video' || kind === 'panoramic_office') ? 'carpet'
      : (kind === 'warehouse' || kind === 'garage' || kind === 'station') ? 'concrete'
        : 'tile';

  // Baked corner AO on floor (center brighter, perimeter darkened)
  const fCenter = isPanoramic ? [0.76, 0.78, 0.82] : [0.78, 0.76, 0.72];
  const fEdge = isPanoramic ? [0.54, 0.56, 0.60] : [0.58, 0.56, 0.53];
  const vc = floor.v(0, 0, 0, W / 3, D / 3, fCenter);
  const v00 = floor.v(-W, 0, -D, 0, 0, fEdge);
  const v10 = floor.v(W, 0, -D, W / 1.5, 0, fEdge);
  const v11 = floor.v(W, 0, D, W / 1.5, D / 1.5, fEdge);
  const v01 = floor.v(-W, 0, D, 0, D / 1.5, fEdge);
  floor.tri(vc, v00, v10, 0, 1, 0);
  floor.tri(vc, v10, v11, 0, 1, 0);
  floor.tri(vc, v11, v01, 0, 1, 0);
  floor.tri(vc, v01, v00, 0, 1, 0);

  // Solid floor collider so physics & cameras always have a verified floor plane
  colliders.push({ cx: ox, cz: oz, cy: floorY - 0.15, hy: 0.15, hx: W + 0.3, hz: D + 0.3, yaw, solid: true, label: 'floor' });

  // PROP-088: Matte non-emissive ceiling in walls bucket (eliminates washed-out full-plane glow!)
  const ceilCol = (WALL_TINT[kind] || WALL_TINT.home).map((c) => c * 0.62);
  walls.face([-W, H, -D], [W, H, -D], [W, H, D], [-W, H, D], [0, -1, 0], ceilCol);

  // Baked floor-wall junction AO on all 4 walls (0..0.85 m darkened by 0.72 -> 1.0)
  const tint = (WALL_TINT[kind] || WALL_TINT.home).map((c) => c * 0.88);
  const tintAo = tint.map((c) => c * 0.72);
  const wall = (a, b2, n) => {
    const len = hypot2(b2[0] - a[0], b2[1] - a[1]);
    const uMax = len / 2.4, vMid = 0.85 / 2.4, vTop = H / 2.4;
    const p0 = walls.v(a[0], 0, a[1], 0, 0, tintAo);
    const p1 = walls.v(b2[0], 0, b2[1], uMax, 0, tintAo);
    const m1 = walls.v(b2[0], 0.85, b2[1], uMax, vMid, tint);
    const m0 = walls.v(a[0], 0.85, a[1], 0, vMid, tint);
    const t1 = walls.v(b2[0], H, b2[1], uMax, vTop, tint);
    const t0 = walls.v(a[0], H, a[1], 0, vTop, tint);
    walls.quad(p0, p1, m1, m0, n[0], n[1], n[2]);
    walls.quad(m0, m1, t1, t0, n[0], n[1], n[2]);
  };
  if (!(opts && opts.skipShell)) {
    wall([-W, -D], [W, -D], [0, 0, 1]);
    if (!isWorldSpace) wall([-W, D], [W, D], [0, 0, -1]);
    wall([-W, -D], [-W, D], [1, 0, 0]);
    wall([W, -D], [W, D], [-1, 0, 0]);
  }
  if (!isWorldSpace) {
    for (const [x, z, hx, hz] of [[0, -D - 0.2, W, 0.2], [0, D + 0.2, W, 0.2], [-W - 0.2, 0, 0.2, D], [W + 0.2, 0, 0.2, D]]) {
      solid(x, z, hx, hz, H, 'wall');
    }
  }

  // PROP-088: Discrete ceiling/lamp fixture meshes (warm pendants in intimate venues, fluorescent troffers in shops/offices)
  const isWarmIntimate = kind === 'bar' || kind === 'cafe' || kind === 'home' || kind === 'diner';
  for (let x = -W + 2.0; x <= W - 1.8; x += 3.8) {
    for (let z = -D + 2.0; z <= D - 1.8; z += 3.8) {
      if (isWarmIntimate) {
        // Hanging pendant rod + metal shade + warm bulb diffuser
        stuff.prism(x, z, H - 0.42, H, 0.025, 6, C.darkMetal);
        stuff.prism(x, z, H - 0.52, H - 0.40, 0.24, 8, kind === 'bar' ? C.brass : C.darkMetal);
        glow.face(
          [x - 0.14, H - 0.542, z - 0.14], [x + 0.14, H - 0.542, z - 0.14],
          [x + 0.14, H - 0.542, z + 0.14], [x - 0.14, H - 0.542, z + 0.14],
          [0, -1, 0], [1.0, 0.88, 0.65]
        );
      } else {
        // Crisp recessed fluorescent fixture housing + slim glowing diffuser tube
        stuff.box(x, z, H - 0.07, H, 0.58, 0.22, 0, C.metal);
        glow.face(
          [x - 0.48, H - 0.094, z - 0.12], [x + 0.48, H - 0.094, z - 0.12],
          [x + 0.48, H - 0.094, z + 0.12], [x - 0.48, H - 0.094, z + 0.12],
          [0, -1, 0], [0.98, 0.98, 0.92]
        );
      }
    }
  }

  // PROP-085: Exterior windows (skipped in worldSpace mode where real carved glass windows show the live street)
  if (!isWorldSpace) {
    if (isPanoramic) {
      win.face([-W + 0.35, 0.65, D - 0.032], [W - 0.35, 0.65, D - 0.032], [W - 0.35, H - 0.35, D - 0.032], [-W + 0.35, H - 0.35, D - 0.032], [0, 0, -1], [1, 1, 1]);
      win.face([-W + 0.032, 0.65, -D + 0.35], [-W + 0.032, 0.65, D - 0.35], [-W + 0.032, H - 0.35, D - 0.35], [-W + 0.032, H - 0.35, -D + 0.35], [1, 0, 0], [1, 1, 1]);
      win.face([W - 0.032, 0.65, D - 0.35], [W - 0.032, 0.65, -D + 0.35], [W - 0.032, H - 0.35, -D + 0.35], [W - 0.032, H - 0.35, D - 0.35], [-1, 0, 0], [1, 1, 1]);
    } else if (kind !== 'home' && kind !== 'warehouse' && kind !== 'barn' && kind !== 'garage') {
      for (const sg of [-1, 1]) {
        const x0 = sg * 1.35, x1 = sg * (W - 0.35);
        if (Math.abs(x1) - Math.abs(x0) > 0.75) {
          const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
          win.face([xa, 0.6, D - 0.026], [xb, 0.6, D - 0.026], [xb, 2.6, D - 0.026], [xa, 2.6, D - 0.026], [0, 0, -1], [1, 1, 1]);
        }
      }
    } else if (kind === 'home') {
      for (const sg of [-1, 1]) {
        const x0 = sg * 1.6, x1 = sg * Math.min(3.0, W - 0.4);
        if (Math.abs(x1) - Math.abs(x0) > 0.6) {
          const xa = Math.min(x0, x1), xb = Math.max(x0, x1);
          win.face([xa, 1.0, D - 0.026], [xb, 1.0, D - 0.026], [xb, 2.2, D - 0.026], [xa, 2.2, D - 0.026], [0, 0, -1], [1, 1, 1]);
        }
      }
    }
  }

  // Exit door + doormat (A21 single-quadrant UV; in worldSpace mode the physical hinged door is animated by seamless_interiors.js)
  if (!isPanoramic) {
    const dw = kind === 'home' ? 0.5 : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? 1.1 : 0.9;
    const dh = kind === 'home' ? 2.1 : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? 2.6 : 2.5;
    if (!isWorldSpace) {
      addSingleAtlasDoor(dr, [dw, 0, D - 0.032], [-dw, 0, D - 0.032], [-dw, dh, D - 0.032], [dw, dh, D - 0.032], [0, 0, -1], [1, 1, 1], kind, door.id || 0);
    }
    stuff.box(0, D - 0.45, 0.022, 0.036, Math.min(W - 0.2, dw + 0.25), 0.36, 0, [0.3, 0.26, 0.22]); // doormat (>= 22 mm floor clearance)
  }

  let keeper = null;
  let shopCounterPos = null;
  const patrons = []; // PROP-086: Seated (real sit=1 pose) & browsing (waypoint patrol) NPCs
  const elevators = []; // PROP-082: Multi-floor tower elevators (Lobby <-> Panoramic Office <-> Rooftop)
  const interactables = []; // PROP-090: Jukeboxes, vending machines, indoor resting benches

  // Helper to register a browsing patron with 2-3 validated collision-free waypoints
  const addBrowsingPatron = (localSpots, seedOffset) => {
    const valid = [];
    for (let i = 0; i < localSpots.length; i++) {
      const [px, pz, pyaw] = localSpots[i];
      if (canPlace(px, pz, 0.34, 0.34, 0.06)) {
        valid.push({ ...toWorld(px, pz), yaw: (pyaw || 0) + yaw });
      }
    }
    if (!valid.length) return false;
    patrons.push({
      x: valid[0].x,
      z: valid[0].z,
      yaw: valid[0].yaw,
      look: (door.id || 1) * 5 + patrons.length * 3 + seedOffset,
      seated: false,
      waypoints: valid,
    });
    return true;
  };

  const goods = GOODS[kind];
  const shelfRow = (x, z, hx, hz, h, alongX) => {
    if (!canPlace(x, z, hx + 0.12, hz + 0.12, 0.04)) return false;
    stuff.box(x, z, 0, h, hx, hz, 0, C.darkMetal);
    solid(x, z, hx + 0.12, hz + 0.12, h);
    if (!goods) return true;
    for (let lv = 0.35; lv < h - 0.2; lv += 0.45) {
      const n = Math.floor((alongX ? hx : hz) * 2 / 0.22);
      for (let k = 0; k < n; k++) {
        if (rng() < 0.12) continue;
        const t = -1 + (k + 0.5) / n * 2, col = goods[Math.floor(rng() * goods.length)], ih = 0.14 + rng() * 0.16;
        for (const sd of [-1, 1]) {
          const px = alongX ? x + t * hx * 0.95 : x + sd * (hx + 0.06), pz = alongX ? z + sd * (hz + 0.06) : z + t * hz * 0.95;
          stuff.box(px, pz, lv, lv + ih, alongX ? 0.08 : 0.05, alongX ? 0.05 : 0.08, 0, col);
        }
      }
      stuff.box(x, z, lv - 0.03, lv, hx + 0.12, hz + 0.12, 0, C.metal);
    }
    return true;
  };
  const chair = (x, z, col, face) => {
    if (!canPlace(x, z, 0.22, 0.22, 0.04)) return false;
    stuff.box(x, z, 0, 0.45, 0.2, 0.2, 0, C.darkWood);
    stuff.box(x, z, 0.42, 0.48, 0.22, 0.22, 0, col);
    stuff.box(x + Math.sin(face) * 0.2, z + Math.cos(face) * 0.2, 0.48, 0.95, Math.abs(Math.cos(face)) * 0.22 + 0.03, Math.abs(Math.sin(face)) * 0.22 + 0.03, 0, col);
    solid(x, z, 0.22, 0.22, 0.9);
    return true;
  };
  const table = (x, z, r, top) => {
    if (!canPlace(x, z, r * 0.8, r * 0.8, 0.04)) return false;
    stuff.prism(x, z, 0, 0.72, 0.06, 6, C.darkMetal);
    stuff.prism(x, z, 0.72, 0.76, r, 8, top || C.white);
    solid(x, z, r * 0.8, r * 0.8, 0.76);
    return true;
  };

  // =========================================================================
  // PROP-084: 8+ Genuinely Distinct Modular Interior Layouts
  // =========================================================================
  if (kind === 'pharmacy') {
    // LAYOUT 1 — PHARMACY: Partitioned rear dispensary counter + glowing green cross + 2 narrow gondola aisles + waiting bench
    const dispZ = -D + 1.55;
    box(0, dispZ, 0, 1.02, Math.max(1.2, W - 1.1), 0.42, C.white);
    // Privacy wing partition separating the prescription bay
    box(-W + 1.15, dispZ + 0.65, 0, 2.25, 0.08, 0.55, C.teal, true, 'partition');
    // Rear medicine cabinet wall + glowing green pharmacy cross
    box(0, -D + 0.34, 0, 2.2, W - 0.5, 0.28, C.white);
    glow.face([-0.14, 1.75, -D + 0.655], [0.14, 1.75, -D + 0.655], [0.14, 2.55, -D + 0.655], [-0.14, 2.55, -D + 0.655], [0, 0, 1], [0.22, 0.95, 0.46]);
    glow.face([-0.40, 2.02, -D + 0.682], [0.40, 2.02, -D + 0.682], [0.40, 2.28, -D + 0.682], [-0.40, 2.28, -D + 0.682], [0, 0, 1], [0.22, 0.95, 0.46]);
    keeper = { x: 0.2, z: dispZ - 0.82, yaw: Math.PI, look: (door.id || 1) * 3 + 1 };
    // Twin narrow OTC gondolas
    const shz = Math.max(0.65, Math.min(D * 0.34, D - 2.4));
    shelfRow(-W * 0.38, 0.25, 0.24, shz, 1.65, false);
    shelfRow(W * 0.38, 0.25, 0.24, shz, 1.65, false);
    // Waiting bench near front right window
    if (box(W - 0.55, D - 1.7, 0, 0.48, 0.30, 0.90, C.teal)) {
      interactables.push({ type: 'bench', ...toWorld(W - 0.55, D - 1.7), yaw: Math.PI / 2 + yaw, label: 'WAITING BENCH' });
      patrons.push({ ...toWorld(W - 0.55, D - 1.95), yaw: Math.PI / 2 + yaw, look: (door.id || 1) * 7 + 4, seated: true });
    }
    addBrowsingPatron([[0.0, dispZ + 1.15, 0], [0.0, 0.3, Math.PI / 2], [-W * 0.38 + 0.75, 0.3, -Math.PI / 2]], 2);
  } else if (kind === 'grocery' || kind === 'station') {
    // LAYOUT 2 — CONVENIENCE STORE / MARKET: Front checkout + glass beverage coolers + produce island + parallel aisles
    const cx = -W + 1.15, cz = Math.max(-D + 1.8, D - 2.0);
    if (box(cx, cz, 0, 1.0, Math.min(0.85, W * 0.28), 0.42, kind === 'station' ? C.red : C.counter)) {
      stuff.box(cx, cz, 1.0, 1.25, 0.25, 0.2, 0, C.darkMetal);
      glow.face([cx - 0.18, 1.12, cz + 0.222], [cx + 0.18, 1.12, cz + 0.222], [cx + 0.18, 1.22, cz + 0.222], [cx - 0.18, 1.22, cz + 0.222], [0, 0, 1], [0.4, 1, 0.5]);
      keeper = { x: cx - 0.1, z: cz - 0.85, yaw: Math.PI, look: (door.id || 1) * 3 + 1 };
      shopCounterPos = { x: cx, z: Math.min(D - 0.85, cz + 0.78) };
    }
    shelfRow(0, -D + 0.48, Math.max(0.8, W - 1.1), 0.28, 2.1, true);
    const rows = Math.max(1, Math.floor((2 * W - 3.6) / 2.3));
    for (let r = 0; r < rows; r++) {
      const x = -W + 3.1 + r * 2.3;
      if (x > W - 1.45) break;
      const shz = Math.max(0.65, Math.min(D * 0.42, D - 2.0));
      shelfRow(x, -0.5, 0.28, shz, 1.75, false);
    }
    // Chilled glass-front drink coolers along +X wall
    for (let z = -D + 1.6; z < D - 2.2; z += 1.35) {
      if (box(W - 0.48, z, 0, 2.0, 0.40, 0.56, C.white)) {
        glow.face([W - 0.902, 0.2, z - 0.52], [W - 0.902, 0.2, z + 0.52], [W - 0.902, 1.85, z + 0.52], [W - 0.902, 1.85, z - 0.52], [-1, 0, 0], [0.7, 0.9, 1]);
      }
    }
    if (kind === 'station') {
      if (canPlace(-W + 0.65, -D + 2.2, 0.4, 1.1, 0.05)) {
        for (let t = 0; t < 3; t++) stuff.prism(-W + 0.65, -D + 1.35 + t * 0.85, 0, 0.72, 0.32, 8, C.black);
        solid(-W + 0.65, -D + 2.2, 0.4, 1.1, 0.75);
      }
    } else {
      // Produce wooden crate island near front-right
      box(W - 1.7, D - 1.9, 0, 0.82, 0.52, 0.42, C.crate);
    }
    addBrowsingPatron([[W - 1.45, -0.4, -Math.PI / 2], [W - 1.45, -D + 1.7, 0], [0.6, -D + 1.5, 0]], 2);
    addBrowsingPatron([[-0.2, 0.4, Math.PI / 2], [0.9, -0.8, 0], [-0.4, D - 2.3, Math.PI]], 5);
  } else if (goods) {
    // Hardware / Books / Video specialty shop layout: L-counter + radial reading/display island + perimeter shelves
    const cx = -W + 1.2, cz = -D + 1.6;
    if (box(cx, cz, 0, 1.0, Math.min(1.0, W * 0.32), 0.42, C.counter)) {
      stuff.box(cx, cz, 1.0, 1.24, 0.24, 0.20, 0, C.darkMetal);
      keeper = { x: cx, z: cz - 0.82, yaw: Math.PI, look: (door.id || 1) * 3 + 1 };
      shopCounterPos = { x: cx, z: Math.min(D - 0.85, cz + 0.78) };
    }
    shelfRow(0, -D + 0.45, Math.max(0.8, W - 1.0), 0.26, 2.05, true);
    shelfRow(-W + 0.42, 0.6, 0.24, Math.max(0.8, D - 2.2), 1.95, false);
    shelfRow(W - 0.42, 0.0, 0.24, Math.max(0.8, D - 1.8), 1.95, false);
    // Center display table / browsing island
    box(0.35, 0.2, 0, 0.85, Math.min(0.95, W * 0.28), Math.min(1.1, D * 0.28), kind === 'books' ? C.darkWood : C.metal);
    addBrowsingPatron([[W - 1.35, 0.2, -Math.PI / 2], [0.4, -D + 1.4, 0], [-0.9, 0.8, Math.PI / 2]], 3);
  } else if (kind === 'diner') {
    // LAYOUT 3 — DINER: Classic rear chrome counter + stools, vinyl booth benches along window wall, glowing menu + jukebox
    const cz = -D + 1.85;
    const counterHW = Math.max(1.2, W - 1.2);
    if (canPlace(0, cz, counterHW, 0.46, 0.04)) {
      stuff.box(0, cz, 0, 1.05, counterHW - 0.08, 0.4, 0, C.cream);
      stuff.box(0, cz, 1.05, 1.1, counterHW, 0.46, 0, C.red);
      solid(0, cz, counterHW, 0.46, 1.1);
    }
    for (let x = -W + 1.7; x < W - 1.4; x += 1.05) {
      if (canPlace(x, cz + 0.92, 0.20, 0.20, 0.04)) {
        stuff.prism(x, cz + 0.92, 0, 0.68, 0.05, 5, C.metal);
        stuff.prism(x, cz + 0.92, 0.68, 0.76, 0.20, 8, C.vinyl);
        solid(x, cz + 0.92, 0.20, 0.20, 0.76);
      }
    }
    box(0, -D + 0.32, 0, 1.25, W - 0.45, 0.28, C.darkWood);
    glow.face([-1.2, 1.45, -D + 0.625], [1.2, 1.45, -D + 0.625], [1.2, 2.25, -D + 0.625], [-1.2, 2.25, -D + 0.625], [0, 0, 1], [1.0, 0.92, 0.72]);
    keeper = { x: Math.max(-W + 1.2, Math.min(W - 1.2, rng() * 1.6 - 0.8)), z: cz - 0.85, yaw: Math.PI, look: (door.id || 1) * 3 + 1 };

    // Corner glowing jukebox (interactive!)
    if (box(-W + 0.55, D - 1.55, 0, 1.48, 0.36, 0.34, C.red)) {
      glow.face([-W + 0.92, 0.45, D - 1.78], [-W + 0.92, 0.45, D - 1.32], [-W + 0.92, 1.32, D - 1.32], [-W + 0.92, 1.32, D - 1.78], [1, 0, 0], [1.0, 0.65, 0.22]);
      interactables.push({ type: 'jukebox', ...toWorld(-W + 0.55, D - 1.55), yaw: yaw, label: 'DINER JUKEBOX' });
    }
    // Diner tables with seated patrons (real sit=1 pose at y=floorY)
    for (let x = -W + 1.55; x < W - 1.2; x += 2.6) {
      for (let z = cz + 2.35; z < D - 1.55; z += 2.25) {
        if (Math.abs(x) < 1.25 && z > D - 2.9) continue;
        if (table(x, z, 0.44, C.white)) {
          const c1 = chair(x - 0.72, z, C.vinyl, -Math.PI / 2);
          chair(x + 0.72, z, C.vinyl, Math.PI / 2);
          if (c1 && patrons.length < 3) {
            patrons.push({ ...toWorld(x - 0.72, z), yaw: -Math.PI / 2 + yaw, look: (door.id || 1) * 7 + patrons.length + 3, seated: true });
          }
        }
      }
    }
    addBrowsingPatron([[0.8, cz + 1.55, 0], [-0.8, cz + 1.55, 0], [0.2, D - 2.0, Math.PI]], 8);
  } else if (kind === 'cafe') {
    // LAYOUT 4 — CAFE: L-shaped espresso bar + curved pastry vitrine + window bistro tables + chalkboard menu
    const barX = -W + 1.5, barZ = -D + 1.7;
    if (box(barX, barZ, 0, 1.05, Math.min(1.3, W * 0.40), 0.44, C.darkWood)) {
      // Espresso machine + pastry glass display case
      stuff.box(barX - 0.45, barZ, 1.05, 1.48, 0.28, 0.26, 0, C.metal);
      stuff.box(barX + 0.55, barZ, 1.05, 1.38, 0.42, 0.30, 0, C.glass);
      keeper = { x: barX, z: barZ - 0.85, yaw: Math.PI, look: (door.id || 1) * 3 + 2 };
    }
    // L-wing return counter
    box(-W + 0.48, barZ + 1.25, 0, 1.02, 0.36, 0.85, C.darkWood);
    // Warm chalkboard menu on back wall
    box(barX, -D + 0.22, 1.35, 2.25, 1.15, 0.06, C.black, false);
    glow.face([barX - 0.9, 1.5, -D + 0.29], [barX + 0.9, 1.5, -D + 0.29], [barX + 0.9, 2.1, -D + 0.29], [barX - 0.9, 2.1, -D + 0.29], [0, 0, 1], [0.95, 0.82, 0.55]);
    // Window-side bistro tables along +X side
    for (let z = -D + 1.6; z < D - 1.5; z += 2.1) {
      if (table(W - 1.35, z, 0.40, C.counter)) {
        const c1 = chair(W - 2.05, z, C.darkWood, -Math.PI / 2);
        chair(W - 0.65, z, C.darkWood, Math.PI / 2);
        if (c1 && patrons.length < 3) {
          patrons.push({ ...toWorld(W - 2.05, z), yaw: -Math.PI / 2 + yaw, look: (door.id || 1) * 9 + patrons.length + 1, seated: true });
        }
      }
    }
    addBrowsingPatron([[0.2, barZ + 1.25, 0], [0.6, 0.4, -Math.PI / 2], [-0.4, D - 2.2, Math.PI]], 4);
  } else if (kind === 'bar') {
    // LAYOUT 5 — BAR / LOUNGE: Dark wood bar + backlit bottles, green-felt pool table, corner stage & interactive jukebox
    const cz = -D + 1.75;
    const counterHW = Math.max(1.2, W - 1.3);
    if (canPlace(0, cz, counterHW, 0.46, 0.04)) {
      stuff.box(0, cz, 0, 1.05, counterHW - 0.08, 0.4, 0, C.darkWood);
      stuff.box(0, cz, 1.05, 1.12, counterHW, 0.46, 0, C.counter);
      solid(0, cz, counterHW, 0.46, 1.12);
    }
    box(0, -D + 0.30, 0, 2.2, W - 0.5, 0.26, C.darkWood);
    for (let x = -W + 0.9; x < W - 0.7; x += 0.28) {
      stuff.prism(x, -D + 0.35, 1.25, 1.56 + rng() * 0.14, 0.045, 5, [0.22 + rng() * 0.45, 0.38 + rng() * 0.35, 0.20]);
    }
    glow.face([-W + 0.8, 1.22, -D + 0.58], [W - 0.8, 1.22, -D + 0.58], [W - 0.8, 1.32, -D + 0.58], [-W + 0.8, 1.32, -D + 0.58], [0, 0, 1], [0.95, 0.55, 0.22]);
    keeper = { x: 0.1, z: cz - 0.85, yaw: Math.PI, look: (door.id || 1) * 3 + 1 };

    // Green-felt pool table in main lounge area
    if (canPlace(0.65, 0.65, 0.68, 1.12, 0.08)) {
      stuff.box(0.65, 0.65, 0, 0.78, 0.62, 1.06, 0, C.darkWood);
      stuff.box(0.65, 0.65, 0.78, 0.84, 0.54, 0.98, 0, C.felt);
      solid(0.65, 0.65, 0.66, 1.10, 0.84);
    }
    // Corner neon jukebox (interactive!)
    if (box(-W + 0.55, 0.85, 0, 1.52, 0.38, 0.38, C.darkWood)) {
      glow.face([-W + 0.95, 0.45, 0.60], [-W + 0.95, 0.45, 1.10], [-W + 0.95, 1.38, 1.10], [-W + 0.95, 1.38, 0.60], [1, 0, 0], [0.95, 0.25, 0.55]);
      interactables.push({ type: 'jukebox', ...toWorld(-W + 0.55, 0.85), yaw: yaw, label: 'BAR JUKEBOX' });
    }
    // Corner booth table + seated patron
    if (table(-W + 1.35, D - 1.85, 0.42, C.darkWood)) {
      const c1 = chair(-W + 0.65, D - 1.85, C.vinyl, -Math.PI / 2);
      if (c1) patrons.push({ ...toWorld(-W + 0.65, D - 1.85), yaw: -Math.PI / 2 + yaw, look: (door.id || 1) * 7 + 5, seated: true });
    }
    addBrowsingPatron([[-0.4, cz + 1.15, 0], [1.65, 0.6, Math.PI / 2], [0.2, cz + 1.45, 0]], 6);
  } else if (kind === 'barber') {
    // LAYOUT 6 — BARBERSHOP / SALON: Chrome styling chairs + vanity mirrors, rear wash basin, waiting bench + barber pole
    for (let z = -D + 1.5, k = 0; z < D - 2.0; z += 1.9, k++) {
      if (canPlace(-W + 1.2, z, 0.35, 0.35, 0.05)) {
        stuff.prism(-W + 1.2, z, 0, 0.5, 0.25, 6, C.metal);
        stuff.box(-W + 1.2, z, 0.5, 0.62, 0.32, 0.32, 0, C.vinyl);
        stuff.box(-W + 1.2 - 0.3, z, 0.62, 1.3, 0.06, 0.3, 0, C.vinyl);
        solid(-W + 1.2, z, 0.35, 0.35, 1.3);
        glow.face([-W + 0.025, 1.1, z - 0.6], [-W + 0.025, 1.1, z + 0.6], [-W + 0.025, 2.0, z + 0.6], [-W + 0.025, 2.0, z - 0.6], [1, 0, 0], [0.75, 0.82, 0.86]);
        stuff.box(-W + 0.3, z, 0.9, 1.0, 0.25, 0.6, 0, C.white);
        if (k === 0) keeper = { x: -W + 2.05, z: z + 0.55, yaw: -Math.PI / 2, look: (door.id || 1) * 3 + 1 };
      }
    }
    // Rear wash basin counter
    box(0.4, -D + 0.45, 0, 0.92, 0.95, 0.36, C.white);
    // Waiting chairs along +X wall + seated customer
    let barberSeated = false;
    for (let z = -D + 1.4; z < D - 2.0; z += 1.0) {
      if (chair(W - 0.52, z, C.blue, Math.PI / 2) && !barberSeated) {
        barberSeated = true;
        patrons.push({ ...toWorld(W - 0.52, z), yaw: Math.PI / 2 + yaw, look: (door.id || 1) * 5 + 3, seated: true });
        interactables.push({ type: 'bench', ...toWorld(W - 0.52, z + 1.0), yaw: Math.PI / 2 + yaw, label: 'WAITING CHAIR' });
      }
    }
    // Red/white/blue barber pole accent inside front corner
    if (canPlace(-W + 0.42, D - 0.55, 0.18, 0.18, 0.04)) {
      stuff.prism(-W + 0.42, D - 0.55, 0.4, 2.0, 0.12, 8, C.red);
      glow.face([-W + 0.56, 0.8, D - 0.62], [-W + 0.56, 0.8, D - 0.48], [-W + 0.56, 1.6, D - 0.48], [-W + 0.56, 1.6, D - 0.62], [1, 0, 0], [0.95, 0.95, 1.0]);
    }
  } else if (kind === 'laundry') {
    // LAYOUT 7 — LAUNDROMAT: Dual-bank washers & stacked dryers, central folding counter, detergent vending machine + waiting chairs
    for (let z = -D + 0.95; z < D - 1.5; z += 0.96) for (const sd of [-1, 1]) {
      const x = sd * (W - 0.46);
      if (box(x, z, 0, 0.9, 0.40, 0.40, C.white)) {
        glow.face([x - sd * 0.422, 0.25, z - 0.18], [x - sd * 0.422, 0.25, z + 0.18], [x - sd * 0.422, 0.6, z + 0.18], [x - sd * 0.422, 0.6, z - 0.18], [-sd, 0, 0], [0.55, 0.68, 0.86]);
        if (sd > 0) stuff.box(x, z, 0.9, 1.8, 0.40, 0.40, 0, C.cream);
      }
    }
    // Back-wall detergent & coin vending machine (interactive!)
    if (box(0, -D + 0.45, 0, 1.85, 0.55, 0.36, C.blue)) {
      glow.face([-0.35, 0.85, -D + 0.83], [0.35, 0.85, -D + 0.83], [0.35, 1.55, -D + 0.83], [-0.35, 1.55, -D + 0.83], [0, 0, 1], [0.85, 0.95, 1.0]);
      interactables.push({ type: 'vending', ...toWorld(0, -D + 0.45), yaw: Math.PI + yaw, label: 'COIN & SOAP MACHINE' });
    }
    const foldHZ = Math.max(0.65, Math.min(D * 0.32, D - 2.4));
    box(0, -0.45, 0, 0.9, Math.min(0.55, Math.max(0.35, W - 1.8)), foldHZ, C.darkWood);
    keeper = null;
    if (W > 3.6) {
      let laundrySeated = false;
      for (let z = D - 2.3; z > D - 3.7; z -= 0.78) {
        if (chair(0, z, C.blue, 0) && !laundrySeated) {
          laundrySeated = true;
          patrons.push({ ...toWorld(0, z), yaw: yaw, look: (door.id || 1) * 5 + 9, seated: true });
        }
      }
    }
    addBrowsingPatron([[-W + 1.25, -0.4, -Math.PI / 2], [W - 1.25, -0.4, Math.PI / 2], [0, -D + 1.35, 0]], 7);
  } else if (kind === 'home') {
    // LAYOUT 8 — RESIDENTIAL APARTMENT: Living room + kitchen + partitioned bedroom nook
    const rug = [0.55, 0.22, 0.2], sx = W - 0.6;
    stuff.box(W * 0.42, 0.1, 0.02, 0.032, Math.min(1.2, W * 0.35), 1.1, 0, rug);
    if (canPlace(sx, 0.2, 0.48, 1.15, 0.04)) {
      stuff.box(sx, 0.2, 0, 0.45, 0.45, 1.05, 0, C.sofa);
      stuff.box(W - 0.16, 0.2, 0.45, 0.95, 0.12, 1.05, 0, C.sofa);
      for (const sg of [-1, 1]) stuff.box(sx, 0.2 + sg * 1.1, 0, 0.65, 0.46, 0.14, 0, C.sofa);
      solid(sx, 0.2, 0.48, 1.18, 0.95);
      interactables.push({ type: 'bench', ...toWorld(sx, 0.2), yaw: Math.PI / 2 + yaw, label: 'SOFA' });
    }
    box(W - 1.75, 0.2, 0, 0.42, 0.32, 0.56, C.darkWood);
    const tx = Math.max(-W + 0.55, W - 3.3);
    if (canPlace(tx, 0.2, 0.30, 0.68, 0.04)) {
      stuff.box(tx, 0.2, 0, 0.6, 0.25, 0.68, 0, C.darkWood);
      stuff.box(tx, 0.2, 0.6, 1.15, 0.28, 0.45, 0, C.black);
      solid(tx, 0.2, 0.30, 0.68, 1.15);
      glow.face([tx + 0.31, 0.66, 0.58], [tx + 0.31, 0.66, -0.18], [tx + 0.31, 1.08, -0.18], [tx + 0.31, 1.08, 0.58], [1, 0, 0], [0.45, 0.6, 0.75]);
    }
    const kw = Math.min(2.2, W - 1.1);
    if (canPlace(-W + 0.4 + kw, -D + 0.38, kw, 0.34, 0.04)) {
      stuff.box(-W + 0.4 + kw, -D + 0.38, 0, 0.9, kw, 0.32, 0, C.white);
      stuff.box(-W + 0.4 + kw, -D + 0.38, 0.9, 0.95, kw, 0.34, 0, C.darkMetal);
      solid(-W + 0.4 + kw, -D + 0.38, kw, 0.34, 0.95);
    }
    box(-W + 0.45, -D + 1.45, 0, 1.9, 0.38, 0.34, C.white); // fridge
    if (box(-W + 0.34, 0.7, 0, 1.9, 0.28, 0.85, C.darkWood)) {
      for (let k = 0; k < 18; k++) stuff.box(-W + 0.67, 0.0 + (k % 9) * 0.16, 0.4 + Math.floor(k / 9) * 0.55, 0.65 + Math.floor(k / 9) * 0.55, 0.03, 0.06, 0, GOODS.books[k % 5]);
    }
    // Internal partition wall + bedroom nook in back-right corner
    if (W >= 3.6 && D >= 3.5) {
      box(W - 1.95, -D + 1.85, 0, H, 0.08, 1.15, tint, true, 'partition');
      if (box(W - 0.95, -D + 1.1, 0, 0.52, 0.72, 0.95, C.bed)) {
        stuff.box(W - 0.95, -D + 0.35, 0.52, 0.68, 0.62, 0.22, 0, C.white);
      }
    }
    if (canPlace(-W + 0.5, D - 0.6, 0.25, 0.25, 0.05)) {
      stuff.prism(-W + 0.5, D - 0.6, 0, 0.4, 0.2, 6, C.counter);
      stuff.blob(-W + 0.5, 0.7, D - 0.6, 0.35, 0.35, 0.35, C.green, 0.5, 3);
      solid(-W + 0.5, D - 0.6, 0.25, 0.25, 1);
    }
  } else if (kind === 'garage') {
    // GARAGE / REPAIR BAY: Hydraulic lift posts + workbench + tool chest + stacked tires
    if (box(0, -D + 0.55, 0, 0.92, Math.min(1.8, W - 0.7), 0.40, C.darkWood)) {
      stuff.box(-0.5, -D + 0.55, 0.92, 1.25, 0.32, 0.22, 0, C.red);
    }
    // Twin hydraulic lift posts flanking the bay
    box(-W + 0.75, 0.35, 0, 2.75, 0.16, 0.16, C.blue);
    box(W - 0.75, 0.35, 0, 2.75, 0.16, 0.16, C.blue);
    box(-W + 0.5, -D + 1.65, 0, 1.5, 0.34, 0.48, C.red);
    if (canPlace(W - 0.55, -D + 1.55, 0.36, 0.36, 0.05)) {
      for (let t = 0; t < 3; t++) stuff.prism(W - 0.55, -D + 1.55, t * 0.26, (t + 1) * 0.26, 0.34, 8, C.black);
      solid(W - 0.55, -D + 1.55, 0.36, 0.36, 0.8);
    }
    keeper = { x: -0.2, z: -D + 1.45, yaw: Math.PI, look: (door.id || 1) * 3 + 4 };
  } else if (kind === 'warehouse') {
    const deskX = -W + 1.35, deskZ = Math.max(-D + 1.8, D - 2.1);
    if (box(deskX, deskZ, 0, 0.85, 0.8, 0.42, C.darkMetal)) {
      glow.face([deskX - 0.22, 0.95, deskZ + 0.1], [deskX + 0.22, 0.95, deskZ + 0.1], [deskX + 0.22, 1.25, deskZ + 0.1], [deskX - 0.22, 1.25, deskZ + 0.1], [0, 0, 1], [0.35, 0.9, 0.6]);
      keeper = { x: deskX - 0.1, z: deskZ - 0.85, yaw: Math.PI, look: (door.id || 1) * 3 + 2 };
    }
    for (let x = -W + 1.6; x <= W - 1.6; x += 2.8) {
      if (box(x, -D + 0.75, 0, 2.8, 1.05, 0.52, C.darkMetal)) {
        stuff.box(x - 0.4, -D + 0.75, 0.1, 1.1, 0.45, 0.45, 0, C.crate);
        stuff.box(x + 0.45, -D + 0.75, 1.4, 2.3, 0.45, 0.45, 0, C.crate);
      }
    }
    for (const sx of [-W + 1.4, W - 1.5]) {
      for (let z = -D + 2.8; z < D - 2.8; z += 2.2) {
        if (box(sx, z, 0, 1.05, 0.52, 0.52, C.crate)) {
          if (rng() < 0.65) stuff.box(sx + 0.05, z, 1.05, 1.9, 0.44, 0.44, 0, C.crate);
        }
      }
    }
    for (let k = 0; k < 3; k++) {
      const dz = D - 2.2 - k * 0.95;
      if (dz > -D + 1.4 && canPlace(W - 0.65, dz, 0.32, 0.32, 0.05)) {
        stuff.prism(W - 0.65, dz, 0, 0.95, 0.3, 8, k === 1 ? C.red : C.oil);
        solid(W - 0.65, dz, 0.32, 0.32, 0.95);
      }
    }
  } else if (kind === 'barn') {
    for (const sx of [-W + 1.6, W - 1.6]) {
      for (let z = -D + 1.8; z <= D - 2.4; z += 3.0) {
        box(sx, z, 0, H, 0.16, 0.16, C.darkWood);
      }
    }
    for (let z = -D + 1.2; z < D - 2.6; z += 1.65) {
      if (box(-W + 0.75, z, 0, 0.75, 0.52, 0.62, C.hay)) {
        if (rng() < 0.7) stuff.box(-W + 0.75, z, 0.75, 1.45, 0.48, 0.56, 0, C.hay);
      }
    }
    box(0, -D + 0.85, 0, 0.9, Math.min(2.4, Math.max(0.8, W - 2.2)), 0.58, C.hay);
    if (box(W - 0.75, -D + 2.2, 0, 0.9, 0.48, 1.15, C.darkWood)) {
      stuff.box(W - 0.75, -D + 2.2, 0.9, 1.15, 0.3, 0.5, 0, C.red);
      keeper = { x: W - 2.35, z: -D + 2.2, yaw: Math.PI / 2, look: (door.id || 1) * 3 + 3 };
    }
  } else if (isPanoramic) {
    // PROP-082: PANORAMIC OFFICE — 360° glass executive floor with solid floor, conference table, executive desk, lounge & elevator
    const roofY = groundY + (b.h || 24);
    const floors = [
      { name: 'GROUND LOBBY', isRoof: false, floorIdx: 0 },
      { name: 'PANORAMIC OFFICE', isRoof: false, floorIdx: 1 },
      { name: 'ROOFTOP HELIPAD', isRoof: true, floorIdx: 2, roofY, worldX: b.x, worldZ: b.z },
    ];
    // Twin elevator doors on -Z wall (next destination: Rooftop Helipad or Ground Lobby)
    for (const sd of [-1, 1]) {
      const x = sd * 1.3;
      stuff.box(x, -D + 0.06, 0, 2.4, 0.65, 0.03, 0, C.metal);
      stuff.box(x, -D + 0.125, 0, 2.4, 0.015, 0.015, 0, C.darkMetal);
      glow.face([x - 0.15, 2.6, -D + 0.03], [x + 0.15, 2.6, -D + 0.03], [x + 0.15, 2.75, -D + 0.03], [x - 0.15, 2.75, -D + 0.03], [0, 0, 1], [0.35, 0.95, 0.55]);
      elevators.push({
        ...toWorld(x, -D + 0.85),
        label: sd < 0 ? 'ELEVATOR — ROOFTOP HELIPAD' : 'ELEVATOR — GROUND LOBBY',
        targetFloor: sd < 0 ? 2 : 0,
        floors,
        currentFloor: 1,
        roofY,
      });
    }
    // Executive desk facing the panoramic +Z window
    if (box(0, D - 2.2, 0, 0.82, 1.35, 0.52, C.darkWood)) {
      stuff.box(0.45, D - 2.2, 0.82, 1.24, 0.28, 0.12, 0, C.black);
      glow.face([0.22, 0.90, D - 2.34], [0.68, 0.90, D - 2.34], [0.68, 1.18, D - 2.34], [0.22, 1.18, D - 2.34], [0, 0, -1], [0.42, 0.78, 0.98]);
      keeper = { x: 0, z: D - 1.35, yaw: 0, look: (door.id || 1) * 3 + 7 };
    }
    // Conference table on +X side with seated executives
    if (box(W - 2.1, 0.2, 0, 0.78, 0.85, 1.45, C.marble)) {
      const c1 = chair(W - 3.15, -0.35, C.black, -Math.PI / 2);
      chair(W - 3.15, 0.75, C.black, -Math.PI / 2);
      if (c1) patrons.push({ ...toWorld(W - 3.15, -0.35), yaw: -Math.PI / 2 + yaw, look: (door.id || 1) * 11 + 2, seated: true });
    }
    // Lounge sofa on -X side
    if (box(-W + 1.35, 0.4, 0, 0.52, 0.48, 1.25, C.sofa)) {
      interactables.push({ type: 'bench', ...toWorld(-W + 1.35, 0.4), yaw: -Math.PI / 2 + yaw, label: 'EXECUTIVE LOUNGE' });
    }
    addBrowsingPatron([[-1.4, -0.8, 0], [1.2, -1.0, Math.PI / 2], [0.0, 0.5, Math.PI]], 11);
  } else {
    // LAYOUT 9 — TOWER LOBBY: Reception desk, twin functional multi-floor elevators, mailboxes, lounge bench
    box(-W + 1.55, 0.5, 0, 1.05, 0.48, 1.05, C.darkWood);
    keeper = { x: -W + 0.65, z: 0.5, yaw: -Math.PI / 2, look: (door.id || 1) * 3 + 1 };
    const roofY = groundY + (b.h || 24);
    const floors = [
      { name: 'GROUND LOBBY', isRoof: false, floorIdx: 0 },
      { name: 'PANORAMIC OFFICE', isRoof: false, floorIdx: 1 },
      { name: 'ROOFTOP HELIPAD', isRoof: true, floorIdx: 2, roofY, worldX: b.x, worldZ: b.z },
    ];
    for (const sd of [-1, 1]) {
      const x = sd * 1.3;
      stuff.box(x, -D + 0.06, 0, 2.4, 0.65, 0.03, 0, C.metal);
      stuff.box(x, -D + 0.125, 0, 2.4, 0.015, 0.015, 0, C.darkMetal);
      glow.face([x - 0.15, 2.6, -D + 0.03], [x + 0.15, 2.6, -D + 0.03], [x + 0.15, 2.75, -D + 0.03], [x - 0.15, 2.75, -D + 0.03], [0, 0, 1], [1, 0.7, 0.3]);
      // Left lift goes to PANORAMIC OFFICE, right lift goes straight to ROOFTOP HELIPAD
      elevators.push({
        ...toWorld(x, -D + 0.85),
        label: sd < 0 ? 'ELEVATOR — PANORAMIC OFFICE' : 'ELEVATOR — ROOFTOP HELIPAD',
        targetFloor: sd < 0 ? 1 : 2,
        floors,
        currentFloor: 0,
        roofY,
      });
    }
    for (let k = 0; k < 24; k++) stuff.box(W - 0.065, -1.4 + (k % 8) * 0.32, 0.9 + Math.floor(k / 8) * 0.3, 1.15 + Math.floor(k / 8) * 0.3, 0.04, 0.14, 0, C.brass);
    for (const z of [D - 1.2, -D + 1.4]) {
      if (canPlace(W - 0.6, z, 0.3, 0.3, 0.05)) {
        stuff.prism(W - 0.6, z, 0, 0.5, 0.28, 6, C.counter);
        stuff.blob(W - 0.6, 1.0, z, 0.45, 0.6, 0.45, C.green, 0.5, z | 0);
        solid(W - 0.6, z, 0.3, 0.3, 1.4);
      }
    }
    if (box(0, 1.1, 0, 0.45, 0.95, 0.24, C.darkWood)) {
      interactables.push({ type: 'bench', ...toWorld(0, 1.1), yaw: yaw, label: 'LOBBY BENCH' });
    }
    addBrowsingPatron([[1.2, 0.0, -Math.PI / 2], [0.8, -D + 1.4, 0], [W - 1.4, -0.4, Math.PI / 2]], 9);
  }

  // A25 / A26: NoticeBoard micro-contracts & venue-specific interactive stations
  const addNoticeBoard = (lx, lz, normX, normZ) => {
    const boardW = 0.56, boardH = 0.42;
    const bx0 = lx, bz0 = lz;
    const isZWall = Math.abs(normZ) > 0.5;
    stuff.box(bx0, bz0, 1.28, 1.28 + boardH * 2, isZWall ? boardW : 0.04, isZWall ? 0.04 : boardW, 0, C.darkWood);
    const offX = normX * 0.046, offZ = normZ * 0.046;
    if (isZWall) {
      glow.face(
        [bx0 - 0.44, 1.38, bz0 + offZ], [bx0 + 0.44, 1.38, bz0 + offZ],
        [bx0 + 0.44, 1.98, bz0 + offZ], [bx0 - 0.44, 1.98, bz0 + offZ],
        [normX, 0, normZ], [0.92, 0.84, 0.62]
      );
    } else {
      glow.face(
        [bx0 + offX, 1.38, bz0 - 0.44], [bx0 + offX, 1.38, bz0 + 0.44],
        [bx0 + offX, 1.98, bz0 + 0.44], [bx0 + offX, 1.98, bz0 - 0.44],
        [normX, 0, normZ], [0.92, 0.84, 0.62]
      );
    }
    interactables.push({
      type: 'notice_board',
      ...toWorld(bx0 + normX * 0.45, bz0 + normZ * 0.45),
      yaw: yaw + Math.atan2(normX, normZ),
      label: 'NOTICE BOARD — MICRO-CONTRACTS',
      contracts: generateNoticeContracts((door.id || 1) * 31 + floorIdx, 3),
    });
  };

  if (kind === 'lobby' || kind === 'diner' || kind === 'cafe' || kind === 'station' || kind === 'grocery' || kind === 'bar' || kind === 'warehouse') {
    addNoticeBoard(-W + 0.08, D - 1.35, 1, 0);
  }

  // Venue-specific interactive stations (Garage repair/paint, Cafe coffee/stamina, Shop consumables/ATM, Clinic heal)
  if (kind === 'garage' || kind === 'station' || kind === 'warehouse') {
    interactables.push({
      type: 'garage_station',
      ...toWorld(0, -D + 1.15),
      yaw: yaw,
      label: 'GARAGE BAY — REPAIR ($40) / PAINT ($35)',
      actions: ['repair', 'paint'],
      repairPrice: 40,
      paintPrice: 35,
    });
  }
  if (kind === 'cafe' || kind === 'diner') {
    interactables.push({
      type: 'coffee_station',
      ...toWorld(kind === 'cafe' ? -W + 1.5 : 0, -D + 2.25),
      yaw: yaw,
      label: 'ESPRESSO BAR — COFFEE & STAMINA ($8)',
      action: 'coffee_stamina',
      price: 8,
    });
  }
  if (kind === 'pharmacy') {
    interactables.push({
      type: 'clinic_station',
      ...toWorld(0, -D + 2.1),
      yaw: yaw,
      label: 'CLINIC COUNTER — HEAL & FIRST-AID ($25)',
      action: 'heal',
      price: 25,
    });
  }
  if (kind === 'grocery' || kind === 'hardware' || kind === 'books' || kind === 'video' || kind === 'station') {
    // ATM machine near the entrance right wall
    if (box(W - 0.36, D - 1.45, 0, 1.58, 0.28, 0.34, C.blue)) {
      glow.face(
        [W - 0.66, 0.96, D - 1.65], [W - 0.66, 0.96, D - 1.25],
        [W - 0.66, 1.34, D - 1.25], [W - 0.66, 1.34, D - 1.65],
        [-1, 0, 0], [0.32, 0.92, 0.68]
      );
      interactables.push({
        type: 'atm',
        ...toWorld(W - 0.95, D - 1.45),
        yaw: yaw + Math.PI / 2,
        label: 'ATM TERMINAL — WITHDRAW CASH',
      });
    }
    const scPos = shopCounterPos || (keeper ? { x: keeper.x, z: Math.min(D - 0.85, keeper.z + 1.25) } : { x: -W + 1.3, z: D - 2.1 });
    interactables.push({
      type: 'shop_counter',
      ...toWorld(scPos.x, scPos.z),
      yaw: yaw,
      label: 'SHOP COUNTER — CONSUMABLES',
      catalog: SHOP_CATALOG.filter((it) => it.kind === 'shop' || it.kind === 'cafe'),
    });
  }

  // Enrich jukebox interactables with tracklist & playback state
  for (let i = 0; i < interactables.length; i++) {
    if (interactables[i].type === 'jukebox') {
      interactables[i].tracks = JUKEBOX_TRACKS;
      interactables[i].trackIdx = (door.id || 0) % JUKEBOX_TRACKS.length;
      interactables[i].playing = false;
      interactables[i].trigger = function () {
        this.playing = true;
        this.trackIdx = (this.trackIdx + 1) % this.tracks.length;
        return this.tracks[this.trackIdx];
      };
    }
  }

  // Enrich patrons with r = 0.55 m collision separation & conversational interaction metadata
  for (let i = 0; i < patrons.length; i++) {
    const pt = patrons[i];
    pt.radius = 0.55;
    pt.baseYaw = pt.yaw || 0;
    pt.headYaw = 0;
    pt.headPitch = 0;
    pt.wpIdx = 0;
    pt.pauseTimer = 0;
    pt.lineIdx = (i + (door.id || 0)) % PATRON_LINES.length;
    pt.lines = PATRON_LINES;
    pt.interactRadius = 2.0;
    pt.interactPrompt = pt.seated ? '[E] CHAT WITH SEATED PATRON' : '[E] CHAT WITH PATRON';
    pt.talk = function () {
      const line = this.lines[this.lineIdx % this.lines.length];
      this.lineIdx = (this.lineIdx + 1) % this.lines.length;
      return line;
    };
  }

  // Solid collider around the keeper so the player cannot walk through them (nudge if touching furniture)
  if (keeper) {
    if (!canPlace(keeper.x, keeper.z, 0.34, 0.34, 0.01)) {
      const nudges = [[0, 0.4], [0, -0.4], [-0.4, 0], [0.4, 0], [-0.5, 0.5], [0.5, 0.5], [0, 0.8]];
      for (let i = 0; i < nudges.length; i++) {
        const nx = keeper.x + nudges[i][0], nz = keeper.z + nudges[i][1];
        if (Math.abs(nx) < W - 0.5 && Math.abs(nz) < D - 0.5 && canPlace(nx, nz, 0.34, 0.34, 0.01)) {
          keeper.x = nx; keeper.z = nz;
          break;
        }
      }
    }
    solid(keeper.x, keeper.z, 0.34, 0.34, 1.75, 'keeper');
  }

  // PROP-65: Enable castShadow & receiveShadow on interior geometry
  const add = (B, mat, name, cast = false, recv = true) => {
    if (!B.empty()) {
      const m = new THREE.Mesh(B.geometry(), mat);
      m.name = name;
      m.castShadow = cast;
      m.receiveShadow = recv;
      group.add(m);
    }
  };
  const floorMat = fm === 'wood' ? mats.floorWood
    : fm === 'carpet' ? mats.floorCarpet
      : fm === 'concrete' ? (mats.concrete || mats.floorTile)
        : mats.floorTile;
  add(floor, floorMat, 'floor', false, true);
  add(walls, mats.wall, 'walls', false, true);
  add(stuff, mats.interiorProps || mats.props, 'furniture', true, true);
  add(glow, mats.glow, 'lights', false, false);

  // PROP-085: Parallax / exterior-snapshot window material
  let windowMat = null;
  let windowTexInstance = null;
  let ownsWindowTex = false;
  if (!win.empty()) {
    if (opts && opts.exteriorTexture) {
      windowTexInstance = opts.exteriorTexture;
      ownsWindowTex = false;
    } else {
      const baseTex = getInteriorWindowTexture(isPanoramic);
      if (baseTex && typeof baseTex.clone === 'function') {
        windowTexInstance = baseTex.clone();
        windowTexInstance.needsUpdate = true;
        ownsWindowTex = true;
      } else {
        windowTexInstance = baseTex;
      }
    }
    windowMat = new THREE.MeshLambertMaterial({
      color: 0xdceaf8,
      map: windowTexInstance || null,
      emissive: 0x3a526e,
      emissiveIntensity: isPanoramic ? 0.68 : 0.55,
      vertexColors: true,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    add(win, windowMat, 'windows', false, false);
  }
  const doorMat = kind === 'home' ? mats.doorHouse
    : (kind === 'garage' || kind === 'warehouse' || kind === 'barn') ? (mats.doorGarage || mats.doorLobby)
      : (kind === 'lobby' || isPanoramic) ? mats.doorLobby
        : mats.doorShop;
  add(dr, doorMat, 'exit-door', false, true);

  // PROP-088: 512x512 shadow-casting PointLight + soft HemisphereLight + warm counter accent
  const noLights = Boolean(opts && opts.noLights);
  let hemiLight = null, ceilLight = null, accentLight = null;
  if (!noLights) {
    hemiLight = new THREE.HemisphereLight(isWarmIntimate ? 0xffe6c2 : 0xf4f8ff, 0x352e28, isWarmIntimate ? 0.38 : 0.44);
    hemiLight.name = 'interior-hemi';
    group.add(hemiLight);

    ceilLight = new THREE.PointLight(isWarmIntimate ? 0xffdfb0 : 0xfff3de, isWarmIntimate ? 1.18 : 1.24, isLarge ? 30 : 22, 1.4);
    ceilLight.position.set(0, H - 0.38, 0);
    ceilLight.castShadow = !isWorldSpace;
    if (!isWorldSpace && ceilLight.shadow) {
      ceilLight.shadow.mapSize.width = 512;
      ceilLight.shadow.mapSize.height = 512;
      ceilLight.shadow.bias = -0.0015;
      if ('normalBias' in ceilLight.shadow) ceilLight.shadow.normalBias = 0.02;
      if (ceilLight.shadow.camera) {
        ceilLight.shadow.camera.near = 0.25;
        ceilLight.shadow.camera.far = isLarge ? 26 : 18;
      }
    }
    ceilLight.name = 'interior-point';
    group.add(ceilLight);

    accentLight = new THREE.PointLight(0xffd494, 0.45, 13, 1.5);
    accentLight.position.set(keeper ? keeper.x : 0, H - 0.58, keeper ? keeper.z : D * 0.3);
    accentLight.name = 'interior-accent';
    group.add(accentLight);
  }

  const _winDay = new THREE.Color(0xdceaf8);
  const _winDawn = new THREE.Color(0xf6c492);
  const _winDusk = new THREE.Color(0xf0925c);
  const _winNight = new THREE.Color(0x283854);
  const _winEmDay = new THREE.Color(0x3a526e);
  const _winEmSunset = new THREE.Color(0x6e3a28);
  const _winEmNight = new THREE.Color(0x0c1426);
  const _winTmp = new THREE.Color();
  const _winEmTmp = new THREE.Color();
  const _ceilDay = new THREE.Color(isWarmIntimate ? 0xffdfb0 : 0xfff3de);
  const _ceilNight = new THREE.Color(isWarmIntimate ? 0xffcb96 : 0xffe2b4);

  function _applyWindowTimeTint(night, gameMinute) {
    const n = Math.max(0, Math.min(1, night || 0));
    if (windowMat) {
      if (typeof gameMinute === 'number' && Number.isFinite(gameMinute)) {
        const h = (((gameMinute % 1440) + 1440) % 1440) / 60;
        if (h >= 5.0 && h < 8.5) {
          const t = (h - 5.0) / 3.5;
          if (t < 0.5) _winTmp.copy(_winNight).lerp(_winDawn, t * 2);
          else _winTmp.copy(_winDawn).lerp(_winDay, (t - 0.5) * 2);
          _winEmTmp.copy(_winEmNight).lerp(_winEmSunset, Math.sin(t * Math.PI)).lerp(_winEmDay, t * 0.6);
        } else if (h >= 16.5 && h < 20.5) {
          const t = (h - 16.5) / 4.0;
          if (t < 0.5) _winTmp.copy(_winDay).lerp(_winDusk, t * 2);
          else _winTmp.copy(_winDusk).lerp(_winNight, (t - 0.5) * 2);
          _winEmTmp.copy(_winEmDay).lerp(_winEmSunset, Math.sin(t * Math.PI)).lerp(_winEmNight, t * 0.7);
        } else {
          _winTmp.copy(_winDay).lerp(_winNight, n);
          _winEmTmp.copy(_winEmDay).lerp(_winEmNight, n);
        }
        windowMat.color.copy(_winTmp);
        windowMat.emissive.copy(_winEmTmp);
      } else {
        windowMat.color.copy(_winDay).lerp(_winNight, n);
        windowMat.emissive.copy(_winEmDay).lerp(_winEmNight, n);
      }
    }
    if (ceilLight) {
      ceilLight.color.copy(_ceilDay).lerp(_ceilNight, n);
      ceilLight.intensity = (isWarmIntimate ? 1.18 : 1.24) + n * 0.16;
    }
    if (hemiLight) hemiLight.intensity = (isWarmIntimate ? 0.38 : 0.44) - n * 0.06;
    if (accentLight) accentLight.intensity = 0.45 + n * 0.18;
  }

  function setExteriorNight(night, gameMinute) {
    _applyWindowTimeTint(night, gameMinute);
  }

  // PROP-085 / A27: Real-time UV parallax shift + optional live time-of-day tinting on interior windows (zero alloc)
  function updateWindowParallax(camPos, gameMinute, nightFactor) {
    if (typeof gameMinute === 'number' || typeof nightFactor === 'number') {
      const n = typeof nightFactor === 'number'
        ? nightFactor
        : (typeof gameMinute === 'number' ? ((gameMinute < 360 || gameMinute > 1200) ? 1 : 0) : 0);
      _applyWindowTimeTint(n, gameMinute);
    }
    if (!windowTexInstance || !camPos) return;
    const dx = camPos.x - ox, dz = camPos.z - oz;
    const lx = dx * cs - dz * sn;
    const lz = dx * sn + dz * cs;
    const uShift = (lx / Math.max(2.0, W)) * 0.16;
    const vShift = ((camPos.y - (floorY + 1.5)) * 0.04) + (lz / Math.max(2.0, D)) * 0.03;
    windowTexInstance.offset.set(uShift, Math.max(-0.08, Math.min(0.08, vShift)));
  }

  const km = KEEPER_META[kind] || KEEPER_META.default;
  const kw = keeper
    ? {
        ...toWorld(keeper.x, keeper.z),
        yaw: keeper.yaw + yaw,
        baseYaw: keeper.yaw + yaw,
        headYaw: 0,
        headPitch: 0,
        eyeY: floorY + 1.58,
        look: keeper.look,
        role: km.role,
        service: km.service,
        line: km.lines[0],
        lines: km.lines,
        kind,
        visitCount: 0,
        interactRadius: 2.35,
        interactPrompt: `[E] TALK TO ${km.role}`,
      }
    : null;

  const spawn = isPanoramic
    ? { ...toWorld(0, -D + 1.65), yaw: yaw + Math.PI } // facing out toward the panoramic windows (+local Z)
    : { ...toWorld(0, D - 1.1), yaw: yaw }; // facing into the room (-local Z)
  const exit = isPanoramic ? toWorld(1.3, -D + 0.85) : toWorld(0, D - 0.3);
  const _giIndoor = { height: floorY, normal: { x: 0, y: 1, z: 0 }, surface: fm, grip: 1, indoor: true };

  // A23: Room OBB + AABB bounds for Photo Mode camera clamping
  const b0 = toWorld(-W + 0.25, -D + 0.25), b1 = toWorld(W - 0.25, -D + 0.25);
  const b2 = toWorld(W - 0.25, D - 0.25), b3 = toWorld(-W + 0.25, D - 0.25);
  const roomBounds = {
    cx: ox, cz: oz, hx: W - 0.25, hz: D - 0.25, yaw, floorY, ceilH: H,
    minX: Math.min(b0.x, b1.x, b2.x, b3.x), maxX: Math.max(b0.x, b1.x, b2.x, b3.x),
    minY: floorY + 0.3, maxY: floorY + H - 0.25,
    minZ: Math.min(b0.z, b1.z, b2.z, b3.z), maxZ: Math.max(b0.z, b1.z, b2.z, b3.z),
  };

  const interiorApi = {
    kind, floorIdx, group, colliders, placedAABBs, floorY, surface: fm, spawn, exit,
    keeper: kw, patrons, elevators, interactables, roomBounds,
    label: isPanoramic ? ((door.label || 'TOWER') + ' — PANORAMIC OFFICE') : (door.label || ''),
    centre: { x: ox, z: oz }, size: { W, D, H }, yaw,
    setExteriorNight,
    updateWindowParallax,
    updateOccupants(dt, playerPos) {
      if (kw) updateKeeperHeadTracking(kw, playerPos, dt);
      return updateInteriorPatrons(interiorApi, dt, playerPos);
    },
    getGroundInfo: () => _giIndoor,
    dispose() {
      group.traverse((o) => { const m = /** @type {any} */ (o); if (m.isMesh && m.geometry) m.geometry.dispose(); });
      if (ceilLight) {
        if (ceilLight.shadow && ceilLight.shadow.map) ceilLight.shadow.map.dispose();
        if (typeof ceilLight.dispose === 'function') ceilLight.dispose();
      }
      if (hemiLight && typeof hemiLight.dispose === 'function') hemiLight.dispose();
      if (accentLight && typeof accentLight.dispose === 'function') accentLight.dispose();
      if (windowMat) windowMat.dispose();
      if (ownsWindowTex && windowTexInstance && typeof windowTexInstance.dispose === 'function') windowTexInstance.dispose();
    },
  };
  return interiorApi;
}

/**
 * PROP-68: The nearest unoccluded door within reach that the walker roughly faces, or null.
 * Optional `cols` + `refY` enforce segment-vs-OBB occlusion so walls/cars block entry.
 */
export function doorNear(doors, x, z, yaw, reach = 1.85, cols = null, refY = 0) {
  if (!doors || !doors.length) return null;
  let best = null, bd = reach;
  const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
  for (let i = 0; i < doors.length; i++) {
    const d = doors[i];
    const tx = -d.nz, tz = d.nx;
    const hw = (d.w || 1.2) * 0.5;
    const along = Math.max(-hw, Math.min(hw, (x - d.x) * tx + (z - d.z) * tz));
    const px = d.x + tx * along, pz = d.z + tz * along;
    const dx = px - x, dz = pz - z, dist = hypot2(dx, dz);
    if (dist > bd) continue;
    // in front of the door (outside), roughly facing it (relaxed when very close)
    if ((x - d.x) * d.nx + (z - d.z) * d.nz < -0.25) continue;
    if (dist > 0.75 && (dx * fx + dz * fz) / dist < 0.05) continue;
    // PROP-68: Occlusion raycast from walker to door point (slightly in front of facade so the building's own wall doesn't self-occlude)
    if (cols && segmentBlocked(x, z, px + d.nx * 0.18, pz + d.nz * 0.18, refY, cols, 0.10)) continue;
    best = d; bd = dist;
  }
  return best;
}
