// Zips dist/ into psx-proving-ground-web.zip for itch.io. Node built-ins only.
// Called by `npm run zip` (package.json). Writes a plain ZIP (deflate, no zip64; fine under 4 GB).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';

const SRC = 'dist';
const OUT = 'psx-proving-ground-web.zip';
const DOS_DATE = (0 << 9) | (1 << 5) | 1; // 1980-01-01: fixed, so the zip is reproducible

if (!fs.existsSync(path.join(SRC, 'index.html'))) {
  console.error('dist/index.html not found: run `npm run build` first.');
  process.exit(1);
}

function list(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? list(p) : [p];
  });
}

const locals = [];
const centrals = [];
let offset = 0;
for (const file of list(SRC).sort()) {
  const name = Buffer.from(path.relative(SRC, file).split(path.sep).join('/'));
  const raw = fs.readFileSync(file);
  const data = zlib.deflateRawSync(raw, { level: 9 });
  const crc = zlib.crc32(raw);

  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);          // version needed
  local.writeUInt16LE(0x0800, 6);      // UTF-8 names
  local.writeUInt16LE(8, 8);           // deflate
  local.writeUInt16LE(DOS_DATE, 12);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(raw.length, 22);
  local.writeUInt16LE(name.length, 26);
  locals.push(local, name, data);

  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(8, 10);
  central.writeUInt16LE(DOS_DATE, 14);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(raw.length, 24);
  central.writeUInt16LE(name.length, 28);
  central.writeUInt32LE(offset, 42);
  centrals.push(central, name);

  offset += local.length + name.length + data.length;
}

const centralSize = centrals.reduce((n, b) => n + b.length, 0);
const end = Buffer.alloc(22);
end.writeUInt32LE(0x06054b50, 0);
end.writeUInt16LE(centrals.length / 2, 8);
end.writeUInt16LE(centrals.length / 2, 10);
end.writeUInt32LE(centralSize, 12);
end.writeUInt32LE(offset, 16);

fs.writeFileSync(OUT, Buffer.concat([...locals, ...centrals, end]));
console.log(`${OUT}: ${centrals.length / 2} files, ${(fs.statSync(OUT).size / 1024).toFixed(0)} KB`);
