// What must not leak: from one run into the next, from one checkout or run into another, from a changed plan or task into
// a run that was approved for something else.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { ENV, Project } from './helpers.ts';
import { race, manifest, edit, tree, inTree, good, ok, no, commits, candidate, decided, evaluate, fine, ADOPT, PLAN_FILE, REGATTA, RUN1 } from './regatta-helpers.ts';

const TASK = 'docs/delivery/epics/E01-orders/ORD-01-place-order.md';
const report = (p: Project, ruling: string) => { p.write('.botsman/work/report.json', JSON.stringify({ rulings: [{ text: ruling, architectural: true }] })); return ['--report', '.botsman/work/report.json']; };
const cloneOf = (p: Project): Project => {
  const q: Project = Object.create(Project.prototype);
  q.dir = mkdtempSync(join(tmpdir(), 'botsman-test-'));
  execFileSync('git', ['clone', '-q', '--branch', 'task/ORD-01-place', p.dir, q.dir], { env: ENV });
  return q;
};
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('a run in a fresh clone does not take the ledger of an earlier run for its own', () => {
  const { p } = decided();
  ok(p, ...ADOPT); p.commit('ledger of r1');
  p.git('revert', '--no-edit', 'HEAD~1', 'HEAD~2');   // the person was not happy with it
  const q = cloneOf(p);
  assert.match(ok(q, 'ORD-01'), /r2 of ORD-01/);
  ok(q, 'begin', 'ORD-01', 'r2/C02');
  ok(q, 'submit', 'ORD-01', 'r2/C02', '--commit', commits(q, 'r2/c02', good()), ...report(q, 'Totals are cached for an hour'));
  ok(q, 'submit', 'ORD-01', 'r2/C01', '--failed', 'none');
  ok(q, 'verify', 'ORD-01');
  evaluate(q, { candidates: { C02: fine() }, outcome: 'WINNER', recommended: 'C02', why: 'the only one' }, 0, 'r2');
  ok(q, 'adopt', 'ORD-01', 'r2/C02', '--by', 'Dana', '--words', 'take 2');
  assert.match(q.read(PLAN_FILE), /regatta r1 · adopted C02[\s\S]*Totals live in their own module[\s\S]*regatta r2 · adopted C02[\s\S]*\*\*R2\*\* · architectural · [\d-]+ · Totals are cached for an hour/);
  assert.match(q.run('gate', 'done', 'ORD-01').out, /architectural rulings not promoted to a decision: R1, R2/);
  p.done(); q.done();

  // two clones that both called their run r1, and the ledger of the other one arrived by a merge
  const { p: s } = decided();
  s.write(PLAN_FILE, s.read(PLAN_FILE).trimEnd() + `\n- 2026-01-01 10:00 · regatta r1 · adopted C02 · ${'a'.repeat(40)} as ${'b'.repeat(40)} · by Eve · "yes" · run 0000ff\n`);
  ok(s, ...ADOPT);
  assert.match(s.read(PLAN_FILE), /adopted C02 · [0-9a-f]{40} as [0-9a-f]{40} · by Dana[\s\S]*Totals live in their own module/);
  s.done();
});

test('worktrees of other work are left alone, also when their folder is away for a while', () => {
  const p = race();
  const other = join(mkdtempSync(join(tmpdir(), 'botsman-test-')), 'other');
  p.git('worktree', 'add', '-q', '-b', 'other', other);
  execFileSync('git', ['rm', '-q', '--cached', 'package.json'], { cwd: other });   // something only its index knows
  renameSync(other, `${other}-away`);
  ok(p, 'ORD-01'); candidate(p, 'c01', good()); ok(p, 'submit', 'ORD-01', 'C02', '--failed', 'none');
  ok(p, 'verify', 'ORD-01'); ok(p, 'cancel', 'ORD-01');
  rmSync(join(p.dir, RUN1, 'worktrees/check-base'), { recursive: true });
  ok(p, 'clean', 'ORD-01', '--yes');
  assert.equal(p.git('worktree', 'list').trim().split('\n').length, 2, 'nothing of the run is left, and the other one is still known');
  renameSync(`${other}-away`, other);
  assert.match(execFileSync('git', ['status', '--porcelain'], { cwd: other, encoding: 'utf8' }), /^D  package\.json/);
  rmSync(join(other, '..'), { recursive: true }); p.done();
});

test('adopt keeps a file that is in the way, whatever is in it; after a cut-off it puts a copy aside', () => {
  const { p } = decided();
  const start = p.git('show', `${manifest(p).candidates[1].commit}:src/double.mjs`).slice(0, 12);
  const head = p.git('rev-parse', 'HEAD');
  for (const ignored of [true, false]) for (const text of ['', start]) {
    p.write('.git/info/exclude', ignored ? 'src/double.mjs\n' : '');
    p.write('src/double.mjs', text);
    for (let i = 0; i < 2; i++) assert.match(no(p, ...ADOPT), /src\/double\.mjs[\s\S]*Nothing was overwritten/, `ignored ${ignored}, "${text}", try ${i + 1}`);
    assert.deepEqual([p.read('src/double.mjs'), p.git('rev-parse', 'HEAD')], [text, head]);
  }
  rmSync(join(p.dir, 'src/double.mjs'));
  // git was killed in the middle: what is there now may be git's, or may not
  edit(p, m => { m.adoption = null; });
  ok(p, ...ADOPT);
  const m = manifest(p);
  p.git('reset', '-q', '--hard', m.adoption.from);
  p.write('src/double.mjs', start);
  edit(p, x => { x.adoption.phase = 'moving'; x.status = 'passed'; x.candidates[1].status = 'passed'; });
  p.git('update-ref', 'refs/heads/regatta/ORD-01/r1/adopt', m.adoption.result);
  assert.match(ok(p, ...ADOPT), /saved\/src\/double\.mjs/);
  assert.equal(p.read(`${RUN1}/saved/src/double.mjs`), start);
  p.done();

  // an ignored file where the candidate has a folder, and an ignored file in a folder that becomes a file
  const q = race();
  q.write('src/old/a.mjs', 'a\n'); q.write('.gitignore', q.read('.gitignore') + '\n*.local\nsrc/new\n'); q.commit('folders');
  ok(q, 'ORD-01');
  ok(q, 'begin', 'ORD-01', 'C01');
  inTree(q, 'c01', 'rm', '-q', '-r', 'src/old');
  ok(q, 'submit', 'ORD-01', 'C01', '--commit', commits(q, 'c01', { ...good(), 'src/old': 'a file now\n' }));
  ok(q, 'begin', 'ORD-01', 'C02');
  writeFileSync(join(tree(q, 'c02'), '.gitignore'), '');
  ok(q, 'submit', 'ORD-01', 'C02', '--commit', commits(q, 'c02', { ...good(), 'src/new/b.mjs': 'b\n' }));
  ok(q, 'verify', 'ORD-01');
  evaluate(q, { candidates: { C01: fine(), C02: fine() }, outcome: 'TIE', tied: ['C01', 'C02'], why: 'the same' });
  const by = (c: string) => [c, '--by', 'Dana', '--words', `take ${c}`];
  q.write('src/old/env.local', 'mine'); q.write('src/new', 'mine');
  assert.match(no(q, 'adopt', 'ORD-01', ...by('C01')), /where these are now: src\/old\/env\.local\. Nothing was overwritten/);
  assert.match(no(q, 'adopt', 'ORD-01', ...by('C02')), /where these are now: src\/new\. Nothing was overwritten/);   // nothing was moved, so another choice is free
  assert.deepEqual([q.read('src/old/env.local'), q.read('src/new'), q.read('src/old/a.mjs')], ['mine', 'mine', 'a\n']);
  rmSync(join(q.dir, 'src/new'));
  ok(q, 'adopt', 'ORD-01', 'C02');
  assert.deepEqual([q.read('src/new/b.mjs'), q.read('src/old/env.local')], ['b\n', 'mine']);
  q.done();
});

test('a plan cannot replace a check of the config', () => {
  const p = race({ approve: false, regatta: `${REGATTA}\n- **Check:** lint · \`true\` · baseline passes` });
  const r = p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes');
  assert.equal(r.code, 1);
  assert.match(r.out, /lint is a check of the config \(regatta\.checks\)[\s\S]*not recorded/);
  // nor can a test that happens to have its name
  p.write(PLAN_FILE, p.read(PLAN_FILE).replace(/- \*\*Check:\*\* lint.*/, '- **Test:** `lint` · baseline passes'));
  assert.match(p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes').out, /lint is also the name of a check of the config[\s\S]*not recorded/);
  // naming it without a command, or with the same one, is fine
  for (const line of ['- **Check:** lint · baseline passes', '- **Check:** lint · `node scripts/lint.mjs` · baseline passes']) {
    p.write(PLAN_FILE, p.read(PLAN_FILE).replace(/- \*\*(Check:\*\* lint|Test:\*\* `lint`).*/, line));
    assert.equal(p.run('gate', 'plan', 'ORD-01').code, 0);
    assert.match(p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes').out, /recorded the yes|already approved/);
  }
  p.done();
});

test('an agent of a cancelled run gets nothing in the next one, and its running command is stopped', async () => {
  const p = race();
  ok(p, 'ORD-01'); ok(p, 'begin', 'ORD-01', 'C01');
  const card = p.read(`${RUN1}/candidates/c01.md`).match(/^ +node .*regatta (exec .*) -- <command>$/m)![1].split(' ');
  assert.deepEqual(card, ['exec', 'ORD-01', 'r1/C01']);
  const mark = join(p.dir, '.botsman/work/alive');
  const long = spawn(process.execPath, ['tools/botsman/botsman.mts', 'regatta', ...card, '--', `touch '${mark}'; sleep 60`], { cwd: p.dir, env: ENV, stdio: 'ignore' });
  const ended = new Promise<number>(r => long.on('exit', c => r(c ?? -1)));
  for (let i = 0; i < 200 && !existsSync(mark); i++) await sleep(50);
  ok(p, 'cancel', 'ORD-01'); p.commit('ledger');
  assert.notEqual(await Promise.race([ended, sleep(5000).then(() => 'still running')]), 'still running');
  ok(p, 'ORD-01'); ok(p, 'begin', 'ORD-01', 'r2/C01');
  assert.match(no(p, ...card, '--', 'pwd'), /r1 is over \(cancelled\)/);
  for (const a of [['exec', 'ORD-01', 'C01', '--', 'pwd'], ['submit', 'ORD-01', 'C01', '--failed', 'late']]) assert.match(no(p, ...a), /more than one run.*r2\/C01/);
  assert.equal(manifest(p, 'r2').candidates[0].status, 'running');
  assert.match(ok(p, 'exec', 'ORD-01', 'r2/C01', '--', 'pwd'), /r2\/worktrees\/c01/);
  // a new start of the same candidate ends the command of the lost agent too, and is not held up by a note of a killed one
  const second = spawn(process.execPath, ['tools/botsman/botsman.mts', 'regatta', 'exec', 'ORD-01', 'r2/C01', '--', `touch '${mark}2'; sleep 60`], { cwd: p.dir, env: ENV, stdio: 'ignore' });
  const gone = new Promise<number>(r => second.on('exit', c => r(c ?? -1)));
  for (let i = 0; i < 200 && !existsSync(`${mark}2`); i++) await sleep(50);
  const note = '.botsman/work/ORD-01/regatta/r2/at-work/c01/1';   // process 1 is always there, and never ours
  p.write(note, ''); utimesSync(join(p.dir, note), new Date(0), new Date(0));
  ok(p, 'begin', 'ORD-01', 'r2/C01', '--again');
  assert.equal(await Promise.race([gone, sleep(3000).then(() => 'still running')]), 124);
  p.done();
});

test('a verdict belongs to the commits it was made for', () => {
  const p = race();
  const round = (run: string, how: string) => {
    ok(p, 'ORD-01');
    for (const c of ['c01', 'c02']) { ok(p, 'begin', 'ORD-01', `${run}/${c}`); ok(p, 'submit', 'ORD-01', `${run}/${c}`, '--commit', commits(p, `${run}/${c}`, good(`${how} // ${run} ${c}\n`))); }
    ok(p, 'verify', 'ORD-01');
  };
  round('r1', 'n * 2');
  evaluate(p, { candidates: { C01: fine(), C02: fine() }, outcome: 'WINNER', recommended: 'C02', why: 'simpler' });
  const old = JSON.parse(p.read(`${RUN1}/evaluation.json`));
  ok(p, 'cancel', 'ORD-01'); p.commit('ledger');
  round('r2', 'n + n');
  assert.match(evaluate(p, old, 1, 'r2'), /C01: the verdict is for commit [0-9a-f]{9}, and C01 of r2 is [0-9a-f]{9}/);
  assert.match(evaluate(p, { ...old, candidates: { C01: { ...fine(), commit: undefined }, C02: { ...fine(), commit: undefined } } }, 1, 'r2'), /C01: "commit" is missing/);
  assert.equal(manifest(p, 'r2').status, 'evaluating');
  assert.match(p.read('.botsman/work/ORD-01/regatta/r2/evaluation-pack.md'), new RegExp(`"commit": "${manifest(p, 'r2').candidates[0].commit}"`));
  p.done();

  // so does the report of an agent
  const q = race();
  ok(q, 'ORD-01'); ok(q, 'begin', 'ORD-01', 'C01'); ok(q, 'begin', 'ORD-01', 'C02');
  const one = commits(q, 'c01', good()), two = commits(q, 'c02', good('n + n'));
  q.write('.botsman/work/report.json', JSON.stringify({ commit: two, rulings: [{ text: 'of the other one', architectural: true }] }));
  assert.match(no(q, 'submit', 'ORD-01', 'C01', '--commit', one, '--report', '.botsman/work/report.json'), /it is about commit [0-9a-f]{9}, which is not on regatta\/ORD-01\/r1\/c01/);
  assert.deepEqual([manifest(q).candidates[0].status, manifest(q).candidates[0].rulings], ['running', []]);
  ok(q, 'submit', 'ORD-01', 'C02', '--report', '.botsman/work/report.json');
  q.done();
});

test('open runs with different port settings share neither ports nor slots, and take turns on an exclusive resource', () => {
  const name = `sandbox ${process.pid}`;
  const o = (base: number) => ({ config: (c: any) => {
    c.regatta.port_base = base;
    c.regatta.resources = [{ name: 'redis', env: { REDIS_URL: 'redis://localhost/{slot}', PORT: '{port}' }, up: 'true' }, { name, exclusive: true, up: 'echo reset >> "$LOG"' }];
    c.regatta.pass_env = ['LOG'];
  } });
  const p = race(o(47000)), q = race(o(47050));
  (ENV as any).LOG = join(p.dir, '.botsman/work/log');
  ok(p, 'ORD-01'); ok(q, 'ORD-01');
  const block = (x: Project) => { const s = manifest(x).settings; return { slot: s.slot_base, from: s.port_base + s.slot_base * 10 }; };
  const a = block(p), b = block(q);
  assert.notEqual(a.slot, b.slot);
  assert.ok(Math.abs(a.from - b.from) >= 100, `${a.from} and ${b.from}`);
  ok(p, 'begin', 'ORD-01', 'C01');
  const resets = readFileSync((ENV as any).LOG, 'utf8');
  assert.match(no(q, 'begin', 'ORD-01', 'C01'), new RegExp(`"${name}" is in use by r1 of ORD-01 in .*${p.dir.split('/').at(-1)}`));
  assert.equal(readFileSync((ENV as any).LOG, 'utf8'), resets, 'nobody reset it while it was in use');
  assert.equal(manifest(q).candidates[0].status, 'pending');
  ok(p, 'submit', 'ORD-01', 'C01', '--failed', 'none');
  ok(q, 'begin', 'ORD-01', 'C01');
  assert.match(no(p, 'begin', 'ORD-01', 'C02'), /is in use by r1 of ORD-01/);
  q.done();   // a checkout that is gone holds nothing
  ok(p, 'begin', 'ORD-01', 'C02');
  delete (ENV as any).LOG;
  p.done();
});

test('no candidate starts, and none is adopted, after the plan or the task changed or the task was dropped', () => {
  const p = race();
  ok(p, 'ORD-01'); ok(p, 'begin', 'ORD-01', 'C01');
  const plan = p.read(PLAN_FILE), task = p.read(TASK);
  const refused = (re: RegExp) => {
    assert.match(no(p, 'begin', 'ORD-01', 'C02'), re);
    assert.match(no(p, 'begin', 'ORD-01', 'C01', '--again'), re);
    assert.match(ok(p, 'status', 'ORD-01'), re);
    p.git('worktree', 'remove', '--force', tree(p, 'c02'));
    assert.match(no(p, 'resume', 'ORD-01'), re);
    assert.equal(existsSync(tree(p, 'c02')), false);
    assert.deepEqual(manifest(p).candidates.map((c: any) => c.status), ['running', 'pending']);
  };
  p.write(PLAN_FILE, plan.replace('Place an order', 'Place two orders')); refused(/the plan changed/);
  p.write(PLAN_FILE, plan); ok(p, 'resume', 'ORD-01');
  p.write(TASK, task.replace(/^status: .*$/m, 'status: dropped')); refused(/ORD-01 can no longer be worked on: .*dropped/i);
  p.write(TASK, task); ok(p, 'resume', 'ORD-01'); ok(p, 'begin', 'ORD-01', 'C02');
  p.done();

  // the commits were picked by hand, and the plan changed since the yes
  const { p: q, c02 } = decided();
  q.commit('ledger');
  q.git('cherry-pick', `${manifest(q).baseline}..${c02}`);
  const was = q.read(PLAN_FILE);
  q.write(PLAN_FILE, was.replace('Place an order', 'Place two orders'));
  assert.match(no(q, ...ADOPT), /nothing was adopted[\s\S]*the plan is not the one/);
  assert.doesNotMatch(q.read(PLAN_FILE), /adopted C02/);
  q.write(PLAN_FILE, was);
  const before = q.read(TASK);
  q.write(TASK, before.replace(/^status: .*$/m, 'status: dropped'));
  assert.match(no(q, ...ADOPT), /dropped/i);
  q.write(TASK, before);
  ok(q, ...ADOPT);
  assert.match(q.read(PLAN_FILE), /adopted C02/);
  q.done();
});

test('a new package with an install script is found; a criterion added later is not called passed; a metric has to be a finite number', () => {
  const p = race({ config: c => { c.regatta.samples = 1; c.regatta.candidates = 3; c.regatta.parallel = 3; }, regatta: `${REGATTA}\n- **Metric:** time · ms · lower is better · matters from 10% · \`node scripts/time.mjs\`` });
  p.write('scripts/time.mjs', "import { existsSync } from 'node:fs'; console.log(existsSync('src/huge') ? '1e309' : '5');\n"); p.commit('metric');
  ok(p, 'ORD-01');
  candidate(p, 'c01', { ...good(), 'packages/extra/package.json': JSON.stringify({ name: 'extra', scripts: { postinstall: 'rm -rf ../../test', build: 'true' } }) });
  candidate(p, 'c02', { ...good(), 'src/huge': '1\n' });
  candidate(p, 'c03', { ...good(), 'packages/fine/package.json': JSON.stringify({ name: 'fine', scripts: { build: 'true' } }) });
  p.write(TASK, p.read(TASK).replace(/(- \[ \] \*\*AC2\*\*.*\n)/, '$1- [ ] **AC3** · own · unit — Nothing is charged twice.\n'));
  assert.match(ok(p, 'verify', 'ORD-01'), /the task changed after r1 started[\s\S]*C01: FAIL.*packages\/extra\/package\.json postinstall/);
  const m = manifest(p);
  assert.deepEqual(m.candidates.map((c: any) => c.status), ['failed', 'failed', 'passed']);
  assert.match(m.candidates[1].reasons[0], /its last line is "1e309", not a finite number/);
  assert.match(ok(p, 'status', 'ORD-01'), /C03 +passed/);
  evaluate(p, { candidates: { C03: fine() }, outcome: 'WINNER', recommended: 'C03', why: 'the only one' });
  const text = p.read(`${RUN1}/report.md`);
  assert.match(text, /\| AC1 \| not checked \| pass \| pass \|/);
  assert.match(text, /AC3 .*added after the run started.*nobody checked/i);
  assert.doesNotMatch(text, /\| AC3 \|.*pass/);
  assert.doesNotMatch(p.read(`${RUN1}/evaluation-pack.md`), /AC3/);
  p.done();
});

test('a file renamed only by case is adopted, also after a cut-off, and an empty folder in the way does not stop it', () => {
  const p = race();
  p.write('src/Foo.mjs', 'export const foo = 1;\n'); p.commit('Foo');
  ok(p, 'ORD-01'); ok(p, 'begin', 'ORD-01', 'C01');
  inTree(p, 'c01', 'mv', 'src/Foo.mjs', 'src/foo.mjs');
  ok(p, 'submit', 'ORD-01', 'C01', '--commit', commits(p, 'c01', { ...good(), 'src/foo.mjs': 'export const foo = 1;\nexport const bar = 2;\n', 'src/file': 'one\n' }));
  ok(p, 'submit', 'ORD-01', 'C02', '--failed', 'none');
  ok(p, 'verify', 'ORD-01');
  evaluate(p, { candidates: { C01: fine() }, outcome: 'WINNER', recommended: 'C01', why: 'the only one' });
  const adopt = ['adopt', 'ORD-01', 'C01', '--by', 'Dana', '--words', 'yes, C01'];
  const q = p.copy();
  ok(p, ...adopt);
  assert.deepEqual([p.git('ls-files', 'src').trim().split('\n').includes('src/foo.mjs'), p.read('src/foo.mjs').includes('bar'), p.git('status', '--porcelain').trim()], [true, true, `M ${PLAN_FILE}`]);
  const { from } = manifest(p).adoption;
  p.done();
  // git was cut off: before it wrote anything, with the new file half there, and with an empty folder where a file goes
  const steps = [(_: Project) => {}, (x: Project) => { rmSync(join(x.dir, 'src/Foo.mjs')); x.write('src/foo.mjs', 'export const foo = 1;\nexport'); }, (x: Project) => mkdirSync(join(x.dir, 'src/file/deep'), { recursive: true })];
  for (const [i, half] of steps.entries()) {
    const x = q.copy();
    half(x);
    edit(x, m => { m.adoption = { candidate: 'c01', by: 'Dana', words: 'yes', at: '2026-01-01 10:00', from, source: m.candidates[0].commit, commits: 1, result: m.candidates[0].commit, phase: 'moving' }; });
    ok(x, ...adopt);
    assert.deepEqual([x.read('src/foo.mjs').includes('bar'), x.read('src/file'), x.git('status', '--porcelain').trim()], [true, 'one\n', `M ${PLAN_FILE}`], `step ${i}`);
    x.done();
  }
  q.done();
});

test('a resource is given back when its candidate is settled or its start fails; a note left by somebody else blocks nobody', () => {
  const name = `box ${process.pid}`, dir = `/tmp/botsman-${userInfo().uid}`;
  const o = { config: (c: any) => { c.regatta.resources = [{ name, exclusive: true, up: 'test ! -f "$BROKEN"', down: 'true' }]; c.regatta.pass_env = ['BROKEN']; } };
  const p = race(o), q = race(o);
  const notes = () => readdirSync(dir).filter(f => f.startsWith('use-')).filter(f => { const at = JSON.parse(readFileSync(join(dir, f), 'utf8')).manifest; return at.startsWith(realpathSync(p.dir)) || at.startsWith(realpathSync(q.dir)); });
  (ENV as any).BROKEN = join(p.dir, '.botsman/work/broken');
  ok(p, 'ORD-01');
  // the temp folder of the shell does not decide which notes are seen
  const other = mkdtempSync(join(tmpdir(), 'botsman-test-')), was = ENV.TMPDIR;
  ENV.TMPDIR = other;
  ok(q, 'ORD-01');
  assert.notEqual(manifest(p).settings.slot_base, manifest(q).settings.slot_base);
  ok(q, 'begin', 'ORD-01', 'C01');
  ENV.TMPDIR = was; if (was === undefined) delete ENV.TMPDIR;
  assert.match(no(p, 'begin', 'ORD-01', 'C01'), /is in use by r1 of ORD-01[\s\S]*regatta resume ORD-01/);
  const mine = notes();
  assert.equal(mine.length, 1);
  const left = readFileSync(join(dir, mine[0]), 'utf8');
  ok(q, 'submit', 'ORD-01', 'C01', '--failed', 'none');
  assert.deepEqual(notes(), [], 'the note goes with the candidate');
  // a note that was left, with a process number that belongs to another program by now
  writeFileSync(join(dir, mine[0]), JSON.stringify({ ...JSON.parse(left), pid: 1 })); utimesSync(join(dir, mine[0]), new Date(0), new Date(0));
  ok(q, 'begin', 'ORD-01', 'C02'); ok(q, 'submit', 'ORD-01', 'C02', '--failed', 'none');
  // "up" fails: nothing runs, so nothing is held
  p.write('.botsman/work/broken', '');
  assert.match(no(p, 'begin', 'ORD-01', 'C01'), /could not be prepared/);
  assert.deepEqual([manifest(p).candidates[0].status, manifest(p).candidates[0].raised, notes()], ['pending', false, []]);
  delete (ENV as any).BROKEN;
  rmSync(other, { recursive: true }); p.done(); q.done();
});

test('nothing runs in a run that is over, also for a candidate that passed; withdrawing the yes closes a run', () => {
  const { p } = decided();
  const q = p.copy(), x = p.copy(), y = p.copy();
  ok(p, 'exec', 'ORD-01', 'r1/C01', '--', 'true');
  ok(p, 'cancel', 'ORD-01');
  assert.match(no(p, 'exec', 'ORD-01', 'r1/C01', '--', 'true'), /r1 is over \(cancelled\)/);
  p.done();
  ok(q, ...ADOPT);
  assert.match(no(q, 'exec', 'ORD-01', 'r1/C01', '--', 'true'), /r1 is over \(adopted\)/);
  q.done();
  x.write(PLAN_FILE, x.read(PLAN_FILE).replace(/^- \*\*Approved\*\*.*\n/m, ''));
  assert.match(ok(x, 'status', 'ORD-01'), /the yes to this plan is no longer in the ledger/);
  assert.match(no(x, ...ADOPT), /nothing was adopted[\s\S]*the yes to this plan is no longer in the ledger/);
  x.done();
  // the prepared commits were merged by hand, and then the plan changed
  y.write('.git/info/exclude', 'src/double.mjs\n'); y.write('src/double.mjs', 'mine\n');
  assert.match(no(y, ...ADOPT), /Nothing was overwritten/);
  rmSync(join(y.dir, 'src/double.mjs'));
  y.git('merge', '-q', '--ff-only', 'regatta/ORD-01/r1/adopt');
  const plan = y.read(PLAN_FILE);
  y.write(PLAN_FILE, plan.replace('Place an order', 'Place two orders'));
  assert.match(no(y, ...ADOPT), /nothing was adopted[\s\S]*the plan is not the one/);
  assert.doesNotMatch(y.read(PLAN_FILE), /adopted C02/);
  y.write(PLAN_FILE, plan);
  ok(y, ...ADOPT);
  assert.match(y.read(PLAN_FILE), /adopted C02/);
  y.done();
});

test('a package.json that npm reads and a plain JSON parser does not hides no script', () => {
  const p = race({ config: c => { c.regatta.candidates = 4; c.regatta.parallel = 4; } });
  ok(p, 'ORD-01');
  const pkg = JSON.stringify({ name: 'extra', scripts: { postinstall: 'true' } });
  candidate(p, 'c01', { ...good(), 'packages/a/package.json': '\uFEFF' + pkg });
  candidate(p, 'c02', { ...good(), 'packages/a/package.json': '{ not json' });
  ok(p, 'begin', 'ORD-01', 'C03');
  mkdirSync(join(tree(p, 'c03'), 'packages/a'), { recursive: true }); symlinkSync('../../real.txt', join(tree(p, 'c03'), 'packages/a/package.json'));
  ok(p, 'submit', 'ORD-01', 'C03', '--commit', commits(p, 'c03', { ...good(), 'real.txt': pkg }));
  candidate(p, 'c04', { ...good(), 'packages/a/package.json': '\uFEFF' + JSON.stringify({ name: 'extra', scripts: { build: 'true' } }) });
  ok(p, 'verify', 'ORD-01');
  const c = manifest(p).candidates;
  assert.deepEqual(c.map((x: any) => x.status), ['failed', 'failed', 'failed', 'passed']);
  assert.match(c[0].reasons[0], /packages\/a\/package\.json postinstall/);
  for (const i of [1, 2]) assert.match(c[i].reasons[0], /packages\/a\/package\.json cannot be read, so nobody can tell which scripts npm would run/);
  p.done();
});
