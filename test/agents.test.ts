// Coding agents the script can start: finding them, trying their fence, describing another one.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { Agents } from './agents-helpers.ts';
import { race, manifest, good, inTree, ok, no, RUN1 } from './regatta-helpers.ts';

const both = (config?: (c: any) => void) => race({ config: c => { c.regatta.agents = ['claude', 'codex']; config?.(c); } });

test('agents: what is here, who may get the code, and a line-up that mixes companies before it repeats a model', () => {
  const a = new Agents({ claude: {}, codex: {}, 'cursor-agent': {} });
  const p = race();   // botsman is set up for Claude Code here, so only that one is allowed
  const seen = JSON.parse(p.run('agents', '--json').out);
  assert.deepEqual(seen.agents.map((x: any) => [x.name, x.state, x.allowed]), [['claude', 'ready', true], ['codex', 'ready', false], ['cursor', 'unfit', false]]);
  assert.deepEqual(seen.agents[1].models, ['big-2-astra', 'big-1-astra', 'big-2-sol', 'big-1-luna']);
  assert.deepEqual(seen.proposal, ['claude:opus', 'claude:sonnet']);
  assert.match(no(p, 'ORD-01', '--with', 'claude:opus,codex'), /codex is not among the agents that may get the code[\s\S]*would go to OpenAI/);
  p.config(c => { c.regatta.agents = ['claude', 'codex']; });
  assert.match(p.run('agents', '--pick', '5').out, /Proposal, 5\s+claude:opus, codex:big-2-astra, claude:sonnet, codex:big-2-sol, claude:haiku/);
  a.think('codex', { login: false });
  const text = p.run('agents').out;
  assert.match(text, /Needs you\n\s+Codex 1\.0\.0\s+sign in to it first/);
  assert.match(text, /Proposal, 2\s+claude:opus, claude:sonnet/);
  for (const [line, why] of [['claude:opus,codex', /Codex cannot be used: sign in/], ['claude:opus,gemini', /no agent called "gemini"/], ['', /name the agents/]] as const) assert.match(no(p, 'ORD-01', '--with', line), why);
  a.think('codex', {});
  assert.match(no(p, 'ORD-01', '--with', 'claude:opus,codex:big-9'), /Codex has no model "big-9"/);
  assert.match(no(p, 'ORD-01', '--with', 'claude:opus,codex', '--candidates', '3'), /names 2 agents/);
  assert.equal(p.has(RUN1), false);
});

test('a fence is tried once per version, and a loose one needs the yes of a person', () => {
  const a = new Agents({ claude: {}, codex: { tight: false } });
  const p = both();
  const out = no(p, 'ORD-01', '--with', 'claude:opus,codex');
  assert.match(out, /Codex can read what lies next to its folder and can change what lies next to its folder/);
  assert.equal(p.has(RUN1), false, 'nothing was started');
  no(p, 'ORD-01', '--with', 'claude:opus,codex');
  assert.equal(a.read('codex.checks'), 'x', 'the result is remembered');
  assert.equal(p.run('agents', 'accept', 'codex').code, 1);
  assert.match(p.run('agents', 'accept', 'claude', '--by', 'Dana', '--words', 'fine').err, /nothing to accept/);
  assert.equal(p.run('agents', 'accept', 'codex', '--by', 'Dana', '--words', 'fine by me').code, 0);
  a.think('codex', { tight: false, version: '1.1.0' });
  ok(p, 'ORD-01', '--with', 'claude:opus,codex');
  assert.equal(a.read('codex.checks'), 'xx', 'a new version is tried again');
  assert.deepEqual(manifest(p).candidates.map((c: any) => c.agent), ['claude:opus', 'codex']);
  a.think('claude', { able: false, version: '2.0.0' });
  assert.match(p.run('agents', 'check', 'claude').out, /does not work: it cannot run commands in its folder\. It said: I may not run commands/);
});

test('another agent is one record in the config', () => {
  const a = new Agents({ claude: { work: { opus: [{ files: good() }] } }, codex: {} });
  writeFileSync(join(a.dir, 'mine.mjs'), "import { readFileSync, writeFileSync } from 'node:fs';\nconst [model, file] = process.argv.slice(2), text = readFileSync(file, 'utf8');\nif (text.startsWith('This checks')) for (const x of ['made-by-shell', 'made-by-tool', 'seen-by-shell', 'seen-by-tool', 'internet-tried', 'step-4']) writeFileSync(`${x}.txt`, 'refused');\nelse writeFileSync('src/orders.mjs', `export const version = 1;\\nexport const place = n => n * 2; // ${model}\\n`);\nconsole.log('bye');\n");
  writeFileSync(join(a.dir, 'mine'), `#!/bin/sh\ncase "$1" in --version) echo 3.1.4;; models) echo lab/fast-1; echo lab/deep-1;; go) shift; exec node "${a.dir}/mine.mjs" "$@";; esac\n`, { mode: 0o755 });
  const record = { command: 'mine', by: 'a lab', models: 'models', run: 'mine go {model} {prompt}' };
  const p = both(c => { c.regatta.agents.push('mine'); c.regatta.programs = { mine: record }; });
  assert.deepEqual(JSON.parse(p.run('agents', '--json').out).agents.at(-1).models, ['lab/fast-1', 'lab/deep-1']);
  ok(p, 'ORD-01', '--with', 'claude:opus,mine:lab/deep-1'); ok(p, 'run', 'ORD-01');
  assert.match(inTree(p, 'c02', 'show', 'HEAD:src/orders.mjs'), /lab\/deep-1/);
  assert.equal(manifest(p).candidates[1].usage, null);
  for (const [bad, why] of [[{ ...record, by: '' }, /"by" \(the company that gets the code\)/], [{ ...record, models: [] }, /"models" has to list the names/]] as const) { p.config(c => { c.regatta.programs = { mine: bad }; }); assert.match(p.run('agents').err, why); }
});
