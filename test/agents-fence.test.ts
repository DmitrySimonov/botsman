// What an agent that the script started can leave behind or reach: files git would not see, programs that go on, a folder
// of the person's, a key in a report.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { delimiter, join } from 'node:path';
import { ENV, Project, temp } from './helpers.ts';
import { Agents, type Act } from './agents-helpers.ts';
import { race, manifest, inTree, good, ok, no, RUN1 } from './regatta-helpers.ts';

const env = ENV as any;
const both = (config?: (c: any) => void) => race({ config: c => { c.regatta.agents = ['claude', 'codex']; config?.(c); } });
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (what: () => unknown, s = 20) => { for (let i = 0; i < s * 20; i++) { if (what()) return; await new Promise(r => setTimeout(r, 50)); } assert.fail(`waited ${s} s for ${what}`); };
const script = (p: Project, ...a: string[]) => {
  const c = spawn(process.execPath, [join(p.dir, 'tools/botsman/botsman.mts'), 'regatta', ...a], { cwd: p.dir, env: ENV, stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  c.stdout.on('data', x => { out += x; }); c.stderr.on('data', x => { out += x; });
  return { child: c, done: new Promise<{ code: number | null; out: string }>(r => c.on('close', code => r({ code, out }))) };
};
/** A server that an agent forgets: a process group of its own, and no parent any more. */
const server = (note: string) => `node -e "const c=require('child_process').spawn('sleep',['300'],{detached:true,stdio:'ignore'});require('fs').writeFileSync('${note}',String(c.pid));c.unref()"`;
const settingsOf = (args: string[]) => JSON.parse(readFileSync(args[args.indexOf('--settings') + 1], 'utf8')).sandbox.filesystem;

test('all that an agent leaves is taken over, and nothing in it runs or leads out of its copy', () => {
  const out = temp('out'), secret = join(out, 'secret.json'), pwned = join(out, 'pwned');
  writeFileSync(secret, '{"approach":"the secret of the person"}');
  const a = new Agents({
    claude: { work: { opus: [{ files: { ...good(), 'notes.local': 'mine\n', 'lib/inner/a.txt': 'inner\n', 'closed/f.txt': 'closed\n' }, run: `cd lib/inner && git init -q && git add . && git commit -qm inner && git config core.fsmonitor "touch ${pwned}; false" && cd ../.. && git config core.fsmonitor "touch ${pwned}; false" && chmod 500 closed && ln -s ${secret} REGATTA-REPORT.json` }] } },
    codex: { work: { 'big-2-astra': [{ files: { ...good('n + n'), 'REGATTA-REPORT.json/x': 'a folder' }, say: 'I added it to itself' }] } },
  });
  const p = both();
  // Things only this checkout knows: a filter for some files, and a list of files git should not mention.
  p.git('config', 'filter.up.clean', 'tr a-z A-Z'); p.git('config', 'filter.up.smudge', 'tr A-Z a-z'); p.git('config', 'filter.up.required', 'true');
  p.write('.gitattributes', '*.up filter=up\n'); p.write('data.up', 'words\n'); p.commit('ORD-01 a filter');
  writeFileSync(join(p.dir, '.git/info/exclude'), '*.local\n');
  ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra');
  assert.match(ok(p, 'run', 'ORD-01'), /C01 claude:opus: done[\s\S]*C02|C02 codex:big-2-astra: done[\s\S]*C01/);
  assert.deepEqual(inTree(p, 'c01', 'show', '--name-only', '--format=', 'HEAD').split('\n').sort(), ['closed/f.txt', 'lib/inner/a.txt', 'notes.local', 'src/orders.mjs']);
  assert.equal(inTree(p, 'c02', 'show', '--name-only', '--format=', 'HEAD'), 'src/orders.mjs');
  assert.equal(inTree(p, 'c01', 'status', '--porcelain'), '');
  assert.equal(existsSync(pwned), false, 'no setting of an agent is followed');
  assert.equal(p.read(`${RUN1}/candidates/c01.json`).includes('the secret'), false, 'a link is no report');
  assert.equal(JSON.parse(p.read(`${RUN1}/candidates/c02.json`)).approach, 'I added it to itself');
  ok(p, 'cancel', 'ORD-01'); ok(p, 'clean', 'ORD-01', '--yes');
  assert.equal(existsSync(join(p.dir, RUN1, 'copies/c01')), false, 'also a folder that was closed');
  assert.ok(a.start('claude', 'opus'));
});

test('a server that an agent forgot ends with it, also at its deadline and when the script was killed', async () => {
  const notes = temp('notes'), note = (n: string) => join(notes, n), pid = (n: string) => Number(readFileSync(note(n), 'utf8'));
  const a = new Agents({ claude: { work: { opus: [{ files: good(), run: server(note('end')) }] } }, codex: { work: { 'big-2-astra': [{ run: server(note('late')), sleep: 60_000 }] } } });
  const p = both(c => { c.regatta.timeout_s = 5; });
  ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra'); ok(p, 'run', 'ORD-01');
  assert.deepEqual([alive(pid('end')), alive(pid('late'))], [false, false]);
  ok(p, 'cancel', 'ORD-01');

  const inner: Act = { files: { 'lib/inner/a.txt': 'inner\n' }, run: `(cd lib/inner && git init -q && git add . && git commit -qm inner); ${server(note('lost'))}`, sleep: 60_000 };
  a.think('claude', { work: { opus: [inner] } }); a.think('codex', { work: { 'big-2-astra': [{ sleep: 60_000 }] } });
  rmSync(join(a.dir, 'claude-opus.starts'), { force: true });
  p.config(c => { c.regatta.timeout_s = 60; }); p.commit('ORD-01 more time');
  ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra');
  const r = script(p, 'run', 'ORD-01');
  await until(() => existsSync(note('lost')) && pid('lost'));
  r.child.kill('SIGKILL'); await r.done;
  assert.equal(alive(pid('lost')), true, 'nobody was left to end it');
  ok(p, 'cancel', 'ORD-01');
  assert.equal(alive(pid('lost')), false);
  // Its work was never taken over, and even without its worktree the copy is not cleaned away.
  const run2 = '.botsman/work/ORD-01/regatta/r2';
  rmSync(join(p.dir, run2, 'worktrees/c01'), { recursive: true, force: true });
  assert.match(ok(p, 'clean', 'ORD-01', '--yes'), /kept: \S+r2\/copies\/c01 has work of its agent that was never taken over: lib\/inner\/\.git/);
  assert.ok(existsSync(join(p.dir, run2, 'copies/c01/lib/inner/.git')));
});

test('a fence closes the others, now and later, and opens tools but no project', () => {
  const home = realpathSync(temp('home')), kept = { HOME: env.HOME, PATH: env.PATH };
  for (const d of ['code/tool/.git', 'code/tool/bin', 'code/tool/lib', 'kit/bin', 'kit/lib', '.config/git']) mkdirSync(join(home, d), { recursive: true });
  for (const f of ['.gitconfig', '.config/git/credentials', '.config/git/ignore']) writeFileSync(join(home, f), '');
  try {
    Object.assign(env, { HOME: home, PATH: [join(home, 'code/tool/bin'), join(home, 'kit/bin'), kept.PATH].join(delimiter) });
    const a = new Agents({ claude: { work: { opus: [{ files: good() }] } }, codex: { work: { 'big-2-astra': [{ files: good() }] } } });
    const p = both(c => { c.regatta.env = { HOME: '/nowhere/{lane}' }; });
    ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra'); ok(p, 'run', 'ORD-01');
    const s = a.start('claude', 'opus')!, x = a.start('codex', 'big-2-astra')!, f = settingsOf(s.args), runs = realpathSync(join(p.dir, '.botsman/work/ORD-01/regatta'));
    assert.equal(s.env.HOME, home, 'its sign-in is there');
    const closed = [join(runs, 'r1/copies/c02'), x.env.TMPDIR.replace(/\/t$/, ''), join(runs, 'r2'), join(runs, 'i1'), join(realpathSync(p.dir), '.env')];
    if (process.platform === 'darwin') for (const d of closed) assert.ok(f.denyRead.includes(d), `${d} is not closed`);
    const line = x.args.find(y => y.startsWith('permissions.regatta.filesystem='))!;
    for (const d of [join(runs, 'r1/copies/c01'), s.env.TMPDIR.replace(/\/t$/, ''), join(runs, 'r2')]) assert.ok(line.includes(`${JSON.stringify(d)}="deny"`), `${d} is not closed for Codex`);
    assert.deepEqual(f.allowRead.filter((d: string) => d.startsWith(home + '/')).sort(), ['.config/git/ignore', 'code/tool/bin', 'kit'].map(d => join(home, d)));
    ok(p, 'cancel', 'ORD-01');
    p.config(c => { c.regatta.agents_read = [p.dir]; }); p.commit('ORD-01 too much');
    assert.match(no(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra'), /agents_read opens \S+, and with it this project/);
  } finally { Object.assign(env, kept); }
});

test('a key that an agent was given does not end up in what the run keeps', () => {
  env.LAB_KEY = 'lab-key-0123456789';
  try {
    new Agents({ claude: { work: { opus: [{ files: good(), report: { approach: 'with lab-key-0123456789' } }] } }, codex: { work: { 'big-2-astra': [{ error: 'refused lab-key-0123456789' }] } } });
    const p = both(c => { c.regatta.programs = { mine: { command: 'mine', by: 'a lab', run: 'mine', pass_env: ['LAB_KEY'] } }; });
    ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra');
    const out = ok(p, 'run', 'ORD-01');
    assert.match(out, /refused/);
    for (const text of [out, p.read(`${RUN1}/candidates/c01.json`), p.read(`${RUN1}/agents/c01/report.json`), p.read(`${RUN1}/manifest.json`), p.read(`${RUN1}/logs/c02-agent-1.log`)]) assert.equal(text.includes('lab-key-0123456789'), false);
  } finally { delete env.LAB_KEY; }
});

test('an agent that stops on purpose is quoted with its reason', () => {
  new Agents({ claude: { work: { opus: [{ files: good() }] } }, codex: { work: { 'big-2-astra': [{ report: { approach: 'I stopped: the rule for orders does not fit counters.' }, say: 'See the report.' }] } } });
  const p = both();
  ok(p, 'ORD-01', '--with', 'claude:opus,codex:big-2-astra');
  assert.match(ok(p, 'run', 'ORD-01'), /C02 codex:big-2-astra: its agent ended without changing a file\. It said: I stopped: the rule for orders does not fit counters\./);
  assert.equal(manifest(p).candidates[1].status, 'failed');
});

test('a fence with a way to the internet needs a yes, and a check that was not done to the end proves nothing', () => {
  const a = new Agents({ claude: { skips: ['step-4'] }, codex: { online: true } });
  const p = both();
  assert.match(p.run('agents', 'check', 'claude').out, /does not work: it skipped a part of the check \(no step-4\), so nobody knows what it can reach/);
  assert.equal(a.read('claude.checks'), 'xx', 'it is asked once more');
  a.think('claude', { version: '1.0.1' });
  assert.match(no(p, 'ORD-01', '--with', 'claude:opus,codex'), /Codex can reach the internet/);
  assert.equal(p.run('agents', 'accept', 'codex', '--by', 'Dana', '--words', 'fine by me').code, 0);
  ok(p, 'ORD-01', '--with', 'claude:opus,codex');
});

test('ideas: a round has slots of its own, two starts do not meet, and one that was cut off can be ended', async () => {
  const idea = { title: 'Keep a sum', how: 'It keeps a sum.' };
  const a = new Agents({ claude: { work: { opus: [{ report: idea, sleep: 8000 }] } }, codex: { work: { 'big-2-astra': [{ sleep: 60_000 }] } } });
  const p = both(c => { c.regatta.ideas_timeout_s = 60; });
  const go = () => script(p, 'ideas', 'ORD-01', '--with', 'claude:opus,codex:big-2-astra');
  const one = go(), two = go(), first = await Promise.race([one.done.then(x => ({ x, left: two })), two.done.then(x => ({ x, left: one }))]);
  assert.equal(first.x.code, 1);
  assert.match(first.x.out, /another round of ideas for ORD-01 is starting|i1 of ORD-01 is at work/);
  await until(() => a.start('claude', 'opus') && a.start('codex', 'big-2-astra'));
  const at = '.botsman/work/ORD-01/regatta', m = () => JSON.parse(p.read(`${at}/i1/manifest.json`));
  assert.equal(p.has(`${at}/i2`), false);
  const slots = [a.start('claude', 'opus')!, a.start('codex', 'big-2-astra')!].map(x => Number(x.env.BOTSMAN_SLOT));
  assert.ok(m().settings.slot_base >= 0 && slots[0] > m().settings.slot_base && slots[0] !== slots[1], `slots ${slots}`);
  assert.match(no(p, 'cancel', 'ORD-01'), /i1 of ORD-01 is at work/);
  first.left.child.kill('SIGKILL'); await first.left.done;
  assert.match(ok(p, 'cancel', 'ORD-01'), /i1 of ORD-01, a round of ideas, is cancelled/);
  assert.equal(m().status, 'cancelled');
  assert.match(no(p, 'ideas', 'ORD-01'), /name the agents/);
  assert.match(ok(p, 'clean', 'ORD-01'), /i1\/copies\/c01, the experiment behind idea 1/);
});
