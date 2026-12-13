// How much the police want the player, GTA style: up to three stars.
//
// A stolen car is reported by its driver after CALL_DELAY s; running someone over is seen at once.
// The police know where the crime was, and where they last saw the player. Police cars within
// SEE_R m keep the heat on. Out of their sight and more than SEARCH_R m from where they last knew
// the player to be, it cools, and after LOSE_BASE + LOSE_PER_STAR * stars seconds the player has
// lost them (waiting at the scene doesn't count). A police car that sits
// right by the player while they are stopped (or on foot) for BUST_SEC s makes the arrest.

export const MAX_STARS = 3;
export const CALL_DELAY = 6, SEE_R = 70, SEARCH_R = 90, LOSE_BASE = 14, LOSE_PER_STAR = 6;
export const BUST_R_CAR = 7, BUST_R_FOOT = 11, BUST_SEC = 2.5;

/**
 * @returns {{
 *   level: () => number, cooling: () => number,
 *   report: (kind: 'theft'|'hit'|'copHit', x: number, z: number) => void,
 *   update: (dt: number, s: {x:number, z:number, speed:number, onFoot:boolean, police:{x:number,z:number}[]}) => null|{type:'up'|'lost'|'busted', level:number},
 *   clear: () => void,
 * }}
 */
export function createWanted() {
  let level = 0, unseen = 0, bust = 0, told = 0; // told: the level the last update reported
  const calls = []; // reports on their way to the police: {left: seconds, x, z}
  const known = { x: 0, z: 0 }; // where the police last knew the player to be

  function raise(n) {
    const before = level;
    level = Math.min(MAX_STARS, Math.max(level, n));
    if (level > before) unseen = 0;
  }

  return {
    level: () => level,
    /** seconds left before the police give up, while they can't see the player */
    cooling: () => (level ? Math.max(0, LOSE_BASE + LOSE_PER_STAR * level - unseen) : 0),
    report(kind, x, z) {
      if (kind === 'theft') { calls.push({ left: CALL_DELAY, x, z }); return; }
      raise(level + 1);
      known.x = x; known.z = z;
    },
    update(dt, s) {
      let ev = null;
      for (let i = calls.length - 1; i >= 0; i--) {
        const c = calls[i];
        c.left -= dt;
        if (c.left <= 0) { calls.splice(i, 1); raise(Math.max(1, level)); known.x = c.x; known.z = c.z; }
      }
      if (level > told) ev = { type: 'up', level };
      told = level;
      if (!level) return ev;
      let near = Infinity;
      for (const p of s.police) near = Math.min(near, Math.hypot(p.x - s.x, p.z - s.z));
      if (near < SEE_R) { unseen = 0; known.x = s.x; known.z = s.z; } else if (Math.hypot(s.x - known.x, s.z - known.z) > SEARCH_R) unseen += dt;
      if (unseen > LOSE_BASE + LOSE_PER_STAR * level) {
        level = 0; unseen = 0; bust = 0; told = 0; calls.length = 0;
        return { type: 'lost', level: 0 };
      }
      const still = s.onFoot ? near < BUST_R_FOOT : near < BUST_R_CAR && s.speed < 1.5;
      bust = still ? bust + dt : Math.max(0, bust - dt * 2);
      if (bust > BUST_SEC) {
        level = 0; unseen = 0; bust = 0; told = 0; calls.length = 0;
        return { type: 'busted', level: 0 };
      }
      return ev;
    },
    clear() { level = 0; unseen = 0; bust = 0; told = 0; calls.length = 0; },
  };
}

/**
 * Did the player just drive into a police car (rather than a police car into them)? Pass the
 * velocities from before the impact: after it, the crash has already taken the speed off both.
 * Head on, both count as driving in; it is the player's fault unless they were barely moving.
 * @param {{isCarToCar?: boolean, speedMs: number, worldPoint?: {x:number,z:number}}} ev a car-to-car impact on the player's car
 * @param {{pos:{x:number,z:number}, vel:{x:number,z:number}}} me the player's car
 * @param {{pos:{x:number,z:number}, vel:{x:number,z:number}}[]} cops
 * @returns {{pos:{x:number,z:number}}|null} the police car that was rammed
 */
export function rammedCop(ev, me, cops) {
  if (!ev || !ev.isCarToCar || !ev.worldPoint || ev.speedMs < 4) return null;
  for (const c of cops) {
    if (Math.hypot(c.pos.x - ev.worldPoint.x, c.pos.z - ev.worldPoint.z) > 3.5) continue;
    const dx = c.pos.x - me.pos.x, dz = c.pos.z - me.pos.z, d = Math.hypot(dx, dz) || 1;
    const mine = (me.vel.x * dx + me.vel.z * dz) / d; // how fast the player came at the police car
    const theirs = -(c.vel.x * dx + c.vel.z * dz) / d; // how fast it came at the player
    if (mine > 4 && mine >= theirs * 0.5) return c;
  }
  return null;
}
