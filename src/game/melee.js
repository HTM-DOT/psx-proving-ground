// Fist fighting on foot: a short combo of punches (left jab, right cross, then a heavier hook),
// with the fists kept up for a moment afterwards. Pure timing logic; the hit itself is resolved
// by whoever owns the targets (pedestrians.strikeFromPlayer).

export const MELEE = {
  WINDUP: 0.11, // arm going back, no contact yet
  STRIKE: 0.09, // arm out: contact happens at the start of this
  RECOVER: 0.2, // arm coming back
  COMBO_WINDOW: 0.45, // press again within this after the strike to chain the next punch
  GUARD_HOLD: 1.6, // fists stay up this long after the last punch
  REACH: 1.65, // body centre to body centre: an arm's length plus the half step into the punch
  // damage per punch of the combo, the third is the heavy one that drops people
  DAMAGE: [14, 17, 30],
};

/**
 * @returns {{
 *   state: { phase: string, t: number, combo: number, side: number, guard: number, queued: boolean, sinceStrike: number, justStarted: boolean },
 *   press: () => void,
 *   step: (dt: number) => null | { combo: number, heavy: boolean, damage: number, side: number },
 *   pose: () => { punch: number, punchSide: number, guard: number },
 *   cancel: () => void,
 *   busy: () => boolean,
 * }}
 */
export function createMelee() {
  const st = { phase: 'idle', t: 0, combo: 0, side: -1, guard: 0, queued: false, sinceStrike: 99, justStarted: false };
  const hit = { combo: 0, heavy: false, damage: 0, side: -1 };
  const poseOut = { punch: 0, punchSide: -1, guard: 0 };

  function start() {
    // chain into the next punch if the last one landed a moment ago, else start a new combo
    st.combo = st.sinceStrike < MELEE.COMBO_WINDOW + MELEE.RECOVER && st.combo < 2 ? st.combo + 1 : 0;
    st.side = st.combo === 1 ? 1 : -1;
    st.phase = 'windup';
    st.t = 0;
    st.queued = false;
    st.guard = MELEE.GUARD_HOLD;
    st.justStarted = true; // read and cleared by the caller, to turn to the target and step in
  }

  return {
    state: st,
    press() {
      if (st.phase === 'idle') start();
      else if (st.phase === 'recover' || st.phase === 'strike') st.queued = true;
    },
    step(dt) {
      st.sinceStrike += dt;
      if (st.phase === 'idle') { st.guard = Math.max(0, st.guard - dt); return null; }
      st.t += dt;
      if (st.phase === 'windup' && st.t >= MELEE.WINDUP) {
        st.phase = 'strike'; st.t = 0; st.sinceStrike = 0;
        hit.combo = st.combo; hit.heavy = st.combo === 2; hit.damage = MELEE.DAMAGE[st.combo]; hit.side = st.side;
        return hit;
      }
      if (st.phase === 'strike' && st.t >= MELEE.STRIKE) { st.phase = 'recover'; st.t = 0; }
      else if (st.phase === 'recover' && st.t >= MELEE.RECOVER * (st.combo === 2 ? 1.6 : 1)) {
        st.phase = 'idle'; st.t = 0;
        if (st.queued) start();
      }
      return null;
    },
    pose() {
      let p = 0;
      if (st.phase === 'windup') p = -0.25 * (st.t / MELEE.WINDUP);
      else if (st.phase === 'strike') p = 1;
      else if (st.phase === 'recover') p = Math.max(0, 1 - st.t / (MELEE.RECOVER * (st.combo === 2 ? 1.6 : 1)));
      poseOut.punch = p;
      poseOut.punchSide = st.side;
      poseOut.guard = Math.min(1, st.guard / 0.35);
      return poseOut;
    },
    cancel() { st.phase = 'idle'; st.t = 0; st.queued = false; st.guard = 0; st.combo = 0; st.sinceStrike = 99; },
    busy() { return st.phase !== 'idle'; },
  };
}
