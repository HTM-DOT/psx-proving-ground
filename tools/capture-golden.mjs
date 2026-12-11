// Runs the ORIGINAL modules from reference/grouder.html in Node and records their outputs
// as golden values. tests/golden.test.js replays the same scenarios against the split modules.
// Usage: node tools/capture-golden.mjs
import fs from 'node:fs';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { scenarios } from '../tests/golden-scenarios.js';

const require = createRequire(import.meta.url);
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
