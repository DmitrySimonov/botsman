// `regatta ideas`: several agents look for a way before there is a plan.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { ENV, Project, shop } from './helpers.ts';
import { Agents } from './agents-helpers.ts';
import { ok, no } from './regatta-helpers.ts';

const ROUND = '.botsman/work/ORD-01/regatta/i1';
const idea = (title: string) => ({ title, cause: 'every line is read again', how: 'It keeps a sum.', tried: ['1000 lines → 3 ms'], costs: 'one more table', checks: ['a line that fails'] });
function ready(minutes = 1): Project {
  const p = shop();
  p.config(c => { c.regatta.agents = ['claude', 'codex']; c.regatta.ideas_timeout_s = minutes * 60; });
  p.write('src/orders.mjs', 'export const version = 1;\n'); p.commit('code');
  return p;
}

test('ideas: everyone gets the problem without a solution, and the person gets one page', () => {
  const a = new Agents({
    claude: { work: { opus: [{ files: { 'src/orders.mjs': 'broken on purpose' }, report: idea('Keep a running sum') }], sonnet: [{ report: { title: 'no how' }, say: 'I ran out of thoughts' }] } },
    codex: { work: { 'big-2-astra': [{ error: 'the network is gone' }, { report: idea('Ask the database') }], 'big-2-sol': [{ sleep: 60_000 }] } },
  });
  const p = ready(0.1);   // no plan, no approval, no resources: it is too early for them
  assert.match(no(p, 'ideas', 'ORD-01'), /name the agents: .*--with claude:opus,codex/);
  p.write('problem.md', 'Totals take 20 s with 1000 lines. Allowed: any store the project has.\n');
  const out = ok(p, 'ideas', 'ORD-01', '--with', 'claude:opus,claude:sonnet,codex:big-2-astra,codex:big-2-sol', '--problem', 'problem.md');
  assert.match(out, /2 idea\(s\): \S+i1\/ideas\.md[\s\S]*show the person at most three/);
  const page = p.read(`${ROUND}/ideas.md`);
  assert.match(page, /## Idea 1 · Keep a running sum[\s\S]*\*\*Cause\.\*\* every line is read again[\s\S]*- 1000 lines → 3 ms[\s\S]*- one more table/);
  assert.match(page, /## Idea 2 · no idea came back[\s\S]*It said: I ran out of thoughts[\s\S]*## Idea 3 · Ask the database[\s\S]*## Idea 4 · no idea came back[\s\S]*no idea within 6 s/);
  const text = a.start('claude', 'opus')!.text;
  assert.match(text, /You do not build it[\s\S]*# The problem\n\nTotals take 20 s[\s\S]*A valid order is saved/);
  assert.equal(/- Plan: |Direction|other agents'? ideas/i.test(text), false);
  assert.equal(p.read('src/orders.mjs'), 'export const version = 1;\n', 'an experiment stays in its copy');
  assert.equal(p.git('branch', '--list', 'regatta/*'), '');
  assert.match(ok(p, 'status', 'ORD-01'), /the ideas are in \S+ideas\.md/);
  assert.match(ok(p, 'clean', 'ORD-01'), /i1\/copies\/c01, the experiment behind idea 1 of i1/);
  ok(p, 'clean', 'ORD-01', '--yes');
  assert.ok(!existsSync(join(p.dir, ROUND, 'copies/c01')) && p.has(`${ROUND}/ideas.md`));
});

test('ideas: a round that was cut off goes on with those that are left', async () => {
  const a = new Agents({ claude: { work: { opus: [{ report: idea('Keep a running sum') }] } }, codex: { work: { 'big-2-astra': [{ sleep: 60_000 }, { report: idea('Ask the database') }] } } });
  const p = ready();
  const c = spawn(process.execPath, [join(p.dir, 'tools/botsman/botsman.mts'), 'regatta', 'ideas', 'ORD-01', '--with', 'claude:opus,codex:big-2-astra'], { cwd: p.dir, env: ENV, stdio: ['ignore', 'pipe', 'inherit'] });
  let out = '';
  c.stdout.on('data', x => { out += x; });
  for (let i = 0; i < 400 && !(out.includes('Idea 1') && a.start('codex', 'big-2-astra')); i++) await new Promise(r => setTimeout(r, 50));
  assert.match(no(p, 'ideas', 'ORD-01'), /i1 of ORD-01 is at work/);
  c.kill('SIGKILL'); await new Promise(r => c.on('close', r));
  assert.match(ok(p, 'status', 'ORD-01'), /cut off\. .* regatta ideas ORD-01 goes on/);
  assert.match(ok(p, 'ideas', 'ORD-01'), /1 agent\(s\) look for a way[\s\S]*2 idea\(s\)/);
  assert.equal(a.start('claude', 'opus', 2), null, 'an idea that is there is not asked for again');
});
