// A project ready for a Regatta, and stand-ins for the agents: a "candidate" here is a few files and commits.
import { after } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { ENV, Project, shop } from './helpers.ts';

export const PLAN_FILE = 'docs/delivery/epics/E01-orders/plans/ORD-01.md';
export const RUN1 = '.botsman/work/ORD-01/regatta/r1';
const NEW_TEST = `const m = await import('../../src/orders.mjs');
if (typeof m.place !== 'function') { console.error('place is missing'); process.exit(1); }
if (m.place(2) !== 4) { console.error('wrong total'); process.exit(1); }
`;
const OLD_TEST = `const m = await import('../../src/orders.mjs');
if (m.version !== 1) { console.error('version is gone'); process.exit(1); }
`;
export const REGATTA = `- **Open:** how the total is computed
- **Fixed:** the name and the shape of \`place\` · held by \`test/shared/orders.mjs\`, the evaluator
- **Test:** \`test/shared/orders.mjs\` · AC1 · baseline fails: "place is missing"
- **Test:** \`test/shared/old.mjs\` · baseline passes
- **Judge:** AC2 · nothing is saved when a line fails`;
export const plan = (regatta = REGATTA) => `---
task: ORD-01
files: [src/]
---

# Plan · ORD-01

### Step 1 · AC1, AC2 · Place an order

## Regatta

${regatta}

## Ledger
`;

/** ORD-01 taken on its branch, the shared tests committed, the plan committed and (unless told otherwise) approved. */
export function race(o: { regatta?: string; config?: (c: any) => void; approve?: boolean } = {}): Project {
  const p = shop();
  p.config(c => {
    c.verify.test_command = 'node {file}';
    c.regatta = { ...c.regatta, candidates: 2, resources: [], checks: { lint: 'node scripts/lint.mjs' }, protected: ['scripts/'], check_timeout_s: 20 };
    o.config?.(c);
  });
  p.write('src/orders.mjs', 'export const version = 1;\n');
  p.write('scripts/lint.mjs', 'process.exit(0);\n');
  p.write('package.json', JSON.stringify({ name: 'shop', scripts: { test: 'node --test', lint: 'node scripts/lint.mjs' } }, null, 2) + '\n');
  p.write('test/shared/orders.mjs', NEW_TEST);
  p.write('test/shared/old.mjs', OLD_TEST);
  p.git('checkout', '-q', '-b', 'task/ORD-01-place');
  p.write(PLAN_FILE, plan(o.regatta));
  p.commit('ORD-01 step 1: shared tests');
  if (o.approve !== false) approve(p);
  return p;
}
export function approve(p: Project) {
  const r = p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes, go ahead');
  assert.equal(r.code, 0, r.out + r.err);
  p.commit('ORD-01 plan approved');
}
export const manifest = (p: Project, run = 'r1') => JSON.parse(readFileSync(join(p.dir, `.botsman/work/ORD-01/regatta/${run}/manifest.json`), 'utf8'));
export const edit = (p: Project, change: (m: any) => void) => { const m = manifest(p); change(m); p.write(`${RUN1}/manifest.json`, JSON.stringify(m, null, 2)); };
/** "c01" in the first run, "r2/c01" in a later one. */
export const tree = (p: Project, c: string) => { const [run, id] = c.includes('/') ? c.split('/') : ['r1', c]; return join(p.dir, '.botsman/work/ORD-01/regatta', run, 'worktrees', id); };
export const inTree = (p: Project, c: string, ...a: string[]) => execFileSync('git', a, { cwd: tree(p, c), env: ENV, encoding: 'utf8' }).trim();
export const good = (how = 'n * 2') => ({ 'src/orders.mjs': `export const version = 1;\nexport const place = n => ${how};\n` });

export function ok(p: Project, ...a: string[]) { const r = p.run('regatta', ...a); assert.equal(r.code, 0, `regatta ${a.join(' ')}\n${r.out}${r.err}`); return r.out; }
export function no(p: Project, ...a: string[]) { const r = p.run('regatta', ...a); assert.equal(r.code, 1, `regatta ${a.join(' ')} should fail\n${r.out}${r.err}`); return r.out + r.err; }
/** One commit per entry. */
export function commits(p: Project, c: string, ...steps: Record<string, string>[]): string {
  steps.forEach((files, i) => {
    for (const [f, text] of Object.entries(files)) { const at = join(tree(p, c), f); mkdirSync(dirname(at), { recursive: true }); writeFileSync(at, text); }
    inTree(p, c, 'add', '-A'); inTree(p, c, 'commit', '-q', '-m', `ORD-01 step ${i + 2}: ${c}`);
  });
  return inTree(p, c, 'rev-parse', 'HEAD');
}
/** Begin, commit, submit. */
export function candidate(p: Project, c: string, ...steps: Record<string, string>[]): string {
  ok(p, 'begin', 'ORD-01', c);
  const sha = commits(p, c, ...steps);
  ok(p, 'submit', 'ORD-01', c, '--commit', sha);
  return sha;
}
/** The evaluator's answer. It names the commits it looked at, unless the test says otherwise. */
export function evaluate(p: Project, e: any, expect = 0, run = 'r1'): string {
  if (e?.candidates) for (const c of manifest(p, run).candidates) { const v = e.candidates[c.id.toUpperCase()]; if (v && !('commit' in v)) e = { ...e, candidates: { ...e.candidates, [c.id.toUpperCase()]: { ...v, commit: c.commit } } }; }
  p.write('.botsman/work/evaluation.json', JSON.stringify(e));
  const r = p.run('regatta', 'evaluate', 'ORD-01', '--file', '.botsman/work/evaluation.json');
  assert.equal(r.code, expect, r.out + r.err);
  return r.out + r.err;
}
export const fine = (summary = 'fine') => ({ summary, ac: { AC2: { pass: true, why: 'saved in one call' } } });
/** A run where C01 and C02 passed and C02 is recommended. Built once per test file, then copied. */
let ready: { p: Project; c02: string } | null = null;
export function decided(): { p: Project; c02: string } {
  ready ??= build();
  return { p: ready.p.copy(), c02: ready.c02 };
}
after(() => ready?.p.done());
function build(): { p: Project; c02: string } {
  const p = race();
  ok(p, 'ORD-01');
  candidate(p, 'c01', good());
  p.write('.botsman/work/report.json', JSON.stringify({ rulings: [{ text: 'Totals live in their own module', architectural: true }] }));
  ok(p, 'begin', 'ORD-01', 'C02');
  const c02 = commits(p, 'c02', { 'src/double.mjs': 'export const double = n => n + n;\n' }, { 'src/orders.mjs': "import { double } from './double.mjs';\nexport const version = 1;\nexport const place = double;\n" });
  ok(p, 'submit', 'ORD-01', 'C02', '--commit', c02, '--report', '.botsman/work/report.json');
  ok(p, 'verify', 'ORD-01');
  evaluate(p, { candidates: { C01: fine(), C02: fine() }, outcome: 'WINNER', recommended: 'C02', why: 'C02 is easier to read' });
  return { p, c02 };
}
export const ADOPT = ['adopt', 'ORD-01', 'C02', '--by', 'Dana', '--words', 'take C02'];
