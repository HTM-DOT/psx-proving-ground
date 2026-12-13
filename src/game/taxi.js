// Fares: people on the sidewalk who wave the player's car down, get in, name a place across town
// and pay at the end of the ride. What they pay is set by the distance, and moves with how the
// ride went: a tip for a quick, smooth one, less for every knock and for being late.

export const HAIL_MIN = 35, HAIL_MAX = 110; // metres ahead of the car where someone may wave
export const RIDE_MIN = 320, RIDE_MAX = 1300; // metres from where they get in to where they go
export const QUIT = 2; // at this many times the promised time they get out without paying
export const WAIT = 45; // seconds someone keeps waving before they give up on you

/**
 * Someone to wave the car down: a door ahead of the car, on the street it is on or one nearby,
 * nearest to the spot about 70 m ahead. Doors behind the car or off to the side don't count.
 * @param {{x:number,z:number,use:string}[]} doors @param {{x:number,z:number}} pos
 * @param {{x:number,z:number}} fwd unit vector the car points along
 */
export function pickHail(doors, pos, fwd) {
  const px = pos.x + fwd.x * 70, pz = pos.z + fwd.z * 70;
  let best = null, bd = Infinity;
  for (const d of doors) {
    const dx = d.x - pos.x, dz = d.z - pos.z;
    const ahead = dx * fwd.x + dz * fwd.z, side = Math.abs(dx * fwd.z - dz * fwd.x);
    if (ahead < HAIL_MIN || ahead > HAIL_MAX || side > 40) continue;
    const r = Math.hypot(d.x - px, d.z - pz);
    if (r < bd) { bd = r; best = d; }
  }
  return best;
}

/**
 * Points to look for a destination around, picked by k: a few directions at ride distances from
 * where the fare gets in, so a destination can be found without searching all of town.
 * @param {{x:number,z:number}} from @param {number} k
 */
export function rideTargets(from, k) {
  const out = [];
  for (let i = 0; i < 6; i++) {
    const h = frac(Math.sin((k >>> 0) * 12.9898 + i * 78.233) * 43758.5453);
    const h2 = frac(Math.sin((k >>> 0) * 3.371 + i * 19.19) * 24634.6345);
    const ang = h * Math.PI * 2, r = RIDE_MIN + 80 + h2 * (RIDE_MAX - RIDE_MIN - 200);
    out.push({ x: from.x + Math.cos(ang) * r, z: from.z + Math.sin(ang) * r });
  }
  return out;
}
const frac = (v) => v - Math.floor(v);

/**
 * The door the fare is going to: nearest to the target point among doors at a ride's distance
 * from where they got in, not the door they came out of.
 * @param {{x:number,z:number,id:number,building?:any}[]} doors @param {{x:number,z:number,id:number,building?:any}} from
 * @param {{x:number,z:number}} at
 */
export function pickDestination(doors, from, at) {
  let best = null, bd = Infinity;
  for (const d of doors) {
    if (d.id === from.id || (d.building && d.building === from.building)) continue;
    const r = Math.hypot(d.x - from.x, d.z - from.z);
    if (r < RIDE_MIN || r > RIDE_MAX) continue;
    const t = Math.hypot(d.x - at.x, d.z - at.z);
    if (t < bd) { bd = t; best = d; }
  }
  return best;
}

/** Where a door is, said the way someone getting into a car would say it. */
export function placeName(d) {
  if (d.shop && d.label) return d.label;
  if (d.use === 'offices') return 'THE OFFICES';
  return d.label === 'HOUSE' ? 'MY PLACE' : 'MY BUILDING';
}

/**
 * The ride: what it pays, how long it should take and what they say when they get in.
 * @param {{x:number,z:number}} from @param {{x:number,z:number,use:string,label?:string,shop?:any}} to
 * @param {number} k @param {number} [minute] game minute of the day, for what they say
 */
export function makeRide(from, to, k, minute = 720) {
  const dist = Math.hypot(to.x - from.x, to.z - from.z);
  const limit = Math.round(25 + dist / 8.5); // city streets aren't straight, and there are lights
  const fare = Math.round(4 + dist * 0.014);
  const night = minute >= 22 * 60 || minute < 5 * 60;
  const name = placeName(to);
  const lines = to.use === 'home'
    ? (night ? ['HOME, PLEASE. LONG NIGHT.', "TAKE ME HOME. IT'S ON YOUR MAP."] : ["HOME, PLEASE. IT'S ON YOUR MAP.", 'BACK TO ' + name + ', PLEASE.'])
    : to.use === 'offices'
      ? ["THE OFFICES, AND STEP ON IT. I'M LATE.", 'TO THE OFFICES, PLEASE.']
      : ['TO ' + name + ', PLEASE.', name + '. DO YOU KNOW IT? IT\'S ON YOUR MAP.'];
  return { dist, limit, fare, name, line: lines[(k >>> 0) % lines.length] };
}

/**
 * What the fare pays after `t` seconds and `bumps` knocks: the full fare in time, a tip on top
 * for a quick ride with no knocks, 15% off for each knock down to 40%, and less the later it is,
 * down to half at the point they would have got out.
 * @param {{fare:number, limit:number}} ride @param {number} t @param {number} bumps
 */
export function payRide(ride, t, bumps) {
  const knocks = Math.max(0.4, 1 - 0.15 * bumps);
  const late = t <= ride.limit ? 0 : Math.min(1, (t - ride.limit) / (ride.limit * (QUIT - 1)));
  let pay = ride.fare * knocks * (1 - 0.5 * late);
  if (bumps === 0 && t <= ride.limit * 0.75) pay += Math.max(2, ride.fare * 0.3);
  return Math.max(1, Math.round(pay));
}

/** What they say as they get out. */
export function rideLine(ride, t, bumps) {
  if (bumps >= 3) return "YOU DRIVE LIKE A MANIAC. YOU'RE LUCKY I'M PAYING AT ALL.";
  if (t > ride.limit) return bumps ? 'LATE, AND A ROUGH RIDE TOO. HERE.' : "WE'RE LATE, BUT THANKS ANYWAY.";
  if (bumps === 0 && t <= ride.limit * 0.75) return 'SMOOTH AND QUICK. KEEP THE CHANGE.';
  if (bumps) return "WE MADE IT. NO TIP FOR THE BUMPS, THOUGH.";
  return 'THANKS, RIGHT ON TIME.';
}

/** What they shout when the car hits something, by how many times it has. */
export function bumpLine(n) {
  return ['HEY! WATCH IT!', 'ARE YOU TRYING TO KILL US?', "THAT'S IT, NO TIP.", 'LET ME OUT OF THIS DEATH TRAP!'][Math.min(3, Math.max(0, n - 1))];
}

/**
 * Whether the car just hit something: its speed fell faster than any brakes can manage.
 * @param {number} before speed last frame (m/s) @param {number} now speed this frame @param {number} dt
 */
export function isBump(before, now, dt) {
  const drop = before - now;
  return before > 3 && drop > 2.2 && drop / Math.max(dt, 1e-3) > 28;
}

const CHAT = {
  day: ['NICE CAR. DID YOU DO SOMETHING TO THE ENGINE?', 'THEY KEEP DIGGING UP THIS ROAD, EVERY SINGLE YEAR.', 'MY SISTER SAYS I SHOULD LEARN TO DRIVE. NO THANKS.', 'IS IT ALWAYS THIS BUSY AROUND HERE?', 'I HAD A PLAN FOR TODAY. THIS WAS NOT IT.'],
  evening: ['LONG DAY. YOU TOO?', "THERE'S A GOOD DINER DOWN THAT WAY, IF YOU'RE HUNGRY LATER.", 'THE SUNSET OFF THE PORT IS SOMETHING, ISN\'T IT?', 'I CAN NEVER GET A BUS AT THIS HOUR.'],
  night: ['YOU WORK NIGHTS? ME TOO, LATELY.', 'THE CITY IS SO QUIET AT THIS HOUR.', "DON'T TELL ANYONE WHERE YOU PICKED ME UP.", 'I THINK THE BARS JUST CLOSED. LISTEN TO THAT.'],
};

/**
 * Something the fare says on the way, to pass the time; which one is picked by n and the hour.
 * @param {number} n how many things they've said so far @param {number} k the ride's number @param {number} minute game minute of the day
 */
export function chatLine(n, k, minute) {
  const h = minute / 60;
  const list = h >= 22 || h < 5 ? CHAT.night : h >= 17 ? CHAT.evening : CHAT.day;
  return list[((k >>> 0) + n * 3) % list.length];
}

/** Said once, when the promised time runs out. */
export const LATE_LINE = "WE'RE LATE. I SHOULD HAVE TAKEN THE BUS.";
