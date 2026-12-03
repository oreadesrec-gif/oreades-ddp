// Writes the synthetic demo DDP to a folder (and a ZIP with an MD5 file):
//   npx vite-node scripts/make-demo.ts <output-dir>
import { mkdirSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { zipSync } from 'fflate';
import { buildDemoDdp } from '../src/core/demo';

const out = process.argv[2] ?? 'demo-ddp';
mkdirSync(join(out, 'DDP'), { recursive: true });
const files: Record<string, Uint8Array> = {};
let md5 = '';
for (const f of buildDemoDdp()) {
  const u8 = new Uint8Array(await f.blob.arrayBuffer());
  files['DDP/' + f.name] = u8;
  writeFileSync(join(out, 'DDP', f.name), u8);
  md5 += `${createHash('md5').update(u8).digest('hex')}  ${f.name}\n`;
}
writeFileSync(join(out, 'DDP', 'CHECKSUM.MD5'), md5);
files['DDP/CHECKSUM.MD5'] = new TextEncoder().encode(md5);
writeFileSync(join(out, 'demo-ddp.zip'), zipSync(files, { level: 1 }));
console.log('written to', out);
