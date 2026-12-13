// What the people who work behind a door say to the player: a greeting when you walk in, fitted to
// the kind of place and the hour, and something more if you hang about by the counter.

import { SHOP_HOURS } from '../world/open/interiors.js';

const RETAIL = ['grocery', 'pharmacy', 'hardware', 'books', 'video'];
const GREET = {
  retail: ['HI THERE, LOOKING FOR ANYTHING?', 'WELCOME IN!', 'BE WITH YOU IN A MINUTE.'],
  diner: ['SIT ANYWHERE YOU LIKE, HON.', 'TABLE FOR ONE?', 'BE RIGHT WITH YOU, HON.'],
  cafe: ['WHAT CAN I GET YOU?', 'HI! WHAT ARE WE HAVING?'],
  bar: ["WHAT'LL IT BE?", 'EVENING. WHAT ARE YOU DRINKING?'],
  barber: ["TAKE A SEAT, I'LL BE RIGHT WITH YOU.", 'JUST A TRIM TODAY?'],
  lobby: ['CAN I HELP YOU?', 'WHO ARE YOU HERE TO SEE?'],
};
const MORNING = { diner: 'MORNING! COFFEE?', cafe: 'MORNING! THE USUAL?', retail: 'MORNING! JUST OPENED UP.' };
const MORE = {
  retail: ['LET ME KNOW IF YOU NEED A HAND.', 'FIND EVERYTHING OK?', 'THAT ALL FOR TODAY?'],
  grocery: ['THE BREAD CAME IN THIS MORNING.'],
  pharmacy: ['PRESCRIPTIONS ARE AT THE BACK.'],
  hardware: ["IF WE DON'T HAVE IT, YOU DON'T NEED IT."],
  books: ['THE CLASSICS ARE ON THE BACK WALL.'],
  video: ['NEW RELEASES BY THE DOOR. BE KIND, REWIND.'],
  diner: ["TODAY'S SPECIAL IS THE MEATLOAF.", "PIE'S FRESH, IF YOU WANT A SLICE."],
  cafe: ['THE MUFFINS ARE STILL WARM.', 'TAKE YOUR TIME.'],
  bar: ['ANOTHER ROUND?', 'YOU LOOK LIKE YOU NEED ONE.'],
  barber: ["YOU'RE NEXT AFTER THIS ONE.", 'WALK-INS WELCOME.'],
  lobby: ['RESIDENTS ONLY PAST THE LIFTS, PLEASE.', 'SIGN IN AT THE DESK, PLEASE.'],
};

const group = (kind) => (RETAIL.includes(kind) ? 'retail' : kind);

/** Minutes until the place shuts, or Infinity for one that never does. */
export function minutesToClose(kind, minuteOfDay) {
  const h = SHOP_HOURS[kind];
  if (!h) return Infinity;
  const m = ((minuteOfDay % 1440) + 1440) % 1440, close = h[1] * 60;
  return m < h[0] * 60 && m + 1440 < close ? close - (m + 1440) : close - m;
}

/**
 * What whoever's behind the counter says when you walk in.
 * @param {string} kind interior kind @param {number} minuteOfDay @param {number} k a number to pick by
 */
export function keeperGreeting(kind, minuteOfDay, k) {
  const g = group(kind), m = ((minuteOfDay % 1440) + 1440) % 1440;
  if (!GREET[g]) return null;
  const left = minutesToClose(kind, m);
  if (left <= 30) return 'WE CLOSE IN ' + (left <= 12 ? 'TEN MINUTES' : 'HALF AN HOUR') + ', JUST SO YOU KNOW.';
  if (g === 'lobby' && (m < 5 * 60 || m >= 23 * 60)) return "BIT LATE, ISN'T IT?";
  if (m < 10.5 * 60 && MORNING[g] && k % 2 === 0) return MORNING[g];
  return GREET[g][k % GREET[g].length];
}

/** And if you stay by the counter a while. */
export function keeperMore(kind, k) {
  const own = MORE[kind] || [], gen = MORE[group(kind)] || [];
  const all = kind === group(kind) ? gen : own.concat(gen);
  return all.length ? all[k % all.length] : null;
}
