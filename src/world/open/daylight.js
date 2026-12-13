// The sky follows the city's clock. skyAt() turns a game minute into the atmosphere's dayT
// (0 = full day, 0.5 = golden hour, 1 = night) and the sun's bearing, so the light, the fog,
// the lit windows, the street lamps and the cars' headlights all agree with the time people
// are living by.

const DAY = 24 * 60;
const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

/**
 * @param {number} minute game minutes (any day)
 * @returns {{dayT:number, sunAz:number, dark:number}} sunAz in radians, 0 = east, PI/2 = south, PI = west
 */
export function skyAt(minute) {
  const h = (((minute % DAY) + DAY) % DAY) / 60;
  let dayT;
  if (h >= 7 && h < 17) dayT = 0;
  else if (h >= 17 && h < 19) dayT = 0.5 * smooth(17, 19, h);
  else if (h >= 19 && h < 20.5) dayT = 0.5 + 0.5 * smooth(19, 20.5, h);
  else if (h >= 4.5 && h < 5.75) dayT = 1 - 0.5 * smooth(4.5, 5.75, h);
  else if (h >= 5.75 && h < 7) dayT = 0.5 - 0.5 * smooth(5.75, 7, h);
  else dayT = 1;
  // the sun climbs out of the east at six and sets in the west at seven; at night the moon
  // stands high in the south-east so shapes still read
  const sunAz = h >= 5.5 && h < 19.5 ? Math.PI * ((h - 5.5) / 14) : Math.PI * 0.35;
  return { dayT, sunAz, dark: smooth(0.42, 0.9, dayT) };
}
