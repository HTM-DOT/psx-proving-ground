// Money and the first kind of work in the open city: the player's cash, and deliveries that the
// people behind a shop counter hand out. A delivery is a parcel for a home a few blocks away, with
// a promised price that holds if it gets there in time and shrinks when it is late.

/** What each kind of shop sends out, and whether it goes cold (hot food pays more, waits less). */
export const PARCELS = {
  grocery: { item: 'GROCERIES', lines: ['MRS. KOWALSKI CALLED IN HER GROCERIES.', 'A BOX OF GROCERIES NEEDS TO GO OUT.'] },
  pharmacy: { item: 'PRESCRIPTION', lines: ["THIS PRESCRIPTION'S FOR SOMEONE WHO CAN'T GET OUT.", 'MEDICINE FOR A REGULAR. HANDLE IT GENTLY.'] },
  hardware: { item: 'TOOLBOX', lines: ['SOMEBODY ORDERED A NEW TOOLBOX.', 'PAINT AND BRUSHES, FOR A HOUSE UP THE ROAD.'] },
  books: { item: 'BOOKS', lines: ['A STACK OF BOOKS FOR A CUSTOMER.', 'THEIR SPECIAL ORDER FINALLY CAME IN.'] },
  video: { item: 'TAPES', lines: ['THREE TAPES FOR A REGULAR. SHE HATES WAITING.', 'A MOVIE NIGHT ORDER.'] },
  cafe: { item: 'COFFEE ORDER', hot: true, lines: ['TWO COFFEES AND A MUFFIN, AND THEY GO COLD FAST.', 'A COFFEE ORDER, STILL HOT.'] },
  diner: { item: 'TAKEOUT', hot: true, lines: ['A TAKEOUT ORDER, GET IT THERE WHILE IT IS HOT.', 'BURGERS AND FRIES FOR A FAMILY.'] },
  laundry: { item: 'LAUNDRY', lines: ['A BAG OF CLEAN SHIRTS FOR A CUSTOMER.'] },
};

export const MIN_DROP = 160, MAX_DROP = 620; // metres from the shop to the home
export const START_CASH = 20;
export const JOB_GAP = 90; // game minutes before the same counter has more work
export const GIVE_UP = 2; // the customer gives up at this many times the promised time

/** Whether this kind of place hands out work. */
export function offersWork(kind) { return !!PARCELS[kind]; }

/**
 * A home to deliver to: one that isn't too near or too far from the shop, picked by k.
 * @param {{x:number,z:number,use:string,id:number}[]} doors candidates @param {{x:number,z:number}} from
 * @param {number} k a number to pick by
 */
export function pickDropoff(doors, from, k) {
  const ok = doors.filter((d) => d.use === 'home' && d.id !== /** @type {any} */ (from).id && inRange(d, from));
  if (!ok.length) return null;
  ok.sort((a, b) => a.id - b.id);
  return ok[(k >>> 0) % ok.length];
}
function inRange(d, from) {
  const r = Math.hypot(d.x - from.x, d.z - from.z);
  return r >= MIN_DROP && r <= MAX_DROP;
}

/**
 * What the delivery pays and how long it gets, from the shop to the home.
 * @param {string} kind shop kind @param {{x:number,z:number}} from @param {{x:number,z:number}} to @param {number} k
 * @returns {{kind:string, item:string, line:string, pay:number, limit:number, dist:number}}
 */
export function makeJob(kind, from, to, k) {
  const P = PARCELS[kind];
  const dist = Math.hypot(to.x - from.x, to.z - from.z);
  // a car across town at city speeds, with the streets not being straight; hot food waits less
  const limit = Math.round((35 + dist / 6.5) * (P.hot ? 0.8 : 1));
  const pay = Math.round(6 + dist * 0.03 + (P.hot ? 4 : 0));
  return { kind, item: P.item, line: P.lines[(k >>> 0) % P.lines.length], pay, limit, dist };
}

/**
 * What the delivery pays when it arrives after `t` seconds: the full price in time, a tip when it
 * is quick, less the later it is, down to 40% at the point the customer gives up.
 * @param {{pay:number, limit:number}} job @param {number} t
 */
export function payFor(job, t) {
  if (t <= job.limit * 0.6) return job.pay + Math.max(2, Math.round(job.pay * 0.25));
  if (t <= job.limit) return job.pay;
  const late = Math.min(1, (t - job.limit) / (job.limit * (GIVE_UP - 1)));
  return Math.max(1, Math.round(job.pay * (1 - 0.6 * late)));
}

/** What the customer says when it gets there. */
export function deliveredLine(job, t, home) {
  if (!home) return t <= job.limit ? "NOBODY'S HOME. YOU LEAVE IT ON THE STEP." : "NOBODY'S HOME. YOU LEAVE IT ON THE STEP, LATE.";
  if (t <= job.limit * 0.6) return job.kind === 'cafe' || job.kind === 'diner' ? "STILL HOT! HERE'S A LITTLE EXTRA." : "THAT WAS QUICK! KEEP THE CHANGE.";
  if (t <= job.limit) return 'THANKS, RIGHT ON TIME.';
  return job.kind === 'cafe' || job.kind === 'diner' ? "IT'S STONE COLD. I'M ONLY PAYING PART OF IT." : 'FINALLY. I WAS ABOUT TO CALL THE STORE.';
}

/** The fine for being caught with the police after you, at a level of stars. */
export function fineFor(stars) { return 25 * Math.max(1, stars); }

/** $1,234 */
export function cashText(n) { return '$' + Math.max(0, Math.round(n)).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ','); }

/** m:ss */
export function clockText(sec) {
  const s = Math.max(0, Math.ceil(sec));
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}

/**
 * The player's money, kept between visits when the browser lets it.
 * @param {{getItem:(k:string)=>string|null, setItem:(k:string,v:string)=>void}|null} [store]
 */
export function createWallet(store) {
  const KEY = 'psx_pg_cash';
  let cash = START_CASH;
  try { const v = store && Number(store.getItem(KEY)); if (Number.isFinite(v) && v >= 0 && store.getItem(KEY) !== null) cash = v; } catch { /* storage blocked */ }
  const save = () => { try { if (store) store.setItem(KEY, String(cash)); } catch { /* storage blocked */ } };
  return {
    get cash() { return cash; },
    /** @param {number} n */
    add(n) { cash = Math.max(0, cash + Math.round(n)); save(); return cash; },
    /** Takes up to n, all that's there when there isn't enough; returns what was taken. */
    take(n) { const got = Math.min(cash, Math.max(0, Math.round(n))); cash -= got; save(); return got; },
    set(n) { cash = Math.max(0, Math.round(n)); save(); },
  };
}
