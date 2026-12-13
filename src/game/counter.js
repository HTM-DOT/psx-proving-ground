// What the player can buy over a shop counter: a short menu fitted to the kind of place and the
// hour, what each thing costs and does, and what's said when you buy it or can't pay for it.

import { offersWork } from './jobs.js';

/**
 * @typedef {{id:string, name:string, price:number, energy?:number, tipsy?:number, sober?:number,
 *   hair?:number, item?:string, from?:number, to?:number, line:string}} Ware
 * from/to: the hours it's served (to may run past midnight, e.g. 26)
 */

/** @type {Record<string, Ware[]>} */
export const WARES = {
  diner: [
    { id: 'coffee', name: 'COFFEE', price: 2, energy: 8, sober: 0.15, line: "HERE YOU GO, HON. REFILLS ARE FREE." },
    { id: 'pancakes', name: 'PANCAKES', price: 6, energy: 45, from: 6, to: 11.5, line: 'SHORT STACK, EXTRA SYRUP. ENJOY!' },
    { id: 'meatloaf', name: 'MEATLOAF PLATE', price: 9, energy: 65, from: 11, to: 26, line: "MEATLOAF, MASH AND GRAVY. YOU'LL SLEEP WELL." },
    { id: 'pie', name: 'SLICE OF PIE', price: 4, energy: 22, line: 'CHERRY, STILL WARM.' },
  ],
  cafe: [
    { id: 'coffee', name: 'COFFEE', price: 3, energy: 10, sober: 0.2, line: "ONE COFFEE. CAREFUL, IT'S HOT." },
    { id: 'muffin', name: 'MUFFIN', price: 3, energy: 20, line: 'BLUEBERRY. LAST ONE!' },
    { id: 'sandwich', name: 'SANDWICH', price: 6, energy: 40, line: 'HAM AND CHEESE ON RYE. THERE YOU GO.' },
  ],
  bar: [
    { id: 'beer', name: 'BEER', price: 4, energy: 6, tipsy: 0.28, line: "ONE BEER. DON'T DRIVE HOME, OK?" },
    { id: 'whiskey', name: 'WHISKEY', price: 7, tipsy: 0.45, line: 'NEAT. TAKE IT SLOW.' },
    { id: 'peanuts', name: 'PEANUTS', price: 2, energy: 12, line: 'SALTY. GOES WITH EVERYTHING.' },
    { id: 'soda', name: 'SODA', price: 2, energy: 6, line: 'ONE SODA, NO ICE.' },
  ],
  grocery: [
    { id: 'apple', name: 'APPLE', price: 1, energy: 8, line: 'JUST THE APPLE? THAT ONE LOOKS GOOD.' },
    { id: 'sandwich', name: 'DELI SANDWICH', price: 4, energy: 32, line: "FRESH FROM THE DELI. THAT'LL BE IT?" },
    { id: 'soda', name: 'SODA', price: 1, energy: 6, line: 'ICE COLD. THERE YOU GO.' },
  ],
  pharmacy: [
    { id: 'aspirin', name: 'ASPIRIN', price: 3, sober: 0.5, line: 'TWO WITH WATER. YOU LOOK LIKE YOU NEED THEM.' },
    { id: 'vitamins', name: 'VITAMINS', price: 6, energy: 20, line: 'ONE A DAY, WITH FOOD.' },
  ],
  hardware: [
    { id: 'torch', name: 'FLASHLIGHT', price: 15, item: 'torch', line: 'BATTERIES INCLUDED. PRESS [H] AFTER DARK.' },
  ],
  barber: [
    { id: 'black', name: 'CUT & DYE BLACK', price: 12, hair: 0x1e1612, line: 'THERE. SHARP AS EVER.' },
    { id: 'blond', name: 'BLEACH BLOND', price: 15, hair: 0xd2b464, line: 'VERY NINETIES. I LOVE IT.' },
    { id: 'red', name: 'DYE IT RED', price: 15, hair: 0x8a2a14, line: "BOLD! YOU'LL TURN HEADS." },
    { id: 'grey', name: 'SILVER FOX', price: 12, hair: 0x9a9894, line: 'DISTINGUISHED. VERY DISTINGUISHED.' },
  ],
  video: [
    { id: 'popcorn', name: 'POPCORN', price: 2, energy: 10, line: 'BUTTER OR SALT? BOTH, GOOD CHOICE.' },
    { id: 'candy', name: 'CANDY BAR', price: 1, energy: 7, line: "DON'T TELL YOUR DENTIST." },
  ],
  laundry: [
    { id: 'soda', name: 'VENDING SODA', price: 1, energy: 6, line: 'THE MACHINE TAKES IT... THERE.' },
  ],
  books: [
    { id: 'postcard', name: 'POSTCARD', price: 1, line: 'GREETINGS FROM THE CITY! VERY NICE.' },
  ],
};

/** Is this ware served at this hour? */
export function served(w, minuteOfDay) {
  if (w.from == null) return true;
  const h = (((minuteOfDay % 1440) + 1440) % 1440) / 60;
  return (h >= w.from && h < w.to) || (h + 24 >= w.from && h + 24 < w.to);
}

/**
 * The menu over this counter now: what's served, then work if they give it, then walking off.
 * @param {string} kind @param {number} minuteOfDay
 * @returns {(Ware | {id:'work'|'leave', name:string, price:0, line:string})[]}
 */
export function menuFor(kind, minuteOfDay) {
  /** @type {any[]} */
  const out = (WARES[kind] || []).filter((w) => served(w, minuteOfDay));
  if (offersWork(kind)) out.push({ id: 'work', name: 'ASK FOR WORK', price: 0, line: '' });
  out.push({ id: 'leave', name: 'NEVERMIND', price: 0, line: '' });
  return out;
}

/** Whether a place has anything over the counter at all. */
export function hasCounter(kind) { return !!WARES[kind] || offersWork(kind); }

/**
 * What happens when the player asks for something: the price is taken if they can pay.
 * @param {any} w @param {number} cash @param {Set<string>} owned items the player already has
 * @returns {{ok:boolean, say:string}}
 */
export function tryBuy(w, cash, owned) {
  if (w.item && owned.has(w.item)) return { ok: false, say: 'YOU ALREADY GOT ONE OF THOSE FROM US.' };
  if (cash < w.price) return { ok: false, say: "THAT'S $" + w.price + ". YOU'RE A LITTLE SHORT, FRIEND." };
  return { ok: true, say: w.line };
}
