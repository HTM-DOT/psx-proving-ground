# Base do projeto e limpa de bugs — Implementation Plan

> **Status (2026-12-13):** Concluído e consolidado no repositório (ES modules `.js` + JSDoc/`checkJs`, inglês unificado, builds Vite/itch.io e correções pós-auditoria Ondas 1–4).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn `reference/grouder.html` into a Vite project with one ES module per original module, English text, lint/typecheck/tests, an itch.io-ready build, and zero known bugs, without changing how the game looks or drives.

**Architecture:** A one-shot Node script (`tools/split-modules.mjs`) cuts the single HTML at its `// --- MODULE: x.js ---` markers and rewrites only the wrappers. A shared `registry` object stands in for `globalThis`, so every module's lookups keep working unchanged while no `window.PSX*` globals remain. Golden values captured from the original code in Node prove the split changed nothing.

**Tech Stack:** Node 24, Vite, three@0.128.0, ESLint 9 (flat config), TypeScript (`allowJs` + `checkJs`), @types/three@0.128, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-11-psx-grande-atualizacao-design.md` (stages 1 and 2). Stage 3 (a–d) gets its own plans after this one ships.

## Global Constraints

- three.js pinned to exactly `0.128.0`; no CDN script tags remain.
- Vite `base: './'`: the build must run from a subfolder or iframe (itch.io) and from GitHub Pages.
- All visible text in English only; no translation system.
- localStorage key `psx_pg_survival_best` keeps its name and format.
- No BeamNG references anywhere in `src/`, `index.html` or the built output.
- Stage 1 must not change how the game looks or drives; visual changes start in stage 3.
- `reference/grouder.html` is read-only; the copy in Downloads is never touched.
- 60 FPS on desktop; zero console errors in the playtest script.

## Review Focus

1. **A player who already has a survival record:** it still shows after the update. Test in Task 6 (localStorage key unchanged).
2. **The game hosted in a subfolder or iframe (itch.io):** it loads with no 404s. Verify in Task 7 by serving `dist/` under `/sub/`.
3. **Playing offline:** no request leaves localhost. Verify in Task 7 with the network log of the playtest.
4. **A narrow window:** the HUD does not overlap. Verify in Task 4 with the playtest overlap helper at 640/800/1280.
5. **First key or click:** audio still starts (the AudioContext unlock). Verify in Task 4: after a click, `audio` is running.

## File Structure

```
package.json, vite.config.js, eslint.config.js, tsconfig.json, .gitignore
index.html                      # head + HUD markup from the original, <script type="module" src="./src/main.js">
src/styles.css                  # original <style> block (includes the narrow-HUD fix)
src/registry.js                 # export const registry = {}  (stands in for globalThis)
src/render/*.js, src/world/*.js, src/vehicle/*.js, src/game/*.js, src/audio/*.js   # one file per original module
src/main.js                     # was hud_and_main.js; imports every module in the original order
src/shared/math.js              # identical helpers only (Task 5)
tools/split-modules.mjs         # one-shot splitter, kept as the record of the conversion
tools/capture-golden.mjs        # runs original modules in Node and writes tests/golden/*.json
tools/zip.mjs                   # dist/ -> psx-proving-ground-web.zip
tests/golden/*.json, tests/*.test.js
```

Module → folder mapping (file name = original name):

- `render/`: psx_pipeline, volumetric_atmosphere, realism_fx, volumetric_smoke_and_replay
- `world/`: proving_ground, maps_registry, world_props, world_hazards_and_walls, world_extras_and_tornado, sandbox_weather
- `vehicle/`: vehicle_models, vehicle_physics, cockpit_view, winch_and_tether, crash_cam_and_thermal
- `game/`: ai_fleet, survival_and_photomode
- `audio/`: audio_engine
- `src/main.js`: hud_and_main

Export names per module (what each put on `root`/`window`):

| Module | Export names |
|---|---|
| psx_pipeline | PSXPipeline |
| proving_ground | ProvingGround |
| maps_registry | PSXMapsRegistry |
| world_props | PSXWorldProps |
| world_hazards_and_walls | PSXWorldHazards |
| vehicle_models | VehicleModels, PSXVehicleModels, VEHICLE_SPECS, VEHICLE_ORDER |
| vehicle_physics | VehiclePhysics, PSXVehiclePhysics |
| audio_engine | AudioEngine |
| cockpit_view | PSXCockpitView |
| ai_fleet | PSXAIFleet |
| sandbox_weather | PSXSandboxWeather |
| realism_fx | PSXRealismFX |
| volumetric_smoke_and_replay | PSXVolumetricAndReplay |
| crash_cam_and_thermal | PSXCrashCamThermal |
| winch_and_tether | PSXWinchTether |
| world_extras_and_tornado | PSXWorldExtras |
| volumetric_atmosphere | PSXVolumetricAtmosphere |
| survival_and_photomode | PSXSurvivalAndPhoto |

---

### Task 1: Tooling and golden values

**Files:**
- Create: `package.json`, `vite.config.js`, `eslint.config.js`, `tsconfig.json`, `.gitignore`, `tools/capture-golden.mjs`, `tests/golden/*.json`

**Interfaces:**
- Produces: npm scripts `dev`, `build`, `preview`, `lint`, `typecheck`, `test`, `zip`; golden JSON files `{ cases: [{ input, output }] }`.

- [ ] **Step 1: Install the dev dependencies** (`vite`, `vitest`, `eslint`, `@eslint/js`, `globals`, `typescript`, `@types/three@0.128.0`) and `three@0.128.0` as a dependency, with exact versions saved.
- [ ] **Step 2: Write `tools/capture-golden.mjs`.** It extracts `proving_ground.js`, `maps_registry.js` and `vehicle_physics.js` from `reference/grouder.html`, sets `globalThis.THREE` to three, evaluates them, and records:
  - `ProvingGround.getGroundInfo(x, z)` on an 11×11 grid over −130..130 m;
  - each map's ground function in `PSXMapsRegistry` on the same grid;
  - if `VehiclePhysics.VehicleSim` constructs without the DOM: `sedan90` at rest, 600 steps of 1/60 s, position and velocity every 100 steps.
  It skips any part that needs the DOM and logs which parts it skipped.
- [ ] **Step 3: Run it.** Run: `node tools/capture-golden.mjs`. Expected: `tests/golden/*.json` written, with the list of skipped parts printed.
- [ ] **Step 4: Commit.** Message: `chore: tooling and golden values from the original game`.

### Task 2: Split the modules

**Files:**
- Create: `tools/split-modules.mjs`, `index.html`, `src/styles.css`, `src/registry.js`, the 18 module files, `src/main.js`

**Interfaces:**
- Produces:
  - `src/registry.js` exports `registry`.
  - Each module file `export default`s its first export name from the table.
  - `vehicle_models.js` also exports `VEHICLE_SPECS` and `VEHICLE_ORDER` as named exports.

- [ ] **Step 1: Write `tools/split-modules.mjs`.** It applies these rules and nothing else:
  1. The `<style>` content goes to `src/styles.css`. The HTML head and body markup go to `index.html`. The three CDN tag and the inline script are replaced by `<link rel="stylesheet" href="./src/styles.css">` and `<script type="module" src="./src/main.js">`.
  2. Each module body is prefixed with `import * as THREE from 'three';` (only if it uses `THREE.`) and with `import { registry } from '<rel>/registry.js';`.
  3. Replace the root expression `typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this)` with `registry`.
  4. Replace `window.<Name>` and `globalThis.<Name>` with `registry.<Name>` for every name in the table.
  5. Replace bare `typeof <Name> !== 'undefined'` and bare `<Name>.` reads with `registry.<Name>`.
  6. Replace a local alias of globalThis (`const g = globalThis…`) inside modules with `registry`.
  7. Append `export default registry.<FirstName>;`.
  8. `main.js` imports all modules in the original order, as side-effect imports, before its own code.
- [ ] **Step 2: Run it.** Run: `node tools/split-modules.mjs`. Expected: 19 files under `src/`, plus `index.html` and `styles.css`.
- [ ] **Step 3: Check that no global module lookup remains.** Run: `rtk grep -nE "(window|globalThis)\.(PSX|Vehicle|Proving|Audio)" src`. Expected: no matches.
- [ ] **Step 4: Build.** Run: `npx vite build`. Expected: build succeeds.
- [ ] **Step 5: Commit.** Message: `refactor: split grouder.html into ES modules`.

### Task 3: Golden tests

**Files:**
- Create: `tests/golden.test.js`

- [ ] **Step 1: Write the test.** `golden.test.js` imports the split `proving_ground.js`, `maps_registry.js` and `vehicle_physics.js`, replays every case in `tests/golden/*.json`, and asserts `toEqual(output)`. It also asserts that no output contains `NaN`.
- [ ] **Step 2: Run it.** Run: `npx vitest run`. Expected: all cases pass. A mismatch means the split changed behavior: fix the splitter rule, not the golden file.
- [ ] **Step 3: Commit.** Message: `test: golden values match the original game`.

### Task 4: Game boots and plays the same

- [ ] **Step 1: Start the game** through `npm run dev` in the Browser pane (launch.json entry `dev`).
- [ ] **Step 2: Run the playtest skill script.** It covers the 8 vehicles, the 18 hotkeys, 20 barrels, and the HUD overlap at 640/800/1280. Expected:
  - zero console errors except the known `wp` bug;
  - ~60 FPS;
  - no overlaps;
  - after a click, the audio context is `running`.
- [ ] **Step 3: Compare the start screen** with `reference/grouder.html` served by the playtest skill. Expected: identical scene; the terrain uses PSX materials (not a flat fallback).
- [ ] **Step 4: Commit any splitter fixes.**

### Task 5: Shared math helpers

**Files:**
- Create: `src/shared/math.js`, `tools/find-duplicates.mjs`
- Modify: the modules that hold identical copies

- [ ] **Step 1: Write `tools/find-duplicates.mjs`.** It lists top-level functions with the same name, and their bodies after whitespace normalization.
- [ ] **Step 2: Move only byte-identical functions** to `src/shared/math.js` as named exports, and import them where they were. Functions with the same name but a different body stay where they are.
- [ ] **Step 3: Verify.** Run: `npx vitest run && npx vite build`, then repeat Task 4 Step 2. Expected: pass.
- [ ] **Step 4: Commit.** Message: `refactor: share identical math helpers`.

### Task 6: English text and brand cleanup

**Files:**
- Modify: `index.html`, every `src/` file with visible Portuguese strings

- [ ] **Step 1: List the visible strings.** Grep for Portuguese strings in DOM text, `textContent`/`innerText`/`innerHTML` assignments, `fillText` calls, and HUD label tables.
- [ ] **Step 2: Translate them to English in place.** Set `lang="en"` and the title to `PSX Proving Ground — Crash Test Sandbox`. Keep zone, map and vehicle ids unchanged; only the display labels change.
- [ ] **Step 3: Remove the brand references.**
  - `__BEAMNG_PSX_BOOTED__` becomes `__PSX_BOOTED__`.
  - `__BEAMNG_PSX__` becomes `__PSX__`, assigned only when `import.meta.env.DEV`.
  - Remove the BeamNG wording in the texture comment.
- [ ] **Step 4: Write `tests/survival-record.test.js`.** It asserts that the survival module reads and writes `localStorage` key `psx_pg_survival_best` (stub `localStorage`, call its record API, check the key).
- [ ] **Step 5: Verify.** Run: `rtk grep -niE "beamng" src index.html` (expected: no matches), then `rtk grep -nE "[ãçõáéíóúâê]" src index.html` (expected: only comments or none). Run `npx vitest run` and the playtest.
- [ ] **Step 6: Commit.** Message: `feat: English UI and brand cleanup`.

### Task 7: Build, zip and hosting checks

**Files:**
- Create: `tools/zip.mjs`, `README.md`
- Modify: `vite.config.js`

- [ ] **Step 1: Set `base: './'`** and write `tools/zip.mjs`, which zips `dist/` into `psx-proving-ground-web.zip` with Node built-ins only.
- [ ] **Step 2: Serve `dist/` under `/sub/`** with a temporary static server. Expected: the game loads with no 404 and no request to a non-localhost host (network log).
- [ ] **Step 3: Write `README.md`** in English: what the game is, the controls, `npm` scripts, and how to upload the zip to itch.io (Kind: HTML, "This file will be played in the browser").
- [ ] **Step 4: Commit.** Message: `build: itch.io-ready zip and README`.

### Task 8: Stage 2 — clean lint and typecheck, fix known bugs

**Files:**
- Modify: whatever the tools flag; `src/main.js` (`handleRealismAndVisualEvents`)
- Test: `tests/realism-events.test.js` if the handler can be reached from Node; otherwise a browser step

- [ ] **Step 1: Run** `npm run lint` and `npm run typecheck`. Record the counts by rule.
- [ ] **Step 2: Fix every `no-undef` and `no-redeclare` error.** Each one is either a real bug like `wp` (fix it) or a missing import (add it).
- [ ] **Step 3: Fix the `wp` bug.** For the realism `glass_shatter` event, use `ev.worldPoint || sim.pos`. Verify: the playtest crash script logs no `wp is not defined`.
- [ ] **Step 4: Typecheck errors.** Fix the real ones. Silence noise from loosely typed objects with JSDoc `@type {any}` at the declaration, never with file-wide `@ts-nocheck`.
- [ ] **Step 5: Investigate 250 km/h at 0 RPM** while airborne after an explosion. Read how the HUD derives speed. If it uses `|vel|` including vertical speed while the wheels are off the ground, decide: speed shown = horizontal speed. Fix only if it is a display bug.
- [ ] **Step 6: Verify.** Run: `npm run lint && npm run typecheck && npx vitest run`. Expected: zero errors. Then run the full playtest.
- [ ] **Step 7: Commit.** Message: `fix: lint/typecheck clean, realism glass event, speed display`.
