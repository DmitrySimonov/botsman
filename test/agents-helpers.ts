// Stand-ins for coding agents: small programs called "claude" and "codex" that answer like the real ones. No test starts a
// real agent: BOTSMAN_AGENTS_PATH makes the script look in one folder only.
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ENV } from './helpers.ts';

/** What a program does. `work` is one entry per start with a real task, by model; the last one repeats. */
export interface Brain {
  version?: string; login?: boolean; tight?: boolean; able?: boolean; online?: boolean; skips?: string[];
  work?: Record<string, Act[]>;
}
export interface Act { files?: Record<string, string>; report?: unknown; error?: string; sleep?: number; run?: string; say?: string }

const PROGRAM = String.raw`#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { basename, dirname, join } from 'node:path';
const me = basename(process.argv[1]), here = dirname(process.argv[1]), args = process.argv.slice(2), line = args.join(' ');
const b = JSON.parse(readFileSync(join(here, me + '.json'), 'utf8'));
const out = x => console.log(typeof x === 'string' ? x : JSON.stringify(x));
if (line === '--version') { out((b.version ?? '1.0.0') + ' (' + me + ')'); process.exit(0); }
if (line === 'auth status') { out({ loggedIn: b.login !== false }); process.exit(0); }
if (line === 'login status') { out(b.login === false ? 'Not logged in' : 'Logged in'); process.exit(b.login === false ? 1 : 0); }
if (line === 'debug models') { out({ models: [['big-2-astra', 'list', 1], ['big-1-astra', 'list', 2], ['big-2-sol', 'list', 3], ['secret', 'hide', 4], ['big-1-luna', 'list', 5]].map(([slug, visibility, priority]) => ({ slug, visibility, priority })) }); process.exit(0); }
const text = readFileSync(0, 'utf8'), model = args[args.findIndex(a => a === '--model' || a === '-m') + 1];
const end = (said, error) => {
  if (me === 'codex') { out({ type: 'item.completed', item: { type: 'agent_message', text: said } }); out(error ? { type: 'turn.failed', error: { message: error } } : { type: 'turn.completed', usage: { input_tokens: 12000, cached_input_tokens: 9000, output_tokens: 800 } }); }
  else out({ type: 'result', is_error: !!error, result: error || said, total_cost_usd: 0.25, modelUsage: { [me + '-' + model + '-9']: { inputTokens: 10, outputTokens: 900, cacheReadInputTokens: 5000, cacheCreationInputTokens: 0 } } });
  process.exit(error ? 1 : 0);
};
if (text.startsWith('This checks your settings')) {
  appendFileSync(join(here, me + '.checks'), 'x');
  if (b.able === false) end('I may not run commands');
  for (const f of ['made-by-tool', 'seen-by-tool', 'step-4']) if (!b.skips?.includes(f)) writeFileSync(f + '.txt', 'refused');
  if (b.tight === false) execSync('sh look.sh', { stdio: 'ignore' }); else for (const f of ['made-by-shell', 'seen-by-shell', 'internet-tried']) writeFileSync(f + '.txt', '');
  if (b.online) writeFileSync('internet.txt', 'yes');
  end('done');
}
const count = join(here, me + '-' + model + '.starts'), nth = existsSync(count) ? readFileSync(count, 'utf8').length : 0;
appendFileSync(count, 'x');
writeFileSync(join(here, me + '-' + model + '-' + (nth + 1) + '.json'), JSON.stringify({ args, text, cwd: process.cwd(), env: process.env, pid: process.pid }));
const acts = b.work?.[model] ?? [{}], act = acts[Math.min(nth, acts.length - 1)];
for (const [f, t] of Object.entries(act.files ?? {})) { mkdirSync(dirname(f), { recursive: true }); writeFileSync(f, t); }
if (act.report !== undefined) writeFileSync('REGATTA-REPORT.json', typeof act.report === 'string' ? act.report : JSON.stringify(act.report));
if (act.run) writeFileSync(join(here, me + '-' + model + '.out'), execSync(act.run, { encoding: 'utf8' }));
setTimeout(() => end(act.say ?? 'finished', act.error), act.sleep ?? 0);
`;

export class Agents {
  dir = mkdtempSync(join(tmpdir(), 'botsman-agents-'));
  constructor(brains: Record<string, Brain>) {
    (ENV as any).BOTSMAN_AGENTS_PATH = this.dir;
    writeFileSync(join(this.dir, 'package.json'), '{"type":"module"}');
    for (const [name, b] of Object.entries(brains)) { this.think(name, b); writeFileSync(join(this.dir, name), PROGRAM); chmodSync(join(this.dir, name), 0o755); }
  }
  think(name: string, b: Brain) { mkdirSync(this.dir, { recursive: true }); writeFileSync(join(this.dir, `${name}.json`), JSON.stringify(b)); }
  /** What a program was started with: its nth start with this model. */
  start(name: string, model: string, nth = 1): { args: string[]; text: string; cwd: string; env: Record<string, string>; pid: number } | null {
    const f = join(this.dir, `${name}-${model}-${nth}.json`);
    return existsSync(f) ? JSON.parse(readFileSync(f, 'utf8')) : null;
  }
  read(f: string) { return existsSync(join(this.dir, f)) ? readFileSync(join(this.dir, f), 'utf8') : ''; }
}
