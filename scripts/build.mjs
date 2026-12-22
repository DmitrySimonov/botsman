// Writes dist/botsman.mjs: src/botsman.mts with its types removed. Node will not run TypeScript from inside
// node_modules, so the npm package needs a plain JavaScript entry. No dependencies: Node does the work.
import { stripTypeScriptTypes } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync, chmodSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const source = readFileSync(join(root, 'src', 'botsman.mts'), 'utf8');
const out = join(root, 'dist', 'botsman.mjs');
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, stripTypeScriptTypes(source, { mode: 'strip' }));
chmodSync(out, 0o755);
console.log('wrote dist/botsman.mjs');
