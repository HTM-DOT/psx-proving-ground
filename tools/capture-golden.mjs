// Runs the ORIGINAL modules from reference/grouder.html in Node and records their outputs
// as golden values. tests/golden.test.js replays the same scenarios against the split modules.
// Usage: node tools/capture-golden.mjs
//        node tools/capture-golden.mjs --retuned   (pins the cases retuned after the split,
//        tests/golden/retuned.json, from the CURRENT split modules)
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { scenarios } from '../tests/golden-scenarios.js';

const require = createRequire(import.meta.url);

if (process.argv.includes('--retuned')) {
  const { default: ProvingGround } = await import('../src/world/proving_ground.js');
  const { default: PSXMapsRegistry } = await import('../src/world/maps_registry.js');
  await import('../src/vehicle/vehicle_models.js');
  const { default: VehiclePhysics } = await import('../src/vehicle/vehicle_physics.js');
  const real = Math.random;
  const cur = scenarios({ ProvingGround, PSXMapsRegistry, VehiclePhysics }, () => {}, (fn) => { Math.random = fn; });
  Math.random = real;
  const pinned = {
    maps: cur.maps.filter((c) => c.input[0] === 'touge'),
    physics: cur.physics.filter((c) => c.input[0] === 'drive'),
  };
  fs.writeFileSync(new URL('../tests/golden/retuned.json', import.meta.url), JSON.stringify(pinned));
  console.log(`tests/golden/retuned.json: ${pinned.maps.length} touge + ${pinned.physics.length} drive cases`);
  process.exit(0);
}
const src = fs.readFileSync(new URL('../reference/grouder.html', import.meta.url), 'utf8');
const parts = src.split(/\/\/ --- MODULE: (\S+) ---\n/);
const modules = {};
for (let i = 1; i < parts.length; i += 2) modules[parts[i]] = parts[i + 1].split('</script>')[0];

// One shared context, loaded in the original order, so cross-module lookups on the root resolve.
const ctx = vm.createContext({ THREE: require('three'), console, module: { exports: {} } });
const api = {};
for (const name of ['proving_ground.js', 'maps_registry.js', 'vehicle_models.js', 'vehicle_physics.js']) {
  ctx.module = { exports: {} };
  vm.runInContext(modules[name], ctx, { filename: name });
  api[name] = ctx.module.exports;
}

const skipped = [];
const ctxMath = vm.runInContext('Math', ctx);
const out = scenarios(
  {
    ProvingGround: api['proving_ground.js'],
    PSXMapsRegistry: api['maps_registry.js'],
    VehiclePhysics: api['vehicle_physics.js'],
  },
  (what, err) => skipped.push(`${what}: ${err.message}`),
  (fn) => { ctxMath.random = fn; },
);

fs.mkdirSync(new URL('../tests/golden/', import.meta.url), { recursive: true });
for (const [file, cases] of Object.entries(out)) {
  fs.writeFileSync(new URL(`../tests/golden/${file}.json`, import.meta.url), JSON.stringify({ cases }));
  console.log(`tests/golden/${file}.json: ${cases.length} cases`);
}
console.log(skipped.length ? 'skipped:\n  ' + skipped.join('\n  ') : 'skipped: none');
