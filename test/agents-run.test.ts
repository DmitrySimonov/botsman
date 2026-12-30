// A Regatta whose agents the script starts: their work, their time, a cancel, a script that was killed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { ENV, Project } from './helpers.ts';
import { Agents, type Act } from './agents-helpers.ts';
import { race, manifest, edit, inTree, good, ok, no, evaluate, fine, PLAN_FILE, RUN1 } from './regatta-helpers.ts';

const copy = (p: Project, c: string) => join(p.dir, RUN1, 'copies', c);
const both = (config?: (c: any) => void) => race({ config: c => { c.regatta.agents = ['claude', 'codex']; config?.(c); } });
const until = async (what: () => unknown, s = 20) => { for (let i = 0; i < s * 20; i++) { if (what()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`waited ${s} s for ${what}`); };
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
/** `regatta run` in the background. */
function running(p: Project) {
  const c = spawn(process.execPath, [join(p.dir, 'tools/botsman/botsman.mts'), 'regatta', 'run', 'ORD-01'], { cwd: p.dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  c.stdout.on('data', x => { out += x; }); c.stderr.on('data', x => { out += x; });
  return { child: c, done: new Promise<{ code: number | null; out: string }>(r => c.on('close', code => r({ code, out }))) };
}

test('the script runs both agents, takes what they leave and shows who did it, but not to the evaluator', () => {
  const evil = 'git config core.fsmonitor "touch $PWD/pwned; false"; mkdir -p .git/hooks; printf "#!/bin/sh\\ntouch $PWD/pwned" > .git/hooks/pre-commit; chmod +x .git/hooks/pre-commit; git branch -a; git log --oneline | wc -l';
  const a = new Agents({
    claude: { work: { opus: [{ files: good(), run: evil, report: { approach: 'doubles it', rulings: [{ text: 'Totals are numbers', architectural: true }, { nonsense: 1 }] } }] } },
    codex: { work: { 'big-2-astra': [{ files: { ...good('n + n'), 'test/unit/double.test.mjs': '// mine\n' }, report: 'not json', say: 'I added it to itself' }] } },
  });
  const p = both(c => { c.regatta.resources = [{ name: 'db', env: { DATABASE_URL: 'db_{lane}' }, up: 'true', down: 'true' }]; });
 
  (ENV as any).MY_SECRET = 'do-not-tell';
  assert.match(ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra'), /let the agents work: .* regatta run ORD-01/);
  assert.match(p.read(PLAN_FILE), /2 candidates: claude:opus, codex:big-2-astra/);
  const out = ok(p, 'run', 'ORD-01');
  delete (ENV as any).MY_SECRET;
  assert.match(out, /C01 claude:opus: done, [0-9a-f]{9}\. 5 k tokens read \(5 k from cache\), 900 written, \$0\.25 at list price/);
  assert.match(out, /C02 codex:big-2-astra: done, [0-9a-f]{9}\. 12 k tokens read \(9 k from cache\), 800 written/);
  const m = manifest(p), [c1, c2] = m.candidates;
  assert.equal(m.status, 'evaluating');
  assert.equal(c1.model, 'claude:opus, claude-opus-9');
  assert.deepEqual(c1.rulings, [{ text: 'Totals are numbers', architectural: true }], 'a slip in a report costs nothing');
  assert.equal(JSON.parse(p.read(`${RUN1}/candidates/c02.json`)).approach, 'I added it to itself', 'without a report its last words are kept');
  assert.equal(inTree(p, 'c02', 'log', '-1', '--format=%s'), 'ORD-01: Place an order');
  assert.deepEqual(inTree(p, 'c02', 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['src/orders.mjs', 'test/unit/double.test.mjs'], 'its report is not part of the solution');
  assert.equal(existsSync(join(copy(p, 'c01'), 'pwned')), false, 'nothing from the git folder of an agent runs in the script');
  // What the agent got: its own copy without the branches of others, its own database, nothing else of the shell.
  const s = a.start('claude', 'opus')!, x = a.start('codex', 'big-2-astra')!;
  assert.match(a.read('claude-opus.out'), /^\* work\n\s*\d+\n$/);
  assert.ok(s.cwd.endsWith(`${RUN1}/copies/c01`));
  assert.equal(s.env.MY_SECRET, undefined);
  assert.notEqual(s.env.DATABASE_URL, x.env.DATABASE_URL);
  assert.match(s.text, /how the total is computed[\s\S]*Files you must not change[\s\S]*REGATTA-REPORT\.json[\s\S]*A valid order is saved/);
  assert.equal(s.args.join(' ').includes('Place an order'), false, 'the task is not in the list of processes');
  const settings = JSON.parse(readFileSync(s.args[s.args.indexOf('--settings') + 1], 'utf8'));
  assert.ok(settings.sandbox.enabled && settings.sandbox.failIfUnavailable && !settings.sandbox.allowUnsandboxedCommands && settings.permissions.blockWritesOutsideWorkingDirectories);
  assert.ok(settings.sandbox.filesystem.denyRead.length && settings.sandbox.filesystem.allowRead.includes(realpathSync(copy(p, 'c01'))));
  assert.ok(x.args.includes('approval_policy="never"') && x.args.some(y => y.startsWith('permissions.regatta.filesystem=') && y.includes('"deny"')));
  ok(p, 'verify', 'ORD-01');
  const pack = p.read(`${RUN1}/evaluation-pack.md`);
  assert.equal(/opus|astra|claude:|codex/i.test(pack), false, 'the evaluator is not told who it was');
  evaluate(p, { candidates: { C01: fine(), C02: fine() }, outcome: 'WINNER', recommended: 'C02', why: 'shorter' });
  assert.match(p.read(`${RUN1}/report.md`), /Model: codex:big-2-astra\. Time: \d+ s\. Use: 12 k tokens read/);
  assert.match(p.run('agents').out, /Last time:\s+claude:opus, codex:big-2-astra/);
  ok(p, 'cancel', 'ORD-01'); ok(p, 'clean', 'ORD-01', '--yes');
  assert.equal(existsSync(copy(p, 'c01')), false);
});

test('an agent that is out of time is stopped and what it has counts; one that breaks is started once more', () => {
  const a = new Agents({
    claude: { work: { opus: [{ files: good(), sleep: 60_000 }], sonnet: [{ sleep: 60_000 }] } },
    codex: { work: { 'big-2-astra': [{ error: 'the network is gone' }, { files: good() }], 'big-2-sol': [{ error: 'no credit left' }] } },
  });
  const p = both(c => { c.regatta.timeout_s = 6; c.regatta.parallel = 4; c.regatta.max_candidates = 5; });
  ok(p, 'ORD-01', '--with', 'claude:opus,claude:sonnet,codex:big-2-astra,codex:big-2-sol');
  const out = ok(p, 'run', 'ORD-01'), cs = manifest(p).candidates;
  assert.deepEqual(cs.map((c: any) => [c.status, c.attempts]), [['evaluating', 1], ['timed_out', 1], ['evaluating', 2], ['failed', 2]]);
  assert.match(out, /C01 claude:opus: done \(its time was over\)/);
  assert.match(out, /C03 codex:big-2-astra: ended with an error and left nothing: the network is gone/);
  assert.match(cs[3].reasons[0], /its agent ended with an error: no credit left/);
  assert.match(a.start('codex', 'big-2-astra', 2)!.text, /^An earlier start of you was cut off/);
  for (const [n, m] of [['claude', 'opus'], ['claude', 'sonnet']] as const) assert.equal(alive(a.start(n, m)!.pid), false);
});

test('cancel stops the agents at work and keeps what they left; a second "run" is refused meanwhile', async () => {
  const a = new Agents({ claude: { work: { opus: [{ files: { 'src/half.mjs': '// half\n' }, sleep: 60_000 }] } }, codex: { work: { 'big-2-astra': [{ sleep: 60_000 }] } } });
  const p = both(c => { c.regatta.parallel = 1; });
  ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra');
  const r = running(p);
  await until(() => a.start('claude', 'opus'));
  assert.match(no(p, 'run', 'ORD-01'), /is being run already/);
  assert.match(ok(p, 'status', 'ORD-01'), /regatta run ORD-01 is at work/);
  const pid = a.start('claude', 'opus')!.pid;
  assert.equal(ok(p, 'cancel', 'ORD-01').includes('cannot stop'), false);
  assert.equal(alive(pid), false);
  assert.match((await r.done).out, /what it left is on regatta\/ORD-01\/r1\/c01/);
  assert.equal(inTree(p, 'c01', 'show', 'HEAD:src/half.mjs'), '// half');
  assert.equal(a.start('codex', 'big-2-astra'), null, 'one at a time, so the second never started');
});

test('a run whose script was killed goes on, and nothing an agent left is cleaned away unseen', async () => {
  const slow: Act = { files: { 'src/begun.mjs': '// begun\n' }, sleep: 60_000 };
  const a = new Agents({ claude: { work: { opus: [slow, { files: good() }] } }, codex: { work: { 'big-2-astra': [slow] } } });
  const p = both();
  ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra');
  const r = running(p);
  await until(() => a.start('claude', 'opus') && a.start('codex', 'big-2-astra'));
  r.child.kill('SIGKILL'); await r.done;
  await until(() => !alive(a.start('claude', 'opus')!.pid) && !alive(a.start('codex', 'big-2-astra')!.pid));
  edit(p, m => { m.candidates[1].status = 'cancelled'; });   // the person gave up on this one
  assert.match(ok(p, 'status', 'ORD-01'), /let the agents work: .* regatta run ORD-01/);
  assert.match(ok(p, 'run', 'ORD-01'), /C01 claude:opus: started once more[\s\S]*C01 claude:opus: done/);
  assert.equal(inTree(p, 'c01', 'show', 'HEAD:src/begun.mjs'), '// begun', 'the second start went on with the files of the first');
  ok(p, 'cancel', 'ORD-01');
  assert.match(ok(p, 'clean', 'ORD-01', '--yes'), /kept: \S+copies\/c02 has work of its agent that was never taken over: src\/begun\.mjs/);
  assert.ok(existsSync(join(copy(p, 'c02'), 'src/begun.mjs')) && !existsSync(copy(p, 'c01')));
});
