// One-shot conversion of reference/grouder.html into the Vite project layout.
// Kept as the record of how src/ was produced; re-running overwrites src/ module files.
// Usage: node tools/split-modules.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname.replace(/^\/(\w:)/, '$1')), '..');
// src/ now carries hand edits: re-splitting would silently overwrite them
if (fs.existsSync(path.join(ROOT, 'src/main.js')) && !process.argv.includes('--force')) {
  console.error('src/ already exists and has hand edits; re-run with --force only to rebuild from reference/.');
  process.exit(1);
}
const html = fs.readFileSync(path.join(ROOT, 'reference/grouder.html'), 'utf8');

const FOLDER = {
  'psx_pipeline.js': 'render', 'volumetric_atmosphere.js': 'render', 'realism_fx.js': 'render',
  'volumetric_smoke_and_replay.js': 'render',
  'proving_ground.js': 'world', 'maps_registry.js': 'world', 'world_props.js': 'world',
  'world_hazards_and_walls.js': 'world', 'world_extras_and_tornado.js': 'world', 'sandbox_weather.js': 'world',
  'vehicle_models.js': 'vehicle', 'vehicle_physics.js': 'vehicle', 'cockpit_view.js': 'vehicle',
  'winch_and_tether.js': 'vehicle', 'crash_cam_and_thermal.js': 'vehicle',
  'ai_fleet.js': 'game', 'survival_and_photomode.js': 'game',
  'audio_engine.js': 'audio',
};
const EXPORTS = {
  'psx_pipeline.js': ['PSXPipeline'], 'proving_ground.js': ['ProvingGround'], 'maps_registry.js': ['PSXMapsRegistry'],
  'world_props.js': ['PSXWorldProps'], 'world_hazards_and_walls.js': ['PSXWorldHazards'],
  'vehicle_models.js': ['VehicleModels', 'PSXVehicleModels', 'VEHICLE_SPECS', 'VEHICLE_ORDER'],
  'vehicle_physics.js': ['VehiclePhysics', 'PSXVehiclePhysics'], 'audio_engine.js': ['AudioEngine'],
  'cockpit_view.js': ['PSXCockpitView'], 'ai_fleet.js': ['PSXAIFleet'], 'sandbox_weather.js': ['PSXSandboxWeather'],
  'realism_fx.js': ['PSXRealismFX'], 'volumetric_smoke_and_replay.js': ['PSXVolumetricAndReplay'],
  'crash_cam_and_thermal.js': ['PSXCrashCamThermal'], 'winch_and_tether.js': ['PSXWinchTether'],
  'world_extras_and_tornado.js': ['PSXWorldExtras'], 'volumetric_atmosphere.js': ['PSXVolumetricAtmosphere'],
  'survival_and_photomode.js': ['PSXSurvivalAndPhoto'],
};
const ALL_NAMES = Object.values(EXPORTS).flat();

// --- 1. HTML shell and CSS ---
const styleMatch = html.match(/<style>\n?([\s\S]*?)\n?\s*<\/style>/);
const cdnTag = /\s*<script src="https:\/\/cdnjs\.cloudflare\.com\/ajax\/libs\/three\.js\/r128\/three\.min\.js"><\/script>/;
const inlineScript = /<script>\n([\s\S]*?)\n\s*<\/script>/;
const scriptBody = html.match(inlineScript)[1];
if (!styleMatch || !cdnTag.test(html)) throw new Error('unexpected HTML shape');

const css = styleMatch[1].replace(/^ {4}/gm, '') + '\n';
const indexHtml = html
  .replace(styleMatch[0], '<link rel="stylesheet" href="./src/styles.css">')
  .replace(cdnTag, '')
  .replace(inlineScript, '<script type="module" src="./src/main.js"></script>');

// --- 2. Modules ---
const ROOT_EXPR = [
  "typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : this)",
  "typeof globalThis !== 'undefined' ? globalThis : (typeof window !== 'undefined' ? window : {})",
  "typeof globalThis !== 'undefined' ? globalThis : window",
];
const parts = scriptBody.split(/\/\/ --- MODULE: (\S+) ---\n/);
if (parts[0].trim()) throw new Error('code before the first module marker');

const written = [];
const mainImports = [];
for (let i = 1; i < parts.length; i += 2) {
  const name = parts[i];
  let code = parts[i + 1].replace(/\s+$/, '') + '\n';
  for (const expr of ROOT_EXPR) code = code.split(expr).join('registry');
  // CommonJS branch is dead in ES modules, and test runners that inject `module` would break on it
  code = code.replace(/\n\s*if \(typeof module !== 'undefined' && module\.exports\) \{\n\s*module\.exports = api;\n\s*\}/g, '');
  for (const n of ALL_NAMES) {
    code = code.replace(new RegExp(`\\b(?:window|globalThis)\\.${n}\\b`, 'g'), `registry.${n}`);
    // bare global lookups such as `typeof PSXPipeline` / `PSXPipeline.x`, but not local declarations
    if (!new RegExp(`\\b(?:const|let|var|class|function)\\s+${n}\\b`).test(code)) {
      code = code.replace(new RegExp(`(^|[^.\\w$'"])${n}\\b`, 'gm'), `$1registry.${n}`);
    }
  }

  const isMain = name === 'hud_and_main.js';
  const file = isMain ? 'src/main.js' : `src/${FOLDER[name]}/${name}`;
  const rel = isMain ? './registry.js' : '../registry.js';
  const header = [];
  if (/\bTHREE\./.test(code)) header.push("import * as THREE from 'three';");
  header.push(`import { registry } from '${rel}';`);
  if (isMain) {
    for (const imp of mainImports) header.push(`import '${imp}';`);
  } else {
    const [first, ...rest] = EXPORTS[name];
    code += `\nexport default registry.${first};\n`;
    if (name === 'vehicle_models.js') {
      code += 'export const VEHICLE_SPECS = registry.VEHICLE_SPECS;\nexport const VEHICLE_ORDER = registry.VEHICLE_ORDER;\n';
    }
    void rest;
    mainImports.push(`./${FOLDER[name]}/${name}`);
  }
  const out = header.join('\n') + '\n\n' + code;
  fs.mkdirSync(path.dirname(path.join(ROOT, file)), { recursive: true });
  fs.writeFileSync(path.join(ROOT, file), out);
  written.push(file);
}

fs.writeFileSync(path.join(ROOT, 'src/registry.js'),
  '// Stands in for the globalThis the original single-file build registered every module on.\n' +
  '// Modules still look each other up here; direct imports replace these lookups as modules move to TS.\n' +
  'export const registry = {};\n');
fs.writeFileSync(path.join(ROOT, 'src/styles.css'), css);
fs.writeFileSync(path.join(ROOT, 'index.html'), indexHtml);
console.log(`wrote ${written.length} modules + src/registry.js, src/styles.css, index.html`);
