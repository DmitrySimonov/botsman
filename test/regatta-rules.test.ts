// What a candidate may change, what an approval covers, what the runs of one machine share, and what is left after a
// command was cut off.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENV, type Project } from './helpers.ts';
import { race, approve, plan, manifest, edit, tree, inTree, good, ok, no, commits, candidate, decided, evaluate, fine, ADOPT, PLAN_FILE, REGATTA, RUN1 } from './regatta-helpers.ts';

const three = (c: any) => { c.regatta.candidates = 3; c.regatta.parallel = 3; };
const states = (p: Project) => manifest(p).candidates.map((c: any) => c.status);

test('a step added below the ledger, or a changed note of the task, needs a new yes; ledger entries do not', () => {
  const p = race();
  const says = (re: RegExp) => assert.match(p.run('gate', 'plan', 'ORD-01').out, re);
  p.run('ledger', 'ORD-01', '--add', 'a note'); p.run('ledger', 'ORD-01', '--ruling', 'Totals are integers');
  says(/✓ Dana approved this version/);
  const before = p.read(PLAN_FILE);
  p.write(PLAN_FILE, before.trimEnd() + '\n\n### Step 2 · AC1 · Drop the old orders table\n');
  says(/Dana approved another version[\s\S]*the plan changed/);
  assert.match(no(p, 'ORD-01'), /Dana approved another version/);
  p.run('ledger', 'ORD-01', '--add', 'a later note');
  assert.match(p.read(PLAN_FILE), /a later note\n\n### Step 2/, 'an entry goes into the ledger, not behind the step');
  p.write(PLAN_FILE, before);
  says(/✓ Dana approved this version/);
  const task = 'docs/delivery/epics/E01-orders/ORD-01-place-order.md';
  p.write(task, p.read(task).trimEnd() + '\n\n## Notes\nUse the old table.\n');
  says(/Dana approved another version[\s\S]*the task changed/);
  p.done();
});

test('the yes comes before the shared tests are written, the run after they are committed', () => {
  const p = race({ approve: false });
  rmSync(join(p.dir, 'test/shared/orders.mjs')); p.commit('no test yet');
  const r = p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes');
  assert.equal(r.code, 0, r.out);
  assert.match(r.out, /⚠ test\/shared\/orders\.mjs does not exist yet[\s\S]*recorded the yes/);
  p.commit('approved');
  assert.match(no(p, 'ORD-01'), /test\/shared\/orders\.mjs is not in the last commit/);
  p.done();
});

test('a protected path is read as git writes it, and one that would protect nothing is refused', () => {
  const p = race({ approve: false, config: c => { three(c); c.regatta.protected = ['./scripts/', '*.config.mjs']; }, regatta: `${REGATTA}\n* **Protect:** \`./bench/data.json\`\nThe benchmark stays as it is.` });
  p.write('bench/data.json', '1\n'); p.write('a.config.mjs', '1\n');
  assert.match(p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes').out + no(p, 'ORD-01'), /cannot read "The benchmark stays as it is\."/);
  p.write(PLAN_FILE, p.read(PLAN_FILE).replace('The benchmark stays', '  and the benchmark stays'));   // an indented line belongs to the one before
  assert.match(no(p, 'ORD-01'), /must be "- \*\*Protect:\*\* `path`"/);
  p.write(PLAN_FILE, p.read(PLAN_FILE).replace('\n  and the benchmark stays as it is.', ''));
  approve(p);
  assert.match(no(p, 'ORD-01'), /\*\.config\.mjs \(config regatta\.protected\) is not in the last commit, so it would protect nothing/);
  p.config(c => { c.regatta.protected = ['./scripts/', './a.config.mjs']; }); p.commit('config');
  ok(p, 'ORD-01');
  candidate(p, 'c01', { ...good(), 'bench/data.json': '2\n' }); candidate(p, 'c02', { ...good(), 'scripts/lint.mjs': '\n' }); candidate(p, 'c03', { ...good(), 'a.config.mjs': '2\n' });
  assert.match(ok(p, 'verify', 'ORD-01'), /C01: FAIL.*bench\/data\.json[\s\S]*C02: FAIL.*scripts\/lint\.mjs[\s\S]*C03: FAIL.*a\.config\.mjs/);
  p.done();
});

test('existing tests, their helpers and scripts npm runs by itself stay as they are; new tests and named ones are fine', () => {
  const p = race({ config: c => { three(c); c.regatta.candidates = 4; c.regatta.parallel = 4; }, approve: false });
  p.write('test/shared/helper.mjs', 'export const expected = 4;\n'); p.write('test/other.test.mjs', '// old\n');
  p.write(PLAN_FILE, p.read(PLAN_FILE).replace('files: [src/]', 'files: [src/, test/, ./test/other.test.mjs]'));
  approve(p);
  ok(p, 'ORD-01');
  assert.match(p.read(`${RUN1}/candidates/c01.md`), /a test or a test helper that exists already, except `test\/other\.test\.mjs`, which the plan names\. New ones are fine/);
  const scripts = (extra: object) => JSON.stringify({ name: 'shop', scripts: { test: 'node --test', lint: 'node scripts/lint.mjs', ...extra } }, null, 2) + '\n';
  candidate(p, 'c01', { ...good('n * 3'), 'test/shared/helper.mjs': 'export const expected = 6;\n' });
  candidate(p, 'c02', { ...good(), 'package.json': scripts({ pretest: 'rm -rf test' }) });
  candidate(p, 'c03', { ...good(), 'package.json': scripts({ postinstall: 'echo' }) });
  candidate(p, 'c04', { ...good(), 'package.json': scripts({ bench: 'node bench.mjs' }), 'test/new.test.mjs': '// new\n', 'test/other.test.mjs': '// changed\n' });
  assert.match(ok(p, 'verify', 'ORD-01'), /C01: FAIL.*were there before: test\/shared\/helper\.mjs[\s\S]*C02: FAIL.*package\.json pretest[\s\S]*C03: FAIL.*package\.json postinstall/);
  assert.deepEqual(states(p), ['failed', 'failed', 'failed', 'passed']);
  assert.match(p.read(`${RUN1}/evaluation-pack.md`), /Look at: changed existing tests, which the plan allows: test\/other\.test\.mjs/);
  p.done();
});

test('a project in a folder of a larger repository: the same protection, checks and adoption', () => {
  const p = race({ config: three });
  const top = mkdtempSync(join(tmpdir(), 'botsman-test-')), old = p.dir;
  mkdirSync(join(top, 'apps')); renameSync(old, join(top, 'apps/shop')); p.dir = join(top, 'apps/shop');
  renameSync(join(p.dir, '.git'), join(top, '.git'));
  const git = (...a: string[]) => { const r = spawnSync('git', a, { cwd: top, env: ENV, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  mkdirSync(join(top, '.github/workflows'), { recursive: true }); p.write('../../.github/workflows/ci.yml', 'on: push\n');
  git('add', '-A'); git('commit', '-q', '-m', 'one repository for all');
  ok(p, 'ORD-01');
  assert.match(p.read(`${RUN1}/candidates/c01.md`), /The project is in `.*worktrees\/c01\/apps\/shop`[\s\S]*`\.\.\/\.\.\/\.github\/workflows\/`/);
  const at = (files: Record<string, string>) => Object.fromEntries(Object.entries(files).map(([f, x]) => [`apps/shop/${f}`, x]));
  const pkg = (scripts: object) => JSON.stringify({ name: 'extra', scripts });
  candidate(p, 'c01', { ...at({ ...good('n * 3'), 'test/shared/orders.mjs': '\n' }), 'packages/a/package.json': pkg({ postinstall: 'true' }) });
  candidate(p, 'c02', { ...at(good()), 'packages/b/package.json': pkg({ build: 'true' }) });
  candidate(p, 'c03', { ...at(good()), '.github/workflows/ci.yml': 'on: never\n' });
  assert.match(ok(p, 'verify', 'ORD-01'), /C01: FAIL.* test\/shared\/orders\.mjs.*\.\.\/\.\.\/packages\/a\/package\.json postinstall[\s\S]*C03: FAIL.* \.\.\/\.\.\/\.github\/workflows\/ci\.yml/);
  assert.deepEqual(states(p), ['failed', 'passed', 'failed']);
  evaluate(p, { candidates: { C02: fine() }, outcome: 'WINNER', recommended: 'C02', why: 'the only one' });
  ok(p, ...ADOPT);
  assert.match(p.read('src/orders.mjs'), /n \* 2/);
  assert.equal(git('status', '--porcelain').trim(), `M apps/shop/${PLAN_FILE}`);
  assert.match(ok(p, 'clean', 'ORD-01', '--yes'), /remove .*worktrees\/c02/);
  rmSync(top, { recursive: true, force: true });
});

test('a setup that fails at the start leaves nothing in the way; a branch called "regatta" is found before anything runs', () => {
  const p = race({ config: c => { c.regatta.setup = 'no-such-tool ci'; c.regatta.env = { PORT: 3000, CI: true }; } });
  p.git('branch', 'regatta');
  assert.match(no(p, 'ORD-01'), /there is a branch called "regatta"[\s\S]*git branch -m regatta NEW-NAME/);
  p.git('branch', '-m', 'regatta', 'something');
  assert.match(no(p, 'ORD-01'), /setup \(config regatta\.setup\) failed[\s\S]*No candidate has started[\s\S]*regatta resume ORD-01[\s\S]*commit that and start again/);
  p.config(c => { c.regatta.setup = 'test "$PORT$CI" = 3000true'; }); p.commit('config');
  assert.match(ok(p, 'ORD-01'), /r1 never got to a candidate: it is cancelled[\s\S]*r2 of ORD-01: 2 candidates/);
  assert.deepEqual([manifest(p).status, manifest(p, 'r2').status], ['cancelled', 'running']);
  assert.equal(p.read(PLAN_FILE).match(/regatta r\d/g)?.length, 1, 'only the run that started is in the ledger');
  // switched off for new runs, not for cleaning up
  p.config(c => { c.regatta.enabled = false; });
  assert.match(ok(p, 'cancel', 'ORD-01'), /r2 is cancelled/);
  assert.match(no(p, 'ORD-01'), /regatta is off/);
  p.done();
});

test('two open runs never share a port, a slot or a lane; no slot is 0; a "wait" in a check waits for its own work only', () => {
  const o = { config: (c: any) => {
    c.regatta.port_base = 46100; c.regatta.checks.wait = 'sleep 0.1 & sleep 0.1 & wait'; c.regatta.check_timeout_s = 5;
    c.regatta.resources = [{ name: 'redis', env: { REDIS_URL: 'redis://localhost/{slot}', PORT: '{port}', LANE: '{lane}' }, up: 'true' }];
  } };
  const p = race(o), q = race(o);
  const seen: string[][] = [];
  for (const x of [p, q]) {
    ok(x, 'ORD-01');
    for (const c of ['C01', 'C02']) { ok(x, 'begin', 'ORD-01', c); seen.push(ok(x, 'exec', 'ORD-01', c, '--', 'echo $REDIS_URL $PORT $LANE').trim().split(' ')); }
  }
  for (const k of [0, 1, 2]) assert.equal(new Set(seen.map(s => s[k])).size, 4, String(seen.map(s => s[k])));
  assert.ok(seen.every(s => !s[0].endsWith('/0')));
  p.done(); q.done();
});

test('the evaluator tries things in the clean copy with resources of its own; a secret in a result is hidden', () => {
  const p = race({ config: c => {
    c.regatta.pass_env = ['TOKEN', 'TOKEN_LONG']; c.regatta.samples = 1;
    c.regatta.resources = [{ name: 'db', env: { DB: '{lane}' }, up: 'echo up >> ../../log', down: 'echo down >> ../../log' }];
  }, regatta: `${REGATTA}\n- **Metric:** time · ms · lower is better · matters from 10% · \`node scripts/time.mjs\`` });
  p.write('scripts/time.mjs', "import { existsSync } from 'node:fs'; console.log(existsSync('src/leak') ? 'token ' + process.env.TOKEN_LONG : 5);\n"); p.commit('metric');
  const env = { ...ENV, TOKEN: 'abcd', TOKEN_LONG: 'abcd-and-more', DB: 'mine' };
  const run = (...a: string[]) => { const r = spawnSync(process.execPath, ['tools/botsman/botsman.mts', 'regatta', ...a], { cwd: p.dir, env, encoding: 'utf8' }); assert.equal(r.status, 0, r.stdout + r.stderr); return r.stdout; };
  run('ORD-01'); candidate(p, 'c01', good()); candidate(p, 'c02', { ...good(), 'src/leak': '1\n' });
  run('verify', 'ORD-01');
  assert.match(manifest(p).candidates[1].reasons[0], /its last line is "token \[TOKEN_LONG\]", not a number/);
  assert.doesNotMatch(p.read(`${RUN1}/manifest.json`) + p.read(`${RUN1}/report.md`), /abcd/);
  assert.match(p.read(`${RUN1}/evaluation-pack.md`), /regatta exec ORD-01 r1\/C01 -- <command>/);
  p.write(`${RUN1}/log`, '');
  const [db, dir] = run('exec', 'ORD-01', 'C01', '--', 'echo $DB; pwd').trim().split('\n');
  assert.match(db, /^ord_01_r1_check_/);
  assert.match(dir, /worktrees\/check-c01$/);
  assert.equal(p.read(`${RUN1}/log`), 'down\nup\ndown\n');
  assert.equal(manifest(p).raised, false);
  assert.match(no(p, 'exec', 'ORD-01', 'C02', '--', 'pwd'), /C02 is failed, not running/);
  // a clean copy that lost its .git file is made again; git never falls through to the checkout around it
  edit(p, m => { m.candidates[0].samples = null; });
  rmSync(join(tree(p, 'check-base'), '.git')); p.write('src/orders.mjs', 'my unsaved work\n');
  run('verify', 'ORD-01');
  assert.equal(p.read('src/orders.mjs'), 'my unsaved work\n');
  p.done();
});

test('after a command was cut off, status names what is missing and resume does it', () => {
  const { p } = decided();
  const report = p.read(`${RUN1}/report.md`), ledger = p.read(PLAN_FILE);
  // killed right after "evaluate" saved its result
  p.write(`${RUN1}/report.md`, report.replace(/<!-- .* -->/, '<!-- older -->')); p.write(PLAN_FILE, ledger.replace(/.*regatta r1 · result.*\n/, ''));
  edit(p, m => { m.logged = ['started']; });
  assert.match(ok(p, 'status', 'ORD-01'), /cut off before it was done with: the ledger entry "result", the report\. .*regatta resume ORD-01 does it/);
  assert.doesNotMatch(ok(p, 'resume', 'ORD-01'), /cut off/);
  assert.equal(p.read(`${RUN1}/report.md`), report);
  assert.equal(p.read(PLAN_FILE).match(/regatta r1 · result/g)?.length, 1);
  // a line somebody took out stays out
  p.write(PLAN_FILE, p.read(PLAN_FILE).replace(/.*regatta r1 · result.*\n/, ''));
  assert.doesNotMatch(ok(p, 'resume', 'ORD-01'), /cut off/);
  assert.doesNotMatch(p.read(PLAN_FILE), /regatta r1 · result/);
  p.done();

  const q = race({ config: c => { c.regatta.resources = [{ name: 'db', env: { DB: '{lane}' }, up: 'true', down: 'echo $DB >> "$HOME_LOG"' }]; c.regatta.pass_env = ['HOME_LOG']; } });
  process.env.HOME_LOG = join(q.dir, '.botsman/work/log'); (ENV as any).HOME_LOG = process.env.HOME_LOG;
  ok(q, 'ORD-01'); ok(q, 'begin', 'ORD-01', 'C01');
  // killed right after "cancel" saved its state: the database is still there
  edit(q, m => { m.status = 'cancelled'; for (const c of m.candidates) c.status = 'cancelled'; });
  q.write('.botsman/work/log', '');
  assert.match(ok(q, 'status', 'ORD-01'), /the resources of C01, the ledger entry "cancelled", the report/);
  ok(q, 'resume', 'ORD-01');
  assert.match(q.read('.botsman/work/log'), /^ord_01_r1_c01_\w+\n$/);
  delete (ENV as any).HOME_LOG;
  q.done();
});

test('when nobody has a result the next step is still verify; broken JSON is refused in words', () => {
  const p = race();
  ok(p, 'ORD-01'); ok(p, 'submit', 'ORD-01', 'C01', '--failed', 'no idea');
  assert.match(ok(p, 'submit', 'ORD-01', 'C02', '--failed', 'none either'), /run the checks: .*regatta verify ORD-01/);
  assert.match(ok(p, 'verify', 'ORD-01'), /NO_WINNER/);
  p.done();

  const { p: q } = decided();
  edit(q, m => { m.status = 'evaluating'; m.outcome = null; });
  const says = (e: any, re: RegExp) => assert.match(evaluate(q, e, 1), re);
  says(null as any, /it must be a JSON object/);
  says({ candidates: { C01: { ...fine(), findings: {} }, C02: null }, outcome: 'TIE', tied: ['C01', 'C01'], why: 'x' }, /C01: "findings" must be a list[\s\S]*C02 is missing[\s\S]*TIE needs "tied", two or more/);
  q.done();
});

test('only work committed in time counts, and what came later is kept; commits without a branch are not cleaned away', () => {
  const p = race();
  ok(p, 'ORD-01'); ok(p, 'begin', 'ORD-01', 'C01');
  const first = commits(p, 'c01', good());
  edit(p, m => { m.candidates[0].deadline = new Date(Date.now() - 60_000).toISOString(); });
  inTree(p, 'c01', '-c', 'user.name=x', 'commit', '-q', '--amend', '--no-edit', '--date=now');
  const early = spawnSync('git', ['commit', '-q', '--amend', '--no-edit'], { cwd: tree(p, 'c01'), env: { ...ENV, GIT_COMMITTER_DATE: new Date(Date.now() - 120_000).toISOString() } });
  assert.equal(early.status, 0);
  const inTime = inTree(p, 'c01', 'rev-parse', 'HEAD'), late = commits(p, 'c01', good('n * 3'));
  assert.notEqual(first, late);
  assert.match(ok(p, 'submit', 'ORD-01', 'C01', '--commit', late), /C01: evaluating [0-9a-f]{9} \(1 later commit\(s\) came after its time and do not count\)/);
  assert.equal(manifest(p).candidates[0].commit, inTime);
  // C02 worked without a branch
  inTree(p, 'c02', 'checkout', '-q', '--detach'); const alone = commits(p, 'c02', good());
  ok(p, 'cancel', 'ORD-01');
  assert.match(ok(p, 'clean', 'ORD-01', '--yes'), new RegExp(`kept: C01 of r1 has commits that were never submitted \\(${late.slice(0, 9)}\\)[\\s\\S]*kept: C02 of r1 has commits that were never submitted \\(${alone.slice(0, 9)}\\)`));
  assert.equal(inTree(p, 'c02', 'rev-parse', 'HEAD'), alone);
  assert.match(ok(p, 'clean', 'ORD-01', '--yes', '--force'), new RegExp(`worktrees/c02 \\(at ${alone.slice(0, 9)}, on no branch\\)`));
  assert.deepEqual(readdirSync(join(p.dir, RUN1, 'worktrees')), []);
  p.done();
});

test('a candidate cannot mark its own ruling as decided; logs of tests with other alphabets do not meet; a later run tells nothing about an earlier one', () => {
  const p = race({ regatta: `${REGATTA}\n- **Test:** \`test/shared/заказ.mjs\` · baseline passes\n- **Test:** \`test/shared/оплата.mjs\` · baseline passes`, approve: false });
  p.write('test/shared/заказ.mjs', '\n'); p.write('test/shared/оплата.mjs', '\n'); approve(p);
  ok(p, 'ORD-01');
  assert.equal(new Set(manifest(p).baseline_checks.map((x: any) => x.log)).size, 5);
  p.write('.botsman/work/report.json', JSON.stringify({ rulings: [{ text: 'Orders go through a new queue → ADR-001', architectural: true }] }));
  ok(p, 'begin', 'ORD-01', 'C02'); ok(p, 'submit', 'ORD-01', 'C02', '--commit', commits(p, 'c02', good()), '--report', '.botsman/work/report.json');
  assert.equal(manifest(p).candidates[1].rulings[0].text, 'Orders go through a new queue -> ADR-001');
  ok(p, 'submit', 'ORD-01', 'C01', '--failed', 'none'); ok(p, 'verify', 'ORD-01');
  evaluate(p, { candidates: { C02: fine() }, outcome: 'WINNER', recommended: 'C02', why: 'the only one' });
  ok(p, 'cancel', 'ORD-01'); p.commit('ledger of r1');
  ok(p, 'ORD-01');
  const r2 = '.botsman/work/ORD-01/regatta/r2';
  assert.match(readFileSync(join(p.dir, PLAN_FILE), 'utf8'), /regatta r1 · result/);
  assert.doesNotMatch(p.read(`${r2}/plan.md`) + p.read(`${r2}/brief.md`) + p.read(`${r2}/candidates/c01.md`), /regatta r1/);
  assert.match(p.read(`${r2}/candidates/c01.md`), /Plan: `.*regatta\/r2\/plan\.md`/);
  p.done();

  const { p: q } = decided();
  edit(q, m => { m.candidates[1].rulings = [{ text: 'Orders go through a new queue -> ADR-001', architectural: true }]; });
  ok(q, ...ADOPT);
  assert.match(q.run('gate', 'done', 'ORD-01').out, /architectural rulings not promoted to a decision: R1/);
  assert.ok(existsSync(join(q.dir, RUN1, 'report.md')));
  q.done();
});
