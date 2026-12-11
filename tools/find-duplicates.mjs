// Lists functions declared with the same name in more than one src/ file and groups them by
// body text (whitespace-normalized), so only byte-identical copies get merged into src/shared.
// Usage: node tools/find-duplicates.mjs
import fs from 'node:fs';
import path from 'node:path';

const files = [];
(function walk(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p); else if (p.endsWith('.js')) files.push(p);
  }
})('src');

/** @returns {{name:string, body:string, file:string}[]} */
function functionsIn(file) {
  const src = fs.readFileSync(file, 'utf8');
  const out = [];
  const re = /\bfunction\s+([A-Za-z_$][\w$]*)\s*\(/g;
  let m;
  while ((m = re.exec(src))) {
    let i = src.indexOf('{', m.index), depth = 0, j = i;
    for (; j < src.length; j++) { if (src[j] === '{') depth++; else if (src[j] === '}' && --depth === 0) break; }
    out.push({ name: m[1], body: src.slice(m.index, j + 1).replace(/\s+/g, ' '), file });
  }
  return out;
}

const byName = new Map();
for (const f of files) for (const fn of functionsIn(f)) {
  if (!byName.has(fn.name)) byName.set(fn.name, []);
  byName.get(fn.name).push(fn);
}
for (const [name, list] of [...byName].sort()) {
  if (new Set(list.map((x) => x.file)).size < 2) continue;
  const groups = new Map();
  for (const fn of list) groups.set(fn.body, [...(groups.get(fn.body) || []), path.relative('src', fn.file)]);
  const variants = [...groups.values()];
  console.log(`${name}: ${variants.length === 1 ? 'IDENTICAL' : variants.length + ' variants'} in ${list.length} places`);
  if (variants.length === 1) console.log('   ' + [...groups.keys()][0].slice(0, 150));
  for (const v of variants) console.log('   - ' + v.join(', '));
}
