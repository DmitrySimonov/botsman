// What keeps a comparison honest: promises that somebody checks, checks nobody can build for, a difference that counts,
// and a choice that names what it chooses.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { race, manifest, edit, tree, good, ok, no, commits, candidate, decided, evaluate, fine, REGATTA, RUN1 } from './regatta-helpers.ts';

const HIDDEN = `const m = await import('../../src/orders.mjs');
if (m.version !== 1) { console.error('version is gone'); process.exit(1); }
if (m.place && m.place(-3) !== -6) { console.error('a return is counted wrong'); process.exit(1); }
if (!m.place) { console.error('no place yet'); process.exit(1); }
`;
const withHidden = `${REGATTA}\n- **Hidden:** returns · \`node test/hidden/returns.mjs\` · AC1 · baseline fails: "no place yet"`;

test('a promise needs something that holds it, and a metric says which difference matters', () => {
  const bad = race({ approve: false, regatta: REGATTA.replace(' · held by `test/shared/orders.mjs`, the evaluator', '') + '\n- **Fixed:** no new table · held by `nobody`\n- **Metric:** time · ms · lower is better · `node x`' });
  const out = bad.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes');
  const all = out.out + out.err + no(bad, 'ORD-01');
  assert.match(all, /a promise nobody checks gets broken/);
  assert.match(all, /"nobody" is no Test, Check, Hidden or Compare line/);
  assert.match(all, /matters from 10%/);
  bad.done();
});

test('a hidden check: the candidates know that it is there, and it catches what the open ones miss', () => {
  const p = race({ regatta: withHidden });
  assert.match(no(p, 'ORD-01'), /the plan has a Hidden line, and \.botsman\/work\/ORD-01\/hidden\/ is empty/);
  p.write('.botsman/work/ORD-01/hidden/test/hidden/returns.mjs', HIDDEN);
  ok(p, 'ORD-01');
  ok(p, 'begin', 'ORD-01', 'C01');
  const card = p.read(`${RUN1}/candidates/c01.md`);
  assert.match(card, /hidden checks \(AC1\): you do not see them/);
  assert.equal(/returns/.test(card), false);
  ok(p, 'submit', 'ORD-01', 'C01', '--commit', commits(p, 'c01', good()));
  candidate(p, 'c02', good('Math.abs(n) * 2'));
  // Changed after the start: the run keeps the ones it began with.
  p.write('.botsman/work/ORD-01/hidden/test/hidden/returns.mjs', 'process.exit(0);\n');
  ok(p, 'verify', 'ORD-01');
  const m = manifest(p);
  assert.deepEqual(m.candidates.map((c: any) => c.status), ['passed', 'failed']);
  assert.match(m.candidates[1].reasons.join(), /returns fails/);
  assert.equal(existsSync(join(p.dir, RUN1, 'worktrees/check-c01/test/hidden')), false, 'the copy of the evaluator is the commit');
  evaluate(p, { candidates: { C01: fine() }, outcome: 'WINNER', recommended: 'C01', why: 'the only one' });
  assert.match(p.read(`${RUN1}/report.md`), /\| returns \(hidden\) \|/);
  assert.match(ok(p, 'adopt', 'ORD-01', 'C01', '--by', 'Dana', '--words', 'C01'), /the hidden checks have done their work: put the files of \S+hidden\/ into the project/);
  p.done();
});

test('a hidden file that the project has too is refused', () => {
  const p = race({ regatta: withHidden });
  p.write('.botsman/work/ORD-01/hidden/test/shared/old.mjs', 'process.exit(0);\n');
  assert.match(no(p, 'ORD-01'), /the hidden file test\/shared\/old\.mjs is also in the project/);
  p.done();
});

test('answers are compared with those of today: a difference is shown and is no failure', () => {
  const compare = `${REGATTA}\n- **Compare:** answers · \`node scripts/answers.mjs\``;
  const p = race({ regatta: compare, config: c => { c.regatta.protected = ['scripts/']; } });
  p.write('scripts/answers.mjs', "const m = await import('../src/orders.mjs');\nfor (const n of [1, 2]) console.log(n, m.label ? m.label(n) : 'order');\n"); p.commit('answers');
  ok(p, 'ORD-01');
  candidate(p, 'c01', good());
  candidate(p, 'c02', { 'src/orders.mjs': `${good()['src/orders.mjs']}export const label = n => (n === 2 ? 'pair' : 'order');\n` });
  const out = ok(p, 'verify', 'ORD-01');
  assert.match(out, /answers\s+\S+ s, the same as today[\s\S]*answers\s+\S+ s, 1 line\(s\) differ from today's code/);
  const m = manifest(p);
  assert.deepEqual(m.candidates.map((c: any) => c.status), ['passed', 'passed']);
  assert.match(m.candidates[1].notes.join(), /answers: 1 line\(s\) differ .*Say of each whether it is meant/);
  assert.match(p.read(m.candidates[1].checks.find((x: any) => x.name === 'answers').log), /-2 order\n\+2 pair/);
  p.done();

  const q = race({ regatta: compare });
  q.write('scripts/answers.mjs', 'console.log(process.hrtime.bigint());\n'); q.commit('answers');
  assert.match(no(q, 'ORD-01'), /Compare answers prints something else each time/);
  q.done();
});

test('a measurable difference below the one that matters does not decide', () => {
  const p = race({ config: c => { c.regatta.samples = 2; }, regatta: `${REGATTA}\n- **Metric:** time · ms · lower is better · matters from 10% · \`node scripts/ms.mjs\`` });
  p.write('scripts/ms.mjs', "import { readFileSync, existsSync } from 'node:fs'; console.log(existsSync('src/ms') ? readFileSync('src/ms', 'utf8') : 200);\n"); p.commit('metric');
  ok(p, 'ORD-01');
  candidate(p, 'c01', { ...good(), 'src/ms': '100' }); candidate(p, 'c02', { ...good('n + n'), 'src/ms': '105' });
  ok(p, 'verify', 'ORD-01');
  const pack = p.read(`${RUN1}/evaluation-pack.md`);
  assert.match(pack, /C01 against the baseline: measurably better/);
  assert.match(pack, /C01 against C02: a difference, but less than the 10% that count/);
  p.done();
});

test('a choice names the candidate; a yes to a comparison is none', () => {
  const { p } = decided();
  const words = (w: string, c = 'C02') => ['adopt', 'ORD-01', c, '--by', 'Dana', '--words', w];
  for (const w of ['yes, take it', 'the best one', 'C01', '12 out of 20']) assert.match(no(p, ...words(w)), /does not say which candidate.*C01, C02 or none/s, w);
  edit(p, m => { m.candidates[0].agent = 'claude:opus'; m.candidates[1].agent = 'codex:big-2-astra'; });
  assert.match(no(p, ...words('the one of claude')), /does not say which candidate/);
  assert.match(ok(p, ...words('Беру codex')), /C02/);
  p.done();
});

test('what was done beyond the task is shown and is not a fault; use can be added later', () => {
  const p = race();
  ok(p, 'ORD-01');
  ok(p, 'begin', 'ORD-01', 'C01');
  const said = p.read(`${RUN1}/candidates/c01.md`).match(/Your report: write it to `([^`]+)`/)![1];
  writeFileSync(said, JSON.stringify({ approach: 'doubles', concerns: ['none really'] }));
  ok(p, 'submit', 'ORD-01', 'C01', '--commit', commits(p, 'c01', { ...good(), 'tools/extra.mjs': 'export {};\n' }));
  assert.equal(existsSync(join(tree(p, 'c01'), 'tools/extra.mjs')), true);
  candidate(p, 'c02', good('n + n'));
  ok(p, 'verify', 'ORD-01');
  assert.deepEqual(manifest(p).candidates[0].notes, []);
  assert.match(p.read(`${RUN1}/evaluation-pack.md`), /Beyond the task: files the plan does not name: tools\/extra\.mjs/);
  evaluate(p, { candidates: { C01: { ...fine(), beyond: 'text' }, C02: fine() }, outcome: 'TIE', tied: ['C01', 'C02'], why: 'the same' }, 1);
  evaluate(p, { candidates: { C01: { ...fine(), beyond: ['A small tool for later'] }, C02: fine() }, outcome: 'TIE', tied: ['C01', 'C02'], why: 'the same' });
  assert.match(p.read(`${RUN1}/report.md`), /## Done beyond the task\n\n- \S*C01: files the plan does not name: tools\/extra\.mjs\n- \S*C01: A small tool for later/);
  assert.match(ok(p, 'submit', 'ORD-01', 'C02', '--usage', '41k tokens'), /41k tokens/);
  assert.match(p.read(`${RUN1}/report.md`), /Use: 41k tokens/);
  p.done();
});
