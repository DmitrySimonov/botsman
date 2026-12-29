// Regatta from the start to the report. No agent runs here: the tests write the candidates' commits themselves.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { ENV, shop } from './helpers.ts';
import { race, approve, plan, manifest, edit, tree, inTree, good, ok, no, commits, candidate, evaluate, fine, PLAN_FILE, REGATTA, RUN1 } from './regatta-helpers.ts';

test('an approval belongs to one version of the plan and the task, not to the commit', () => {
  const p = race({ approve: false });
  assert.match(no(p, 'ORD-01'), /nobody approved this plan yet\. A committed plan is not an approved one/);
  assert.match(p.run('approve', 'ORD-01').err, /usage: approve/);
  // long words are kept whole
  const long = `yes, ${'and mind the totals, '.repeat(40)}thanks`;
  const l = race({ approve: false });
  assert.equal(l.run('approve', 'ORD-01', '--by', 'Dana', '--words', long).code, 0);
  assert.ok(l.read(PLAN_FILE).includes(`"${long}"`));
  assert.match(l.run('gate', 'plan', 'ORD-01').out, /✓ Dana approved this version/);
  l.done();
  approve(p);
  assert.match(p.read(PLAN_FILE), /- \*\*Approved\*\* · plan [0-9a-f]{12} · task [0-9a-f]{12} · \d{4}-\d\d-\d\d \d\d:\d\d · by Dana · "yes, go ahead"/);
  assert.match(p.run('gate', 'plan', 'ORD-01').out, /✓ Dana approved this version of the plan/);
  assert.match(p.run('approve', 'ORD-01', '--by', 'Eve', '--words', 'ok').out, /Dana already approved this version/);

  // the build's own entries do not touch the approval
  const taskFile = 'docs/delivery/epics/E01-orders/ORD-01-place-order.md', before = p.read(taskFile);
  p.run('ledger', 'ORD-01', '--add', 'a step');
  p.write(taskFile, before.replace('owner: null', 'owner: dana').replace('- [ ] **AC1**', '- [x] **AC1**').replace('with its lines.\n', 'with its lines.\n  → test: x.ts "y"\n') + '\n## Log\n- started\n');
  assert.match(p.run('gate', 'plan', 'ORD-01').out, /✓ Dana approved/);
  // a changed criterion or plan does
  p.write(taskFile, before.replace('with its lines', 'with its lines and a total'));
  assert.match(p.run('gate', 'plan', 'ORD-01').out, /⚠ Dana approved another version on .* \(the task changed since\)[\s\S]*PASS/);
  p.write(taskFile, before);
  p.write(PLAN_FILE, p.read(PLAN_FILE).replace('files: [src/]', 'files: [src/, lib/]'));
  p.commit('a new plan, committed');
  assert.match(no(p, 'ORD-01'), /Dana approved another version on .* \(the plan changed since\): show the change and ask again/);
  approve(p);
  ok(p, 'ORD-01');
  assert.equal(manifest(p).approval.by, 'Dana');
  p.done();
});

test('a plan without a Regatta section passes its gate as before, with or without a recorded yes', () => {
  const p = shop();
  p.write(PLAN_FILE, '---\ntask: ORD-01\nfiles: [src/orders.ts]\n---\n\n# Plan\n\n### Step 1 · AC1, AC2 · Save\n');
  const g = p.run('gate', 'plan', 'ORD-01');
  assert.equal(g.code, 0);
  assert.doesNotMatch(g.out, /approve/);
  assert.equal(p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes').code, 0);
  assert.match(p.run('gate', 'plan', 'ORD-01').out, /✓ Dana approved this version[\s\S]*PASS/);
  // a plan that fails its gate cannot be approved
  p.write(PLAN_FILE, p.read(PLAN_FILE).replace('AC1, AC2', 'AC1'));
  const r = p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes');
  assert.equal(r.code, 1);
  assert.match(r.out, /no plan step proves AC2[\s\S]*not recorded/);
  p.done();
});

test('the Regatta section: every criterion is covered, every test says what the baseline does', () => {
  const p = race({ approve: false, regatta: `- **Test:** \`test/shared/orders.mjs\` · AC1
- **Test:** \`test/shared/old.mjs\` · baseline fails
- **Test:** \`test/none.mjs\` · baseline passes
- **Check:** types · baseline passes
- **Metric:** p95 · ms · \`node x\`
- **Judge:** AC9 · something
- **Hope:** it works` });
  const r = no(p, 'ORD-01');
  // the example of the plan template is a comment, not a section
  p.write(PLAN_FILE, plan().replace(/## Regatta[\s\S]*(?=## Ledger)/, '<!-- only for regatta\n## Regatta\n- **Open:** x\n-->\n\n'));
  assert.equal(p.run('approve', 'ORD-01', '--by', 'Dana', '--words', 'yes').code, 0);
  for (const m of [/orders\.mjs: say what it does on the baseline/, /old\.mjs: "baseline fails" needs the reason/, /none\.mjs is not in the last commit/, /types: no command here and none in config/, /Metric.*must be/, /AC9 is not a criterion/, /unknown line "Hope"/, /no "- \*\*Open:/, /AC1, AC2: no Test or Check line proves it/]) assert.match(r, m);
  assert.equal(existsSync(join(p.dir, RUN1)), false);
  p.done();
});

test('start refuses undeclared or shared resources, loose changes and the wrong branch', () => {
  const p = race();
  const why = (change: (r: any) => void) => { const keep = p.read('.botsman/config.json'); p.config(c => change(c.regatta)); const out = no(p, 'ORD-01'); p.write('.botsman/config.json', keep); return out; };
  assert.match(why(r => { r.resources = null; }), /config regatta\.resources is not set\. A worktree separates files only/);
  assert.match(why(r => { r.resources = [{ name: 'database', env: { DATABASE_URL: 'postgres://localhost/shop' }, up: 'true' }]; }), /"database": every candidate would get the same one/);
  assert.match(why(r => { r.resources = [{ name: 'database', env: { DATABASE_URL: 'postgres://localhost/{lane}' } }]; }), /"database": needs "up"/);
  assert.match(why(r => { r.resources = [{ name: 'sandbox', exclusive: true }]; }), /"sandbox": an exclusive resource/);
  assert.match(why(r => { r.enabled = false; }), /regatta is off/);
  assert.match(why(r => { r.candidates = 9; }), /from 2 to 5/);
  p.write('src/orders.mjs', 'export const version = 2;\n');
  assert.match(no(p, 'ORD-01'), /changes that are not committed: src\/orders\.mjs/);
  p.git('checkout', '-q', '--', '.');
  p.git('checkout', '-q', 'main');
  assert.match(no(p, 'ORD-01'), /this checkout is on main/);
  p.done();
});

test('the baseline has to behave as the plan says: new tests fail for the named reason, a refactoring keeps passing', () => {
  const reason = race({ regatta: REGATTA.replace('place is missing', 'connection refused') });
  assert.match(no(reason, 'ORD-01'), /orders\.mjs fails on the baseline for another reason: "connection refused" is not in its output/);
  assert.equal(manifest(reason).status, 'failed');
  assert.equal(existsSync(tree(reason, 'c01')), false);
  reason.done();

  const useless = race({ regatta: REGATTA.replace('old.mjs` · baseline passes', 'old.mjs` · baseline fails: "version is gone"') });
  assert.match(no(useless, 'ORD-01'), /old\.mjs should fail on the baseline and passes: it does not prove what the task adds/);
  useless.done();

  const broken = race({ regatta: REGATTA.replace('baseline fails: "place is missing"', 'baseline passes') });
  assert.match(no(broken, 'ORD-01'), /orders\.mjs should pass on the baseline and fails/);
  broken.done();

  // a refactoring: everything passes before and after
  const refactor = race({ regatta: REGATTA.replace('orders.mjs` · AC1 · baseline fails: "place is missing"', 'old.mjs` · AC1 · baseline passes').replace('- **Test:** `test/shared/old.mjs` · baseline passes\n', '').replace('held by `test/shared/orders.mjs`', 'held by `test/shared/old.mjs`') });
  assert.match(ok(refactor, 'ORD-01'), /old\.mjs: passes on the baseline \(the plan says it passes\)[\s\S]*2 candidates from/);
  refactor.done();
});

test('candidates start from one commit, in worktrees and branches that claim nothing', () => {
  const p = race();
  const head = p.git('rev-parse', 'HEAD').trim();
  p.write('notes.txt', 'mine');
  const out = ok(p, 'ORD-01', '--candidates', '3', '--focus', 'smallest change', '--focus', 'speed');
  assert.match(out, /files git does not know, which the candidates will not see: notes\.txt/);
  assert.match(out, /start C01[\s\S]*start C02/);
  const m = manifest(p);
  assert.deepEqual([m.status, m.baseline, m.candidates.map((c: any) => c.branch)], ['running', head, ['c01', 'c02', 'c03'].map(c => `regatta/ORD-01/r1/${c}`)]);
  for (const c of ['c01', 'c02', 'c03']) { assert.equal(inTree(p, c, 'rev-parse', 'HEAD'), head); assert.equal(inTree(p, c, 'branch', '--show-current'), `regatta/ORD-01/r1/${c}`); }
  assert.match(p.read(`${RUN1}/candidates/c02.md`), /## Direction\n\nspeed\n/);
  assert.match(p.read(`${RUN1}/candidates/c03.md`), /None given/);
  assert.doesNotMatch(p.read(`${RUN1}/candidates/c03.md`).replaceAll(head, ''), /speed|c01|c02/);   // the SHA may contain "c01"
  assert.match(p.read(`${RUN1}/brief.md`), /# Brief · ORD-01/);

  // the claim is still the one task branch, for next, conflicts and new IDs
  commits(p, 'c01', { 'docs/delivery/epics/E01-orders/ORD-09-x.md': '---\nid: ORD-09\n---\n' });
  const t = JSON.parse(p.run('json').out).tasks.find((x: any) => x.id === 'ORD-01');
  assert.equal(t.work.branch, 'task/ORD-01-place');
  assert.match(p.run('conflicts').out, /ORD-01: /);
  assert.equal(p.run('next-id', 'ORD').out.trim(), 'ORD-03');
  assert.equal(p.git('status', '--porcelain').trim(), `M ${PLAN_FILE}\n?? notes.txt`);
  assert.match(p.run('gate', 'done', 'ORD-01').out, /⚠ regatta r1 is still open \(running\)/);
  assert.match(p.run('session-start').out, /Regatta r1 of ORD-01 is open \(running\)\. Go on with \/botsman regatta resume ORD-01/);
  assert.match(no(p, 'ORD-01'), /r1 of ORD-01 is still open/);
  p.done();
});

test('each command runs with its own database, port, cache and temp folder, and without the variables of your shell', async () => {
  const p = race({ config: c => {
    c.regatta.env = { MODE: 'test' }; c.regatta.pass_env = ['SHOP_TOKEN']; c.regatta.port_base = 45100;
    c.regatta.checks.env = 'node scripts/env.mjs';
    c.regatta.resources = [
      { name: 'database', env: { DATABASE_URL: 'db://{lane}' }, up: 'rm -f "$DB_DIR/{lane}" && echo up {lane} >> "$DB_DIR/log" && echo clean > "$DB_DIR/{lane}"', down: 'echo down {lane} >> "$DB_DIR/log" && rm "$DB_DIR/{lane}"' },
      { name: 'web', env: { PORT: '{port}', ADMIN_PORT: '{port+1}' } },
    ];
    c.regatta.env.DB_DIR = '__DB__';
  } });
  p.write('.botsman/config.json', p.read('.botsman/config.json').replace('__DB__', join(p.dir, '.botsman', 'work')));
  p.write('scripts/env.mjs', "console.log(JSON.stringify(process.env)); if (process.env.DATABASE_URL === undefined) process.exit(1);\n");
  p.write('.botsman/work/log', '');
  p.commit('config');
  const env = { ...ENV, DATABASE_URL: 'db://production', AWS_SECRET: 'production-key', SHOP_TOKEN: 'secret-value-1' };
  const run = (...a: string[]) => { const r = spawnSync(process.execPath, ['tools/botsman/botsman.mts', 'regatta', ...a], { cwd: p.dir, env, encoding: 'utf8' }); return { code: r.status, out: r.stdout, err: r.stderr }; };
  const start = run('ORD-01');
  assert.equal(start.code, 0, start.out + start.err);
  const logged = p.read(`${RUN1}/logs/base-${String(manifest(p).checks.findIndex((x: any) => x.name === 'env') + 1).padStart(2, '0')}-env.log`);
  const seen = JSON.parse(logged.split('\n')[1]);
  const port = (nth: number) => 45100 + (manifest(p).settings.slot_base + 1 + nth) * 10;   // the first block that is free on this machine
  assert.match(seen.DATABASE_URL, /^db:\/\/ord_01_r1_check_[0-9a-f]{4}$/);
  assert.deepEqual([seen.PORT, seen.ADMIN_PORT, seen.MODE, seen.AWS_SECRET], [String(port(0)), String(port(0) + 1), 'test', undefined]);
  assert.equal(seen.SHOP_TOKEN, '[SHOP_TOKEN]', 'the value of a passed variable never reaches a log');
  assert.doesNotMatch(p.read(`${RUN1}/manifest.json`), /secret-value-1|production/);
  assert.notEqual(seen.TMPDIR, process.env.TMPDIR);
  assert.equal(existsSync(seen.TMPDIR), false, 'the temp folder is gone afterwards');

  run('begin', 'ORD-01', 'C01'); run('begin', 'ORD-01', 'C02');
  const of = (c: string) => JSON.parse(run('exec', 'ORD-01', c, '--', 'node', '-e', 'console.log(JSON.stringify({ ...process.env, cwd: process.cwd() }))').out);
  const a = of('C01'), b = of('C02');
  for (const k of ['DATABASE_URL', 'PORT', 'ADMIN_PORT', 'TMPDIR', 'XDG_CACHE_HOME', 'cwd']) assert.notEqual(a[k], b[k], k);
  assert.match(a.DATABASE_URL, /^db:\/\/ord_01_r1_c01_/);
  assert.deepEqual([a.PORT, b.PORT, a.AWS_SECRET], [String(port(1)), String(port(2)), undefined]);
  // from inside the worktree the command still finds the run
  const inside = spawnSync(process.execPath, ['tools/botsman/botsman.mts', 'regatta', 'exec', 'ORD-01', 'C01', '--', 'pwd; exit 3'], { cwd: tree(p, 'c01'), env, encoding: 'utf8' });
  assert.deepEqual([inside.status, inside.stdout.trim().endsWith('worktrees/c01')], [3, true]);
  run('submit', 'ORD-01', 'C01', '--commit', commits(p, 'c01', good())); run('submit', 'ORD-01', 'C02', '--failed', 'gave up');
  // each time removed before it is created, so that leftovers of a killed run do not matter
  assert.equal(p.read('.botsman/work/log').trim().split('\n').map(l => l.replace(/ord_01_r1_(\w+)_[0-9a-f]{4}/, '$1')).join(', '), 'down check, up check, down check, down c01, up c01, down c02, up c02, down c01, down c02');

  // something else answers on the port: nobody is blamed for it
  const other = createServer().listen(port(0), '127.0.0.1'); await new Promise(r => other.on('listening', r));
  const busy = await new Promise<string>(done => import('node:child_process').then(({ execFile }) => execFile(process.execPath, ['tools/botsman/botsman.mts', 'regatta', 'verify', 'ORD-01'], { cwd: p.dir, env }, (_e, o, x) => done(o + x))));
  assert.match(busy, new RegExp(`port ${port(0)} is in use`));
  assert.equal(manifest(p).candidates[0].status, 'evaluating');
  other.close();
  assert.equal(run('verify', 'ORD-01').code, 0);
  p.done();
});

test('the limits hold: how many at once, how often, how long; an exclusive resource means one at a time', () => {
  const p = race({ config: c => { c.regatta.candidates = 3; } });
  ok(p, 'ORD-01');
  ok(p, 'begin', 'ORD-01', 'C01'); ok(p, 'begin', 'ORD-01', 'C02', '--model', 'opus');
  assert.match(no(p, 'begin', 'ORD-01', 'C03'), /C01, C02 still running, and at most 2 may run at once/);
  assert.match(no(p, 'begin', 'ORD-01', 'C01'), /already running[\s\S]*--again/);
  ok(p, 'begin', 'ORD-01', 'C01', '--again');
  assert.match(no(p, 'begin', 'ORD-01', 'C01', '--again'), /already started 2 times/);
  assert.match(no(p, 'verify', 'ORD-01'), /not settled yet/);

  // time over: exec is refused, a late commit does not count, an in-time commit submitted late does
  const early = commits(p, 'c02', good());
  edit(p, m => { m.candidates[0].deadline = new Date(Date.now() - 60000).toISOString(); m.candidates[1].deadline = new Date(Date.now() + 1500).toISOString(); });
  assert.match(no(p, 'exec', 'ORD-01', 'C01', '--', 'true'), /the time of C01 ended/);
  const slow = p.run('regatta', 'exec', 'ORD-01', 'C02', '--', 'sleep 30');
  assert.deepEqual([slow.code, /the time of C02 is over/.test(slow.err)], [124, true]);
  assert.match(ok(p, 'status', 'ORD-01'), /C01 {2}over its time[\s\S]*C01 is over its time\. Stop its agent if your host can/);
  assert.match(ok(p, 'submit', 'ORD-01', 'C01', '--commit', commits(p, 'c01', good())), /C01: timed_out/);
  assert.match(ok(p, 'submit', 'ORD-01', 'C02', '--commit', early, '--usage', '40k tokens'), /C02: evaluating/);
  ok(p, 'begin', 'ORD-01', 'C03');
  ok(p, 'submit', 'ORD-01', 'C03', '--timed-out');
  ok(p, 'verify', 'ORD-01');
  assert.deepEqual(manifest(p).candidates.map((c: any) => c.status), ['timed_out', 'passed', 'timed_out']);
  p.done();

  const one = race({ config: c => { c.regatta.resources = [{ name: `sandbox ${process.pid}`, exclusive: true, up: 'true' }]; } });
  ok(one, 'ORD-01'); ok(one, 'begin', 'ORD-01', 'C01');
  assert.match(no(one, 'begin', 'ORD-01', 'C02'), /at most 1 may run at once \(a resource is exclusive\)/);
  one.done();
});

test('submit takes a clean, straight line of commits from the baseline, and reports work in the wrong folder', () => {
  const p = race();
  ok(p, 'ORD-01'); ok(p, 'begin', 'ORD-01', 'C01'); ok(p, 'begin', 'ORD-01', 'C02');
  assert.match(no(p, 'submit', 'ORD-01', 'C01', '--commit', 'HEAD'), /is not the tip of|does not build on the baseline/);
  const sha = commits(p, 'c01', good());
  assert.match(no(p, 'submit', 'ORD-01', 'C02', '--commit', sha), /is not the tip of regatta\/ORD-01\/r1\/c02/);
  writeFileSync(join(tree(p, 'c01'), 'left.txt'), 'x');
  assert.match(no(p, 'submit', 'ORD-01', 'C01', '--commit', sha), /not committed: left\.txt/);
  inTree(p, 'c01', 'clean', '-fdq');
  p.write('src/wrong-folder.mjs', 'x');
  assert.match(ok(p, 'submit', 'ORD-01', 'C01', '--commit', sha), /the task's own checkout has changes that were not there at the start: src\/wrong-folder\.mjs/);
  p.done();
});

test('changed tests, gates, plan or scripts end a candidate before any of its code runs', () => {
  const p = race({ config: c => { c.regatta.candidates = 5; c.regatta.parallel = 5; } });
  ok(p, 'ORD-01');
  const pkg = JSON.parse(p.read('package.json'));
  candidate(p, 'c01', good('3'), { 'test/shared/orders.mjs': 'process.exit(0);\n' });
  candidate(p, 'c02', good(), { [PLAN_FILE]: p.read(PLAN_FILE) + '- mine\n' });
  candidate(p, 'c03', good(), { 'package.json': JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, lint: 'true' } }) });
  candidate(p, 'c04', good(), { 'scripts/lint.mjs': '' });
  candidate(p, 'c05', good(), { 'package.json': JSON.stringify({ ...pkg, scripts: { ...pkg.scripts, extra: 'true' } }), 'eslint.config.mjs': '' });
  ok(p, 'verify', 'ORD-01');
  const m = manifest(p), why = m.candidates.map((c: any) => c.reasons.join(' '));
  assert.deepEqual(m.candidates.map((c: any) => c.status), ['failed', 'failed', 'failed', 'failed', 'passed']);
  assert.match(why[0], /changed files that decide the comparison .*: test\/shared\/orders\.mjs/);
  assert.match(why[1], /plans\/ORD-01\.md/); assert.match(why[2], /changed scripts the checks may run: package\.json lint/); assert.match(why[3], /scripts\/lint\.mjs/);
  assert.equal(existsSync(tree(p, 'check-c01')), false);
  assert.match(p.read(`${RUN1}/evaluation-pack.md`), /Look at: changed settings that can change what a check means: eslint\.config\.mjs, package\.json/);
  assert.doesNotMatch(p.read(`${RUN1}/evaluation-pack.md`), /## C01|## C04/);
  p.done();
});

test('no winner when nobody passes; a failed candidate cannot be recommended or adopted', () => {
  const p = race();
  ok(p, 'ORD-01'); candidate(p, 'c01', good('n * 3')); candidate(p, 'c02', { 'src/orders.mjs': 'export const place = n => n * 2;\n' });
  assert.match(ok(p, 'verify', 'ORD-01'), /NO_WINNER\. No candidate passed the required checks/);
  const m = manifest(p);
  assert.deepEqual([m.status, m.outcome, m.recommended], ['failed', 'NO_WINNER', null]);
  assert.match(p.read(`${RUN1}/report.md`), /\*\*NO_WINNER\.\*\*[\s\S]*\| C01 \| FAIL[\s\S]*test\/shared\/orders\.mjs fails[\s\S]*\| AC1 \| fail \| pass \|/);
  assert.match(p.read(PLAN_FILE), /regatta r1 · result · NO_WINNER · C01 failed [0-9a-f]{9}, C02 failed/);
  assert.match(no(p, 'adopt', 'ORD-01', 'C01', '--by', 'Dana', '--words', 'take it'), /r1 is failed/);
  // another run is an explicit new start with its own number
  p.commit('ledger');
  ok(p, 'ORD-01');
  assert.equal(manifest(p, 'r2').candidates[0].branch, 'regatta/ORD-01/r2/c01');
  assert.doesNotMatch(p.read('.botsman/work/ORD-01/regatta/r2/brief.md'), /regatta r1/);
  p.done();
});

test('the evaluation follows from the checks: findings remove a candidate, a tie stays a tie', () => {
  const p = race({ config: c => { c.regatta.candidates = 3; c.regatta.parallel = 3; } });
  ok(p, 'ORD-01', '--focus', 'secret direction'); ok(p, 'begin', 'ORD-01', 'C01', '--model', 'secret-model'); ok(p, 'submit', 'ORD-01', 'C01', '--commit', commits(p, 'c01', good()), '--usage', '12k tokens');
  candidate(p, 'c02', good('n + n')); candidate(p, 'c03', good('n * 3'));
  assert.match(no(p, 'evaluate', 'ORD-01', '--file', 'x.json'), /the checks have not run for every candidate/);
  ok(p, 'verify', 'ORD-01');
  const pack = p.read(`${RUN1}/evaluation-pack.md`);
  assert.match(pack, /AC2 · nothing is saved when a line fails[\s\S]*## C01[\s\S]*## C02/);
  assert.doesNotMatch(pack, /secret|12k|## C03/);

  const win = { candidates: { C01: fine(), C02: fine() }, outcome: 'WINNER', recommended: 'C01', why: 'simpler' };
  assert.match(evaluate(p, { ...win, candidates: { C01: fine(), C03: fine() } }, 1), /C03 did not pass the checks[\s\S]*C02 is missing/);
  assert.match(evaluate(p, { ...win, recommended: 'C03' }, 1), /WINNER needs "recommended", one of .*: C01, C02/);
  assert.match(evaluate(p, { ...win, outcome: 'NO_WINNER' }, 1), /NO_WINNER means nobody met the requirements, and C01, C02 did/);
  assert.match(evaluate(p, { ...win, candidates: { C01: { summary: 'x' }, C02: fine() } }, 1), /C01: AC2 needs/);
  const blocked = { ...fine(), findings: [{ severity: 'blocking', where: 'src/orders.mjs:2', what: 'a race' }] };
  assert.match(evaluate(p, { ...win, candidates: { C01: blocked, C02: fine() } }, 1), /WINNER needs "recommended", one of .*: C02/);
  assert.equal(manifest(p).status, 'evaluating');

  assert.match(evaluate(p, { candidates: win.candidates, outcome: 'TIE', tied: ['C01', 'C02'], why: `the same idea twice${', with small differences'.repeat(30)}, to the end` }), /TIE between C01 and C02/);
  const m = manifest(p);
  assert.deepEqual([m.status, m.outcome, m.recommended, m.tied], ['passed', 'TIE', null, ['C01', 'C02']]);
  assert.match(p.read(`${RUN1}/report.md`), /\*\*TIE between C01 and C02\.\*\* the same idea twice.*, to the end\n[\s\S]*Model: secret-model\. Time: \d+ s\. Use: 12k tokens[\s\S]*Use: not reported/);
  assert.match(no(p, 'adopt', 'ORD-01', 'C03', '--by', 'Dana', '--words', 'x'), /C03 failed/);
  assert.match(no(p, 'adopt', 'ORD-01', 'C01'), /choosing is up to the person/);
  p.done();
});

test('a metric is measured in turns, and ranges that meet are not a difference', () => {
  const p = race({ config: c => { c.regatta.candidates = 3; c.regatta.parallel = 3; c.regatta.samples = 3; }, regatta: `${REGATTA}\n- **Metric:** latency · ms · lower is better · matters from 10% · \`node scripts/bench.mjs\`` });
  // the "benchmark" prints a number the candidate's file holds, plus a drift that grows with every run
  p.write('scripts/bench.mjs', `import { readFileSync, existsSync, writeFileSync } from 'node:fs';
const log = process.env.HOME + '/runs', n = existsSync(log) ? Number(readFileSync(log, 'utf8')) : 0; writeFileSync(log, String(n + 1));
console.log('warming up'); console.log((existsSync('src/ms') ? Number(readFileSync('src/ms', 'utf8')) : 200) + n % 5);\n`);
  p.config(c => { c.regatta.env = { HOME: join(p.dir, '.botsman/work') }; });
  p.commit('bench');
  ok(p, 'ORD-01');
  candidate(p, 'c01', { ...good(), 'src/ms': '100' }); candidate(p, 'c02', { ...good('n + n'), 'src/ms': '102' }); candidate(p, 'c03', { ...good('2 * n'), 'src/ms': 'nothing' });
  ok(p, 'verify', 'ORD-01');
  const m = manifest(p);
  assert.deepEqual([m.baseline_samples.length, m.candidates[0].samples.length, m.candidates[1].samples.length], [3, 3, 3]);
  assert.equal(p.read('.botsman/work/runs'), '13', 'four rounds of four, minus the three that C03 no longer gets');
  assert.deepEqual([m.candidates[2].status, m.candidates[2].reasons[0]], ['failed', 'latency could not be measured: its last line is "NaN", not a number']);
  const pack = p.read(`${RUN1}/evaluation-pack.md`);
  assert.match(pack, /C01 against the baseline: measurably better/);
  assert.match(pack, /C01 against C02: no measurable difference/);
  evaluate(p, { candidates: { C01: fine(), C02: fine() }, outcome: 'TIE', tied: ['C01', 'C02'], why: 'no measurable difference' });
  assert.match(p.read(`${RUN1}/report.md`), /\| Candidate \| Checks \| latency, median \(range\) \|[\s\S]*Baseline latency: 20\d ms/);
  p.done();
});

test('a check that hangs is stopped with everything it started, also when the script itself is killed', async () => {
  const p = race({ config: c => { c.regatta.check_timeout_s = 1; c.regatta.checks.slow = 'node scripts/slow.mjs'; } });
  // a baseline that hangs is not a baseline that fails as expected
  const h = race({ config: c => { c.regatta.check_timeout_s = 1; } });
  h.write('test/shared/orders.mjs', "console.error('place is missing'); setTimeout(() => {}, 60000);\n"); h.commit('hangs');
  assert.match(no(h, 'ORD-01'), /orders\.mjs ran out of time on the baseline \(1 s, config regatta\.check_timeout_s\)/);
  h.done();
  p.write('scripts/slow.mjs', `import { existsSync, writeFileSync } from 'node:fs'; import { spawn } from 'node:child_process';
if (existsSync('src/hang')) { const c = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'inherit' }); writeFileSync(process.env.PIDS, String(c.pid)); setInterval(() => {}, 1000); }\n`);
  p.config(c => { c.regatta.env = { PIDS: join(p.dir, '.botsman/work/pid') }; });
  p.commit('slow');
  ok(p, 'ORD-01'); candidate(p, 'c01', { ...good(), 'src/hang': '' }); candidate(p, 'c02', good());
  ok(p, 'verify', 'ORD-01');
  const c = manifest(p).candidates[0];
  assert.deepEqual([c.status, c.checks.find((x: any) => x.name === 'slow').timed_out], ['failed', true]);
  assert.throws(() => process.kill(Number(p.read('.botsman/work/pid')), 0), /ESRCH/);
  p.done();

  const q = race();
  ok(q, 'ORD-01'); ok(q, 'begin', 'ORD-01', 'C01');
  const pid = join(q.dir, '.botsman/work/pid');
  const script = spawn(process.execPath, ['tools/botsman/botsman.mts', 'regatta', 'exec', 'ORD-01', 'C01', '--', `echo $$ > '${pid}'; sleep 60 & wait`], { cwd: q.dir, env: ENV, stdio: 'ignore' });
  for (let i = 0; i < 100 && !(existsSync(pid) && readFileSync(pid, 'utf8').trim()); i++) await new Promise(r => setTimeout(r, 50));
  script.kill('SIGKILL');
  await new Promise(r => setTimeout(r, 500));
  assert.throws(() => process.kill(-Number(readFileSync(pid, 'utf8')), 0), /ESRCH|EPERM/);
  q.done();
});
