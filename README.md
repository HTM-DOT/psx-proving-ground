# PSX Proving Ground

A crash-test sandbox with a late-90s console look. Drive eight vehicles across five maps, smash them into walls, barrels and each other, and watch the soft-body damage, detached parts and mechanical failures pile up.

It runs in any modern desktop browser. Once loaded it needs no install and no network.

## Open region

The OPEN REGION map is a 9 km × 9 km world generated from a seed: a gridded city inside a ring road, villages, a harbour and an industrial works joined by highways and country roads, farms on dirt tracks, a mountain ridge to the west and north and beaches on the east and south coast. The world streams in around the car as you drive, with ambient traffic that turns into full crash-physics cars when you hit it.

- **Minimap:** top right while on the open region. Open the full map from the menu (TAB → OPEN REGION SEED → MAP VIEW); Escape or a tap closes it.
- **Seeds:** type a word or number in the seed field and press APPLY SEED (or Enter), or press NEW SEED for a random world. The seed is remembered between visits. The same seed always builds the same world.
- **Phones and tablets** use a lighter version: shorter view distance, fewer traffic cars and a smaller minimap.
- Drive into the sea or off the edge of the region and you are put back on the nearest road after a second.

Screenshots are in `docs/screenshots/after/open-world-*.jpg`.

## Controls

| Key | Action |
| --- | --- |
| W A S D / arrows | Drive and steer |
| Space | Handbrake (play/pause in replay) |
| 1 – 8 | Pick a vehicle |
| C | Cycle camera views (one is the cockpit) |
| Q / E | Rotate the camera · V re-centers it |
| Tab | Sandbox menu (map, weather, AI, garage, tuning) |
| T | Cycle AI mode (idle, traffic, chase, police, derby) |
| X | X-ray view |
| L | Slow motion |
| R | Repair and reset |
| F | Flip the car upright · in the open city: get out and walk, take a car, enter a door, ask for work at a shop counter, deliver a parcel |
| G | Automatic / manual gearbox · ] and [ shift in manual |
| B | Drop an explosive barrel ahead |
| H | Horn (reels the winch in while it is hooked) |
| U | Hook the winch |
| J | Spike strip |
| Z | Tornado |
| K | Crash cam · I thermal view |
| O | Photo mode · P replay |
| M | Mute |

**Title screen:** the big play button drives; the car, map and gear buttons pick a vehicle, a map and open the sandbox menu (hover or hold a button to see its name). Keyboard: Enter/Space to drive, arrows to change car and map.

**Controller:** right trigger / A accelerate, left trigger / X brake, B or RB handbrake, left stick steer, right stick camera, Y camera, LB X-ray, Start reset, Back slow motion, d-pad up/down car and AI mode. Crashes rumble.

**Phone / tablet:** drag anywhere on the left half to steer (the wheel centres where your finger lands), pedals on the right (gas, brake, handbrake P), round buttons for camera, X-ray and reset.

## Development

Needs Node 20 or newer.

```sh
npm install
npm run dev        # local dev server with hot reload
npm test           # unit and golden-value tests
npm run lint       # ESLint
npm run typecheck  # TypeScript check over the JavaScript sources
npm run build      # production build into dist/
npm run zip        # dist/ -> psx-proving-ground-web.zip
```

The code is in `src/` as ES modules (three.js r128). `reference/grouder.html` is the original single-file version, kept read-only. The golden tests check physics and terrain output against it.

## Publishing on itch.io

1. Run `npm run build && npm run zip`.
2. On itch.io, create a new project and set **Kind of project** to **HTML**.
3. Upload `psx-proving-ground-web.zip` and tick **This file will be played in the browser**.
4. Set the embed size (1280 × 720 works well), turn on **Fullscreen button**, and save.

The build uses relative paths, so it works from any subfolder on other static hosts too.
