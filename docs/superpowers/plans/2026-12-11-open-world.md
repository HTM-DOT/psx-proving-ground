# Open World Implementation Plan

> **Status (2026-12-13):** Concluído e aprimorado pela auditoria técnica Ondas 1–4 (Web Worker completo com `streetscape`, sites filtrados por raio em `open_world_map.js`, streaming LOD0/LOD1, NPCs, interiores e minimapa `256×256` a 60 Hz).

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the 170 m CITY CROSSING map with a seeded, procedurally generated 8 × 8 km region (city, suburbs, industry/port, farmland, villages, highways) streamed in chunks around the player, with ambient traffic and a minimap.

**Architecture:** A pure, deterministic generator (`src/world/open/`) turns a seed into data: terrain heightfield → settlements and road graph → lots/objects bucketed per 256 m chunk, plus analytic ground queries. It runs in a Web Worker. A streamer builds merged three.js meshes for chunks near the player (two LODs) and keeps a live, nearby-only `colliders` array. `buildOpenWorldMap` wraps it in the existing map interface, so physics is unchanged.

**Tech Stack:** three.js r128, Vite 8, Vitest 5, plain ES modules (JS + JSDoc, checked by tsc).

**Spec:** `docs/superpowers/specs/2026-12-11-mundo-aberto-design.md`

## Global Constraints

- three.js r128 only; no new runtime dependencies.
- All assets made in code (canvas textures, procedural geometry); nothing downloaded.
- Visible text in English; place names original — no names, layouts, brands or landmarks from GTA or any other game.
- Land region 8 × 8 km; terrain data covers 9 × 9 km (±4500 m); borders are sea (two sides) and mountain ridge (two sides); no wall in the drivable area.
- Same seed → identical world. Seed is a uint32.
- Generation ≤ 3 s on desktop (Node test); load ≤ ~4 s on the reference iPhone (Safari iOS, ~1 GB tab memory), reduced detail on touch screens.
- 60 FPS desktop, ≥ 30 FPS iPhone at 150 km/h in the city; no visible pop-in within ~150 m ahead.
- The map implements the existing interface: `getGroundInfo`, `sampleHeight`, `sampleSurface`, `colliders`, `spawns`, `targetPath`, `zones`, `mapBounds`, `group`, `dispose` (see `buildCityCrossMap`, `src/world/maps_registry.js:1350`). Physics colliders need `{cx, cy, cz, hx, hy, hz, yaw, solid: true}` (`src/vehicle/vehicle_physics.js:1315`).
- Keeps map id `cityCross`; new display name (original, English).
- Keep `psx_pg_survival_best`; crashes, X-ray, survival keep working on this map.
- Local commits only, on branch `feat/open-world`.

## Review Focus

1. Driving faster than chunks stream (200+ km/h, or a teleport via reset) must never leave the car falling through or hitting invisible walls: heights and colliders come from data, not from built meshes. → Task 8 test `teleport 1.5 km: colliders and heights valid on the first update`.
2. Seed input from the user (text, negative, decimals, empty, > 2³²) must become a valid uint32, never NaN or a crash. → Task 6 test `normalizeSeed`.
3. Leaving the map and coming back (or "new seed" twice quickly) must dispose meshes, textures and the worker, and ignore stale worker results. → Task 9 test `dispose then rebuild` + Task 6 test `stale result ignored`.
4. A car in the sea, beyond the ridge, or flipped there must respawn on the nearest road edge, including after Reset. → Task 9 test `respawnPoint` + browser check in Task 12.
5. Ambient traffic when the promotion pool (3 physics cars) is full: further contacts must not crash or freeze cars; the oldest promoted car is released. → Task 11 test `pool full`.

---

### Task 0: Fix colliders that only carry `height`

City buildings and mega-ramp walls are pushed as `{cx, cz, hx, hz, yaw, height}`; physics skips any collider without `solid` (and needs `cy`/`hy`), so cars drive through them today.

**Files:**
- Modify: `src/world/maps_registry.js` (add `normalizeColliders`, call it in `buildMap` before returning)
- Test: `tests/colliders.test.js`

**Interfaces:**
- Produces: `PSXMapsRegistry.normalizeColliders(list: object[]): object[]` — for entries with `height` and no `hy`: `hy = height / 2`, `cy = (groundY ?? 0) + height / 2`, `solid = true`; other entries untouched.

- [ ] **Step 1: Write the failing test** — `normalizeColliders([{cx:0,cz:0,hx:1,hz:1,yaw:0,height:24}])[0]` has `hy === 12`, `cy === 12`, `solid === true`; an entry that already has `hy`/`solid:false` keeps them; `buildMap('megaRamp', ...)` and `buildMap('cityCross', ...)` return only colliders with numeric `cy`, `hy` and boolean `solid` (use the golden test's headless scene/texFactory helpers in `tests/golden-scenarios.js`).
- [ ] **Step 2: Run** `npx vitest run tests/colliders.test.js` — Expected: FAIL (`normalizeColliders` is not a function).
- [ ] **Step 3: Implement** `normalizeColliders` and apply it in `buildMap`.
- [ ] **Step 4: Run** `npx vitest run` — Expected: all pass; if the golden maps snapshot changes, update it only for the added fields and say so in the ledger.
- [ ] **Step 5: Commit** `fix(maps): colliders defined by height are solid (city buildings, mega ramp walls)`

### Task 1: Seeded random and noise

**Files:**
- Create: `src/world/open/rng.js`
- Test: `tests/open-rng.test.js`

**Interfaces:**
- Produces:
  - `makeRng(seed: number): () => number` — mulberry32, returns [0,1).
  - `hash2i(x: number, z: number, seed: number): number` — uint32.
  - `valueNoise2(x: number, z: number, seed: number): number` — smooth, [0,1].
  - `fbm2(x: number, z: number, seed: number, octaves: number): number` — [0,1].

- [ ] **Step 1: Test** — two `makeRng(42)` sequences of 1000 are equal; `makeRng(42)` ≠ `makeRng(43)` in the first 5 values; all values in [0,1); `valueNoise2` continuous (|f(x)−f(x+0.001)| < 0.01 over 1000 samples) and within [0,1]; `fbm2` mean over a 200×200 grid between 0.35 and 0.65.
- [ ] **Step 2: Run** `npx vitest run tests/open-rng.test.js` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(open-world): seeded rng and value noise`

### Task 2: Terrain heightfield

**Files:**
- Create: `src/world/open/terrain.js`
- Test: `tests/open-terrain.test.js`

**Interfaces:**
- Consumes: Task 1.
- Produces: `generateTerrain(seed: number, opts?: {res?: number}): Terrain` where `Terrain = { half: 4500, res: number, seaLevel: 0, heights: Float32Array, coast: {east: true, south: true}, sample(x: number, z: number): number }` — bilinear sample; `res` default 512 cells across 9 km.

Layout (fixed sides so tests can check them): sea beyond x > 3600 and z > 3600 (heights fall below sea level with a beach band ~60 m); ridge rises to ≥ 150 m beyond x < −3600 and z < −3600; central basin within 1500 m of (0,0) flat (±3 m); rolling hills elsewhere (amplitude ≤ 40 m).

- [ ] **Step 1: Test** — finite everywhere on a 100×100 grid; `sample(4300, 0) < 0` and `sample(0, 4300) < 0`; `sample(-4300, 0) > 150` and `sample(0, -4300) > 150`; max−min within 1200 m of origin ≤ 6 m; deterministic for seed 7; differs between seeds 7 and 8 in the hills (somewhere |Δ| > 2 m).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(open-world): terrain with basin, coast and ridge`

### Task 3: Settlements and road graph

**Files:**
- Create: `src/world/open/roads.js`
- Test: `tests/open-roads.test.js`

**Interfaces:**
- Consumes: `Terrain` (Task 2), Task 1.
- Produces: `generateRoads(terrain: Terrain, seed: number): RoadNet` where
  - `RoadNet = { nodes: {id: number, x: number, z: number}[], edges: Edge[], settlements: Settlement[] }`
  - `Edge = { id: number, a: number, b: number, kind: 'highway'|'ring'|'avenue'|'street'|'rural'|'dirt', width: number, pts: {x: number, z: number}[] }` — `pts` is the centreline polyline from node a to node b.
  - `Settlement = { name: string, kind: 'metro'|'village'|'port'|'industry', x: number, z: number, radius: number }`
  - Widths: highway 16, ring 14, avenue 12, street 8, rural 7, dirt 5 (metres).

Approach: metro at origin; 3–4 villages on land with slope < 5% at least 1800 m apart and from the metro; port on the east coast; industry between metro and port. Highways: least-cost path on a 64 m grid (cost = distance + slope penalty, water forbidden), then Chaikin-smoothed. Ring at r ≈ 1400 m. Metro streets: jittered grid, block 80 m near the centre growing to 120 m at the edge; villages: main street plus 2–4 cross streets. Rural roads connect villages and farms; dirt roads to farmsteads. Names come from an original word list in this file (e.g. combinations like "Ashford", "Pine Hollow", "Redwater"), metro named per seed.

- [ ] **Step 1: Test** for seed 1234 —
  - graph connected (BFS from node 0 reaches all nodes);
  - every settlement has a node within its radius;
  - no edge point is in the sea (`terrain.sample < 0.5`);
  - highway grade between consecutive pts ≤ 0.08;
  - counts: ≥ 3 villages, ≥ 150 street edges in the metro;
  - deterministic (JSON of nodes/edges identical across two runs);
  - all names in English ASCII, unique.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(open-world): settlements and connected road network`

### Task 4: Lots, buildings, vegetation and props per chunk

**Files:**
- Create: `src/world/open/lots.js`
- Test: `tests/open-lots.test.js`

**Interfaces:**
- Consumes: Tasks 1–3.
- Produces: `generateLots(terrain: Terrain, roads: RoadNet, seed: number, detail: 'high'|'low'): ChunkIndex` where
  - `ChunkIndex = { size: 256, get(cx: number, cz: number): ChunkData | undefined, keys(): string[] }`, chunk key `cx + ',' + cz` with `cx = Math.floor(x / 256)`.
  - `ChunkData = { buildings: Building[], trees: {x,z,s}[], props: Prop[], fields: {x,z,hx,hz,yaw,crop}[], sites: Site[] }`
  - `Building = { x, z, hx, hz, yaw, h, kind: 'tower'|'midrise'|'house'|'shed'|'warehouse'|'barn'|'silo'|'station' }`
  - `Prop = { x, z, yaw, kind: 'streetlight'|'trafficlight'|'sign'|'fence'|'cone'|'barrel'|'container'|'crane'|'tank', label?: string }`
  - `Site = { x, z, kind: 'construction'|'yard'|'plaza', radius }` — the places the existing gadgets go (Task 10).

Density: tower heights 40–110 m within 600 m of the metro centre, midrise 12–30 m to 1400 m, houses (5–8 m, yard and fence) to the metro edge; industry warehouses/tanks; port containers/cranes; highway stations every ~2 km; farms (barn, silo, fields) on rural land; trees in clusters off-road. `detail: 'low'` halves trees, fields and props.

- [ ] **Step 1: Test** for seed 1234 —
  - no building OBB overlaps any road corridor (edge polyline buffered by width/2 + 1 m);
  - no two buildings overlap;
  - mean tower+midrise height within 600 m > 2 × mean within 1200–1400 m;
  - there is ≥ 1 barn and ≥ 1 silo, ≥ 1 container, ≥ 1 `station`;
  - ≥ 1 site of each kind;
  - `low` has ≤ 60% of the trees of `high`;
  - deterministic.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** (spatial hash of road segments for the overlap checks).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(open-world): lots, buildings, farms, vegetation and props`

### Task 5: Ground queries

**Files:**
- Create: `src/world/open/ground.js`
- Test: `tests/open-ground.test.js`

**Interfaces:**
- Consumes: Tasks 2–4.
- Produces: `makeGround(terrain, roads, lots): Ground` where `Ground = { sampleHeight(x, z): number, sampleSurface(x, z): 'asphalt'|'concrete'|'dirt'|'sand'|'water', getGroundInfo(x, z): {height, normal: {x,y,z}, surface, grip}, nearestRoadPoint(x, z): {x, z, yaw, edgeId} }`.

Rules: roads flatten the terrain along their centreline with a smooth shoulder (blend over 6 m beyond the edge); building lots are flat at their centre height; surface = asphalt on paved roads, dirt on dirt roads/fields/grass, concrete in metro lots and sidewalks, sand on the beach band, water below sea level. Grip: asphalt 1.0, concrete 0.94, dirt 0.78, sand 0.7, water 0.3. Normal from central differences (0.5 m).

- [ ] **Step 1: Test** —
  - a point on a highway centreline is `asphalt`, a dirt-road centreline is `dirt`;
  - height across any road edge changes ≤ 0.35 m per 0.5 m step (sample 200 random edge crossings);
  - a beach point is `sand`, a sea point is `water`;
  - normal is unit length;
  - `nearestRoadPoint` from a point in the sea returns a point on land within 2 km;
  - 100 000 `getGroundInfo` calls take < 400 ms in Node.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(open-world): ground height, surface and road snapping`

### Task 6: Region entry point, worker and seed handling

**Files:**
- Create: `src/world/open/region.js`, `src/world/open/region.worker.js`
- Test: `tests/open-region.test.js`

**Interfaces:**
- Consumes: Tasks 1–5.
- Produces:
  - `normalizeSeed(v: unknown): number` — uint32; numeric strings parsed; other strings hashed; empty/NaN → 1.
  - `generateRegion(seed: number, detail: 'high'|'low'): Region` with `Region = { seed, detail, terrain, roads, lots, ground, hash: string }`.
  - `loadRegion(seed: number, detail): Promise<Region>` — runs generation in `region.worker.js` (Vite `new Worker(new URL(...), {type: 'module'})`), rebuilds `ground` on the main thread from transferred data, caches by `seed + detail` for the session; falls back to synchronous generation if Workers are unavailable.
  - Each `loadRegion` call has a ticket; a result for an outdated ticket is discarded.

- [ ] **Step 1: Test** —
  - `normalizeSeed('abc')` is a stable uint32;
  - `normalizeSeed(-5)`, `normalizeSeed(1.7)`, `normalizeSeed('')`, `normalizeSeed(2 ** 40)` are all integers in [0, 2³²);
  - `generateRegion(1234,'high').hash === generateRegion(1234,'high').hash` and differs for 1235;
  - `generateRegion(1234,'high')` completes in < 3000 ms;
  - stale result ignored: with a fake worker factory, two calls → only the second resolves the active region.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS (if the timing fails, profile before raising the limit; the limit is a spec value).
- [ ] **Step 5: Commit** `feat(open-world): region generation, worker loading and seed normalization`

### Task 7: Chunk meshes (two LODs)

**Files:**
- Create: `src/world/open/chunk_mesh.js`, `src/world/open/materials.js`
- Test: `tests/open-chunk-mesh.test.js`

**Interfaces:**
- Consumes: `Region` (Task 6); `makePSXMaterial` and texture helpers from `src/render/psx_pipeline.js` (as `maps_registry.js` uses them).
- Produces:
  - `createOpenMaterials(texFactory): OpenMaterials` — shared, created once per map build: asphalt (with lane marking texture), dirt, grass, sand, sea, concrete, building facades (3–4 window-grid canvas textures by kind), roof, wood, metal, foliage, crop (3 colours).
  - `buildChunk(region: Region, cx: number, cz: number, lod: 0|1, mats: OpenMaterials): THREE.Group` — terrain patch (64×64 grid at LOD0, 16×16 at LOD1, vertex heights from `ground.sampleHeight`), road ribbons from edge polylines clipped to the chunk, buildings merged per material, trees/props as InstancedMesh at LOD0 (trees as crossed quads at LOD1, props omitted), highway signs with place names on canvas.
  - `disposeChunk(group: THREE.Group): void` — disposes geometries only (materials are shared).

- [ ] **Step 1: Test** (headless three, no renderer) for the metro-centre chunk and a farm chunk of seed 1234 —
  - LOD0 group has ≤ 24 meshes/instanced meshes;
  - total vertices LOD0 ≤ 60 000 and LOD1 ≤ 8 000;
  - every terrain vertex y equals `ground.sampleHeight` at its x,z (±0.01);
  - `disposeChunk` calls `dispose` on every geometry (spy).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** (merge with `BufferGeometryUtils.mergeBufferGeometries` from `three/examples/jsm/utils/BufferGeometryUtils.js`, already shipped with three 0.128).
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(open-world): chunk meshes with two levels of detail`

### Task 8: Streamer and live colliders

**Files:**
- Create: `src/world/open/streamer.js`
- Test: `tests/open-streamer.test.js`

**Interfaces:**
- Consumes: Tasks 6–7.
- Produces: `createStreamer(region, parent: THREE.Object3D, mats, opts?: {lod0Radius?: number, lod1Radius?: number, buildsPerUpdate?: number}): Streamer` with `Streamer = { colliders: object[], update(x: number, z: number, heading: number): void, loadedCount(): number, dispose(): void }`.
  - Defaults: desktop lod0Radius 320 m, lod1Radius 900 m, buildsPerUpdate 2; touch 220 / 600 / 1.
  - Build order: nearest first, chunks ahead (heading cone) before chunks behind.
  - `colliders` is the same array object for the streamer's life, refilled in place when the player's chunk changes: buildings (and solid props: containers, tanks, silos) from the 3×3 chunks around the player, shaped `{cx, cy, cz, hx, hy, hz, yaw, solid: true, label}` with `cy` from ground height.

- [ ] **Step 1: Test** with seed 1234 —
  - after `update(0,0,0)` every collider is within 400 m of the origin and has numeric `cy`/`hy` and `solid === true`;
  - each `update` builds ≤ `buildsPerUpdate` chunks;
  - after enough updates, all chunks within lod0Radius are LOD0;
  - teleport 1.5 km: colliders and heights valid on the first update (colliders near the new point, before any mesh is built);
  - `colliders` keeps object identity;
  - `dispose` empties the parent and the collider list.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Commit** `feat(open-world): chunk streamer with nearby-only colliders`

### Task 9: Open-world map in the registry

**Files:**
- Create: `src/world/open/open_world_map.js`
- Modify: `src/world/maps_registry.js` (cityCross entry → open world; `buildMap('cityCross')` delegates; MAP_LIST name/shortName), `src/main.js` (call `track.update` each frame; out-of-bounds respawn; loading overlay while the region loads), `tests/golden.test.js` / golden snapshot for cityCross (replace with interface checks)
- Test: `tests/open-world-map.test.js`

**Interfaces:**
- Consumes: Tasks 5–8.
- Produces:
  - `buildOpenWorldMap(scene, texFactory, opts: {seed: number, detail: 'high'|'low', region: Region}): Track` — the existing map interface plus:
    - `update(playerX, playerZ, playerYaw, dt): void` — drives the streamer, refreshes `spawns.aiSpawns` and `targetPath`.
    - `respawnPoint(x, z): {x, y, z, yaw}` — nearest road point, on asphalt, facing along the road.
    - `isOutOfBounds(x, y, z): boolean` — true when in water deeper than 1.2 m, beyond the ridge crest (x < −3900 or z < −3900), or past the hard limit ±4400.
  - `mapBounds` = ±4400; `zones` = settlements (name, x, z, radius); `spawns.player` = metro centre road point; `spawns.aiSpawns` = 4 road points 150–400 m from the last `update` position; `targetPath` = a road route of ~2 km starting near the player.
  - Region loading is async: `switchMap('cityCross')` in `main.js` shows a "LOADING" overlay, awaits `loadRegion(seed, detail)`, then builds. The seed persists in `localStorage['psx_pg_world_seed']` (default 1234).
  - In `main.js`, each frame on this map: `track.update(...)`; if `track.isOutOfBounds(player)` for > 1.0 s → fade and respawn at `track.respawnPoint`; Reset (`resetAll`) on this map also uses `respawnPoint` of the current position instead of the fixed spawn.

- [ ] **Step 1: Test** —
  - the built track has every interface field and the two new methods;
  - `spawns.player` sits on `asphalt`;
  - after `update(800, 300, 0, 0.016)` all `aiSpawns` are 150–400 m away and on roads;
  - `respawnPoint(4300, 0)` (sea) returns a land road point;
  - `isOutOfBounds` true at (4300, −5, 0), false at the metro centre;
  - dispose then rebuild: dispose empties `group` and `colliders`, a second build with the same region works.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement** (and update the golden cityCross snapshot to the new interface checks; ledger the change).
- [ ] **Step 4: Run** `npx vitest run` — Expected: all pass.
- [ ] **Step 5: Browser check** (`npm.cmd run dev`, pane visible): switch to the map from the sandbox menu; drive from the centre to the coast and into the sea; confirm respawn on the road; 0 console errors. Screenshot to `docs/screenshots/after/open-world-*.jpg`.
- [ ] **Step 6: Commit** `feat(open-world): procedural region replaces City Crossing`

### Task 10: View distance, horizon style and gadgets on the open map

**Files:**
- Modify: `src/render/psx_pipeline.js` (export `setViewDistance(far, fogNear, fogFar)`), `src/render/horizon.js` (add `cityCross` open-world style: ridge west/north, sea east/south), `src/world/sandbox_weather.js` (fog presets scale relative to the map's base fog instead of absolute values), `src/world/open/open_world_map.js` (fill `propSpawns` / `gadgetSpawns` from `Site`s near the player on `update`), `src/main.js` (call `setViewDistance` on map switch: open world far 900, fog 120–820; others restore 240, 48–195)
- Test: `tests/view-distance.test.js`, extend `tests/horizon.test.js`

**Interfaces:**
- Consumes: Task 9.
- Produces: `setViewDistance(far: number, fogNear: number, fogFar: number): void` on the pipeline object returned by `setupRenderer`.

- [ ] **Step 1: Test** — `setViewDistance(900,120,820)` sets `camera.far === 900` and calls `updateProjectionMatrix`, `scene.fog.near/far === 120/820`; a weather preset applied on top scales fog proportionally (heavy fog preset at base 820 gives far < 820 × 0.5); horizon has a `cityCross` style whose layers stay within 0..1 (existing horizon tests cover new styles).
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Browser check:** fog/visibility on open world vs proving ground; weather presets still work on both; barrels/ramps appear at a construction site. 0 errors.
- [ ] **Step 6: Commit** `feat(open-world): long view distance, horizon and gadgets at sites`

### Task 11: Ambient traffic with promotion to physics

**Files:**
- Create: `src/world/open/traffic.js`
- Modify: `src/main.js` (create on open map, update each frame, promotion callback builds a VehicleSim + visuals the way `ai_fleet.js spawnOne` does, steps promoted cars with the AI sims, releases them when > 250 m away and stopped)
- Test: `tests/open-traffic.test.js`

**Interfaces:**
- Consumes: `RoadNet`, `Ground` (Tasks 3, 5); `VehicleModels.buildVehicleVisuals`, `VehiclePhysics.VehicleSim` via `registry`.
- Produces: `createTraffic(region, scene, opts: {count: number, onPromote: (car: {x, z, yaw, speed, specKey}) => boolean}): Traffic` with `Traffic = { update(playerX, playerZ, dt, playerSim): void, cars(): ReadonlyArray<{x, z, yaw, speed}>, dispose(): void }`.
  - Count: desktop 40, touch 16. Cars spawn on lanes (right-hand traffic, lane offset width/4) 120–450 m from the player, preferring ahead; despawn beyond 500 m.
  - Kinematic: follow edge polylines at the edge kind's speed (highway 30 m/s, ring/avenue 16, street 11, rural 20, dirt 9), pick a random outgoing edge at nodes, slow to a stop for 1.5 s at nodes with ≥ 3 edges, keep 12 m gap to the car ahead in the same lane.
  - Render: 3 low-poly body shapes as InstancedMesh, per-instance colour, wheels baked.
  - Promotion: when the player's OBB (or a promoted car's) comes within 0.6 m of a traffic car, call `onPromote`; on `true` the kinematic car is removed. Pool max 3 in `main.js`; when full, the oldest promoted car is released (disposed) to make room.

- [ ] **Step 1: Test** (no renderer; fake scene) —
  - after 600 updates of 1/60 s every car is within 0.5 m of its lane line;
  - after each update no car is farther than 500 m from the player;
  - newly spawned cars are ≥ 120 m from the player;
  - two cars in the same lane never get closer than 8 m;
  - pool full: with `onPromote` returning `false`, a contact leaves the car kinematic and nothing throws;
  - deterministic with a seeded rng.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Browser check:** drive into traffic; the hit car crumples and tumbles (physics), others keep flowing; FPS at 150 km/h on desktop ≥ 60 (frame deltas over 10 s, pane visible).
- [ ] **Step 6: Commit** `feat(open-world): ambient traffic that turns into physics cars on contact`

### Task 12: AI modes and survival on the open map

**Files:**
- Modify: `src/game/ai_fleet.js` (ensure `rebuildFleet` re-reads `track.spawns.aiSpawns` after `track.update`), `src/game/survival_and_photomode.js` (waves spawn from `track.spawns.aiSpawns` when the track has `update`), `src/main.js` (`resetAll` on this map respawns at `respawnPoint`)
- Test: `tests/open-ai-spawns.test.js`

**Interfaces:**
- Consumes: Task 9 (`spawns.aiSpawns` refreshed by `update`).

- [ ] **Step 1: Test** — with a stub open track whose `update` moved to (1500, −800): `getSpawnForIndex(track, i)` for i = 0..3 returns points 150–400 m from (1500, −800); survival wave spawn positions on this track are within 450 m of the player.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Browser check:** POLICE mode 2 cars on the open map: they arrive from nearby roads and chase; Reset puts the player on the nearest road; survival best still shows. 0 errors.
- [ ] **Step 6: Commit** `feat(open-world): AI modes and survival spawn near the player`

### Task 13: Minimap, map screen and seed controls

**Files:**
- Create: `src/ui/minimap.js`
- Modify: `src/main.js` (HUD minimap on this map only), `src/world/sandbox_weather.js` (map tab: "MAP VIEW" button, seed field, "NEW SEED"), `src/styles.css`
- Test: `tests/minimap.test.js`

**Interfaces:**
- Consumes: `Region` (roads, settlements, terrain).
- Produces:
  - `worldToMap(x: number, z: number, sizePx: number): {u: number, v: number}` — ±4500 m → [0, sizePx].
  - `renderRegionMap(region: Region, sizePx: number): HTMLCanvasElement` — sea, land shaded by height, roads by kind (highway thickest), settlement names.
  - `createMinimap(region, hudRoot): {update(x, z, yaw): void, openFullMap(): void, closeFullMap(): void, dispose(): void}` — 150 px round minimap rotating with the car (90 px on touch), full-screen map with player arrow and names; Escape or tap closes.

- [ ] **Step 1: Test** — `worldToMap(-4500,-4500,512)` is (0,0), `(4500,4500)` is (512,512), `(0,0)` is (256,256); monotonic in x and z.
- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Implement.**
- [ ] **Step 4: Run** — Expected: PASS.
- [ ] **Step 5: Browser check:** minimap rotates and tracks the car; MAP VIEW opens/closes; typing a seed and NEW SEED rebuild the world (old meshes gone: `renderer.info.memory.geometries` returns to a similar count). 0 errors.
- [ ] **Step 6: Commit** `feat(open-world): minimap, full map and seed controls`

### Task 14: Phone quality and final verification

**Files:**
- Modify: `src/main.js` (pass `detail: touch ? 'low' : 'high'`, streamer touch radii, traffic count), `README.md` (open world section, seed), `docs/screenshots/after/`
- Test: run the full suite.

- [ ] **Step 1:** Wire the touch detail settings (from `isTouchDevice`, `src/input/touch.js`).
- [ ] **Step 2: Run** `npx vitest run`, `npx tsc -p .`, `npx eslint src`, `npx vite build`, `node tools/zip.mjs` — Expected: all clean; zip contains the worker chunk.
- [ ] **Step 3: Browser check, mobile emulation 375×812:** load time to first drivable frame (from switchMap to first `update`), FPS while driving through the city for 20 s with touch controls; record numbers in the ledger. Real-iPhone numbers are the owner's to measure.
- [ ] **Step 4: Browser check, desktop:** drive centre → highway → village → farmland → coast at 150 km/h; note any pop-in within 150 m; screenshots of each region.
- [ ] **Step 5:** Final whole-branch review by a fresh critic agent (most capable model) with this plan, the spec, the ledger rulings and the Review Focus list; fix Critical/Important with a failing test first.
- [ ] **Step 6: Commit** `feat(open-world): phone quality, docs and screenshots`
