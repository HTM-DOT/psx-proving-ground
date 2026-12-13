// How fed and how sober the player is. Energy runs down with the hours and faster when running;
// low on it, the player can't run for long. Drinks at the bar leave them tipsy for a while: the
// walk drifts and the view sways until it wears off.

export const DRAIN_PER_MIN = 100 / (20 * 60); // a full stomach lasts about twenty game hours
export const RUN_DRAIN = 0.25; // more per real second of running
export const WALK_DRAIN = 0.02; // and of walking
export const HUNGRY = 25, STARVING = 8;
export const SOBER_PER_MIN = 1 / 90; // tipsiness wears off over an hour and a half

const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

/**
 * @param {Storage | null} [store] where the energy is kept between visits
 */
export function createEnergy(store) {
  const KEY = 'psx_pg_energy';
  let value = 80, tipsy = 0;
  try {
    const raw = store && store.getItem(KEY);
    if (raw) { const o = JSON.parse(raw); if (Number.isFinite(o.v)) value = clamp(o.v, 0, 100); if (Number.isFinite(o.t)) tipsy = clamp(o.t, 0, 1); }
  } catch { /* storage blocked or corrupt */ }
  let saveIn = 0;
  const save = () => { try { if (store) store.setItem(KEY, JSON.stringify({ v: Math.round(value * 10) / 10, t: Math.round(tipsy * 100) / 100 })); } catch { /* storage blocked */ } };
  return {
    get value() { return value; },
    get tipsy() { return tipsy; },
    /**
     * @param {number} dt real seconds @param {number} gameMin game minutes that passed
     * @param {'still'|'walk'|'run'|'drive'} doing
     */
    tick(dt, gameMin, doing) {
      value = clamp(value - gameMin * DRAIN_PER_MIN - dt * (doing === 'run' ? RUN_DRAIN : doing === 'walk' ? WALK_DRAIN : 0), 0, 100);
      tipsy = clamp(tipsy - gameMin * SOBER_PER_MIN, 0, 1);
      saveIn -= dt;
      if (saveIn <= 0) { saveIn = 5; save(); }
    },
    /** @param {{energy?: number, tipsy?: number}} fx what something eaten or drunk does */
    take(fx) {
      if (fx.energy) value = clamp(value + fx.energy, 0, 100);
      if (fx.tipsy) tipsy = clamp(tipsy + fx.tipsy, 0, 1);
      save();
    },
    set(v, t) { value = clamp(v, 0, 100); if (t != null) tipsy = clamp(t, 0, 1); save(); },
    /** How fast the player can run, as a share of a full run. */
    runFactor() { return value >= HUNGRY ? 1 : 0.45 + 0.55 * (value / HUNGRY); },
    /** A word for the HUD, or '' when there's nothing to say. */
    label() {
      const food = value < STARVING ? 'STARVING' : value < HUNGRY ? 'HUNGRY' : '';
      const drink = tipsy > 0.5 ? 'DRUNK' : tipsy > 0.15 ? 'TIPSY' : '';
      return food && drink ? food + ' & ' + drink : food || drink;
    },
  };
}

/**
 * Where a tipsy walk drifts and how the view sways, at time t (seconds).
 * @param {number} tipsy 0..1 @param {number} t
 * @returns {{turn:number, roll:number}} turn: radians to bend the walk by; roll: camera roll
 */
export function sway(tipsy, t) {
  if (tipsy <= 0.02) return { turn: 0, roll: 0 };
  const s = Math.sin(t * 0.83) * 0.7 + Math.sin(t * 2.1 + 1.3) * 0.3;
  return { turn: tipsy * 0.65 * s, roll: tipsy * 0.07 * Math.sin(t * 0.61 + 0.4) };
}
